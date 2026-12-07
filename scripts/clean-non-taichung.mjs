/**
 * 一鍵清理與修正工具（支援 --dry-run 預覽與詳細排除原因）：
 * 1. 清除 web/data/ads.json 內「非台中」或「非建案」的雜訊資料
 * 2. 保護同粉專已有真實建案廣告的短文案／純圖影廣告，不誤刪真實建案
 * 3. 僅補齊缺少或為「台中市」的行政區，絕不覆蓋 Gemini 已判讀出的行政區
 *
 * 使用方式：
 *   npm run clean:preview   # 只預覽會刪哪些與原因，不改動檔案
 *   npm run clean           # 正式執行清理
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildVerifiedProjectPageIds,
  explainTaichungProjectCheck,
  inferTaichungDistrict,
} from './analyze-with-gemini.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.resolve(__dirname, '../web/data/ads.json');

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const raw = await fs.readFile(DATA_FILE, 'utf-8');
  const db = JSON.parse(raw);
  const before = db.ads.length;

  const verifiedPageIds = buildVerifiedProjectPageIds(db.ads);
  const kept = [];
  const removed = [];
  let fixedDistricts = 0;

  for (const ad of db.ads) {
    const check = explainTaichungProjectCheck(ad, { verifiedPageIds });
    if (check.ok) {
      // 保留 Gemini 已判讀出的明確行政區；僅在未知或「台中市」時自動補齊
      if (!ad.district || ad.district === '台中市') {
        const inferred = inferTaichungDistrict(`${ad.page_name || ''} ${ad.ad_copy || ''} ${ad.link_title || ''}`);
        if (inferred !== '台中市') {
          ad.district = inferred;
          fixedDistricts += 1;
        }
      }
      kept.push(ad);
    } else {
      removed.push({ ad, reason: check.reason });
    }
  }

  if (!dryRun) {
    db.ads = kept;
    if (db.meta) db.meta.total_ads = kept.length;
    await fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2), 'utf-8');
  }

  console.log(
    dryRun
      ? `=== 【預覽模式 --dry-run，尚未刪除任何資料】 ===`
      : `=== 台中建案嚴格清理與行政區補齊完成 ===`
  );
  console.log(
    `原本：${before} 則 → ${dryRun ? '預計保留' : '保留'}：${kept.length} 則（${
      dryRun ? '預計移除' : '移除'
    } ${removed.length} 則，補齊 ${fixedDistricts} 則未知行政區）`
  );

  if (removed.length > 0) {
    console.log(dryRun ? '\n預計移除清單（含原因）：' : '\n已移除清單（含原因）：');
    for (const { ad, reason } of removed) {
      const name = ad.page_name || ad.project_name || ad.ad_id;
      console.log(`  - ${name}（${ad.district || '未知'}）→ ${reason}`);
    }
  } else {
    console.log('\n✅ 沒有偵測到需要移除的外縣市或非建案廣告！');
  }
}

main().catch((err) => {
  console.error('清理失敗:', err.message);
  process.exit(1);
});
