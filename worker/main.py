"""Pub/Sub Pull 루프 데몬. 승인된 영상을 하나씩 받아 다운로드하고 결과에 따라 ACK한다.

메시지 처리 정책 (두 Mac이 같은 구독을 경쟁적으로 소비한다)
- 성공(또는 이미 저장된 파일): ACK + 완료 알림
- 일시 실패: ACK하지 않고 RETRY_DELAY_SECONDS 뒤 재전달되도록 반환 → 다른 Mac 또는 이 Mac이 재시도. 알림은 프로세스당 영상별 1회
  (즉시 반환하면 같은 워커가 곧바로 다시 가져가 장애 중에 쉬지 않고 재시도하게 된다)
- 영구 실패(비공개·삭제 등) 또는 발행 후 MAX_MESSAGE_AGE_HOURS가 지난 메시지의 실패: ACK + 실패 알림 (무한 재시도 방지)
- 잘못된 메시지: ACK + 로그
- 처리 중에는 ack deadline을 주기적으로 연장해 긴 다운로드가 다른 Mac으로 재전달되지 않게 한다
"""

from __future__ import annotations

import os

# gRPC C 코어가 yt-dlp의 JS 런타임 subprocess 생성 때 남기는 info 로그("FD from fork parent ...")를 숨긴다.
os.environ.setdefault("GRPC_VERBOSITY", "ERROR")

import json
import logging
import re
import signal
import sys
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from config import Config, ConfigError, load_config
from downloader import DownloadFailure, DownloadResult, download
from notifier import Notifier

log = logging.getLogger("worker")

VIDEO_ID = re.compile(r"^[\w-]{11}$")
ACK_DEADLINE_SECONDS = 600  # 구독 설정과 같은 값 (Pub/Sub 최대치)
LEASE_INTERVAL_SECONDS = 60
RETRY_DELAY_SECONDS = 60
DRIVE_MISSING_WAIT_SECONDS = 60


class Shutdown(BaseException):
    """SIGTERM/SIGINT 수신. 처리 중인 메시지를 반환하고 종료한다."""


