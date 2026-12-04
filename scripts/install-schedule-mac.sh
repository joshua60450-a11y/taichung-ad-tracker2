#!/usr/bin/env bash
# macOS launchd 一鍵排程安裝腳本（每天 10:00 與 18:00 自動執行）
# 使用方式：bash ./scripts/install-schedule-mac.sh

set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_PATH="$(which node)"
NODE_DIR="$(dirname "$NODE_PATH")"
PLIST_PATH="$HOME/Library/LaunchAgents/com.taichung.adtracker.plist"
LOG_DIR="$PROJECT_DIR/logs"

mkdir -p "$LOG_DIR" "$HOME/Library/LaunchAgents"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.taichung.adtracker</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${HOME}</string>
    <key>PATH</key>
    <string>${NODE_DIR}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_PATH}</string>
    <string>${PROJECT_DIR}/scripts/pipeline.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${PROJECT_DIR}</string>
  <key>StartCalendarInterval</key>
  <array>
    <dict>
      <key>Hour</key>
      <integer>10</integer>
      <key>Minute</key>
      <integer>0</integer>
    </dict>
    <dict>
      <key>Hour</key>
      <integer>18</integer>
      <key>Minute</key>
      <integer>0</integer>
    </dict>
  </array>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/stdout.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/stderr.log</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST_PATH" 2>/dev/null || true
launchctl load "$PLIST_PATH"

echo "✅ 已成功安裝 macOS 排程：com.taichung.adtracker"
echo "   執行時間：每天 10:00 與 18:00"
echo "   Node 路徑：${NODE_PATH}"
echo "   專案路徑：${PROJECT_DIR}"
echo "   紀錄檔位置：${LOG_DIR}/stdout.log"

if [[ "$PROJECT_DIR" == "$HOME/Documents"* || "$PROJECT_DIR" == "$HOME/Desktop"* || "$PROJECT_DIR" == "$HOME/Downloads"* ]]; then
  echo ""
  echo "⚠️  macOS 隱私權提醒：你的專案放在「文件 / 桌面 / 下載」受保護資料夾內。"
  echo "   若 10:00 / 18:00 背景排程在 logs/stderr.log 出現 Operation not permitted，"
  echo "   建議把整個資料夾移到個人家目錄（~/taichung-ad-tracker）後重跑一次本安裝腳本即可 100% 暢通！"
fi
