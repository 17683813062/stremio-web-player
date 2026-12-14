/**
 * 宽屏 / 窄屏 多页面布局实测（CDP 驱动无头 Chrome）
 *
 * 用法: node tools/pages-check.js [宽度1,宽度2,...]
 * 输出: tools/wide-shots/*.png 与 report.json
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9334;
const BASE = process.env.APP_URL || 'http://127.0.0.1:7011';
const OUT = path.join(__dirname, '..', 'tools', 'wide-shots');
const widths = (process.argv[2] || '1440,480').split(',').map(Number);

const PAGES = [
  { name: 'home', hash: '#view=home' },
  { name: 'search', hash: '#view=search' },
  { name: 'plugins', hash: '#view=plugins' },
  { name: 'settings', hash: '#view=settings' },
  { name: 'detail', hash: '#view=detail&type=movie&id=demo_bbb' },
];

fs.mkdirSync(OUT, { recursive: true });

const profile = path.join(os.tmpdir(), 'wb-pages-' + Date.now());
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${BASE}/` });
  await sleep(1200);

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r.result.value;
  };

  // 直接在当前源注入插件配置（不依赖 seed.html），然后重载
  await evalJs(`(() => {
    const url = 'https://17683813062.github.io/movie-hub/demo/manifest.json';
    localStorage.setItem('swp.addons', JSON.stringify([{ id: 'org.example.staticmovie', url, name: '静态影视示例', version: '1.0.0', addedAt: Date.now() }]));
    localStorage.setItem('swp.activeAddon', JSON.stringify('org.example.staticmovie'));
    localStorage.setItem('swp.addonUrl', JSON.stringify(url));
  })()`);
  await send('Page.reload');
  await sleep(2500);
  // 等首页卡片
  for (let i = 0; i < 40; i++) {
    if ((await evalJs('document.querySelectorAll(".card").length')) > 0) break;
    await sleep(500);
  }

  const probe = () => evalJs(`(() => {
    const tb = document.querySelector('.tabbar');
    const cs = tb ? getComputedStyle(tb) : null;
    const r = tb ? tb.getBoundingClientRect() : null;
    const app = document.getElementById('app');
    const hd = document.getElementById('header');
    // 检测横向溢出
    const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
    return {
      w: window.innerWidth,
      mq: window.matchMedia('(min-width: 1024px)').matches,
      rail: cs ? cs.flexDirection : null,
      railBox: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
      appML: app ? getComputedStyle(app).marginLeft : null,
      appPB: app ? getComputedStyle(app).paddingBottom : null,
      hdML: hd ? getComputedStyle(hd).marginLeft : null,
      hdVisible: hd ? getComputedStyle(hd).display !== 'none' : null,
      overflowX: overflow,
      view: (location.hash || '').slice(1),
    };
  })()`);

  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(r.data, 'base64'));
  };

  const report = [];
  for (const w of widths) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    for (const p of PAGES) {
      await evalJs(`location.hash = ${JSON.stringify(p.hash)}`);
      await sleep(900);
      const info = await probe();
      report.push({ width: w, page: p.name, ...info });
      await shot(`${w}-${p.name}`);
      console.log(`${w}px ${p.name.padEnd(8)}`, JSON.stringify(info));

      // 插件页额外验证「添加插件」弹窗（多行输入表单）
      if (p.name === 'plugins') {
        await evalJs(`document.getElementById('addonAddBtn').click()`);
        await sleep(500);
        const modal = await evalJs(`(() => {
          const m = document.getElementById('addonModal');
          const t = document.getElementById('addonUrls');
          const cs = getComputedStyle(m);
          const r = m.getBoundingClientRect();
          return {
            open: m.classList.contains('open') || cs.display !== 'none',
            display: cs.display,
            ta: t ? t.tagName + ':' + (t.tagName === 'TEXTAREA' ? 'textarea' : 'input') : 'none',
            taRows: t && t.tagName === 'TEXTAREA' ? t.rows : null,
            box: { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x) },
          };
        })()`);
        report.push({ width: w, page: 'plugins-modal', ...modal });
        await shot(`${w}-plugins-modal`);
        console.log(`${w}px modal   `, JSON.stringify(modal));
        await evalJs(`document.getElementById('addonModalCancel').click()`);
        await sleep(300);
      }
    }
  }

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log('\n截图目录:', OUT);
}

main()
  .catch((e) => { console.error('失败:', e.message); process.exitCode = 1; })
  .finally(() => { try { chrome.kill(); } catch (_) {} });
