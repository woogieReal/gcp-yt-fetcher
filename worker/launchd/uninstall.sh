#!/bin/bash
# LaunchAgent 등록을 해제하고 plist를 지운다. 처리 중이던 메시지는 반환되어 다른 Mac이 처리한다.
set -euo pipefail
LABEL="com.woogie.ytfetcher.worker"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || echo "실행 중인 워커가 없습니다"
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "해제 완료"
