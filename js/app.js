/**
 * 网页壳子主程序
 *
 * 三视图：首页(目录) / 详情页 / 播放页
 * 路由用 hash，不依赖服务端 rewrite，静态托管即可跑。
 */

import { AddonClient, normalizeAddonUrl } from './api.js';
import { Player, sortStreams, detectQuality, isBrowserPlayable, ytThumb, escapeHtml } from './player.js';
import { languageName } from './subtitles.js';
import * as store from './store.js';

const PAGE_SIZE = 20;

/** 旧版本内置的静态示例插件：不再默认加载，历史数据也会在启动时清掉 */
const LEGACY_DEMO_ADDON = /17683813062\.github\.io\/stremio-addon(\/|$)/i;

const state = {
  client: null,
  manifest: null,
  view: 'home',
  currentMeta: null,
  currentStreams: [],
  currentVideoId: null,
  player: null,
  subtitleTracks: [],
  searchQuery: '',
  /** 当前激活插件 id */
  activeId: '',
  /** 已添加插件列表 */
  addonList: [],
  /** 选集顺序：asc 正序 / desc 倒序（持久化到 localStorage） */
  epOrder: localStorage.getItem('swp.epOrder') === 'desc' ? 'desc' : 'asc',
  /** 详情页的来源列表：返回时回到这个列表，而不是播放页 */
  detailFrom: '',
  /** 双指捏合设定的列表列数（0 = 自动；只在本次会话生效，不持久化） */
  gridCols: 0,
};

const el = {};

/* ==================== 工具 ==================== */

function qs(name) {
  return new URLSearchParams(location.hash.slice(1)).get(name);
}

function setHash(params) {
  const s = new URLSearchParams(params);
  location.hash = s.toString();
}

function fmtTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

function toast(msg, kind = 'info') {
  const box = el.toast;
  box.textContent = msg;
  box.className = `toast show ${kind}`;
  clearTimeout(box._timer);
  box._timer = setTimeout(() => { box.className = 'toast'; }, 2800);
}

function posterOf(meta) {
  if (!meta) return '';
  return imgUrl(meta.poster) || imgUrl(meta.background) || '';
}

/**
 * 取图片地址，兼容 Stremio 协议里的两种写法：
 *   "poster": "https://..."            （规范字符串形式）
 *   "poster": { "type": "poster", "url": "https://..." }  （部分插件用对象形式）
 */
function imgUrl(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    if (typeof v.url === 'string') return v.url;
    if (v.url && typeof v.url === 'object') return imgUrl(v.url);
  }
  return '';
}

/* ==================== 封面加速 ==================== */

/**
 * 提前与封面 CDN 建立连接。
 * 站点封面大多在同一个 CDN 上（实测单张要 3~45 秒），
 * 提前完成 DNS + TLS 握手能让首屏封面快上好几秒。
 */
const preconnected = new Set();

function preconnectImages(urls) {
  urls.forEach((u) => {
    if (!u) return;
    let origin;
    try {
      origin = new URL(u, location.href).origin;
    } catch {
      return;
    }
    if (!origin || origin === location.origin || preconnected.has(origin)) return;
    preconnected.add(origin);

    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    // 不要设 crossOrigin：封面 <img> 没有 crossorigin 属性，
    // 设了反而会另开一条 CORS 连接池，图片请求用不上，浪费一次 TLS 握手。
    document.head.appendChild(link);

    // dns-prefetch 兜底（部分浏览器不认 preconnect 的 crossOrigin）
    const dns = document.createElement('link');
    dns.rel = 'dns-prefetch';
    dns.href = origin;
    document.head.appendChild(dns);
  });
}

/** 收集一批条目的封面地址，做预连接 */
function preconnectFor(metas) {
  preconnectImages((metas || []).slice(0, 8).map(posterOf));
}

/* ==================== 封面按需加载 ==================== */
/**
 * 首页一次会渲染上百张封面（11 个目录 × 20 条）。若一次性全部下载，
 * 浏览器每域名只有 6 条并发连接，最后几张要等几十秒才出现。
 * 这里改成 data-src + IntersectionObserver：只有滚动到视口附近的卡片才真正开始下载，
 * 首屏依然立即加载（第一行直接给 src），观感不变但排队大幅缩短。
 */

/** 1×1 透明 GIF，占位用，避免出现破图图标 */
const BLANK_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

let posterObserver = null;

function getPosterObserver() {
  if (posterObserver) return posterObserver;
  if (typeof IntersectionObserver === 'undefined') return null;
  posterObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      loadPosterImg(entry.target);
      posterObserver.unobserve(entry.target);
    });
  }, { rootMargin: '600px 0px' });
  return posterObserver;
}

/** 给 <img> 填上真实地址，浏览器随即开始下载 */
function loadPosterImg(img) {
  if (!img) return;
  const url = img.getAttribute('data-src');
  if (!url) return;
  img.removeAttribute('data-src');
  img.setAttribute('src', url);
}

/** 把容器内所有待加载的图片挂上观察者 */
function observePosters(root) {
  const scope = root || document;
  const imgs = scope.querySelectorAll('img[data-src]');
  if (!imgs.length) return;
  const io = getPosterObserver();
  if (!io) { imgs.forEach(loadPosterImg); return; }
  imgs.forEach((img) => io.observe(img));
}

/**
 * 图片真正解码完成时调用。
 * 占位图（1×1 透明 GIF）也会触发 onload，所以要按 naturalWidth 过滤，
 * 否则骨架屏会被误判成「已加载」而提前消失。
 */
function markImgLoaded(img) {
  if (!img || !img.naturalWidth || img.naturalWidth <= 1) return;
  img.classList.add('loaded');
  const wrap = img.parentNode;
  if (wrap && wrap.classList && wrap.classList.contains('sk')) wrap.classList.remove('sk');
}

/* ==================== 初始化 ==================== */

async function boot() {
  cacheDom();
  bindEvents();

  // 旧版本只存了一个插件地址，先迁移成列表
  store.migrateLegacyAddon();
  state.addonList = store.addons.getAll();

  // 不再内置示例插件；老用户本地残留的示例插件也清掉
  state.addonList.filter((a) => LEGACY_DEMO_ADDON.test(a.url))
    .forEach((a) => { state.addonList = store.addons.remove(a.id); });
  if (LEGACY_DEMO_ADDON.test(store.addonUrl.get())) store.addonUrl.set('');

  const activeId = store.activeAddon.get();
  const active = state.addonList.find((a) => a.id === activeId);
  const url = active?.url || state.addonList[0]?.url || store.addonUrl.get();

  if (url) {
    await connect(url, { addonId: active?.id || '' });
  } else {
    state.sections = [];
    el.addonStatus.textContent = '未添加插件';
    renderNoAddon();
  }

  window.addEventListener('hashchange', route);
  route();

  // 切换到其他标签页时暂停播放，避免后台继续出声
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.player && state.view === 'player') {
      saveProgress(true);
      state.player.pause();
    }
    // 页面不可见时停掉轮播计时，回来再继续
    if (document.hidden) {
      stopCarousel();
    } else if (state.view === 'home' && carouselRestart) {
      carouselRestart();
    }
  });
  window.addEventListener('pagehide', () => saveProgress(true));
}

function cacheDom() {
  const ids = [
    'app', 'header', 'searchInput', 'searchForm', 'loading',
    'home', 'detail', 'player', 'toast', 'heroSection', 'catalogSections', 'catalogSkeleton', 'homeSpinner',
    'searchResults', 'detailContent', 'video', 'iframeHost', 'playerTitle',
    'playerMeta', 'streamList', 'subtitleList', 'episodeList', 'backBtn',
    'playerBody', 'playBtn', 'progressBar', 'timeLabel', 'qualityBadge',
    'configForm', 'addonStatus', 'resumeBanner', 'favRow',
    'addonList', 'addonAddBtn', 'configScopeName', 'clearDataBtn',
    'tabHome', 'tabSearch', 'tabPlugins', 'tabSettings',
    'searchPage', 'pluginsPage', 'settingsPage',
    'addonModal', 'addonUrls', 'addonModalClose', 'addonModalCancel', 'addonModalSubmit',
  ];
  ids.forEach((id) => { el[id] = document.getElementById(id); });
}

