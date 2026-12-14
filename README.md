# 影视中心 · Stremio 网页壳子

用网页界面浏览并播放 Stremio 插件提供的内容。**不绑定任何特定插件**——在「插件」页填入任意插件的 `manifest.json` 地址即可切换，壳子不内置任何示例插件。

## 〇、在线地址

### 壳子本身

| 用途 | 地址 |
|---|---|
| GitHub Pages 版 | `https://17683813062.github.io/stremio-web-player/` |
| WorkBuddy 托管版 | `https://stremio-web-player.app.workbuddy.host/?sharecode=DOORFB77YV` |
| 壳子仓库 | `https://github.com/17683813062/stremio-web-player` |

### 可直接添加的插件

所有影视插件已合并到同一个仓库 `movie-hub`，统一从下面地址安装：

| 插件 | manifest.json 地址 | 说明 |
|---|---|---|
| **橘子TV · 实时影视** | `https://17683813062.github.io/movie-hub/juzitv87/manifest.json` | 零后端、**运行时获取**、点哪集才解析哪集、剧集完整、直连 CDN ⭐ |
| **韩小圈影视** | `https://17683813062.github.io/movie-hub/jennyhow/manifest.json` | 韩剧/电影/综艺/动漫，离线有限预生成 + 播放直连 CDN，零后端 |
| 静态插件示例 | `https://17683813062.github.io/movie-hub/demo/manifest.json` | 教学用的演示数据 |

> 旧地址 `https://17683813062.github.io/jennyhow-addon/manifest.json` 与
> `https://17683813062.github.io/stremio-addon/manifest.json` 仍可用，但推荐用上表的统一地址。

添加方式：底部（宽屏为左侧）Tab 栏 → **插件** → 右上角「添加插件」→
在弹窗里粘贴 `manifest.json` 地址（**每行一个，可一次贴多个**）→ 添加。
添加后在列表里点击条目即可切换，支持同时添加多个插件。

> 壳子不再内置任何示例插件，插件完全由你自己添加。

**关于「运行时插件」**：橘子TV 这类插件需要一段浏览器内的适配器（算签名、直连站点 API）。
现在这段适配器**随插件一起发布**——插件的 `manifest.json` 里声明：

```json
"x-runtime": "juzitv87",
"x-runtime-url": "runtime.js"
```

壳子读到 `x-runtime-url` 后会用 `import()` 动态加载那个地址，
所以**壳子本身不含任何插件代码**，换任何插件都不用改壳子。
（动态 `import()` 要求对方返回 `Access-Control-Allow-Origin`，GitHub Pages 默认就带 `*`，所以开箱可用。）
标准 Stremio 客户端不认 `x-runtime`，只能用另外两个静态插件。

## 一、它是怎么工作的

浏览器直接调用插件的 HTTP 接口，不需要后端代理：

```
网页壳子 (浏览器)
   │
   ├─ GET {插件}/manifest.json              → 读取能力清单
   ├─ GET {插件}/catalog/{type}/{id}.json    → 首页目录
   ├─ GET {插件}/meta/{type}/{id}.json       → 详情页（简介、集数）
   ├─ GET {插件}/stream/{type}/{vid}.json    → 播放源列表
   └─ GET {插件}/subtitles/{type}/{id}.json  → 字幕
```

静态插件（demo / jennyhow）走上面的纯 JSON 请求。
橘子TV 则走**运行时适配器**：manifest 里带 `x-runtime` + `x-runtime-url`，
壳子检测到后用动态 `import()` 加载插件自带的适配器模块，
在浏览器内计算 MD5 签名、直连站点 API 实时取数据，播放地址直接交给 hls.js 拉 CDN。
整个过程没有自建服务器，也不需要全量拉取。

关键前提：**插件必须返回 `Access-Control-Allow-Origin` 头**，否则浏览器会拦截跨域请求。
好消息是 GitHub Pages 对 `.json` 文件默认就返回 `Access-Control-Allow-Origin: *`，
所以托管在 GitHub Pages 上的插件（含 `jennyhow-addon`）开箱即用，无需任何额外配置。

## 二、功能

