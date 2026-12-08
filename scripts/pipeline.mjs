/**
 * 台中建案廣告本機自動追蹤主排程管線（每天台灣時間 10:00 & 18:00 執行）
 *
 * 流程：
 * 1. 自動讀取專案根目錄 .env 設定
 * 2. 使用本機 Playwright 抓取 Meta 廣告檔案庫（FB / IG / Threads 真實付費廣告）
 * 3. 依 ad_id 去重：已存在廣告更新狀態與「已投放天數」；新廣告送交 Gemini AI 多模態分析並下載原圖
 * 4. 過濾非台中建案，寫回 web/data/ads.json
 * 5. 選配：若設定 AUTO_GIT_PUSH=true 自動推送至 GitHub Pages；若有 DISCORD_WEBHOOK_URL 則推播摘要
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fetchMetaAds, fetchPagesByIds } from './fetch-meta-ads.mjs';
import { SEARCH_KEYWORDS, WATCHLIST_PAGES } from './config.mjs';
import {
  analyzeAdWithGemini,
  areAllGeminiModelsExhausted,
  buildVerifiedProjectPageIds,
  isStrictlyTaichungProject,
  inferTaichungDistrict,
} from './analyze-with-gemini.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_FILE = path.resolve(ROOT_DIR, 'web/data/ads.json');
const CREATIVES_DIR = path.resolve(ROOT_DIR, 'web/assets/creatives');
const ENV_FILE = path.resolve(ROOT_DIR, '.env');

/**
 * 零依賴讀取 .env 檔（不覆蓋已從終端機傳入的環境變數）
 */
async function loadDotEnv() {
  try {
    const content = await fs.readFile(ENV_FILE, 'utf-8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // 沒有 .env 檔時略過
  }
}

async function downloadCreativeImage(adId, imageUrl) {
  if (!imageUrl) return null;
  try {
    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;
    const ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : 'jpg';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > 3 * 1024 * 1024) return null;
    await fs.mkdir(CREATIVES_DIR, { recursive: true });
    const filename = `${adId}.${ext}`;
    await fs.writeFile(path.join(CREATIVES_DIR, filename), buf);
    return `./assets/creatives/${filename}`;
  } catch {
    return null;
  }
}

async function downloadCreativeVideo(adId, videoUrl) {
  if (!videoUrl) return null;
  try {
    const res = await fetch(videoUrl, { signal: AbortSignal.timeout(25000) });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('video/') && !videoUrl.includes('.mp4')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > 25 * 1024 * 1024) return null; // 超過 25MB 略過避免硬碟膨脹
    await fs.mkdir(CREATIVES_DIR, { recursive: true });
    const filename = `${adId}.mp4`;
    await fs.writeFile(path.join(CREATIVES_DIR, filename), buf);
    return `./assets/creatives/${filename}`;
  } catch {
    return null;
  }
}

function getTaipeiISOString() {
  const now = new Date();
  const tzOffsetMs = 8 * 60 * 60 * 1000;
  return new Date(now.getTime() + tzOffsetMs).toISOString().replace('Z', '+08:00');
}

function calcDaysActive(startDateStr) {
  const start = new Date(startDateStr);
  if (Number.isNaN(start.getTime())) return 1;
  const diffMs = Date.now() - start.getTime();
  return Math.max(1, Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1);
}

async function loadExistingData() {
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return {
      meta: {
        last_updated: null,
        schedule_tw: ['10:00', '18:00'],
        source_mode: 'local_playwright',
        ai_mode: 'gemini_multimodal',
        total_runs: 0,
        last_run_new_count: 0,
        is_sample_data: false,
      },
      ads: [],
    };
  }
}

async function sendDiscordNotification(newAds, totalActive) {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl || newAds.length === 0) return;

  const lines = newAds.slice(0, 8).map(
    (ad) =>
      `• **${ad.project_name}**（${ad.district}｜${ad.zone}）\n  主訴求：\`${ad.primary_appeal}\`${
        ad.price_highlight && ad.price_highlight !== '未公開價格' ? `｜${ad.price_highlight}` : ''
      }`
  );

  const payload = {
    content: `🏗️ **台中建案廣告追蹤快報**（${getTaipeiISOString().slice(0, 16).replace('T', ' ')}）\n本次新發現 **${
      newAds.length
    }** 則真實台中建案廣告（總庫共 ${totalActive} 則）：\n\n${lines.join('\n')}`,
  };

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    console.log('[Notify] 已發送 Discord 摘要通知。');
  } catch (err) {
    console.warn('[Notify] Discord 通知發送失敗:', err.message);
  }
}

