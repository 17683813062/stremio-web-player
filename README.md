# 影视中心 · Stremio 网页壳子

用网页界面浏览并播放 Stremio 插件提供的内容。**不绑定任何特定插件**——在设置里填入任意插件的 `manifest.json` 地址即可切换。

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

添加方式：**右上角齿轮 → 插件管理 → 粘贴 manifest.json 地址 → 添加**，
添加后点条目右侧的「切换」即可激活，支持同时添加多个插件。

**注意**：橘子TV 是「运行时插件」，依赖本壳子内置的适配器（浏览器内算签名、直连站点 API），
因此**只能在支持 `x-runtime` 的本壳子里使用**，标准 Stremio 客户端无法识别它。
另外两个静态插件在任何标准 Stremio 客户端里都能用。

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
橘子TV 则走**运行时适配器**：manifest 里带 `x-runtime: "juzitv87"` 字段，
壳子检测到后把 catalog/meta/stream 交给 `js/runtime/juzitv87.js`，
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
| 续播 | 记录播放位置，首页显示"继续观看" |
| 收藏 | 本地收藏夹 |
| 搜索 | 优先服务端搜索，静态插件自动降级为本地过滤 |
| 配置 | 自动渲染 manifest 声明的 `config` 项 |
| 换插件 | 设置面板里改地址即可切换任意插件 |
| **底部 Tab 栏** | iOS 玻璃拟态导航栏：首页 / 搜索 / 插件 / 设置，搜索和设置都从底部进入 |
| **宽屏适配** | 屏幕 ≥1024px 时 Tab 栏自动移到左侧竖排 |
| **沉浸详情** | 影视详情页隐藏顶栏，改为左上角玻璃悬浮返回键 |
| **选集排序** | 详情页与播放页选集均支持正序 / 倒序一键切换（偏好本地持久保存） |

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
node tools/verify_client.js     # 端到端：连插件、读目录、验搜索、验字幕、验视频源
node tools/test_subtitles.js    # 单元：SRT→VTT 转换的 16 项边界情况
```

`verify_client.js` 会真实请求插件线上接口，覆盖 URL 编码、搜索降级、meta 解析、播放源解析、字幕下载、视频源 Range 请求。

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
# GitHub Pages
#   把目录推上去，Settings → Pages 指向分支根目录

# Vercel / Netlify
#   构建命令留空，发布目录填本目录
```

注意：因为用了 ES module，部署后必须通过 `https://` 或 `http://` 访问，不能用 `file://`。

## 七、目录结构

```
web-player/
├── index.html          # 页面骨架（三个视图容器）
├── css/style.css       # 深色影院风格样式
├── js/
│   ├── api.js          # 插件协议客户端：URL 构造、请求、搜索降级、运行时委托
│   ├── player.js       # 播放器内核：多源类型、HLS、YouTube
│   ├── subtitles.js    # SRT→VTT 转换、语言名映射
│   ├── store.js        # localStorage：进度、收藏、配置
│   ├── app.js          # 视图路由与渲染
│   └── runtime/
│       └── juzitv87.js # 橘子TV 运行时适配器：浏览器内签名 + 直连站点 API
└── tools/
    ├── serve.js        # 本地静态服务器（零依赖）
    ├── serve.py        # 同上，Python 版
    ├── verify_client.js # 端到端接口验证
    └── test_subtitles.js # 字幕转换单元测试
```

## 八、已知限制

- **需要 CORS**：插件不返回 `Access-Control-Allow-Origin` 就无法在浏览器直连。纯本地插件可用 `tools/serve.py` 加头，或在本壳子外加一层反向代理。
- **搜索降级**：静态插件没有服务端搜索，壳子会拉全量目录在本地过滤，界面会标注"已在本地过滤"。
- **BT 种子无法直连**：`infoHash` 类型需要客户端内置的 BT 引擎，浏览器做不到。
- **本地存储**：观看记录存在浏览器 localStorage，换设备不同步。