@dataclass
class Worker:
    config: Config
    subscriber: Any  # google.cloud.pubsub_v1.SubscriberClient 호환 (acknowledge, modify_ack_deadline, pull)
    notifier: Notifier
    download_fn: Callable[[str, Path], DownloadResult] = download
    now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)
    sleep: Callable[[float], None] = time.sleep
    lease_interval: float = LEASE_INTERVAL_SECONDS
    _started_notified: set[str] = field(default_factory=set)
    _failure_notified: set[str] = field(default_factory=set)

    @property
    def subscription_path(self) -> str:
        return f"projects/{self.config.gcp_project_id}/subscriptions/{self.config.subscription}"

    # --- Pub/Sub 응답 ---------------------------------------------------------
    def _ack(self, ack_id: str) -> None:
        self.subscriber.acknowledge(request={"subscription": self.subscription_path, "ack_ids": [ack_id]})

    def _nack(self, ack_id: str, delay_seconds: int = 0) -> None:
        # deadline을 delay_seconds로 줄여 그 뒤에 재전달되게 한다 (0 = 즉시 다른 워커에게)
        try:
            self.subscriber.modify_ack_deadline(
                request={
                    "subscription": self.subscription_path,
                    "ack_ids": [ack_id],
                    "ack_deadline_seconds": delay_seconds,
                }
            )
        except Exception as e:  # 반환에 실패해도 deadline이 지나면 재전달된다
            log.warning("nack 실패 (deadline 만료 후 재전달됨): %s", e)

    def _lease(self, ack_id: str) -> tuple[threading.Event, threading.Thread]:
        stop = threading.Event()

        def extend() -> None:
            while not stop.wait(self.lease_interval):
                try:
                    self.subscriber.modify_ack_deadline(
                        request={
                            "subscription": self.subscription_path,
                            "ack_ids": [ack_id],
                            "ack_deadline_seconds": ACK_DEADLINE_SECONDS,
                        }
                    )
                except Exception as e:
                    log.warning("ack deadline 연장 실패: %s", e)

        thread = threading.Thread(target=extend, name="lease", daemon=True)
        thread.start()
        return stop, thread

    # --- 메시지 처리 ----------------------------------------------------------
    def handle(self, received: Any) -> str:
        """메시지 1건 처리. 결과 문자열(테스트·로그용)을 반환한다."""
        ack_id = received.ack_id
        message = received.message
        try:
            data = json.loads(message.data.decode("utf-8"))
            video_id = str(data["videoId"])
            if not VIDEO_ID.match(video_id):
                raise ValueError(f"잘못된 videoId: {video_id!r}")
        except (ValueError, KeyError, TypeError, UnicodeDecodeError) as e:
            log.error("잘못된 메시지라 버립니다 (message_id=%s): %s", message.message_id, e)
            self._ack(ack_id)
            return "invalid"

        title = str(data.get("title") or video_id)

        if not self.config.drive_sync_path.is_dir():
            # Drive for Desktop이 꺼져 있거나 경로가 잘못됨 → 다른 Mac이 처리할 수 있게 반환
            log.error("저장 경로가 없습니다 (Google Drive for Desktop 실행 여부 확인): %s", self.config.drive_sync_path)
            self._nack(ack_id)
            self.sleep(DRIVE_MISSING_WAIT_SECONDS)
            return "drive_missing"

        if video_id not in self._started_notified:
            self._started_notified.add(video_id)
            self.notifier.started(title)

        log.info("다운로드 시작: %s (%s)", video_id, title)
        stop, thread = self._lease(ack_id)
        try:
            result = self.download_fn(video_id, self.config.drive_sync_path)
        except DownloadFailure as f:
            return self._on_failure(ack_id, message, video_id, title, f.reason, f.permanent)
        except Shutdown:
            log.info("종료 신호: %s 반환", video_id)
            self._nack(ack_id)
            raise
        except Exception as e:  # 예상하지 못한 오류는 일시 실패로 취급한다
            log.exception("다운로드 중 예기치 않은 오류: %s", video_id)
            return self._on_failure(ack_id, message, video_id, title, f"{type(e).__name__}: {e}"[:300], False)
        finally:
            stop.set()
            thread.join(timeout=5)

        self._ack(ack_id)
        self._started_notified.discard(video_id)
        self._failure_notified.discard(video_id)
        relative = result.filepath
        try:
            relative = result.filepath.relative_to(self.config.drive_sync_path)
        except ValueError:
            pass
        log.info("완료: %s → %s%s", video_id, result.filepath, " (이미 있음)" if result.already_existed else "")
        self.notifier.completed(str(relative), result.already_existed)
        return "done"

    def _on_failure(self, ack_id: str, message: Any, video_id: str, title: str, reason: str, permanent: bool) -> str:
        age_hours = (self.now() - message.publish_time).total_seconds() / 3600
        if permanent or age_hours >= self.config.max_message_age_hours:
            if not permanent:
                reason = f"{reason} ({self.config.max_message_age_hours:g}시간 넘게 실패해 포기)"
            log.error("실패(재시도 안 함): %s: %s", video_id, reason)
            self._ack(ack_id)
            self.notifier.failed(title, reason, will_retry=False)
            self._started_notified.discard(video_id)
            self._failure_notified.discard(video_id)
            return "failed_permanent"

        log.warning("실패(%d초 후 재시도): %s: %s", RETRY_DELAY_SECONDS, video_id, reason)
        self._nack(ack_id, RETRY_DELAY_SECONDS)
        if video_id not in self._failure_notified:
            self._failure_notified.add(video_id)
            self.notifier.failed(title, reason, will_retry=True)
        return "failed_retry"

    # --- Pull 루프 ------------------------------------------------------------
    def run(self) -> None:
        log.info("워커 시작: %s (기기: %s, 저장: %s)", self.subscription_path, self.config.device_name, self.config.drive_sync_path)
        backoff = 5.0
        while True:
            try:
                response = self.subscriber.pull(
                    request={"subscription": self.subscription_path, "max_messages": 1}, timeout=60
                )
                backoff = 5.0
            except Shutdown:
                raise
            except Exception as e:
                if type(e).__name__ == "DeadlineExceeded":
                    continue  # 대기 중 메시지 없음
                log.error("Pull 실패 (%.0f초 후 재시도, ADC 만료 시 gcloud auth application-default login): %s", backoff, e)
                self.sleep(backoff)
                backoff = min(backoff * 2, 300)
                continue
            for received in response.received_messages:
                self.handle(received)


def _install_signal_handlers() -> None:
    def raise_shutdown(signum, _frame):
        raise Shutdown(signal.Signals(signum).name)

    signal.signal(signal.SIGTERM, raise_shutdown)
    signal.signal(signal.SIGINT, raise_shutdown)


def main() -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        stream=sys.stdout,
    )
    try:
        config = load_config()
    except ConfigError as e:
        log.error("%s", e)
        return 1

    from google.cloud import pubsub_v1

    worker = Worker(
        config=config,
        subscriber=pubsub_v1.SubscriberClient(),
        notifier=Notifier(config.telegram_bot_token, config.telegram_chat_id, config.device_name),
    )
    _install_signal_handlers()
    try:
        worker.run()
    except Shutdown as s:
        log.info("워커 종료 (%s)", s)
    return 0


if __name__ == "__main__":
    sys.exit(main())
