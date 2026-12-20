import json
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from config import Config
from downloader import DownloadFailure, DownloadResult
from main import RETRY_DELAY_SECONDS, Shutdown, Worker

NOW = datetime(2026, 12, 20, 6, 0, tzinfo=timezone.utc)
VIDEO_ID = "Qk0JZ5ca6oU"


class FakeSubscriber:
    def __init__(self):
        self.acked: list[str] = []
        self.deadlines: list[tuple[str, int]] = []
        self.lock = threading.Lock()

    def acknowledge(self, request):
        self.acked.extend(request["ack_ids"])

    def modify_ack_deadline(self, request):
        with self.lock:
            for ack_id in request["ack_ids"]:
                self.deadlines.append((ack_id, request["ack_deadline_seconds"]))

    @property
    def nacked(self):
        """즉시 반환(deadline 0)"""
        return [a for a, d in self.deadlines if d == 0]

    @property
    def delayed(self):
        """일시 실패로 RETRY_DELAY_SECONDS 뒤 재전달되도록 반환"""
        return [a for a, d in self.deadlines if d == RETRY_DELAY_SECONDS]


def make_config(tmp_path: Path, **overrides) -> Config:
    values = dict(
        gcp_project_id="p",
        subscription="yt-video-approved-worker",
        telegram_bot_token="123:token",
        telegram_chat_id="42",
        drive_sync_path=tmp_path,
        device_name="Mac mini",
        max_message_age_hours=24.0,
    )
    values.update(overrides)
    return Config(**values)


def received(data, ack_id="ack-1", published=NOW - timedelta(minutes=5), message_id="m1"):
    raw = data if isinstance(data, bytes) else json.dumps(data).encode()
    return SimpleNamespace(
        ack_id=ack_id, message=SimpleNamespace(data=raw, message_id=message_id, publish_time=published)
    )


def job(video_id=VIDEO_ID, title="How to make apps"):
    return {"videoId": video_id, "channelId": "UC1", "title": title, "requestedAt": "2026-12-20T05:55:00Z"}


def make_worker(tmp_path, download_fn, **config_overrides):
    sub = FakeSubscriber()
    notifier = MagicMock()
    worker = Worker(
        config=make_config(tmp_path, **config_overrides),
        subscriber=sub,
        notifier=notifier,
        download_fn=download_fn,
        now=lambda: NOW,
        sleep=lambda _s: None,
    )
    return worker, sub, notifier


def ok_download(tmp_path, already=False):
    def fn(video_id, drive):
        path = drive / "Google for Developers" / f"How to make apps [{video_id}].mp4"
        return DownloadResult(filepath=path, title="How to make apps", channel="Google for Developers", already_existed=already)

    return fn


def fail_download(reason, permanent):
    def fn(video_id, drive):
        raise DownloadFailure(reason, permanent=permanent)

    return fn


def test_성공하면_ACK하고_시작_완료_알림을_보낸다(tmp_path):
    worker, sub, notifier = make_worker(tmp_path, ok_download(tmp_path))
    assert worker.handle(received(job())) == "done"
    assert sub.acked == ["ack-1"]
    assert sub.nacked == []
    notifier.started.assert_called_once_with("How to make apps")
    notifier.completed.assert_called_once_with(
        str(Path("Google for Developers") / f"How to make apps [{VIDEO_ID}].mp4"), False
    )


def test_이미_저장된_파일이면_다운로드_없이_완료_처리한다(tmp_path):
    worker, sub, notifier = make_worker(tmp_path, ok_download(tmp_path, already=True))
    assert worker.handle(received(job())) == "done"
    assert sub.acked == ["ack-1"]
    assert notifier.completed.call_args.args[1] is True


def test_일시_실패는_ACK하지_않고_지연_반환하며_실패_알림은_한_번만(tmp_path):
    worker, sub, notifier = make_worker(tmp_path, fail_download("HTTP Error 403: Forbidden", permanent=False))
    assert worker.handle(received(job(), ack_id="a1")) == "failed_retry"
    assert worker.handle(received(job(), ack_id="a2")) == "failed_retry"
    assert sub.acked == []
    # 즉시 반환하면 같은 워커가 바로 다시 가져가 쉬지 않고 재시도하므로 60초 뒤 재전달되게 한다
    assert RETRY_DELAY_SECONDS == 60
    assert sub.delayed == ["a1", "a2"]
    assert sub.nacked == []
    notifier.failed.assert_called_once_with("How to make apps", "HTTP Error 403: Forbidden", will_retry=True)
    notifier.started.assert_called_once()


def test_영구_실패는_ACK하고_재시도하지_않는다고_알린다(tmp_path):
    worker, sub, notifier = make_worker(tmp_path, fail_download("[youtube] x: Private video", permanent=True))
    assert worker.handle(received(job())) == "failed_permanent"
    assert sub.acked == ["ack-1"]
    assert sub.nacked == [] and sub.delayed == []
    notifier.failed.assert_called_once_with("How to make apps", "[youtube] x: Private video", will_retry=False)


