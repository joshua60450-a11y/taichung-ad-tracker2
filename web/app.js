/**
 * 台中建案廣告情報站 — 前端互動邏輯（零框架 Vanilla JS）
 */

const STORAGE_BOOKMARKS = 'tc_ad_tracker_bookmarks_v1';
const STORAGE_NOTES = 'tc_ad_tracker_notes_v1';
const PAGE_SIZE = 24;

const state = {
  meta: {},
  ads: [],
  activeView: 'overview',
  appealChartMode: 'all', // 'all' | 'primary'
  filters: {
    search: '',
    status: '',
    district: '',
    platform: '',
    appeal: '',
    sort: 'newest',
    projectName: '',
    pageId: '',
  },
  libraryList: [],
  libraryRenderedCount: 0,
  projectsList: [],
  projectsRenderedCount: 0,
  bookmarks: new Set(),
  notes: {},
  currentModalAdId: null,
};

// ==================== 初始化與資料載入 ====================

function loadPersonalState() {
  try {
    const savedBm = JSON.parse(localStorage.getItem(STORAGE_BOOKMARKS) || '[]');
    state.bookmarks = new Set(Array.isArray(savedBm) ? savedBm : []);
  } catch {
    state.bookmarks = new Set();
  }
  try {
    const savedNotes = JSON.parse(localStorage.getItem(STORAGE_NOTES) || '{}');
    state.notes = savedNotes && typeof savedNotes === 'object' ? savedNotes : {};
  } catch {
    state.notes = {};
  }
}

function savePersonalState() {
  localStorage.setItem(STORAGE_BOOKMARKS, JSON.stringify([...state.bookmarks]));
  localStorage.setItem(STORAGE_NOTES, JSON.stringify(state.notes));
  updateNavCounts();
}

async function fetchAdsData() {
  if (window.__EMBEDDED_ADS_DATA__) {
    return window.__EMBEDDED_ADS_DATA__;
  }
  const res = await fetch(`./data/ads.json?t=${Date.now()}`);
  if (!res.ok) throw new Error('無法載入廣告資料檔 ads.json');
  return await res.json();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatTaiwanTime(isoStr) {
  if (!isoStr) return '--';
  return isoStr.slice(0, 16).replace('T', ' ') + ' (台灣時間)';
}

// ==================== 建案專屬連結與比對工具 ====================

let multiProjectPageIds = new Set();

function rebuildProjectIndex() {
  const pageProjects = new Map();
  const pageRawNames = new Map();
  for (const ad of state.ads) {
    const pid = ad.page_id ? String(ad.page_id) : '';
    if (!pid) continue;
    const pgNorm = (ad.page_name || '').replace(/[\s｜|・\-—]/g, '').toLowerCase();
    if (pgNorm) pageRawNames.set(pid, pgNorm);
    const norm = (ad.project_name || '').replace(/[\s｜|・\-—]/g, '').toLowerCase();
    if (!norm || norm === '未命名建案' || norm === '未知建案') continue;
    if (!pageProjects.has(pid)) pageProjects.set(pid, new Set());
    pageProjects.get(pid).add(norm);
  }
  const multi = new Set();
  for (const [pid, nameSet] of pageProjects.entries()) {
    const pgNorm = pageRawNames.get(pid) || '';
    // 排除僅填回粉專名本身的項目，再檢查是否存在互不包含的 2 個以上不同案名
    const names = [...nameSet].filter((n) => n !== pgNorm);
    const distinctRoots = [];
    for (const n of names.sort((a, b) => a.length - b.length)) {
      if (!distinctRoots.some((r) => n.includes(r) || r.includes(n))) {
        distinctRoots.push(n);
      }
    }
    if (distinctRoots.length > 1) multi.add(pid);
  }
  multiProjectPageIds = multi;
}

function getCanonicalProjectName(ad) {
  return (ad.project_name && ad.project_name !== '未命名建案' ? ad.project_name : ad.page_name) || '未知建案';
}

function getProjectLinkParams(ad) {
  const canonicalName = getCanonicalProjectName(ad);
  const pid = ad.page_id ? String(ad.page_id) : '';
  const hasRealProjectName = Boolean(ad.project_name && ad.project_name !== '未命名建案' && ad.project_name !== '未知建案');
  const isMultiProjectPage = Boolean(pid && multiProjectPageIds.has(pid) && hasRealProjectName);
  return {
    name: canonicalName,
    pageId: isMultiProjectPage ? '' : pid,
    isMultiProjectPage,
    rawPageId: pid,
  };
}

function matchesProjectFilter(ad, projectName, pageId) {
  if (pageId && ad.page_id && String(ad.page_id) === String(pageId)) return true;
  if (projectName) {
    const target = projectName.trim().toLowerCase();
    const pName = (ad.project_name || '').trim().toLowerCase();
    const pgName = (ad.page_name || '').trim().toLowerCase();
    if (pName === target || pgName === target) return true;
  }
  return false;
}

function getProjectAdCountByParams(projectName, pageId = '') {
  return state.ads.filter((item) => matchesProjectFilter(item, projectName, pageId)).length;
}

function getProjectAdCount(ad) {
  const { name, pageId } = getProjectLinkParams(ad);
  return getProjectAdCountByParams(name, pageId);
}

function buildProjectUrl(name, pageId = '') {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  if (name) url.searchParams.set('project', name);
  if (pageId) url.searchParams.set('page_id', String(pageId));
  return url.toString();
}

function buildProjectHref(name, pageId = '') {
  const params = new URLSearchParams();
  if (name) params.set('project', name);
  if (pageId) params.set('page_id', String(pageId));
  return `?${params.toString()}`;
}

function syncUrlWithProjectFilter(pushHistory = true) {
  try {
    const url = new URL(window.location.href);
    const prevSearch = url.search;
    if (state.filters.projectName || state.filters.pageId) {
      if (state.filters.projectName) url.searchParams.set('project', state.filters.projectName);
      else url.searchParams.delete('project');
      if (state.filters.pageId) url.searchParams.set('page_id', state.filters.pageId);
      else url.searchParams.delete('page_id');
    } else {
      url.searchParams.delete('project');
      url.searchParams.delete('page_id');
    }
    if (url.search === prevSearch) return;
    if (pushHistory) {
      window.history.pushState({ projectName: state.filters.projectName, pageId: state.filters.pageId }, '', url);
    } else {
      window.history.replaceState({ projectName: state.filters.projectName, pageId: state.filters.pageId }, '', url);
    }
  } catch {
    // 沙盒環境略過 history 更新
  }
}

function bindProjectLinks(container) {
  container.querySelectorAll('[data-open-project-name]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      openProjectAds(el.dataset.openProjectName || '', el.dataset.openProjectPage || '', true);
    });
  });
}