function bindEvents() {
  /* ---------- 搜索页 ---------- */
  el.searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = el.searchInput.value.trim();
    state.searchQuery = q;
    if (q) setHash({ view: 'search', q });
    else setHash({ view: 'home' });
  });

  /* ---------- 底部 tab 栏：切到真正的页面 ---------- */
  el.tabHome.addEventListener('click', () => setHash({ view: 'home' }));
  el.tabSearch.addEventListener('click', () => setHash({ view: 'search', q: state.searchQuery || '' }));
  el.tabPlugins.addEventListener('click', () => setHash({ view: 'plugins' }));
  el.tabSettings.addEventListener('click', () => setHash({ view: 'settings' }));

  /* ---------- 添加插件弹窗 ---------- */
  el.addonAddBtn.addEventListener('click', openAddonModal);
  el.addonModalClose.addEventListener('click', closeAddonModal);
  el.addonModalCancel.addEventListener('click', closeAddonModal);
  el.addonModal.addEventListener('click', (e) => {
    if (e.target === el.addonModal) closeAddonModal();
  });
  el.addonModalSubmit.addEventListener('click', addAddonsFromModal);

  // ESC 只负责关闭弹窗；tab 页面由路由控制
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isAddonModalOpen()) closeAddonModal();
  });

  el.backBtn.addEventListener('click', () => {
    if (state.view === 'player') {
      goDetail(state.currentMeta?.type, state.currentMeta?.id);
    } else {
      setHash({ view: 'home' });
    }
  });

  // 清除本地观看记录
  el.clearDataBtn.addEventListener('click', () => {
    ['swp.progress', 'swp.recent', 'swp.favorites'].forEach((k) => localStorage.removeItem(k));
    toast('已清除本地观看记录');
    location.reload();
  });

  // 双指捏合调整列表每行数量
  bindPinchToColumns();
}

/* ==================== 双指捏合调整列表列数（不持久化） ==================== */

const GRID_MIN_COLS = 2;
const GRID_MAX_COLS = 6;
let pinchState = null;
/** 捏合时的视口宽度：宽度变化过大说明转屏/改窗口了，要恢复自适应 */
let pinchViewportW = 0;

/** 两指之间的距离 */
function touchDistance(touches) {
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.hypot(dx, dy);
}

/** 列表当前的列数（读实际计算样式） */
function gridColumnCount(grid) {
  const tpl = getComputedStyle(grid).gridTemplateColumns;
  return Math.max(1, tpl.split(' ').filter(Boolean).length);
}

/** 页面上所有影视列表容器 */
function gridScopes() {
  return [el.catalogSections, el.resumeBanner, el.favRow, el.searchResults].filter(Boolean);
}

/** 把列数应用到所有列表 */
function applyGridColumns(cols) {
  state.gridCols = cols;
  gridScopes().forEach((scope) => {
    scope.querySelectorAll('.grid').forEach((g) => {
      g.classList.add('cols-fixed');
      g.style.setProperty('--cols', String(cols));
    });
  });
}

/** 恢复成自适应列数 */
function resetGridColumns() {
  state.gridCols = 0;
  gridScopes().forEach((scope) => {
    scope.querySelectorAll('.grid').forEach((g) => {
      g.classList.remove('cols-fixed');
      g.style.removeProperty('--cols');
    });
  });
}

/** 列表重绘后把捏合出来的列数再套回去（只在本次会话有效） */
function reapplyGridColumns() {
  if (!state.gridCols) return;
  const cols = state.gridCols;
  state.gridCols = 0;
  applyGridColumns(cols);
}

function bindPinchToColumns() {
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2) { pinchState = null; return; }
    const target = e.target;
    const grid = target && target.closest ? target.closest('.grid') : null;
    if (!grid) { pinchState = null; return; }
    pinchState = {
      startDist: touchDistance(e.touches),
      startCols: gridColumnCount(grid),
    };
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!pinchState || e.touches.length !== 2) return;
    const dist = touchDistance(e.touches);
    if (!pinchState.startDist) return;
    // 阻止浏览器自身的页面缩放，由我们自己控制列数
    if (e.cancelable) e.preventDefault();
    const scale = dist / pinchState.startDist;
    const cols = Math.min(GRID_MAX_COLS, Math.max(GRID_MIN_COLS, Math.round(pinchState.startCols * scale)));
    if (cols !== state.gridCols) {
      pinchViewportW = window.innerWidth;
      applyGridColumns(cols);
    }
  }, { passive: false });

  const endPinch = (e) => {
    if (!e.touches || e.touches.length < 2) pinchState = null;
  };
  document.addEventListener('touchend', endPinch, { passive: true });
  document.addEventListener('touchcancel', endPinch, { passive: true });

  // 视口宽度变化（转屏 / 改窗口）时把固定列数撤掉，恢复自适应
  window.addEventListener('resize', () => {
    if (!state.gridCols) return;
    if (!pinchViewportW) { resetGridColumns(); return; }
    if (Math.abs(window.innerWidth - pinchViewportW) < 80) return;
    resetGridColumns();
    pinchViewportW = 0;
  });
}

/* ==================== 添加插件弹窗（多行表单） ==================== */

function isAddonModalOpen() {
  return el.addonModal.classList.contains('open');
}

function openAddonModal() {
  el.addonModal.classList.add('open');
  document.body.classList.add('no-scroll');
  setTimeout(() => { try { el.addonUrls.focus(); } catch (_) {} }, 60);
}

function closeAddonModal() {
  el.addonModal.classList.remove('open');
  document.body.classList.remove('no-scroll');
}

/** 多行文本框：每行一个插件地址，逐个连接并批量登记 */
async function addAddonsFromModal() {
  const urls = el.addonUrls.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!urls.length) {
    toast('请至少填写一个插件地址', 'warn');
    el.addonUrls.focus();
    return;
  }

  const btn = el.addonModalSubmit;
  btn.disabled = true;
  btn.textContent = '添加中…';
  let ok = 0;
  let failed = 0;

  try {
    for (const url of urls) {
      const done = await connect(url, { silent: true });
      if (done) ok++; else failed++;
    }
    if (ok) {
      el.addonUrls.value = '';
      closeAddonModal();
      renderAddonList();
      await buildHome();
      route();
    }
    if (failed) toast(`成功 ${ok} 个，失败 ${failed} 个`, 'warn');
    else toast(`已添加 ${ok} 个插件`, 'ok');
  } finally {
    btn.disabled = false;
    btn.textContent = '添加';
  }
}

/* ==================== 插件管理 ==================== */

