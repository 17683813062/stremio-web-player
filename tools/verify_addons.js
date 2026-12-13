/**
 * 插件管理 & 设置弹窗 验证脚本
 *
 * 覆盖：
 *   1. store 层：插件列表增删查、激活项、旧数据迁移、配置作用域隔离
 *   2. 静态结构：index.html 必须含关闭按钮 / 遮罩 / 切换器等元素
 *   3. CSS 层级：设置面板必须可被关闭（visibility 切换 + 遮罩点击）
 *
 * 用法: node tools/verify_addons.js
 */

/* ---------- localStorage mock（必须在 import store.js 之前注入） ---------- */
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => { mem.delete(k); },
  clear: () => { mem.clear(); },
};

const { readFileSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
const path = await import('node:path');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const store = await import('../js/store.js');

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

const A1 = 'https://example.com/a/manifest.json';
const A2 = 'https://example.com/b/manifest.json';
const A3 = 'https://example.com/c';

console.log('=== 1. 插件列表：添加 / 查询 ===');
store.addons.clear();
check('初始为空', store.addons.getAll().length === 0);

store.addons.upsert({ url: A1, name: '插件甲', version: '1.0.0' });
check('添加后长度为 1', store.addons.getAll().length === 1);
const id1 = store.addons.getAll()[0].id;
check('自动生成 id', !!id1, id1);
check('名称已保存', store.addons.get(id1).name === '插件甲');
check('版本已保存', store.addons.get(id1).version === '1.0.0');
check('addedAt 已写入', typeof store.addons.get(id1).addedAt === 'number');

store.addons.upsert({ url: A2, name: '插件乙', version: '2.1.0' });
check('添加第二个后长度为 2', store.addons.getAll().length === 2);

console.log('\n=== 2. 同一地址不重复添加 ===');
const before = store.addons.getAll().length;
store.addons.upsert({ url: A1, name: '插件甲改名', version: '1.1.0' });
check('长度未增加', store.addons.getAll().length === before);
check('名称已更新', store.addons.getAll().find((a) => a.url === A1).name === '插件甲改名');
check('id 保持稳定', store.addons.getAll().find((a) => a.url === A1).id === id1);

console.log('\n=== 3. 地址归一化匹配 ===');
check('末尾斜杠视为同一插件', !!store.addons.findByUrl('https://example.com/a/'));
check('不带 manifest.json 视为同一插件', !!store.addons.findByUrl('https://example.com/a'));
check('大小写不敏感', !!store.addons.findByUrl('https://EXAMPLE.com/A/manifest.json'));
check('不同地址不匹配', store.addons.findByUrl('https://other.com/x') === null);

console.log('\n=== 4. 删除插件 ===');
const id2 = store.addons.getAll().find((a) => a.url === A2).id;
store.addons.remove(id2);
check('删除后长度为 1', store.addons.getAll().length === 1);
check('被删项已不存在', store.addons.get(id2) === null);

console.log('\n=== 5. 激活项 ===');
store.activeAddon.set(id1);
check('可读取激活项', store.activeAddon.get() === id1);
store.activeAddon.set('');
check('可清空激活项', store.activeAddon.get() === '');

// 删除正在激活的插件 → 激活项应同步清空
store.activeAddon.set(id1);
store.addons.remove(id1);
check('删除激活插件后激活项被清空', store.activeAddon.get() === '');

console.log('\n=== 6. 配置按插件作用域隔离 ===');
store.addons.clear();
store.addons.upsert({ url: A1, name: '甲' });
store.addons.upsert({ url: A2, name: '乙' });
const p1 = store.addons.getAll().find((a) => a.url === A1).id;
const p2 = store.addons.getAll().find((a) => a.url === A2).id;

store.userConfig.set({ preferredQuality: '1080p' }, p1);
store.userConfig.set({ preferredQuality: '360p' }, p2);
check('甲的配置独立', store.userConfig.getOne('preferredQuality', '', p1) === '1080p');
check('乙的配置独立', store.userConfig.getOne('preferredQuality', '', p2) === '360p');
check('未设置时回退到 fallback', store.userConfig.getOne('missing', 'default', p1) === 'default');

// 作用域不存在时回退到全局配置
store.userConfig.set({ autoPlay: true });
check('作用域缺失时回退全局', store.userConfig.getOne('autoPlay', false, '不存在的插件') === true);
check('作用域存在时优先作用域', store.userConfig.getOne('preferredQuality', '', p1) === '1080p');

console.log('\n=== 7. 旧数据迁移 ===');
mem.clear();
mem.set('swp.addonUrl', JSON.stringify(A1));
check('迁移前列表为空', store.addons.getAll().length === 0);
const migrated = store.migrateLegacyAddon();
check('迁移后列表长度为 1', migrated.length === 1);
check('迁移后地址保留', migrated[0].url === A1);
check('迁移后激活项已设置', store.activeAddon.get() === migrated[0].id);
check('重复迁移不产生重复项', store.migrateLegacyAddon().length === 1);

console.log('\n=== 8. index.html 结构（弹窗可关闭性） ===');
const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
check('存在关闭按钮 settingsCloseBtn', /id="settingsCloseBtn"/.test(html));
check('存在遮罩层 settingsOverlay', /id="settingsOverlay"/.test(html));
check('存在插件列表容器 addonList', /id="addonList"/.test(html));
check('存在添加按钮 addonAddBtn', /id="addonAddBtn"/.test(html));
check('存在快速切换器 addonSwitchBtn', /id="addonSwitchBtn"/.test(html));
check('存在切换菜单 addonSwitchMenu', /id="addonSwitchMenu"/.test(html));
check('存在配置作用域标签 configScopeName', /id="configScopeName"/.test(html));
check('面板声明 role=dialog', /id="settingsPanel"[^>]*role="dialog"/.test(html));
check('面板声明 aria-modal', /aria-modal="true"/.test(html));

console.log('\n=== 9. CSS 层级与关闭能力 ===');
const css = readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
check('遮罩层有 show 状态类', /\.settings-overlay\.show/.test(css));
check('面板有 open 状态类', /\.settings-panel\.open/.test(css));
check('面板关闭时 visibility:hidden', /\.settings-panel\s*\{[^}]*visibility:\s*hidden/s.test(css));
check('面板打开时 visibility:visible', /\.settings-panel\.open\s*\{[^}]*visibility:\s*visible/s.test(css));
check('遮罩 z-index 低于面板', (() => {
  const o = css.match(/\.settings-overlay\s*\{[^}]*z-index:\s*(\d+)/s);
  const p = css.match(/\.settings-panel\s*\{[^}]*z-index:\s*(\d+)/s);
  return o && p && Number(o[1]) < Number(p[1]);
})());
check('存在 body 滚动锁定规则', /body\.no-scroll/.test(css));
check('切换菜单有 open 状态类', /\.switcher\.open \.switcher-menu/.test(css));

console.log('\n=== 10. app.js 交互绑定 ===');
const app = readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
check('绑定了关闭按钮点击', /settingsCloseBtn[\s\S]{0,200}addEventListener\('click'[\s\S]{0,80}closeSettings/.test(app));
check('绑定了遮罩点击关闭', /settingsOverlay[\s\S]{0,200}addEventListener\('click'[\s\S]{0,80}closeSettings/.test(app));
check('绑定了 ESC 关闭', /e\.key !== 'Escape'/.test(app) && /closeSettings\(\)/.test(app));
check('ESC 优先关闭设置面板', /settingsPanel\.classList\.contains\('open'\)[\s\S]{0,120}closeSettings/.test(app));
check('实现了 openSettings', /function openSettings\(\)/.test(app));
check('实现了 closeSettings', /function closeSettings\(\)/.test(app));
check('实现了 switchAddon', /function switchAddon\(/.test(app));
check('实现了 removeAddon', /function removeAddon\(/.test(app));
check('实现了 renderAddonList', /function renderAddonList\(/.test(app));
check('实现了 renderSwitcher', /function renderSwitcher\(/.test(app));
check('打开设置时渲染插件列表', /openSettings[\s\S]{0,300}renderAddonList/.test(app));
check('切换插件后重新连接', /switchAddon[\s\S]{0,400}connect\(item\.url/.test(app));
check('关闭遮罩时解锁滚动', /closeSettings[\s\S]{0,300}remove\('no-scroll'\)/.test(app));

console.log(`\n${'='.repeat(46)}`);
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
console.log('='.repeat(46));
process.exit(fail > 0 ? 1 : 0);