function renderVideoFallback(container, { posterUrl = '', metaUrl = '', altText = '影片預覽圖', isModal = false, adId = '' }) {
  container.innerHTML = '';
  if (!isModal) container.classList.add('is-fallback');

  const safeMetaUrl = metaUrl || 'https://www.facebook.com/ads/library/';

  if (posterUrl) {
    const img = document.createElement('img');
    if (!isModal) img.className = 'ad-media-img';
    img.src = posterUrl;
    img.alt = altText;
    img.setAttribute('referrerpolicy', 'no-referrer');
    if (!isModal && adId) {
      img.addEventListener('click', () => openAdModal(adId));
    }
    img.addEventListener(
      'error',
      () => {
        const placeholder = document.createElement('div');
        placeholder.className = isModal ? 'modal-media-empty' : 'video-poster-fallback';
        placeholder.textContent = '影片預覽圖暫無法載入';
        img.replaceWith(placeholder);
      },
      { once: true }
    );
    container.appendChild(img);
  } else {
    const placeholder = document.createElement('div');
    placeholder.className = isModal ? 'modal-media-empty' : 'video-poster-fallback';
    placeholder.textContent = '此影片暫無預覽圖片';
    container.appendChild(placeholder);
  }

  const note = document.createElement('div');
  note.className = 'media-video-note';
  note.innerHTML = `此影片原檔僅存本機，<a href="${escapeHtml(
    safeMetaUrl
  )}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">前往 Meta 廣告檔案庫觀看 ↗</a>`;
  container.appendChild(note);
}

function openProjectAds(projectName, pageId = '', pushHistory = true) {
  closeAdModal();
  state.filters = {
    search: '',
    status: '',
    district: '',
    platform: '',
    appeal: '',
    sort: 'newest',
    projectName: projectName || '',
    pageId: pageId ? String(pageId) : '',
  };
  syncFilterInputs();
  syncUrlWithProjectFilter(pushHistory);
  switchView('library');
}

// ==================== 篩選與統計工具 ====================

function getFilteredAds() {
  const { search, status, district, platform, appeal, sort, projectName, pageId } = state.filters;
  const q = search.trim().toLowerCase();

  const filtered = state.ads.filter((ad) => {
    if (projectName || pageId) {
      if (!matchesProjectFilter(ad, projectName, pageId)) return false;
    }
    if (status === 'active' && ad.status === 'ended') return false;
    if (status === 'ended' && ad.status !== 'ended') return false;
    if (district && ad.district !== district) return false;
    if (platform && !(ad.platforms || []).includes(platform)) return false;
    if (appeal) {
      const allAppeals = [ad.primary_appeal, ...(ad.secondary_appeals || [])];
      if (!allAppeals.includes(appeal)) return false;
    }
    if (q) {
      const haystack = [
        ad.project_name,
        ad.page_name,
        ad.developer,
        ad.district,
        ad.zone,
        ad.primary_appeal,
        ...(ad.secondary_appeals || []),
        ad.price_highlight,
        ad.room_types,
        ad.ai_summary,
        ad.ad_copy,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  if (sort === 'longest') {
    filtered.sort((a, b) => (b.days_active || 0) - (a.days_active || 0));
  } else if (sort === 'project') {
    filtered.sort((a, b) => (a.project_name || '').localeCompare(b.project_name || '', 'zh-Hant'));
  } else {
    filtered.sort((a, b) => new Date(b.start_date) - new Date(a.start_date));
  }

  return filtered;
}

function countBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const keys = keyFn(item);
    for (const k of Array.isArray(keys) ? keys : [keys]) {
      if (!k) continue;
      map.set(k, (map.get(k) || 0) + 1);
    }
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

// ==================== 視圖切換與導覽 ====================

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewName}`);
  });

  if (viewName === 'library') renderLibrary();
  if (viewName === 'projects') renderProjects();
  if (viewName === 'saved') renderSaved();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function updateNavCounts() {
  document.getElementById('nav-library-count').textContent = state.ads.length;
  document.getElementById('nav-saved-count').textContent = state.bookmarks.size;
}

// ==================== 渲染：總覽分析 ====================

function renderOverview() {
  const ads = state.ads;
  const totalAds = ads.length;
  const uniqueProjects = new Set(ads.map((a) => a.project_name)).size;
  const uniqueDistricts = new Set(ads.map((a) => a.district)).size;
  const avgDays = totalAds ? Math.round(ads.reduce((s, a) => s + (a.days_active || 1), 0) / totalAds) : 0;
  const maxDays = totalAds ? Math.max(...ads.map((a) => a.days_active || 1)) : 0;

  const primaryCounts = countBy(ads, (a) => a.primary_appeal);
  const topAppeal = primaryCounts[0]?.[0] || '--';
  const topAppealShare = totalAds && primaryCounts[0] ? Math.round((primaryCounts[0][1] / totalAds) * 100) : 0;

  document.getElementById('kpi-total-ads').textContent = totalAds;
  document.getElementById('kpi-new-count').textContent = `上次排程新增 ${state.meta.last_run_new_count ?? 0} 則`;
  document.getElementById('kpi-total-projects').textContent = uniqueProjects;
  document.getElementById('kpi-district-coverage').textContent = `涵蓋 ${uniqueDistricts} 個台中行政區`;
  document.getElementById('kpi-top-appeal').textContent = topAppeal;
  document.getElementById('kpi-top-appeal-share').textContent = `主訴求佔比 ${topAppealShare}%`;
  document.getElementById('kpi-avg-days').textContent = `${avgDays} 天`;
  document.getElementById('kpi-max-days').textContent = `最長已投放 ${maxDays} 天`;
  document.getElementById('last-updated-display').textContent = `最後同步：${formatTaiwanTime(state.meta.last_updated)}`;

  renderAppealChart();
  renderDistrictChart();
  renderPlatformAndCta();
  renderEvergreenTop5();
}

function renderAppealChart() {
  const container = document.getElementById('chart-appeals');
  const counts =
    state.appealChartMode === 'primary'
      ? countBy(state.ads, (a) => a.primary_appeal)
      : countBy(state.ads, (a) => [a.primary_appeal, ...(a.secondary_appeals || [])]);

  const maxVal = counts[0]?.[1] || 1;

  container.innerHTML = counts
    .map(([label, count]) => {
      const pct = Math.max(6, Math.round((count / maxVal) * 100));
      return `
        <div class="bar-row" data-jump-appeal="${escapeHtml(label)}" title="點擊篩選「${escapeHtml(label)}」相關廣告">
          <span class="bar-label">${escapeHtml(label)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <span class="bar-count">${count} 則</span>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-jump-appeal]').forEach((el) => {
    el.addEventListener('click', () => {
      resetFilters(false);
      state.filters.appeal = el.dataset.jumpAppeal;
      syncFilterInputs();
      switchView('library');
    });
  });
}