/** 渲染已添加插件列表 */
function renderAddonList() {
  const list = state.addonList;

  if (!list.length) {
    el.addonList.innerHTML = '<p class="hint">还没有添加任何插件，点右上角「添加插件」开始。</p>';
    return;
  }

  el.addonList.innerHTML = list.map((a) => {
    const active = a.id === state.activeId;
    const label = a.name || '未命名插件';
    return `
      <div class="addon-item ${active ? 'active' : ''}" data-id="${escapeHtml(a.id)}">
        <div class="addon-item-main" role="button" tabindex="0" title="${escapeHtml(a.url)}">
          ${a.logo
            ? `<img class="addon-logo" src="${escapeHtml(a.logo)}" alt="" onerror="this.style.visibility='hidden'">`
            : '<span class="addon-logo addon-logo-ph">◈</span>'}
          <div class="addon-item-text">
            <strong>${escapeHtml(label)}</strong>
            <small>${a.version ? `v${escapeHtml(a.version)}` : escapeHtml(shortUrl(a.url))}</small>
          </div>
        </div>
        ${active
          ? '<span class="addon-current">当前</span>'
          : `<button class="addon-use" data-use="${escapeHtml(a.id)}">切换</button>`}
        <button class="addon-del" data-del="${escapeHtml(a.id)}" title="移除">✕</button>
      </div>`;
  }).join('');

  // 切换到该插件
  el.addonList.querySelectorAll('[data-use]').forEach((btn) => {
    btn.addEventListener('click', () => switchAddon(btn.dataset.use));
  });

  // 移除该插件
  el.addonList.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', () => removeAddon(btn.dataset.del));
  });

  // 点击条目主体也能切换
  el.addonList.querySelectorAll('.addon-item-main').forEach((node) => {
    const id = node.closest('.addon-item')?.dataset.id;
    if (!id || id === state.activeId) return;
    node.addEventListener('click', () => switchAddon(id));
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchAddon(id);
      }
    });
  });
}

function shortUrl(url) {
  try {
    const u = new URL(url);
    return u.host + (u.pathname === '/' ? '' : u.pathname.replace(/\/manifest\.json$/i, ''));
  } catch {
    return url;
  }
}

/** 切换到已添加的插件 */
async function switchAddon(id) {
  const item = state.addonList.find((a) => a.id === id);
  if (!item || id === state.activeId) return;
  await connect(item.url, { addonId: id });
  toast(`已切换到「${item.name}」`, 'ok');
}

/** 移除插件 */
function removeAddon(id) {
  const item = state.addonList.find((a) => a.id === id);
  if (!item) return;

  const wasActive = id === state.activeId;
  state.addonList = store.addons.remove(id);
  renderAddonList();

  if (wasActive) {
    // 移除当前插件后自动切到剩下的第一个；没有则展示空状态
    const next = state.addonList[0];
    if (next) {
      connect(next.url, { addonId: next.id });
    } else {
      state.activeId = '';
      state.client = null;
      state.manifest = null;
      state.sections = [];
      el.addonStatus.textContent = '未添加插件';
      el.addonStatus.className = 'addon-status';
      renderNoAddon();
      route();
    }
  }
  toast(`已移除「${item.name}」`);
}

/** 没有任何插件时的首页空状态 */
function renderNoAddon() {
  el.heroSection.innerHTML = '';
  el.resumeBanner.style.display = 'none';
  el.favRow.style.display = 'none';
  if (el.catalogSkeleton) el.catalogSkeleton.innerHTML = '';
  el.catalogSections.innerHTML = `
    <div class="empty-state">
      <h2>还没有添加插件</h2>
      <p>到「插件」页添加一个 Stremio 插件地址，就能开始浏览影视。</p>
      <button class="btn primary" id="emptyAddBtn">添加插件</button>
    </div>`;
  const btn = document.getElementById('emptyAddBtn');
  if (btn) btn.addEventListener('click', openAddonModal);
}

async function connect(url, { addonId = '', silent = false } = {}) {
  el.loading.classList.add('show');
  el.addonStatus.textContent = '正在连接插件…';
  el.addonStatus.className = 'addon-status';

  try {
    const client = new AddonClient(url);
    const manifest = await client.manifest();
    state.client = client;
    state.manifest = manifest;

    // 登记到插件列表（同一地址只更新不重复添加）
    const existed = store.addons.findByUrl(client.manifestUrl);
    const entry = {
      url: client.manifestUrl,
      name: manifest.name || '未命名插件',
      version: manifest.version || '',
      logo: manifest.logo || '',
    };
    if (existed) entry.id = existed.id;

    // 无论新增还是切换，都把插件登记进列表，方便后续快速切换
    state.addonList = store.addons.upsert(entry);

    // 确定当前激活的插件 id：优先用调用方指定（切换场景），否则用列表中匹配到的
    const resolvedId = addonId
      || state.addonList.find((a) => a.id === entry.id)?.id
      || state.addonList.find((a) => a.url === client.manifestUrl)?.id
      || '';
    state.activeId = resolvedId;
    if (resolvedId) {
      store.activeAddon.set(resolvedId);
    }
    store.addonUrl.set(client.manifestUrl);

    el.addonStatus.textContent = `已连接：${manifest.name} v${manifest.version}`;
    el.addonStatus.className = 'addon-status ok';
    el.loading.classList.remove('show');

    renderAddonList();
    renderConfigForm();

    if (!silent) {
      await buildHome();
      route();
    }
    return true;
  } catch (err) {
    el.loading.classList.remove('show');
    el.addonStatus.textContent = `连接失败：${err.message}`;
    el.addonStatus.className = 'addon-status error';
    if (!state.client) {
      el.heroSection.innerHTML = '';
      el.resumeBanner.style.display = 'none';
      el.favRow.style.display = 'none';
      el.catalogSections.innerHTML = `
        <div class="empty-state">
          <h2>无法连接到插件</h2>
          <p>${escapeHtml(err.message)}</p>
          <p class="hint">到「插件」页检查插件地址后重试。</p>
          <button class="btn primary" id="emptyAddBtn">添加插件</button>
        </div>`;
      const btn = document.getElementById('emptyAddBtn');
      if (btn) btn.addEventListener('click', openAddonModal);
    }
    return false;
  }
}

/* ==================== 首页 ==================== */

async function buildHome() {
  const catalogs = state.manifest.catalogs || [];
  const sections = [];

  // 切换插件时清掉旧的目录行
  clearCatalogRows();

  // 加载中：显示加载图标 + 骨架屏
  el.homeSpinner.hidden = false;
  el.catalogSkeleton.innerHTML = skeletonRows(catalogs.length || 2);

  // 并行拉取所有目录：谁先回来先渲染，不用等最慢的那个
  const tasks = catalogs.map(async (cat, i) => {
    try {
      // 静态插件一次返回全量，这里只取首页 PAGE_SIZE 条，其余由"加载更多"按需展开
      const metas = await state.client.catalog(cat.type, cat.id);
      sections[i] = { cat, metas, shown: Math.min(PAGE_SIZE, metas.length) };
      // 拿到封面地址后立刻预连接 CDN，让首屏封面少等几个 TLS 往返
      preconnectFor(metas);
    } catch (err) {
      sections[i] = { cat, metas: [], shown: 0, error: err.message };
    }
    // 渐进渲染：每个目录到位就更新一次，不用等全部加载完
    state.sections = sections.slice();
    renderCatalogSections(state.sections);
  });
  await Promise.all(tasks);

  el.homeSpinner.hidden = true;
  el.catalogSkeleton.innerHTML = '';
  state.sections = sections;
  renderHome();
}

/* ==================== 骨架屏 ==================== */

/** 生成骨架占位：行数 = 目录数，每行 6 张卡片占位 */
function skeletonRows(rowCount = 2) {
  return Array.from({ length: rowCount }, () => `
    <section class="row">
      <div class="row-head">
        <div class="sk sk-line" style="width:118px"></div>
      </div>
      <div class="grid">
        ${Array.from({ length: 6 }, () => `
          <div class="card">
            <div class="sk sk-poster"></div>
            <div class="card-body">
              <div class="sk sk-line" style="width:82%"></div>
              <div class="sk sk-line sm" style="width:46%;margin-top:8px"></div>
            </div>
          </div>`).join('')}
      </div>
    </section>`).join('');
}

/* ==================== 顶部轮播图 ==================== */

let carouselTimer = null;
let carouselIndex = 0;
/** 轮播自动播放的恢复函数（页面重新可见时调用） */
let carouselRestart = null;
/** 当前轮播的条目指纹：相同则不重建，避免打断图片下载 */
let heroKey = '';

