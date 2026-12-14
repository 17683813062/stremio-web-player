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

const DEFAULT_ADDON = 'https://17683813062.github.io/stremio-addon/manifest.json';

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

/* ==================== 初始化 ==================== */

async function boot() {
  cacheDom();
  bindEvents();

  // 旧版本只存了一个插件地址，先迁移成列表
  store.migrateLegacyAddon();
  state.addonList = store.addons.getAll();

  const activeId = store.activeAddon.get();
  const active = state.addonList.find((a) => a.id === activeId);
  const url = active?.url || store.addonUrl.get() || DEFAULT_ADDON;

  await connect(url, { addonId: active?.id || '' });

  window.addEventListener('hashchange', route);
  route();

  // 切换到其他标签页时暂停播放，避免后台继续出声
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.player && state.view === 'player') {
      state.player.pause();
    }
  });
}

function cacheDom() {
  const ids = [
    'app', 'header', 'searchInput', 'addonUrlInput', 'loading',
    'home', 'detail', 'player', 'toast', 'heroSection', 'catalogSections',
    'searchResults', 'detailContent', 'video', 'iframeHost', 'playerTitle',
    'playerMeta', 'streamList', 'subtitleList', 'episodeList', 'backBtn',
    'playerBody', 'playBtn', 'progressBar', 'timeLabel', 'qualityBadge',
    'settingsPanel', 'configForm', 'addonStatus', 'resumeBanner', 'favRow',
    'settingsOverlay', 'settingsCloseBtn', 'addonList', 'addonAddBtn',
    'addonSwitcher', 'addonSwitchBtn', 'addonSwitchMenu', 'configScopeName',
    'clearDataBtn',
    'tabHome', 'tabSearch', 'tabPlugins', 'tabSettings',
    'searchSheet', 'searchSheetClose', 'searchOverlay',
  ];
  ids.forEach((id) => { el[id] = document.getElementById(id); });
}

