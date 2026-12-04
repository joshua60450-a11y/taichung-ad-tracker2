#!/usr/bin/env bash
cd "$(dirname "$0")"
echo "=== 開始抓取最新台中建案廣告（FB / IG / Threads）==="
npm run track
echo ""
echo "✅ 抓取與分析完成！可以關閉此視窗或開啟 啟動網站.command 查看結果。"
read -n 1 -s -r -p "按任意鍵關閉視窗..."
