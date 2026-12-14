/**
 * 搜索索引 + 分页逻辑验证（不依赖网络，用本地构造的数据）
 *
 * 用法: node tools/verify_search_client.js
 */
import { AddonClient } from '../js/api.js';

let pass = 0;
let fail = 0;
function check(name, condition, detail = '') {
  if (condition) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

/* ---------- 构造一个假的静态插件站点 ---------- */
const CATALOG = {
  metas: [
    { id: 'jennyhow_3053', name: '看了又看1998', type: 'series', releaseInfo: '1998', poster: { url: 'http://x/1.jpg' } },
    { id: 'jennyhow_4155', name: '捉迷藏国语', type: 'series', releaseInfo: '2018', poster: { url: 'http://x/2.jpg' } },
    { id: 'jennyhow_4715', name: '终极面试2026', type: 'series', releaseInfo: '2026', poster: { url: 'http://x/3.jpg' } },
  ],
};

const SEARCH_INDEX = {
  catalogId: 'cat1',
  type: 'series',
  count: 3,
  ids: ['jennyhow_3053', 'jennyhow_4155', 'jennyhow_4715'],
  names: {
    '看了又看1998': ['jennyhow_3053'],
    '看了又看': ['jennyhow_3053'],
    '捉迷藏国语': ['jennyhow_4155'],
    '捉迷藏': ['jennyhow_4155'],
    '终极面试2026': ['jennyhow_4715'],
    '终极面试': ['jennyhow_4715'],
  },
  keywords: {
    '看了又看': ['jennyhow_3053'],
    '了又': ['jennyhow_3053'],
    '又看': ['jennyhow_3053'],
    'kyw': ['jennyhow_3053'],
    '捉迷藏': ['jennyhow_4155'],
    'zmc': ['jennyhow_4155'],
    '终极面试': ['jennyhow_4715'],
    'zjms': ['jennyhow_4715'],
    '张斗益': ['jennyhow_3053'],
  },
};

// 拦截 fetch
const routes = new Map();
routes.set('/manifest.json', { id: 'test.addon', version: '1.0.0', name: '测试', resources: ['catalog'], catalogs: [{ type: 'series', id: 'cat1', name: '测试目录' }] });
routes.set('/catalog/series/cat1.json', CATALOG);
routes.set('/catalog/series/cat1_search.json', SEARCH_INDEX);
// 服务端搜索路径故意不注册 → 模拟静态插件 404

global.fetch = async (url) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '');
  if (routes.has(path)) {
    return { ok: true, status: 200, json: async () => routes.get(path) };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

const client = new AddonClient('https://fake.test/manifest.json');

console.log('=== 1. 搜索索引文件可取 ===');
const idx = await client.searchIndex('series', 'cat1');
check('索引对象已加载', !!idx);
check('索引含 keywords', !!idx?.keywords && Object.keys(idx.keywords).length === 9);
check('索引含 names', !!idx?.names && Object.keys(idx.names).length === 6);
check('索引含 ids 数组', Array.isArray(idx?.ids) && idx.ids.length === 3);

console.log('\n=== 2. 精确片名搜索 ===');
let r = await client.search('series', 'cat1', '终极面试2026');
check('精确命中', r.metas.length === 1 && r.metas[0].id === 'jennyhow_4715', JSON.stringify(r.metas.map((m) => m.id)));
check('标记为本地降级', r.degraded === true);

r = await client.search('series', 'cat1', '终极面试');
check('去掉年份的片名命中', r.metas.length === 1 && r.metas[0].id === 'jennyhow_4715');

console.log('\n=== 3. 子串搜索 ===');
r = await client.search('series', 'cat1', '了又');
check('2字子串命中', r.metas.length === 1 && r.metas[0].id === 'jennyhow_3053', JSON.stringify(r.metas.map((m) => m.id)));

console.log('\n=== 4. 拼音首字母搜索 ===');
r = await client.search('series', 'cat1', 'zmc');
check('拼音首字母命中', r.metas.length === 1 && r.metas[0].id === 'jennyhow_4155', JSON.stringify(r.metas.map((m) => m.id)));

r = await client.search('series', 'cat1', 'zjms');
check('多字拼音命中', r.metas.length === 1 && r.metas[0].id === 'jennyhow_4715');

console.log('\n=== 5. 演员名搜索 ===');
r = await client.search('series', 'cat1', '张斗益');
check('演员名命中', r.metas.length === 1 && r.metas[0].id === 'jennyhow_3053');

console.log('\n=== 6. 无结果时降级为名称包含 ===');
r = await client.search('series', 'cat1', '不存在的片子xyz');
check('无结果返回空数组', r.metas.length === 0, JSON.stringify(r.metas.map((m) => m.id)));
check('仍然标记降级', r.degraded === true);

console.log('\n=== 7. 空关键词 ===');
r = await client.search('series', 'cat1', '');
check('空关键词返回空', r.metas.length === 0);

console.log('\n=== 8. 目录分页常量 ===');
const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8'));
check('PAGE_SIZE 定义为 20', /const PAGE_SIZE = 20;/.test(src));
check('首页用 slice(0, s.shown) 截断', /s\.metas\.slice\(0, s\.shown\)/.test(src));
check('存在加载更多按钮', /data-more=/.test(src));
check('搜索结果也分页', /state\.searchShown/.test(src));

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
console.log('='.repeat(50));
if (fail) process.exit(1);