function stopCarousel() {
  if (carouselTimer) {
    clearInterval(carouselTimer);
    carouselTimer = null;
  }
}

/** 轮播用的候选条目：所有目录里带封面的前 N 条 */
function carouselItems(sections) {
  const seen = new Set();
  const out = [];
  for (const s of sections) {
    for (const m of s.metas || []) {
      const key = `${m.type}:${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!posterOf(m)) continue;
      out.push(m);
      if (out.length >= 8) return out;
    }
  }
  return out;
}

function renderHero(sections) {
  const items = carouselItems(sections);
  stopCarousel();
  carouselRestart = null;
  carouselIndex = 0;

  if (!items.length) {
    el.heroSection.innerHTML = '';
    heroKey = '';
    return;
  }

  // 同一批条目不重复重建轮播：重建会打断正在下载的大图
  const key = items.map((m) => `${m.type}:${m.id}`).join('|');
  if (key === heroKey) {
    bindCarousel(items);
    return;
  }
  heroKey = key;
  preconnectFor(items);

  el.heroSection.innerHTML = `
    <div class="carousel" id="heroCarousel">
      <div class="carousel-track" id="carouselTrack">
        ${items.map((m, i) => {
          const bg = imgUrl(m.background) || '';
          const poster = posterOf(m);
          // 有横版大图就整幅铺满；只有竖版海报时改成「模糊底图 + 竖版海报」
          const useWide = !!bg && bg !== poster;
          // 第一张立即下载，其余等轮播切过去再下载，避免 8 张大图一起抢带宽
          const eager = i === 0;
          const attrs = (s) => (eager
            ? `src="${s}" loading="eager" fetchpriority="high"`
            : `src="${BLANK_IMG}" data-src="${s}" loading="lazy"`);
          const bgSrc = escapeHtml(bg);
          const posterSrc = escapeHtml(poster);
          const art = useWide
            ? `<img class="hero-bg" ${attrs(bgSrc)} alt=""
                    decoding="async"
                    onload="if(this.naturalWidth>1)this.classList.add('loaded')" onerror="this.style.display='none'">`
            : `<img class="hero-bg hero-bg-blur" ${attrs(posterSrc)} alt="" aria-hidden="true"
                    decoding="async"
                    onload="if(this.naturalWidth>1)this.classList.add('loaded')" onerror="this.style.display='none'">
               <img class="hero-art" ${attrs(posterSrc)} alt=""
                    decoding="async"
                    onload="if(this.naturalWidth>1)this.classList.add('loaded')" onerror="this.style.display='none'">`;
          return `
          <div class="carousel-slide">
            <div class="hero${useWide ? '' : ' hero-portrait'}">
              ${art}
              <div class="hero-content">
                <span class="hero-badge">精选推荐</span>
                <h1>${escapeHtml(m.name || '')}</h1>
                <p class="hero-desc">${escapeHtml(m.description || m.releaseInfo || '来自 Stremio 插件的影视内容')}</p>
                <button class="btn primary" data-hero-play="${i}">▶ 立即播放</button>
              </div>
            </div>
          </div>`;
        }).join('')}
      </div>
      ${items.length > 1 ? `
      <button class="carousel-nav prev" aria-label="上一张">‹</button>
      <button class="carousel-nav next" aria-label="下一张">›</button>
      <div class="carousel-dots">
        ${items.map((m, i) => `<button class="carousel-dot ${i === 0 ? 'active' : ''}" data-dot="${i}" aria-label="第 ${i + 1} 张"></button>`).join('')}
      </div>` : ''}
    </div>`;

  bindCarousel(items);
}

function bindCarousel(items) {
  const root = el.heroSection.querySelector('#heroCarousel');
  if (!root) return;
  const track = root.querySelector('#carouselTrack');
  const slides = root.querySelectorAll('.carousel-slide');
  const dots = root.querySelectorAll('.carousel-dot');
  if (!track || !slides.length) return;

  const go = (i, manual) => {
    carouselIndex = (i + slides.length) % slides.length;
    track.style.transform = `translateX(-${carouselIndex * 100}%)`;
    dots.forEach((d, k) => d.classList.toggle('active', k === carouselIndex));
    // 切过去的这一张马上把图拉起来，不等观察者
    const slide = slides[carouselIndex];
    if (slide) slide.querySelectorAll('img[data-src]').forEach(loadPosterImg);
    if (manual) restart();
  };

  // 轮播里的图也交给观察者
  observePosters(root);

  // 图片命中缓存时可能不触发 onload，这里补一次状态同步，避免封面一直透明
  // 注意 naturalWidth 要 >1：占位图本身就是 1×1
  root.querySelectorAll('img.hero-bg, img.hero-art').forEach((img) => {
    if (img.complete && img.naturalWidth > 1 && !img.classList.contains('loaded')) {
      img.classList.add('loaded');
    }
  });

  const restart = () => {
    stopCarousel();
    if (slides.length < 2) return;
    carouselTimer = setInterval(() => go(carouselIndex + 1), 5000);
  };
  carouselRestart = restart;

  const prevBtn = root.querySelector('.carousel-nav.prev');
  const nextBtn = root.querySelector('.carousel-nav.next');
  if (prevBtn) prevBtn.addEventListener('click', () => go(carouselIndex - 1, true));
  if (nextBtn) nextBtn.addEventListener('click', () => go(carouselIndex + 1, true));
  dots.forEach((d) => d.addEventListener('click', () => go(parseInt(d.dataset.dot, 10), true)));

  root.querySelectorAll('[data-hero-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = items[parseInt(btn.dataset.heroPlay, 10)];
      if (m) openDetail(m.type, m.id);
    });
  });

  // 触摸左右滑动
  let startX = 0;
  let delta = 0;
  let dragging = false;
  root.addEventListener('touchstart', (e) => {
    dragging = true; startX = e.touches[0].clientX; delta = 0;
    stopCarousel();
  }, { passive: true });
  root.addEventListener('touchmove', (e) => {
    if (!dragging) return;
    delta = e.touches[0].clientX - startX;
  }, { passive: true });
  root.addEventListener('touchend', () => {
    if (!dragging) return;
    dragging = false;
    if (Math.abs(delta) > 45) go(carouselIndex + (delta < 0 ? 1 : -1), true);
    else restart();
  });

  // 悬停暂停
  root.addEventListener('mouseenter', stopCarousel);
  root.addEventListener('mouseleave', restart);

  restart();
}

function renderHome() {
  // 没有插件时保留空状态提示，不要被空目录覆盖
  if (!state.client || !state.manifest) return;
  const sections = state.sections || [];

  renderHero(sections);
  renderCatalogSections(sections);
  renderSideRows();
  reapplyGridColumns();
}

/* ---------- 目录区块：增量渲染，绝不重建已有行 ---------- */
/**
 * 为什么必须增量：
 * 封面大多来自站点 CDN（实测单张 3~45 秒），如果每次有目录加载完就整段
 * innerHTML 重建，所有已经在下载的封面会被打断重传 —— 目录越多越慢。
 * 这里按 key 缓存每一行，只在内容真的变了（加载更多 / 出错）时才动它。
 */
const catalogRows = new Map();

function clearCatalogRows() {
  catalogRows.clear();
}

function sectionKey(cat) {
  return `${cat.type}/${cat.id}`;
}

/** 一行目录的内部 HTML */
function sectionInner(s, i) {
  return `
    <div class="row-head">
      <h2 class="row-title">${escapeHtml(s.cat.name || s.cat.id)}</h2>
      <span class="row-count">${s.metas.length} 部</span>
    </div>
    ${s.error
      ? `<div class="row-error">加载失败：${escapeHtml(s.error)}</div>`
      : `<div class="grid">${s.metas.slice(0, s.shown).map((m, k) => metaCard(m, i === 0 && k < 12)).join('')}</div>
         ${s.shown < s.metas.length
           ? `<button class="btn ghost load-more" data-more="${i}">加载更多（还有 ${s.metas.length - s.shown} 部）</button>`
           : ''}`}`;
}

/** 目录区块：只新增/更新变化的行，其余 DOM 原样保留（图片不会重新下载） */
function renderCatalogSections(sections) {
  const container = el.catalogSections;

  sections.forEach((s, i) => {
    if (!s) return;
    const key = sectionKey(s.cat);
    const row = catalogRows.get(key);

    if (!row) {
      const node = document.createElement('section');
      node.className = 'row';
      node.dataset.sec = String(i);
      node.innerHTML = sectionInner(s, i);
      catalogRows.set(key, { node, shown: s.shown, count: s.metas.length, error: s.error || '' });
      container.appendChild(node);
      bindRow(node, i);
      return;
    }

    // 内容有变化才重建这一行（重建只影响这一行，不影响其他行）
    if (row.shown !== s.shown || row.count !== s.metas.length || row.error !== (s.error || '')) {
      row.node.innerHTML = sectionInner(s, i);
      row.shown = s.shown;
      row.count = s.metas.length;
      row.error = s.error || '';
      bindRow(row.node, i);
    }
  });

  // 顺序校正：目录是并行加载的，回来顺序不固定，这里把每行放回它该在的位置。
  // 移动 DOM 节点不会打断已经在下载的图片。
  const ordered = sections.filter(Boolean).map((s) => catalogRows.get(sectionKey(s.cat))?.node).filter(Boolean);
  ordered.forEach((node, idx) => {
    if (container.children[idx] !== node) {
      container.insertBefore(node, container.children[idx] || null);
    }
  });
}

/** 绑定一行的卡片与「加载更多」按钮 */
function bindRow(node, i) {
  bindMetaCards(node);

  const btn = node.querySelector('[data-more]');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const sec = state.sections[i];
    if (!sec) return;
    const from = sec.shown;
    sec.shown = Math.min(sec.shown + PAGE_SIZE, sec.metas.length);
    // 追加而不是重建：已加载的封面保持原样
    const grid = node.querySelector('.grid');
    if (grid) {
      grid.insertAdjacentHTML('beforeend',
        sec.metas.slice(from, sec.shown).map((m) => metaCard(m, false)).join(''));
      bindMetaCards(grid);
    }
    const more = sec.metas.length - sec.shown;
    if (more > 0) {
      btn.textContent = `加载更多（还有 ${more} 部）`;
    } else {
      btn.remove();
    }
  });
}

/** 继续观看 + 收藏 */
function renderSideRows() {
  // 继续观看
  const prog = Object.entries(store.progress.getAll())
    // 短片不用固定的 30 秒尾巴，否则 10 秒的样片永远进不了继续观看
    .filter(([, v]) => v && v.currentTime > 5 && isFinite(v.duration) && v.duration > 0
      && v.currentTime < v.duration - Math.min(30, v.duration * 0.1))
    .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
    .slice(0, 8);

  // 内容没变就别重画：重画会打断正在下载的封面
  const progKey = prog.map(([k, v]) => `${k}@${Math.floor(v.currentTime)}`).join('|');
  if (progKey !== resumeKey) {
    resumeKey = progKey;
    if (prog.length) {
      el.resumeBanner.style.display = '';
      el.resumeBanner.innerHTML = `
        <h2 class="row-title">继续观看</h2>
        <div class="grid">${prog.map(([key, v]) => `
          <article class="card resume" data-type="${escapeHtml(v.type)}" data-id="${escapeHtml(v.id)}" data-vid="${escapeHtml(v.videoId || v.id)}">
            <div class="poster-wrap sk">
              <img class="poster-img" src="${BLANK_IMG}" data-src="${escapeHtml(imgUrl(v.poster))}" alt="" loading="lazy" decoding="async"
                   onload="if(this.naturalWidth>1){this.classList.add('loaded');this.parentNode.classList.remove('sk');}"
                   onerror="this.remove();this.parentNode.classList.remove('sk');">
              <div class="progress-bar"><i style="width:${Math.min(100, (v.currentTime / v.duration) * 100)}%"></i></div>
            </div>
            <div class="card-body">
              <h3>${escapeHtml(v.title || v.id)}</h3>
              <p>看到 ${fmtTime(v.currentTime)}</p>
            </div>
          </article>`).join('')}</div>`;
      bindMetaCards(el.resumeBanner);
    } else {
      el.resumeBanner.style.display = 'none';
    }
  }

  // 收藏
  const favs = store.favorites.getAll();
  const favKey = favs.map((f) => `${f.type}:${f.id}`).join('|');
  if (favKey !== favsKey) {
    favsKey = favKey;
    if (favs.length) {
      el.favRow.style.display = '';
      el.favRow.innerHTML = `
        <h2 class="row-title">我的收藏</h2>
        <div class="grid">${favs.map((f) => `
          <article class="card" data-type="${escapeHtml(f.type)}" data-id="${escapeHtml(f.id)}">
            <div class="poster-wrap sk">
              <img class="poster-img" src="${BLANK_IMG}" data-src="${escapeHtml(imgUrl(f.poster))}" alt="" loading="lazy" decoding="async"
                   onload="if(this.naturalWidth>1){this.classList.add('loaded');this.parentNode.classList.remove('sk');}"
                   onerror="this.remove();this.parentNode.classList.remove('sk');">
              <button class="fav-btn active" data-fav="1" title="取消收藏">★</button>
            </div>
            <div class="card-body"><h3>${escapeHtml(f.name || '')}</h3></div>
          </article>`).join('')}</div>`;
      bindMetaCards(el.favRow);
    } else {
      el.favRow.style.display = 'none';
    }
  }
}

/** 继续观看 / 收藏 的内容指纹：内容没变就不重画（避免打断封面下载） */
let resumeKey = '';
let favsKey = '';

/**
 * 卡片 HTML。
 * @param {object} meta 条目
 * @param {boolean} highPriority 首屏卡片：用 eager + fetchpriority=high，抢占带宽
 */
function metaCard(meta, highPriority = false) {
  const p = posterOf(meta);
  const title = meta.name || meta.id || '';
  const initial = escapeHtml(title.slice(0, 1));
  const src = escapeHtml(p);
  // 第一行（首屏）直接给 src 并提高优先级；其余行用 data-src，滚动到附近才下载
  const attrs = highPriority
    ? `src="${src}" loading="eager" fetchpriority="high"`
    : `src="${BLANK_IMG}" data-src="${src}" loading="lazy"`;
  return `
    <article class="card" data-type="${escapeHtml(meta.type)}" data-id="${escapeHtml(meta.id)}">
      <div class="poster-wrap${p ? ' sk' : ''}">
        ${p ? `<img class="poster-img" ${attrs} alt="" decoding="async"
                   onload="if(this.naturalWidth>1){this.classList.add('loaded');this.parentNode.classList.remove('sk');}"
                   onerror="this.remove();this.parentNode.classList.remove('sk');">`
              : `<div class="poster-fallback">${initial}</div>`}
      </div>
      <div class="card-body">
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(meta.releaseInfo || meta.type || '')}</p>
      </div>
    </article>`;
}

function bindMetaCards(root) {
  // 新插入的卡片交给观察者：滚动到附近才下载封面
  observePosters(root);

  // 普通卡片进详情页；「继续观看」卡片直接带着保存的分集与进度进播放页
  root.querySelectorAll('.card:not(.resume)').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.dataset.fav) return;
      openDetail(card.dataset.type, card.dataset.id);
    });
  });
  root.querySelectorAll('.card.resume').forEach((card) => {
    card.addEventListener('click', () => {
      setHash({
        view: 'player',
        type: card.dataset.type,
        id: card.dataset.id,
        vid: card.dataset.vid || card.dataset.id,
      });
    });
  });
  root.querySelectorAll('[data-fav]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const card = btn.closest('.card');
      const favs = store.favorites.getAll();
      const found = favs.find((f) => f.type === card.dataset.type && f.id === card.dataset.id);
      if (found) {
        store.favorites.remove(card.dataset.type, card.dataset.id);
        renderHome();
      }
    });
  });
}

/* ==================== 搜索 ==================== */

async function renderSearch(keyword) {
  state.searchShown = PAGE_SIZE;
  el.searchResults.innerHTML = '<div class="loading-inline">搜索中…</div>';
  const catalogs = (state.manifest.catalogs || []).filter((c) => {
    const extras = c.extra || [];
    return extras.some((x) => x.name === 'search');
  });
  // 没有声明 search 的目录也一并查（客户端过滤兜底）
  const targets = catalogs.length ? catalogs : (state.manifest.catalogs || []);

  const results = [];
  let degraded = false;
  const seen = new Set();
  const push = (metas) => {
    for (const m of metas || []) {
      if (!m || seen.has(m.id)) continue;
      seen.add(m.id);
      results.push(m);
    }
  };

  for (const cat of targets) {
    try {
      const r = await state.client.search(cat.type, cat.id, keyword);
      if (r.degraded) degraded = true;
      push(r.metas);
    } catch { /* 忽略单个目录失败 */ }
  }

  // 客户端兜底：如果搜到目录里没覆盖的项，再全量过滤一次
  if (!results.length) {
    for (const cat of state.manifest.catalogs || []) {
      try {
        const all = await state.client.catalog(cat.type, cat.id);
        const kw = keyword.toLowerCase();
        push(all.filter((m) => (m.name || '').toLowerCase().includes(kw)));
      } catch { /* ignore */ }
    }
    degraded = true;
  }

  // 排序：完全匹配的排前面，其次按年份倒序
  const kwLower = String(keyword || '').toLowerCase();
  results.sort((a, b) => {
    const ea = String(a.name || '').toLowerCase().includes(kwLower) ? 0 : 1;
    const eb = String(b.name || '').toLowerCase().includes(kwLower) ? 0 : 1;
    if (ea !== eb) return ea - eb;
    const ya = parseInt(String(a.releaseInfo || '0').match(/\d{4}/)?.[0] || 0, 10);
    const yb = parseInt(String(b.releaseInfo || '0').match(/\d{4}/)?.[0] || 0, 10);
    return yb - ya;
  });

  // 搜索结果同样每页 20 条
  const paint = () => {
    const shown = Math.min(state.searchShown || PAGE_SIZE, results.length);
    el.searchResults.innerHTML = `
      <div class="search-head">
        <h2>搜索 “${escapeHtml(keyword)}”</h2>
        <span class="count">${results.length} 个结果</span>
        ${degraded ? '<span class="tag-hint">（本地索引匹配）</span>' : ''}
      </div>
      ${results.length
        ? `<div class="grid">${results.slice(0, shown).map(metaCard).join('')}</div>
           ${results.length > shown
             ? `<button class="btn ghost load-more" data-more-search>加载更多（还有 ${results.length - shown} 个）</button>`
             : ''}`
        : '<div class="empty-state"><h2>没有找到相关内容</h2><p>换个关键词试试。</p></div>'}`;
    bindMetaCards(el.searchResults);
    reapplyGridColumns();
    const btn = el.searchResults.querySelector('[data-more-search]');
    if (btn) {
      btn.addEventListener('click', () => {
        state.searchShown = (state.searchShown || PAGE_SIZE) + PAGE_SIZE;
        paint();
      });
    }
  };
  paint();
}

/* ==================== 详情页 ==================== */

/** 当前所在列表页的 hash：详情页返回时回这里，而不是播放页 */
function listOriginHash() {
  if (state.view === 'search') {
    const q = state.searchQuery || qs('q') || '';
    return q ? `#view=search&q=${encodeURIComponent(q)}` : '#view=search';
  }
  return '#view=home';
}

