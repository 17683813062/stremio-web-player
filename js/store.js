/**
 * 本地持久化：观看进度、收藏、插件地址、用户配置
 * 用 localStorage，全部带 try/catch（隐私模式下可能不可写）
 */

const KEYS = {
  addonUrl: 'swp.addonUrl',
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

/* ---------- 用户配置（对应 manifest.config） ---------- */
export const userConfig = {
  get: () => read(KEYS.config, {}),
  set: (cfg) => write(KEYS.config, cfg),
  getOne: (key, fallback) => {
    const cfg = userConfig.get();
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
