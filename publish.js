#!/usr/bin/env node
/**
 * 把网页壳子发布到 GitHub Pages（gh-pages 分支）。
 * 走 REST API，避免本机 git push 被网络拦截。
 * 用法：node publish.js
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const REPO = '17683813062/stremio-web-player';
const ROOT = __dirname;
const BRANCH = 'gh-pages';

function tokenFromGit() {
  try {
    const out = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8',
    });
    const m = out.match(/^password=(.+)$/m);
    return m ? m[1].trim() : null;
  } catch { return null; }
}
const TOKEN = tokenFromGit();
if (!TOKEN) { console.error('拿不到 GitHub Token'); process.exit(1); }

function api(method, endpoint, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const url = endpoint.startsWith('http') ? endpoint : `https://api.github.com${endpoint}`;
    const req = https.request(url, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
        'User-Agent': 'web-player-publisher',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      },
      timeout: 60000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = { raw: text }; }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(json);
        else reject(new Error(`${method} ${endpoint} -> ${res.statusCode}: ${text.slice(0, 300)}`));
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    if (data) req.write(data);
    req.end();
  });
}
const repoApi = (m, e, b) => api(m, `/repos/${REPO}${e}`, b);

function collect(dir, base = '') {
  const out = [];
  // 排除版本控制、依赖、发布脚本、本地服务日志；其余全部发布（含 js/runtime）
  const SKIP_DIR = new Set(['.git', 'node_modules', '.workbuddy', 'wide-shots']);
  const SKIP_FILE = new Set(['publish.js', 'server.log', 'seed.html']);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(entry.name) || SKIP_FILE.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...collect(full, rel));
    else out.push({ path: rel, full });
  }
  return out;
}

async function main() {
  const files = collect(ROOT);
  console.log(`收集 ${files.length} 个文件`);
  const entries = [];
  let done = 0;
  for (const f of files) {
    const content = fs.readFileSync(f.full).toString('base64');
    const blob = await repoApi('POST', '/git/blobs', { content, encoding: 'base64' });
    entries.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
    done++;
    if (done % 20 === 0 || done === files.length) console.log(`  blob ${done}/${files.length}`);
  }

  let baseTree = null, parent = null;
  try {
    const ref = await repoApi('GET', `/git/ref/heads/${BRANCH}`);
    parent = ref.object.sha;
    const commit = await repoApi('GET', `/git/commits/${parent}`);
    baseTree = commit.tree.sha;
  } catch { /* 首次发布 */ }

  const treeBody = { tree: entries };
  if (baseTree) treeBody.base_tree = baseTree;
  const tree = await repoApi('POST', '/git/trees', treeBody);
  const commitBody = {
    message: 'deploy: tab 改为真实页面、插件弹窗多行添加、续播记忆位置修复',
    tree: tree.sha,
  };
  if (parent) commitBody.parents = [parent];
  const commit = await repoApi('POST', '/git/commits', commitBody);

  try {
    await repoApi('PATCH', `/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: true });
  } catch {
    await repoApi('POST', '/git/refs', { ref: `refs/heads/${BRANCH}`, sha: commit.sha });
  }
  console.log(`已提交 ${BRANCH}: ${commit.sha.slice(0, 10)}`);
  console.log(`在线地址: https://17683813062.github.io/stremio-web-player/`);
}

main().catch((err) => { console.error('发布失败:', err.message); process.exit(1); });
