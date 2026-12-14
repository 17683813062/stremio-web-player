/**
 * 首页改造实测：断点（手机横屏/平板）、轮播图、骨架屏、懒加载、详情页滚动归零
 *
 * 用法: node tools/home-check.js [baseUrl]
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9335;
const BASE = process.argv[2] || process.env.APP_URL || 'http://127.0.0.1:7011';
const OUT = path.join(__dirname, '..', 'tools', 'wide-shots');
fs.mkdirSync(OUT, { recursive: true });

// 常见设备视口：[宽, 高, 名称]
const VIEWPORTS = [
  [390, 844, '手机竖屏'],
  [667, 375, '手机横屏(iPhone SE)'],
  [844, 390, '手机横屏(iPhone 14)'],
  [768, 1024, '平板竖屏'],
  [1024, 768, '平板横屏'],
  [1440, 900, '桌面'],
];

const profile = path.join(os.tmpdir(), 'wb-home-' + Date.now());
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

  // 手机竖屏尺寸打开 → 注入插件配置 → 重载
  await setViewport(390, 844);
  await send('Page.navigate', { url: `${BASE}/` });
  await sleep(1500);
  const PLUGIN_URL = process.env.PLUGIN_URL || 'https://17683813062.github.io/movie-hub/demo/manifest.json';
  await evalJs(`(() => {
    const url = ${JSON.stringify(PLUGIN_URL)};
    localStorage.setItem('swp.addons', JSON.stringify([{ id: url, url, name: '测试插件', version: '1.0.0', addedAt: Date.now() }]));
    localStorage.setItem('swp.activeAddon', JSON.stringify(url));
    localStorage.setItem('swp.addonUrl', JSON.stringify(url));
  })()`);
  await send('Page.reload');
  await sleep(2500);

  // 等首页卡片
  for (let i = 0; i < 40; i++) {
    if ((await evalJs('document.querySelectorAll(".card").length')) > 0) break;
    await sleep(500);
  }

  console.log('\n=== 1. 断点：左侧竖栏 / 底部横栏 ===');
  for (const [w, h, name] of VIEWPORTS) {
    await setViewport(w, h);
    const info = await evalJs(`(() => {
      const tb = document.querySelector('.tabbar');
      const cs = getComputedStyle(tb);
      const r = tb.getBoundingClientRect();
      const app = document.getElementById('app');
      const item = document.querySelector('.tab-item');
      const ics = getComputedStyle(item);
      return {
        dir: cs.flexDirection,
        railW: Math.round(r.width),
        railH: Math.round(r.height),
        radius: Math.max(parseFloat(cs.borderTopLeftRadius), parseFloat(cs.borderTopRightRadius),
                          parseFloat(cs.borderBottomLeftRadius), parseFloat(cs.borderBottomRightRadius)),
        bottomGap: Math.round(window.innerHeight - r.bottom),
        blur: (cs.backdropFilter || cs.webkitBackdropFilter || ''),
        itemRadius: Math.max(parseFloat(ics.borderTopLeftRadius), parseFloat(ics.borderTopRightRadius)),

        appML: getComputedStyle(app).marginLeft,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    })()`);
    const wantSide = w >= 640;
    const ok = wantSide
      ? (info.dir === 'column' && info.railW === (w >= 1024 ? 84 : 64) && info.appML === `${w >= 1024 ? 84 : 64}px`)
      : (info.dir === 'row' && info.railH === 68 && info.appML === '0px');
    check(`${name} ${w}x${h} → ${wantSide ? '左侧竖栏' : '底部横栏'}`, ok, JSON.stringify(info));
    check(`${name} 无横向溢出`, !info.overflow);
    // 胶囊 + 毛玻璃：圆角要大、带 backdrop blur
    check(`${name} Tab 栏为胶囊圆角`, info.radius >= 20, `radius=${info.radius}`);
    check(`${name} Tab 栏带毛玻璃模糊`, /blur/.test(info.blur), info.blur);
    check(`${name} Tab 项为胶囊/透镜圆角`, info.itemRadius >= 18, `radius=${info.itemRadius}`);
    check(`${name} Tab 项为圆形透镜`, info.itemRadius >= 20, `radius=${info.itemRadius}`);
    if (!wantSide) {
      check(`${name} Tab 栏悬浮在底部（不贴边）`, info.bottomGap >= 8, `间距=${info.bottomGap}px`);
    }
    await shot(`home-${w}x${h}`);
  }

  console.log('\n=== 2. 顶部轮播图 ===');
  await setViewport(1440, 900);
  const car = await evalJs(`(() => {
    const root = document.getElementById('heroCarousel');
    if (!root) return { exists: false };
    const track = document.getElementById('carouselTrack');
    return {
      exists: true,
      slides: root.querySelectorAll('.carousel-slide').length,
      dots: root.querySelectorAll('.carousel-dot').length,
      navs: root.querySelectorAll('.carousel-nav').length,
      transform: track.style.transform || '',
      imgs: root.querySelectorAll('img.hero-bg').length,
    };
  })()`);
  check('轮播容器存在', car.exists);
  check('有 >=2 张幻灯片', car.slides >= 2, `slides=${car.slides}`);
  check('指示点数量与幻灯片一致', car.dots === car.slides, `dots=${car.dots}`);
  check('左右切换按钮存在', car.navs === 2);
  check('底图为 img 元素（可懒加载）', car.imgs === car.slides);

  // 点下一张 → transform 变化
  const before = await evalJs(`document.getElementById('carouselTrack').style.transform`);
  await evalJs(`document.querySelector('.carousel-nav.next').click()`);
  await sleep(700);
  const after = await evalJs(`document.getElementById('carouselTrack').style.transform`);
  check('点击下一张会切换', before !== after, `${before} → ${after}`);

  // 自动播放：等 6 秒应自动前进
  const t1 = await evalJs(`document.getElementById('carouselTrack').style.transform`);
  await sleep(6000);
  const t2 = await evalJs(`document.getElementById('carouselTrack').style.transform`);
  check('5 秒后自动轮播', t1 !== t2, `${t1} → ${t2}`);

  console.log('\n=== 2.5 手机端轮播封面 + 凸透选中态 ===');
  await setViewport(390, 844);
  await sleep(1200);
  // 封面来自站点 CDN，可能很慢：轮询等它真正加载完再断言
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(`(() => {
      const a = document.querySelector('.hero-art');
      return !!(a && a.complete && a.naturalWidth > 0 && a.classList.contains('loaded'));
    })()`);
    if (ready) break;
    await sleep(500);
  }
  const mob = await evalJs(`(() => {
    const art = document.querySelector('.hero-art');
    const bg = document.querySelector('.hero-bg');
    const slide = document.querySelector('.carousel-slide .hero');
    const active = document.querySelector('.tab-item.active');
    const act = active ? getComputedStyle(active) : null;
    const artCS = art ? getComputedStyle(art) : null;
    const slideRect = slide ? slide.getBoundingClientRect() : null;
    const artRect = art ? art.getBoundingClientRect() : null;
    return {
      artExists: !!art,
      artDisplay: artCS ? artCS.display : '',
      artW: artRect ? Math.round(artRect.width) : 0,
      artH: artRect ? Math.round(artRect.height) : 0,
      artOpacity: artCS ? parseFloat(artCS.opacity) : 0,
      artLoaded: art ? art.classList.contains('loaded') : false,
      bgExists: !!bg,
      slideW: slideRect ? Math.round(slideRect.width) : 0,
      activeTransform: act ? act.transform : '',
      activeShadow: act ? act.boxShadow : '',
      activeBg: act ? act.backgroundImage : '',
    };
  })()`);
  check('手机端轮播存在竖版封面元素', mob.artExists);
  check('手机端封面未被隐藏', mob.artDisplay !== 'none' && mob.artDisplay !== 'hidden', `display=${mob.artDisplay}`);
  check('手机端封面有实际尺寸', mob.artW > 40 && mob.artH > 40, `${mob.artW}x${mob.artH}`);
  check('手机端封面已加载并可见', mob.artLoaded && mob.artOpacity > 0.9, `opacity=${mob.artOpacity}`);
  check('手机端封面在轮播内且宽度合理', mob.artW < mob.slideW * 0.45, `art=${mob.artW} slide=${mob.slideW}`);
  check('选中 tab 不做位移', mob.activeTransform === 'none' || !/matrix\(1, 0, 0, 1, 0, -/.test(mob.activeTransform), mob.activeTransform);
  check('选中 tab 有立体投影', mob.activeShadow && mob.activeShadow !== 'none');
  check('选中 tab 使用强调色渐变', /gradient/.test(mob.activeBg));
  await shot('home-mobile-carousel');

  console.log('\n=== 3. 封面懒加载 ===');
  const lazy = await evalJs(`(() => {
    const imgs = [...document.querySelectorAll('.card img.poster-img')];
    const firstRow = [...document.querySelectorAll('#catalogSections .row:first-child .card img.poster-img')];
    const otherRows = imgs.filter(i => !firstRow.includes(i));
    return {
      total: imgs.length,
      lazy: imgs.filter(i => i.getAttribute('loading') === 'lazy').length,
      eager: imgs.filter(i => i.getAttribute('loading') === 'eager').length,
      highPrio: imgs.filter(i => i.getAttribute('fetchpriority') === 'high').length,
      firstRowEager: firstRow.filter(i => i.getAttribute('loading') === 'eager').length,
      firstRowTotal: firstRow.length,
      othersLazy: otherRows.filter(i => i.getAttribute('loading') === 'lazy').length,
      othersTotal: otherRows.length,
      dataSrc: imgs.filter(i => i.hasAttribute('data-src')).length,
      decoding: imgs.filter(i => i.getAttribute('decoding') === 'async').length,
      loaded: imgs.filter(i => i.classList.contains('loaded')).length,
      pending: imgs.filter(i => !i.classList.contains('loaded')).length,
      mismatch: imgs.filter(i => i.classList.contains('loaded') && i.parentNode.classList.contains('sk')).length,
      skLeft: document.querySelectorAll('.poster-wrap.sk').length,
    };
  })()`);
  check('列表封面数量 > 0', lazy.total > 0, `total=${lazy.total}`);
  check('首屏封面用 eager + fetchpriority=high 抢优先级',
    lazy.firstRowTotal === 0 || (lazy.firstRowEager === Math.min(12, lazy.firstRowTotal) && lazy.highPrio === lazy.firstRowEager),
    `首屏 ${lazy.firstRowEager}/${lazy.firstRowTotal} eager, high=${lazy.highPrio}`);
  check('其余行封面标记 loading=lazy',
    lazy.othersTotal === 0 || lazy.othersLazy === lazy.othersTotal,
    `${lazy.othersLazy}/${lazy.othersTotal}`);
  check('其余行封面用 data-src 延迟下载', lazy.total <= 12 || lazy.dataSrc > 0, `待下载=${lazy.dataSrc}`);
  check('全部标记 decoding=async', lazy.decoding === lazy.total, `${lazy.decoding}/${lazy.total}`);
  check('图片加载完成后淡入', lazy.loaded > 0, `loaded=${lazy.loaded}`);
  check('已加载的图片移除了骨架占位', lazy.mismatch === 0, `错配=${lazy.mismatch}`);
  // 卡片少的时候全部都在视口内，这条断言不适用
  if (lazy.total > 12) {
    check('未进入视口的图片保持骨架占位（懒加载生效）', lazy.pending > 0, `待加载=${lazy.pending}`);
  } else {
    check('卡片较少时全部进入视口（跳过懒加载断言）', lazy.pending === 0, `total=${lazy.total}`);
  }

  console.log('\n=== 4. 骨架屏 / 加载图标 ===');
  const skel = await evalJs(`(() => {
    const probe = document.createElement('div');
    probe.className = 'sk';
    probe.style.cssText = 'width:10px;height:10px';
    document.body.appendChild(probe);
    const anim = getComputedStyle(probe).animationName;
    probe.remove();
    const spin = document.querySelector('.spinner');
    return {
      skAnim: anim,
      spinnerExists: !!spin,
      spinnerAnim: spin ? getComputedStyle(spin).animationName : '',
      spinnerHidden: document.getElementById('homeSpinner').hidden,
    };
  })()`);
  check('骨架屏有透明度动画', /skeleton-pulse/.test(skel.skAnim), skel.skAnim);
  check('加载图标存在', skel.spinnerExists);
  check('加载图标有旋转动画', /spin/.test(skel.spinnerAnim), skel.spinnerAnim);
  check('加载完成后加载图标已隐藏', skel.spinnerHidden === true);

  console.log('\n=== 5. 详情页滚动归零 ===');
  await evalJs(`window.scrollTo(0, 600)`);
  await sleep(300);
  const scrolled = await evalJs('window.scrollY');
  await evalJs(`location.hash = '#view=detail&type=movie&id=demo_bbb'`);
  await sleep(1500);
  const afterDetail = await evalJs('window.scrollY');
  check('首页可滚动', scrolled > 0, `scrollY=${scrolled}`);
  check('进入详情后回到顶部', afterDetail === 0, `scrollY=${afterDetail}`);

  // 返回首页再进详情，重复验证
  await evalJs(`location.hash = '#view=home'`);
  await sleep(800);
  await evalJs(`window.scrollTo(0, 500)`);
  await sleep(300);
  await evalJs(`location.hash = '#view=detail&type=movie&id=demo_sintel'`);
  await sleep(1500);
  const again = await evalJs('window.scrollY');
  check('再次进入详情也回到顶部', again === 0, `scrollY=${again}`);

  console.log('\n=== 6. 加载中的骨架屏 + 加载图标 ===');
  // 制造 1.5 秒网络延迟 + 关缓存，抓「manifest 已到、目录还在拉」的那段加载过程
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Network.emulateNetworkConditions', {
    offline: false, latency: 1500,
    downloadThroughput: 200 * 1024, uploadThroughput: 200 * 1024,
  });
  await send('Page.navigate', { url: `${BASE}/#view=home` });
  await send('Page.reload');

  // 轮询捕捉加载态（骨架屏存在的时间窗口只有几秒）
  let sawSkeleton = false;
  let sawSpinner = false;
  let skAnimName = '';
  let spinAnimName = '';
  for (let i = 0; i < 24; i++) {
    const s = await evalJs(`(() => {
      const sp = document.getElementById('homeSpinner');
      const skLine = document.querySelector('#catalogSkeleton .sk-line, #catalogSections .sk-line');
      const spn = document.querySelector('.spinner');
      return {
        spinnerVisible: sp ? !sp.hidden : false,
        skLines: document.querySelectorAll('#catalogSkeleton .sk-line, #catalogSections .sk-line').length,
        skAnim: skLine ? getComputedStyle(skLine).animationName : '',
        spinAnim: spn ? getComputedStyle(spn).animationName : '',
      };
    })()`);
    if (s.skLines > 0) { sawSkeleton = true; skAnimName = s.skAnim; }
    if (s.spinnerVisible) { sawSpinner = true; spinAnimName = s.spinAnim; }
    if (sawSkeleton && sawSpinner) break;
    await sleep(300);
  }
  check('加载中显示骨架屏', sawSkeleton);
  check('加载中显示加载图标', sawSpinner);
  check('骨架屏用透明度动画', /skeleton-pulse/.test(skAnimName), skAnimName);
  check('加载图标在旋转', /spin/.test(spinAnimName), spinAnimName);
  await shot('home-loading');

  // 恢复网络并等待加载完成
  await send('Network.emulateNetworkConditions', {
    offline: false, latency: 0,
    downloadThroughput: -1, uploadThroughput: -1,
  });
  // 等所有目录加载完（真实插件目录多，可能要十几秒）
  for (let i = 0; i < 50; i++) {
    const h = await evalJs(`document.getElementById('homeSpinner').hidden`);
    if (h) break;
    await sleep(500);
  }
  const done = await evalJs(`(() => ({
    spinnerHidden: document.getElementById('homeSpinner').hidden,
    skLines: document.querySelectorAll('#catalogSkeleton .sk-line, #catalogSections .sk-line').length,
    cards: document.querySelectorAll('#catalogSections .card').length,
  }))()`);
  check('加载结束后加载图标隐藏', done.spinnerHidden === true);
  check('加载结束后骨架被真实内容替换', done.skLines === 0 && done.cards > 0, JSON.stringify(done));

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  console.log('截图目录:', OUT);
  if (fail) process.exitCode = 1;
}

main()
  .catch((e) => { console.error('失败:', e.message); process.exitCode = 1; })
  .finally(() => { try { chrome.kill(); } catch (_) {} });