/** 统一进入详情页的入口，顺带记住来源列表 */
function goDetail(type, id) {
  state.detailFrom = listOriginHash();
  setHash({ view: 'detail', type, id });
}

async function openDetail(type, id) {
  goDetail(type, id);
}

/** 按当前偏好返回选集顺序（副本，不改原数组） */
function orderedVideos(videos) {
  const arr = (videos || []).slice();
  return state.epOrder === 'desc' ? arr.reverse() : arr;
}

/** 选集排序按钮 HTML */
function epOrderBtnHtml(id) {
  const desc = state.epOrder === 'desc';
  return `<button class="ep-order" id="${id}" title="切换选集排序">
    <span class="ep-order-icon">${desc ? '↓' : '↑'}</span>${desc ? '倒序' : '正序'}
  </button>`;
}

/** 绑定选集排序按钮：切换顺序、重排当前 DOM 列表、持久化 */
function bindEpOrderBtn(btn, listEl) {
  if (!btn) return;
  btn.addEventListener('click', () => {
    state.epOrder = state.epOrder === 'asc' ? 'desc' : 'asc';
    try { localStorage.setItem('swp.epOrder', state.epOrder); } catch (_) {}
    // 重排已渲染的 .ep 元素
    if (listEl) {
      const eps = Array.from(listEl.children);
      if (state.epOrder === 'desc') eps.reverse();
      eps.forEach((node) => listEl.appendChild(node));
    }
    // 更新按钮文案
    const desc = state.epOrder === 'desc';
    btn.innerHTML = `<span class="ep-order-icon">${desc ? '↓' : '↑'}</span>${desc ? '倒序' : '正序'}`;
  });
}

