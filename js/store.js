/**
 * 本地持久化：观看进度、收藏、插件列表/当前插件、用户配置
 * 用 localStorage，全部带 try/catch（隐私模式下可能不可写）
 */

const KEYS = {
  addonUrl: 'swp.addonUrl',      // 当前插件地址（兼容旧版本）
  addons: 'swp.addons',          // 已添加的插件列表
  activeAddon: 'swp.activeAddon', // 当前激活插件的 id
  config: 'swp.config',
  progress: 'swp.progress',
  favorites: 'swp.favorites',
  recent: 'swp.recent',
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 忽略写入失败
  }
}

/* ---------- 插件地址 ---------- */
export const addonUrl = {
  get: () => read(KEYS.addonUrl, ''),
  set: (url) => write(KEYS.addonUrl, url),
};

/* ---------- 插件列表（多插件管理） ---------- */
/**
 * 每项结构：{ id, url, name, version, logo, addedAt }
 * id 用 manifest.id（若可得）否则用地址派生，保证同一插件不重复添加。
 */
export const addons = {
  getAll: () => read(KEYS.addons, []),

  /** 按 id 查找 */
  get: (id) => read(KEYS.addons, []).find((a) => a.id === id) || null,

  /** 按地址查找（忽略末尾斜杠 / manifest.json 后缀差异） */
  findByUrl: (url) => {
    const norm = (u) => String(u || '').trim().replace(/\/+$/, '').replace(/\/manifest\.json$/i, '').toLowerCase();
    const target = norm(url);
    return read(KEYS.addons, []).find((a) => norm(a.url) === target) || null;
  },

  /**
   * 添加或更新插件。
   * @param {{id?:string, url:string, name?:string, version?:string, logo?:string}} entry
   * @returns {Array} 更新后的完整列表
   */
  upsert: (entry) => {
    const list = read(KEYS.addons, []);
    const existing = addons.findByUrl(entry.url);
    if (existing) {
      const i = list.findIndex((a) => a.id === existing.id);
      if (i >= 0) {
        list[i] = {
          ...list[i],
          ...entry,
          id: existing.id,          // id 保持稳定
          addedAt: list[i].addedAt, // 添加时间保持
        };
      }
      write(KEYS.addons, list);
      return list;
    }
    const item = {
      id: entry.id || `addon_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      url: entry.url,
      name: entry.name || '未命名插件',
      version: entry.version || '',
      logo: entry.logo || '',
      addedAt: Date.now(),
    };
    list.push(item);
    write(KEYS.addons, list);
    return list;
  },

  /** 删除插件；若删掉的正是当前插件，同时清空当前激活项 */
  remove: (id) => {
    const list = read(KEYS.addons, []).filter((a) => a.id !== id);
    write(KEYS.addons, list);
    if (activeAddon.get() === id) {
      activeAddon.set('');
      write(KEYS.addonUrl, '');
    }
    return list;
  },

  /** 清空全部插件 */
  clear: () => {
    write(KEYS.addons, []);
    write(KEYS.activeAddon, '');
    write(KEYS.addonUrl, '');
  },
};

/* ---------- 当前激活插件 ---------- */
export const activeAddon = {
  get: () => read(KEYS.activeAddon, ''),
  set: (id) => write(KEYS.activeAddon, id),
};

/**
 * 旧版本兼容：把单一 swp.addonUrl 迁移成列表里的一项。
 * @returns {Array} 迁移后的插件列表
 */
export function migrateLegacyAddon() {
  const list = addons.getAll();
  if (list.length) return list;
  const legacy = addonUrl.get();
  if (!legacy) return list;
  const item = {
    id: `addon_${Date.now().toString(36)}`,
    url: legacy,
    name: '我的插件',
    version: '',
    logo: '',
    addedAt: Date.now(),
  };
  write(KEYS.addons, [item]);
  activeAddon.set(item.id);
  return [item];
}

/* ---------- 用户配置（对应 manifest.config） ---------- */
/**
 * 配置按插件作用域隔离：swp.config.<addonId>
 * 作用域不存在时回退到全局 swp.config（兼容旧版本数据）。
 */
export const userConfig = {
  keyOf: (scope) => (scope ? `${KEYS.config}.${scope}` : KEYS.config),

  get: (scope = '') => {
    if (scope) {
      const scoped = read(`${KEYS.config}.${scope}`, null);
      if (scoped) return scoped;
    }
    return read(KEYS.config, {});
  },

  set: (cfg, scope = '') => write(userConfig.keyOf(scope), cfg),

  getOne: (key, fallback, scope = '') => {
    const cfg = userConfig.get(scope);
    return key in cfg ? cfg[key] : fallback;
  },
};

/* ---------- 观看进度 ---------- */
/** key: `${type}:${id}` -> { currentTime, duration, updatedAt, videoId, title } */
export const progress = {
  getAll: () => read(KEYS.progress, {}),
  get: (type, id) => read(KEYS.progress, {})[`${type}:${id}`] || null,
  set: (type, id, data) => {
    const all = read(KEYS.progress, {});
    all[`${type}:${id}`] = { ...data, updatedAt: Date.now() };
    // 只保留最近 200 条
    const keys = Object.keys(all);
    if (keys.length > 200) {
      keys.sort((a, b) => (all[b].updatedAt || 0) - (all[a].updatedAt || 0));
      keys.slice(200).forEach((k) => delete all[k]);
    }
    write(KEYS.progress, all);
  },
  clear: (type, id) => {
    const all = read(KEYS.progress, {});
    delete all[`${type}:${id}`];
    write(KEYS.progress, all);
  },
};

/* ---------- 收藏 ---------- */
export const favorites = {
  getAll: () => read(KEYS.favorites, []),
  has: (type, id) => read(KEYS.favorites, []).some((f) => f.type === type && f.id === id),
  toggle: (meta) => {
    const list = read(KEYS.favorites, []);
    const idx = list.findIndex((f) => f.type === meta.type && f.id === meta.id);
    if (idx >= 0) {
      list.splice(idx, 1);
      write(KEYS.favorites, list);
      return false;
    }
    list.unshift({
      id: meta.id,
      type: meta.type,
      name: meta.name,
      poster: meta.poster,
      addedAt: Date.now(),
    });
    write(KEYS.favorites, list);
    return true;
  },
  remove: (type, id) => {
    const list = read(KEYS.favorites, []).filter((f) => !(f.type === type && f.id === id));
    write(KEYS.favorites, list);
  },
};

/* ---------- 最近浏览 ---------- */
export const recent = {
  getAll: () => read(KEYS.recent, []),
  push: (meta) => {
    const list = read(KEYS.recent, []).filter((m) => !(m.type === meta.type && m.id === meta.id));
    list.unshift({
      id: meta.id, type: meta.type, name: meta.name,
      poster: meta.poster, at: Date.now(),
    });
    write(KEYS.recent, list.slice(0, 30));
  },
};