function renderDistrictChart() {
  const container = document.getElementById('chart-districts');
  const counts = countBy(state.ads, (a) => a.district);
  const maxVal = counts[0]?.[1] || 1;

  container.innerHTML = counts
    .map(([district, count]) => {
      const pct = Math.max(8, Math.round((count / maxVal) * 100));
      return `
        <div class="bar-row" data-jump-district="${escapeHtml(district)}" title="點擊查看${escapeHtml(district)}廣告">
          <span class="bar-label">${escapeHtml(district)}</span>
          <div class="bar-track"><div class="bar-fill secondary" style="width:${pct}%"></div></div>
          <span class="bar-count">${count} 則</span>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-jump-district]').forEach((el) => {
    el.addEventListener('click', () => {
      resetFilters(false);
      state.filters.district = el.dataset.jumpDistrict;
      syncFilterInputs();
      switchView('library');
    });
  });
}

function renderPlatformAndCta() {
  const platContainer = document.getElementById('chart-platforms');
  const platforms = ['Facebook', 'Instagram', 'Threads'];
  platContainer.innerHTML = platforms
    .map((p) => {
      const count = state.ads.filter((a) => (a.platforms || []).includes(p)).length;
      return `
        <div class="platform-stat-box" data-jump-platform="${p}">
          <span class="p-name">${p}</span>
          <strong class="p-val">${count}</strong>
        </div>
      `;
    })
    .join('');

  platContainer.querySelectorAll('[data-jump-platform]').forEach((el) => {
    el.addEventListener('click', () => {
      resetFilters(false);
      state.filters.platform = el.dataset.jumpPlatform;
      syncFilterInputs();
      switchView('library');
    });
  });

  const ctaCounts = countBy(state.ads, (a) => a.cta_type);
  document.getElementById('chart-cta').innerHTML = ctaCounts
    .map(([cta, count]) => `<span class="tag-stat-pill">${escapeHtml(cta)} <span>${count}</span></span>`)
    .join('');
}

function renderEvergreenTop5() {
  const top5 = [...state.ads].sort((a, b) => (b.days_active || 0) - (a.days_active || 0)).slice(0, 5);
  const container = document.getElementById('top-evergreen-list');

  container.innerHTML = top5
    .map((ad) => {
      const linkParams = getProjectLinkParams(ad);
      const projectHref = buildProjectHref(linkParams.name, linkParams.pageId);
      const projectCount = getProjectAdCountByParams(linkParams.name, linkParams.pageId);
      return `
      <div class="evergreen-item" data-open-ad="${escapeHtml(ad.ad_id)}">
        <div class="evergreen-main">
          <div class="evergreen-title">
            <a
              class="project-link"
              href="${escapeHtml(projectHref)}"
              data-open-project-name="${escapeHtml(linkParams.name)}"
              data-open-project-page="${escapeHtml(linkParams.pageId)}"
              title="查看「${escapeHtml(linkParams.name)}」全部 ${projectCount} 則廣告"
            >${escapeHtml(linkParams.name)}</a>
            <span class="appeal-pill primary">${escapeHtml(ad.primary_appeal)}</span>
          </div>
          <div class="evergreen-sub">${escapeHtml(ad.district)}・${escapeHtml(ad.zone)}｜${escapeHtml(
        ad.price_highlight
      )}</div>
        </div>
        <span class="days-badge ${ad.days_active >= 30 ? 'hot' : ''}">投放 ${ad.days_active} 天</span>
      </div>
    `;
    })
    .join('');

  bindProjectLinks(container);
  container.querySelectorAll('[data-open-ad]').forEach((el) => {
    el.addEventListener('click', () => openAdModal(el.dataset.openAd));
  });
}

// ==================== 渲染：廣告卡片共用元件 ====================

function formatAdCopyHtml(rawText) {
  const escaped = escapeHtml(rawText || '');
  return escaped.replace(/(#[^\s#<]+)/g, '<span class="ad-copy-hashtag">$1</span>');
}

function createAdCardHtml(ad) {
  const isSaved = state.bookmarks.has(ad.ad_id);
  const hasNote = Boolean((state.notes[ad.ad_id] || '').trim());
  const shortPlatform = (p) => (p === 'Facebook' ? 'FB' : p === 'Instagram' ? 'IG' : 'Threads');
  const displayName = ad.page_name || ad.project_name || '未知粉專';
  const avatarChar = displayName.trim().slice(0, 1);
  const copyText = (ad.ad_copy || '').trim();
  const isLongCopy = copyText.length > 110 || copyText.split('\n').length > 4;

  const projectLink = getProjectLinkParams(ad);
  const projectHref = buildProjectHref(projectLink.name, projectLink.pageId);
  const projectCount = getProjectAdCountByParams(projectLink.name, projectLink.pageId);

  // 若為同時投遞多建案的建商粉專，頂部粉專名連到整個粉專，案名連到該單一建案；一般單案粉專兩者一致
  const authorTargetName = projectLink.isMultiProjectPage ? displayName : projectLink.name;
  const authorTargetPageId = projectLink.isMultiProjectPage ? projectLink.rawPageId : projectLink.pageId;
  const authorHref = buildProjectHref(authorTargetName, authorTargetPageId);
  const authorCount = projectLink.isMultiProjectPage
    ? getProjectAdCountByParams(authorTargetName, authorTargetPageId)
    : projectCount;

  // 完整不裁切的圖片或影片區塊（影片改為輕量點擊載入，避免 iPhone 同時建立上百個影片解碼器卡頓）
  let mediaHtml = '';
  if (ad.video_url) {
    const posterContent = ad.image_url
      ? `<img class="ad-media-img" src="${escapeHtml(ad.image_url)}" alt="${escapeHtml(
          displayName
        )} 影片預覽圖" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-open-ad="${escapeHtml(
          ad.ad_id
        )}" />`
      : `<div class="video-poster-fallback" data-open-ad="${escapeHtml(ad.ad_id)}">短影音廣告素材</div>`;
    mediaHtml = `
      <div
        class="ad-media-wrap ad-media-video-wrap"
        data-ad-id="${escapeHtml(ad.ad_id)}"
        data-video-src="${escapeHtml(ad.video_url)}"
        data-video-poster="${escapeHtml(ad.image_url || '')}"
        data-ad-library-url="${escapeHtml(ad.ad_library_url || '')}"
        data-ad-alt="${escapeHtml(displayName)} 影片預覽圖"
      >
        ${posterContent}
        <button type="button" class="video-play-overlay" data-play-video aria-label="播放影片">▶ 播放影片</button>
      </div>
    `;
  } else if (ad.image_url) {
    mediaHtml = `
      <div class="ad-media-wrap">
        <img class="ad-media-img" src="${escapeHtml(ad.image_url)}" alt="${escapeHtml(
      displayName
    )} 廣告原圖" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-open-ad="${escapeHtml(ad.ad_id)}" />
      </div>
    `;
  } else {
    mediaHtml = `
      <div class="ad-media-wrap ad-media-placeholder" data-open-ad="${escapeHtml(ad.ad_id)}" style="cursor:pointer;">
        <div class="banner-project">${escapeHtml(projectLink.name)}</div>
        <div class="banner-price">${escapeHtml(ad.price_highlight || '未公開價格')}</div>
      </div>
    `;
  }

  const ctaTitle = ad.link_title || projectLink.name;
  const ctaDesc =
    ad.link_description ||
    [ad.price_highlight !== '未公開價格' ? ad.price_highlight : '', ad.room_types !== '未標示' ? ad.room_types : '']
      .filter(Boolean)
      .join('｜');
  const ctaBtnText = ad.cta_text || '查看詳情';

  return `
    <article class="ad-card" data-ad-id="${escapeHtml(ad.ad_id)}">
      <!-- 1. 仿 Facebook 贊助貼文頂部 -->
      <div class="ad-post-header">
        <div class="ad-post-author">
          <div class="ad-avatar" aria-hidden="true">${escapeHtml(avatarChar)}</div>
          <div class="ad-author-info">
            <div class="ad-author-name-row">
              <a
                class="ad-author-name project-link"
                href="${escapeHtml(authorHref)}"
                data-open-project-name="${escapeHtml(authorTargetName)}"
                data-open-project-page="${escapeHtml(authorTargetPageId)}"
                title="查看「${escapeHtml(authorTargetName)}」全部 ${authorCount} 則廣告"
              >${escapeHtml(displayName)}</a>
              ${authorCount > 1 ? `<span class="project-count-chip">${authorCount}則</span>` : ''}
            </div>
            <div class="ad-author-meta">
              ${
                projectLink.isMultiProjectPage && projectLink.name !== displayName
                  ? `<a class="project-link" href="${escapeHtml(projectHref)}" data-open-project-name="${escapeHtml(
                      projectLink.name
                    )}" data-open-project-page="" title="查看「${escapeHtml(
                      projectLink.name
                    )}」全部 ${projectCount} 則廣告">案名：${escapeHtml(projectLink.name)}</a><span>·</span>`
                  : ''
              }
              <span>贊助</span>
              <span>·</span>
              <span>${escapeHtml(ad.district)}${ad.zone && ad.zone !== '一般市區' ? `・${escapeHtml(ad.zone)}` : ''}</span>
              <span>·</span>
              <span>${escapeHtml(ad.creative_type)}</span>
              ${
                Number(ad.collation_count) > 1
                  ? `<span>·</span><span class="collation-badge" title="Meta 廣告檔案庫折疊顯示：共有 ${Number(
                      ad.collation_count
                    )} 則廣告使用此相同素材與文案">×${Number(ad.collation_count)} 同素材</span>`
                  : ''
              }
            </div>
          </div>
        </div>
        <div class="ad-header-actions">
          <span class="days-badge ${ad.status === 'ended' ? 'ended' : ad.days_active >= 30 ? 'hot' : ''}">${
    ad.status === 'ended' ? `已下架・共 ${ad.days_active} 天` : `投放 ${ad.days_active} 天`
  }</span>
          <button type="button" class="bookmark-btn ${isSaved ? 'saved' : ''}" data-toggle-bookmark="${escapeHtml(
    ad.ad_id
  )}">
            ${isSaved ? '★ 已收藏' : '☆ 收藏'}
          </button>
        </div>
      </div>

      <!-- 2. AI 訴求標籤 -->
      <div class="ad-tags-strip">
        <span class="appeal-pill primary">主：${escapeHtml(ad.primary_appeal)}</span>
        ${(ad.secondary_appeals || [])
          .map((a) => `<span class="appeal-pill secondary">${escapeHtml(a)}</span>`)
          .join('')}
      </div>

      <!-- 3. 完整廣告文字 -->
      ${
        copyText
          ? `
        <div class="ad-copy-block">
          <p class="ad-copy-full-inline ${isLongCopy ? 'clamped' : ''}" id="copy-${escapeHtml(
              ad.ad_id
            )}">${formatAdCopyHtml(copyText)}</p>
          ${
            isLongCopy
              ? `<button type="button" class="btn-expand-copy" data-toggle-copy="copy-${escapeHtml(
                  ad.ad_id
                )}">顯示完整文案</button>`
              : ''
          }
        </div>
      `
          : ''
      }

      <!-- 4. 完整不裁切廣告圖片或影片 -->
      ${mediaHtml}

      <!-- 5. 仿 Facebook 底部 CTA 條 -->
      <div class="ad-cta-bar">
        <div class="ad-cta-info">
          <div class="ad-cta-kicker">${escapeHtml(ad.cta_type || '廣告導流')}</div>
          <div class="ad-cta-title">
            <a
              class="project-link"
              href="${escapeHtml(projectHref)}"
              data-open-project-name="${escapeHtml(projectLink.name)}"
              data-open-project-page="${escapeHtml(projectLink.pageId)}"
              title="查看「${escapeHtml(projectLink.name)}」全部 ${projectCount} 則廣告"
            >${escapeHtml(ctaTitle)}</a>
          </div>
          ${ctaDesc ? `<div class="ad-cta-desc">${escapeHtml(ctaDesc)}</div>` : ''}
        </div>
        <span class="ad-cta-pill">${escapeHtml(ctaBtnText)}</span>
      </div>

      <!-- 6. AI 點評與底部工具列 -->
      ${
        ad.ai_summary
          ? `<div class="ad-ai-strip"><strong>AI 摘要</strong><span>${escapeHtml(ad.ai_summary)}</span></div>`
          : ''
      }

      <div class="ad-card-footer">
        <div class="platform-pills">
          ${(ad.platforms || []).map((p) => `<span class="platform-tag">${shortPlatform(p)}</span>`).join('')}
          ${hasNote ? `<span class="note-indicator">✎ 有筆記</span>` : ''}
        </div>
        <button type="button" class="btn-text" data-open-ad="${escapeHtml(ad.ad_id)}">詳情・筆記・原連結 →</button>
      </div>
    </article>
  `;
}

