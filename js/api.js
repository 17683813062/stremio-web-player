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

    // 运行时插件：manifest 声明 x-runtime 时，把数据请求委托给「插件自带的适配器模块」。
    // 适配器代码随插件一起发布（x-runtime-url），壳子里不含任何插件代码，
    // 所以换任何插件都不需要改壳子。适配器需导出 createRuntime(manifest, base)。
    if (data && data['x-runtime']) {
      try {
        this._runtime = await this._loadRuntime(data);
      } catch (e) {
        console.warn('[addon] 运行时适配器加载失败:', e);
        throw new Error(`插件运行时加载失败：${e.message || e}`);
      }
    }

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

  /**
   * 动态加载插件自带的运行时适配器。
   * x-runtime-url 可以是绝对地址，也可以是相对插件目录的相对路径。
   * 跨源动态 import 要求对方返回 Access-Control-Allow-Origin，
   * GitHub Pages 托管的 .js 默认带 CORS *，可直接用。
   */
  async _loadRuntime(manifest) {
    const spec = manifest['x-runtime-url'];
    if (!spec) throw new Error('manifest 缺少 x-runtime-url');
    const url = /^https?:\/\//i.test(spec)
      ? spec
      : new URL(spec.replace(/^\/+/, ''), this.base + '/').href;

    const mod = await import(/* @vite-ignore */ url);
    const factory = mod.createRuntime || mod.default;
    if (typeof factory !== 'function') {
      throw new Error('运行时模块没有导出 createRuntime');
    }
    return factory(manifest, this.base);
  }

  /** 插件是否声明了某资源，以及它覆盖的 type */
  supports(resourceName, type) {
    const res = this._manifest?.resources;
    if (!res) return false;
    // 运行时插件不声明字幕资源，适配器返回空即可
    if (this._runtime && resourceName === 'subtitles') return false;
    return res.some((r) => {
      if (typeof r === 'string') return r === resourceName;
      if (r.name !== resourceName) return false;
      if (!r.types || !type) return true;
      return r.types.includes(type);
    });
  }

  /** 取得某个 catalog 的条目 */
  async catalog(type, id, extra = null) {
    if (this._runtime) return this._runtime.catalog(type, id, extra);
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
   * 取搜索索引（静态插件预生成的关键词→id 映射）。
   * 文件名约定：catalog/{type}/{id}_search.json
   * 不存在时返回 null，调用方降级为客户端过滤。
   */
  async searchIndex(type, id) {
    const key = `idx:${type}/${id}`;
    if (this._catalogCache.has(key)) return this._catalogCache.get(key);
    let idx = null;
    try {
      idx = await this._get(`${this.base}/catalog/${type}/${id}_search.json`);
    } catch {
      idx = null;
    }
    this._catalogCache.set(key, idx);
    return idx;
  }

  /**
   * 用搜索索引匹配关键词。
   * 匹配优先级：完全同名 > 索引关键词命中 > 名称子串包含
   */
  async searchByIndex(type, id, keyword) {
    const idx = await this.searchIndex(type, id);
    if (!idx) return null;

    const kw = String(keyword || '').trim();
    if (!kw) return [];
    const lower = kw.toLowerCase();

    // 1) 完全同名（含年份变体）
    const exact = idx.names?.[kw] || [];
    if (exact.length) return exact;

    // 2) 索引关键词命中
    const hit = idx.keywords?.[kw] || idx.keywords?.[lower] || [];
    if (hit.length) return hit;

    // 3) 名称子串包含（兜底）
    const all = await this.catalog(type, id, null);
    return all
      .filter((m) => String(m.name || '').toLowerCase().includes(lower))
      .map((m) => m.id);
  }

  /**
   * 搜索。三级降级：
   *   1) 服务端 search 参数（支持动态搜索的插件）
   *   2) 静态搜索索引（预生成关键词表，支持拼音首字母/演员/别名）
   *   3) 客户端名称过滤（最后的兜底）
   * @returns {Promise<{metas: Array, degraded: boolean}>}
   */
  async search(type, id, keyword, extra = {}) {
    const kwRaw = String(keyword || '').trim();
    if (!kwRaw) return { metas: [], degraded: true };
    if (this._runtime) {
      const metas = await this._runtime.search(type, id, keyword);
      return { metas, degraded: false };
    }

    const query = { ...extra, search: keyword };
    // 1) 服务端搜索
    try {
      const metas = await this.catalog(type, id, query);
      if (metas.length) return { metas, degraded: false };
    } catch { /* 静态插件无此路径，走索引 */ }

    // 2) 静态搜索索引
    try {
      const ids = await this.searchByIndex(type, id, keyword);
      if (ids && ids.length) {
        const all = await this.catalog(type, id, null);
        const byId = new Map(all.map((m) => [m.id, m]));
        const metas = ids.map((x) => byId.get(x)).filter(Boolean);
        if (metas.length) return { metas, degraded: true };
      }
    } catch { /* 索引不可用，走客户端过滤 */ }

    // 3) 客户端名称过滤
    const kw = String(keyword || '').trim().toLowerCase();
    if (!kw) return { metas: [], degraded: true };
    const all = await this.catalog(type, id, null);
    const filtered = all.filter((m) => (m.name || '').toLowerCase().includes(kw));
    return { metas: filtered, degraded: true };
  }

  async meta(type, id) {
    if (this._runtime) return this._runtime.meta(type, id);
    const data = await this._get(this.base + `/meta/${type}/${id}.json`);
    return data.meta;
  }

  async stream(type, videoId) {
    if (this._runtime) return this._runtime.stream(type, videoId);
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
