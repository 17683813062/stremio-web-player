/**
 * juzitv87（橘子TV）运行时适配器
 *
 * 这个插件不走静态 JSON，而是在浏览器里实时调用站点 API：
 *   1. 复现前端签名（MD5 + appKey）
 *   2. 请求 API 域名（带 CORS *）
 *   3. 把站点数据转成 Stremio 的 catalog / meta / stream 格式
 *   4. 播放地址是 m3u8 直链，交给 hls.js 直连 CDN
 *
 * 因此：零后端服务器、不预先全量拉取、点哪集才解析哪集、剧集完整。
 *
 * 用法：manifest.json 里声明 "x-runtime": "juzitv87"，壳子的 AddonClient
 * 读到这个字段后会把 catalog/meta/stream 委托给本适配器。
 */

/* ==================== MD5（浏览器内实现，无外部依赖） ==================== */

const md5 = (function () {
  // 标准 MD5（Paul Johnston 实现，业界通用），支持 UTF-8 中文
  function safeAdd(x, y) {
    var lsw = (x & 0xffff) + (y & 0xffff);
    var msw = (x >> 16) + (y >> 16) + (lsw >> 16);
    return (msw << 16) | (lsw & 0xffff);
  }
  function rol(num, cnt) { return (num << cnt) | (num >>> (32 - cnt)); }
  function cmn(q, a, b, x, s, t) { return safeAdd(rol(safeAdd(safeAdd(a, q), safeAdd(x, t)), s), b); }
  function ff(a, b, c, d, x, s, t) { return cmn((b & c) | (~b & d), a, b, x, s, t); }
  function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & ~d), a, b, x, s, t); }
  function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
  function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | ~d), a, b, x, s, t); }
  function binlMD5(x, len) {
    x[len >> 5] |= 0x80 << (len % 32);
    x[(((len + 64) >>> 9) << 4) + 14] = len;
    var i, olda, oldb, oldc, oldd;
    var a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
    for (i = 0; i < x.length; i += 16) {
      olda = a; oldb = b; oldc = c; oldd = d;
      a = ff(a, b, c, d, x[i], 7, -680876936);
      d = ff(d, a, b, c, x[i + 1], 12, -389564586);
      c = ff(c, d, a, b, x[i + 2], 17, 606105819);
      b = ff(b, c, d, a, x[i + 3], 22, -1044525330);
      a = ff(a, b, c, d, x[i + 4], 7, -176418897);
      d = ff(d, a, b, c, x[i + 5], 12, 1200080426);
      c = ff(c, d, a, b, x[i + 6], 17, -1473231341);
      b = ff(b, c, d, a, x[i + 7], 22, -45705983);
      a = ff(a, b, c, d, x[i + 8], 7, 1770035416);
      d = ff(d, a, b, c, x[i + 9], 12, -1958414417);
      c = ff(c, d, a, b, x[i + 10], 17, -42063);
      b = ff(b, c, d, a, x[i + 11], 22, -1990404162);
      a = ff(a, b, c, d, x[i + 12], 7, 1804603682);
      d = ff(d, a, b, c, x[i + 13], 12, -40341101);
      c = ff(c, d, a, b, x[i + 14], 17, -1502002290);
      b = ff(b, c, d, a, x[i + 15], 22, 1236535329);
      a = gg(a, b, c, d, x[i + 1], 5, -165796510);
      d = gg(d, a, b, c, x[i + 6], 9, -1069501632);
      c = gg(c, d, a, b, x[i + 11], 14, 643717713);
      b = gg(b, c, d, a, x[i], 20, -373897302);
      a = gg(a, b, c, d, x[i + 5], 5, -701558691);
      d = gg(d, a, b, c, x[i + 10], 9, 38016083);
      c = gg(c, d, a, b, x[i + 15], 14, -660478335);
      b = gg(b, c, d, a, x[i + 4], 20, -405537848);
      a = gg(a, b, c, d, x[i + 9], 5, 568446438);
      d = gg(d, a, b, c, x[i + 14], 9, -1019803690);
      c = gg(c, d, a, b, x[i + 3], 14, -187363961);
      b = gg(b, c, d, a, x[i + 8], 20, 1163531501);
      a = gg(a, b, c, d, x[i + 13], 5, -1444681467);
      d = gg(d, a, b, c, x[i + 2], 9, -51403784);
      c = gg(c, d, a, b, x[i + 7], 14, 1735328473);
      b = gg(b, c, d, a, x[i + 12], 20, -1926607734);
      a = hh(a, b, c, d, x[i + 5], 4, -378558);
      d = hh(d, a, b, c, x[i + 8], 11, -2022574463);
      c = hh(c, d, a, b, x[i + 11], 16, 1839030562);
      b = hh(b, c, d, a, x[i + 14], 23, -35309556);
      a = hh(a, b, c, d, x[i + 1], 4, -1530992060);
      d = hh(d, a, b, c, x[i + 4], 11, 1272893353);
      c = hh(c, d, a, b, x[i + 7], 16, -155497632);
      b = hh(b, c, d, a, x[i + 10], 23, -1094730640);
      a = hh(a, b, c, d, x[i + 13], 4, 681279174);
      d = hh(d, a, b, c, x[i], 11, -358537222);
      c = hh(c, d, a, b, x[i + 3], 16, -722521979);
      b = hh(b, c, d, a, x[i + 6], 23, 76029189);
      a = hh(a, b, c, d, x[i + 9], 4, -640364487);
      d = hh(d, a, b, c, x[i + 12], 11, -421815835);
      c = hh(c, d, a, b, x[i + 15], 16, 530742520);
      b = hh(b, c, d, a, x[i + 2], 23, -995338651);
      a = ii(a, b, c, d, x[i], 6, -198630844);
      d = ii(d, a, b, c, x[i + 7], 10, 1126891415);
      c = ii(c, d, a, b, x[i + 14], 15, -1416354905);
      b = ii(b, c, d, a, x[i + 5], 21, -57434055);
      a = ii(a, b, c, d, x[i + 12], 6, 1700485571);
      d = ii(d, a, b, c, x[i + 3], 10, -1894986606);
      c = ii(c, d, a, b, x[i + 10], 15, -1051523);
      b = ii(b, c, d, a, x[i + 1], 21, -2054922799);
      a = ii(a, b, c, d, x[i + 8], 6, 1873313359);
      d = ii(d, a, b, c, x[i + 15], 10, -30611744);
      c = ii(c, d, a, b, x[i + 6], 15, -1560198380);
      b = ii(b, c, d, a, x[i + 13], 21, 1309151649);
      a = ii(a, b, c, d, x[i + 4], 6, -145523070);
      d = ii(d, a, b, c, x[i + 11], 10, -1120210379);
      c = ii(c, d, a, b, x[i + 2], 15, 718787259);
      b = ii(b, c, d, a, x[i + 9], 21, -343485551);
      a = safeAdd(a, olda); b = safeAdd(b, oldb);
      c = safeAdd(c, oldc); d = safeAdd(d, oldd);
    }
    return [a, b, c, d];
  }
  function rstr2binl(input) {
    var output = [];
    output[(input.length >> 2) - 1] = undefined;
    for (var i = 0; i < output.length; i++) output[i] = 0;
    for (i = 0; i < input.length * 8; i += 8) {
      output[i >> 5] |= (input.charCodeAt(i / 8) & 0xff) << (i % 32);
    }
    return output;
  }
  function binl2hex(input) {
    var hex = '0123456789abcdef', output = '', i, j, x;
    for (i = 0; i < input.length; i++) {
      x = input[i];
      for (j = 0; j < 4; j++) {
        var byte = (x >>> (j * 8)) & 0xff;
        output += hex.charAt((byte >> 4) & 0x0f) + hex.charAt(byte & 0x0f);
      }
    }
    return output;
  }
  return function (s) {
    s = unescape(encodeURIComponent(s));
    var bin = rstr2binl(s);
    return binl2hex(binlMD5(bin, s.length * 8));
  };
})();