| 功能 | 说明 |
|---|---|
| 首页目录 | 按 manifest 里的 `catalogs` 自动生成区块，支持多目录 |
| 详情页 | 简介、类型标签、演职员、剧集选集列表 |
| 播放 | 播放源可手动切换，按画质自动排序 |
| 字幕 | 自动识别 SRT/VTT，SRT 实时转 VTT，中英文切换 |
| 多画质 | 从播放源名称自动识别 2160p/1080p/720p 等标签 |
| 续播 | 记录播放位置，首页显示"继续观看"；**从「继续观看」进入会直接跳到上次位置** |
| 收藏 | 本地收藏夹 |
| 搜索 | 优先服务端搜索，静态插件自动降级为本地过滤 |
| 配置 | 自动渲染 manifest 声明的 `config` 项 |
| 换插件 | 「插件」页点条目即可切换任意插件 |
| **Tab 栏** | iOS **液态玻璃**风格：悬浮圆角玻璃条 + 一排**圆形磨砂透镜**（自带 backdrop blur 折射），选中项是**被染上强调色的那颗透镜**，不做任何位移 |
| **插件弹窗添加** | 「添加插件」弹窗 + 多行文本框，一行一个地址，支持批量添加 |
| **顶部轮播图** | 首页顶部多图轮播：自动播放、左右按钮、指示点、触摸滑动；只有竖版封面时自动降级为「模糊底图 + 竖版海报」，**手机端同样显示竖版封面**（缩小后靠右，文字区收窄） |
| **骨架屏** | 首页加载目录时显示骨架卡片 + 旋转加载图标，骨架动效为**透明度呼吸**（不做背景位移） |
| **封面懒加载** | 列表封面 `loading="lazy" + decoding="async"`，到位后淡入，未到位时是骨架占位 |
| **封面按需下载** | 首页一次会渲染上百张封面，改用 `data-src` + `IntersectionObserver`：**只有滚动到视口附近的卡片才开始下载**，配合 `preconnect` 预热 CDN，首屏不再被上百张图堵住 |
| **目录增量渲染** | 每个目录数据到位就单独渲染一行，**已有行的 DOM 原样保留**（不会因为别的目录先回来就把正在下载的封面打断重来） |
| **滚动归位** | 进入详情 / 播放页自动回到顶部（hash 路由不会自动滚动） |
| **宽屏适配** | 屏幕 ≥640px 时 Tab 栏自动移到左侧竖排（纯 CSS `@media`，随窗口实时切换，无需刷新）；≥1024px 用完整尺寸侧栏 |
| **沉浸详情** | 影视详情页隐藏顶栏，改为左上角玻璃悬浮返回键 |
| **选集排序** | 详情页与播放页选集均支持正序 / 倒序一键切换（偏好本地持久保存） |
| **详情页背景** | 详情页**不用封面图做背景**，改成固定深色渐变 + 一点点强调色光晕 |
| **详情返回** | 详情页左上角返回键回到**来源列表**（首页 / 搜索结果），不会再退回播放页 |
| **列表无角标** | 影视列表不再有长按/悬停出现的 ▶ 播放角标；触摸设备上卡片也不会粘住 hover 抬升 |
| **禁止缩放** | `viewport` 加 `user-scalable=no` + `maximum-scale=1`，并用 `touch-action: pan-y` 掐掉双指缩放（iOS Safari 会忽略 user-scalable，见「已知限制」） |
| **捏合调列数** | 影视列表上**双指捏合**可实时改变每行显示数量（2~6 列）；只在本次会话生效，**不写 localStorage**，转屏/改窗口后自动恢复自适应 |
| **顶栏精简** | 顶部去掉蓝色播放图标，只留返回键和站名 |
| **沉浸播放** | 详情页和播放页都**隐藏底部 Tab 栏**，内容不被导航条压住；回首页自动恢复 |
| **零内置插件** | 壳子里没有任何插件代码、没有默认插件地址；首次打开只有「添加插件」引导 |

### 宽屏是怎么做的

**不靠 JS 监听 resize**，全部交给 CSS 媒体查询，浏览器原生实时响应：

```css
/* 默认：底部悬浮的玻璃条（左右留 14px，离底 12px） */
.tabbar {
  position: fixed; left: 14px; right: 14px;
  bottom: calc(12px + env(safe-area-inset-bottom, 0px));
  height: 68px; padding: 10px; gap: 8px;
  border-radius: 34px;
  background: rgba(26, 32, 52, .46);                 /* 深色玻璃，不是白雾 */
  backdrop-filter: blur(28px) saturate(190%) brightness(.92);
  border: 1px solid rgba(146, 176, 255, .26);        /* 淡蓝描边 */
  box-shadow:
    0 16px 40px rgba(0,0,0,.55),
    0 0 26px rgba(86,124,255,.16),                   /* 淡蓝外发光 */
    inset 0 1px 0 rgba(255,255,255,.22);
}

/* ≥640px：变成左侧竖排栏，主内容整体右移让位（手机横屏 667~932px 也能触发） */
@media (min-width: 640px) {
  .tabbar { left: 0; right: auto; top: 0; bottom: 0; width: var(--side-w); flex-direction: column; border-radius: 0 26px 26px 0; }
  #header, #app { margin-left: var(--side-w); }
}

/* ≥1024px：侧栏用完整尺寸（84px / 透镜 52px） */
@media (min-width: 1024px) { :root { --side-w: 84px; --side-item-h: 52px; } }

/* 详情页 / 播放页：收起 Tab 栏（宽屏是往左滑出去） */
body.hide-tabbar .tabbar { opacity: 0; pointer-events: none; transform: translateY(150%); }
@media (min-width: 640px) { body.hide-tabbar .tabbar { transform: translateX(-120%); } }
```

