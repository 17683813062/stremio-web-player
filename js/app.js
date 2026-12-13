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
  if (meta.poster) return meta.poster;
  if (meta.background) return meta.background;
  return '';
}

/* ==================== 初始化 ==================== */

async function boot() {
  cacheDom();
  bindEvents();

  const saved = store.addonUrl.get();
  await connect(saved || DEFAULT_ADDON);

  window.addEventListener('hashchange', route);
  route();
}

function cacheDom() {
  const ids = [
    'app', 'header', 'searchInput', 'settingsBtn', 'addonUrlInput', 'loading',
    'home', 'detail', 'player', 'toast', 'heroSection', 'catalogSections',
    'searchResults', 'detailContent', 'video', 'iframeHost', 'playerTitle',
    'playerMeta', 'streamList', 'subtitleList', 'episodeList', 'backBtn',
    'playerBody', 'playBtn', 'progressBar', 'timeLabel', 'qualityBadge',
    'settingsPanel', 'configForm', 'addonStatus', 'resumeBanner', 'favRow',
  ];
  ids.forEach((id) => { el[id] = document.getElementById(id); });
}

function bindEvents() {
  el.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const q = e.target.value.trim();
      state.searchQuery = q;
      if (q) {
        setHash({ view: 'search', q });
      } else {
        setHash({ view: 'home' });
      }
    }
  });

  el.settingsBtn.addEventListener('click', () => {
    el.settingsPanel.classList.toggle('open');
    if (el.settingsPanel.classList.contains('open')) renderConfigForm();
  });

  el.addonUrlInput.addEventListener('change', async (e) => {
    const url = e.target.value.trim();
    if (!url) return;
    await connect(url);
  });

  el.backBtn.addEventListener('click', () => {
    if (state.view === 'player') {
      setHash({ view: 'detail', type: state.currentMeta?.type, id: state.currentMeta?.id });
    } else {
      setHash({ view: 'home' });
    }
  });
}

async function connect(url) {
  el.loading.classList.add('show');
  el.addonStatus.textContent = '正在连接插件…';
  el.addonStatus.className = 'addon-status';

  try {
    const client = new AddonClient(url);
    const manifest = await client.manifest();
    state.client = client;
    state.manifest = manifest;
    store.addonUrl.set(url);

    el.addonUrlInput.value = client.manifestUrl;
    el.addonStatus.textContent = `已连接：${manifest.name} v${manifest.version}`;
    el.addonStatus.className = 'addon-status ok';
    el.loading.classList.remove('show');

    await buildHome();
    route();
  } catch (err) {
    el.loading.classList.remove('show');
    el.addonStatus.textContent = `连接失败：${err.message}`;
    el.addonStatus.className = 'addon-status error';
    el.home.innerHTML = `
      <div class="empty-state">
        <h2>无法连接到插件</h2>
        <p>${escapeHtml(err.message)}</p>
        <p class="hint">请在右上角设置中检查插件地址。</p>
      </div>`;
  }
}

/* ==================== 首页 ==================== */

