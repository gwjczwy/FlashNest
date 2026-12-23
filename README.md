# FlashNest · 小游戏盒

> 把 4399、7k7k 上的经典 Flash 小游戏收进本地，保存一次，以后断网也能直接打开，不用每次重新等加载。

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Build](https://github.com/gwjczwy/FlashNest/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/gwjczwy/FlashNest/actions/workflows/build.yml)
[![Electron](https://img.shields.io/badge/Electron-31.7.7-47848F.svg)](https://www.electronjs.org/)
[![Ruffle](https://img.shields.io/badge/Ruffle-0.8.0%20offline-orange.svg)](https://ruffle.rs/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#打包与分发)

FlashNest 是一个独立运行的桌面小游戏盒：左侧是「首页 / 本地游戏 / 在线游戏 / 设置」四个入口。首页粘贴一个 4399 或 7k7k 的游戏页面链接，它会自动解析页面、穿过 `play.swf` 这类加载器找到真正的游戏 SWF，连同封面一起保存到本地；以后从「本地游戏」启动，走的是本机 `127.0.0.1` 的本地播放页，**不再访问原站点**。

![FlashNest 首页](docs/screenshots/01-home.png)

## 目录

- [功能特性](#功能特性)
- [界面预览](#界面预览)
- [快速开始](#快速开始)
- [使用说明](#使用说明)
- [播放方式](#播放方式)
- [支持站点与解析原理](#支持站点与解析原理)
- [数据目录](#数据目录)
- [项目结构](#项目结构)
- [开发与测试](#开发与测试)
- [打包与分发](#打包与分发)
- [常见问题](#常见问题)
- [已知限制与免责声明](#已知限制与免责声明)

## 功能特性

- **本地游戏库**：解析成功后把 SWF、封面、元数据复制进本地库；卡片网格、搜索、分类筛选、排序（最近启动 / 最近保存 / 启动次数 / 名称 / 大小）、收藏、重命名与改分类、打开文件位置、删除（进系统回收站）。
- **自动穿过加载器**：4399 的 `play.swf` 只有几百字节，真正的游戏名写在它的字符串表里。解析器会识别加载器并顺着引用找到真正的游戏文件（最多 3 层），4399 的「邪恶夜晚4」解析结果为 `xieeyewan4.swf`（6.1 MB，700×600），而不是 20 KB 的加载器。
- **在线游戏 + 自动嗅探**：内置浏览器（`<webview>`，独立 `persist:online` 会话）打开 4399、7k7k、17yy、7724 或任意小游戏站；既监听网络请求里的 `.swf`，也主动扫描页面 DOM / 内联脚本 / 资源列表里的 SWF 地址，即使电脑上没有装 Flash 插件也能在右侧「嗅探结果」里看到并一键保存。
- **内置离线兼容内核**：随应用附带 [Ruffle](https://ruffle.rs/) 0.8.0（WASM，全部文件在 `src/vendor/ruffle/`），没有安装 Flash 的电脑也能直接试玩；兼容性要求高的游戏可改用本机 Flash 独立播放器或支持 Flash 的浏览器（Flash 浏览器以 `--app=` 应用窗口模式打开本地播放页）。
- **完全独立运行**：应用加载的是本地静态页面与本地依赖，不依赖任何在线服务，也不会在启动时联网拉取框架或资源；启动后只有你主动解析 / 打开在线页面时才会联网。
- **本地优先**：数据只存在这台电脑上（`library.json` + `games/<id>/game.swf|meta.json|cover.*`），按 SHA-1 去重，重复保存会直接提示并返回已有游戏。
- **无构建步骤的界面**：渲染进程是纯 HTML / CSS / JS，手写线性 SVG 图标，无前端框架、无打包器。

## 界面预览

| 解析成功，一键保存 | 本地游戏库 |
| --- | --- |
| ![解析弹窗](docs/screenshots/02-parse-modal.png) | ![本地游戏](docs/screenshots/03-local.png) |

| 没有 Flash 时的启动引导 | 内置兼容内核离线试玩 |
| --- | --- |
| ![启动引导](docs/screenshots/04-runtime-guide.png) | ![兼容内核试玩](docs/screenshots/06-compatible-play.png) |

| 在线游戏与嗅探面板 | 设置与启动方式 |
| --- | --- |
| ![在线游戏](docs/screenshots/05-online.png) | ![设置](docs/screenshots/07-settings.png) |

> 截图由 `npm run screenshots` 在真实应用里自动生成（真实解析并保存了 4399 / 7k7k 的 6 款小游戏）。其中兼容内核试玩截图运行在无 GPU 的截图环境，已关掉 Ruffle 对软件渲染的提示层；有 GPU 的普通电脑不会出现该提示。

## 快速开始

环境要求：Node.js 18+（推荐 20 / 22）、npm；系统为 Windows 10/11、macOS 12+ 或主流 x64 Linux 桌面。

```bash
git clone https://github.com/gwjczwy/FlashNest.git
cd FlashNest
npm install
npm start
```

- 国内网络如果 Electron 二进制下载慢，可以指定镜像后再安装：

  ```bash
  # macOS / Linux
  ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
  ```

  ```powershell
  # Windows PowerShell
  $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
  ```

- 开发模式：`npm run dev`（等价于 `electron . --dev`）。
- 想直接拿打包好的版本：到本仓库的 [Releases](../../releases) 或 GitHub Actions 的构建产物里下载对应系统的安装包。

## 使用说明

1. **首页**：搜索框里粘贴小游戏页面链接（如 `https://www.4399.com/flash/17826.htm`、`https://www.7k7k.com/swf/27253.htm`，也可以直接粘 `.swf` 地址）后回车，弹出解析结果卡片，确认标题 / 分类 / 大小 / 尺寸后点「仅保存到本地」或「保存并启动」。输入普通文字则直接跳到本地游戏库搜索。
2. **本地游戏**：卡片点击封面或「开始游戏」即可启动；卡片右上角是收藏，右下角 `···` 菜单里可以重命名 / 改分类、打开文件位置、删除。支持把电脑里的 `.swf` 文件直接拖进窗口导入，或点「导入 SWF」。
3. **在线游戏**：在应用内打开 4399、7k7k 等站点（点站点标签或地址栏输入网址）。打开一个游戏页面后，右侧「嗅探结果」会列出抓到的 SWF 文件，点「保存到本地」即可收进本地库（标题取自当前页面标题）；「解析当前页」会对当前地址走一遍完整解析流程。
4. **设置**：选择启动方式，查看检测到的 Flash 独立播放器 / 支持 Flash 的浏览器，手动指定程序路径，查看并打开数据目录。

## 播放方式

Flash 已停止分发，现代浏览器也不再自带 Flash 插件，所以「怎么播放」有三种方式，可在「设置 → 启动方式」里选择：

| 启动方式 | 说明 | 依赖 |
| --- | --- | --- |
| 自动选择（默认） | 优先用检测到的 Flash 独立播放器，其次支持 Flash 的浏览器；都没有时弹出引导，让你现场选择 | 检测到的本机运行时 |
| 独立播放器 | 直接 `flashplayer.exe <本地 game.swf>` 启动 | 本机 Flash 独立播放器 |
| Flash 浏览器 | 用 360 极速 / 安全、QQ、搜狗等仍支持 Flash 的浏览器，以 `--app=http://127.0.0.1:<端口>/play/<id>?engine=flash`（`--window-size=1024,768`）的应用窗口打开本地播放页 | 本机支持 Flash 的浏览器 |
| 兼容预览 | 使用内置的 Ruffle 离线兼容内核（`?engine=ruffle`），不依赖任何本机 Flash | 无，开箱即用 |

- 运行时会检测常见安装位置（`C:\Program Files\Flash Player\flashplayer.exe`、`FlashPlayerProjector.exe`、桌面 / 下载目录的 `flashplayer.exe`，360 / QQ / 搜狗 / 2345 浏览器，macOS 的 `/Applications/Flash Player.app` 等）以及 `PATH`；也可以「选择程序…」手动指定。
- 本地播放页由应用内部的 HTTP 服务提供，只监听 `127.0.0.1` 的随机端口：
  - `GET /play/<id>?engine=flash|ruffle&embed=1`：播放页（兼容模式加载 `/ruffle/ruffle.js`，用 `RufflePlayer.newest().createPlayer()` 播放 `/games/<id>/game.swf`）。
  - `GET /games/<id>/game.swf`：本地 SWF，支持 `Range`。
  - `GET /cover/<id>`：本地封面；没有封面时返回按标题生成的 SVG 占位图。
  - `GET /health`：健康检查。
- 兼容预览窗口默认打开后是一个独立小窗，直接按游戏宽高比展示；兼容模式对大多数 AS1/AS2 经典小游戏可用，但复杂的 AS3 / AVM2 游戏在 Ruffle 下可能有差异，这类游戏建议用本机 Flash 独立播放器。

## 支持站点与解析原理

### 已适配站点

| 站点 | 输入形式 | 解析方式 |
| --- | --- | --- |
| 4399 | `https://www.4399.com/flash/<id>.htm`（或带 `_N` 的播放页） | 抓游戏页 → 找播放页 `_strGamePath` → 拼出 `https://s8.4399.com/4399swf/...` 真实页面（优先用页面里的 `webServer`）→ 取页面中的 SWF，再穿过加载器 |
| 7k7k | `https://www.7k7k.com/swf/<id>.htm` 或 `/flash/<id>.htm` | 统一请求 `/swf/<id>.htm` 页面，直接读取其中的 `flash.7k7k.com/...swf` |
| 任意小游戏站（通用适配器） | 页面链接 | 静态抓页面，提取 `<embed>` / `<object>` / `<param name="movie">` / 脚本里的 `.swf` 地址，并递归跟进同站 `<iframe>`（最多 2 层、每次最多 6 个）；静态解析失败时用隐藏的 `BrowserWindow` 渲染页面（等待 12 秒，收集 JS 执行后的 iframe / embed / meta）再试 |
| 直接 SWF 地址 | `https://.../game.swf` | 直接下载并按同样流程解析 |

解析结果统一进入 `ParseService`：标题、分类（按关键词归一化到冒险 / 益智 / 动作 / 双人 等）、封面、舞台尺寸、来源页面、真实 SWF 地址、加载器链。

### 加载器追踪

`resolveGameSwf()` 会按候选顺序下载 SWF：如果文件有效且不超过 1 MB，就把它当作可能的加载器，用 `extractSwfRefs()` 从字符串表里提取它引用的 `*.swf` 文件名，按同目录规则解析出 URL 后递归下载（深度最多 3 层、每个候选最多 8 个引用）。小加载器引用的有效 SWF 会被选为真正的游戏；最终返回的 `loaderChain` 会显示在解析结果弹窗里（「已自动穿过 N 层加载器」）。

### 嗅探

- **网络嗅探**：`SwfSniffer` 监听 `persist:online` 会话的 `webRequest.onCompleted`，过滤主框架与 `127.0.0.1`，匹配 `.swf` 路径或 `x-shockwave-flash` 响应；解析页面期间会暂停记录，避免把中间请求混进结果。
- **页面扫描**：由于没有 Flash 插件的 Chromium 不会真的去请求 `<embed>` 里的 SWF，主进程会在 webview 加载完成 / 停止加载 / 同页跳转时执行一段只读脚本，扫描 `embed[src]`、`object[data]`、`param[name=movie]`、内联 `<script>` 里的 `.swf` 地址以及 `performance` 资源列表，把结果直接加入嗅探面板。嗅探项标题取当前页面标题，保存时按页面地址作为 Referer 下载并走同样的加载器解析。
- 嗅探只读取游戏文件地址，不读取 Cookie / 账号信息，也不会上传任何数据；嗅探列表只保存在内存里（最多 60 条），关掉应用即清空。

## 数据目录

| 场景 | 位置 |
| --- | --- |
| Windows 安装版 | `%APPDATA%\FlashNest` |
| macOS | `~/Library/Application Support/FlashNest` |
| Linux | `~/.config/FlashNest` |
| Windows 便携版（portable） | 可执行文件同级的 `FlashNestData\` |
| 环境变量覆盖 | 设置 `FLASHNEST_DATA_DIR=/your/path`（最高优先级；`FLASHNEST_PORTABLE=1` 时使用可执行文件同级 `FlashNestData/`） |

目录结构：

```text
<数据目录>/
├── library.json          # 本地库索引（游戏元数据数组）
├── prefs.json            # 启动方式、自定义程序路径、上次所在页面、窗口位置
├── trash/                # 删除失败时的兜底回收目录
└── games/
    └── <游戏 id>/
        ├── game.swf      # 游戏文件（原样保存）
        ├── meta.json     # 该游戏的元数据
        └── cover.jpg|png|webp|gif  # 站点封面（可选）
```

在「设置 → 存储与数据」里可以直接打开数据目录。整个目录可以拷贝到另一台电脑或另一个路径下继续使用。

## 项目结构

```text
FlashNest/
├── package.json                   # 脚本、依赖、electron-builder 配置
├── build/                         # 打包资源：icon.png / icon.ico / icon.icns
├── src/
│   ├── main/                      # 主进程
│   │   ├── main.js                # 生命周期、IPC、数据目录、在线页 webview 扫描
│   │   ├── preload.js             # contextBridge 暴露 window.flashnest
│   │   └── lib/
│   │       ├── swf.js             # SWF 文件头 / 解压 / 尺寸 / 加载器引用提取
│   │       ├── http.js            # 基于 Chromium 会话的 fetch、页面渲染兜底
│   │       ├── parse/             # 解析服务：index / html / resolver / adapters(site4399, site7k7k, generic)
│   │       ├── library.js         # 保存草稿、保存嗅探项、导入 SWF、更新 / 删除
│   │       ├── store.js           # library.json / prefs.json 与 games 目录
│   │       ├── server.js          # 本地播放页与静态资源服务（127.0.0.1）
│   │       ├── runtime.js         # 检测 Flash 播放器 / 浏览器
│   │       ├── launcher.js        # 启动：兼容预览窗口 / 独立播放器 / Flash 浏览器
│   │       ├── sniffer.js         # 在线页 SWF 嗅探
│   │       └── errors.js          # AppError 与对渲染层的错误格式化
│   ├── renderer/                  # 渲染进程（无框架、无构建）
│   │   ├── index.html             # 四页布局 + webview + 弹窗 / Toast 容器
│   │   ├── styles.css             # 完整设计系统与响应式样式
│   │   ├── icons.js               # 手写线性 SVG 图标集
│   │   └── app.js                 # 状态、页面渲染与全部交互
│   ├── vendor/ruffle/             # 离线兼容内核（Ruffle 0.8.0 的 js + wasm + 许可证）
│   └── assets/                    # 窗口图标
├── scripts/
│   ├── make-icons.js              # 生成 png / ico / icns 图标
│   ├── capture-screenshots.js     # 启动真实应用自动截取 README 截图
│   └── e2e.js                     # 端到端冒烟测试（真实解析 4399 + 7k7k）
├── tests/                         # node:test 单元测试（swf / html / store）
├── docs/screenshots/              # README 截图
├── .github/workflows/build.yml    # 三平台测试与打包工作流
├── LICENSE
└── README.md
```

## 开发与测试

```bash
npm test            # 单元测试（SWF 解析、HTML 提取、本地库存储），共 19 个用例
npm run test:e2e    # 端到端：启动真实窗口，解析并保存 4399 17826 + 在线嗅探 7k7k 27253（需要联网）
npm run icons       # 重新生成图标（sharp + png-to-ico + macOS iconutil）
npm run screenshots # 重新生成 docs/screenshots 下的界面截图（需要联网）
```

`scripts/e2e.js` 的流程：首页粘贴 4399 链接 → 解析弹窗 → 保存 → 校验磁盘上的 `game.swf` 文件头 → 本地页搜索 / 取消筛选 → 收藏 → 重命名与改分类 → 点击开始游戏（无 Flash 时出现引导弹窗）→ 兼容内核窗口加载 `ruffle-player` → 校验本地 `/health`、`/play`、`/games/:id/game.swf` 路由 → 在线页打开 7k7k 页面并等待嗅探结果 → 保存嗅探项并校验新游戏入库 → 重复保存去重 → 设置页渲染。可通过环境变量 `E2E_4399_URL`、`E2E_7K7K_URL` 替换测试页面，`KEEP_E2E=1` 保留临时数据目录，`E2E_SHOT_DIR` 保存过程截图。

> 关于 Referer：Chromium 网络栈会把 `Referer` 当受限头处理，直接放进请求头在跨域重定向时会报 `invalid referrer` 并取消请求。项目里统一通过 `headers.Referer` + `referrerPolicy: 'unsafe-url'` 发送，4399 的静态资源服务器会校验这个来源头。

## 打包与分发

```bash
npm run pack         # 当前平台的未压缩目录（release/<平台>-unpacked）
npm run pack:mac     # macOS .app 目录
npm run dist:mac     # macOS dmg + zip（x64 / arm64）
npm run dist:win     # Windows nsis 安装包 + portable 便携版
npm run dist:linux   # Linux AppImage
```

- 打包产物输出到 `release/`，应用图标来自 `build/`，运行时只需要 `package.json` 的 `build.files` 里列出的文件（`src/**/*` 与 `package.json`），Ruffle 的 WASM 文件会打进 `app.asar` 由本地服务器直接读取。
- 想在别的系统上出包，推荐用仓库自带的 GitHub Actions 工作流（`.github/workflows/build.yml`）：push / PR 会先跑单元测试，然后分别在 macOS、Windows、Ubuntu 上执行对应打包脚本并上传安装包产物。Windows 安装包建议在 Windows 或 CI 上构建，避免本机缺少 wine 等交叉打包依赖。
- macOS 构建默认不做代码签名（`mac.identity: null`）；分发给别人时首次打开可能需要在「系统设置 → 隐私与安全性」里放行。

## 常见问题

**Q：为什么有的 4399 游戏提示「找到了游戏地址，但下载失败」？**
A：这类页面通常是游戏资源已经下架、地址失效，或站点对资源做了额外限制。可以稍后重试；也可以到「在线游戏」里直接打开这个游戏页，让嗅探器抓到页面实际请求的 `.swf` 再保存。如果页面里根本没有 `.swf`，那它多半是 HTML5 / Unity 游戏，不是 Flash，无法保存。

**Q：嗅探到的游戏为什么显示「大小未知」？**
A：页面扫描得到的地址还没有真正下载过，大小为空是正常的；点「保存到本地」时会下载、校验 SWF 文件头并解析加载器，保存成功后本地页会显示真实大小。

**Q：保存后的游戏还依赖原来的网站吗？**
A：不依赖。SWF 文件和封面都复制进了本地数据目录，播放走本机 `127.0.0.1` 的 HTTP 服务，断网也能启动。

**Q：兼容预览和本机 Flash 哪个好？**
A：Ruffle 兼容内核开箱即用、无需安装，适合先试玩和大多数早期小游戏；对 AS3、复杂滤镜或加载外部资源要求高的游戏，本机 Flash 独立播放器兼容性最好。

**Q：可以把数据目录换到别的地方吗？**
A：可以。设置环境变量 `FLASHNEST_DATA_DIR` 指向任意目录；Windows 便携版会自动使用 exe 同级的 `FlashNestData`。整个目录可以直接备份、迁移。

**Q：应用需要联网吗？**
A：平时离线使用，只有解析链接和打开「在线游戏」页面时才会访问对应的游戏站。

## 已知限制与免责声明

- 小游戏站的页面结构会变化，站点适配器与通用解析都按「尽力而为」工作；遇到解析失败欢迎带上网址提 issue。
- 只支持 Flash（`.swf`）游戏，HTML5 / Unity 等其它类型无法保存。
- 内置的 Ruffle 兼容内核不能保证 100% 还原所有 Flash 游戏的行为；需要时请使用本机 Flash 独立播放器或仍支持 Flash 的浏览器。
- 本项目仅用于个人收藏与离线备份自己合法访问的网页小游戏，不提供游戏内容本身，也不绕过任何付费或登录限制；游戏版权归原开发商与发行方所有，请勿用于商业分发。

## 许可

[MIT](LICENSE) © 2026 FlashNest Contributors

内置第三方组件：[Ruffle](https://ruffle.rs/)（MIT / Apache-2.0，许可证见 `src/vendor/ruffle/`）、[Electron](https://www.electronjs.org/)（MIT）。