矮视口（手机横屏，高度 ≤460px）还会再压缩一档：横幅 240px、隐藏简介、tab 高 44px。

### Tab 栏的「鱼透感」是怎么做的

每颗 tab 是**圆形磨砂透镜**：自己带一层 `backdrop-filter`，叠上镜面高光、边缘折射和厚度投影：

```css
.tab-item {
  width: 48px; height: 48px; border-radius: 50%;
  background: rgba(150, 168, 210, .12);
  backdrop-filter: blur(10px) saturate(170%) brightness(1.05);
  box-shadow:
    inset 0 1px 1px rgba(255,255,255,.32),   /* 顶部高光：球面反光 */
    inset 0 -1px 2px rgba(255,255,255,.1),   /* 底部收边 */
    0 3px 10px rgba(0,0,0,.38);              /* 外投影：离开玻璃的厚度 */
}
/* 边缘的斜向折射高光 */
.tab-item::before {
  content: ''; position: absolute; inset: 0; border-radius: 50%;
  background: linear-gradient(140deg, rgba(255,255,255,.28), rgba(255,255,255,.04) 40%, transparent 66%);
}
/* 选中项：整颗透镜染上强调色（和参考图一致——只是变色，不位移） */
.tab-item.active {
  background:
    radial-gradient(125% 125% at 30% 6%, rgba(255,255,255,.55), rgba(255,255,255,.10) 46%, transparent 72%),
    linear-gradient(180deg, #7fb0ff 0%, var(--accent) 52%, #3c6fdd 100%);
  border-color: rgba(255,255,255,.55);
  box-shadow:
    inset 0 1px 1px rgba(255,255,255,.6),
    0 4px 14px rgba(0,0,0,.42),
    0 0 18px rgba(97,138,255,.45);          /* 蓝色外发光 */
}
```

`tools/home-check.js` 会用无头 Chrome 在多个宽度下逐页截图验证：
改视口宽度（不刷新页面）后布局能立即在「底部横排 ↔ 左侧竖排」之间切换。

## 三、本地运行

ES module 在 `file://` 下会被浏览器拦截，必须走 HTTP：

```bash
# Node（推荐，零依赖）
node tools/serve.js 7002

# 或 Python
python tools/serve.py 7002
```

打开 http://127.0.0.1:7002/

## 四、验证

```bash
node tools/lint-syntax.js        # 语法自检：把所有 .js 当 ES Module 解析（必跑，见下方说明）
node tools/verify_client.js      # 端到端：连插件、读目录、验搜索、验字幕、验视频源
node tools/verify_addons.js      # 插件管理 / 弹窗 / Tab 页面结构自检（59 项）
node tools/test_subtitles.js     # 单元：SRT→VTT 转换的 16 项边界情况
node tools/pages-check.js        # 宽窄屏多页面布局实测（无头 Chrome 截图 + 探针）
node tools/home-check.js         # 首页实测：断点 / 轮播 / 骨架屏 / 懒加载 / 滚动归零（67 项）
node tools/hero-art-probe.js     # 定点探测：手机端轮播竖版封面是否真的渲染出来
node tools/ui-check.js           # UI 专项：详情返回 / 无封面背景 / 无播放角标 / 禁缩放 / 捏合调列数 / 液态玻璃 Tab / 隐藏 Tab / 零内置插件 / 封面按需加载（44 项）
```

> ⚠️ **不要用 `node --check foo.js` 做语法自检。**
> 文件里有 `import` 时，node 会先按 CommonJS 解析失败、再按 ESM 重试，
> 但**重试阶段的语法错误会被吞掉，`node --check` 照样返回 0**。
> 实测踩过：模板字符串少一个 `}`，`node --check` 全绿，浏览器直接白屏。
> `tools/lint-syntax.js` 会把每个文件复制成 `.mjs` 再解析，才能真正查出问题。