/* ==================== 常量（从站点前端提取） ==================== */

const APP_ID = '15cc01489b534ee094d66d414af56d71';
const APP_KEY = 'e0b78b9cf2134973b46ff156cd7bd707';
const VERSION = '1.0.0.85';
const REQ_DOMAIN = 'juzitv87.app';
const CUS = 'aabbcc';

// API 域名池（站点通过 /js/baseUrlList.js 轮换下发；这里内置一份，运行时可刷新）
const DEFAULT_API_DOMAINS = [
  'https://yz260324.bzy42ezt.com',
  'https://yz250907.zazy3mc5.com',
  'https://yz250907.7k5jb8t9.com',
  'https://yz250907.3nyk7h9o.com',
  'https://yz250907.jba2yo1c.com',
  'https://yz250907.hzkeka49.com',
  'https://yzy0916.q8nsderug.com',
  'https://yz1018.o5r52at9v.com',
  'https://yz1018.tgs2hl4ut.com',
  'https://yz1018.goi6lhmry.com',
  'https://yz1018.6vh3qyu9x.com',
];
const DOMAIN_LIST_URL = 'https://juzitv87.app/js/baseUrlList.js';

function randomStr(n, chars) {
  let s = '';
  for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
const randId = () => randomStr(32, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
function getUdid() {
  let v = null;
  try { v = localStorage.getItem('jztv_udid'); } catch (_) { /* ignore */ }
  if (!v) {
    v = randomStr(8, 'abcdef0123456789') + '-' + Date.now().toString(16);
    try { localStorage.setItem('jztv_udid', v); } catch (_) { /* ignore */ }
  }
  return v;
}

/* ==================== 适配器 ==================== */

export class Juzitv87Runtime {
  constructor(manifest, base) {
    this.manifest = manifest;
    this.base = base;
    this.domains = DEFAULT_API_DOMAINS.slice();
    this.domainIndex = 0;
    this.detailCache = new Map();   // vodId -> detail data
    this.catalogCache = new Map();  // path -> metas
  }

  async _refreshDomains() {
    try {
      // 该文件无 CORS 头，用 <script> JSONP 方式加载（全局变量 baseApiList）
      await new Promise((resolve) => {
        const old = window.baseApiList;
        const s = document.createElement('script');
        s.src = DOMAIN_LIST_URL + '?t=' + Date.now();
        s.onload = () => {
          if (Array.isArray(window.baseApiList) && window.baseApiList.length) {
            this.domains = window.baseApiList.slice();
            this.domainIndex = 0;
          } else {
            window.baseApiList = old;
          }
          s.remove();
          resolve();
        };
        s.onerror = () => { s.remove(); resolve(); };
        document.head.appendChild(s);
      });
    } catch (_) { /* 用内置域名池 */ }
  }

  _sign(params) {
    const p = { ...params };
    const base = {
      appId: APP_ID,
      reqDomain: REQ_DOMAIN,
      deviceInfo: 'Android',
      version: VERSION,
      requestId: randId(),
      cus1tom: CUS,
      udid: getUdid(),
      ...p,
    };
    // 与站点 forMatData 一致：按 key 排序，空值跳过，最后拼 appKey 取 MD5
    const keys = Object.keys(base).sort();
    let raw = '';
    for (const k of keys) {
      if (base[k] === '' || base[k] === undefined || base[k] === null) continue;
      raw += k + '=' + base[k] + '&';
    }
    raw += 'appKey=' + APP_KEY;
    base.sign = md5(raw);
    return base;
  }

  async _post(path, params = {}) {
    let lastErr;
    // 依次尝试域名池，失败/被拦时轮换
    for (let attempt = 0; attempt < Math.min(this.domains.length, 4); attempt++) {
      const domain = this.domains[this.domainIndex % this.domains.length];
      try {
        const body = this._sign(params);
        const resp = await fetch(domain + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json;charset=UTF-8' },
          body: JSON.stringify(body),
        });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        if (data && data.result === true) return data.data;
        throw new Error(data && data.msg ? data.msg : '接口返回失败');
      } catch (err) {
        lastErr = err;
        this.domainIndex = (this.domainIndex + 1) % this.domains.length;
      }
    }
    throw lastErr || new Error('所有 API 域名均不可用');
  }

  /* ---------- 频道映射 ---------- */

  _catalogDef(id) {
    const cat = (this.manifest.catalogs || []).find((c) => c.id === id);
    return cat || null;
  }

  _toMeta(item, type) {
    return {
      id: 'juzitv87_' + item.vodId,
      type,
      name: item.vodName || '',
      poster: item.coverImg || '',
      description: item.intro || item.remark || '',
      releaseInfo: item.year ? String(item.year) : (item.flags || ''),
      country: item.areaName || '',
      genres: (item.tagList || []).slice(0, 4),
      imdbRating: item.score || '',
    };
  }

  /* ---------- catalog ---------- */

  async catalog(type, id, extra) {
    const search = extra && extra.search;
    if (search) {
      const metas = await this.search(type, id, search);
      return metas;
    }

    const key = type + '/' + id;
    if (this.catalogCache.has(key)) return this.catalogCache.get(key);

    const def = this._catalogDef(id);
    const parentId = def && def.xParentChannel;
    const childId = def && def.xChildChannel;

    let items = [];
    if (parentId) {
      const data = await this._post('/v2/api/channel/getVodList', {
        childChannelId: childId || 0,
        parentChannelId: parentId,
        nextCount: 60,
        nextVal: '',
      });
      items = (data && data.items) || [];
    } else {
      // 频道首页用 home/body，按专题聚合
      const data = await this._post('/v2/api/home/body', {});
      const seen = new Set();
      for (const topic of (data && data.vodTopicList) || []) {
        for (const it of (topic.vodList || [])) {
          if (seen.has(it.vodId)) continue;
          seen.add(it.vodId);
          items.push(it);
          if (items.length >= 120) break;
        }
        if (items.length >= 120) break;
      }
    }

    const metas = items.map((it) => this._toMeta(it, type));
    this.catalogCache.set(key, metas);
    return metas;
  }

  async search(type, id, keyword) {
    const kw = String(keyword || '').trim();
    if (!kw) return [];
    try {
      const data = await this._post('/v1/api/search/queryNow', {
        queryValue: kw,
        nextCount: 40,
        nextVal: '',
      });
      const items = (data && data.items) || [];
      if (items.length) return items.map((it) => this._toMeta(it, type));
    } catch (_) { /* 搜索接口偶发失败，降级本地过滤 */ }
    const all = await this.catalog(type, id, null);
    const lower = kw.toLowerCase();
    return all.filter((m) => (m.name || '').toLowerCase().includes(lower));
  }

  /* ---------- meta ---------- */

  async _detail(vodId) {
    const k = String(vodId);
    if (this.detailCache.has(k)) return this.detailCache.get(k);
    const data = await this._post('/v2/api/vodInfo/index', { vodId: Number(vodId) });
    this.detailCache.set(k, data);
    return data;
  }

  async meta(type, id) {
    const vodId = String(id).replace(/^juzitv87_/, '').split('_')[0];
    const d = await this._detail(vodId);
    const videos = [];
    const players = d.playerList || [];
    const main = players.slice().sort((a, b) => (b.totalEpCount || 0) - (a.totalEpCount || 0))[0];

    if (main && main.epList && main.epList.length > 1) {
      for (const ep of main.epList) {
        videos.push({
          id: 'juzitv87_' + vodId + '_e' + ep.epId,
          title: ep.epName || '第' + (videos.length + 1) + '集',
          season: 1,
          episode: videos.length + 1,
        });
      }
    }

    return {
      id: String(id),
      type,
      name: d.vodName || '',
      poster: d.coverImg || '',
      background: d.coverImg || '',
      description: d.intro || '',
      releaseInfo: d.year ? String(d.year) : (d.areaName || ''),
      country: d.areaName || '',
      genres: (d.tagList || []).slice(0, 5),
      imdbRating: d.score || '',
      videos,
      // 保存线路信息给 stream 用（不参与渲染）
      _players: players.map((p) => ({
        kind: p.vodPlayerKind,
        name: p.playerName,
        total: p.totalEpCount,
      })),
    };
  }

  /* ---------- stream ---------- */

  async stream(type, videoId) {
    const m = String(videoId).match(/^juzitv87_(\d+)(?:_e(\d+))?$/);
    if (!m) return [];
    const vodId = m[1];
    const epId = m[2] ? Number(m[2]) : null;
    const d = await this._detail(vodId);

    // 电影：详情里每个线路自带 checkM3u8，直接用
    if (!epId) {
      const streams = [];
      for (const p of (d.playerList || [])) {
        if (p.checkM3u8) {
          streams.push({
            title: (p.playerName || '线路') + (p.remark ? ' · ' + p.remark : ''),
            url: p.checkM3u8,
            type: 'hls',
            behaviorHints: { notWebReady: false },
          });
        }
      }
      return streams;
    }

    // 剧集：按 epId + vodResolution 实时取每一集
    const candidates = [1, 2, 3];
    const streams = [];
    for (const kind of candidates) {
      try {
        const data = await this._post('/v2/api/vodInfo/playUrl', {
          epId,
          vodResolution: kind,
        });
        if (data && data.playUrl) {
          streams.push({
            title: '线路' + kind + (kind === 1 ? ' · 流畅' : ' · 高清'),
            url: data.playUrl,
            type: 'hls',
            behaviorHints: { notWebReady: false },
          });
        }
      } catch (_) { /* 该清晰度不可用，跳过 */ }
    }

    // 兜底：详情里带 checkM3u8 的线路（可能只是某个集）
    if (!streams.length) {
      for (const p of (d.playerList || [])) {
        if (p.checkM3u8) {
          streams.push({ title: p.playerName || '线路', url: p.checkM3u8, type: 'hls' });
        }
      }
    }
    return streams;
  }

  async subtitles() { return []; }
}

/** 供 AddonClient 识别：manifest 里带 x-runtime==="juzitv87" 就用本适配器 */
export function matchRuntime(manifest) {
  return manifest && manifest['x-runtime'] === 'juzitv87' ? Juzitv87Runtime : null;
}
