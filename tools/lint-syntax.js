#!/usr/bin/env node
/**
 * 语法自检：把每个 .js 当作 ES Module 解析。
 *
 * 为什么不用 `node --check foo.js`：
 * 文件里有 import 语句时，node 会先按 CommonJS 解析失败、再按 ESM 重试，
 * 但重试阶段的语法错误会被吞掉 —— `node --check` 照样返回 0（假阳性）。
 * 实测踩过坑：模板字符串少一个 `}`，`node --check` 全绿，浏览器直接白屏。
 *
 * 用法: node tools/lint-syntax.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['js', 'tools'];
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swp-lint-'));

let failed = 0;
let checked = 0;

for (const dir of DIRS) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) continue;
  for (const name of fs.readdirSync(full)) {
    if (!name.endsWith('.js')) continue;
    const src = path.join(full, name);
    const tmp = path.join(tmpDir, `${dir}-${name.replace(/\.js$/, '')}.mjs`);
    fs.writeFileSync(tmp, fs.readFileSync(src, 'utf8'));
    checked++;
    try {
      execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
      console.log(`  ✓ ${dir}/${name}`);
    } catch (e) {
      failed++;
      const out = (e.stderr || Buffer.from('')).toString('utf8');
      console.log(`  ✗ ${dir}/${name}`);
      console.log(out.split('\n').slice(0, 8).map((l) => '      ' + l).join('\n'));
    }
  }
}

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log(`\n检查 ${checked} 个文件，${failed} 个有语法错误`);
process.exit(failed ? 1 : 0);