`ui-check.js` / `home-check.js` 需要本地起服务（`node tools/serve.js 7021`），
用 CDP 驱动无头 Chrome；也可以直接指向线上地址：

```bash
node tools/serve.js 7021 &
node tools/ui-check.js http://127.0.0.1:7021
node tools/ui-check.js https://17683813062.github.io/stremio-web-player/
```

`verify_client.js` 会真实请求插件线上接口，覆盖 URL 编码、搜索降级、meta 解析、播放源解析、字幕下载、视频源 Range 请求。

`pages-check.js` 需要本地起服务（`node tools/serve.js 7011`），它会用 CDP 驱动无头 Chrome，
在 1440px / 480px 下把首页、搜索、插件、设置、详情、添加插件弹窗各截一张图，
并断言 tab 栏方向、内容区偏移、是否横向溢出、详情页是否隐藏顶栏。

## 五、播放源类型支持

| stream 字段 | 处理方式 |
|---|---|
| `url` | MP4/WebM 直接播放；`.m3u8` 走 hls.js（Safari 用原生） |
| `ytId` | YouTube iframe 嵌入（youtube-nocookie） |
| `externalUrl` | 显示跳转链接 |
| `infoHash` | 浏览器无法直连 BT，提示不支持 |

## 六、部署

纯静态站点，任意静态托管都行：

```bash
# GitHub Pages（脚本一键发布，走 REST API，不依赖本机 git push）
node publish.js
# 脚本提交到 gh-pages 分支后，还需手动触发一次 Pages 构建：
#   POST https://api.github.com/repos/17683813062/stremio-web-player/pages/builds

# Vercel / Netlify
#   构建命令留空，发布目录填本目录
```

注意：因为用了 ES module，部署后必须通过 `https://` 或 `http://` 访问，不能用 `file://`。

## 七、目录结构

```
web-player/
├── index.html          # 页面骨架（首页/搜索/插件/设置/详情/播放 + 底部 tab 栏 + 插件弹窗）
├── css/style.css       # 深色影院风格样式（含宽屏媒体查询）
├── js/
│   ├── api.js          # 插件协议客户端：URL 构造、请求、搜索降级、运行时委托
│   ├── player.js       # 播放器内核：多源类型、HLS、YouTube、续播定位
│   ├── subtitles.js    # SRT→VTT 转换、语言名映射
│   ├── store.js        # localStorage：进度、收藏、配置、插件列表
│   ├── app.js          # 视图路由与渲染（hash 路由的五个页面）+ 封面按需加载
├── publish.js          # 通过 REST API 发布到 GitHub Pages（gh-pages）
└── tools/
    ├── serve.js        # 本地静态服务器（零依赖）
    ├── serve.py        # 同上，Python 版
    ├── lint-syntax.js  # 语法自检（按 ES Module 解析，绕开 node --check 的假阳性）
    ├── verify_client.js # 端到端接口验证
    ├── verify_addons.js # 插件管理与 UI 结构自检
    ├── verify_search_client.js # 搜索降级验证
    ├── test_subtitles.js # 字幕转换单元测试
    ├── pages-check.js  # 宽窄屏多页面布局实测（无头 Chrome）
    ├── home-check.js   # 首页实测：断点/轮播/骨架屏/懒加载/滚动归零
    ├── ui-check.js     # UI 专项：详情返回/禁缩放/捏合调列数/液态玻璃 Tab/隐藏 Tab/零内置插件/封面按需加载
    ├── hero-art-probe.js # 手机端轮播封面渲染定点探测
    ├── wide-check.js   # 视口宽度切换实测
    └── seed.html       # 测试用：写入插件配置后跳回首页
```

> 壳子里**没有** `js/runtime/` 目录：运行时适配器随插件一起发布在插件仓库
> （`movie-hub/juzitv87/runtime.js`），壳子通过 `manifest.json` 里的 `x-runtime-url` 动态加载。

## 八、已知限制

- **需要 CORS**：插件不返回 `Access-Control-Allow-Origin` 就无法在浏览器直连。纯本地插件可用 `tools/serve.py` 加头，或在本壳子外加一层反向代理。
- **搜索降级**：静态插件没有服务端搜索，壳子会拉全量目录在本地过滤，界面会标注"已在本地过滤"。
- **BT 种子无法直连**：`infoHash` 类型需要客户端内置的 BT 引擎，浏览器做不到。
- **本地存储**：观看记录存在浏览器 localStorage，换设备不同步。
- **iOS Safari 仍可缩放**：iOS 10 起 Safari 会忽略 `user-scalable=no`（无障碍要求），`touch-action: pan-y` 同样管不住它。Android Chrome 与桌面端已完全禁缩放。
