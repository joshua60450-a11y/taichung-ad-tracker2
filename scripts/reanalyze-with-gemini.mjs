/**
 * 舊廣告補跑 Gemini 多模態 AI 分類腳本（支援看本機原圖、自動控速、斷點續跑、額度滿自動存檔）
 *
 * 使用方式：
 *   npm run reanalyze                   # 補跑所有還沒用 Gemini 分析過的舊廣告
 *   npm run reanalyze -- --limit=20     # 先試跑 20 則確認效果
 *   npm run reanalyze -- --all          # 強制重跑資料庫內全部廣告
 *   npm run reanalyze -- --delay=4500   # 自訂每則間隔毫秒數（預設 4200ms ≈ 14次/分，避開免費額度限流）
 *   npm run reanalyze -- --push         # 跑完自動 git commit & push 更新線上網頁
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeAdWithGemini, inferTaichungDistrict } from './analyze-with-gemini.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_FILE = path.resolve(ROOT_DIR, 'web/data/ads.json');
const ENV_FILE = path.resolve(ROOT_DIR, '.env');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getTaipeiNowIso() {
  const now = new Date();
  const tw = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return tw.toISOString().replace('Z', '+08:00');
}

async function loadDotEnv() {
  try {
    const content = await fs.readFile(ENV_FILE, 'utf-8');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // 沒有 .env 時直接使用環境變數
  }
}

function parseCliArgs(argv) {
  const opts = {
    all: false,
    push: false,
    prune: false,
    limit: Number(process.env.REANALYZE_LIMIT || 0),
    delayMs: Number(process.env.REANALYZE_DELAY_MS || 4200),
    saveEvery: 10,
  };

  for (const arg of argv) {
    if (arg === '--all') opts.all = true;
    else if (arg === '--push') opts.push = true;
    else if (arg === '--prune') opts.prune = true;
    else if (arg.startsWith('--limit=')) opts.limit = Number(arg.slice('--limit='.length)) || 0;
    else if (arg.startsWith('--delay=')) opts.delayMs = Math.max(500, Number(arg.slice('--delay='.length)) || 4200);
    else if (arg.startsWith('--save-every=')) {
      opts.saveEvery = Math.max(1, Number(arg.slice('--save-every='.length)) || 10);
    }
  }
  return opts;
}

function classifyApiError(err) {
  const msg = String(err?.message || err || '');
  const status = Number(err?.status || err?.code || 0);

  if (status === 401 || status === 403 || /API key not valid|UNAUTHENTICATED|PERMISSION_DENIED|ACCESS_TOKEN/i.test(msg)) {
    return { kind: 'auth', message: msg };
  }
  if (status === 404 || /NOT_FOUND|no longer available/i.test(msg)) {
    return { kind: 'model', message: msg };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit|429/i.test(msg)) {
    const isDaily = /per day|daily|GenerateRequestsPerDay|limit:\s*0/i.test(msg);
    return { kind: isDaily ? 'daily_quota' : 'rate_limit', message: msg };
  }
  if (status >= 500 || /503|UNAVAILABLE|overloaded|ETIMEDOUT|fetch failed/i.test(msg)) {
    return { kind: 'transient', message: msg };
  }
  return { kind: 'other', message: msg };
}

async function analyzeWithRetry(ad) {
  const retryWaits = [15000, 35000, 65000];
  let attempt = 0;

  while (true) {
    try {
      return await analyzeAdWithGemini(ad, { throwOnError: true });
    } catch (err) {
      const info = classifyApiError(err);
      if (info.kind === 'auth' || info.kind === 'model' || info.kind === 'daily_quota') {
        err._fatalKind = info.kind;
        throw err;
      }
      if ((info.kind === 'rate_limit' || info.kind === 'transient') && attempt < retryWaits.length) {
        const waitSec = Math.round(retryWaits[attempt] / 1000);
        console.log(`  ⏳ 遇到暫時限流/忙碌，等待 ${waitSec} 秒後重試（第 ${attempt + 1}/${retryWaits.length} 次）...`);
        await sleep(retryWaits[attempt]);
        attempt += 1;
        continue;
      }
      if (info.kind === 'rate_limit') {
        err._fatalKind = 'quota_exhausted';
      }
      throw err;
    }
  }
}

async function saveDb(db) {
  db.meta = {
    ...(db.meta || {}),
    total_ads: db.ads.length,
    ai_mode: 'gemini_multimodal',
    last_reanalyzed_at: getTaipeiNowIso(),
  };
  await fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2), 'utf-8');
}

function pushUpdatesToGitHub(updatedCount) {
  console.log('\n[Git] 正在推送 Gemini 重新分類結果至 GitHub Pages...');
  try {
    execSync('git add web/data/ads.json', { cwd: ROOT_DIR, stdio: 'inherit' });
    const status = execSync('git status --porcelain web/data/ads.json', { cwd: ROOT_DIR }).toString().trim();
    if (!status) {
      console.log('[Git] web/data/ads.json 無變更，略過推送。');
      return;
    }
    const msg = `🤖 Gemini AI 補跑重分類 ${updatedCount} 則台中建案廣告`;
    execSync(`git commit -m "${msg}"`, { cwd: ROOT_DIR, stdio: 'inherit' });
    execSync('git push', { cwd: ROOT_DIR, stdio: 'inherit' });
    console.log('✅ 已推送完成！約 30 秒後線上網頁即會更新。');
  } catch (err) {
    console.warn('⚠️ Git 自動推送失敗（本機檔案已存檔，你可稍後手動執行 git add web/data/ads.json && git commit -m "AI重分類" && git push）：', err.message);
  }
}

async function main() {
  await loadDotEnv();
  const opts = parseCliArgs(process.argv.slice(2));

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const modelName = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();

  if (!apiKey) {
    console.error('❌ 找不到 GEMINI_API_KEY！請先在 .env 填入你的 Gemini API Key。');
    process.exit(1);
  }
  if (apiKey.includes('GEMINI_MODEL=') || /\s/.test(apiKey)) {
    console.error('❌ 偵測到 .env 裡的 GEMINI_API_KEY 格式異常（可能和 GEMINI_MODEL 黏在同一行），請先分行存檔。');
    process.exit(1);
  }

  let db;
  try {
    db = JSON.parse(await fs.readFile(DATA_FILE, 'utf-8'));
  } catch (err) {
    console.error(`❌ 無法讀取 ${DATA_FILE}:`, err.message);
    process.exit(1);
  }

  if (!Array.isArray(db.ads) || db.ads.length === 0) {
    console.log('ℹ️ 資料庫目前沒有廣告需要分析。');
    return;
  }

  const allTargets = opts.all
    ? db.ads
    : db.ads.filter((ad) => ad.ai_source !== 'gemini');

  const alreadyDone = db.ads.length - allTargets.length;
  const targets = opts.limit > 0 ? allTargets.slice(0, opts.limit) : allTargets;

  console.log(`==================================================`);
  console.log(`🤖 Gemini 多模態舊廣告補跑分類（模型：${modelName}）`);
  console.log(`📊 總廣告數：${db.ads.length}｜已完成 Gemini：${alreadyDone}｜待處理：${allTargets.length}`);
  if (opts.limit > 0) console.log(`🎯 本次上限：${targets.length} 則（--limit=${opts.limit}）`);
  console.log(`⏱️  每則間隔：${opts.delayMs} ms（每 ${opts.saveEvery} 則自動存檔，按 Ctrl+C 可隨時安全中斷）`);
  console.log(`==================================================\n`);

  if (targets.length === 0) {
    console.log('✅ 所有廣告皆已完成 Gemini AI 分析！（若想強制全部重跑，請加 --all）');
    return;
  }

  let updatedCount = 0;
  let failedCount = 0;
  let imageUsedCount = 0;
  let flaggedNonTaichung = 0;
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let totalThoughtTokens = 0;
  let totalAllTokens = 0;
  let interrupted = false;
  let dirtySinceSave = 0;
  const prunedIds = new Set();

  const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');
  const formatUsageTag = (u) => {
    if (!u || !u.totalTokenCount) return '';
    const thinkPart = u.thoughtsTokenCount > 0 ? ` / think ${fmtNum(u.thoughtsTokenCount)}` : '';
    return `｜tokens: in ${fmtNum(u.promptTokenCount)} / out ${fmtNum(u.candidatesTokenCount)}${thinkPart} (共 ${fmtNum(
      u.totalTokenCount
    )})`;
  };

  const handleSignal = () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    console.log('\n🛑 收到中斷指令，正在安全存檔目前進度...');
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  for (let i = 0; i < targets.length; i++) {
    if (interrupted) break;
    const ad = targets[i];
    const progress = `[${i + 1}/${targets.length}]`;

    try {
      const analysis = await analyzeWithRetry(ad);
      const u = analysis.usage;
      if (u) {
        totalPromptTokens += u.promptTokenCount || 0;
        totalOutputTokens += u.candidatesTokenCount || 0;
        totalThoughtTokens += u.thoughtsTokenCount || 0;
        totalAllTokens += u.totalTokenCount || 0;
      }
      const usageTag = formatUsageTag(u);

      let prunedThis = false;
      if (!analysis.is_taichung_project) {
        flaggedNonTaichung += 1;
        if (opts.prune && !ad.from_watchlist) {
          prunedIds.add(ad.ad_id);
          console.log(`${progress} 🗑️ Gemini 判定非台中建案，移除：${ad.page_name || ad.project_name}${usageTag}`);
          dirtySinceSave += 1;
          prunedThis = true;
        }
      }

      if (!prunedThis) {
        // 保留原有有效行政區，避免圖片無地名時退回「台中市」
        const prevDistrict = ad.district && ad.district !== '台中市' ? ad.district : '';
        const nextDistrict =
          analysis.district && analysis.district !== '台中市'
            ? analysis.district
            : prevDistrict || inferTaichungDistrict(`${ad.page_name || ''} ${ad.ad_copy || ''} ${ad.link_title || ''}`);

        ad.project_name = analysis.project_name || ad.project_name || ad.page_name;
        ad.developer = analysis.developer || ad.developer || '未標示';
        ad.district = nextDistrict || '台中市';
        ad.zone = analysis.zone && analysis.zone !== '一般市區' ? analysis.zone : ad.zone || '一般市區';
        ad.primary_appeal = analysis.primary_appeal;
        ad.secondary_appeals = analysis.secondary_appeals;
        ad.room_types = analysis.room_types !== '未標示' ? analysis.room_types : ad.room_types || '未標示';
        ad.price_highlight =
          analysis.price_highlight !== '未公開價格' ? analysis.price_highlight : ad.price_highlight || '未公開價格';
        ad.cta_type = analysis.cta_type || ad.cta_type || '預約賞屋';
        ad.ai_summary = analysis.ai_summary || ad.ai_summary;
        ad.ai_source = 'gemini';
        ad.ai_model = analysis.ai_model || modelName;
        ad.ai_analyzed_at = getTaipeiNowIso();

        updatedCount += 1;
        dirtySinceSave += 1;
        if (analysis.used_image) imageUsedCount += 1;

        const secText = ad.secondary_appeals.length ? `｜次：${ad.secondary_appeals.join('、')}` : '';
        const imgTag = analysis.used_image ? '🖼️' : '📝';
        console.log(`${progress} ✅ ${imgTag} ${ad.project_name}｜主：${ad.primary_appeal}${secText}${usageTag}`);
      }

      if (dirtySinceSave >= opts.saveEvery) {
        if (prunedIds.size > 0) {
          db.ads = db.ads.filter((item) => !prunedIds.has(item.ad_id));
          prunedIds.clear();
        }
        await saveDb(db);
        dirtySinceSave = 0;
        console.log(
          `   💾 已自動存檔進度（累計完成 ${alreadyDone + updatedCount} / ${db.ads.length} 則｜本輪累計 tokens：${fmtNum(
            totalAllTokens
          )}）`
        );
      }
    } catch (err) {
      const fatal = err?._fatalKind;
      if (fatal === 'auth') {
        console.error('\n❌ Gemini API Key 驗證失敗（401/403），已停止執行：', err.message);
        console.error('👉 請檢查 ~/taichung-ad-tracker/.env 的 GEMINI_API_KEY 是否正確。');
        break;
      }
      if (fatal === 'model') {
        console.error(`\n❌ 模型「${modelName}」不可用（404），已停止執行：`, err.message);
        console.error('👉 請檢查 .env 的 GEMINI_MODEL 設定（例如 gemini-3.5-flash-lite）。');
        break;
      }
      if (fatal === 'daily_quota' || fatal === 'quota_exhausted') {
        console.warn('\n⏸️ Gemini 免費方案今日／目前額度已用完，已自動安全存檔！');
        console.warn('   錯誤細節：', err.message);
        console.warn(`   目前已累計完成 ${alreadyDone + updatedCount} / ${db.ads.length} 則，明天或稍後再執行 npm run reanalyze 即可自動從斷點繼續。`);
        break;
      }
      failedCount += 1;
      console.warn(`${progress} ⚠️ 廣告 ${ad.ad_id}（${ad.page_name}）分析失敗，暫先跳過：${err.message}`);
    }

    if (i < targets.length - 1 && !interrupted) {
      await sleep(opts.delayMs);
    }
  }

  if (prunedIds.size > 0) {
    db.ads = db.ads.filter((item) => !prunedIds.has(item.ad_id));
  }

  if (dirtySinceSave > 0 || updatedCount > 0) {
    await saveDb(db);
    console.log('\n💾 最終進度已寫入 web/data/ads.json');
  }

  const remaining = db.ads.filter((a) => a.ai_source !== 'gemini').length;
  const processedRequests = updatedCount + (opts.prune ? flaggedNonTaichung : 0);
  const avgTokens = processedRequests > 0 ? Math.round(totalAllTokens / processedRequests) : 0;
  console.log(`\n================== 補跑結果摘要 ==================`);
  console.log(`✅ 本次 Gemini 成功分析：${updatedCount} 則（其中 ${imageUsedCount} 則含原圖多模態判讀）`);
  if (totalAllTokens > 0) {
    const thinkSummary = totalThoughtTokens > 0 ? ` / think ${fmtNum(totalThoughtTokens)}` : '';
    console.log(
      `🔢 本次 Token 消耗：in ${fmtNum(totalPromptTokens)} / out ${fmtNum(totalOutputTokens)}${thinkSummary}｜總計 ${fmtNum(
        totalAllTokens
      )} tokens（平均 ${fmtNum(avgTokens)} tokens／則）`
    );
  }
  if (failedCount > 0) console.log(`⚠️ 本次失敗跳過：${failedCount} 則`);
  if (flaggedNonTaichung > 0 && !opts.prune) {
    console.log(`ℹ️ Gemini 懷疑非台中建案：${flaggedNonTaichung} 則（未自動刪除，如需一併清除可加 --prune）`);
  }
  console.log(`📌 剩餘尚未用 Gemini 分析：${remaining} 則`);
  console.log(`==================================================`);

  if (opts.push && updatedCount > 0) {
    pushUpdatesToGitHub(updatedCount);
  }
}

main().catch((err) => {
  console.error('❌ 補跑腳本發生未預期錯誤：', err);
  process.exit(1);
});
