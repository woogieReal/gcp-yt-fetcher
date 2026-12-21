"""yt-dlp로 iOS Google Drive 앱에서 바로 재생되는 H.264 + AAC MP4(최대 1080p)를 받는다.

yt-music-downloader의 ytmd/downloader.py에서 macOS PATH 보정과 get_js_challenge_opts()를 그대로 가져오고,
오디오 추출·태깅 후처리 대신 비디오+오디오 병합(MP4)으로 바꿨다.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict

import yt_dlp
from yt_dlp.utils import DownloadError

log = logging.getLogger(__name__)

# Adjust PATH on macOS to find homebrew's ffmpeg/ffprobe (yt-music-downloader 그대로)
if sys.platform == "darwin":
    extra_paths = ["/opt/homebrew/bin", "/usr/local/bin"]
    current_path = os.environ.get("PATH", "")
    paths = current_path.split(os.pathsep)
    path_changed = False
    for p in extra_paths:
        if p not in paths and os.path.exists(p):
            paths.append(p)
            path_changed = True
    if path_changed:
        os.environ["PATH"] = os.pathsep.join(paths)


# iOS Drive 앱이 바로 재생하는 조합으로 고정: H.264(avc1) 영상 + AAC(m4a) 음성, 1080p 이하.
# "1080p"는 짧은 변 기준이다. height<=1080으로 거르면 세로 영상(Shorts, 1080x1920)이 480p로 떨어지므로
# 긴 변을 1920 이하로 제한하고(1440p·4K 제외), 짧은 변(res) 1080에 가까운 것을 우선 고른다.
MAX_LONG_SIDE = 1920
_LIMIT = f"[vcodec^=avc1][width<={MAX_LONG_SIDE}][height<={MAX_LONG_SIDE}]"
VIDEO_FORMAT = f"bestvideo[ext=mp4]{_LIMIT}+bestaudio[ext=m4a]/best[ext=mp4]{_LIMIT}"
FORMAT_SORT = ["res:1080"]
# 채널 하위폴더 없이 평평하게 저장한다. 파일명에 채널명과 videoId를 넣어
# 같은 영상이 다시 와도 같은 파일이 되게 한다 (중복 전달 멱등성).
OUTPUT_TEMPLATE = "%(channel)s - %(title)s [%(id)s].%(ext)s"
TEMP_DIR = Path(tempfile.gettempdir()) / "ytfetcher-worker"


def get_js_challenge_opts() -> Dict[str, Any]:
    """
    YouTube 서명(signature)/n 챌린지 해결을 위한 JS 런타임 및 솔버 스크립트 설정.

    yt-dlp는 기본적으로 deno만 활성화하므로, 설치된 다른 런타임(node 등)을
    명시적으로 등록해야 한다. 런타임이 없거나 솔버 스크립트가 없으면
    대부분의 영상에서 "This video is not available" 오류가 발생한다.
    """
    js_runtimes = {}
    # yt-dlp 우선순위 순서: deno > node > quickjs > bun
    for runtime in ("deno", "node", "quickjs", "bun"):
        path = shutil.which(runtime)
        if path:
            js_runtimes[runtime] = {"path": path}

    opts: Dict[str, Any] = {
        # yt-dlp-ejs 패키지가 없을 경우 GitHub에서 솔버 스크립트를 받아오도록 허용
        "remote_components": ["ejs:github"],
    }
    if js_runtimes:
        opts["js_runtimes"] = js_runtimes
    return opts


@dataclass(frozen=True)
class DownloadResult:
    filepath: Path
    title: str
    channel: str
    already_existed: bool


class DownloadFailure(Exception):
    """다운로드 실패. permanent=True면 재시도해도 결과가 같다 (비공개·삭제 등)."""

    def __init__(self, reason: str, permanent: bool):
        super().__init__(reason)
        self.reason = reason
        self.permanent = permanent


# 재시도해도 같은 결과가 나오는 yt-dlp 오류. 그 밖의 오류(네트워크, 봇 확인 요구 등)는 일시 실패로 본다.
_PERMANENT_PATTERNS = [
    r"private video",
    r"video (is )?unavailable",
    r"this video has been removed",
    r"this video is no longer available",
    r"account associated with this video has been terminated",
    r"copyright",
    r"members[- ]only",
    r"join this channel",
    r"sign in to confirm your age",
    r"age[- ]restricted",
    r"available in your country",
    r"is not a valid url",
    r"incomplete youtube id",
]


def classify_error(message: str) -> bool:
    """오류 메시지가 영구 실패면 True."""
    lower = message.lower()
    return any(re.search(p, lower) for p in _PERMANENT_PATTERNS)


def _clean_reason(message: str) -> str:
    # yt-dlp 메시지의 "ERROR: [youtube] xxx: " 접두어와 ANSI 색 코드를 정리한다.
    text = re.sub(r"\x1b\[[0-9;]*m", "", message)
    text = re.sub(r"^ERROR:\s*", "", text.strip())
    return text[:300]


def build_ydl_opts(drive_path: Path, progress_hook: Callable[[dict], None] | None = None) -> Dict[str, Any]:
    opts: Dict[str, Any] = {
        "format": VIDEO_FORMAT,
        "format_sort": FORMAT_SORT,
        "merge_output_format": "mp4",
        "outtmpl": OUTPUT_TEMPLATE,
        # 완성본만 Drive 동기화 폴더에 두고, .part·분리 파일은 로컬 임시 폴더에서 처리한다.
        "paths": {"home": str(drive_path), "temp": str(TEMP_DIR)},
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "updatetime": False,
        # 실패를 예외로 받아 분류해야 하므로 무시하지 않는다.
        "ignoreerrors": False,
        "retries": 5,
        "fragment_retries": 5,
    }
    if progress_hook:
        opts["progress_hooks"] = [progress_hook]
    opts.update(get_js_challenge_opts())
    return opts


def _progress_logger(video_id: str) -> Callable[[dict], None]:
    """진행률은 텔레그램 대신 로그로만 남긴다 (25% 단위)."""
    last = {"bucket": -1}

    def hook(d: dict) -> None:
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            if total:
                bucket = int(d.get("downloaded_bytes", 0) * 4 / total)
                if bucket > last["bucket"]:
                    last["bucket"] = bucket
                    log.info("download %s: %d%% (%s)", video_id, min(bucket * 25, 100), d.get("info_dict", {}).get("format_id"))
        elif d.get("status") == "finished":
            log.info("download %s: 형식 수신 완료 (%s)", video_id, d.get("info_dict", {}).get("format_id"))

    return hook


def download(video_id: str, drive_path: Path, ydl_factory: Callable[[dict], Any] = yt_dlp.YoutubeDL) -> DownloadResult:
    """영상을 받아 drive_path/{채널명} - {제목} [{videoId}].mp4로 저장한다. 실패하면 DownloadFailure."""
    url = f"https://www.youtube.com/watch?v={video_id}"
    TEMP_DIR.mkdir(parents=True, exist_ok=True)
    opts = build_ydl_opts(drive_path, _progress_logger(video_id))
    try:
        with ydl_factory(opts) as ydl:
            info = ydl.extract_info(url, download=False)
            if not info:
                raise DownloadFailure("영상 정보를 가져오지 못했습니다", permanent=False)
            if info.get("live_status") in ("is_upcoming", "is_live"):
                # 예정된 프리미어·진행 중 라이브는 끝난 뒤 다시 시도한다.
                raise DownloadFailure(f"아직 다운로드할 수 없는 영상입니다 ({info.get('live_status')})", permanent=False)
            filepath = Path(ydl.prepare_filename(info)).with_suffix(".mp4")
            already = filepath.exists()
            if not already:
                ydl.process_ie_result(info, download=True)
            if not filepath.exists():
                raise DownloadFailure("다운로드 후 파일을 찾지 못했습니다", permanent=False)
            return DownloadResult(
                filepath=filepath,
                title=str(info.get("title") or video_id),
                channel=str(info.get("channel") or info.get("uploader") or ""),
                already_existed=already,
            )
    except DownloadFailure:
        raise
    except DownloadError as e:
        reason = _clean_reason(str(e))
        raise DownloadFailure(reason, permanent=classify_error(reason)) from e
    except OSError as e:
        # 디스크·권한 문제 등은 다른 Mac에서 성공할 수 있으므로 일시 실패로 본다.
        raise DownloadFailure(f"파일 처리 오류: {e.strerror or e}", permanent=False) from e
