# FlashNest · 小游戏盒

> 把 4399、7k7k 上的经典 Flash 小游戏、HTML5 / Unity WebGL 网页游戏一起收进本地，保存一次，以后断网也能直接打开，不用每次重新等加载。

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Build](https://github.com/gwjczwy/FlashNest/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/gwjczwy/FlashNest/actions/workflows/build.yml)
[![Electron](https://img.shields.io/badge/Electron-31.7.7-47848F.svg)](https://www.electronjs.org/)
[![Ruffle](https://img.shields.io/badge/Ruffle-0.8.0%20offline-orange.svg)](https://ruffle.rs/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#打包与分发)

FlashNest 是一个独立运行的桌面小游戏盒：左侧是「首页 / 本地游戏 / 在线游戏 / 设置」四个入口。首页粘贴一个 4399 或 7k7k 的游戏页面链接，它会自动判断游戏类型——Flash 游戏会穿过 `play.swf` 这类加载器找到真正的 SWF，连同封面一起保存；4399 的 HTML5 / Unity WebGL 网页游戏则会在隐藏窗口里真实加载一遍，把页面、脚本、图片、音频、模型等资源全部抓进本地，按原始访问路径建立映射。以后从「本地游戏」启动，走的是本机 `127.0.0.1` 的本地服务，**不再访问原站点**（H5 游戏也不需要 Flash）。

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
- [安卓版](#安卓版)
- [开发与测试](#开发与测试)
- [打包与分发](#打包与分发)
- [常见问题](#常见问题)
- [已知限制与免责声明](#已知限制与免责声明)

## 功能特性

- **统一半宽游戏条目（所有列表一致）**：本地游戏库、微信小游戏（本地游戏 / 小游戏缓存 / 搜索结果）、首页「最近启动」以及在线页嗅探里已保存的条目，全部统一为**当前一半宽度的横向条目**（两列网格），取消单独的「打开 / 开始游戏」按钮——**点击条目本身即打开/启动**；条目**最右侧是删除按钮**（收藏小按钮在删除左侧）：删除已入库游戏会二次确认并**移入系统回收站**；微信「小游戏缓存」里尚未入库的条目，点右侧删除会从 FlashNest 的缓存列表移除记录（不动微信自身的缓存文件），点条目本身则添加到本地库。本地游戏库同时支持搜索、分类筛选、排序（最近启动 / 最近保存 / 启动次数 / 名称 / 大小）与收藏。
- **本地游戏库**：解析成功后把 SWF、封面、元数据复制进本地库；H5 游戏保存为 `web/` 资源目录 + `web-map.json` 映射。H5 / SWF / 微信小游戏在条目名称旁带小类型角标。
- **支持 4399 的 H5 / HTML5 / Unity WebGL 游戏**：不止 Flash。解析时按 `isHTML5=1`、`transfer.html` 页游中转页、或 `_strGamePath` 指向没有 SWF 引用的 `.html/.htm` 页面来识别 H5；保存时在隐藏窗口里真实加载游戏，等资源下载完再按原 URL 全部重新抓取（复用在线登录态），实测可完整保存约 70 MB 的 Unity WebGL 游戏（`index.html` + `Build/*.wasm` + `*.data.unityweb` 等）。播放时用独立会话窗口加载本地入口，绝对地址由会话重定向回本地，断网也能玩。
- **自动识别 4399 h5mini 壳页面**：新版 4399 H5 游戏外层是一个 h5mini 壳（从 `cdn.h5wan.4399sj.com` 加载壳脚本，真正的游戏在内层 iframe），壳在 `127.0.0.1` 下会因「非 4399 域」校验和接口鉴权起不来。保存时只保留内层真实游戏页面及其资源，播放时直接运行内层页面并屏蔽壳脚本，实测 Unity WebGL 游戏离线正常运行。
- **自动穿过加载器**：4399 的 `play.swf` 只有几百字节，真正的游戏名写在它的字符串表里。解析器会识别加载器并顺着引用找到真正的游戏文件（最多 3 层），4399 的「邪恶夜晚4」解析结果为 `xieeyewan4.swf`（6.1 MB，700×600），而不是 20 KB 的加载器。
- **自动拆 4399 壳 SWF**：4399 有一部分游戏外面套着 `Pre918Loader / System4399Manager` 壳（如《大鱼吃小鱼双人版》），真正的游戏 SWF 以压缩数据内嵌在壳里，壳运行时还会联网请求 4399 的统计/广告文件——离线用内置内核播放就会一直黑屏。现在保存时会自动识别并把内嵌的真实游戏 SWF 拆出来单独保存；旧版本已经存成壳的记录，点击游戏条目启动时也会自动拆壳复原，不用重新保存。
- **在线游戏 + 自动嗅探**：内置浏览器（`<webview>`，独立 `persist:online` 会话）打开 4399、7k7k（当前只保留这两个站点）；既监听网络请求里的 `.swf`，也主动扫描主页面及所有内嵌 iframe 的 DOM / 内联脚本 / 资源列表里的 SWF 地址；解析器为 4399 等页面定位到的真实游戏也会自动补进嗅探列表。即使电脑上没有装 Flash 插件，右侧「嗅探结果」也会自动出现并刷新，可一键保存。
  - **100% 原始大小 + 横向滚动**：不缩放、不缩小页面，文字保持清晰。小游戏站页面比窗口宽时，浏览器底部会常显一条可拖动的横向滚动条（支持拖滑块、点轨道、左右箭头，以及触控板左右滑动 / Shift+滚轮）；右侧的操作指南等内容拖过去就能看。
  - **进入游戏页默认对准游戏画面**：在 4399、7k7k 等站打开 `/flash/`、`/swf/`、`/game/` 这类游戏页时，自动把横向位置滚到游戏区域居中，不用自己从最左边拖过去；离开游戏页（如首页）则保持从左侧开始显示。
  - **链接在当前页打开**：像 4399 这样用 `<base target="_blank">` 的站点，点击游戏/栏目链接不会再卡住或无反应，而是直接在在线页里跳转。
  - **两侧可收起（缩进式）**：左侧主导航可收起成只留图标的窄栏；右侧「嗅探结果」默认收起成一条竖排窄栏（带数量角标，有新结果会闪动提示），点一下才展开，把空间尽量留给网页。
  - **进入单机游戏页自动保存（不自动弹窗）**：在在线页点进 4399 `/flash/<id>[_N].htm`、7k7k `/swf/<id>.htm` 这类单机游戏页时，应用会自动解析并把游戏本体（Flash 或 H5 / HTML5 都支持）保存到本地，但**不会自动打开独立游戏窗口**，避免还没准备玩就被弹窗、加载卡住；想玩时到「本地游戏」点击游戏条目即可（逐款游戏用的是内置兼容内核直开）。右上角按钮「嗅探并下载当前页游戏」也可以随时手动嗅探当前页并下载到本地。实测 4399 17826《邪恶夜晚4》自动保存正常；《火柴人试炼地13》识别为 H5（Vex 10）并完整保存；4399 壳 SWF（如 93398《大鱼吃小鱼双人版》）会自动拆壳；确实是 3D（Stage3D）的游戏（如 4399 188739《急速变色龙》）内置内核带不动，播放页会直接提示改用本机 Flash 播放器 / Flash 浏览器；依赖已停用外部组件（如 Miniclip gatekeeper 在线验证组件）的老游戏（如 4399 21674《二战前线2无敌版》）会自动进入「外链组件离线兼容模式」，不用逐个改游戏：播放页用组件原站域名承载本地文件（虚拟域名/流量欺骗），让老的域名与门控校验通过；外部组件请求由内置兼容垫片 / 本地缓存 / 在线或互联网档案馆回源兜底，实际能正常进入并游玩。
  - **长期保存登录状态**：在线页的 4399 / 7k7k 登录 Cookie 保存在持久化的 `persist:online` 会话里，另外还会备份到本机数据目录的 `login-state.json`（权限 600，仅本机、不同步到任何地方）：Cookie 一变化就备份，应用启动时在网页打开前自动回填，并把过期时间至少延长到一年，退出前落盘；即使浏览器 Cookie 数据库丢失/升级/异常退出，重启后仍能恢复登录。保存到本地后的播放窗口与 H5 播放会话也会同步在线页的登录 Cookie，需要登录的 H5 游戏不会提示未登录。
- **微信小游戏（本机缓存 + 微信官方实时搜索）**：侧栏「微信小游戏」页最上方是「搜索微信游戏」搜索框（不搜索时默认不显示结果），下方是「本地游戏 / 小游戏缓存」两个可切换标签页：「本地游戏」列出已保存到本地库的微信小游戏，可直接打开；「小游戏缓存」可一键扫描（或自动读取上次扫描缓存，不重复扫描）本机微信缓存里的小游戏包（微信 4.x 的 `radium/users/<hash>/applet`、旧版 `radium/Applet`、`.wxapplet`、Windows `xwechat` 等），识别主包 / 分包 / 引擎插件 / 图标 / 微信运行缓存（`gamecaches`），并用微信免认证的资料接口补全真实游戏名与图标，点「添加到本地」即可解包进本地库离线运行。搜索直接调用微信游戏中心（与「搜一搜 → 小游戏」同源）的官方搜索接口，返回游戏名、图标、简介、分类标签，**输入关键词后按回车才发起搜索**（输入时不自动请求、不卡顿），结果可下载保存到本地；搜索请求直接复用本机微信客户端自己的会话参数（只读本机缓存、不输入账号密码、不后台轮询、严格限频，不做匿名探测），结果点「下载」：优先在软件内弹出微信扫码登录二维码，由内置 `wx-dump` 直接从微信平台下载主包与全部分包并解包入库（扫描登录态只存在本机数据目录 `wx-dump/`）；组件不可用时才回退到原方案（Windows 走游戏中心启动协议，macOS 打开微信引导打开一次游戏后从本机缓存导入）。运行时内置微信 API 垫片（含 `WXWebAssembly`、引擎插件 `requirePlugin` / `pluginEnv`、离线优先的 `wx.request` 缓存读取），广告相关接口全部空实现，激励视频类广告自动以「已完整观看」回调，看广告才能领的奖励直接跳过广告发放；广告域名请求在主进程网络层也会被拦截；并内置离线假后端（本地 `/wxmock` 模拟原游戏的登录与配置接口）、brotli 压缩资源读取和 `wx.cloud` 离线云存档模拟，每款小游戏的本地存储与虚拟文件存档使用独立持久化会话分区保存，重启后进度还在。
- **独立游戏窗口 + 右侧操作指南伸缩框**：保存游戏时会把 4399 / 7k7k 游戏页上的「操作指南 / 操作说明 / 如何开始 / 游戏目标」一起抽出来存进本地 `meta.json`（按键提示如 `鼠标左键`、`W A S D`、`P1`、`方向键` 会显示成键帽）。点「开始游戏」默认直接用内置兼容内核在独立窗口里打开，画面角落不再有任何浮层/全屏按钮遮挡；窗口边缘有一条小巧的竖排「操作指南」把手，可以上下拖动、松手自动吸附到最近的左/右边缘并记住位置，点开从那一侧滑出窄面板，再点 ✕ 或按 `Esc` 收起；说明随游戏窗口一起关闭，不会留下独立的指南窗口。旧版本保存的游戏首次播放时会自动联网补抓一次说明并缓存；需要时也可在游戏播放窗口内通过操作指南小把手查看。
- **内置离线兼容内核**：随应用附带 [Ruffle](https://ruffle.rs/) 0.8.0（WASM，全部文件在 `src/vendor/ruffle/`），没有安装 Flash 的电脑也能直接试玩；兼容性要求高的游戏可改用本机 Flash 独立播放器或支持 Flash 的浏览器（Flash 浏览器以 `--app=` 应用窗口模式打开本地播放页）。
- **完全独立运行**：应用加载的是本地静态页面与本地依赖，不依赖任何在线服务，也不会在启动时联网拉取框架或资源；启动后只有你主动解析 / 打开在线页面时才会联网。
- **本地优先**：数据只存在这台电脑上（`library.json` + `games/<id>/game.swf|web-map.json|web/*|meta.json|cover.*`），保存前先查重，重复的直接返回已有记录、不再下载：Flash 游戏按 SHA-1 与归一化后的来源页（4399 的 `/flash/<id>.htm` 与 `_1/_2.htm`、7k7k 的 `/flash/` 与 `/swf/` 视为同一页）去重，H5 游戏按入口地址与来源页去重，嗅探保存按已保存的 SWF 地址去重；自动保存与手动「嗅探并下载」同时触发同一游戏时只抓一次，后者直接得到重复结果。启动时还会自动清理历史重复卡片和被误存的站点界面 SWF（移入回收目录，不直接删除文件）。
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

| H5 / Unity 网页游戏解析 | 本地库里的 H5 游戏 |
| --- | --- |
| ![H5 解析弹窗](docs/screenshots/08-h5-parse-modal.png) | ![H5 本地卡片](docs/screenshots/09-h5-local.png) |

![H5 Unity WebGL 游戏本地离线运行](docs/screenshots/10-h5-unity-play.png)

**独立游戏窗口边缘的「操作指南」小把手**（默认收起成竖排小标签，可拖动并自动吸附到左/右边缘；点开从该侧滑出窄面板，说明随窗口一起关闭；画面角落不再显示任何文字/全屏按钮）：

![游戏窗口右侧的操作指南伸缩框](docs/screenshots/11-guide-drawer.png)

> 截图由 `npm run screenshots` 在真实应用里自动生成（真实解析并保存了 4399 / 7k7k 的 6 款小游戏，`08`–`10` 为随后在真实应用中保存 4399 的 H5 / Unity 游戏并播放时截取）。其中兼容内核试玩截图运行在无 GPU 的截图环境，已关掉 Ruffle 对软件渲染的提示层；有 GPU 的普通电脑不会出现该提示。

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

1. **首页**：搜索框里粘贴小游戏页面链接（如 `https://www.4399.com/flash/17826.htm`、`https://www.4399.com/flash/221389.htm`（Unity WebGL）、`https://www.7k7k.com/swf/27253.htm`，也可以直接粘 `.swf` 地址）后回车，弹出解析结果卡片，确认标题 / 分类 / 大小 / 尺寸后点「仅保存到本地」或「保存并启动」。输入普通文字则直接跳到本地游戏库搜索。
   - H5 / Unity 游戏的解析卡片会显示「游戏入口」地址与「H5 / Unity Web」标签，保存时按钮提示「正在抓取 H5 资源…」。资源多的游戏需要 15–60 秒。
   - 需要登录 4399 账号的 H5 页游（如三国杀等页游）在未登录时会提示「需要登录 4399 账号」：先到「在线游戏」页打开 4399 并登录一次，再回来保存。
2. **本地游戏**：所有游戏都是半宽横条，点击整条任意位置即启动（默认用内置兼容内核在独立窗口运行），最右侧删除按钮可删除（进回收站），删除左侧的心形可收藏；操作指南收在游戏窗口边缘的小把手里（标签可上下拖动、松手自动吸附到最近的左/右边缘，随游戏窗口一起关闭）。支持把电脑里的 `.swf` 文件直接拖进窗口导入，或点「导入 SWF」。
3. **在线游戏**：在应用内打开 4399、7k7k 等站点（点站点标签或地址栏输入网址）。页面按 100% 原始大小显示，比窗口宽时用底部的横向滚动条左右拖动；打开游戏页会自动对准游戏画面居中，右侧的操作指南拖过去即可查看。打开一个游戏页面后，右侧收起的「嗅探结果」窄栏会自动更新数量角标并闪动提示，点一下展开即可看到抓到的 SWF 文件（4399 页面里由解析器定位到的游戏也会自动补进去），点「保存到本地」收进本地库（标题取自当前页面标题）；右上角「嗅探并下载当前页游戏」会直接嗅探当前页面并把游戏本体下载到本地（支持 Flash 与 H5，不弹解析选择框，也不会自动打开游戏窗口）。点进 4399 / 7k7k 的单机游戏页时，应用会自动把游戏保存到本地但**不自动弹游戏窗口**；之后到「本地游戏」点击游戏条目即可。登录 4399 后登录态会长期保存，重启不用重新登录（登录 / 实名认证仍由 4399 账号侧校验，本项目不会绕过）。左侧导航底部的「收起侧栏」可以把主导航缩成图标栏，再次点击展开，两处收起状态都会记住。
4. **设置**：选择启动方式（默认「内置兼容内核」，只有手动切到「独立播放器 / Flash 浏览器」才会调用本机程序），查看检测到的 Flash 独立播放器 / 支持 Flash 的浏览器，手动指定程序路径，查看并打开数据目录。

## 播放方式

Flash 已停止分发，现代浏览器也不再自带 Flash 插件，所以「怎么播放」有三种方式，可在「设置 → 启动方式」里选择：

| 启动方式 | 说明 | 依赖 |
| --- | --- | --- |
| 内置兼容内核（默认） | 点「开始游戏」直接用内置的 Ruffle 离线兼容内核（`?engine=ruffle`）在独立窗口打开，操作指南在窗口边缘可拖动的小把手/窄面板里 | 无，开箱即用 |
| 独立播放器 | 切换到本机 Flash 独立播放器，直接 `flashplayer.exe <本地 game.swf>` 启动 | 本机 Flash 独立播放器 |
| Flash 浏览器 | 切换到 360 极速 / 安全、QQ、搜狗等仍支持 Flash 的浏览器，以 `--app=http://127.0.0.1:<端口>/play/<id>?engine=flash`（`--window-size=1024,768`）的应用窗口打开本地播放页 | 本机支持 Flash 的浏览器 |

- 默认就是「内置兼容内核」，点「开始游戏」不会先弹选择框；只有你在「设置 → 启动方式」里明确选了「独立播放器 / Flash 浏览器」，才会改用本机程序（没检测到时会弹出引导让你指定程序或回到内置内核）。旧版本 `prefs.json` 里的 `auto` 会在启动时自动迁移为内置内核。

- 运行时会检测常见安装位置（`C:\Program Files\Flash Player\flashplayer.exe`、`FlashPlayerProjector.exe`、桌面 / 下载目录的 `flashplayer.exe`，360 / QQ / 搜狗 / 2345 浏览器，macOS 的 `/Applications/Flash Player.app` 等）以及 `PATH`；也可以「选择程序…」手动指定。
- 本地播放页由应用内部的 HTTP 服务提供，只监听 `127.0.0.1` 的随机端口：
  - `GET /play/<id>?engine=flash|ruffle|h5&embed=1`：播放页（兼容模式加载 `/ruffle/ruffle.js`，用 `RufflePlayer.newest().createPlayer()` 播放 `/games/<id>/game.swf`；`engine=h5` 是带右侧指南伸缩框的 H5 壳页，iframe 指向本地 `/h5/<id>/...` 入口）。
  - `GET /games/<id>/game.swf`：本地 SWF，支持 `Range`。
  - `GET /cover/<id>`：本地封面；没有封面时返回按标题生成的 SVG 占位图。
  - `GET /guide/<id>`：手动从卡片菜单打开「操作指南」时用的独立说明小窗页面（支持系统浅色 / 深色）。
  - `GET /health`：健康检查。
- 操作指南内嵌在游戏播放页的小把手 + 窄面板里（`#fn-guide-tab` 竖排小标签 + `#fn-guide-panel` 抽屉，宽约 250px）：默认收起不挡画面；标签可上下拖动，松手自动吸附到最近的左/右边缘，位置记在 localStorage；点开从该侧滑出面板，`Esc` 或 ✕ 收起；关闭游戏窗口时指南一起关闭，不再自动弹出单独的指南窗口。需要单独对照时仍可从本地卡片 `···` 菜单 →「操作指南」打开独立小窗。播放页角落不显示「FlashNest / 全屏」等浮层字样。
- 内置兼容预览窗口打开前会读取 SWF 文件头里真实的舞台尺寸，按游戏实际宽高比开窗，并强制游戏缩放铺满整个窗口（`forceScale`），不再出现游戏缩在中间、四周一圈空白；兼容模式对大多数 AS1/AS2 经典小游戏可用。4399 的壳 SWF 会先拆出内嵌的真实游戏再播放；真正的 3D（Stage3D）游戏（如 4399《急速变色龙》）在 Ruffle 下无法运行，播放页会直接弹出提示「这个游戏需要本机 Flash 才能运行」，请在设置里改用本机 Flash 独立播放器或支持 Flash 的浏览器（如 360 极速浏览器）。
- **外链组件离线兼容（通用机制）**：保存/首次播放时会扫描游戏 SWF 里引用的外部 SWF 地址（`ext-deps.js`），得到外部组件站点（如 `www.miniclip.com`）；播放时用该站点域名作为本地播放页的虚拟域名，并在 `persist:play` 会话安装 `protocol.handle` 拦截：虚拟域名上的播放页/游戏/内核资源走本地，任意外站 SWF 请求依次用内置兼容垫片（`src/main/lib/compat/gatekeeper_as2.swf`，提供 `validateDomain` 恒通过的 `com.miniclip.gatekeeper.Gatekeeper`）、本地缓存（`ext-cache/`）、原站联网、互联网档案馆（Wayback）回源，最后兜底合法空 SWF。无需修改游戏文件，所有依赖已下线外部组件的同类老游戏都自动适用（如 4399 21674《二战前线2无敌版》可正常进入菜单并开始游戏）。
- 打开兼容预览 / H5 播放窗口前会把在线页的 4399 / 7k7k 登录 Cookie 同步到播放会话（退出在线账号后同步时会清掉旧 Cookie），需要登录的本地 H5 游戏不会提示未登录。
- **H5 / Unity WebGL 游戏**（`kind: 'h5'`）不经过以上任何 Flash 路径：打开一个带右侧指南伸缩框的本地壳页（`/play/<id>?engine=h5`），iframe 加载本地服务上的游戏入口，不需要 Flash 运行时，也与「启动方式」设置无关。

## 支持站点与解析原理

### 已适配站点

| 站点 | 输入形式 | 解析方式 |
| --- | --- | --- |
| 4399 | `https://www.4399.com/flash/<id>.htm`（或带 `_N` 的播放页） | 抓游戏页 → 找播放页 `_strGamePath` → 拼出 `https://s8.4399.com/4399swf/...` 真实页面（优先用页面里的 `webServer`）。若 `_strGamePath` 直接指向 `.swf`（如 43841《勇者之路》的 `/upload_swf/ftp2/haibo/20101207/4.swf`），就直接把它当游戏本体下载并解析加载器（不再当网页抓取，避免回退渲染时误存评论区小图标 SWF）。若页面标记 `isHTML5 = 1`、`_strGamePath` 是 `transfer.html` 页游中转页，或指向一个不含 SWF 引用的 `.html/.htm` 页面，则按 H5 游戏处理（保存时抓取全部网页资源）；否则取页面中的 SWF，再穿过加载器 |
| 7k7k | `https://www.7k7k.com/swf/<id>.htm` 或 `/flash/<id>.htm` | 统一请求 `/swf/<id>.htm` 页面，直接读取其中的 `flash.7k7k.com/...swf` |
| 任意小游戏站（通用适配器） | 页面链接 | 静态抓页面，提取 `<embed>` / `<object>` / `<param name="movie">` / 脚本里的 `.swf` 地址，并递归跟进同站 `<iframe>`（最多 2 层、每次最多 6 个）；静态解析失败时用隐藏的 `BrowserWindow` 渲染页面（等待 12 秒，收集 JS 执行后的 iframe / embed / meta）再试 |
| 直接 SWF 地址 | `https://.../game.swf` | 直接下载并按同样流程解析 |

解析结果统一进入 `ParseService`：标题、分类（按关键词归一化到冒险 / 益智 / 动作 / 双人 等）、封面、舞台尺寸、来源页面、真实 SWF 地址、加载器链。

### 加载器追踪

`resolveGameSwf()` 会按候选顺序下载 SWF：如果文件有效且不超过 1 MB，就把它当作可能的加载器，用 `extractSwfRefs()` 从字符串表里提取它引用的 `*.swf` 文件名，按同目录规则解析出 URL 后递归下载（深度最多 3 层、每个候选最多 8 个引用）。小加载器引用的有效 SWF 会被选为真正的游戏；最终返回的 `loaderChain` 会显示在解析结果弹窗里（「已自动穿过 N 层加载器」）。

### 嗅探

- **网络嗅探**：`SwfSniffer` 监听 `persist:online` 会话的 `webRequest.onCompleted`，过滤主框架与 `127.0.0.1`，匹配 `.swf` 路径或 `x-shockwave-flash` 响应；解析页面期间会暂停记录，避免把中间请求混进结果。
- **过滤占位/检测/辅助 SWF**：4399 等站点会请求几百字节的检测文件（如 `/jss/objtest.swf`）、极小画幅的辅助文件（如 `/flash/cell.swf`，550×12）以及评论区/页面组件的小图标 SWF（如 `/comment/img/up.swf`，约 21 KB）；`swf-filter.js` 会在解析候选提取、嗅探、保存与播放时忽略它们（`/jss/`、`/comment/` 路径，`objtest/detect/flashcheck/cell` 命名，小于 900 字节，或宽高小于 60 像素）。旧版本若已经误存了这种记录，下次保存会清掉坏记录；启动时也会把已经保存的站点界面 SWF 移入回收目录，点「开始游戏」时仍可重新解析成真实游戏文件（包括纠正成 H5 游戏）。
- **页面扫描**：由于没有 Flash 插件的 Chromium 不会真的去请求 `<embed>` 里的 SWF，主进程会在 webview 加载完成 / 子框架加载完成 / 停止加载 / 同页跳转时执行一段只读脚本，递归扫描主页面及所有内嵌 iframe，查找 `embed[src]`、`object[data]`、`param[name=movie]`、内联 `<script>` 里的 `.swf` 地址以及 `performance` 资源列表，把结果直接加入嗅探面板；4399 的游戏页本身不把 SWF 放进页面，则由解析器在自动保存/手动下载时把定位到的真实游戏补进嗅探列表。渲染层每 1.5 秒同步一次主进程列表并在初始化 / 导航完成时主动拉取，嗅探结果会自动刷新。嗅探项标题取当前页面标题，保存时按页面地址作为 Referer 下载并走同样的加载器解析。
- 嗅探只读取游戏文件地址，不读取 Cookie / 账号信息，也不会上传任何数据；嗅探列表只保存在内存里（最多 60 条），关掉应用即清空。

### H5 / HTML5 / Unity WebGL 游戏

4399 上有大量非 Flash 的网页游戏（纯 Canvas / JS、Cocos / Phaser、Unity WebGL 等），它们不产生 `.swf`，所以走一套单独的「运行时捕获 + 本地资源映射」流程（`src/main/lib/h5.js`）：

1. **解析**：`site4399.js` 判定为 H5 后返回 `{ kind: 'h5', entryUrl }`（`transfer.html?4399id=...&gameId=...` 页游会转换成 PC 端实际跳转的 `https://www.zxwyouxi.com/g/<gameId>`），解析弹窗直接展示入口地址；H5 草稿不下载任何资源，点保存才开始抓取。
2. **运行时捕获**：`captureH5()` 在隐藏的 `BrowserWindow` 里用在线会话（`persist:online`，共享你在「在线游戏」里的登录态与 Cookie）打开入口，同时监听该窗口的 `webRequest.onBeforeRequest` 记录所有请求，轮询各 frame 的 `performance` 资源条目判断完成情况：
   - 有请求还在下载（例如 60 MB 的 Unity `data.unityweb`）时会等到下载完成，再等网络安静 5 秒才结束；最长等 22 秒，有大文件在下载时最多等 75 秒。
   - 页面跳到 4399 登录 / SSO 页面时直接返回 `H5_LOGIN_REQUIRED`，提示先去「在线游戏」登录 4399。
3. **重新抓取**：隐藏窗口加载入口页时会带上来源页 / 站点首页的 Referer（4399 的 H5 入口页不带 Referer 会返回 `page err` 错误页，导致只抓到错误页、播放黑屏）；再把记录到的 URL（以及 DOM 里的 `script/link/img/source/video/audio/embed/object/iframe` 地址）用 `session.fetch` 带 Referer 重新下载一遍，**只保存游戏本体需要的资源**：百度 / CNZZ / TalkingData / 广告 SDK（mediav、gdtimg 等）、4399 统计脚本、平台评论 / 防沉迷 / 消息接口都会被过滤；空响应也跳过。默认上限：单文件 80 MB、总大小 350 MB、最多 1200 个文件。
4. **落盘**：每个资源按 `sha1(url).<ext>` 存到 `games/<id>/web/`，`web-map.json` 记录 `{ url, key: host+path+search, baseKey: host+path, contentType, size, file }`，入口资源标记 `entryKey`。
5. **本地运行**：本地服务新增
   - `GET /h5/<id>`：302 跳到入口页面在本地服务里的原始路径 `/h5/<id>/<host><入口路径>`；
   - `GET /h5/<id>/<host>/<path>?<query>`：按 `host+path+search`（或忽略查询串的 `baseKey`、或按入口 host 补齐的根路径）查 `web-map.json` 返回文件，支持 `Range`、`HEAD` 与 CORS；
   - 本地没有的资源，联网时会回源抓取并写回 `web-map.json` 与 `web/`（只允许入口 / 已保存资源所在的站点根域，避免变成任意代理）；断网时只依赖已保存资源。
6. **播放窗口**：`LauncherService.openH5()` 创建独立窗口和专属会话，通过 `webRequest.onBeforeRequest` 把页面里写死的绝对地址（CDN 脚本、字体、WASM 等）重定向回本地 `/h5/<id>/...`，以根路径写死的资源也会归到入口站点命名空间；CORS 预检与跨域接口响应头会做放行改写。快捷键：`F5` / `Ctrl+R` 刷新、`F11` 全屏、`Esc` 退出全屏，外链用系统浏览器打开。
7. **4399 h5mini 壳页面**：像「冰娃火娃之像素世界冒险」（`239825`）这类新版 H5，入口 `index.html` 只是 4399 的 h5mini 壳（动态从 `cdn.h5wan.4399sj.com` 加载壳脚本，再用 iframe 加载内层真实游戏页）。壳在 `127.0.0.1` 下会因为「当前地址并非在 4399 域下」的校验与接口鉴权无法启动，所以捕获完成后会识别壳页面，改以**内层真实游戏页面**（如 `gameIndex.html`）作为 `entryKey` / `playEntryUrl`，不保存壳脚本，本地播放时屏蔽 `h5mini` / `h5web-frame` / `h5api-interface.php` 请求；实测内层 Unity WebGL 游戏离线完整运行。
8. **实测样例**：`221389`《城市超跑竞速赛》捕获 7 个资源约 67.6 MB（`index.html`、`4399.js`、`Build/UnityLoader.js`、`.json`、`.wasm.code/.wasm.framework/.data.unityweb`），播放时全部请求都落在 `127.0.0.1`；`239825`《冰娃火娃之像素世界冒险》保存 19 个资源约 79.6 MB 并正常渲染出画面；`230973`《欢乐三国杀》等需登录页游在未登录时给出登录提示。

> 调试捕获过程可以设置环境变量 `FLASHNEST_H5_DEBUG=1`，主进程会打印捕获窗口结束时的资源统计、下载失败项以及播放窗口的重定向记录。

### 微信小游戏（本机缓存 / 官方实时搜索）

「微信小游戏」页最上方是「搜索微信游戏」搜索框（不搜索时默认不显示结果），下方是「本地游戏 / 小游戏缓存」两个可切换标签页：

- **本机微信缓存**：点「一键扫描本地微信小游戏」后，会扫描 `~/Library/Containers/com.tencent.xinWeChat/Data/Documents/app_data/radium/users/*/applet`（微信 4.x macOS 实测目录）、`radium/Applet`（macOS 旧版）、`~/.wxapplet`（3.x）、`%APPDATA%/Tencent/xwechat/radium/users/*/applet` 等常见位置，查找 `packages/<appid>/<版本>/*.wxapkg`，只保留主包（`__WITHOUT_MULTI_PLUGINCODE__.wxapkg` / `__APP__.wxapkg`）含 `game.js` 的小游戏并跳过普通小程序；游戏名与图标通过免认证的 `gamecenterpcwap/getpcappinfo` 接口补全并缓存 7 天。每项显示图标、版本、引擎（Cocos / Laya / Egret / 原生）、占用大小与缓存说明，点「添加到本地」后把主包与全部分包解包到 `games/wx_<appid>/wx/`，同时带上引擎插件与微信已缓存的运行数据（`wxdata/usr/gamecaches` / `__GAME_FILE_CACHE` 等），之后在本地游戏库直接离线启动。对 PC 端加密包（`V1MMWX` 开头）会按 appid 解密（含 PKCS7 填充处理），包内路径会做越界过滤。
- **搜索微信小游戏**：输入关键词后**按回车（Enter）才会发起搜索**，输入过程中只显示「按回车搜索」提示、不自动发请求（中文输入法选词时的回车也不会误触发），避免边输边搜被限频、排队卡顿。搜索直接调用微信游戏中心 H5 使用的官方接口 `POST /cgi-bin/gamecenterpcwap/getpcverticalsearch`（`search_type=2` 小游戏，参数 `search_key / parent_id / search_ctx / limit / search_type`），返回结构与微信一致：`block_list[].wxag_list.game_list[]` 里的 `app_info.base`（`appid / appname / icon_url / game_type_main_name / game_type_sub_name`）和 `app_info.detail`（`brief_intro` 简介），列表样式为左侧圆角图标、右侧游戏名（关键词高亮）、简介、分类标签，右端视状态显示「打开 / 添加到本地 / 下载」。实测匿名请求该搜索接口会返回 `{"errcode":40001,"errmsg":"invalid credential"}`，所以程序不再做匿名探测，**直接带本机微信客户端自己的会话参数请求**（只从本机微信 webview 缓存读取，不输入账号密码、不上传凭据），并严格限频（最短间隔 1.8 秒、每分钟最多 10 次、无后台轮询）。若本机没有可用会话会明确提示先在电脑微信里打开任意小游戏。
- **软件内直接下载（免开微信）**：搜索结果点「下载」（或点整条游戏条目）后，优先由内置的原生下载组件 `wx-dump`（开源项目 `wxapkg-cli` 的 `vendor/wx-dump`，Rust，MIT，打包在应用 `Resources/bin/wx-dump`，开发时也可用环境变量 `FLASHNEST_WXDUMP_BIN` 指定）完成：首次使用会在窗口内弹出二维码，用手机微信扫码并在手机上确认登录。**登录走 wx-dump 官方验证过的「真实浏览器 OAuth 传输 + Rust 换票入库」路径**（`src/main/lib/wxqrlogin.js` + 随包分发的 Rust 组件 `wx-login-helper`，源码与一键编译脚本见 `scripts/wx-dump-helper/wx-login-helper.rs`、`npm run prepare:wx-dump`）：先由独立 OLA 身份与原生 WSS 设备订阅（`wx-login-helper device`）保持长连接心跳，同时在隐藏的真实 Chromium `BrowserWindow`（全新内存会话分区）里取得官方 `yybClient-id`、写入 `guid`/`qimei36` 身份 Cookie，并在无业务脚本的静态页面上加载官方 OAuth iframe 展示二维码（避开应用宝首页 SPA 自跳错误页把二维码 iframe 销毁导致长轮询 `ERR_ABORTED` 的坑）。手机确认后浏览器拿到 `accesstoken`/`openid` Cookie，再由 `wx-login-helper finalize` 完成 `check_login → login_buffer → ManualAuth → fresh launch_buffer` 并把在线账号原子写入 `wx-dump` 账号库。纯 Rust HTTP 扫码换票曾被平台以 `403 / -107 / RC_NO_AUTH_ERR` 拒绝（上游 `docs/login-repair.md` 明确记载），已不再作为主路径。若微信侧已确认授权、但应用宝换票接口 `pcyyb_oauth` 返回 `HTTP 403 / code -105`（“您的账号存在登录风险，暂时无法登录PC应用宝”），属于**应用宝服务端对当前微信账号的临时风控**（实测与 Electron / 原生 Chrome / 官网登录 / Rust 原生换票无关，四种路径均会同样被拒），此时不会下发 `accesstoken` Cookie：主进程通过 `webRequest.onCompleted` 监听换票回调状态码在数秒内立即报错返回（`retryable:false`），前端明确展示风控原因并提示等待数小时至 24 小时冷却、不要连续重扫，不再让界面卡在“已扫码”状态空等数分钟；同时按上游 `oauth.rs` 不预置空 `accesstoken` Cookie。登录成功后账号凭证持久化保存在本机数据目录 `wx-dump/`（`account.json` 与 `accounts/`）——**之后下载任何小游戏、补齐缺失分包都会直接复用这份登录态，不再弹二维码，也不用打开电脑微信客户端**（凭证过期时才重新弹码；弹窗里可点「刷新二维码」，刷新/取消/关窗都会终止旧的登录子进程，不残留连接）。下载按 AppID 调 `download <appid> -o <数据目录>/wx-downloads/<appid> --concurrency 4 --resume` 拉取主包与全部分包，再用内置 `wxapkg.js` 解密/解包入库（支持 PC 端 `V1MMWX` 加密包）；下载过程中显示进度弹窗，**完成后自动切到微信「本地游戏」标签并直接打开游戏**。若组件不可用或平台下载失败，仍保留原兜底：Windows 走微信游戏中心启动协议 `WechatGameCenter://launch?appid=<appid>`；macOS 把微信切到前台并引导在微信里打开一次该游戏后自动从本机缓存导入。注：电脑微信客户端本身的登录态与微信开放平台包下载接口的凭证体系不同（前者是客户端私有长连协议，后者需要 App Store 小程序会话 `ManualAuth`），无法直接拿桌面客户端权限拉包，因此首次扫码一次不可避免，但一次扫码后长期复用。
- **防黑屏/卡加载：自动补齐缺失分包（不用扫码登录）**：本机微信缓存常常只下载了主包（`__WITHOUT_MULTI_PLUGINCODE__.wxapkg` / `__APP__.wxapkg`），`app-config.json` 里声明的 `code_0001`、`wasmcode` / `cocos-js` / 资源分包等实际不存在，Cocos / Unity 小游戏就会黑屏、卡在加载进度条或提示「本关加载异常」。补齐路径有三层，按顺序自动执行：**(1) 启动前先增量同步**——每次打开游戏（或点「刷新」重新入库）前先把电脑微信里新下载的分包 `.wxapkg`（如 `_subpackages_code_0001_.wxapkg`）与 `usr/gamecaches` 远程资源解包同步进已有游戏目录，所以「先在电脑微信里打开一次游戏 → 回 FlashNest 重进这一关」就能自动补齐；**(2) 运行时按需补齐**——`wx.loadSubpackage` 首次 404 时，运行时（`runtime.js`）会同步请求本地服务 `GET /wxgame-ensure-subpackage/<id>?name=<分包名>`，主进程立刻再扫一次电脑微信缓存把该分包解包进来并自动重试加载（这样不用重启游戏、不用重新添加记录）；仍未补齐则在画面底部给出明确提示（哪个分包缺、在微信里做什么能补齐，而不是只弹一句「加载异常」），绝不放行假装已经加载成功；**(3) 已登录 `wx-dump` 时兜底**——仍缺分包且账号仍在登录态时再从微信平台下载完整包解包（未登录不影响上面两步，也不会卡住启动）。运行时还会在跨分包按需 `require`（`ensureModuleFromServer`）同样触发按需补齐。
- **运行与去广告**：播放窗加载本地 `wxgame` 运行时（`src/vendor/wxgame/shim.js` + `runtime.js`），兼容 `define / require / requirePlugin / wx.loadSubpackage` 分包加载与 `wxfile://usr` 虚拟文件系统（优先读取导入的微信 `gamecaches` 缓存，避免依赖已失效的远程资源）。对 Unity 类小游戏额外提供 `WXWebAssembly`、`pluginEnv` 注入、引擎插件 `requirePlugin` 按需加载、`Content-Encoding: br` 自动解压（`.wasm.br` / 数据包）以及 `/wxgame-usr-sizes` 真实文件大小表，保证 Unity 小游戏保存到本地后也能正常出画面。广告相关接口全部空实现：`createRewardedVideoAd` / `createIncentiveVideoAd` / `createVideoAd` 的 `show()` 会立即以 `isEnded: true` 回调 `onClose`，也就是「看广告领奖励」的奖励直接发放、不播放广告；Banner / 插屏 / 格子 / 自定义广告都是空实现，主进程还会在网络层拦截常见微信广告域名。调试可设 `FLASHNEST_WX_DEBUG=1` 查看页面控制台日志。
- **离线运行时增强（解决黑屏、缩短加载、保留存档）**：
  - **brotli 压缩资源**：微信小游戏包内大量 `.json / .atlas / .lmat / .bin` 等资源是以 brotli 压缩存放的（首字节 `0x1b`），引擎通过 `wx.getFileSystemManager().readCompressedFile` 读取解压后的内容。运行时已实现 `readCompressedFile` / `readCompressedFileSync`，映射到本地 `/wxgame-br` 路由同步解压返回（带内存缓存），修复 Laya 等引擎报 `old package format` 后一直黑屏的问题。
  - **离线假后端**：游戏启动时发往外网的后端请求（登录 `getOpenID` 及 `openid / session_key / sk`、活动配置、资源清单、Unity 数据查询、统计上报等，包括实丰 SF SDK 的 `*.sfplay.net` 各接口）会被主进程与运行时统一重定向到本地假后端 `/wxmock`，由 `src/main/lib/wxmock.js` 按原接口的返回结构即时返回离线报文（例如 `getPlatformInfo4` 返回空数组、`app.sfplay.net/getOpenId` 的 `data` 为字符串、`yuema.sfplay.net/getOpenId` 的 `data` 为 `{openid, unionid}`），既不等待网络也不破坏游戏流程，修复因接口 415/结构不符导致 SDK 迭代报错卡在加载进度条的问题。
  - **离线云存档**：只依赖 `wx.cloud.callFunction` 保存进度的单机小游戏（`loadGameV2 / saveGameV2 / qaResetSave`），运行时按云函数的返回格式在本地 `localStorage` 模拟，首次读档按新玩家处理，之后的存档写在本机，重启后继续。
  - **独立持久化存档**：每款小游戏使用各自的会话分区 `persist:wxplay-<游戏 id>`（数据目录 `Partitions/` 下），`localStorage` 与 `wxfile://usr` 虚拟文件系统中的存档跨启动保留；超过 1 MB 的文件、插件临时目录（`__PLUGIN_TMP__`）与 WebGL 缓存 bundle 不写入持久化，避免占满存储配额或拖慢启动。
  - **Unity WebAudio 桥接**：Unity 官方转换插件会把 `window.AudioContext` 换成桥接 `wx.createWebAudioContext()` 的包装函数；此前垫片里的 `createWebAudioContext` 又去 `new window.AudioContext()`，造成无限递归，引擎判定「不支持 WebAudio」并让音频初始化报错（`Loading FSB failed`）。现在垫片在游戏脚本执行前保存原生 `AudioContext` 构造器供 `wx.createWebAudioContext()` 使用，Unity 游戏音频正常初始化。
  - **启动加载遮罩**：小游戏壳页会先显示带游戏名与转圈的加载页，游戏真正画出非黑画面后自动淡出。实现方式是包装 `requestAnimationFrame`，在每帧引擎渲染结束后采样主画布（Canvas2D 用 `getImageData`，WebGL 用 `readPixels`），45 秒兜底或用户点击/按键时也会收起，加载较慢的 Unity 游戏不再一直黑屏。
  - **键盘映射（方向键 / WASD）**：由独立模块 `src/vendor/wxgame/keyjoy.js`（纯状态机、有单测）实现「在屏幕中心按住并向目标方向拖动的虚拟摇杆」，两个方向键可组合成 8 方向。为避免斜向“抢键、错乱”采用三条简单规则：① 方向键 / WASD 一旦按下，在 `window` 捕获阶段 `preventDefault()` + `stopImmediatePropagation()` **吞掉键盘事件**，不再同时传给游戏自带的键盘监听——否则单方向时两套输入方向一致看不出来，一按斜向键盘与触摸两套方向各走各的就会抢键；② **每次方向变化（含单方向↔斜向切换）先 `touchEnd` 抬起旧触点，再在屏幕中心重新 `touchStart` 并直线拖到新方向点**（半程 `touchMove` → 终点 `touchMove`），绝不把手指从上一个方向点硬拽到下一个方向点，杜绝按位移增量计算方向的游戏收到横向/反向跳变；③ 斜向严格按 `1/√2` 归一化（半径 `max(36, min(宽,高)×0.14)`），对向键同时按住时自动抬手停住。注入方式为主进程 `src/main/lib/wxtouch.js` 走 DevTools 协议 `Input.dispatchTouchEvent` 的真实原生触摸（`Input.dispatchTouchEvent` 由主进程串行队列保证顺序），预加载探针确认可用后才启用，失败自动退回页面内合成触摸；窗口失焦 / 页面切后台自动抬手。
  - **加载速度说明**：Unity 类小游戏首次启动的几秒到十几秒停顿主要来自引擎首次编译 WebGL 着色器（`glGetProgramiv / glGetShaderiv`），属于 Unity WebGL 的固有开销，与网络请求无关；网络等待已由假后端即时响应，同一关卡第二次进入不会再重复编译那么久。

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
├── login-state.json      # 在线页 4399 / 7k7k 登录 Cookie 的本机备份（0600，启动时自动回填）
├── trash/                # 删除失败时的兜底回收目录
├── Partitions/           # 会话分区：wxplay-<游戏 id> 各自保存对应微信小游戏的本地存储与存档（微信页、在线页、本地播放页也各用独立分区）
└── games/
    ├── <Flash 游戏 id>/
    │   ├── game.swf      # 游戏文件（原样保存）
    │   ├── meta.json     # 该游戏的元数据（含 guide：操作指南 / 如何开始 / 游戏目标）
    │   └── cover.jpg|png|webp|gif  # 站点封面（可选）
    └── <H5 游戏 id>/
        ├── web/          # 抓取到的页面、脚本、图片、音频、WASM 等资源（文件名 = sha1(原始 URL).扩展名）
        ├── web-map.json  # 资源映射：原始 URL / host+path+search → web/ 文件，入口页 entryKey
        ├── meta.json     # 元数据（kind: 'h5'、entryUrl、h5Shell、playEntryUrl、fileCount 等）
        └── cover.jpg|png|webp|gif  # 站点封面（可选）
    └── wx_<appid>/       # 微信小游戏（kind: 'wxgame'）
        ├── wx/           # 解包后的主包与全部分包（wasmcode / wasmcode1 等）、引擎插件 __plugin__、游戏代码与资源
        ├── wxgame.json   # 元数据（appid、版本、引擎类型、分包与插件信息、入口配置）
        └── cover.png     # 游戏图标（可选）
```

H5 游戏的 `meta.json` 与 Flash 游戏共用同一个 `library.json` 索引，`kind: 'h5'` 时没有 `game.swf`，`exists` 由 `web-map.json` 是否存在决定；删除 H5 游戏会把整个 `games/<id>/` 目录（含 `web/`）一起移到系统回收站。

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
│   │   ├── wxplay-preload.js      # 微信小游戏播放窗口预加载：暴露键盘摇杆的真实触摸注入桥
│   │   └── lib/
│   │       ├── wxtouch.js         # 键盘虚拟摇杆 → 主进程向小游戏窗口注入真实触摸（DevTools Input.dispatchTouchEvent）
│   │       ├── swf.js             # SWF 文件头 / 解压 / 尺寸 / 加载器引用提取
│   │       ├── http.js            # 基于 Chromium 会话的 fetch、页面渲染兜底
│   │       ├── parse/             # 解析服务：index / html（含操作指南抽取）/ resolver / adapters(site4399, site7k7k, generic)
│   │       ├── library.js         # 保存草稿（SWF / H5）、保存嗅探项、导入 SWF、更新 / 删除
│   │       ├── h5.js              # H5 / Unity 游戏捕获、资源映射索引、过滤规则
│   │       ├── store.js           # library.json / prefs.json 与 games 目录
│   │       ├── server.js          # 本地播放页、/h5 资源服务与回源、/guide 指南页（127.0.0.1）
│   │       ├── guide.js           # 操作指南：独立小窗页面 + 游戏窗口右侧伸缩框组件
│   │       ├── runtime.js         # 检测 Flash 播放器 / 浏览器
│   │       ├── launcher.js        # 启动：兼容预览窗口 / 独立播放器 / Flash 浏览器 / H5 播放窗口（含外链兼容协议拦截）
│   │       ├── ext-deps.js        # 外链组件检测与解析：虚拟域名 + 垫片/缓存/存档回源/空 SWF 兜底
│   │       ├── compat/            # 内置兼容垫片（gatekeeper 门控组件）
│   │       ├── sniffer.js         # 在线页 SWF 嗅探（忽略占位/检测 SWF）
│   │       ├── swf-filter.js      # 过滤 /jss/objtest.swf 等非游戏 SWF
│   │       ├── swf-unwrap.js      # 拆 4399 壳 SWF（Pre918Loader / System4399Manager），取出内嵌真实游戏 + Stage3D 检测
│   │       ├── login.js           # 在线页登录 Cookie 备份 / 回填 / 播放会话同步
│   │       ├── wxgame.js          # 微信小游戏：本机缓存扫描、解密解包、引擎 / 图标识别、安装与运行缓存带出
│   │       ├── wxmock.js          # 微信小游戏离线假后端：登录 / 配置 / 资源清单等外网接口的本地离线响应
│   │       └── errors.js          # AppError 与对渲染层的错误格式化
│   ├── renderer/                  # 渲染进程（无框架、无构建）
│   │   ├── index.html             # 四页布局 + webview + 弹窗 / Toast 容器
│   │   ├── styles.css             # 完整设计系统与响应式样式
│   │   ├── icons.js               # 手写线性 SVG 图标集
│   │   └── app.js                 # 状态、页面渲染与全部交互
│   ├── vendor/ruffle/             # 离线兼容内核（Ruffle 0.8.0 的 js + wasm + 许可证）
│   ├── vendor/wxgame/             # 微信小游戏运行时：shim.js（微信 API 垫片 / 虚拟文件系统 / 持久化 / 假后端转发）与 runtime.js（引擎插件 / Unity 加载）
│   └── assets/                    # 窗口图标
├── scripts/
│   ├── make-icons.js              # 生成 png / ico / icns 图标
│   ├── capture-screenshots.js     # 启动真实应用自动截取 README 截图
│   └── e2e.js                     # 端到端冒烟测试（真实解析 4399 + 7k7k）
├── tests/                         # node:test 单元测试（swf / html / store / h5 / guide / login / sniffer / swf-unwrap / wxgame / wxsearch / wxtouch / wxmock / wxremote / keyjoy）
├── android/                       # 安卓版（Java，minSdk 21）：在线逛 4399/7k7k、保存到本地、Ruffle 离线播放
│   ├── app/src/main/java/com/flashnest/android/
│   │   ├── MainActivity.java      # 本地游戏 / 在线站点（WebView + 请求缓存 + 保存）/ 设置
│   │   ├── PlayActivity.java      # 全屏 WebView 播放（方向键 + 自定义虚拟按键 + 静音）
│   │   ├── LocalServer.java       # 127.0.0.1 极简 HTTP 服务（播放页 / Ruffle / 本地游戏文件）
│   │   ├── PlayPage.java          # 播放页 HTML（Ruffle + 虚拟按键 + 静音 + 按键设置面板）
│   │   ├── Saver.java / SaverH5.java  # 页内变量解析（_strGamePath / gameInfo.gamePath）、SWF 下载、H5 镜像保存
│   │   ├── NetCapture.java        # WebView 请求缓存（H5 离线重放 + SWF 嗅探）
│   │   └── GameStore.java         # games/<id>/meta.json 本地仓库
│   └── keystore/flashnest.jks     # 自签发布证书（密码 flashnest）
├── docs/screenshots/              # README 截图
├── .github/workflows/build.yml    # 三平台测试与打包工作流
├── LICENSE
└── README.md
```

## 软件内下载组件 wx-dump

「软件内下载」依赖开源 Rust 工具 `wx-dump`（`weiguanght/wxapkg-cli` 的 `vendor/wx-dump`，MIT）。仓库不包含体积较大的第三方源码与编译产物（见 `.gitignore` 的 `third_party/`），本地开发时按下面步骤准备；打包后的应用会把二进制放到 `Contents/Resources/bin/wx-dump` 与 `Contents/Resources/bin/wx-login-helper`（可用一键脚本 `npm run prepare:wx-dump` 自动打补丁并编译两个二进制）：

```bash
mkdir -p third_party && cd third_party
git clone https://github.com/weiguanght/wxapkg-cli.git
cd wxapkg-cli/vendor/wx-dump
rustup update stable   # 需要 rustc >= 1.88
cargo build --release -p wx-dump-cli --locked
# 再回到 FlashNest 仓库根目录执行 npm run prepare:wx-dump，编译扫码辅助组件 wx-login-helper
# 产物：target/release/wx-dump 与 target/release/wx-login-helper（也可用 FLASHNEST_WXDUMP_BIN / FLASHNEST_WX_LOGIN_HELPER 指定）
```

其它参考仓库（`StartWithAGun`、`wx-minigame-reverse`、`wedecode`、`weapp-container`）同样放在 `third_party/` 下仅作离线运行时与解包工具链参考。

## 安卓版

`android/` 是同一套思路的安卓版（Java，**不用任何第三方库**，minSdk 21 / Android 5.0 起，targetSdk 34），只做 4399 / 7k7k 两个站：

- **在线站点**：内置 WebView 以电脑版 UA 打开 4399 / 7k7k（登录、搜索、翻页都在网页里正常用，登录态保存在 App 的 WebView Cookie）。
- **保存到本地**：点右上角「保存到本地」 —— 4399 用页内 `_strGamePath` / `webServer` 拼出 SWF 地址；7k7k 用 `gameInfo.gamePath`；再兜底用 `embed/object/param` 和 WebView 实际请求到的 `.swf`。SWF 保存到 App 私有目录 `files/games/<id>/game.swf`。
- **H5 游戏**：浏览时 `shouldInterceptRequest` 会把请求到的资源顺手缓存在 `files/netcache`，保存 H5 时按 URL 目录结构镜像进 `files/games/<id>/h5/<host>/<path>`，离线用本地服务重放；页面里写死绝对地址的请求也会被播放页的 `shouldInterceptRequest` 映射回本地镜像。
- **离线播放**：App 内 127.0.0.1 的 `LocalServer` 提供 `/p/<id>` 播放页、`/r/*`（Ruffle，直接用仓库里的 `src/vendor/ruffle`）、`/g/<id>/*` 游戏文件、`/h5/<id>/*` H5 镜像。SWF 用 Ruffle 播放，断网可玩。
- **屏幕适配（重点）**：手机以「全屏、少窗口、少按钮」为原则。SWF 用 Ruffle 播放，Ruffle 初始化后读取舞台元数据自动把屏幕旋到横/竖屏；H5 游戏读取 iframe 里画布/文档尺寸自动定方向，内容尽量贴合屏幕、避免大黑边。右上角一个小圆钮拉出自适应工具条（返回 / 旋转 / 适应屏幕 / 隐藏，几秒自动收起），支持双指缩放。
- **虚拟按键（默认隐藏）**：方向键 + 自定义按键默认收起（简单点击/拖拽的 H5、Flash 游戏用不到），点右上角「按键」才展开；需键盘操作的游戏本版不重点适配（手机上没物理键盘）。
- **静音按钮**：播放页右上角「静音 / 取消静音」，写 Ruffle 播放器 `volume`。

构建（需要 JDK 17+ 与 Android SDK platform 34 / build-tools 34）：

```bash
export ANDROID_HOME=/usr/local/share/android-commandlinetools   # 换成你的 SDK 路径
cd android
./gradlew :app:assembleRelease   # 产物：app/build/outputs/apk/release/app-release.apk（自签证书 keystore/flashnest.jks）
adb install -r app/build/outputs/apk/release/app-release.apk
```

Ruffle 内核没有复制进 `android/`：`app/build.gradle` 把仓库里的 `src/vendor` 直接加进 assets 源目录，保证桌面版和安卓版用的是同一份 `ruffle.js` / wasm。

## 开发与测试

```bash
npm test            # 单元测试（含 keyjoy 方向键状态机、wxqrlogin 浏览器扫码登录与 wxremote 扫码组件、wxmock 微信小游戏本地假后端、wxtouch 触摸协议等，共 109 个用例）
npm run test:e2e    # 端到端：启动真实窗口，解析并保存 4399 17826 + 在线嗅探 7k7k 27253（需要联网）
npm run icons       # 重新生成图标（sharp + png-to-ico + macOS iconutil）
npm run screenshots # 重新生成 docs/screenshots 下的界面截图（需要联网）
```

`scripts/e2e.js` 的流程：首页粘贴 4399 链接 → 解析弹窗 → 保存 → 校验磁盘上的 `game.swf` 文件头 → 本地页搜索 / 取消筛选 → 收藏 → 重命名与改分类 → 点击开始游戏（默认直接用内置内核打开，不出现引导弹窗）→ 兼容内核窗口加载 `ruffle-player`，并校验右侧「操作指南」伸缩框展开/收起且没有独立指南窗口 → 校验本地 `/health`、`/play`、`/games/:id/game.swf` 路由 → 在线页打开 7k7k 游戏页（进入页面自动保存一份、不自动弹游戏窗口）→ 等待嗅探结果自动刷新 → 保存嗅探项并校验新游戏入库 / 去重 → 设置页渲染。可通过环境变量 `E2E_4399_URL`、`E2E_7K7K_URL` 替换测试页面，`KEEP_E2E=1` 保留临时数据目录，`E2E_SHOT_DIR` 保存过程截图。

H5 / Unity 游戏因为单个资源包可达几十 MB，没有放进默认的 `test:e2e` 冒烟流程，而是按需手工实测：粘贴 `https://www.4399.com/flash/221389.htm`（普通 Unity WebGL）或 `https://www.4399.com/flash/239825.htm`（带 h5mini 壳的 Unity WebGL）→ 解析弹窗显示「H5 / Unity Web」→ 保存并启动 → 检查 `games/<id>/web-map.json`、`web/` 文件数、播放窗口标题与画面；`https://www.4399.com/flash/230973.htm` 用于验证未登录时的登录提示。`tests/h5.test.js` 覆盖了 H5 的纯逻辑部分（资源键、追踪 / 广告 / 壳脚本过滤、索引查找、回源域名白名单、MIME / 扩展名、登录跳转识别）。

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
A：这类页面通常是游戏资源已经下架、地址失效，或站点对资源做了额外限制。可以稍后重试；也可以到「在线游戏」里直接打开这个游戏页，让嗅探器抓到页面实际请求的 `.swf` 再保存。

**Q：H5 / Unity 游戏保存时提示「这个 H5 游戏需要登录 4399 账号」？**
A：这是 4399 的登录型页游（如三国杀等），游戏入口会跳到 `u.4399.com/sso/...` 登录页。先在「在线游戏」页打开 4399 并登录一次（登录态保存在 `persist:online` 会话里），再回首页重新保存即可。

**Q：H5 游戏保存很慢、占空间很大？**
A：Unity WebGL 游戏的 `wasm` / `data` / `framework` 资源包本身就有几十 MB（实测 67–84 MB），保存时要真实加载一遍再全部下载回来，通常需要 15–60 秒；这是正常现象。保存完成后可以完全离线运行，播放窗口不会再访问原站点。

**Q：H5 游戏保存后能断网玩吗？会不会偷偷联网？**
A：已保存的资源（页面、脚本、图片、音频、模型、WASM）都从本机 `127.0.0.1` 加载，断网可以运行；保存时广告 / 统计脚本不会落盘。页面里如果有本地没有的接口或资源，联网时会尝试回源，断网时该请求直接失败，不影响已保存的主体内容。4399 h5mini 壳页面游戏会直接运行内层游戏并屏蔽壳脚本，因此壳上的登录、签到、评论、排行榜等平台功能不可用。

**Q：嗅探到的游戏为什么显示「大小未知」？**
A：页面扫描得到的地址还没有真正下载过，大小为空是正常的；点「保存到本地」时会下载、校验 SWF 文件头并解析加载器，保存成功后本地页会显示真实大小。

**Q：保存后的游戏还依赖原来的网站吗？**
A：不依赖。SWF 文件和封面都复制进了本地数据目录，播放走本机 `127.0.0.1` 的 HTTP 服务，断网也能启动。

**Q：为什么点「开始游戏」没有让我选启动方式？**
A：默认启动方式就是「内置兼容内核」，点了直接用独立窗口打开，操作指南在窗口右侧伸缩框里。想让本地游戏改用本机 Flash，到「设置 → 启动方式」切到「独立播放器」或「Flash 浏览器」即可，之后会一直按你的选择启动。

**Q：进入 4399 游戏页为什么没有自动弹出游戏窗口？**
A：进入单机游戏页面时应用只会自动把游戏本体保存到本地（Flash 与 H5 / HTML5 都会保存），不会自动打开独立游戏窗口，避免还没开始玩就加载卡顿。保存完成后到「本地游戏」点「开始游戏」即可；需要立即下载当前页游戏也可以点右上角「嗅探并下载当前页游戏」。返回上一页时也不会再自动弹窗。

**Q：内置内核打开一直是黑屏 / 空白怎么办？**
A：先确认不是误存了占位文件（旧版本误存的 `/jss/objtest.swf` 会在点开始时自动重解析修复）。如果换成真实文件仍然黑屏，通常是因为这款游戏用了内置 Ruffle 内核暂不支持的 AS3 / AVM2 / 3D 特效（例如 4399《急速变色龙》）；可在「设置 → 启动方式」改用本机 Flash 独立播放器或支持 Flash 的浏览器。依赖早已下线外部组件的老游戏（例如 4399 21674《二战前线2无敌版》依赖 Miniclip 的 gatekeeper 组件）已经由通用外链兼容机制自动处理：用原站虚拟域名 + 内置门控垫片/缓存/存档回源，正常进入游戏。

**Q：内置内核和本机 Flash 哪个好？**
A：内置内核开箱即用、无需安装，适合大多数早期和中等复杂度的小游戏；对 AS3、复杂滤镜或加载外部资源要求高的游戏，本机 Flash 独立播放器兼容性最好。

**Q：4399 登录状态能保存吗？重启会不会掉？**
A：会长期保存。在线页使用持久化的 `persist:online` 会话，同时把 4399 / 7k7k 相关 Cookie 备份到本机数据目录的 `login-state.json`；启动时会在网页打开前自动回填并把有效期至少延长到一年，Cookie 变化时也会立即更新备份。只要 4399 账号侧会话仍有效（在网页上没有被退出/风控下线），重启应用、换版本、Cookie 数据库意外丢失都能恢复。登录状态只保存在本机，不会同步到 GitHub；实名认证等账号状态由 4399 服务端校验，应用不会绕过。

**Q：可以把数据目录换到别的地方吗？**
A：可以。设置环境变量 `FLASHNEST_DATA_DIR` 指向任意目录；Windows 便携版会自动使用 exe 同级的 `FlashNestData`。整个目录可以直接备份、迁移。

**Q：微信小游戏的存档保存在哪里？重启应用会丢吗？**
A：每款小游戏使用独立的持久化会话分区 `Partitions/wxplay-<游戏 id>/`，`localStorage` 与虚拟文件系统里的存档跨启动保留，退出重开进度还在；超过 1 MB 的临时文件、插件临时目录与 WebGL 缓存 bundle 不写入持久化，避免占满配额或拖慢启动。

**Q：可以用键盘控制微信小游戏里的人物吗？**
A：可以。方向键（↑↓←→）或 W/A/S/D 会模拟在屏幕中心按住并朝对应方向（含四个斜向，共 8 方向）持续拖动，相当于虚拟摇杆，按住就会一直走、全部松开即停止；方向与屏幕上的上下左右一致。底层注入的是浏览器原生触摸事件（与真实手指触摸一致），Unity 小游戏也能正常持续移动；如果窗口调试通道不可用会自动退回页面内合成触摸。游戏本身支持的键盘操作以及鼠标拖动不受影响。

**Q：为什么有些微信小游戏（Unity 引擎）首次加载要等几秒到十几秒？**
A：主要耗时来自 Unity WebGL 首次编译着色器（CPU 采样中多为 `glGetProgramiv / glGetShaderiv`），属于引擎固有开销，与网络无关；网络等待已由本地离线假后端即时响应，同一关卡再次进入会明显加快。

**Q：应用需要联网吗？**
A：平时离线使用，只有解析链接和打开「在线游戏」页面时才会访问对应的游戏站。

## 已知限制与免责声明

- 小游戏站的页面结构会变化，站点适配器与通用解析都按「尽力而为」工作；遇到解析失败欢迎带上网址提 issue。
- Flash 游戏目前只对 4399、7k7k 与通用页面做了静态解析；**HTML5 / Unity WebGL 游戏目前只针对 4399 的页面格式做了适配**（其它站点的 H5 游戏暂未接入捕获流程）。
- H5 捕获依赖运行时真实加载：需要登录 4399 账号的页游在未登录时会提示先到在线页登录；有极少数 H5 游戏会把资源地址藏在加密脚本里或用非常规方式加载，可能漏抓部分动态资源，此时播放需要联网回源。
- 4399 新版 h5mini 壳页面游戏（如「冰娃火娃之像素世界冒险」）在本地会跳过壳直接运行内层游戏，登录、签到、评论、排行榜等平台接口不可用；壳页面若把真实游戏放在无法单独运行的页面里，可能只能保存而不能离线启动。
- 大型 Unity WebGL 游戏需要本机 GPU / WebGL 支持，且首次加载 60 MB 以上的资源包时启动会比 Flash 游戏慢；个别老显卡可能需要开启硬件加速。
- 内置的 Ruffle 兼容内核不能保证 100% 还原所有 Flash 游戏的行为；部分 AS3 / 3D 游戏（如《急速变色龙》）在 Ruffle 下黑屏或无法启动，请改用本机 Flash 独立播放器或仍支持 Flash 的浏览器。
- 登录 Cookie 的本机备份只用于保持你自己的登录状态；本站点要求的登录、实名认证、防沉迷等校验由站点服务端决定，本项目不提供、也不应被用于绕过这些校验。
- 本项目仅用于个人收藏与离线备份自己合法访问的网页小游戏，不提供游戏内容本身，也不绕过任何付费或登录限制；游戏版权归原开发商与发行方所有，请勿用于商业分发。

## 许可

[MIT](LICENSE) © 2026 FlashNest Contributors

内置第三方组件：[Ruffle](https://ruffle.rs/)（MIT / Apache-2.0，许可证见 `src/vendor/ruffle/`）、[Electron](https://www.electronjs.org/)（MIT）。
