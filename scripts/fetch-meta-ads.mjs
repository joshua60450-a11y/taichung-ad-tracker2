/**
 * 本機 Playwright Meta 廣告檔案庫（Meta Ad Library）真實抓取模組
 *
 * 強化版特色：
 * 1. 同時支援初始 HTML SSR JSON 解析 + /api/graphql 即時攔截 + DOM 備援解析
 * 2. 完整相容 Meta snake_case 與 camelCase 欄位（ad_archive_id / adArchiveID、page_id / pageID、start_date / startDate）
 * 3. 正確解析數字字串型 Unix Timestamp（修正投放天數被誤算成 1~2 天的問題）
 * 4. 支援 collated_results 遞迴展開，避免同粉專多組廣告被折疊漏抓
 */

import { SEARCH_KEYWORDS, WATCHLIST_PAGES } from './config.mjs';

function normalizePlatforms(rawPlatforms = []) {
  const map = {
    facebook: 'Facebook',
    instagram: 'Instagram',
    threads: 'Threads',
  };
  const set = new Set();
  for (const p of Array.isArray(rawPlatforms) ? rawPlatforms : []) {
    const key = String(p || '').toLowerCase().trim();
    if (map[key]) set.add(map[key]);
  }
  return set.size > 0 ? [...set] : ['Facebook'];
}

function unixOrIsoToDate(val) {
  if (!val) return new Date().toISOString().slice(0, 10);

  // 同時支援 number 與純數字字串（例如 1733184000 或 "1733184000"）
  if (typeof val === 'number' || (typeof val === 'string' && /^\d{9,13}$/.test(val.trim()))) {
    const num = Number(val);
    const ms = num > 1e12 ? num : num * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }

  // 支援中文日期格式「2026年11月15日」
  if (typeof val === 'string') {
    const zh = val.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    if (zh) return `${zh[1]}-${zh[2].padStart(2, '0')}-${zh[3].padStart(2, '0')}`;
  }

  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
}

/**
 * 遞迴搜尋 Meta GraphQL / SSR JSON 中所有符合廣告物件特徵的節點
 */
function extractAdsFromGraphQLPayload(obj, foundMap, target, targetAdIds = null) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) extractAdsFromGraphQLPayload(item, foundMap, target, targetAdIds);
    return;
  }

  // 相容 snake_case 與 camelCase 欄位
  const rawAdId = obj.ad_archive_id || obj.adArchiveID;
  if (rawAdId && obj.snapshot && typeof obj.snapshot === 'object') {
    const adId = String(rawAdId);
    const snap = obj.snapshot;
    const rawPageId = obj.page_id || obj.pageID || snap.page_id || snap.pageID || target.page_id || null;
    const collationCount = Math.max(1, Number(obj.collation_count ?? obj.collationCount ?? 1) || 1);
    const collationId = obj.collation_id || obj.collationID || null;

    if (targetAdIds) targetAdIds.add(adId);

    if (!foundMap.has(adId)) {
      const cardTexts = (snap.cards || [])
        .map((c) => [c?.title, c?.body, c?.link_description].filter(Boolean).join(' '))
        .filter(Boolean);
      const bodyText =
        (typeof snap.body === 'string' ? snap.body : snap.body?.text) ||
        snap.cards?.[0]?.body ||
        '';
      const titleText = snap.title || snap.cards?.[0]?.title || '';
      const linkDesc = snap.link_description || snap.cards?.[0]?.link_description || '';
      const fullCopy = (bodyText || cardTexts.join('\n') || [titleText, linkDesc].filter(Boolean).join('\n')).trim();

      const images = [...(snap.images || []), ...(snap.extra_images || [])];
      const videos = [...(snap.videos || []), ...(snap.extra_videos || [])];
      const cards = snap.cards || [];
      const firstImage =
        images[0]?.original_image_url ||
        images[0]?.resized_image_url ||
        videos[0]?.video_preview_image_url ||
        cards[0]?.original_image_url ||
        cards[0]?.resized_image_url ||
        null;

      const firstVideo =
        videos.find((v) => v?.video_sd_url || v?.video_hd_url)?.video_sd_url ||
        videos.find((v) => v?.video_hd_url)?.video_hd_url ||
        cards.find((c) => c?.video_sd_url || c?.video_hd_url)?.video_sd_url ||
        cards.find((c) => c?.video_hd_url)?.video_hd_url ||
        null;

      const creativeType =
        videos.length > 0 || firstVideo ? '短影音/Reels' : cards.length > 1 || images.length > 1 ? '輪播' : '單圖';

      const rawStartDate =
        obj.start_date ?? obj.startDate ?? obj.start_date_string ?? obj.startDateString ?? null;
      const rawPlatforms =
        obj.publisher_platform || obj.publisherPlatform || obj.publisher_platforms || obj.publisherPlatforms || [];

      foundMap.set(adId, {
        ad_id: adId,
        page_id: rawPageId ? String(rawPageId) : null,
        page_name: obj.page_name || obj.pageName || snap.page_name || snap.pageName || '未知粉專',
        ad_copy: fullCopy,
        link_title: titleText || null,
        link_description: linkDesc || null,
        start_date: unixOrIsoToDate(rawStartDate),
        platforms: normalizePlatforms(rawPlatforms),
        creative_type: creativeType,
        image_url: firstImage,
        video_url: firstVideo,
        cta_text: snap.cta_text || cards[0]?.cta_text || null,
        link_url: snap.link_url || cards[0]?.link_url || null,
        collation_count: collationCount,
        collation_id: collationId ? String(collationId) : null,
        ad_library_url: `https://www.facebook.com/ads/library/?id=${adId}`,
        matched_keyword: target.label,
        from_watchlist: Boolean(target.from_watchlist),
      });
    } else {
      const existing = foundMap.get(adId);
      if (target.from_watchlist) existing.from_watchlist = true;
      if (!existing.page_id && rawPageId) existing.page_id = String(rawPageId);
      if (collationCount > (existing.collation_count || 1)) existing.collation_count = collationCount;
      if (!existing.collation_id && collationId) existing.collation_id = String(collationId);
    }

    // 若此物件還包著 collated_results / collatedResults（多組關聯廣告），繼續遞迴避免漏抓
    if (Array.isArray(obj.collated_results)) {
      extractAdsFromGraphQLPayload(obj.collated_results, foundMap, target, targetAdIds);
    }
    if (Array.isArray(obj.collatedResults)) {
      extractAdsFromGraphQLPayload(obj.collatedResults, foundMap, target, targetAdIds);
    }
    return;
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      extractAdsFromGraphQLPayload(val, foundMap, target, targetAdIds);
    }
  }
}