async function renderDetail(type, id) {
  el.detailContent.innerHTML = '<div class="loading-inline">加载详情…</div>';
  try {
    const meta = await state.client.meta(type, id);
    if (!meta) throw new Error('插件未返回该条目的元数据');
    state.currentMeta = meta;
    store.recent.push({ id: meta.id, type: meta.type || type, name: meta.name, poster: posterOf(meta) });

    const prog = store.progress.get(type, id);
    const isFav = store.favorites.has(type, id);

    const videos = meta.videos || [];
    const isSeries = (meta.type || type) === 'series' || videos.length > 0;

    el.detailContent.innerHTML = `
      <div class="detail-hero">
        <div class="detail-overlay"></div>
        <button class="detail-back" id="detailBackBtn" title="返回" aria-label="返回">←</button>
        <div class="detail-inner">
          <img class="detail-poster" src="${escapeHtml(posterOf(meta))}" alt="" onerror="this.style.visibility='hidden'">
          <div class="detail-info">
            <h1>${escapeHtml(meta.name || '')}</h1>
            <div class="meta-line">
              ${meta.releaseInfo ? `<span>${escapeHtml(meta.releaseInfo)}</span>` : ''}
              ${meta.runtime ? `<span>${escapeHtml(meta.runtime)}</span>` : ''}
              ${meta.language ? `<span>${escapeHtml(meta.language)}</span>` : ''}
              ${meta.imdbRating ? `<span class="rating">★ ${escapeHtml(meta.imdbRating)}</span>` : ''}
              ${(meta.genres || []).map((g) => `<span class="chip">${escapeHtml(g)}</span>`).join('')}
            </div>
            <p class="detail-desc">${escapeHtml(meta.description || meta.overview || '暂无简介')}</p>
            <div class="detail-actions">
              <button class="btn primary" id="detailPlayBtn">▶ 播放</button>
              <button class="btn ghost" id="detailFavBtn">${isFav ? '★ 已收藏' : '☆ 收藏'}</button>
            </div>
            ${prog && prog.currentTime > 5 ? `<p class="resume-tip">上次看到 ${fmtTime(prog.currentTime)} / ${fmtTime(prog.duration)}</p>` : ''}
          </div>
        </div>
      </div>
      ${isSeries ? `
        <section class="episodes">
          <h2 class="row-title">选集 ${epOrderBtnHtml('detailEpOrderBtn')}</h2>
          <div class="ep-list" id="detailEpList">
            ${orderedVideos(videos).map((v) => `
              <button class="ep" data-vid="${escapeHtml(v.id)}">
                <img src="${escapeHtml(v.thumbnail || posterOf(meta))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
                <span class="ep-info">
                  <strong>${escapeHtml(v.title || `第${v.season}季第${v.episode}集`)}</strong>
                  <small>${v.released ? escapeHtml(String(v.released).slice(0, 10)) : ''}</small>
                </span>
              </button>`).join('')}
          </div>
        </section>` : ''}
    `;

    // 悬浮返回键（头部在详情页隐藏）：回到来源列表，而不是播放页
    const backBtn = document.getElementById('detailBackBtn');
    if (backBtn) {
      backBtn.addEventListener('click', () => {
        const from = state.detailFrom || '#view=home';
        // 用 replaceState 覆盖当前详情记录，浏览器后退不会再退回详情页
        history.replaceState(null, '', from);
        route();
      });
    }

    // 选集排序
    bindEpOrderBtn(document.getElementById('detailEpOrderBtn'), document.getElementById('detailEpList'));

    const playBtn = document.getElementById('detailPlayBtn');
    const firstVideo = videos.length ? videos[0].id : meta.id;
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        const vid = isSeries && prog?.videoId ? prog.videoId : firstVideo;
        setHash({ view: 'player', type, id, vid });
      });
    }

    const favBtn = document.getElementById('detailFavBtn');
    if (favBtn) {
      favBtn.addEventListener('click', () => {
        const added = store.favorites.toggle({ id: meta.id, type: meta.type || type, name: meta.name, poster: posterOf(meta) });
        favBtn.textContent = added ? '★ 已收藏' : '☆ 收藏';
      });
    }

    el.detailContent.querySelectorAll('.ep').forEach((btn) => {
      btn.addEventListener('click', () => {
        setHash({ view: 'player', type, id, vid: btn.dataset.vid });
      });
    });

    // 详情内容渲染完成后再校正一次滚动位置（内容变高会顶掉滚动位置）
    window.scrollTo(0, 0);
  } catch (err) {
    el.detailContent.innerHTML = `
      <div class="empty-state">
        <h2>加载详情失败</h2>
        <p>${escapeHtml(err.message)}</p>
        <p class="hint">该插件可能没有声明 meta 资源。</p>
      </div>`;
  }
}

