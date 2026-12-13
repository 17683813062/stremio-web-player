/**
 * 端到端逻辑验证：用 Node 模拟浏览器调用插件 API，
 * 验证 api.js 的 URL 构造、搜索降级、stream/meta/subtitles 解析是否正确。
 *
 * 用法: node tools/verify_client.js [插件地址]
 */
import { AddonClient, normalizeAddonUrl, encodeExtra } from '../js/api.js';

const ADDON = process.argv[2] || 'https://17683813062.github.io/stremio-addon/manifest.json';

let pass = 0;
let fail = 0;

function check(name, condition, detail = '') {
  if (condition) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`);
  }
}

console.log('=== 1. URL 规整 ===');
check('带 manifest.json 结尾', normalizeAddonUrl('https://x.com/a/manifest.json').base === 'https://x.com/a');
check('不带 manifest.json', normalizeAddonUrl('https://x.com/a').manifestUrl === 'https://x.com/a/manifest.json');
check('去掉尾部斜杠', normalizeAddonUrl('https://x.com/a/').base === 'https://x.com/a');
check('末尾斜杠+manifest', normalizeAddonUrl('https://x.com/a//').manifestUrl.endsWith('/manifest.json'));

console.log('\n=== 2. extra 参数编码 ===');
check('中文搜索被编码', encodeExtra({ search: '大兔子' }) === 'search=%E5%A4%A7%E5%85%94%E5%AD%90');
check('编码可正确还原', decodeURIComponent(encodeExtra({ search: '大兔子' }).split('=')[1]) === '大兔子');
check('多值用逗号连接', encodeExtra({ genre: ['动画', '剧情'] }) === 'genre=%E5%8A%A8%E7%94%BB%2C%E5%89%A7%E6%83%85');
check('空值被跳过', encodeExtra({ search: '', skip: 0 }) === 'skip=0');
check('多参数用 & 连接', encodeExtra({ search: 'a', skip: 20 }) === 'search=a&skip=20');

console.log('\n=== 3. 连接插件并读取 manifest ===');
const client = new AddonClient(ADDON);
let manifest;
try {
  manifest = await client.manifest();
  check('manifest 可读取', !!manifest.id, manifest.id);
  check('包含 catalog 资源', client.supports('catalog'));
  check('包含 meta 资源', client.supports('meta', 'movie'), '详情页依赖此项');
  check('包含 stream 资源', client.supports('stream', 'movie'));
  check('包含 subtitles 资源', client.supports('subtitles', 'movie'));
} catch (e) {
  console.log('  ✗ manifest 请求失败:', e.message);
  process.exit(1);
}

console.log('\n=== 4. 目录读取 ===');
let movies = [];
let series = [];
try {
  movies = await client.catalog('movie', 'demo-movies');
  check('电影目录非空', movies.length > 0, `${movies.length} 条`);
  check('条目含 id/name/poster', movies.every((m) => m.id && m.name && m.poster));
  series = await client.catalog('series', 'demo-series');
  check('剧集目录非空', series.length > 0, `${series.length} 条`);
} catch (e) {
  check('目录读取', false, e.message);
}

console.log('\n=== 5. 搜索降级（静态插件服务端搜索 404）===');
try {
  const r = await client.search('movie', 'demo-movies', '大兔子');
  check('搜索有结果', r.metas.length > 0, `${r.metas.length} 条`);
  check('已标记为降级模式', r.degraded === true);
  check('结果匹配关键词', r.metas.every((m) => m.name.includes('大兔子')));
  const r2 = await client.search('movie', 'demo-movies', '不存在的片名xyz');
  check('无结果时返回空数组', r2.metas.length === 0);
} catch (e) {
  check('搜索', false, e.message);
}

console.log('\n=== 6. 详情页数据 ===');
try {
  const meta = await client.meta('movie', 'demo_bbb');
  check('meta 有 name', !!meta.name, meta.name);
  check('meta 有 description', !!meta.description);
  check('meta 有 poster', !!meta.poster);
  const smeta = await client.meta('series', 'demo_series1');
  check('剧集 meta 有 videos 数组', Array.isArray(smeta.videos) && smeta.videos.length === 3,
    `${smeta.videos?.length} 集`);
  check('剧集 video 有 season/episode', smeta.videos.every((v) => v.season && v.episode));
} catch (e) {
  check('meta', false, e.message);
}

console.log('\n=== 7. 播放源 ===');
try {
  const streams = await client.stream('movie', 'demo_bbb');
  check('播放源非空', streams.length > 0, `${streams.length} 个`);
  check('每个源都有 url 或其它标识', streams.every((s) => s.url || s.ytId || s.externalUrl || s.infoHash));
  check('含多画质', new Set(streams.map((s) => s.name)).size >= 2, streams.map((s) => s.name).join('/'));
  const epStreams = await client.stream('series', 'demo_series1_s1e1');
  check('剧集单集有播放源', epStreams.length > 0);
} catch (e) {
  check('stream', false, e.message);
}

console.log('\n=== 8. 字幕 ===');
try {
  const subs = await client.subtitles('movie', 'demo_bbb');
  check('字幕非空', subs.length > 0, `${subs.length} 条`);
  check('字幕含 url/lang', subs.every((s) => s.url && s.lang));
  // 验证 SRT 可下载且能被转换
  const resp = await fetch(subs[0].url);
  const text = await resp.text();
  check('字幕文件可下载', resp.ok && text.includes('-->'), `${text.length} 字节`);
  check('是 SRT 格式', /^\s*\d+\s*\r?\n/.test(text));
} catch (e) {
  check('字幕', false, e.message);
}

console.log('\n=== 9. 视频源可达性 ===');
try {
  const streams = await client.stream('movie', 'demo_bbb');
  const url = streams[0].url;
  const resp = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-1023' } });
  check('视频源返回 206/200', resp.status === 206 || resp.status === 200, `status=${resp.status}`);
  check('Content-Type 为视频', (resp.headers.get('content-type') || '').includes('video'), resp.headers.get('content-type'));
} catch (e) {
  check('视频源', false, e.message);
}

console.log(`\n${'='.repeat(46)}`);
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
console.log('='.repeat(46));
process.exit(fail > 0 ? 1 : 0);
