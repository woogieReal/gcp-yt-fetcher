"""환경 변수 로드·검증. 값은 worker/.env(또는 이미 설정된 환경 변수)에서 읽는다."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

REQUIRED_KEYS = (
    "GCP_PROJECT_ID",
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "DRIVE_SYNC_PATH",
    "DEVICE_NAME",
)

ENV_FILE = Path(__file__).resolve().parent / ".env"


class ConfigError(Exception):
    """설정 오류. 메시지에는 변수 이름만 담고 값은 담지 않는다."""


@dataclass(frozen=True)
class Config:
    gcp_project_id: str
    subscription: str
    telegram_bot_token: str
    telegram_chat_id: str
    drive_sync_path: Path
    device_name: str
    max_message_age_hours: float


def load_config(env: Mapping[str, str] | None = None) -> Config:
    if env is None:
        # launchd에서 실행될 때도 같은 설정을 쓰도록 스크립트 옆의 .env를 읽는다. 이미 있는 환경 변수가 우선한다.
        from dotenv import load_dotenv

        load_dotenv(ENV_FILE, override=False)
        env = os.environ

    def get(key: str) -> str:
        return (env.get(key) or "").strip()

    missing = [key for key in REQUIRED_KEYS if not get(key)]
    if missing:
        raise ConfigError(f"필수 환경 변수가 없습니다: {', '.join(missing)}")

    age_raw = get("MAX_MESSAGE_AGE_HOURS") or "24"
    try:
        max_age = float(age_raw)
    except ValueError:
        raise ConfigError("MAX_MESSAGE_AGE_HOURS는 숫자여야 합니다") from None
    if max_age <= 0:
        raise ConfigError("MAX_MESSAGE_AGE_HOURS는 0보다 커야 합니다")

    return Config(
        gcp_project_id=get("GCP_PROJECT_ID"),
        subscription=get("PUBSUB_SUBSCRIPTION") or "yt-video-approved-worker",
        telegram_bot_token=get("TELEGRAM_BOT_TOKEN"),
        telegram_chat_id=get("TELEGRAM_CHAT_ID"),
        drive_sync_path=Path(get("DRIVE_SYNC_PATH")).expanduser(),
        device_name=get("DEVICE_NAME"),
        max_message_age_hours=max_age,
    )
