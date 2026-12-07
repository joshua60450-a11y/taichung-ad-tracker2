/**
 * 一鍵清理與修正工具：
 * 1. 清除 web/data/ads.json 內「非台中」或「非建案」的舊資料
 * 2. 重新校正先前誤判為「台中市」或錯判行政區的建案歸屬
 * 使用方式：npm run clean
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStrictlyTaichungProject, inferTaichungDistrict } from './analyze-with-gemini.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.resolve(__dirname, '../web/data/ads.json');

async function main() {
  const raw = await fs.readFile(DATA_FILE, 'utf-8');
  const db = JSON.parse(raw);
  const before = db.ads.length;

  const kept = [];
  const removed = [];
  let fixedDistricts = 0;

  for (const ad of db.ads) {
    if (isStrictlyTaichungProject(ad)) {
      const inferred = inferTaichungDistrict(`${ad.page_name || ''} ${ad.ad_copy || ''} ${ad.link_title || ''}`);
      if (inferred !== '台中市' && ad.district !== inferred) {
        ad.district = inferred;
        fixedDistricts += 1;
      }
      kept.push(ad);
    } else {
      removed.push(ad);
    }
  }

  db.ads = kept;
  if (db.meta) db.meta.total_ads = kept.length;
  await fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2), 'utf-8');

  console.log(`=== 台中建案嚴格清理與行政區校正完成 ===`);
  console.log(
    `原本：${before} 則 → 保留：${kept.length} 則（移除 ${removed.length} 則外縣市/非建案，校正 ${fixedDistricts} 則行政區）`
  );
  if (removed.length > 0) {
    console.log('已移除清單：');
    for (const r of removed.slice(0, 20)) {
      console.log(`  - ${r.page_name || r.project_name}（${r.district || '未知'}）`);
    }
    if (removed.length > 20) console.log(`  ...及其他 ${removed.length - 20} 則`);
  }
}

main().catch((err) => {
  console.error('清理失敗:', err.message);
  process.exit(1);
});
