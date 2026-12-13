/**
 * Stremio 插件 HTTP 客户端
 *
 * 遵循插件协议 v2（HTTP transport）：
 *   GET /manifest.json
 *   GET /catalog/{type}/{id}.json
 *   GET /catalog/{type}/{id}/{extraArgs}.json      extraArgs 形如 "search=foo&skip=100"
 *   GET /meta/{type}/{id}.json
 *   GET /stream/{type}/{videoID}.json
 *   GET /subtitles/{type}/{id}.json
 *
 * 所有请求走 CORS（插件端需返回 Access-Control-Allow-Origin）。
 */

/** 把用户输入的插件地址规整成 { base, manifestUrl } */
export function normalizeAddonUrl(input) {
  let url = String(input || '').trim();
  if (!url) throw new Error('插件地址不能为空');

  // 允许用户直接粘贴 manifest.json，或只粘到目录
  url = url.replace(/\/+$/, '');
  const manifestUrl = /\/manifest\.json$/i.test(url) ? url : `${url}/manifest.json`;
  const base = manifestUrl.replace(/\/manifest\.json$/i, '');

  return { base, manifestUrl };
}

/** 构造 extraArgs 片段：{"search":"大兔子"} -> "search=%E5%A4%A7%E5%8A%9F%E5%AD%90" */
export function encodeExtra(extra) {
  if (!extra) return '';
  const parts = [];
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      // 多值 extra：Stremio 约定用逗号连接
      if (!value.length) continue;
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value.join(','))}`);
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
    }
  }
  return parts.join('&');
}

export class AddonError extends Error {
  constructor(message, { status, url } = {}) {
    super(message);
    this.name = 'AddonError';
    this.status = status;
    this.url = url;
  }
}

export class AddonClient {
  /**
   * @param {string} addonUrl 插件地址（manifest.json 或其所在目录）
   */
  constructor(addonUrl) {
    const { base, manifestUrl } = normalizeAddonUrl(addonUrl);
    this.base = base;
    this.manifestUrl = manifestUrl;
    /** 用户配置项，来自 manifest.config */
    this.config = {};
    this._manifest = null;
    this._catalogCache = new Map();
  }

  /** 请求并缓存 manifest */
  async manifest({ reload = false } = {}) {
    if (this._manifest && !reload) return this._manifest;
    const data = await this._get(this.manifestUrl);
    this._manifest = data;
    // 读取用户配置默认值
    const cfg = {};
    for (const item of data.config || []) {
      cfg[item.key] = item.type === 'checkbox'
        ? item.default === 'checked'
        : (item.default ?? '');
    }
    this.config = cfg;
    return data;
  }

  /** 插件是否声明了某资源，以及它覆盖的 type */
  supports(resourceName, type) {
    const res = this._manifest?.resources;
    if (!res) return false;
    return res.some((r) => {
      if (typeof r === 'string') return r === resourceName;
      if (r.name !== resourceName) return false;
      if (!r.types || !type) return true;
      return r.types.includes(type);
    });
  }

  /** 取得某个 catalog 的条目 */
  async catalog(type, id, extra = null) {
    const extraStr = encodeExtra(extra);
    const path = extraStr
      ? `/catalog/${type}/${id}/${extraStr}.json`
      : `/catalog/${type}/${id}.json`;

    const key = path;
    if (!extraStr && this._catalogCache.has(key)) {
      return this._catalogCache.get(key);
    }

    const data = await this._get(this.base + path);
    const metas = data.metas || [];
    if (!extraStr) this._catalogCache.set(key, metas);
    return metas;
  }

  /**
   * 搜索。服务端搜索不可用时（静态插件常见 404）自动降级为客户端过滤。
   * @returns {Promise<{metas: Array, degraded: boolean}>}
   */
  async search(type, id, keyword, extra = {}) {
    const query = { ...extra, search: keyword };
    try {
      const metas = await this.catalog(type, id, query);
      if (metas.length) return { metas, degraded: false };
      // 服务端返回空：再试一次不带 search 的完整目录，做客户端过滤
      const all = await this.catalog(type, id, null);
      const kw = keyword.toLowerCase();
      const filtered = all.filter((m) => (m.name || '').toLowerCase().includes(kw));
      return { metas: filtered, degraded: true };
    } catch (err) {
      // 服务端搜索路径不存在（静态插件 404）→ 客户端过滤兜底
      const all = await this.catalog(type, id, null);
      const kw = String(keyword || '').toLowerCase();
      const filtered = all.filter((m) => (m.name || '').toLowerCase().includes(kw));
      return { metas: filtered, degraded: true };
    }
  }

  async meta(type, id) {
    const data = await this._get(this.base + `/meta/${type}/${id}.json`);
    return data.meta;
  }

  async stream(type, videoId) {
    const data = await this._get(this.base + `/stream/${type}/${videoId}.json`);
    return data.streams || [];
  }

  async subtitles(type, id) {
    try {
      const data = await this._get(this.base + `/subtitles/${type}/${id}.json`);
      return data.subtitles || [];
    } catch {
      return [];
    }
  }

  async _get(url) {
    let resp;
    try {
      resp = await fetch(url, { headers: { Accept: 'application/json' } });
    } catch (cause) {
      throw new AddonError(`网络请求失败：${url}`, { url });
    }
    if (!resp.ok) {
      throw new AddonError(`插件返回 ${resp.status}`, { status: resp.status, url });
    }
    try {
      return await resp.json();
    } catch {
      throw new AddonError('返回内容不是合法 JSON', { url });
    }
  }
}
