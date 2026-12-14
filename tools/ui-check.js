/**
 * UI 专项实测：详情返回 / 详情无封面背景 / 列表无播放角标 / 禁止缩放 / 捏合调列数 / 液态玻璃 Tab
 *
 * 用法: node tools/ui-check.js [baseUrl]
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9339;
const BASE = process.argv[2] || process.env.APP_URL || 'http://127.0.0.1:7011';
const OUT = path.join(__dirname, '..', 'tools', 'wide-shots');
fs.mkdirSync(OUT, { recursive: true });

const profile = path.join(os.tmpdir(), 'wb-ui-' + Date.now());
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--no-default-browser-check', '--disable-extensions',
  `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}${extra ? ' ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' ' + extra : ''}`); }
}

async function waitJson(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { method: url.includes('/json/new') ? 'PUT' : 'GET' });
      if (res.ok) return await res.json();
    } catch (_) { /* 还没起来 */ }
    await sleep(300);
  }
  throw new Error('Chrome 调试端口未就绪');
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let id = 0;
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', () => res());
    ws.addEventListener('error', (e) => rej(e.error || new Error('ws error')));
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  return { ready, send };
}

async function main() {
  await waitJson(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
  const target = await waitJson(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`);
  const { ready, send } = connect(target.webSocketDebuggerUrl);
  await ready;
  await send('Page.enable');
  await send('Runtime.enable');

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'JS 异常');
    return r.result.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(r.data, 'base64'));
  };
  const setViewport = async (w, h) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
  };

  // UI 断言用静态示例插件（纯 JSON、响应快）；橘子TV 运行时接口有风控，详情会卡在加载中
  const PLUGIN_URL = process.env.PLUGIN_URL || 'https://17683813062.github.io/movie-hub/demo/manifest.json';

  // 手机竖屏打开 → 注入插件配置 → 重载
  await setViewport(390, 844);
  await send('Page.navigate', { url: `${BASE}/` });
  await sleep(1500);
  await evalJs(`(() => {
    const url = ${JSON.stringify(PLUGIN_URL)};
    localStorage.setItem('swp.addons', JSON.stringify([{ id: url, url, name: '测试插件', version: '1.0.0', addedAt: Date.now() }]));
    localStorage.setItem('swp.activeAddon', JSON.stringify(url));
    localStorage.setItem('swp.addonUrl', JSON.stringify(url));
  })()`);
  await send('Page.reload');
  await sleep(2500);
  // 等真实卡片（骨架占位也是 .card，必须带 data-id 才算加载好）
  for (let i = 0; i < 60; i++) {
    if ((await evalJs('document.querySelectorAll(".card[data-id]").length')) > 0) break;
    await sleep(500);
  }

  console.log('\n=== 1. 禁止缩放 ===');
  const vp = await evalJs(`(() => {
    const meta = document.querySelector('meta[name=viewport]');
    const cs = getComputedStyle(document.body);
    return { content: meta ? meta.content : '', touchAction: cs.touchAction };
  })()`);
  check('viewport 含 user-scalable=no', /user-scalable=no/.test(vp.content), vp.content);
  check('viewport 含 maximum-scale=1', /maximum-scale=1/.test(vp.content));
  check('body touch-action 限制为纵向（禁双指缩放）', /pan-y/.test(vp.touchAction), vp.touchAction);

  console.log('\n=== 2. 影视列表不再有播放角标 ===');
  const badge = await evalJs(`(() => ({
    overlay: document.querySelectorAll('.card-overlay').length,
    playBadge: document.querySelectorAll('.play-badge').length,
    cards: document.querySelectorAll('.card').length,
  }))()`);
  check('列表里没有 card-overlay', badge.overlay === 0, `overlay=${badge.overlay}`);
  check('列表里没有 play-badge', badge.playBadge === 0, `badge=${badge.playBadge}`);
  check('卡片本身仍然存在', badge.cards > 0, `cards=${badge.cards}`);

  console.log('\n=== 3. 详情页不用封面图做背景 ===');
  const first = await evalJs(`(() => {
    const cards = [...document.querySelectorAll('#catalogSections .card[data-id]')];
    const c = cards.find(x => x.dataset && x.dataset.id);
    return {
      id: c ? c.dataset.id : '',
      type: c ? (c.dataset.type || 'movie') : 'movie',
      total: cards.length,
      sample: cards[0] ? cards[0].outerHTML.slice(0, 140) : '',
    };
  })()`);
  const firstId = first.id;
  const firstType = first.type || 'movie';
  await evalJs(`location.hash = '#view=detail&type=${encodeURIComponent(firstType)}&id=${encodeURIComponent(firstId)}'`);
  await sleep(2000);
  const hero = await evalJs(`(() => {
    const h = document.querySelector('.detail-hero');
    if (!h) return { exists: false };
    const cs = getComputedStyle(h);
    return {
      exists: true,
      bgImage: cs.backgroundImage,
      inlineStyle: h.getAttribute('style') || '',
    };
  })()`);
  check('详情页有 hero 区块', hero.exists, `id=${first.id} total=${first.total} ${first.sample}`);
  check('hero 背景不是封面图 url', hero.exists && !/url\(/.test(hero.bgImage), (hero.bgImage || '').slice(0, 90));
  check('hero 没有内联背景图变量', hero.exists && !/--bg/.test(hero.inlineStyle), hero.inlineStyle || '');
  await shot('ui-detail');

  console.log('\n=== 4. 详情页返回键回到列表（不是播放页） ===');
  // 模拟：首页 → 详情 → 播放页 → 又回到详情
  await evalJs(`location.hash = '#view=player&type=${encodeURIComponent(firstType)}&id=${encodeURIComponent(firstId)}&vid=${encodeURIComponent(firstId)}'`);
  await sleep(1500);
  await evalJs(`location.hash = '#view=detail&type=${encodeURIComponent(firstType)}&id=${encodeURIComponent(firstId)}'`);
  await sleep(1500);
  const backBefore = await evalJs(`new URLSearchParams(location.hash.slice(1)).get('view')`);
  await evalJs(`document.getElementById('detailBackBtn').click()`);
  await sleep(900);
  const backAfter = await evalJs(`(() => ({
    view: new URLSearchParams(location.hash.slice(1)).get('view'),
    hash: location.hash,
  }))()`);
  check('返回前在详情页', backBefore === 'detail', backBefore);
  check('点击返回后回到首页列表', backAfter.view === 'home', backAfter.hash);

  console.log('\n=== 5. 双指捏合控制列表列数（不持久化） ===');
  await evalJs(`location.hash = '#view=home'`);
  await sleep(1200);
  const pinch = await evalJs(`(() => {
    const grid = document.querySelector('#catalogSections .grid');
    if (!grid) return { err: 'no grid' };
    const r = grid.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + Math.min(r.height, 200) / 2;
    const target = grid;
    const mk = (id, x, y) => new Touch({ identifier: id, target, clientX: x, clientY: y });
    const fire = (type, touches) => target.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true, touches, targetTouches: touches, changedTouches: touches,
    }));
    const colsOf = () => getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length;
    const before = colsOf();
    fire('touchstart', [mk(1, cx - 30, cy), mk(2, cx + 30, cy)]);
    fire('touchmove', [mk(1, cx - 130, cy), mk(2, cx + 130, cy)]);
    const afterOut = colsOf();
    fire('touchmove', [mk(1, cx - 8, cy), mk(2, cx + 8, cy)]);
    const afterIn = colsOf();
    fire('touchend', []);
    return {
      before, afterOut, afterIn,
      colsVar: getComputedStyle(grid).getPropertyValue('--cols').trim(),
      fixed: grid.classList.contains('cols-fixed'),
      stored: Object.keys(localStorage).filter(k => /cols|grid/i.test(k)),
    };
  })()`);
  check('列表有初始列数', pinch.before > 0, `before=${pinch.before}`);
  check('双指张开后列数变多', pinch.afterOut > pinch.before, `${pinch.before} → ${pinch.afterOut}`);
  check('双指捏合后列数变少', pinch.afterIn < pinch.afterOut, `${pinch.afterOut} → ${pinch.afterIn}`);
  check('列数范围在 2~6 之间', pinch.afterIn >= 2 && pinch.afterOut <= 6, `in=${pinch.afterIn} out=${pinch.afterOut}`);
  check('列数不写进 localStorage', Array.isArray(pinch.stored) && pinch.stored.length === 0, JSON.stringify(pinch.stored));

  console.log('\n=== 6. 液态玻璃 Tab 栏 ===');
  const tab = await evalJs(`(() => {
    const bar = document.querySelector('.tabbar');
    const bcs = getComputedStyle(bar);
    const items = [...document.querySelectorAll('.tab-item')];
    const active = document.querySelector('.tab-item.active');
    const acs = active ? getComputedStyle(active) : null;
    const ics = items[0] ? getComputedStyle(items[0]) : null;
    const ir = items[0] ? items[0].getBoundingClientRect() : null;
    const ar = active ? active.getBoundingClientRect() : null;
    const br = bar.getBoundingClientRect();
    return {
      barRadius: parseFloat(bcs.borderTopLeftRadius),
      barBlur: bcs.backdropFilter || bcs.webkitBackdropFilter || '',
      barH: Math.round(br.height),
      barBottomGap: Math.round(window.innerHeight - br.bottom),
      itemRadius: ics ? parseFloat(ics.borderTopLeftRadius) : 0,
      itemSize: ir ? [Math.round(ir.width), Math.round(ir.height)] : [0, 0],
      itemBlur: ics ? (ics.backdropFilter || ics.webkitBackdropFilter || '') : '',
      activeTransform: acs ? acs.transform : '',
      activeBg: acs ? acs.backgroundImage : '',
      activeShadow: acs ? acs.boxShadow : '',
      activeSize: ar ? [Math.round(ar.width), Math.round(ar.height)] : [0, 0],
      count: items.length,
    };
  })()`);
  check('Tab 栏是圆角玻璃条', tab.barRadius >= 20, `radius=${tab.barRadius}`);
  check('Tab 栏带 backdrop blur', /blur/.test(tab.barBlur), tab.barBlur);
  check('Tab 项是圆形透镜', tab.itemRadius >= Math.round(tab.itemSize[0] / 2) - 1, `radius=${tab.itemRadius} size=${tab.itemSize}`);
  check('Tab 项自身也带 blur（透镜折射）', /blur/.test(tab.itemBlur), tab.itemBlur);
  check('选中项不做位移', tab.activeTransform === 'none' || !/matrix\(1, 0, 0, 1, 0, -/.test(tab.activeTransform), tab.activeTransform);
  check('选中项用渐变染色', /gradient/.test(tab.activeBg));
  check('选中项有立体投影', tab.activeShadow && tab.activeShadow !== 'none');
  check('选中项与未选中项同尺寸（不缩放）',
    Math.abs(tab.activeSize[0] - tab.itemSize[0]) <= 1 && Math.abs(tab.activeSize[1] - tab.itemSize[1]) <= 1,
    `active=${tab.activeSize} item=${tab.itemSize}`);
  check('Tab 栏悬浮在底部', tab.barBottomGap >= 8, `间距=${tab.barBottomGap}px`);
  await shot('ui-tabs');

  console.log('\n=== 7. 宽屏侧栏同样是圆形透镜 ===');
  await setViewport(1440, 900);
  await sleep(900);
  const rail = await evalJs(`(() => {
    const bar = document.querySelector('.tabbar');
    const bcs = getComputedStyle(bar);
    const items = [...document.querySelectorAll('.tab-item')];
    const r = items[0].getBoundingClientRect();
    const ics = getComputedStyle(items[0]);
    const active = document.querySelector('.tab-item.active');
    return {
      dir: bcs.flexDirection,
      radius: parseFloat(ics.borderTopLeftRadius),
      size: [Math.round(r.width), Math.round(r.height)],
      activeTransform: getComputedStyle(active).transform,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  })()`);
  check('宽屏为竖排侧栏', rail.dir === 'column');
  check('侧栏 Tab 项是圆形透镜', rail.radius >= Math.round(rail.size[0] / 2) - 1, `radius=${rail.radius} size=${rail.size}`);
  check('侧栏选中项也不位移', rail.activeTransform === 'none' || !/matrix\(1, 0, 0, 1, 0, -/.test(rail.activeTransform), rail.activeTransform);
  check('宽屏无横向溢出', !rail.overflow);
  await shot('ui-rail');

  console.log('\n=== 8. 顶部不再有蓝色播放图标 ===');
  await setViewport(390, 844);
  await sleep(600);
  const brand = await evalJs(`(() => {
    const mark = document.querySelector('.brand-mark');
    const brand = document.querySelector('.brand');
    const btns = [...document.querySelectorAll('#header button')];
    return {
      mark: !!mark,
      brandText: brand ? brand.textContent.trim() : '',
      headerButtons: btns.map(b => b.textContent.trim()),
      playIcons: btns.filter(b => b.textContent.includes('▶')).length,
    };
  })()`);
  check('头部没有 brand-mark 播放图标', !brand.mark);
  check('头部按钮里没有播放三角', brand.playIcons === 0, `buttons=${JSON.stringify(brand.headerButtons)}`);
  check('品牌文字仍在', brand.brandText.includes('影视中心'), brand.brandText);

  console.log('\n=== 9. 详情页 / 播放页隐藏底部 Tab 栏 ===');
  await evalJs(`location.hash = '#view=detail&type=movie&id=${encodeURIComponent(firstId)}'`);
  await sleep(1500);
  const tabHidden = await evalJs(`(() => {
    const bar = document.querySelector('.tabbar');
    const cs = getComputedStyle(bar);
    return {
      cls: document.body.className,
      opacity: cs.opacity,
      pointerEvents: cs.pointerEvents,
      visible: bar.getBoundingClientRect().height > 0 && cs.opacity !== '0',
    };
  })()`);
  check('详情页给 body 加了 hide-tabbar', /hide-tabbar/.test(tabHidden.cls), tabHidden.cls);
  check('详情页 Tab 栏不可见', !tabHidden.visible, `opacity=${tabHidden.opacity}`);
  check('详情页 Tab 栏不可点', tabHidden.pointerEvents === 'none', tabHidden.pointerEvents);

  // 回首页后 Tab 栏要恢复
  await evalJs(`location.hash = '#view=home'`);
  await sleep(1200);
  const tabBack = await evalJs(`(() => {
    const cs = getComputedStyle(document.querySelector('.tabbar'));
    return { opacity: cs.opacity, pe: cs.pointerEvents, cls: document.body.className };
  })()`);
  check('回到首页 Tab 栏恢复显示', tabBack.opacity !== '0' && tabBack.pe !== 'none', `opacity=${tabBack.opacity} pe=${tabBack.pe}`);

  console.log('\n=== 10. 壳子不内置任何插件 ===');
  const noBuiltin = await evalJs(`(async () => {
    const srcs = [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src'));
    const texts = await Promise.all(srcs.map(s => fetch(s).then(r => r.text()).catch(() => '')));
    const html = await fetch(location.pathname).then(r => r.text()).catch(() => '');
    const all = texts.join('\\n') + '\\n' + html;
    // 壳子里出现的 manifest.json 地址只能是给用户照着抄的占位示例
    const urls = all.match(/https?:\\/\\/[^\\s"'<>)]*manifest\\.json/g) || [];
    return {
      runtimeInShell: /runtime\\//.test(srcs.join(' ')),
      urls: [...new Set(urls)],
      hasKnownPluginHost: /movie-hub|juzitv87|jennyhow/.test(all),
    };
  })()`);
  check('壳子不含任何插件运行时目录', !noBuiltin.runtimeInShell);
  check('壳子源码里不含任何已知插件站点', !noBuiltin.hasKnownPluginHost);
  check('壳子源码里没有真实插件地址（只有示例占位）',
    noBuiltin.urls.every((u) => /^https?:\/\/example\.(com|org)\//.test(u)),
    JSON.stringify(noBuiltin.urls));

  // 清空插件后应显示空状态，而不是自己塞一个示例插件进去
  await evalJs(`(() => {
    localStorage.removeItem('swp.addons');
    localStorage.removeItem('swp.activeAddon');
    localStorage.removeItem('swp.addonUrl');
  })()`);
  await send('Page.reload');
  await sleep(2500);
  const emptyState = await evalJs(`(() => ({
    cards: document.querySelectorAll('.card[data-id]').length,
    empty: (document.querySelector('.empty-state')?.innerText || '').slice(0, 60),
    status: document.getElementById('addonStatus')?.textContent || '',
  }))()`);
  check('清空插件后不自动加载任何插件', emptyState.cards === 0, `cards=${emptyState.cards}`);
  check('清空插件后显示空状态引导', /还没有添加插件/.test(emptyState.empty), emptyState.empty);

  console.log('\n=== 11. 封面按需加载（不一次性拉上百张） ===');
  await evalJs(`(() => {
    const url = ${JSON.stringify(PLUGIN_URL)};
    localStorage.setItem('swp.addons', JSON.stringify([{ id: url, url, name: '测试插件', version: '1.0.0', addedAt: Date.now() }]));
    localStorage.setItem('swp.activeAddon', JSON.stringify(url));
  })()`);
  await send('Page.reload');
  await sleep(3000);
  for (let i = 0; i < 40; i++) {
    if ((await evalJs('document.querySelectorAll(".card[data-id]").length')) > 0) break;
    await sleep(500);
  }
  await sleep(1500);
  const lazy = await evalJs(`(async () => {
    const imgs = [...document.querySelectorAll('.card img.poster-img')];
    const heroImgs = [...document.querySelectorAll('.hero-bg, .hero-art')];
    const res = performance.getEntriesByType('resource').filter(r => r.initiatorType === 'img');
    const appSrc = await fetch('js/app.js').then(r => r.text()).catch(() => '');
    return {
      total: imgs.length,
      heroTotal: heroImgs.length,
      pending: imgs.filter(i => i.hasAttribute('data-src')).length,
      loaded: imgs.filter(i => i.classList.contains('loaded')).length,
      realSrc: imgs.filter(i => !i.hasAttribute('data-src') && (i.getAttribute('src') || '').startsWith('http')).length,
      placeholderOnly: imgs.filter(i => (i.getAttribute('src') || '').startsWith('data:image/gif')).length,
      imgRequests: res.length,
      hasObserver: appSrc.includes('IntersectionObserver') && appSrc.includes('data-src'),
    };
  })()`);
  check('壳子用 IntersectionObserver 做按需加载', lazy.hasObserver);
  // 允许的首屏图片数 = 卡片 + 轮播大图 + 少量余量（logo 等）
  check('图片请求数不超过首屏需要的量（没有超额预取）',
    lazy.imgRequests <= lazy.total + lazy.heroTotal + 3,
    `请求=${lazy.imgRequests} 卡片=${lazy.total} 轮播=${lazy.heroTotal}`);
  if (lazy.total > 40) {
    check('卡片很多时只请求视口附近的封面', lazy.imgRequests < lazy.total * 0.4,
      `请求=${lazy.imgRequests} / 卡片=${lazy.total}`);
  }
  check('视口内的封面已真实加载', lazy.realSrc > 0, `真实地址=${lazy.realSrc} 已显示=${lazy.loaded}`);
  check('占位图不会被误判为已加载', lazy.loaded <= lazy.realSrc, `loaded=${lazy.loaded} real=${lazy.realSrc}`);
  check('未下载的封面用占位图占位', lazy.placeholderOnly === lazy.pending, `占位=${lazy.placeholderOnly} 待下载=${lazy.pending}`);

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  console.log('截图目录:', OUT);
  if (fail) process.exitCode = 1;
}

main()
  .catch((e) => { console.error('失败:', e.message); process.exitCode = 1; })
  .finally(() => { try { chrome.kill(); } catch (_) {} });
