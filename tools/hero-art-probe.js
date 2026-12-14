/**
 * 定点探测：手机端轮播的竖版封面到底有没有渲染出来
 * 用法: node tools/hero-art-probe.js [baseUrl]
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9337;
const BASE = process.argv[2] || 'https://17683813062.github.io/stremio-web-player';
const OUT = path.join(__dirname, '..', 'tools', 'wide-shots');
fs.mkdirSync(OUT, { recursive: true });

const profile = path.join(os.tmpdir(), 'wb-art-' + Date.now());
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--no-default-browser-check', '--disable-extensions',
  `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  await send('Network.enable');

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r.result.value;
  };

  const PLUGIN_URL = process.env.PLUGIN_URL || 'https://17683813062.github.io/movie-hub/juzitv87/manifest.json';

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${BASE}/` });
  await sleep(1500);
  await evalJs(`(() => {
    const url = ${JSON.stringify(PLUGIN_URL)};
    localStorage.setItem('swp.addons', JSON.stringify([{ id: url, url, name: '测试插件', version: '1.0.0', addedAt: Date.now() }]));
    localStorage.setItem('swp.activeAddon', JSON.stringify(url));
    localStorage.setItem('swp.addonUrl', JSON.stringify(url));
  })()`);
  await send('Page.reload');
  await sleep(3000);

  // 等轮播出现
  for (let i = 0; i < 40; i++) {
    if (await evalJs('!!document.querySelector(".hero-art")')) break;
    await sleep(500);
  }
  // 等封面图片真正解码完成
  await sleep(3000);

  const probe = await evalJs(`(() => {
    const art = document.querySelector('.hero-art');
    const bg = document.querySelector('.hero-bg');
    if (!art) return { art: null };
    const r = art.getBoundingClientRect();
    const cs = getComputedStyle(art);
    const br = bg ? bg.getBoundingClientRect() : null;
    return {
      src: (art.currentSrc || art.src || '').slice(-70),
      complete: art.complete,
      naturalW: art.naturalWidth,
      naturalH: art.naturalHeight,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      filter: cs.filter,
      zIndex: cs.zIndex,
      bgLoaded: bg ? bg.classList.contains('loaded') : null,
      bgOpacity: bg ? getComputedStyle(bg).opacity : null,
      bgRect: br ? { w: Math.round(br.width), h: Math.round(br.height) } : null,
      heroH: Math.round(document.querySelector('.hero').getBoundingClientRect().height),
      title: (document.querySelector('.hero h1') || {}).textContent,
    };
  })()`);
  console.log('轮播封面探测：', JSON.stringify(probe, null, 2));

  // 截图整页 + 只截轮播区域
  const full = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 'art-mobile-full.png'), Buffer.from(full.data, 'base64'));

  if (probe.art) {
    const clip = await send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: Math.max(0, probe.rect.y - 10), width: 390, height: Math.min(844, probe.rect.h + 20), scale: 1 },
    });
    fs.writeFileSync(path.join(OUT, 'art-mobile-crop.png'), Buffer.from(clip.data, 'base64'));
  }
  console.log('截图已保存到', OUT);
}

main()
  .catch((e) => { console.error('失败:', e.message); process.exitCode = 1; })
  .finally(() => { try { chrome.kill(); } catch (_) {} });