function bindCardEvents(container) {
  bindProjectLinks(container);
  container.querySelectorAll('[data-open-ad]').forEach((el) => {
    el.addEventListener('click', () => openAdModal(el.dataset.openAd));
  });
  container.querySelectorAll('[data-toggle-bookmark]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleBookmark(btn.dataset.toggleBookmark);
    });
  });
  container.querySelectorAll('[data-toggle-copy]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = document.getElementById(btn.dataset.toggleCopy);
      if (!target) return;
      const expanded = !target.classList.toggle('clamped');
      btn.textContent = expanded ? '顯示較少' : '顯示完整文案';
    });
  });
  container.querySelectorAll('[data-play-video]').forEach((btn) => {
    const wrap = btn.closest('.ad-media-video-wrap');
    if (!wrap) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const src = wrap.dataset.videoSrc;
      const poster = wrap.dataset.videoPoster || '';
      const metaUrl = wrap.dataset.adLibraryUrl || '';
      const altText = wrap.dataset.adAlt || '影片預覽圖';
      const adId = wrap.dataset.adId || '';
      if (!src) return;

      // 暫停頁面上其他正在播放的影片，節省手機記憶體
      document.querySelectorAll('video').forEach((v) => {
        try {
          v.pause();
        } catch {}
      });

      const video = document.createElement('video');
      video.className = 'ad-media-video';
      video.controls = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.setAttribute('referrerpolicy', 'no-referrer');
      if (poster) video.poster = poster;
      video.addEventListener(
        'error',
        () => {
          renderVideoFallback(wrap, { posterUrl: poster, metaUrl, altText, isModal: false, adId });
        },
        { once: true }
      );
      video.src = src;

      wrap.innerHTML = '';
      wrap.appendChild(video);
      video.play().catch(() => {});
    });
  });
}

// ==================== 渲染：廣告素材庫 ====================

const ALL_TAICHUNG_DISTRICTS = [
  '中區', '東區', '南區', '西區', '北區',
  '北屯區', '西屯區', '南屯區',
  '太平區', '大里區', '霧峰區', '烏日區',
  '豐原區', '后里區', '石岡區', '東勢區', '和平區', '新社區',
  '潭子區', '大雅區', '神岡區',
  '大肚區', '沙鹿區', '龍井區', '梧棲區', '清水區', '大甲區', '外埔區', '大安區',
];

