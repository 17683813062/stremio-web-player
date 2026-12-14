/**
 * 宽屏布局实测：CDP 驱动无头 Chrome，改变视口宽度验证媒体查询是否自动生效
 *
 * 用法: node tools/wide-check.js [宽度1,宽度2,...]
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9333;
const BASE = process.env.APP_URL || 'http://127.0.0.1:7011';
const OUT = path.join(__dirname, '..', 'tools', 'wide-shots');
const widths = (process.argv[2] || '1440,1024,820,480').split(',').map(Number);

fs.mkdirSync(OUT, { recursive: true });

const profile = path.join(os.tmpdir(), 'wb-wide-' + Date.now());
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
  return { ws, ready, send };
}

async function main() {
  await waitJson(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
  const target = await waitJson(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`);
  const { ready, send } = connect(target.webSocketDebuggerUrl);
  await ready;

  await send('Page.enable');
  await send('Runtime.enable');

  // 打开首页（先访问 seed 页写入插件配置，再跳回壳子）
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${BASE}/` });
  await sleep(1200);

  const seed = async () => {
    const r = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const url = 'https://17683813062.github.io/movie-hub/demo/manifest.json';
        localStorage.setItem('swp.addons', JSON.stringify([{ id: 'org.example.staticmovie', url, name: '静态影视示例', version: '1.0.0', addedAt: Date.now() }]));
        localStorage.setItem('swp.activeAddon', JSON.stringify('org.example.staticmovie'));
        localStorage.setItem('swp.addonUrl', JSON.stringify(url));
        return true;
      })()`,
    });
    return r.result.value;
  };
  await seed();
  await send('Page.reload');
  await sleep(2500);

  // 等首页卡片渲染出来
  let cards = 0;
  for (let i = 0; i < 40; i++) {
    const r = await send('Runtime.evaluate', {
      expression: 'document.querySelectorAll(".card").length', returnByValue: true,
    });
    cards = r.result.value || 0;
    if (cards > 0) break;
    await sleep(500);
  }

  const probe = async () => {
    const r = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const tb = document.querySelector('.tabbar');
        const app = document.getElementById('app');
        const hd = document.getElementById('header');
        const cs = tb ? getComputedStyle(tb) : null;
        const rect = tb ? tb.getBoundingClientRect() : null;
        return {
          innerWidth: window.innerWidth,
          mq1024: window.matchMedia('(min-width: 1024px)').matches,
          tabbar: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) } : null,
          tabbarPos: cs ? cs.position : null,
          tabbarDir: cs ? cs.flexDirection : null,
          appMarginLeft: app ? getComputedStyle(app).marginLeft : null,
          appPaddingBottom: app ? getComputedStyle(app).paddingBottom : null,
          headerMarginLeft: hd ? getComputedStyle(hd).marginLeft : null,
          cards: document.querySelectorAll('.card').length,
        };
      })()`,
    });
    return r.result.value;
  };

  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  };

  const report = [];
  for (const w of widths) {
    // 只改视口，不刷新页面 —— 检验是否依赖 JS resize 监听
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(700);
    const info = await probe();
    const file = await shot(`w${w}`);
    report.push({ width: w, ...info, file });
    console.log(`宽 ${w}px ->`, JSON.stringify(info));
  }

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log('\n截图目录:', OUT);
  console.log('首页卡片数:', cards);
}

main()
  .catch((e) => { console.error('失败:', e.message); process.exitCode = 1; })
  .finally(() => { try { chrome.kill(); } catch (_) {} });