async function buildHome() {
  const catalogs = state.manifest.catalogs || [];
  const sections = [];

  for (const cat of catalogs) {
    try {
      const metas = await state.client.catalog(cat.type, cat.id);
      sections.push({ cat, metas });
    } catch (err) {
      sections.push({ cat, metas: [], error: err.message });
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

  // 目录区块
  el.catalogSections.innerHTML = sections.map((s) => `
    <section class="row">
      <h2 class="row-title">${escapeHtml(s.cat.name || s.cat.id)}</h2>
      ${s.error
        ? `<div class="row-error">加载失败：${escapeHtml(s.error)}</div>`
        : `<div class="grid">${s.metas.map(metaCard).join('')}</div>`}
    </section>`).join('');

  bindMetaCards(el.catalogSections);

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
            <img src="${escapeHtml(v.poster || '')}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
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
            <img src="${escapeHtml(f.poster || '')}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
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
  el.searchResults.innerHTML = '<div class="loading-inline">搜索中…</div>';
  const catalogs = (state.manifest.catalogs || []).filter((c) => {
    const extras = c.extra || [];
    return extras.some((x) => x.name === 'search');
  });
  // 没有声明 search 的目录也一并查（客户端过滤兜底）
  const targets = catalogs.length ? catalogs : (state.manifest.catalogs || []);

  const results = [];
  let degraded = false;
  for (const cat of targets) {
    try {
      const r = await state.client.search(cat.type, cat.id, keyword);
      if (r.degraded) degraded = true;
      results.push(...r.metas);
    } catch { /* 忽略单个目录失败 */ }
  }

  // 客户端兜底：如果搜到目录里没覆盖的项，再全量过滤一次
  if (!results.length) {
    for (const cat of state.manifest.catalogs || []) {
      try {
        const all = await state.client.catalog(cat.type, cat.id);
        const kw = keyword.toLowerCase();
        results.push(...all.filter((m) => (m.name || '').toLowerCase().includes(kw)));
      } catch { /* ignore */ }
    }
    degraded = true;
  }

  el.searchResults.innerHTML = `
    <div class="search-head">
      <h2>搜索 “${escapeHtml(keyword)}”</h2>
      <span class="count">${results.length} 个结果</span>
      ${degraded ? '<span class="tag-hint">（插件不支持服务端搜索，已在本地过滤）</span>' : ''}
    </div>
    ${results.length
      ? `<div class="grid">${results.map(metaCard).join('')}</div>`
      : '<div class="empty-state"><h2>没有找到相关内容</h2><p>换个关键词试试。</p></div>'}`;
  bindMetaCards(el.searchResults);
}

/* ==================== 详情页 ==================== */

async function openDetail(type, id) {
  setHash({ view: 'detail', type, id });
}

async function renderDetail(type, id) {
  el.detailContent.innerHTML = '<div class="loading-inline">加载详情…</div>';
  try {
    const meta = await state.client.meta(type, id);
    if (!meta) throw new Error('插件未返回该条目的元数据');
    state.currentMeta = meta;
    store.recent.push({ id: meta.id, type: meta.type || type, name: meta.name, poster: posterOf(meta) });

    const bg = meta.background || meta.poster || '';
    const prog = store.progress.get(type, id);
    const isFav = store.favorites.has(type, id);

    const videos = meta.videos || [];
    const isSeries = (meta.type || type) === 'series' || videos.length > 0;

    el.detailContent.innerHTML = `
      <div class="detail-hero" ${bg ? `style="--bg:url('${escapeHtml(bg)}')"` : ''}>
        <div class="detail-overlay"></div>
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
          <h2 class="row-title">选集</h2>
          <div class="ep-list">
            ${videos.map((v) => `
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
        <h3 class="panel-title">剧集</h3>
        <div class="ep-list small">
          ${videos.map((v) => `
            <button class="ep ${v.id === vid ? 'active' : ''}" data-vid="${escapeHtml(v.id)}">
              <span class="ep-info"><strong>${escapeHtml(v.title || `${v.season}季${v.episode}集`)}</strong></span>
            </button>`).join('')}
        </div>`;
      el.episodeList.querySelectorAll('.ep').forEach((btn) => {
        btn.addEventListener('click', () => {
          setHash({ view: 'player', type, id, vid: btn.dataset.vid });
        });
      });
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
    const preferred = store.userConfig.getOne('preferredQuality', '');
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
      const auto = store.userConfig.getOne('autoPlay', false);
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
  const saved = store.userConfig.get();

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
      const all = store.userConfig.get();
      all[input.dataset.key] = input.type === 'checkbox' ? input.checked : input.value;
      store.userConfig.set(all);
      toast('配置已保存');
    };
    input.addEventListener('change', save);
  });
}

/* ==================== 路由 ==================== */

function route() {
  const view = qs('view') || 'home';
  state.view = view;

  el.home.style.display = view === 'home' ? '' : 'none';
  el.searchResults.style.display = view === 'search' ? '' : 'none';
  el.detail.style.display = view === 'detail' ? '' : 'none';
  el.player.style.display = view === 'player' ? '' : 'none';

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

/* ==================== 启动 ==================== */

boot().catch((err) => {
  console.error(err);
  el.loading.classList.remove('show');
});