def test_발행_후_오래된_메시지가_또_실패하면_포기한다(tmp_path):
    worker, sub, notifier = make_worker(tmp_path, fail_download("HTTP Error 503", permanent=False))
    old = received(job(), published=NOW - timedelta(hours=25))
    assert worker.handle(old) == "failed_permanent"
    assert sub.acked == ["ack-1"]
    reason = notifier.failed.call_args.args[1]
    assert "24시간 넘게 실패해 포기" in reason
    assert notifier.failed.call_args.kwargs["will_retry"] is False


def test_예상하지_못한_예외는_일시_실패로_처리한다(tmp_path):
    def boom(video_id, drive):
        raise RuntimeError("disk exploded")

    worker, sub, notifier = make_worker(tmp_path, boom)
    assert worker.handle(received(job())) == "failed_retry"
    assert sub.delayed == ["ack-1"]
    assert "RuntimeError: disk exploded" in notifier.failed.call_args.args[1]


@pytest.mark.parametrize(
    "data",
    [b"not json", {"channelId": "UC1"}, {"videoId": "short"}, {"videoId": "../../etc/pw"}, [1, 2], b"\xff\xfe"],
)
def test_잘못된_메시지는_ACK하고_다운로드하지_않는다(tmp_path, data):
    download_fn = MagicMock()
    worker, sub, notifier = make_worker(tmp_path, download_fn)
    assert worker.handle(received(data)) == "invalid"
    assert sub.acked == ["ack-1"]
    download_fn.assert_not_called()
    notifier.started.assert_not_called()


def test_Drive_경로가_없으면_반환하고_다운로드하지_않는다(tmp_path):
    download_fn = MagicMock()
    worker, sub, _ = make_worker(tmp_path, download_fn, drive_sync_path=tmp_path / "missing")
    assert worker.handle(received(job())) == "drive_missing"
    assert sub.nacked == ["ack-1"]
    assert sub.acked == []
    download_fn.assert_not_called()


def test_제목이_없으면_videoId로_알린다(tmp_path):
    worker, _, notifier = make_worker(tmp_path, ok_download(tmp_path))
    worker.handle(received({"videoId": VIDEO_ID, "channelId": "", "title": ""}))
    notifier.started.assert_called_once_with(VIDEO_ID)


def test_다운로드_중에는_ack_deadline을_주기적으로_연장한다(tmp_path):
    done = threading.Event()

    def slow(video_id, drive):
        done.wait(0.35)
        return ok_download(tmp_path)(video_id, drive)

    worker, sub, _ = make_worker(tmp_path, slow)
    worker.lease_interval = 0.05
    worker.handle(received(job()))
    extensions = [d for a, d in sub.deadlines if d == 600]
    assert len(extensions) >= 3
    # 완료 후에는 더 이상 연장하지 않는다
    count = len(sub.deadlines)
    done.wait(0.2)
    assert len(sub.deadlines) == count


def test_종료_신호를_받으면_처리_중인_메시지를_반환하고_다시_던진다(tmp_path):
    def interrupted(video_id, drive):
        raise Shutdown("SIGTERM")

    worker, sub, _ = make_worker(tmp_path, interrupted)
    with pytest.raises(Shutdown):
        worker.handle(received(job()))
    assert sub.nacked == ["ack-1"]
    assert sub.acked == []


def test_성공하면_다음_실패_때_다시_알릴_수_있도록_기록을_지운다(tmp_path):
    results = iter([DownloadFailure("503", permanent=False), None, DownloadFailure("503", permanent=False)])

    def flaky(video_id, drive):
        r = next(results)
        if r:
            raise r
        return ok_download(tmp_path)(video_id, drive)

    worker, _, notifier = make_worker(tmp_path, flaky)
    worker.handle(received(job()))
    worker.handle(received(job()))
    worker.handle(received(job()))
    assert notifier.failed.call_count == 2
    assert notifier.started.call_count == 2


class TestRun:
    def test_Pull_오류는_백오프_후_재시도하고_메시지를_처리한다(self, tmp_path):
        sleeps = []
        worker, sub, _ = make_worker(tmp_path, ok_download(tmp_path))
        worker.sleep = sleeps.append
        responses = iter(
            [
                RuntimeError("unavailable"),
                RuntimeError("unavailable"),
                SimpleNamespace(received_messages=[received(job())]),
                Shutdown("stop"),
            ]
        )

        def pull(request, timeout):
            assert request == {"subscription": "projects/p/subscriptions/yt-video-approved-worker", "max_messages": 1}
            r = next(responses)
            if isinstance(r, BaseException):
                raise r
            return r

        sub.pull = pull
        with pytest.raises(Shutdown):
            worker.run()
        assert sleeps == [5.0, 10.0]
        assert sub.acked == ["ack-1"]

    def test_DeadlineExceeded는_메시지_없음으로_보고_대기_없이_다시_Pull한다(self, tmp_path):
        class DeadlineExceeded(Exception):
            pass

        sleeps = []
        worker, sub, _ = make_worker(tmp_path, ok_download(tmp_path))
        worker.sleep = sleeps.append
        responses = iter([DeadlineExceeded(), Shutdown("stop")])

        def pull(request, timeout):
            raise next(responses)

        sub.pull = pull
        with pytest.raises(Shutdown):
            worker.run()
        assert sleeps == []