function populateFilterOptions() {
  const districtSelect = document.getElementById('filter-district');
  const countMap = new Map(countBy(state.ads, (a) => a.district));
  const extraUnknown = countMap.has('台中市') ? ['台中市'] : [];
  const allOptions = [...ALL_TAICHUNG_DISTRICTS, ...extraUnknown];

  districtSelect.innerHTML =
    `<option value="">全部行政區（${state.ads.length}）</option>` +
    allOptions
      .map((d) => {
        const cnt = countMap.get(d) || 0;
        const label = d === '台中市' ? `未指定行政區（台中市） (${cnt})` : `${d} (${cnt})`;
        return `<option value="${escapeHtml(d)}">${escapeHtml(label)}</option>`;
      })
      .join('');

  const appeals = countBy(state.ads, (a) => [a.primary_appeal, ...(a.secondary_appeals || [])]);
  const chipsContainer = document.getElementById('appeal-filter-chips');
  chipsContainer.innerHTML = appeals
    .map(
      ([label, count]) => `
      <button type="button" class="filter-chip" data-appeal-chip="${escapeHtml(label)}">
        ${escapeHtml(label)} (${count})
      </button>
    `
    )
    .join('');

  chipsContainer.querySelectorAll('[data-appeal-chip]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const val = chip.dataset.appealChip;
      state.filters.appeal = state.filters.appeal === val ? '' : val;
      syncFilterInputs();
      renderLibrary();
    });
  });
}

function syncFilterInputs() {
  document.getElementById('filter-search').value = state.filters.search;
  document.getElementById('filter-district').value = state.filters.district;
  document.getElementById('filter-platform').value = state.filters.platform;
  document.getElementById('filter-sort').value = state.filters.sort;

  document.querySelectorAll('[data-appeal-chip]').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.appealChip === state.filters.appeal);
  });

  const hasActiveFilter = Boolean(
    state.filters.search ||
      state.filters.district ||
      state.filters.platform ||
      state.filters.appeal ||
      state.filters.projectName ||
      state.filters.pageId
  );
  document.getElementById('btn-reset-filters').classList.toggle('hidden', !hasActiveFilter);
}

function resetFilters(shouldRender = true, pushHistory = false) {
  state.filters = {
    search: '',
    district: '',
    platform: '',
    appeal: '',
    sort: 'newest',
    projectName: '',
    pageId: '',
  };
  syncFilterInputs();
  syncUrlWithProjectFilter(pushHistory);
  if (shouldRender) renderLibrary();
}

function appendMoreLibraryCards() {
  const grid = document.getElementById('ad-card-grid');
  const loadWrap = document.getElementById('library-load-more-wrap');
  const loadBtn = document.getElementById('btn-load-more-ads');

  const start = state.libraryRenderedCount;
  const end = Math.min(start + PAGE_SIZE, state.libraryList.length);
  if (start >= end) {
    loadWrap?.classList.add('hidden');
    return;
  }

  const chunkHtml = state.libraryList.slice(start, end).map(createAdCardHtml).join('');
  const temp = document.createElement('div');
  temp.innerHTML = chunkHtml;
  const fragment = document.createDocumentFragment();
  while (temp.firstElementChild) {
    const card = temp.firstElementChild;
    bindCardEvents(card);
    fragment.appendChild(card);
  }
  grid.appendChild(fragment);
  state.libraryRenderedCount = end;

  if (end < state.libraryList.length) {
    loadWrap?.classList.remove('hidden');
    if (loadBtn) {
      loadBtn.textContent = `載入更多廣告（已顯示 ${end} / ${state.libraryList.length} 則）`;
    }
  } else {
    loadWrap?.classList.add('hidden');
  }
}

