#!/usr/bin/env bash
cd "$(dirname "$0")"
echo "=== 啟動台中建案廣告情報站 ==="
echo "請在瀏覽器打開：http://localhost:3000"
echo "（關閉此視窗或按 Control + C 即可停止）"
echo ""
(sleep 2 && open "http://localhost:3000") &
npm run serve
