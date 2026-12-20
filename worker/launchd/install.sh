#!/bin/bash
# 이 Mac에 워커를 LaunchAgent로 등록(또는 갱신)하고 바로 시작한다.
#   사전 조건: worker/.venv 생성·의존성 설치, worker/.env 작성, gcloud auth application-default login
#   사용: worker/launchd/install.sh
set -euo pipefail

LABEL="com.woogie.ytfetcher.worker"
WORKER_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON="$WORKER_DIR/.venv/bin/python"
TEMPLATE="$WORKER_DIR/launchd/$LABEL.plist"
TARGET="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_FILE="$HOME/Library/Logs/ytfetcher-worker.log"
DOMAIN="gui/$(id -u)"

[ -x "$PYTHON" ] || { echo "가상환경이 없습니다: $PYTHON (README의 워커 설치 절차 참고)"; exit 1; }
[ -f "$WORKER_DIR/.env" ] || { echo "$WORKER_DIR/.env가 없습니다 (.env.example 참고)"; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg가 없습니다 (brew install ffmpeg)"; exit 1; }

# JS 챌린지 런타임(deno/node/bun)과 ffmpeg가 있는 디렉터리를 PATH 앞쪽에 둔다.
RUNTIME_PATH=""
for bin in deno node bun quickjs ffmpeg; do
  if p="$(command -v "$bin" 2>/dev/null)"; then
    dir="$(dirname "$p")"
    case ":$RUNTIME_PATH:" in *":$dir:"*) ;; *) RUNTIME_PATH="${RUNTIME_PATH:+$RUNTIME_PATH:}$dir" ;; esac
  fi
done
if ! command -v deno >/dev/null && ! command -v node >/dev/null && ! command -v bun >/dev/null; then
  echo "경고: JS 런타임(deno/node/bun)이 없어 대부분의 영상 다운로드가 실패할 수 있습니다."
fi
for dir in /opt/homebrew/bin /usr/local/bin /usr/bin /bin; do
  case ":$RUNTIME_PATH:" in *":$dir:"*) ;; *) RUNTIME_PATH="${RUNTIME_PATH:+$RUNTIME_PATH:}$dir" ;; esac
done

mkdir -p "$(dirname "$TARGET")" "$(dirname "$LOG_FILE")"
sed -e "s|__PYTHON__|$PYTHON|g" \
    -e "s|__WORKER_DIR__|$WORKER_DIR|g" \
    -e "s|__PATH__|$RUNTIME_PATH|g" \
    -e "s|__LOG_FILE__|$LOG_FILE|g" \
    "$TEMPLATE" > "$TARGET"
plutil -lint "$TARGET" >/dev/null

# 이미 등록돼 있으면 내리고 다시 올린다 (코드·설정 갱신 반영).
# bootout은 비동기라 서비스가 완전히 내려가기 전에 bootstrap하면 "5: Input/output error"가 난다.
if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  for _ in $(seq 1 30); do
    launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break
    sleep 1
  done
fi
launchctl bootstrap "$DOMAIN" "$TARGET"
launchctl kickstart -k "$DOMAIN/$LABEL"

echo "등록 완료: $TARGET"
echo "PATH: $RUNTIME_PATH"
echo "로그: tail -f \"$LOG_FILE\""
