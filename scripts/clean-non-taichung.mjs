/**
 * 一鍵清理與修正工具（支援 --dry-run 預覽、--drop-unverified 一鍵清除未經 AI 驗證的規則入庫雜訊）：
 * 1. 清除 web/data/ads.json 內「非台中」或「非建案」的雜訊資料
 * 2. 加上 --drop-unverified 時，額外清除所有未經 Gemini AI 審核（ai_source !== 'gemini'）的新廣告（保留手動指定的 WATCHLIST 粉專）
 * 3. 保護同粉專已有 Gemini 驗證真實建案廣告的短文案／純圖影廣告，不誤刪真實建案
 * 4. 僅補齊缺少或為「台中市」的行政區，絕不覆蓋 Gemini 已判讀出的行政區
 *
 * 使用方式：
 *   npm run clean:preview      # 只預覽會刪哪些與原因，不改動檔案
 *   npm run clean              # 僅依嚴格規則清理
 *   npm run clean:drop-rule    # 一鍵清除規則違規 + 所有未經 Gemini 驗證的 rule 廣告（3 秒恢復 100% 純淨）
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
  const dropUnverified = process.argv.includes('--drop-unverified');
  const raw = await fs.readFile(DATA_FILE, 'utf-8');
  const db = JSON.parse(raw);
  const before = db.ads.length;
  const beforeGemini = db.ads.filter((a) => a.ai_source === 'gemini').length;
  const beforeUnverified = before - beforeGemini;

  const verifiedPageIds = buildVerifiedProjectPageIds(db.ads);
  const kept = [];
  const removed = [];
  let fixedDistricts = 0;

  for (const ad of db.ads) {
    const check = explainTaichungProjectCheck(ad, { verifiedPageIds });
    if (!check.ok) {
      removed.push({ ad, reason: check.reason });
      continue;
    }

    if (dropUnverified && ad.ai_source !== 'gemini' && !ad.from_watchlist) {
      removed.push({ ad, reason: '未經 Gemini AI 驗證（ai_source=rule）' });
      continue;
    }

    // 保留 Gemini 已判讀出的明確行政區；僅在未知或「台中市」時自動補齊
    if (!ad.district || ad.district === '台中市') {
      const inferred = inferTaichungDistrict(`${ad.page_name || ''} ${ad.ad_copy || ''} ${ad.link_title || ''}`);
      if (inferred !== '台中市') {
        ad.district = inferred;
        fixedDistricts += 1;
      }
    }
    kept.push(ad);
  }

  if (!dryRun) {
    db.ads = kept;
    if (db.meta) db.meta.total_ads = kept.length;
    await fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2), 'utf-8');
  }

  const keptGemini = kept.filter((a) => a.ai_source === 'gemini').length;
  const keptUnverified = kept.length - keptGemini;

  console.log(
    dryRun
      ? `=== 【預覽模式 --dry-run，尚未刪除任何資料】 ===`
      : dropUnverified
        ? `=== 台中建案嚴格清理完成（含清除未經 Gemini 驗證廣告） ===`
        : `=== 台中建案嚴格清理與行政區補齊完成 ===`
  );
  console.log(`原本來源分布：Gemini 已驗證 ${beforeGemini} 則｜未經 Gemini 規則入庫 ${beforeUnverified} 則`);
  console.log(
    `原本：${before} 則 → ${dryRun ? '預計保留' : '保留'}：${kept.length} 則（${
      dryRun ? '預計移除' : '移除'
    } ${removed.length} 則，補齊 ${fixedDistricts} 則未知行政區）`
  );
  console.log(
    `${dryRun ? '預計保留' : '保留'}分布：Gemini 已驗證 ${keptGemini} 則｜未經 Gemini 規則入庫 ${keptUnverified} 則${
      dropUnverified && keptUnverified > 0 ? '（皆為手動指定必抓粉專）' : ''
    }`
  );

  if (removed.length > 0) {
    console.log(dryRun ? '\n預計移除清單（含原因）：' : '\n已移除清單（含原因）：');
    if (removed.length <= 50) {
      for (const { ad, reason } of removed) {
        const name = ad.page_name || ad.project_name || ad.ad_id;
        console.log(`  - ${name}（${ad.district || '未知'}）→ ${reason}`);
      }
    } else {
      const grouped = new Map();
      for (const { ad, reason } of removed) {
        const name = ad.page_name || ad.project_name || ad.ad_id;
        const key = `${name}|||${reason}`;
        grouped.set(key, (grouped.get(key) || 0) + 1);
      }
      const rows = [...grouped.entries()].sort((a, b) => b[1] - a[1]);
      const showLimit = 60;
      for (const [key, count] of rows.slice(0, showLimit)) {
        const [name, reason] = key.split('|||');
        console.log(`  - ${name}（${count} 則）→ ${reason}`);
      }
      if (rows.length > showLimit) {
        console.log(`  ... 其餘 ${rows.length - showLimit} 個粉專已省略（共移除 ${removed.length} 則）`);
      }
    }
  } else {
    console.log('\n✅ 沒有偵測到需要移除的外縣市或非建案廣告！');
  }

  if (!dropUnverified && keptUnverified > 0) {
    console.log(
      `\n💡 提示：目前仍有 ${keptUnverified} 則未經 Gemini AI 審核的規則入庫廣告。` +
        `\n   - 想 3 秒直接清回 100% 純淨 AI 驗證資料：執行 npm run clean:drop-rule` +
        `\n   - 想保留並讓 Gemini 逐則看圖審核淘汰雜訊：執行 npm run reanalyze -- --prune --push`
    );
  }
}

main().catch((err) => {
  console.error('清理失敗:', err.message);
  process.exit(1);
});
