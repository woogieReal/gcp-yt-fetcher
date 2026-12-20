from pathlib import Path
from unittest.mock import MagicMock

import pytest
import requests

from config import ConfigError, load_config
from notifier import Notifier

VALID = {
    "GCP_PROJECT_ID": "woogie-sandbox-gcp",
    "TELEGRAM_BOT_TOKEN": "123:SECRET-TOKEN",
    "TELEGRAM_CHAT_ID": "42",
    "DRIVE_SYNC_PATH": "~/Drive/YouTube",
    "DEVICE_NAME": "Mac mini",
}


class TestConfig:
    def test_필수_값과_기본값(self):
        config = load_config(VALID)
        assert config.subscription == "yt-video-approved-worker"
        assert config.max_message_age_hours == 24
        assert config.drive_sync_path == Path("~/Drive/YouTube").expanduser()
        assert config.device_name == "Mac mini"

    def test_누락된_이름을_모두_알려주고_값은_담지_않는다(self):
        env = {**VALID, "TELEGRAM_BOT_TOKEN": "", "DEVICE_NAME": "  "}
        with pytest.raises(ConfigError) as e:
            load_config(env)
        assert str(e.value) == "필수 환경 변수가 없습니다: TELEGRAM_BOT_TOKEN, DEVICE_NAME"
        for value in VALID.values():
            assert value not in str(e.value)

    def test_선택_값_재정의와_검증(self):
        config = load_config({**VALID, "PUBSUB_SUBSCRIPTION": "other", "MAX_MESSAGE_AGE_HOURS": "6"})
        assert config.subscription == "other"
        assert config.max_message_age_hours == 6
        for bad in ("abc", "0", "-1"):
            with pytest.raises(ConfigError):
                load_config({**VALID, "MAX_MESSAGE_AGE_HOURS": bad})


def ok_response():
    return MagicMock(status_code=200)


class TestNotifier:
    def test_메시지_형식(self):
        post = MagicMock(return_value=ok_response())
        n = Notifier("123:SECRET-TOKEN", "42", "Mac mini", post=post)
        n.started("제목")
        n.completed("채널/제목 [id].mp4", already_existed=False)
        n.completed("채널/제목 [id].mp4", already_existed=True)
        n.failed("제목", "Private video", will_retry=False)
        n.failed("제목", "HTTP Error 503", will_retry=True)
        texts = [c.kwargs["json"]["text"] for c in post.call_args_list]
        assert texts == [
            "💻 [Mac mini] 다운로드 시작\n제목",
            "✅ Google Drive 저장 완료\n채널/제목 [id].mp4",
            "✅ Google Drive 저장 완료 (이미 저장된 파일)\n채널/제목 [id].mp4",
            "⚠️ [Mac mini] 다운로드 실패: Private video\n제목\n다시 시도하지 않습니다.",
            "⚠️ [Mac mini] 다운로드 실패: HTTP Error 503\n제목\n다른 기기 또는 잠시 후 다시 시도합니다.",
        ]
        first = post.call_args_list[0]
        assert first.args[0] == "https://api.telegram.org/bot123:SECRET-TOKEN/sendMessage"
        assert first.kwargs["json"]["chat_id"] == "42"
        assert first.kwargs["timeout"] == 10

    def test_API_오류는_예외_없이_False와_로그(self, caplog):
        res = MagicMock(status_code=400)
        res.json.return_value = {"description": "Bad Request: chat not found"}
        n = Notifier("123:SECRET-TOKEN", "42", "Mac mini", post=MagicMock(return_value=res))
        assert n.started("t") is False
        assert "chat not found" in caplog.text

    def test_네트워크_오류는_예외_없이_False이고_토큰을_로그에_남기지_않는다(self, caplog):
        err = requests.ConnectionError("Max retries exceeded with url: /bot123:SECRET-TOKEN/sendMessage")
        n = Notifier("123:SECRET-TOKEN", "42", "Mac mini", post=MagicMock(side_effect=err))
        assert n.started("t") is False
        assert "ConnectionError" in caplog.text
        assert "SECRET-TOKEN" not in caplog.text