function autoGitPushIfEnabled() {
  if (process.env.AUTO_GIT_PUSH !== 'true') return;
  try {
    execSync('git add web/data/ads.json', { cwd: ROOT_DIR, stdio: 'pipe' });
    try {
      execSync('git add web/assets/creatives', { cwd: ROOT_DIR, stdio: 'pipe' });
    } catch {
      // 尚無圖片資料夾時略過
    }
    const status = execSync('git status --porcelain web/data/ads.json web/assets/creatives', {
      cwd: ROOT_DIR,
      encoding: 'utf-8',
    }).trim();

    if (!status) {
      console.log('[Git] 無資料變更，略過推送。');
      return;
    }

    const stamp = getTaipeiISOString().slice(0, 16).replace('T', ' ');
    execSync(`git commit -m "chore(data): 本機排程更新台中建案廣告 (${stamp})"`, {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    });
    execSync('git push', { cwd: ROOT_DIR, stdio: 'inherit' });
    console.log('[Git] 已自動推送至 GitHub，GitHub Pages 將於約 30 秒內更新完成。');
  } catch (err) {
    console.warn('[Git] 自動推送失敗（本機資料仍已安全存檔）:', err.message);
  }
}

async function main() {
  await loadDotEnv();
  console.log(`=== 台中建案廣告本機追蹤啟動（${getTaipeiISOString().slice(0, 16).replace('T', ' ')}）===`);

  const argv = process.argv.slice(2);
  const forcePush = argv.includes('--push');
  const singlePageIds = argv
    .filter((a) => a.startsWith('--page=') || /^\d{8,20}$/.test(a))
    .map((a) => a.replace(/^--page=/, '').trim())
    .filter(Boolean);

  const dryRun = process.env.DRY_RUN === 'true';
  const db = await loadExistingData();

  const existingById = new Map(db.ads.map((ad) => [ad.ad_id, ad]));
  const keywordLastRunMap = { ...(db.meta?.keyword_last_run || {}) };
  const expandedPagesMap = { ...(db.meta?.expanded_pages || {}) };
  const completedFullPages = new Set(); // 僅記錄「確定捲到底」的粉專，避免未捲完就誤把活著的廣告標成 ended！

  const recordPageCompletion = ({ page_id, adIds, reachedEnd }) => {
    const pid = String(page_id || '');
    if (!pid) return;
    if (reachedEnd && adIds.size > 0) {
      completedFullPages.add(pid);
    }
    expandedPagesMap[pid] = Date.now();
  };

  let fetchedAds = [];
  if (!dryRun) {
    if (singlePageIds.length > 0) {
      console.log(`[Pipeline] 單一粉專即時同步模式：${singlePageIds.join(', ')}`);
      const watchlistSet = new Set((WATCHLIST_PAGES || []).map((p) => String(p.page_id)));
      fetchedAds = await fetchPagesByIds(
        singlePageIds.map((id) => ({ page_id: id, label: `即時同步粉專 ${id}` })),
        {
          pageMaxScrolls: Number(process.env.PAGE_MAX_SCROLLS || 40),
          onPageCompleted: recordPageCompletion,
          markAsWatchlist: singlePageIds.every((id) => watchlistSet.has(id)),
        }
      );
    } else {
      const maxKeywordsPerRun = Number(process.env.MAX_KEYWORDS_PER_RUN ?? process.env.MAX_KEYWORDS ?? 40);
      // 依照「從未跑過 → 最久沒跑過」排序關鍵字，確保每次 10:00 / 18:00 輪流覆蓋全台中所有關鍵字與建商，永不卡在前 22 組！
      const sortedKeywords = [...SEARCH_KEYWORDS].sort(
        (a, b) => (keywordLastRunMap[a] || 0) - (keywordLastRunMap[b] || 0)
      );
      const selectedKeywords = maxKeywordsPerRun > 0 ? sortedKeywords.slice(0, maxKeywordsPerRun) : sortedKeywords;
      fetchedAds = await fetchMetaAds({
        keywords: selectedKeywords,
        onTargetCompleted: (kw) => {
          keywordLastRunMap[kw] = Date.now();
        },
        onPageCompleted: recordPageCompletion,
      });
    }
  }
  console.log(`[Pipeline] 本次抓取到 ${fetchedAds.length} 則公開付費廣告候選。`);

  const newlyAdded = [];
  const seenAdIdsThisRun = new Set();
  const nowTaipei = getTaipeiISOString();

  function buildAndSortAds() {
    const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
    const nowMs = Date.now();
    const allExisting = [...existingById.values()];
    const verifiedPageIds = buildVerifiedProjectPageIds(allExisting);
    const list = allExisting
      .filter((ad) => isStrictlyTaichungProject(ad, { verifiedPageIds }))
      .map((ad) => {
        // 僅當該粉專本次「確定捲到底」且有抓到活躍廣告，但這則舊廣告沒出現時，才判定為已下架
        const pid = ad.page_id ? String(ad.page_id) : null;
        let status = ad.status || 'active';
        if (seenAdIdsThisRun.has(ad.ad_id)) {
          status = 'active';
        } else if (pid && completedFullPages.has(pid)) {
          status = 'ended';
        } else if (singlePageIds.length === 0 && ad.last_seen_at) {
          const lastSeenMs = new Date(ad.last_seen_at).getTime();
          if (!Number.isNaN(lastSeenMs) && nowMs - lastSeenMs > FIVE_DAYS_MS) {
            status = 'ended';
          }
        }

        return {
          ...ad,
          status,
          days_active: status === 'active' ? calcDaysActive(ad.start_date) : ad.days_active,
        };
      });

    list.sort((a, b) => new Date(b.start_date) - new Date(a.start_date));
    return list;
  }

  async function saveCheckpoint() {
    if (dryRun) return [];
    const allAds = buildAndSortAds();
    const updatedDb = {
      meta: {
        ...(db.meta || {}),
        total_ads: allAds.length,
        last_updated: nowTaipei,
        schedule_tw: ['10:00', '18:00'],
        source_mode: 'local_playwright',
        ai_mode: process.env.GEMINI_API_KEY ? 'gemini_multimodal' : 'rule_based',
        total_runs: (db.meta?.total_runs || 0) + 1,
        last_run_new_count: newlyAdded.length,
        is_sample_data: false,
        expanded_pages: expandedPagesMap,
        keyword_last_run: keywordLastRunMap,
      },
      ads: allAds,
    };
    await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
    await fs.writeFile(DATA_FILE, JSON.stringify(updatedDb, null, 2), 'utf-8');
    return allAds;
  }

  const requireGemini =
    Boolean((process.env.GEMINI_API_KEY || '').trim()) && process.env.ALLOW_UNVERIFIED_RULE !== 'true';
  let preFilteredCount = 0;
  let ruleFallbackNewCount = 0;
  let skippedNoGeminiCount = 0;

  // 僅包含「確實經 Gemini 驗證」或「手動指定必抓粉專」的集合，供短前導文案信任判斷使用（絕不信任未審核候選！）
  const geminiVerifiedIds = buildVerifiedProjectPageIds(existingById.values(), { geminiOnly: true });
  for (const p of WATCHLIST_PAGES || []) {
    if (p?.page_id) geminiVerifiedIds.add(String(p.page_id));
  }

  async function ingestCandidates(candidates) {
    // 合併「現有資料庫＋本批候選」建構預篩用粉專集合，讓同粉專極短前導文案能進入 Gemini 審核而不被提前丟棄
    const combinedPool = [...existingById.values(), ...candidates];
    const batchVerifiedIds = buildVerifiedProjectPageIds(combinedPool);

    // 建立同粉專已知行政區對照表，讓極短影片前導文案自動繼承該建案的行政區
    const pageDistrictMap = new Map();
    for (const item of combinedPool) {
      const pid = item?.page_id ? String(item.page_id) : '';
      if (!pid || pageDistrictMap.has(pid)) continue;
      if (item.district && item.district !== '台中市') {
        pageDistrictMap.set(pid, item.district);
      } else {
        const inf = inferTaichungDistrict(`${item.page_name || ''} ${item.ad_copy || ''} ${item.link_title || ''}`);
        if (inf !== '台中市') pageDistrictMap.set(pid, inf);
      }
    }

    // 先更新已存在廣告；全新候選則「指定必抓優先 → 文案越長越先審」，讓同粉專完整文案先通過 Gemini 驗證再審極短前導影片
    const orderedCandidates = [...candidates].sort((a, b) => {
      const aExist = existingById.has(a.ad_id) ? 1 : 0;
      const bExist = existingById.has(b.ad_id) ? 1 : 0;
      if (aExist !== bExist) return bExist - aExist;
      const aWatch = a.from_watchlist ? 1 : 0;
      const bWatch = b.from_watchlist ? 1 : 0;
      if (aWatch !== bWatch) return bWatch - aWatch;
      const aLen = (a.ad_copy || '').length + (a.link_title || '').length;
      const bLen = (b.ad_copy || '').length + (b.link_title || '').length;
      return bLen - aLen;
    });

    let addedSinceCheckpoint = 0;
    for (const raw of orderedCandidates) {
      seenAdIdsThisRun.add(raw.ad_id);

      if (existingById.has(raw.ad_id)) {
        const prev = existingById.get(raw.ad_id);
        prev.status = 'active';
        prev.last_seen_at = nowTaipei;
        // 若新抓到的開始日期比原本更早，修正先前誤算成 1~2 天的投放天數
        if (raw.start_date && (!prev.start_date || new Date(raw.start_date) < new Date(prev.start_date))) {
          prev.start_date = raw.start_date;
        }
        prev.days_active = calcDaysActive(prev.start_date);
        if (!prev.page_id && raw.page_id) prev.page_id = raw.page_id;
        // 同步最新折疊同素材版本數（collation_count）
        if (raw.collation_count) prev.collation_count = Math.max(1, Number(raw.collation_count) || 1);
        if (raw.collation_id) prev.collation_id = raw.collation_id;
        // 補救先前尚未落地備份到本地的圖片與影片
        if ((!prev.image_url || !prev.image_url.startsWith('./assets/')) && raw.image_url) {
          prev.image_url = (await downloadCreativeImage(raw.ad_id, raw.image_url)) || raw.image_url;
        }
        if ((!prev.video_url || !prev.video_url.startsWith('./assets/')) && raw.video_url) {
          prev.video_url = (await downloadCreativeVideo(raw.ad_id, raw.video_url)) || raw.video_url;
        }
        if (!prev.link_title && raw.link_title) prev.link_title = raw.link_title;
        if (!prev.link_description && raw.link_description) prev.link_description = raw.link_description;
        if (!prev.cta_text && raw.cta_text) prev.cta_text = raw.cta_text;
        if (raw.from_watchlist) prev.from_watchlist = true;
        if (raw.from_verified_page) prev.from_verified_page = true;
        if (!prev.district || prev.district === '台中市') {
          const pid = prev.page_id ? String(prev.page_id) : '';
          const inferred = inferTaichungDistrict(`${prev.page_name} ${prev.ad_copy} ${prev.link_title || ''}`);
          prev.district = inferred !== '台中市' ? inferred : pageDistrictMap.get(pid) || prev.district || '台中市';
        }
        continue;
      }

      // 先跑零成本嚴格過濾器：明確為外縣市／房仲／海外／裝潢清潔／非建案者直接跳過，省下大量免費 Gemini API 每日額度！
      if (!isStrictlyTaichungProject(raw, { verifiedPageIds: batchVerifiedIds })) {
        preFilteredCount += 1;
        continue;
      }

      // 強制 Gemini 把關：若已設定 GEMINI_API_KEY 且所有免費模型額度都已用滿，絕不放行未驗證的 rule 雜訊入庫！
      if (requireGemini && areAllGeminiModelsExhausted()) {
        skippedNoGeminiCount += 1;
        continue;
      }

      console.log(`[AI] 分析新廣告 ${raw.ad_id}（${raw.page_name}）...`);
      const analysis = await analyzeAdWithGemini(raw, {
        verifiedPageIds: batchVerifiedIds,
        trustedGeminiPageIds: geminiVerifiedIds,
      });

      if (requireGemini && analysis.ai_source !== 'gemini') {
        skippedNoGeminiCount += 1;
        if (!analysis.quota_exhausted) {
          console.log(`  ⏸️ Gemini 暫時失敗，暫不寫入未審核廣告：${raw.page_name}`);
        }
        continue;
      }

      if (!analysis.is_taichung_project) {
        console.log(`  ↳ Gemini 排除非台中建案：${raw.page_name}`);
        if (analysis.ai_source === 'gemini') {
          const aiDelayMs = Number(process.env.GEMINI_DELAY_MS || 4200);
          await new Promise((r) => setTimeout(r, aiDelayMs));
        }
        continue;
      }

      const pid = raw.page_id ? String(raw.page_id) : '';
      if (pid && analysis.ai_source === 'gemini') {
        geminiVerifiedIds.add(pid);
      }

      const resolvedDistrict =
        analysis.district && analysis.district !== '台中市'
          ? analysis.district
          : pageDistrictMap.get(pid) || '台中市';

      const localImagePath = await downloadCreativeImage(raw.ad_id, raw.image_url);
      const localVideoPath = await downloadCreativeVideo(raw.ad_id, raw.video_url);

      const record = {
        ad_id: raw.ad_id,
        page_id: raw.page_id || null,
        project_name: analysis.project_name,
        developer: analysis.developer,
        page_name: raw.page_name,
        district: resolvedDistrict,
        zone: analysis.zone,
        platforms: raw.platforms,
        creative_type: raw.creative_type,
        cta_type: analysis.cta_type,
        cta_text: raw.cta_text || null,
        link_title: raw.link_title || null,
        link_description: raw.link_description || null,
        primary_appeal: analysis.primary_appeal,
        secondary_appeals: analysis.secondary_appeals,
        room_types: analysis.room_types,
        price_highlight: analysis.price_highlight,
        ai_summary: analysis.ai_summary,
        ai_source: analysis.ai_source || 'rule',
        ai_model: analysis.ai_model || null,
        ai_analyzed_at: analysis.ai_source === 'gemini' ? nowTaipei : null,
        ad_copy: raw.ad_copy,
        image_url: localImagePath || raw.image_url || null,
        video_url: localVideoPath || raw.video_url || null,
        collation_count: Math.max(1, Number(raw.collation_count) || 1),
        collation_id: raw.collation_id || null,
        ad_library_url: raw.ad_library_url,
        from_watchlist: Boolean(raw.from_watchlist),
        from_verified_page: Boolean(raw.from_verified_page),
        start_date: raw.start_date,
        first_seen_at: nowTaipei,
        last_seen_at: nowTaipei,
        days_active: calcDaysActive(raw.start_date),
        status: 'active',
      };

      existingById.set(record.ad_id, record);
      newlyAdded.push(record);
      if (record.ai_source !== 'gemini') ruleFallbackNewCount += 1;
      addedSinceCheckpoint += 1;

      if (!dryRun && addedSinceCheckpoint >= 30) {
        await saveCheckpoint();
        addedSinceCheckpoint = 0;
        console.log(`  💾 中途自動存檔（累計新增 ${newlyAdded.length} 組）`);
      }

      // 僅在實際呼叫 Gemini 時控速 4.2 秒（≈ 14 次/分，避免超 15 RPM）；規則降級不空等
      if (analysis.ai_source === 'gemini') {
        const aiDelayMs = Number(process.env.GEMINI_DELAY_MS || 4200);
        await new Promise((r) => setTimeout(r, aiDelayMs));
      }
    }
  }

  // 階段一：處理指定必抓粉專 + 輪替關鍵字（或 --page 指定的單一粉專）
  await ingestCandidates(fetchedAds);

  // 階段一完成即先存檔一次（防中途關機或中斷遺失進度）
  if (!dryRun) {
    await saveCheckpoint();
    console.log('[Pipeline] 階段一進度已安全存檔。');
  }

  // 階段二：自動順藤摸瓜展開「已確認的台中建案粉專」其餘投放中廣告（單一粉專同步模式略過）
  const maxExpandPages = Number(process.env.MAX_EXPAND_PAGES ?? 70);
  if (!dryRun && singlePageIds.length === 0 && maxExpandPages > 0) {
    if (requireGemini && areAllGeminiModelsExhausted()) {
      console.log(
        '[Pipeline] Gemini 今日免費額度已全數用滿，略過階段二粉專展開（保留待展開順序，16:00 重置後下次排程會優先補齊並以 AI 審核）。'
      );
    } else {
      const watchlistIds = new Set((WATCHLIST_PAGES || []).map((p) => String(p.page_id)));
      const candidatePages = new Map();

      // 僅展開已經過 Gemini 驗證的真實台中建案粉專，絕不順藤摸瓜展開未驗證的雜訊粉專！
      const verifiedForExpand = buildVerifiedProjectPageIds(existingById.values(), {
        geminiOnly: requireGemini,
      });
      for (const ad of existingById.values()) {
        if (!ad.page_id || watchlistIds.has(String(ad.page_id))) continue;
        const pid = String(ad.page_id);
        if (!verifiedForExpand.has(pid)) continue;
        if (!isStrictlyTaichungProject(ad, { verifiedPageIds: verifiedForExpand })) continue;
        if (!candidatePages.has(pid)) candidatePages.set(pid, ad.page_name || pid);
      }

      // 優先展開「從未展開過」的粉專，其次才是「最久沒展開過」的粉專
      const pagesToExpand = [...candidatePages.entries()]
        .sort((a, b) => (expandedPagesMap[a[0]] || 0) - (expandedPagesMap[b[0]] || 0))
        .slice(0, maxExpandPages)
        .map(([page_id, label]) => ({ page_id, label }));

      if (pagesToExpand.length > 0) {
        console.log(
          `[Pipeline] 階段二：自動展開 ${pagesToExpand.length} / ${candidatePages.size} 個已驗證台中建案粉專，完整捲到底補齊所有投放中廣告...`
        );
        const expandedAds = await fetchPagesByIds(pagesToExpand, {
          onPageCompleted: recordPageCompletion,
        });
        console.log(`[Pipeline] 階段二共掃描到 ${expandedAds.length} 組同粉專廣告，進行去重與補齊...`);
        await ingestCandidates(expandedAds);
      }
    }
  }

  if (!dryRun) {
    const allAds = await saveCheckpoint();
    const activeCount = allAds.filter((a) => a.status !== 'ended').length;
    console.log(
      `[Pipeline] 完成！總計 ${allAds.length} 組真實台中建案廣告（投放中 ${activeCount} 組，本次新增 ${newlyAdded.length} 組，預先排除非台中/非建案 ${preFilteredCount} 組省下等量 Gemini 額度）。`
    );
    if (skippedNoGeminiCount > 0) {
      console.log(
        `  ⏸️ 本次有 ${skippedNoGeminiCount} 組候選新廣告因 Gemini 免費額度已用滿而暫不寫入（確保 0 雜訊！16:00 額度重置後下次排程會自動用 AI 審核入庫）。`
      );
      console.log(
        `     （若緊急需要不經 AI 審核先入庫，可加上環境變數 ALLOW_UNVERIFIED_RULE=true 再執行）`
      );
    }
    if (ruleFallbackNewCount > 0) {
      console.log(
        `  ℹ️ 其中 ${ruleFallbackNewCount} 組以規則分類入庫（未設定 GEMINI_API_KEY 或啟用 ALLOW_UNVERIFIED_RULE=true）。`
      );
    }
    for (const pid of singlePageIds) {
      const pAds = allAds.filter((a) => String(a.page_id || '') === pid);
      const pActive = pAds.filter((a) => a.status !== 'ended');
      const pEnded = pAds.length - pActive.length;
      const pCollationSum = pActive.reduce((s, a) => s + Math.max(1, Number(a.collation_count) || 1), 0);
      const name = pAds[0]?.page_name || pid;
      console.log(
        `  📌 粉專「${name}」(${pid})：投放中 ${pActive.length} 組素材（含同素材多版本共 ${pCollationSum} 則）｜已下架 ${pEnded} 組｜歷史總計 ${pAds.length} 組`
      );
    }
    if (singlePageIds.length === 0) {
      await sendDiscordNotification(newlyAdded, activeCount);
    }
    if (forcePush) process.env.AUTO_GIT_PUSH = 'true';
    autoGitPushIfEnabled();
  } else {
    console.log(`[DRY RUN] 測試完成，目前資料庫共 ${existingById.size} 則廣告。`);
  }
}

main().catch((err) => {
  console.error('[Pipeline] 執行發生錯誤:', err);
  process.exit(1);
});