/** 绑定字幕切换按钮。字幕轨需在 attachSubtitles 之后才有 blobUrl，故设计为可重复调用 */
function bindSubtitleButtons() {
  el.subtitleList.querySelectorAll('.sub-item').forEach((btn) => {
    btn.onclick = () => {
      el.subtitleList.querySelectorAll('.sub-item').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const subId = btn.dataset.sub;
      if (!subId) {
        state.player?.setSubtitle(null);
        return;
      }
      const track = state.subtitleTracks.find((t) => t.id === subId || t.url === subId);
      if (track) state.player.setSubtitle(track.id);
      else toast('该字幕未能加载', 'warn');
    };
  });
}

/* ==================== 播放页 ==================== */

async function renderPlayer(type, id, videoId) {
  el.playerBody.innerHTML = '<div class="loading-inline">准备播放…</div>';

  try {
    const meta = await state.client.meta(type, id);
    state.currentMeta = meta;

    const videos = meta.videos || [];
    const isSeries = (meta.type || type) === 'series' || videos.length > 0;
    const vid = videoId || (isSeries && videos.length ? videos[0].id : meta.id);
    state.currentVideoId = vid;

    const streams = await state.client.stream(type, vid);
    state.currentStreams = sortStreams(streams);

    // 字幕
    let subs = [];
    if (state.client.supports('subtitles', type)) {
      subs = await state.client.subtitles(type, vid);
    }

    const title = isSeries
      ? (videos.find((v) => v.id === vid)?.title || meta.name)
      : meta.name;

    el.playerTitle.textContent = title;
    el.playerMeta.textContent = `${meta.name || ''}${isSeries ? ' · ' + title : ''}`;

    // 渲染播放源列表
    el.streamList.innerHTML = state.currentStreams.length
      ? state.currentStreams.map((s, i) => {
          const q = detectQuality(s);
          const playable = isBrowserPlayable(s);
          const kind = s.url ? (/\.m3u8/i.test(s.url) ? 'HLS' : '直链')
            : s.ytId ? 'YouTube' : s.externalUrl ? '站外' : '种子';
          return `
            <button class="stream-item" data-index="${i}">
              <span class="stream-name">${escapeHtml(s.title || s.name || `播放源 ${i + 1}`)}</span>
              <span class="stream-tags">
                ${q ? `<span class="q-tag">${q}</span>` : ''}
                <span class="kind-tag ${playable ? '' : 'warn'}">${kind}</span>
              </span>
            </button>`;
        }).join('')
      : '<div class="empty-inline">该条目没有可用播放源</div>';

    el.streamList.querySelectorAll('.stream-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.index);
        switchStream(idx);
      });
    });

    // 字幕列表
    el.subtitleList.innerHTML = subs.length
      ? `<button class="sub-item active" data-sub="">关闭字幕</button>` +
        subs.map((s, i) => `
          <button class="sub-item" data-sub="${escapeHtml(s.id || s.url)}">
            ${escapeHtml(s.title || languageName(s.lang))}
            <small>${escapeHtml(languageName(s.lang))}</small>
          </button>`).join('')
      : '<div class="empty-inline">该条目没有字幕</div>';

    bindSubtitleButtons();

    // 剧集列表
    if (isSeries) {
      el.episodeList.style.display = '';
      el.episodeList.innerHTML = `
        <h3 class="panel-title">剧集 ${epOrderBtnHtml('playerEpOrderBtn')}</h3>
        <div class="ep-list small" id="playerEpList">
          ${orderedVideos(videos).map((v) => `
            <button class="ep ${v.id === vid ? 'active' : ''}" data-vid="${escapeHtml(v.id)}">
              <span class="ep-info"><strong>${escapeHtml(v.title || `${v.season}季${v.episode}集`)}</strong></span>
            </button>`).join('')}
        </div>`;
      el.episodeList.querySelectorAll('.ep').forEach((btn) => {
        btn.addEventListener('click', () => {
          setHash({ view: 'player', type, id, vid: btn.dataset.vid });
        });
      });
      bindEpOrderBtn(document.getElementById('playerEpOrderBtn'), document.getElementById('playerEpList'));
    } else {
      el.episodeList.style.display = 'none';
    }

    el.playerBody.innerHTML = '';

    // 初始化播放器
    if (state.player) state.player.destroy();
    state.player = new Player({
      video: el.video,
      iframeHost: el.iframeHost,
      onStateChange: handlePlayerState,
    });

    const prog = store.progress.get(type, id);
    // 老记录可能没有 videoId；只要没有明确指向别集，就按记忆位置续播
    const startTime = prog && (!prog.videoId || prog.videoId === vid) ? (prog.currentTime || 0) : 0;

    // 挂字幕
    state.subtitleTracks = await state.player.attachSubtitles(subs);
    // 字幕轨此时才有 blobUrl，重绑一次让按钮能切到具体轨道
    bindSubtitleButtons();

    // 自动选源：优先可播的、画质符合用户偏好的
    const preferred = store.userConfig.getOne('preferredQuality', '', state.activeId);
    let idx = 0;
    const prefIdx = state.currentStreams.findIndex((s) => detectQuality(s) === preferred);
    if (prefIdx >= 0) idx = prefIdx;
    else {
      const playableIdx = state.currentStreams.findIndex(isBrowserPlayable);
      if (playableIdx >= 0) idx = playableIdx;
    }

    await switchStream(idx, startTime);
  } catch (err) {
    el.playerBody.innerHTML = `
      <div class="empty-state">
        <h2>无法播放</h2>
        <p>${escapeHtml(err.message)}</p>
      </div>`;
  }
}