function renderLibrary() {
  const list = getFilteredAds();
  const grid = document.getElementById('ad-card-grid');
  const empty = document.getElementById('library-empty-state');
  const loadWrap = document.getElementById('library-load-more-wrap');
  const banner = document.getElementById('project-filter-banner');

  state.libraryList = list;
  state.libraryRenderedCount = 0;

  const isProjectMode = Boolean(state.filters.projectName || state.filters.pageId);
  if (banner) {
    if (isProjectMode) {
      const allProjectAds = state.ads.filter((item) =>
        matchesProjectFilter(item, state.filters.projectName, state.filters.pageId)
      );
      const totalForProject = allProjectAds.length;
      const activeForProject = allProjectAds.filter((a) => a.status !== 'ended');
      const endedCount = totalForProject - activeForProject.length;
      const sumCollation = (arr) => arr.reduce((s, a) => s + Math.max(1, Number(a.collation_count) || 1), 0);
      const activeCollated = sumCollation(activeForProject);
      const listCollated = sumCollation(list);

      const titleText =
        state.filters.projectName ||
        list[0]?.page_name ||
        list[0]?.project_name ||
        `粉專 #${state.filters.pageId}`;
      document.getElementById('project-banner-title').textContent = titleText;

      const parts = [];
      if (list.length < totalForProject) {
        parts.push(`顯示 ${list.length} / 歷史共 ${totalForProject} 組素材`);
        if (listCollated > list.length) parts.push(`含同素材多版本共 ${listCollated} 則`);
      } else {
        parts.push(`投放中 ${activeForProject.length} 組素材`);
        if (activeCollated > activeForProject.length) parts.push(`含同素材多版本共 ${activeCollated} 則`);
        if (endedCount > 0) parts.push(`已下架 ${endedCount} 組`);
      }
      document.getElementById('project-banner-count').textContent = parts.join('・');

      const uniquePageIds = [...new Set(list.map((a) => (a.page_id ? String(a.page_id) : '')).filter(Boolean))];
      const bannerPageId = state.filters.pageId || (uniquePageIds.length === 1 ? uniquePageIds[0] : '');
      const metaPageBtn = document.getElementById('btn-project-meta-page');
      if (metaPageBtn) {
        if (bannerPageId) {
          metaPageBtn.href = `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=TW&search_type=page&view_all_page_id=${encodeURIComponent(
            bannerPageId
          )}`;
          metaPageBtn.classList.remove('hidden');
        } else {
          metaPageBtn.classList.add('hidden');
        }
      }
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  const listCollatedTotal = list.reduce((s, a) => s + Math.max(1, Number(a.collation_count) || 1), 0);
  const collatedSuffix = listCollatedTotal > list.length ? `（含同素材多版本共 ${listCollatedTotal} 則）` : '';
  document.getElementById('library-result-summary').textContent = isProjectMode
    ? `目前檢視「${state.filters.projectName || `粉專 #${state.filters.pageId}`}」：共 ${
        list.length
      } 組廣告素材${collatedSuffix}（總庫 ${state.ads.length} 組）`
    : `共符合 ${list.length} 則台中建案付費廣告${collatedSuffix}（總庫 ${state.ads.length} 則）`;

  grid.innerHTML = '';
  if (list.length === 0) {
    empty.classList.remove('hidden');
    loadWrap?.classList.add('hidden');
    return;
  }

  empty.classList.add('hidden');
  appendMoreLibraryCards();
}

// ==================== 渲染：建案競品總覽 ====================

function createProjectCardHtml(p) {
  const maxDays = Math.max(...p.ads.map((a) => a.days_active || 1));
  const activeAds = p.ads.filter((a) => a.status !== 'ended');
  const activeCollated = activeAds.reduce((s, a) => s + Math.max(1, Number(a.collation_count) || 1), 0);
  const allAppeals = [...new Set(p.ads.flatMap((a) => [a.primary_appeal, ...(a.secondary_appeals || [])]))];
  const platforms = [...new Set(p.ads.flatMap((a) => a.platforms || []))];
  const projectHref = buildProjectHref(p.project_name, p.page_id);

  return `
    <article class="project-card">
      <div class="project-card-head">
        <div>
          <h3>
            <a
              class="project-link"
              href="${escapeHtml(projectHref)}"
              data-open-project-name="${escapeHtml(p.project_name)}"
              data-open-project-page="${escapeHtml(p.page_id)}"
            >${escapeHtml(p.project_name)}</a>
          </h3>
          <div class="project-card-meta">${escapeHtml(p.developer)}｜${escapeHtml(p.district)}・${escapeHtml(
    p.zone
  )}</div>
        </div>
        <span class="days-badge ${p.ads.length > 1 ? 'hot' : ''}" title="投放中 ${activeAds.length} 組／歷史共 ${
    p.ads.length
  } 組${activeCollated > activeAds.length ? `／含同素材多版本共 ${activeCollated} 則` : ''}">
          ${activeAds.length} 組投放中${p.ads.length > activeAds.length ? `（歷史 ${p.ads.length}）` : ''}
        </span>
      </div>

      <div class="project-stats">
        <span>最長投放：<strong>${maxDays} 天</strong></span>
        <span>投放版位：<strong>${platforms.join(' / ')}</strong></span>
        ${
          activeCollated > activeAds.length
            ? `<span>含同素材多版本：<strong>共 ${activeCollated} 則</strong></span>`
            : ''
        }
      </div>

      <div>
        <div class="filter-label" style="margin-bottom:6px">測試中的廣告訴求：</div>
        <div class="tag-row">
          ${allAppeals.map((a) => `<span class="appeal-pill secondary">${escapeHtml(a)}</span>`).join('')}
        </div>
      </div>

      <div style="margin-top:auto; padding-top:6px;">
        <a
          class="btn-secondary"
          href="${escapeHtml(projectHref)}"
          data-open-project-name="${escapeHtml(p.project_name)}"
          data-open-project-page="${escapeHtml(p.page_id)}"
        >
          檢視此建案所有廣告 →
        </a>
      </div>
    </article>
  `;
}

function appendMoreProjectCards() {
  const grid = document.getElementById('projects-grid');
  const loadWrap = document.getElementById('projects-load-more-wrap');
  const loadBtn = document.getElementById('btn-load-more-projects');

  const start = state.projectsRenderedCount;
  const end = Math.min(start + PAGE_SIZE, state.projectsList.length);
  if (start >= end) {
    loadWrap?.classList.add('hidden');
    return;
  }

  const temp = document.createElement('div');
  temp.innerHTML = state.projectsList.slice(start, end).map(createProjectCardHtml).join('');
  const fragment = document.createDocumentFragment();
  while (temp.firstElementChild) {
    const card = temp.firstElementChild;
    bindProjectLinks(card);
    fragment.appendChild(card);
  }
  grid.appendChild(fragment);
  state.projectsRenderedCount = end;

  if (end < state.projectsList.length) {
    loadWrap?.classList.remove('hidden');
    if (loadBtn) {
      loadBtn.textContent = `載入更多建案（已顯示 ${end} / ${state.projectsList.length} 個）`;
    }
  } else {
    loadWrap?.classList.add('hidden');
  }
}

function renderProjects() {
  const grouped = new Map();
  for (const ad of state.ads) {
    const linkParams = getProjectLinkParams(ad);
    const key = linkParams.pageId ? `pid:${linkParams.pageId}` : `name:${linkParams.name.trim().toLowerCase()}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        project_name: linkParams.name,
        page_id: linkParams.pageId,
        developer: ad.developer,
        district: ad.district,
        zone: ad.zone,
        ads: [],
      });
    }
    const entry = grouped.get(key);
    if (!entry.page_id && linkParams.pageId) entry.page_id = linkParams.pageId;
    entry.ads.push(ad);
  }

  state.projectsList = [...grouped.values()].sort((a, b) => b.ads.length - a.ads.length);
  state.projectsRenderedCount = 0;

  const grid = document.getElementById('projects-grid');
  grid.innerHTML = '';
  appendMoreProjectCards();
}

// ==================== 渲染：我的收藏 ====================

