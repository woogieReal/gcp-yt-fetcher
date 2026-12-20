"""텔레그램 상태 알림. 알림 실패가 다운로드 처리를 막지 않도록 예외를 삼키고 로그만 남긴다."""

from __future__ import annotations

import logging
from typing import Any, Callable

import requests

log = logging.getLogger(__name__)


class Notifier:
    def __init__(self, bot_token: str, chat_id: str, device_name: str, post: Callable[..., Any] = requests.post):
        self._url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
        self._chat_id = chat_id
        self.device_name = device_name
        self._post = post

    def send(self, text: str) -> bool:
        try:
            res = self._post(
                self._url,
                json={"chat_id": self._chat_id, "text": text, "link_preview_options": {"is_disabled": True}},
                timeout=10,
            )
            if res.status_code != 200:
                description = ""
                try:
                    description = res.json().get("description", "")
                except ValueError:
                    pass
                log.error("텔레그램 알림 실패 (status %s): %s", res.status_code, description)
                return False
            return True
        except requests.RequestException as e:
            # 예외 메시지에는 토큰이 들어간 URL이 포함될 수 있어 종류만 남긴다.
            log.error("텔레그램 알림 실패: %s", type(e).__name__)
            return False

    def started(self, title: str) -> bool:
        return self.send(f"💻 [{self.device_name}] 다운로드 시작\n{title}")

    def completed(self, relative_path: str, already_existed: bool) -> bool:
        suffix = " (이미 저장된 파일)" if already_existed else ""
        return self.send(f"✅ Google Drive 저장 완료{suffix}\n{relative_path}")

    def failed(self, title: str, reason: str, will_retry: bool) -> bool:
        tail = "다른 기기 또는 잠시 후 다시 시도합니다." if will_retry else "다시 시도하지 않습니다."
        return self.send(f"⚠️ [{self.device_name}] 다운로드 실패: {reason}\n{title}\n{tail}")