function bindEvents() {
  el.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const q = e.target.value.trim();
      state.searchQuery = q;
      closeSearchSheet();
      if (q) {
        setHash({ view: 'search', q });
      } else {
        setHash({ view: 'home' });
      }
    }
  });

  /* ---------- 底部 tab 栏 ---------- */
  el.tabHome.addEventListener('click', () => {
    closeSearchSheet();
    setHash({ view: 'home' });
  });

  el.tabSearch.addEventListener('click', () => {
    closeSwitcher();
    openSearchSheet();
  });

  el.tabPlugins.addEventListener('click', (e) => {
    e.stopPropagation();
    closeSearchSheet();
    toggleSwitcher();
  });

  el.tabSettings.addEventListener('click', () => {
    closeSearchSheet();
    closeSwitcher();
    toggleSettings();
  });

  // 设置面板：开关
  el.settingsCloseBtn.addEventListener('click', () => closeSettings());
  el.settingsOverlay.addEventListener('click', () => closeSettings());

  // 搜索面板：关闭
  el.searchSheetClose.addEventListener('click', () => closeSearchSheet());
  el.searchOverlay.addEventListener('click', () => closeSearchSheet());

  // ESC 关闭设置面板 / 搜索面板 / 切换器
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (el.settingsPanel.classList.contains('open')) {
      closeSettings();
      return;
    }
    if (el.searchSheet.classList.contains('open')) {
      closeSearchSheet();
      return;
    }
    if (el.addonSwitcher.classList.contains('open')) {
      closeSwitcher();
    }
  });

  // 插件快速切换器
  el.addonSwitchBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSwitcher();
  });
  // 点击页面其他地方关闭切换器
  document.addEventListener('click', (e) => {
    if (!el.addonSwitcher.contains(e.target)) closeSwitcher();
  });

  // 添加插件
  el.addonAddBtn.addEventListener('click', () => addAddonFromInput());
  el.addonUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addAddonFromInput();
  });

  el.backBtn.addEventListener('click', () => {
    if (state.view === 'player') {
      setHash({ view: 'detail', type: state.currentMeta?.type, id: state.currentMeta?.id });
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
}

/* ==================== 搜索面板 ==================== */

function openSearchSheet() {
  el.searchSheet.classList.add('open');
  el.searchOverlay.classList.add('show');
  // 保留已有关键词，聚焦输入框方便直接改
  setTimeout(() => { try { el.searchInput.focus(); } catch (_) {} }, 60);
}

function closeSearchSheet() {
  el.searchSheet.classList.remove('open');
  el.searchOverlay.classList.remove('show');
}

/* ==================== 设置面板 ==================== */

function toggleSettings() {
  const isOpen = el.settingsPanel.classList.contains('open');
  if (isOpen) {
    closeSettings();
  } else {
    openSettings();
  }
}

function openSettings() {
  el.settingsPanel.classList.add('open');
  el.settingsOverlay.classList.add('show');
  document.body.classList.add('no-scroll');
  renderAddonList();
  renderConfigForm();
}

function closeSettings() {
  el.settingsPanel.classList.remove('open');
  el.settingsOverlay.classList.remove('show');
  document.body.classList.remove('no-scroll');
}

/* ==================== 插件管理 ==================== */

/** 渲染已添加插件列表 */
function renderAddonList() {
  const list = state.addonList;

  if (!list.length) {
    el.addonList.innerHTML = '<p class="hint">还没有添加任何插件。</p>';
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

/** 添加插件：输入地址 → 连接 → 存入列表 */
async function addAddonFromInput() {
  const input = el.addonUrlInput;
  const raw = input.value.trim();
  if (!raw) {
    toast('请先填写插件地址', 'warn');
    input.focus();
    return;
  }

  el.addonAddBtn.disabled = true;
  el.addonAddBtn.textContent = '连接中…';

  try {
    const ok = await connect(raw);
    if (ok) {
      input.value = '';
      toast('插件已添加并切换', 'ok');
    }
  } finally {
    el.addonAddBtn.disabled = false;
    el.addonAddBtn.textContent = '添加';
  }
}

/** 切换到已添加的插件 */
async function switchAddon(id) {
  const item = state.addonList.find((a) => a.id === id);
  if (!item || id === state.activeId) return;
  closeSwitcher();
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
  renderSwitcher();

  if (wasActive) {
    // 移除当前插件后，尝试连到剩下的第一个；没有则回落到默认插件
    const next = state.addonList[0];
    if (next) {
      connect(next.url, { addonId: next.id });
    } else {
      state.activeId = '';
      state.client = null;
      state.manifest = null;
      el.addonStatus.textContent = '未连接';
      el.addonStatus.className = 'addon-status';
      el.home.innerHTML = `
        <div class="empty-state">
          <h2>尚未添加插件</h2>
          <p>在右上角设置中添加一个 Stremio 插件地址即可开始浏览。</p>
          <button class="btn primary" id="emptyAddBtn">打开设置</button>
        </div>`;
      const btn = document.getElementById('emptyAddBtn');
      if (btn) btn.addEventListener('click', () => openSettings());
    }
    toast(`已移除「${item.name}」`);
  } else {
    toast(`已移除「${item.name}」`);
  }
}

/* ==================== 快速切换器 ==================== */

function toggleSwitcher() {
  if (el.addonSwitcher.classList.contains('open')) {
    closeSwitcher();
  } else {
    openSwitcher();
  }
}

function openSwitcher() {
  renderSwitcher();
  el.addonSwitcher.classList.add('open');
  el.addonSwitchBtn.setAttribute('aria-expanded', 'true');
}

function closeSwitcher() {
  el.addonSwitcher.classList.remove('open');
  el.addonSwitchBtn.setAttribute('aria-expanded', 'false');
}

function renderSwitcher() {
  const list = state.addonList;
  const active = list.find((a) => a.id === state.activeId);

  // 按钮上显示当前插件名
  const label = el.addonSwitchBtn.querySelector('.switcher-label');
  if (label) label.textContent = active ? (active.name || '未命名插件') : '未连接';

  if (!list.length) {
    el.addonSwitchMenu.innerHTML = '<div class="switcher-empty">尚未添加插件</div>';
    return;
  }

  el.addonSwitchMenu.innerHTML = list.map((a) => `
    <button class="switcher-item ${a.id === state.activeId ? 'active' : ''}" data-switch="${escapeHtml(a.id)}" role="option">
      <span class="switcher-item-name">${escapeHtml(a.name || '未命名插件')}</span>
      ${a.version ? `<span class="switcher-item-ver">v${escapeHtml(a.version)}</span>` : ''}
      ${a.id === state.activeId ? '<span class="switcher-item-check">✓</span>' : ''}
    </button>`).join('')
    + '<button class="switcher-item switcher-manage" id="switcherManageBtn">管理插件…</button>';

  el.addonSwitchMenu.querySelectorAll('[data-switch]').forEach((btn) => {
    btn.addEventListener('click', () => switchAddon(btn.dataset.switch));
  });

  const manageBtn = el.addonSwitchMenu.querySelector('#switcherManageBtn');
  if (manageBtn) {
    manageBtn.addEventListener('click', () => {
      closeSwitcher();
      openSettings();
    });
  }
}

async function connect(url, { addonId = '' } = {}) {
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

    el.addonUrlInput.value = client.manifestUrl;
    el.addonStatus.textContent = `已连接：${manifest.name} v${manifest.version}`;
    el.addonStatus.className = 'addon-status ok';
    el.loading.classList.remove('show');

    renderAddonList();
    renderSwitcher();
    renderConfigForm();

    await buildHome();
    route();
    return true;
  } catch (err) {
    el.loading.classList.remove('show');
    el.addonStatus.textContent = `连接失败：${err.message}`;
    el.addonStatus.className = 'addon-status error';
    if (!state.client) {
      el.home.innerHTML = `
        <div class="empty-state">
          <h2>无法连接到插件</h2>
          <p>${escapeHtml(err.message)}</p>
          <p class="hint">请在右上角设置中检查插件地址。</p>
        </div>`;
    }
    return false;
  }
}

/* ==================== 首页 ==================== */

async function buildHome() {
  const catalogs = state.manifest.catalogs || [];
  const sections = [];

  for (const cat of catalogs) {
    try {
      // 静态插件一次返回全量，这里只取首页 PAGE_SIZE 条，其余由"加载更多"按需展开
      const metas = await state.client.catalog(cat.type, cat.id);
      sections.push({ cat, metas, shown: Math.min(PAGE_SIZE, metas.length) });
    } catch (err) {
      sections.push({ cat, metas: [], shown: 0, error: err.message });
    }
  }
  state.sections = sections;
  renderHome();
}

function renderHome() {
  const sections = state.sections || [];

  // Hero：取第一个目录的第一条作为主推
  const heroItem = sections.flatMap((s) => s.metas)[0];
  el.heroSection.innerHTML = heroItem ? `
    <div class="hero" style="--hero-bg:url('${escapeHtml(posterOf(heroItem))}')">
      <div class="hero-content">
        <span class="hero-badge">精选推荐</span>
        <h1>${escapeHtml(heroItem.name || '')}</h1>
        <p class="hero-desc">${escapeHtml(heroItem.description || heroItem.releaseInfo || '来自 Stremio 插件的影视内容')}</p>
        <button class="btn primary" id="heroPlayBtn">▶ 立即播放</button>
      </div>
    </div>` : '';

  const heroBtn = document.getElementById('heroPlayBtn');
  if (heroBtn && heroItem) {
    heroBtn.addEventListener('click', () => openDetail(heroItem.type, heroItem.id));
  }

  // 目录区块：每类先显示 PAGE_SIZE 条
  el.catalogSections.innerHTML = sections.map((s, i) => `
    <section class="row" data-sec="${i}">
      <div class="row-head">
        <h2 class="row-title">${escapeHtml(s.cat.name || s.cat.id)}</h2>
        <span class="row-count">${s.metas.length} 部</span>
      </div>
      ${s.error
        ? `<div class="row-error">加载失败：${escapeHtml(s.error)}</div>`
        : `<div class="grid">${s.metas.slice(0, s.shown).map(metaCard).join('')}</div>
           ${s.shown < s.metas.length
             ? `<button class="btn ghost load-more" data-more="${i}">加载更多（还有 ${s.metas.length - s.shown} 部）</button>`
             : ''}`}
    </section>`).join('');

  bindMetaCards(el.catalogSections);
  el.catalogSections.querySelectorAll('[data-more]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = parseInt(btn.dataset.more, 10);
      const sec = state.sections[i];
      sec.shown = Math.min(sec.shown + PAGE_SIZE, sec.metas.length);
      renderHome();
    });
  });

  // 继续观看
  const prog = Object.entries(store.progress.getAll())
    .filter(([, v]) => v && v.currentTime > 5 && v.duration > 0 && v.currentTime < v.duration - 30)
    .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
    .slice(0, 8);

  if (prog.length) {
    el.resumeBanner.style.display = '';
    el.resumeBanner.innerHTML = `
      <h2 class="row-title">继续观看</h2>
      <div class="grid">${prog.map(([key, v]) => `
        <article class="card resume" data-type="${escapeHtml(v.type)}" data-id="${escapeHtml(v.id)}">
          <div class="poster-wrap">
            <img src="${escapeHtml(imgUrl(v.poster))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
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

  // 收藏
  const favs = store.favorites.getAll();
  if (favs.length) {
    el.favRow.style.display = '';
    el.favRow.innerHTML = `
      <h2 class="row-title">我的收藏</h2>
      <div class="grid">${favs.map((f) => `
        <article class="card" data-type="${escapeHtml(f.type)}" data-id="${escapeHtml(f.id)}">
          <div class="poster-wrap">
            <img src="${escapeHtml(imgUrl(f.poster))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
            <button class="fav-btn active" data-fav="1" title="取消收藏">★</button>
          </div>
          <div class="card-body"><h3>${escapeHtml(f.name || '')}</h3></div>
        </article>`).join('')}</div>`;
    bindMetaCards(el.favRow);
  } else {
    el.favRow.style.display = 'none';
  }
}

function metaCard(meta) {
  const p = posterOf(meta);
  return `
    <article class="card" data-type="${escapeHtml(meta.type)}" data-id="${escapeHtml(meta.id)}">
      <div class="poster-wrap">
        ${p ? `<img src="${escapeHtml(p)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<div class="poster-fallback"></div>'}
        <div class="card-overlay"><span class="play-badge">▶</span></div>
      </div>
      <div class="card-body">
        <h3>${escapeHtml(meta.name || meta.id)}</h3>
        <p>${escapeHtml(meta.releaseInfo || meta.type || '')}</p>
      </div>
    </article>`;
}

function bindMetaCards(root) {
  root.querySelectorAll('.card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.dataset.fav) return;
      openDetail(card.dataset.type, card.dataset.id);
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

async function openDetail(type, id) {
  setHash({ view: 'detail', type, id });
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

    const bg = imgUrl(meta.background) || imgUrl(meta.poster) || '';
    const prog = store.progress.get(type, id);
    const isFav = store.favorites.has(type, id);

    const videos = meta.videos || [];
    const isSeries = (meta.type || type) === 'series' || videos.length > 0;

    el.detailContent.innerHTML = `
      <div class="detail-hero" ${bg ? `style="--bg:url('${escapeHtml(bg)}')"` : ''}>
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

    // 悬浮返回键（头部在详情页隐藏）
    const backBtn = document.getElementById('detailBackBtn');
    if (backBtn) {
      backBtn.addEventListener('click', () => {
        if (history.length > 1) history.back();
        else setHash({ view: 'home' });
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
    const startTime = prog && prog.videoId === vid ? prog.currentTime : 0;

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

/* 进度保存 */
setInterval(() => {
  if (state.view !== 'player' || !state.player || !state.currentMeta) return;
  const cur = state.player.currentTime;
  if (!cur) return;
  store.progress.set(state.currentMeta.type, state.currentMeta.id, {
    currentTime: cur,
    duration: state.player.duration,
    videoId: state.currentVideoId,
    poster: posterOf(state.currentMeta),
    title: state.currentMeta.name,
    type: state.currentMeta.type,
    id: state.currentMeta.id,
  });
}, 5000);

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

  // 离开播放视图时必须销毁播放器：仅隐藏容器不会停止 <video>，声音会继续在后台播放
  if (prevView === 'player' && view !== 'player' && state.player) {
    state.player.destroy();
    state.player = null;
    state.subtitleTracks = [];
  }

  el.home.style.display = view === 'home' ? '' : 'none';
  el.searchResults.style.display = view === 'search' ? '' : 'none';
  el.detail.style.display = view === 'detail' ? '' : 'none';
  el.player.style.display = view === 'player' ? '' : 'none';

  // 详情页沉浸式：隐藏头部（返回用详情内悬浮键）
  document.body.classList.toggle('hide-header', view === 'detail');
  updateTabs(view);

  if (view === 'home') {
    if (state.sections) renderHome();
  } else if (view === 'search') {
    const q = qs('q') || '';
    el.searchInput.value = q;
    renderSearch(q);
  } else if (view === 'detail') {
    renderDetail(qs('type'), qs('id'));
  } else if (view === 'player') {
    renderPlayer(qs('type'), qs('id'), qs('vid'));
  }
}

/** 根据当前视图高亮底部 tab */
function updateTabs(view) {
  const map = { home: 'tabHome', search: 'tabSearch' };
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