/**
 * 使用本機 Playwright 抓取公開 Meta 廣告檔案庫
 */
export async function fetchMetaAds(options = {}) {
  const maxKeywords = Number(process.env.MAX_KEYWORDS ?? options.maxKeywords ?? 0);
  const allKeywords = options.keywords || SEARCH_KEYWORDS;
  const keywords = maxKeywords > 0 ? allKeywords.slice(0, maxKeywords) : allKeywords;
  const keywordMaxScrolls = Math.max(1, Number(process.env.MAX_SCROLLS ?? options.maxScrolls ?? 12));
  const pageMaxScrolls = Math.max(1, Number(process.env.PAGE_MAX_SCROLLS ?? options.pageMaxScrolls ?? 30));
  const watchlist = options.watchlist || WATCHLIST_PAGES || [];
  const headed = process.env.HEADED === 'true';

  const targets = [
    ...watchlist.map((p) => ({
      label: `指定粉專：${p.label || p.page_id}`,
      page_id: String(p.page_id),
      is_page_view: true,
      from_watchlist: true,
      url: `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=TW&is_targeted_country=false&media_type=all&search_type=page&view_all_page_id=${encodeURIComponent(
        p.page_id
      )}`,
    })),
    ...keywords.map((kw) => ({
      label: kw,
      page_id: null,
      is_page_view: false,
      from_watchlist: false,
      url: `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=TW&is_targeted_country=false&media_type=all&q=${encodeURIComponent(
        kw
      )}&search_type=keyword_unordered`,
    })),
  ];

  let chromium;
  try {
    const pw = await import('playwright');
    chromium = pw.chromium;
  } catch {
    throw new Error('尚未安裝 Playwright，請先執行：npm install && npx playwright install chromium');
  }

  console.log(
    `[Local Playwright] 啟動瀏覽器（${headed ? '可視模式' : '背景模式'}），將抓取 ${watchlist.length} 個指定粉專 + ${keywords.length} 組台中關鍵字...`
  );

  const results = new Map();
  const browser = await chromium.launch({
    headless: !headed,
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const context = await browser.newContext({
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
    viewport: { width: 1366, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });

  let currentTarget = { label: '', page_id: null, is_page_view: false, from_watchlist: false };
  let currentTargetAdIds = new Set();
  const pendingResponses = new Set();

  try {
    const page = await context.newPage();

    // 攔截 Meta Ad Library 公開頁面載入的 GraphQL JSON 回應（鎖定當下的 target 快照避免競態）
    page.on('response', (response) => {
      const url = response.url();
      if (!url.includes('/api/graphql') && !url.includes('ads/library/async')) return;
      const targetSnapshot = currentTarget;
      const targetIdsSnapshot = currentTargetAdIds;
      const task = (async () => {
        try {
          const text = await response.text();
          const lines = text.split('\n').filter((l) => l.trim().length > 0);
          for (const rawLine of lines) {
            const clean = rawLine.replace(/^for\s*\(;;\);\s*/, '');
            try {
              const parsed = JSON.parse(clean);
              extractAdsFromGraphQLPayload(parsed, results, targetSnapshot, targetIdsSnapshot);
            } catch {
              // 略過非 JSON 片段
            }
          }
        } catch {
          // 略過已關閉或無法讀取的回應
        }
      })();
      pendingResponses.add(task);
      task.finally(() => pendingResponses.delete(task));
    });

    for (const target of targets) {
      currentTarget = target;
      currentTargetAdIds = new Set();
      const beforeCount = results.size;
      const maxScrollsForTarget = target.is_page_view ? pageMaxScrolls : keywordMaxScrolls;
      const idleThreshold = target.is_page_view ? 3 : 2;
      const scrollWaitMs = target.is_page_view ? 2800 : 2200;

      console.log(`[Local Playwright] 查詢：${target.label}`);
      try {
        const res = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 35000 });
        if (res && res.status() === 403) {
          console.warn('[Local Playwright] 目前網路被 Facebook 回傳 403，已安全中止。');
          break;
        }

        await page.waitForTimeout(3800);
        if (pendingResponses.size > 0) await Promise.allSettled([...pendingResponses]);

        // 1. 解析初始 HTML 內嵌的 SSR JSON（涵蓋廣告數少的單一粉專第一頁）
        const ssrScripts = await page.evaluate(() => {
          return Array.from(document.querySelectorAll('script[type="application/json"]'))
            .map((s) => s.textContent || '')
            .filter((t) => t.includes('ad_archive_id') || t.includes('adArchiveID'));
        });
        for (const rawJson of ssrScripts) {
          try {
            const parsed = JSON.parse(rawJson);
            extractAdsFromGraphQLPayload(parsed, results, target, currentTargetAdIds);
          } catch {
            // 略過無法解析的片段
          }
        }

        // 2. 真正捲動至頁面最底部（document.body.scrollHeight），以單頁獨立計數 + 高度變化判斷是否載完！
        let emptyScrollStreak = 0;
        let reachedEnd = false;
        let scrollsDone = 0;
        for (let i = 0; i < maxScrollsForTarget; i++) {
          const countBeforeScroll = currentTargetAdIds.size;
          const heightBeforeScroll = await page.evaluate(() => document.body?.scrollHeight || 0);
          await page.evaluate(() => window.scrollTo(0, document.body?.scrollHeight || 0));
          await page.waitForTimeout(scrollWaitMs);
          if (pendingResponses.size > 0) await Promise.allSettled([...pendingResponses]);
          scrollsDone += 1;

          const heightAfterScroll = await page.evaluate(() => document.body?.scrollHeight || 0);
          if (currentTargetAdIds.size === countBeforeScroll && heightAfterScroll === heightBeforeScroll) {
            emptyScrollStreak += 1;
            if (emptyScrollStreak >= idleThreshold) {
              reachedEnd = true;
              break;
            }
          } else {
            emptyScrollStreak = 0;
          }
        }

        // 檢查是否真的被阻擋（僅當該頁完全沒有抓到任何廣告且出現驗證/強制登入頁時才中止）
        const gateCheck = await page.evaluate(() => {
          const t = document.body?.innerText || '';
          const hasAdCard =
            /(?:廣告檔案庫編號|Library ID|開始刊登)/.test(t) ||
            document.querySelectorAll('img[src*="fbcdn"]').length >= 4;
          if (hasAdCard) return false;
          return (
            (t.includes('驗證') && t.includes('機器人')) ||
            t.includes('Log in to Facebook') ||
            t.includes('登入 Facebook')
          );
        });
        if (gateCheck && currentTargetAdIds.size === 0 && results.size === beforeCount) {
          console.warn('[Local Playwright] 偵測到登入或驗證阻擋頁（此頁無廣告），已安全停止本次抓取，下次排程將從中斷處接續。');
          break;
        }
        if (options.onTargetCompleted && !target.is_page_view) {
          options.onTargetCompleted(target.label);
        }

        // 3. 若 GraphQL 與 SSR 皆未抓到本頁任何廣告，啟用 DOM 備援解析
        if (currentTargetAdIds.size === 0) {
          const domCards = await page.evaluate(() => {
            const cards = [];
            const seen = new Set();
            for (const el of document.querySelectorAll('div')) {
              const text = el.innerText || '';
              const m = text.match(/(?:廣告檔案庫編號|Library ID)[：:\s]*(\d{8,20})/);
              if (!m || seen.has(m[1]) || text.length > 3500 || text.length < 40) continue;
              seen.add(m[1]);
              const dateM = text.match(/(\d{4}年\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2})/);
              const img = Array.from(el.querySelectorAll('img')).find(
                (im) => im.src && !im.src.includes('emoji') && (im.naturalWidth || im.width || 0) >= 120
              );
              const vid = el.querySelector('video');
              const lines = text
                .split('\n')
                .map((l) => l.trim())
                .filter((l) => l.length > 1 && !l.includes('廣告檔案庫編號') && !l.includes('查看廣告詳情'));

              cards.push({
                ad_id: m[1],
                page_name: lines[0] || '未知粉專',
                ad_copy: lines.slice(1, 14).join('\n'),
                raw_date: dateM ? dateM[1] : null,
                creative_type: vid ? '短影音/Reels' : '單圖',
                image_url: img?.src || vid?.poster || null,
                video_url: vid?.src || vid?.querySelector('source')?.src || null,
              });
            }
            return cards;
          });

          for (const card of domCards) {
            currentTargetAdIds.add(card.ad_id);
            if (results.has(card.ad_id)) continue;
            results.set(card.ad_id, {
              ad_id: card.ad_id,
              page_id: target.page_id || null,
              page_name: card.page_name,
              ad_copy: card.ad_copy,
              start_date: unixOrIsoToDate(card.raw_date),
              platforms: ['Facebook', 'Instagram'],
              creative_type: card.creative_type,
              image_url: card.image_url,
              video_url: card.video_url,
              collation_count: 1,
              collation_id: null,
              ad_library_url: `https://www.facebook.com/ads/library/?id=${card.ad_id}`,
              matched_keyword: target.label,
              from_watchlist: Boolean(target.from_watchlist),
            });
          }
        }

        if (target.is_page_view && target.page_id && options.onPageCompleted) {
          options.onPageCompleted({
            page_id: String(target.page_id),
            adIds: new Set(currentTargetAdIds),
            reachedEnd,
            scrollsDone,
          });
        }

        if (target.is_page_view) {
          console.log(
            `  ↳ 此粉專抓到 ${currentTargetAdIds.size} 組廣告（捲動 ${scrollsDone} 次，${
              reachedEnd ? '已捲到底' : '達捲動上限'
            }）｜累計 ${results.size} 組`
          );
        } else {
          console.log(`  ↳ 本次關鍵字 ${currentTargetAdIds.size} 組｜累計取得 ${results.size} 則不重複候選廣告`);
        }
      } catch (err) {
        console.warn(`[Local Playwright] 查詢「${target.label}」發生錯誤:`, err.message);
      }

      // 隨機間隔 2.5 ~ 4.5 秒，模擬正常瀏覽節奏
      const delay = 2500 + Math.floor(Math.random() * 2000);
      await page.waitForTimeout(delay);
    }
  } finally {
    await browser.close();
  }

  return [...results.values()];
}

/**
 * 階段二：針對已確認的台中建案粉專 page_id，直接用 view_all_page_id 補抓該粉專「全部投放中廣告」
 */
export async function fetchPagesByIds(pageEntries = [], extraOptions = {}) {
  if (!pageEntries || pageEntries.length === 0) return [];
  const ads = await fetchMetaAds({
    keywords: [],
    watchlist: pageEntries.map((p) =>
      typeof p === 'string' ? { page_id: p, label: `自動展開粉專 ${p}` } : p
    ),
    pageMaxScrolls: extraOptions.pageMaxScrolls ?? 30,
    onPageCompleted: extraOptions.onPageCompleted,
  });
  return ads.map((ad) => ({
    ...ad,
    from_watchlist: Boolean(extraOptions.markAsWatchlist),
    from_verified_page: !extraOptions.markAsWatchlist,
  }));
}