function renderSaved() {
  const savedAds = state.ads.filter((a) => state.bookmarks.has(a.ad_id));
  const grid = document.getElementById('saved-card-grid');
  const empty = document.getElementById('saved-empty-state');

  if (savedAds.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  grid.innerHTML = savedAds.map(createAdCardHtml).join('');
  bindCardEvents(grid);
}

function toggleBookmark(adId) {
  if (state.bookmarks.has(adId)) {
    state.bookmarks.delete(adId);
  } else {
    state.bookmarks.add(adId);
  }
  savePersonalState();

  if (state.activeView === 'library') renderLibrary();
  if (state.activeView === 'saved') renderSaved();
  if (state.currentModalAdId === adId) {
    const btn = document.getElementById('modal-bookmark-btn');
    btn.textContent = state.bookmarks.has(adId) ? '★ 已收藏（點擊移除）' : '☆ 加入收藏';
  }
}

// ==================== 彈窗：廣告詳情與個人筆記 ====================

function openAdModal(adId) {
  const ad = state.ads.find((a) => a.ad_id === adId);
  if (!ad) return;
  state.currentModalAdId = adId;

  // 暫停背景卡片中正在播放的影片，避免聲音重疊
  document.querySelectorAll('video').forEach((v) => {
    try {
      v.pause();
    } catch {}
  });

  const projectLink = getProjectLinkParams(ad);
  const projectHref = buildProjectHref(projectLink.name, projectLink.pageId);
  const projectCount = getProjectAdCountByParams(projectLink.name, projectLink.pageId);
  const displayName = ad.page_name || ad.project_name || '未知建案';
  const modalHeadingName = projectLink.isMultiProjectPage ? projectLink.name : displayName;
  const metaUrl = ad.ad_library_url || 'https://www.facebook.com/ads/library/';

  const pageSuffix =
    projectLink.isMultiProjectPage && ad.page_name && ad.page_name !== projectLink.name
      ? `（粉專：${ad.page_name}）`
      : '';
  document.getElementById('modal-location').textContent = `${ad.district}・${ad.zone}｜${ad.developer}${pageSuffix}`;

  const modalProjectLink = document.getElementById('modal-project-link');
  if (modalProjectLink) {
    modalProjectLink.textContent = modalHeadingName;
    modalProjectLink.href = projectHref;
    modalProjectLink.title = `查看「${projectLink.name}」全部 ${projectCount} 則廣告`;
    modalProjectLink.onclick = (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      openProjectAds(projectLink.name, projectLink.pageId, true);
    };
  } else {
    document.getElementById('modal-title').textContent = modalHeadingName;
  }

  const allProjectBtn = document.getElementById('modal-all-project-ads-btn');
  if (allProjectBtn) {
    allProjectBtn.textContent = `查看「${projectLink.name}」全部 ${projectCount} 則廣告 →`;
    allProjectBtn.href = projectHref;
    allProjectBtn.onclick = (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      openProjectAds(projectLink.name, projectLink.pageId, true);
    };
  }

  const mediaHeading = document.getElementById('modal-media-heading');
  if (mediaHeading) {
    mediaHeading.textContent = `廣告素材（${ad.creative_type || (ad.video_url ? '影片' : '圖片')}）`;
  }

  const rawImgLink = document.getElementById('modal-raw-image-link');
  if (rawImgLink) {
    if (ad.image_url) {
      rawImgLink.href = ad.image_url;
      rawImgLink.classList.remove('hidden');
    } else {
      rawImgLink.href = '#';
      rawImgLink.classList.add('hidden');
    }
  }

  const mediaBox = document.getElementById('modal-media-container');
  mediaBox.innerHTML = '';
  mediaBox.classList.remove('hidden');

  if (ad.video_url) {
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('referrerpolicy', 'no-referrer');
    if (ad.image_url) video.poster = ad.image_url;
    video.addEventListener(
      'error',
      () => {
        renderVideoFallback(mediaBox, {
          posterUrl: ad.image_url || '',
          metaUrl,
          altText: `${projectLink.name} 完整廣告預覽圖`,
          isModal: true,
        });
      },
      { once: true }
    );
    video.src = ad.video_url;
    mediaBox.appendChild(video);
  } else if (ad.image_url) {
    const img = document.createElement('img');
    img.src = ad.image_url;
    img.alt = `${projectLink.name} 完整廣告圖片`;
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.addEventListener(
      'error',
      () => {
        mediaBox.innerHTML =
          '<div class="modal-media-empty">圖片素材暫無法載入，請點擊下方「前往 Meta 廣告檔案庫 ↗」檢視原素材。</div>';
      },
      { once: true }
    );
    mediaBox.appendChild(img);
  } else {
    mediaBox.innerHTML =
      '<div class="modal-media-empty">此廣告暫無本機圖片素材，請點擊下方「前往 Meta 廣告檔案庫 ↗」檢視原素材。</div>';
  }

  const cc = Math.max(1, Number(ad.collation_count) || 1);
  const ccNote = cc > 1 ? `（×${cc} 則同素材共用）` : '';
  document.getElementById('modal-specs').innerHTML = `
    <div class="spec-cell"><span class="spec-k">價格 / 付款亮點</span><span class="spec-v">${escapeHtml(
      ad.price_highlight
    )}</span></div>
    <div class="spec-cell"><span class="spec-k">房型坪數</span><span class="spec-v">${escapeHtml(
      ad.room_types
    )}</span></div>
    <div class="spec-cell"><span class="spec-k">投放天數 / 開始日</span><span class="spec-v">${
      ad.status === 'ended' ? `已下架・共 ${ad.days_active} 天` : `已投放 ${ad.days_active} 天`
    }（${escapeHtml(ad.start_date)} 起）</span></div>
    <div class="spec-cell"><span class="spec-k">平台 / 素材 / 導流</span><span class="spec-v">${escapeHtml(
      (ad.platforms || []).join(', ')
    )}｜${escapeHtml(ad.creative_type)}${escapeHtml(ccNote)}｜${escapeHtml(ad.cta_type)}</span></div>
  `;

  document.getElementById('modal-ai-summary').textContent = ad.ai_summary || '無摘要';
  document.getElementById('modal-appeals').innerHTML = [
    `<span class="appeal-pill primary">主訴求：${escapeHtml(ad.primary_appeal)}</span>`,
    ...(ad.secondary_appeals || []).map((a) => `<span class="appeal-pill secondary">${escapeHtml(a)}</span>`),
  ].join('');
  document.getElementById('modal-copy').textContent = ad.ad_copy || '（無文字文案）';
  document.getElementById('modal-note-input').value = state.notes[adId] || '';
  document.getElementById('modal-bookmark-btn').textContent = state.bookmarks.has(adId)
    ? '★ 已收藏（點擊移除）'
    : '☆ 加入收藏';
  document.getElementById('modal-meta-link').href = metaUrl;

  document.getElementById('ad-modal').classList.remove('hidden');
  const modalBody = document.querySelector('#ad-modal .modal-body');
  if (modalBody) modalBody.scrollTop = 0;
}

function closeAdModal() {
  const mediaBox = document.getElementById('modal-media-container');
  if (mediaBox) {
    mediaBox.querySelectorAll('video').forEach((v) => {
      try {
        v.pause();
      } catch {}
    });
    mediaBox.innerHTML = '';
  }
  document.getElementById('ad-modal').classList.add('hidden');
  state.currentModalAdId = null;
}

// ==================== 彈窗：自動化架構狀態 ====================

function openSystemModal() {
  const m = state.meta || {};
  document.getElementById('system-status-grid').innerHTML = `
    <div class="spec-cell"><span class="spec-k">排程時間（台灣時間）</span><span class="spec-v">每天 ${(
      m.schedule_tw || ['10:00', '18:00']
    ).join(' & ')}</span></div>
    <div class="spec-cell"><span class="spec-k">最後同步時間</span><span class="spec-v">${formatTaiwanTime(
      m.last_updated
    )}</span></div>
    <div class="spec-cell"><span class="spec-k">抓取模式</span><span class="spec-v">${escapeHtml(
      m.source_mode || 'meta_ad_library'
    )}</span></div>
    <div class="spec-cell"><span class="spec-k">AI 分析引擎</span><span class="spec-v">${escapeHtml(
      m.ai_mode || 'gemini_multimodal'
    )}</span></div>
  `;
  document.getElementById('system-modal').classList.remove('hidden');
}

function closeSystemModal() {
  document.getElementById('system-modal').classList.add('hidden');
}

// ==================== 匯出 CSV & 筆記備份 ====================

function exportFilteredCsv() {
  const list = state.activeView === 'saved' ? state.ads.filter((a) => state.bookmarks.has(a.ad_id)) : getFilteredAds();
  const headers = [
    '廣告ID',
    '建案名稱',
    '建商/代銷',
    '行政區',
    '重劃區',
    '主訴求',
    '次訴求',
    '價格亮點',
    '房型坪數',
    '平台',
    '素材類型',
    '導流CTA',
    '開始投放日',
    '已投放天數',
    'AI摘要',
    '個人筆記',
    'Meta檔案庫連結',
  ];

  const csvCell = (val) => `"${String(val ?? '').replaceAll('"', '""')}"`;
  const rows = list.map((ad) =>
    [
      ad.ad_id,
      ad.project_name,
      ad.developer,
      ad.district,
      ad.zone,
      ad.primary_appeal,
      (ad.secondary_appeals || []).join('、'),
      ad.price_highlight,
      ad.room_types,
      (ad.platforms || []).join('/'),
      ad.creative_type,
      ad.cta_type,
      ad.start_date,
      ad.days_active,
      ad.ai_summary,
      state.notes[ad.ad_id] || '',
      ad.ad_library_url,
    ]
      .map(csvCell)
      .join(',')
  );

  // 加入 UTF-8 BOM 確保 Excel 開啟繁體中文不亂碼
  const csvContent = '\uFEFF' + [headers.map(csvCell).join(','), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `台中建案廣告報表_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function exportPersonalNotes() {
  const payload = {
    exported_at: new Date().toISOString(),
    bookmarks: [...state.bookmarks],
    notes: state.notes,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `台中建案個人筆記備份_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// ==================== 事件綁定與啟動 ====================

function bindGlobalEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.getElementById('appeal-mode-all').addEventListener('click', () => {
    state.appealChartMode = 'all';
    document.getElementById('appeal-mode-all').classList.add('active');
    document.getElementById('appeal-mode-primary').classList.remove('active');
    renderAppealChart();
  });

  document.getElementById('appeal-mode-primary').addEventListener('click', () => {
    state.appealChartMode = 'primary';
    document.getElementById('appeal-mode-primary').classList.add('active');
    document.getElementById('appeal-mode-all').classList.remove('active');
    renderAppealChart();
  });

  document.getElementById('btn-see-all-longest').addEventListener('click', () => {
    resetFilters(false);
    state.filters.sort = 'longest';
    syncFilterInputs();
    switchView('library');
  });

  let searchTimer = null;
  document.getElementById('filter-search').addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    syncFilterInputs();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderLibrary(), 160);
  });
  document.getElementById('filter-status')?.addEventListener('change', (e) => {
    state.filters.status = e.target.value;
    syncFilterInputs();
    renderLibrary();
  });
  document.getElementById('filter-district').addEventListener('change', (e) => {
    state.filters.district = e.target.value;
    syncFilterInputs();
    renderLibrary();
  });
  document.getElementById('filter-platform').addEventListener('change', (e) => {
    state.filters.platform = e.target.value;
    syncFilterInputs();
    renderLibrary();
  });
  document.getElementById('filter-sort').addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    renderLibrary();
  });

  document.getElementById('btn-load-more-ads')?.addEventListener('click', appendMoreLibraryCards);
  document.getElementById('btn-load-more-projects')?.addEventListener('click', appendMoreProjectCards);

  if ('IntersectionObserver' in window) {
    const autoLoadObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (entry.target.id === 'library-load-more-wrap' && state.activeView === 'library') {
            appendMoreLibraryCards();
          } else if (entry.target.id === 'projects-load-more-wrap' && state.activeView === 'projects') {
            appendMoreProjectCards();
          }
        }
      },
      { rootMargin: '420px' }
    );
    const libSentinel = document.getElementById('library-load-more-wrap');
    const projSentinel = document.getElementById('projects-load-more-wrap');
    if (libSentinel) autoLoadObserver.observe(libSentinel);
    if (projSentinel) autoLoadObserver.observe(projSentinel);
  }

  const clearWithHistory = () => resetFilters(true, Boolean(state.filters.projectName || state.filters.pageId));
  document.getElementById('btn-reset-filters').addEventListener('click', clearWithHistory);
  document.getElementById('btn-empty-reset').addEventListener('click', clearWithHistory);
  document.getElementById('btn-clear-project-filter')?.addEventListener('click', clearWithHistory);
  document.getElementById('btn-copy-project-url')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-copy-project-url');
    const url = buildProjectUrl(state.filters.projectName, state.filters.pageId);
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = '✓ 已複製建案連結';
    } catch {
      window.prompt('請手動複製下方建案專屬廣告牆連結：', url);
      btn.textContent = '已顯示連結';
    }
    setTimeout(() => {
      btn.textContent = '複製建案連結';
    }, 2000);
  });
  document.getElementById('btn-go-library').addEventListener('click', () => switchView('library'));

  window.addEventListener('popstate', () => {
    const params = new URLSearchParams(window.location.search);
    const project = (params.get('project') || '').trim();
    const pageId = (params.get('page_id') || '').trim();
    if (project || pageId) {
      openProjectAds(project, pageId, false);
    } else if (state.filters.projectName || state.filters.pageId) {
      resetFilters(state.activeView === 'library', false);
    }
  });

  // 彈窗控制
  document.getElementById('btn-close-modal').addEventListener('click', closeAdModal);
  document.getElementById('ad-modal').addEventListener('click', (e) => {
    if (e.target.id === 'ad-modal') closeAdModal();
  });
  document.getElementById('modal-bookmark-btn').addEventListener('click', () => {
    if (state.currentModalAdId) toggleBookmark(state.currentModalAdId);
  });
  document.getElementById('modal-copy-link-btn').addEventListener('click', async () => {
    const link = document.getElementById('modal-meta-link').href;
    const btn = document.getElementById('modal-copy-link-btn');
    try {
      await navigator.clipboard.writeText(link);
      btn.textContent = '✓ 已複製連結';
    } catch {
      window.prompt('請手動複製下方 Meta 廣告檔案庫連結，貼到瀏覽器新分頁開啟：', link);
      btn.textContent = '已顯示連結';
    }
    setTimeout(() => {
      btn.textContent = '複製連結';
    }, 2000);
  });
  document.getElementById('modal-note-input').addEventListener('input', (e) => {
    if (!state.currentModalAdId) return;
    state.notes[state.currentModalAdId] = e.target.value;
    savePersonalState();
  });

  document.getElementById('btn-system-info').addEventListener('click', openSystemModal);
  document.getElementById('btn-open-guide-from-banner').addEventListener('click', openSystemModal);
  document.getElementById('btn-close-system-modal').addEventListener('click', closeSystemModal);
  document.getElementById('btn-close-system-ok').addEventListener('click', closeSystemModal);
  document.getElementById('system-modal').addEventListener('click', (e) => {
    if (e.target.id === 'system-modal') closeSystemModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAdModal();
      closeSystemModal();
    }
  });

  // 匯出與備份
  document.getElementById('btn-export-csv').addEventListener('click', exportFilteredCsv);
  document.getElementById('btn-export-notes').addEventListener('click', exportPersonalNotes);
  document.getElementById('input-import-notes').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (Array.isArray(parsed.bookmarks)) {
        parsed.bookmarks.forEach((id) => state.bookmarks.add(id));
      }
      if (parsed.notes && typeof parsed.notes === 'object') {
        Object.assign(state.notes, parsed.notes);
      }
      savePersonalState();
      renderSaved();
      alert('個人收藏與筆記已成功還原！');
    } catch {
      alert('檔案格式錯誤，請選擇先前匯出的備份 JSON 檔。');
    }
    e.target.value = '';
  });
}

async function init() {
  loadPersonalState();
  bindGlobalEvents();

  try {
    const db = await fetchAdsData();
    state.meta = db.meta || {};
    state.ads = Array.isArray(db.ads) ? db.ads : [];
    rebuildProjectIndex();

    if (state.meta.is_sample_data) {
      document.getElementById('sample-banner').classList.remove('hidden');
    }

    updateNavCounts();
    populateFilterOptions();
    renderOverview();

    const params = new URLSearchParams(window.location.search);
    const initialProject = (params.get('project') || '').trim();
    const initialPageId = (params.get('page_id') || '').trim();
    if (initialProject || initialPageId) {
      openProjectAds(initialProject, initialPageId, false);
    }
  } catch (err) {
    console.error(err);
    document.getElementById('kpi-strip').innerHTML = `<div class="panel">資料載入失敗：${escapeHtml(
      err.message
    )}</div>`;
  }
}

init();