async function switchStream(index, startTime = 0) {
  const stream = state.currentStreams[index];
  if (!stream || !state.player) return;

  el.streamList.querySelectorAll('.stream-item').forEach((b, i) => {
    b.classList.toggle('active', i === index);
  });

  const q = detectQuality(stream);
  el.qualityBadge.textContent = q || '';
  el.qualityBadge.style.display = q ? '' : 'none';

  await state.player.load(stream, { startTime });
  state.player.play().catch(() => { /* 自动播放被拦截，等用户点击 */ });
}

function handlePlayerState(evt) {
  switch (evt.kind) {
    case 'time': {
      const pct = evt.duration ? (evt.currentTime / evt.duration) * 100 : 0;
      el.progressBar.style.width = `${pct}%`;
      el.timeLabel.textContent = `${fmtTime(evt.currentTime)} / ${fmtTime(evt.duration)}`;
      saveProgress();
      break;
    }
    case 'ended': {
      // 自动播放下一集
      const auto = store.userConfig.getOne('autoPlay', false, state.activeId);
      if (auto && state.currentMeta?.videos?.length) {
        const videos = state.currentMeta.videos;
        const i = videos.findIndex((v) => v.id === state.currentVideoId);
        if (i >= 0 && i + 1 < videos.length) {
          toast('正在播放下一集…');
          setHash({
            view: 'player',
            type: state.currentMeta.type,
            id: state.currentMeta.id,
            vid: videos[i + 1].id,
          });
          return;
        }
      }
      break;
    }
    case 'error':
      toast(evt.message, 'error');
      break;
    case 'unsupported':
      toast(evt.message, 'warn');
      break;
    case 'external':
      break;
    default:
      break;
  }
}

/* 进度保存：播放中节流写入；播到片尾不再覆盖上一次的有效进度 */
let lastProgressSave = 0;
function saveProgress(force = false) {
  if (state.view !== 'player' || !state.player || !state.currentMeta) return;
  const cur = state.player.currentTime;
  const dur = state.player.duration;
  if (!cur || (isFinite(dur) && dur > 0 && cur >= dur - 1)) return;

  const now = Date.now();
  if (!force && now - lastProgressSave < 1000) return;
  lastProgressSave = now;

  const type = state.currentMeta.type || qs('type') || 'movie';
  const id = state.currentMeta.id || qs('id');
  if (!id) return;
  store.progress.set(type, id, {
    currentTime: cur,
    duration: dur,
    videoId: state.currentVideoId,
    poster: posterOf(state.currentMeta),
    title: state.currentMeta.name,
    type,
    id,
  });
}

/* ==================== 设置 ==================== */

function renderConfigForm() {
  const cfg = state.manifest?.config || [];
  const saved = store.userConfig.get(state.activeId);

  // 标注配置属于哪个插件
  const activeItem = state.addonList.find((a) => a.id === state.activeId);
  if (el.configScopeName) {
    el.configScopeName.textContent = activeItem ? `· ${activeItem.name}` : '';
  }

  if (!cfg.length) {
    el.configForm.innerHTML = '<p class="hint">该插件未声明配置项。</p>';
    return;
  }

  el.configForm.innerHTML = cfg.map((item) => {
    const value = saved[item.key] !== undefined ? saved[item.key] : item.default;
    if (item.type === 'checkbox') {
      const checked = value === true || value === 'checked' || value === 'on';
      return `
        <label class="cfg-row">
          <span>${escapeHtml(item.title || item.key)}</span>
          <input type="checkbox" data-key="${escapeHtml(item.key)}" ${checked ? 'checked' : ''}>
        </label>`;
    }
    if (item.type === 'select') {
      return `
        <label class="cfg-row">
          <span>${escapeHtml(item.title || item.key)}</span>
          <select data-key="${escapeHtml(item.key)}">
            ${(item.options || []).map((o) => `
              <option value="${escapeHtml(o)}" ${o === value ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}
          </select>
        </label>`;
    }
    return `
      <label class="cfg-row">
        <span>${escapeHtml(item.title || item.key)}</span>
        <input type="${item.type === 'password' ? 'password' : 'text'}" data-key="${escapeHtml(item.key)}" value="${escapeHtml(value || '')}">
      </label>`;
  }).join('');

  el.configForm.querySelectorAll('[data-key]').forEach((input) => {
    const save = () => {
      const all = store.userConfig.get(state.activeId);
      all[input.dataset.key] = input.type === 'checkbox' ? input.checked : input.value;
      store.userConfig.set(all, state.activeId);
      toast('配置已保存');
    };
    input.addEventListener('change', save);
  });
}

/* ==================== 路由 ==================== */

function route() {
  const view = qs('view') || 'home';
  const prevView = state.view;
  state.view = view;

  // hash 路由不会自动滚动，切换视图后要手动回到顶部
  if (prevView !== view) {
    window.scrollTo(0, 0);
    if (view !== 'home') stopCarousel();
  }

  // 离开播放视图时必须销毁播放器：仅隐藏容器不会停止 <video>，声音会继续在后台播放
  if (prevView === 'player' && view !== 'player' && state.player) {
    state.player.destroy();
    state.player = null;
    state.subtitleTracks = [];
  }

  el.home.style.display = view === 'home' ? '' : 'none';
  el.searchPage.style.display = view === 'search' ? '' : 'none';
  el.pluginsPage.style.display = view === 'plugins' ? '' : 'none';
  el.settingsPage.style.display = view === 'settings' ? '' : 'none';
  el.detail.style.display = view === 'detail' ? '' : 'none';
  el.player.style.display = view === 'player' ? '' : 'none';

  // 详情页沉浸式：隐藏头部（返回用详情内悬浮键）
  document.body.classList.toggle('hide-header', view === 'detail');
  // 详情页 / 播放页隐藏底部 Tab 栏，避免遮挡内容
  document.body.classList.toggle('hide-tabbar', view === 'detail' || view === 'player');
  updateTabs(view);

  if (view === 'home') {
    if (state.sections) renderHome();
  } else if (view === 'search') {
    const q = qs('q') || '';
    el.searchInput.value = q;
    if (!state.client) {
      el.searchResults.innerHTML = '<div class="empty-state"><h2>尚未添加插件</h2><p>请先到「插件」页添加插件。</p></div>';
    } else if (q) {
      renderSearch(q);
    } else {
      el.searchResults.innerHTML = '<div class="empty-state"><h2>搜索影视</h2><p>输入片名后回车搜索。</p></div>';
    }
  } else if (view === 'plugins') {
    renderAddonList();
  } else if (view === 'settings') {
    renderConfigForm();
  } else if (view === 'detail') {
    if (state.client) renderDetail(qs('type'), qs('id'));
  } else if (view === 'player') {
    if (state.client) renderPlayer(qs('type'), qs('id'), qs('vid'));
  }
}

/** 根据当前视图高亮底部 tab */
function updateTabs(view) {
  const map = { home: 'tabHome', search: 'tabSearch', plugins: 'tabPlugins', settings: 'tabSettings' };
  // 详情页/播放页没有对应 tab，不高亮任何项（视觉上保持中性）
  const activeId = map[view] || null;
  [el.tabHome, el.tabSearch, el.tabPlugins, el.tabSettings].forEach((t) => {
    if (!t) return;
    const on = t.id === activeId;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
  });
}

/* ==================== 启动 ==================== */

boot().catch((err) => {
  console.error(err);
  el.loading.classList.remove('show');
});
