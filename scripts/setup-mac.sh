#!/usr/bin/env bash
# macOS 一鍵全新安裝腳本（裝套件 + 裝瀏覽器 + 更新 tc/tctrack 快捷指令 + 裝 10:00/18:00 排程 + 跑第一次抓取）
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"

echo "========================================"
echo "  台中建案廣告情報站 — 全新安裝開始"
echo "  安裝位置：$PROJECT_DIR"
echo "========================================"

echo ""
echo "[1/4] 安裝程式套件與 Playwright 瀏覽器..."
npm install
npx playwright install chromium

echo ""
echo "[2/4] 設定永久快捷指令 tc（開網站）與 tctrack（手動抓取）..."
ZSHRC="$HOME/.zshrc"
touch "$ZSHRC"
# 移除舊的 tc / tctrack 設定避免指向舊資料夾
grep -v "alias tc=" "$ZSHRC" | grep -v "alias tctrack=" > "${ZSHRC}.tmp" || true
mv "${ZSHRC}.tmp" "$ZSHRC"
echo "alias tc='cd \"$PROJECT_DIR\" && npm run serve'" >> "$ZSHRC"
echo "alias tctrack='cd \"$PROJECT_DIR\" && npm run track'" >> "$ZSHRC"

echo ""
echo "[3/4] 安裝每天台灣時間 10:00 與 18:00 自動背景排程..."
bash "$PROJECT_DIR/scripts/install-schedule-mac.sh"

echo ""
echo "[4/4] 開始執行第一次完整台中建案抓取（含階段二自動展開同粉專廣告）..."
npm run track

echo ""
echo "========================================"
echo "  ✅ 全部安裝與第一次抓取完成！"
echo "  請執行：source ~/.zshrc && tc"
echo "  再打開瀏覽器前往 http://localhost:3000"
echo "========================================"
