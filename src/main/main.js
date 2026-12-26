'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const {
  app, BrowserWindow, ipcMain, dialog, shell, session, Menu,
} = require('electron');

const { Store } = require('./lib/store');
const { createHttpClient, ONLINE_PARTITION } = require('./lib/http');
const { ParseService } = require('./lib/parse');
const { LibraryService } = require('./lib/library');
const { createLocalServer } = require('./lib/server');
const { SwfSniffer } = require('./lib/sniffer');
const { LauncherService } = require('./lib/launcher');
const { LoginKeeper } = require('./lib/login');
const { captureH5 } = require('./lib/h5');
const { resolveExecutable } = require('./lib/runtime');
const { AppError, toPublicError } = require('./lib/errors');
const wxgame = require('./lib/wxgame');
const wxsearch = require('./lib/wxsearch');
const wxremote = require('./lib/wxremote');
const wxqrlogin = require('./lib/wxqrlogin');
const { registerWxTouchIpc } = require('./lib/wxtouch');

const APP_NAME = 'FlashNest';
app.setName(APP_NAME);
// 微信 Unity 代码分包（wasmcode1/wasmcode2）在主线程同步实例化时体积可能超过 8MB，
// 开启后 Chromium 才允许同步 WebAssembly.Instance/Module；仅影响本地可信游戏包。
try { app.commandLine.appendSwitch('enable-features', 'WebAssemblyUnlimitedSyncCompilation'); } catch { /* ignore */ }

if (process.platform === 'win32') {
  app.setAppUserModelId('com.flashnest.app');
}

let mainWindow = null;
let store = null;
let parser = null;
let http = null;
let library = null;
let localServer = null;
let sniffer = null;
let launcher = null;
let loginKeeper = null;

function wxCatalog() {
  return wxgame.loadCatalog(store.dataDir);
}

function wxInstalledMap() {
  const map = new Map();
  for (const g of store.getGames()) {
    if (g && g.kind === 'wxgame' && g.appid) map.set(g.appid, g);
  }
  return map;
}

function wxDecorateScan(scan) {
  const installed = wxInstalledMap();
  return {
    ...scan,
    games: (scan.games || []).map((g) => {
      const have = installed.get(g.appid);
      return { ...g, installed: !!have, installedId: have ? have.id : '' };
    }),
    wxInstalled: Array.from(installed.keys()),
  };
}

/** 全量重新扫描本机微信缓存（只在用户点「一键扫描 / 重新扫描」时调用）。 */
async function wxLocalScan() {
  const catalog = wxCatalog();
  const scan = wxgame.scanLocalGames({ catalog, dataDir: store.dataDir });
  // 用微信官方匿名资料接口补全真实游戏名 / 图标 / 横竖屏（失败不影响扫描）
  try {
    await wxgame.enrichLocalGames(scan.games, { dataDir: store.dataDir, http });
  } catch { /* ignore */ }
  wxgame.saveScanCache(store.dataDir, scan);
  return wxDecorateScan(scan);
}

/** 读取上次扫描缓存：进入微信页 / 搜索时直接用，不再全量扫描（避免卡顿）。 */
function wxCachedScan() {
  const cached = wxgame.loadScanCache(store.dataDir);
  return cached ? wxDecorateScan(cached) : null;
}

function resolveDataDir() {
  if (process.env.FLASHNEST_DATA_DIR) return path.resolve(process.env.FLASHNEST_DATA_DIR);
  if (process.env.PORTABLE_EXECUTABLE_DIR) return path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'FlashNestData');
  if (process.env.FLASHNEST_PORTABLE === '1') return path.join(path.dirname(app.getPath('exe')), 'FlashNestData');
  return app.getPath('userData');
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

// 在在线页的 webview 里扫描 DOM / 内联脚本 / 资源列表里出现的 .swf 地址。
// 未安装 Flash 插件的 Chromium 不会真的请求 <embed>/<object> 里的 SWF，
// 所以只靠网络请求嗅探会漏掉大部分网站；这里主动把页面里写明的 SWF 地址找出来。
const WEBVIEW_SCAN_SCRIPT = `(() => {
  const found = [];
  const seen = new Set();
  const add = (raw) => {
    if (!raw) return;
    try {
      let text = String(raw).trim().replace(/&amp;/g, '&').replace(/^['"]|['"]$/g, '');
      if (!text) return;
      const abs = new URL(text, location.href).href;
      if (!/^https?:/i.test(abs)) return;
      if (!/\\.swf(?:$|[?#])/i.test(abs)) return;
      if (seen.has(abs)) return;
      seen.add(abs);
      found.push(abs);
    } catch {}
  };
  for (const el of document.querySelectorAll('embed[src],object[data],param[name="movie" i][value],param[name="src" i][value]')) {
    add(el.getAttribute('src') || el.getAttribute('data') || el.getAttribute('value') || '');
  }
  try {
    for (const r of performance.getEntriesByType('resource')) add(r.name);
  } catch {}
  const patterns = [
    /https?:\\/\\/[^\\s"'<>\\\\]+?\\.swf(?:\\?[^\\s"'<>\\\\]*)?/gi,
    /["']((?:\\.\\.?\\/|\\/)?[^"'\\s<>\\\\]+\\.swf(?:\\?[^"'\\s<>\\\\]*)?)["']/gi,
  ];
  const reInline = /https?:\\/\\/[^\\s"'<>\\\\]+?\\.swf(?:\\?[^\\s"'<>\\\\]*)?/gi;
  try {
    for (const s of document.querySelectorAll('script:not([src])')) {
      const text = s.textContent || '';
      if (text.length > 400000 || !/\\.swf/i.test(text)) continue;
      let m;
      while ((m = reInline.exec(text))) add(m[0]);
    }
  } catch {}
  return { pageUrl: location.href, title: document.title || '', urls: found.slice(0, 24) };
})()`;

let lastScanAt = 0;
async function collectWebFrames(frame, out, depth = 0) {
  if (!frame || depth > 4) return;
  try {
    if (frame.url && /^https?:/i.test(frame.url)) out.push(frame);
  } catch {
    /* ignore */
  }
  let children = [];
  try {
    children = frame.frames || [];
  } catch {
    children = [];
  }
  for (const child of children) await collectWebFrames(child, out, depth + 1);
}

// 扫描 webview 的主文档以及所有内嵌 iframe（4399 的游戏页把 play.swf 放在 s8.4399.com 的 iframe 里）
async function scanWebview(contents) {
  try {
    if (!contents || contents.isDestroyed()) return;
    const now = Date.now();
    if (now - lastScanAt < 800) return;
    lastScanAt = now;
    const frames = [];
    try {
      await collectWebFrames(contents.mainFrame, frames);
    } catch {
      /* ignore */
    }
    const urls = [];
    let context = null;
    for (const frame of frames) {
      let info = null;
      try {
        info = await frame.executeJavaScript(WEBVIEW_SCAN_SCRIPT, false);
      } catch {
        info = null;
      }
      if (!info) continue;
      // 优先用顶层页面作为来源页/标题（与用户在地址栏看到的游戏页一致）
      if (!context || (!context.top && info.pageUrl === contents.getURL())) context = { ...info, top: info.pageUrl === contents.getURL() };
      if (Array.isArray(info.urls)) {
        for (const u of info.urls) {
          if (!urls.includes(u)) urls.push(u);
        }
      }
    }
    if (!context || urls.length === 0) return;
    // 如果子 frame 的地址才是真正带 SWF 的游戏页，仍把上下文页设为用户所在的主页面
    const topUrl = contents.getURL();
    let topInfo = null;
    try { topInfo = await contents.mainFrame.executeJavaScript(WEBVIEW_SCAN_SCRIPT, false); } catch { topInfo = null; }
    const pageUrl = (topInfo && topInfo.pageUrl) || (context && context.pageUrl) || topUrl || '';
    const title = (topInfo && topInfo.title) || (context && context.title) || '';
    sniffer.setContext({ pageUrl, title });
    for (const url of urls) sniffer.add({ url, size: 0, contentType: '', via: 'page' });
  } catch {
    // 页面还在跳转或 webview 已销毁时忽略
  }
}

function wrapHandler(channel, handler) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      const data = await handler(payload || {}, event);
      return { ok: true, ...(data && typeof data === 'object' ? data : { data }) };
    } catch (error) {
      if (!(error instanceof AppError)) console.error(`[${channel}]`, error);
      return { ok: false, error: toPublicError(error) };
    }
  });
}

function currentState() {
  return {
    games: store.getGames(),
    prefs: store.getPrefs(),
    stats: store.stats(),
    runtimes: launcher.getRuntimes(),
    serverBase: localServer ? localServer.urlFor('') : '',
    appInfo: {
      name: APP_NAME,
      version: app.getVersion(),
      platform: process.platform,
      dataDir: store.dataDir,
      isDev: !app.isPackaged,
      wxRemote: wxremote.isAvailable(),
    },
  };
}

// 软件内扫码登录会话：必须让 wx-dump login 单进程持续轮询到确认并保存账号
const wxLoginSessions = new Map();
let wxLoginSeq = 0;

function cancelAllWxLogins() {
  for (const rec of wxLoginSessions.values()) {
    if (!rec.outcome) {
      rec.outcome = { status: 'cancelled' };
      try { rec.handle.cancel(); } catch { /* ignore */ }
    }
  }
}

function registerIpc() {
  ipcMain.handle('app:state', async () => ({ ok: true, ...currentState() }));

  wrapHandler('parse:url', async ({ url }) => {
    sniffer.beginParse();
    try {
      const draft = await parser.parse(url);
      return { draft };
    } finally {
      sniffer.endParse();
    }
  });

  wrapHandler('library:saveDraft', async ({ token, draft }) => {
    sniffer.beginParse();
    try {
      return await library.saveDraft({ token, draft });
    } finally {
      sniffer.endParse();
    }
  });

  wrapHandler('library:saveSniffed', async (meta) => {
    sniffer.beginParse();
    try {
      return await library.saveSniffed(meta);
    } finally {
      sniffer.endParse();
    }
  });

  wrapHandler('library:play', async ({ id, options }) => launcher.play(id, options || {}));

  wrapHandler('library:update', async ({ id, patch }) => ({ game: await library.updateGame(id, patch) }));

  wrapHandler('library:guide', async ({ id }) => launcher.showGuide(id));

  wrapHandler('library:remove', async ({ id }) => {
    const result = await library.removeGame(id);
    return { ...result, state: currentState() };
  });

  wrapHandler('library:importDialog', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '导入本地 SWF 游戏',
      buttonLabel: '导入',
      properties: ['openFile'],
      filters: process.platform === 'win32'
        ? [{ name: 'Flash 游戏', extensions: ['swf'] }]
        : [{ name: 'Flash 游戏', extensions: ['swf', 'SWF'] }, { name: '所有文件', extensions: ['*'] }],
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true, results: [] };
    return { canceled: false, results: await library.importSwfFile(result.filePaths[0]) };
  });

  wrapHandler('library:importPaths', async ({ paths }) => {
    if (!Array.isArray(paths) || paths.length === 0) throw new AppError('INVALID_INPUT', '没有收到文件');
    const results = [];
    for (const filePath of paths.slice(0, 20)) {
      if (typeof filePath !== 'string' || !filePath) continue;
      try {
        results.push({ ok: true, ...(await library.importSwfFile(filePath)) });
      } catch (error) {
        results.push({ ok: false, error: toPublicError(error), fileName: path.basename(filePath) });
      }
    }
    return { results };
  });

  wrapHandler('library:reveal', async ({ id }) => {
    const game = store.getGame(id);
    if (!game) throw new AppError('NOT_FOUND', '本地库里没有这个游戏');
    const file = path.join(store.gameDir(id), game.fileName || 'game.swf');
    if (fs.existsSync(file)) shell.showItemInFolder(file);
    else shell.openPath(store.gameDir(id));
    return {};
  });

  wrapHandler('dialog:chooseExecutable', async ({ kind }) => {
    const isMac = process.platform === 'darwin';
    const isWin = process.platform === 'win32';
    const filters = isWin
      ? [{ name: '可执行程序', extensions: ['exe'] }]
      : isMac
        ? [{ name: '应用程序', extensions: ['app'] }, { name: '所有文件', extensions: ['*'] }]
        : [{ name: '所有文件', extensions: ['*'] }];
    const result = await dialog.showOpenDialog(mainWindow, {
      title: kind === 'browser' ? '选择支持 Flash 的浏览器' : '选择 Flash 独立播放器',
      buttonLabel: '选择',
      properties: isMac ? ['openFile', 'treatPackageAsDirectory'] : ['openFile'],
      filters,
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    const resolved = resolveExecutable(result.filePaths[0]);
    if (!resolved) throw new AppError('INVALID_PROGRAM', '这个路径不是可以直接运行的程序');
    return { canceled: false, path: resolved, fileName: path.basename(resolved) };
  });

  wrapHandler('prefs:update', async (patch) => {
    const allowed = {};
    if (patch && typeof patch === 'object') {
      if (['auto', 'player', 'browser', 'compatible'].includes(patch.launchMode)) allowed.launchMode = patch.launchMode === 'auto' ? 'compatible' : patch.launchMode;
      if (typeof patch.playerPath === 'string') {
        if (patch.playerPath === '') allowed.playerPath = '';
        else {
          const resolved = resolveExecutable(patch.playerPath);
          if (!resolved) throw new AppError('INVALID_PROGRAM', '找不到所选的 Flash 播放器，请重新选择');
          allowed.playerPath = resolved;
        }
      }
      if (typeof patch.browserPath === 'string') {
        if (patch.browserPath === '') allowed.browserPath = '';
        else {
          const resolved = resolveExecutable(patch.browserPath);
          if (!resolved) throw new AppError('INVALID_PROGRAM', '找不到所选的浏览器，请重新选择');
          allowed.browserPath = resolved;
        }
      }
      if (typeof patch.lastOnlineUrl === 'string' && /^https?:\/\//i.test(patch.lastOnlineUrl)) {
        allowed.lastOnlineUrl = patch.lastOnlineUrl;
      }
      if (['home', 'local', 'online', 'wx', 'settings'].includes(patch.lastPage)) allowed.lastPage = patch.lastPage;
      if (typeof patch.sidebarCollapsed === 'boolean') allowed.sidebarCollapsed = patch.sidebarCollapsed;
      if (typeof patch.sniffCollapsed === 'boolean') allowed.sniffCollapsed = patch.sniffCollapsed;
    }
    const prefs = store.updatePrefs(allowed);
    return { prefs, runtimes: launcher.getRuntimes(), stats: store.stats() };
  });

  wrapHandler('runtimes:get', async () => ({ runtimes: launcher.getRuntimes() }));

  wrapHandler('app:openDataDir', async () => {
    const err = await shell.openPath(store.dataDir);
    if (err) throw new AppError('OPEN_FAILED', '无法打开数据目录：' + err);
    return {};
  });

  wrapHandler('app:openExternal', async ({ url }) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new AppError('INVALID_URL', '只能打开 http/https 链接');
    await shell.openExternal(url);
    return {};
  });

  wrapHandler('sniff:list', async () => ({ items: sniffer.items }));

  wrapHandler('sniff:clear', async () => {
    sniffer.clear();
    return {};
  });

  // 解析器定位到的真实游戏（4399 等不把 SWF 直接放进页面，网络层嗅探不到）也补进嗅探结果列表
  wrapHandler('sniff:add', async (item) => {
    if (!item || !/^https?:\/\//i.test(String(item.url || ''))) return { items: sniffer.items };
    if (item.pageUrl || item.title) {
      sniffer.setContext({
        pageUrl: item.pageUrl || sniffer.context.pageUrl || '',
        title: item.title || sniffer.context.title || '',
      });
    }
    sniffer.add({ url: item.url, size: Number(item.size) || 0, contentType: '', via: 'parse' });
    return { items: sniffer.items };
  });

  wrapHandler('sniff:context', async (context) => {
    sniffer.setContext(context);
    return {};
  });

  // ---- 微信小游戏：本机扫描 / 添加 / 微信官方接口搜索 / 微信客户端下载 ----
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** macOS：把微信切到前台（若未运行则启动）。找不到微信时返回 false。 */
  function activateMacWeChat() {
    const tryOpen = (args) => new Promise((resolve) => {
      try {
        execFile('open', args, { timeout: 8000 }, (error) => resolve(!error));
      } catch {
        resolve(false);
      }
    });
    return tryOpen(['-b', 'com.tencent.xinWeChat']).then((ok) => (ok ? true : tryOpen(['-a', 'WeChat'])));
  }

  function wxStatusFor(appid, ctx) {
    const id = wxgame.wxIdFor(appid);
    const installed = (ctx.games || []).find((g) => g && g.kind === 'wxgame' && (g.id === id || g.appid === appid));
    if (installed) return { status: 'installed', installedId: installed.id };
    const local = ctx.localByAppid && ctx.localByAppid.get(appid);
    if (local) return { status: 'local', localVersion: local.version, localIcon: local.icon || '' };
    return { status: 'remote' };
  }

  wrapHandler('wx:scan', async () => {
    return await wxLocalScan();
  });

  wrapHandler('wx:scanCached', async () => {
    const cached = wxCachedScan();
    if (cached) return { ...cached, fromCache: true };
    return await wxLocalScan();
  });

  wrapHandler('wx:add', async ({ appid }) => {
    if (typeof appid !== 'string' || !appid) throw new AppError('INVALID_INPUT', '缺少小游戏 appid');
    const catalog = wxCatalog();
    const cached = wxgame.loadScanCache(store.dataDir);
    let item = cached && Array.isArray(cached.games) ? cached.games.find((g) => g.appid === appid) : null;
    if (!item) {
      // 缓存里没有：只检查这一个 appid，不重扫整个微信缓存
      const fresh = wxgame.scanLocalGames({ catalog, dataDir: store.dataDir, appid });
      item = fresh.games.find((g) => g.appid === appid) || null;
      if (item) {
        try { await wxgame.enrichLocalGames([item], { dataDir: store.dataDir, http }); } catch { /* ignore */ }
      }
    }
    if (!item) throw new AppError('NOT_FOUND', '本机微信缓存里找不到这个小游戏，可能已被清理，请重新扫描');
    // 解包/复制放到 worker 线程，避免界面卡死
    const result = await wxgame.installLocalGameAsync({ store, catalog, item });
    return { ...result, state: currentState() };
  });

  wrapHandler('wx:search', async ({ query }) => {
    const q = String(query || '').trim();
    const catalog = wxCatalog();
    // 搜索路径不扫描磁盘：本机状态直接读上次扫描缓存
    const cached = wxgame.loadScanCache(store.dataDir);
    const localByAppid = new Map((cached && Array.isArray(cached.games) ? cached.games : []).map((g) => [g.appid, g]));
    const ctx = { games: store.getGames(), localByAppid };
    if (!q) return { query: '', total: 0, results: [], source: 'wechat' };
    try {
      // 微信游戏中心官方接口实时搜索（带本机微信会话参数，已限频）
      const remote = await wxsearch.searchGames(q, { http, dataDir: store.dataDir, limit: 15 });
      const results = remote.results.map((r) => {
        const st = wxStatusFor(r.appid, ctx);
        return {
          ...r,
          ...st,
          icon: (st.status !== 'remote' && st.localIcon) || r.icon || '',
          appid: r.appid,
        };
      });
      return { query: q, total: results.length, results, source: 'wechat' };
    } catch (error) {
      // 搜索会话不可用时回退到本机/内置目录，并说明原因
      const fallback = wxgame.searchWxGames(q, { catalog, localByAppid, games: ctx.games });
      return {
        ...fallback,
        source: 'fallback',
        fallbackReason: (error && error.message) || '微信搜索暂不可用',
        fallbackCode: (error && error.code) || '',
      };
    }
  });

  wrapHandler('wx:remoteAccount', async () => {
    if (!wxremote.isAvailable()) return { available: false, loggedIn: false, account: null };
    const status = await wxremote.accountStatus({ dataDir: store.dataDir });
    return { available: true, ...status };
  });

  wrapHandler('wx:remoteLogin', async () => {
    if (!wxremote.isAvailable()) throw new AppError('WX_DUMP_MISSING', '当前版本缺少微信下载组件 wx-dump');
    // 已登录（含本机持久化保存的登录态）：直接复用，不再弹二维码
    const status = await wxremote.accountStatus({ dataDir: store.dataDir });
    if (status.loggedIn) {
      cancelAllWxLogins();
      return { loggedIn: true, account: status.account || null };
    }
    cancelAllWxLogins();
    // 优先走已验证的真实浏览器 OAuth 扫码 + Rust 换票入库路径；仅在缺辅助组件时退回纯 Rust 扫码
    const handle = wxqrlogin.resolveHelperBin()
      ? await wxqrlogin.startBrowserQrLogin({ dataDir: store.dataDir, waitSec: 240 })
      : await wxremote.startQrLogin({ dataDir: store.dataDir, waitSec: 240 });
    const gen = ++wxLoginSeq;
    const rec = { gen, handle, outcome: null };
    wxLoginSessions.set(gen, rec);
    while (wxLoginSessions.size > 12) wxLoginSessions.delete(wxLoginSessions.keys().next().value);
    handle.result.then(
      (out) => { rec.outcome = out || { status: 'error', message: '登录结果未知' }; },
      (err) => { rec.outcome = { status: 'error', message: (err && err.message) || String(err) }; },
    );
    return { loggedIn: false, gen, qrDataUrl: handle.qrDataUrl, expiresIn: handle.expiresIn };
  });

  wrapHandler('wx:remoteLoginPoll', async ({ gen }) => {
    const rec = wxLoginSessions.get(Number(gen) || 0);
    if (!rec) return { status: 'idle' };
    if (rec.outcome) return rec.outcome;
    const progress = (rec.handle && rec.handle.state && rec.handle.state.progress) || 'waiting';
    return { status: progress };
  });

  wrapHandler('wx:remoteLoginCancel', async ({ gen }) => {
    if (gen !== undefined && gen !== null) {
      const rec = wxLoginSessions.get(Number(gen) || 0);
      if (rec && !rec.outcome) {
        rec.outcome = { status: 'cancelled' };
        try { rec.handle.cancel(); } catch { /* ignore */ }
      }
    } else {
      cancelAllWxLogins();
    }
    return { cancelled: true };
  });

  // 从 FlashNest 的微信缓存列表里移除一项（不改动微信自身的缓存目录）
  wrapHandler('wx:removeCacheEntry', async ({ appid }) => {
    if (typeof appid !== 'string' || !appid) throw new AppError('INVALID_INPUT', '缺少小游戏 appid');
    const cached = wxgame.loadScanCache(store.dataDir);
    if (!cached || !Array.isArray(cached.games)) return { removed: false };
    const games = cached.games.filter((g) => g && g.appid !== appid);
    if (games.length === cached.games.length) return { removed: false };
    const next = { ...cached, games };
    wxgame.saveScanCache(store.dataDir, next);
    return { removed: true, scan: wxDecorateScan(next) };
  });

  /** 把 wx-dump 从微信平台下载的 *.wxapkg 解包入库（走 worker，不卡界面）。 */
  async function installRemoteDownload(id, dl, meta = {}) {
    const catalog = wxCatalog();
    const entry = catalog.get(id) || {};
    let info = null;
    try { info = await wxgame.fetchAppInfo(id, http); } catch { info = null; }
    const name = (meta && meta.name) || (info && info.app_name) || entry.name || '微信小游戏';
    const desc = (meta && meta.desc) || (info && info.desc) || entry.desc || '';
    const icon = (meta && meta.icon) || (info && info.app_icon) || entry.icon || '';
    const orientation = (info && info.orientation) || (meta && meta.orientation) || '';
    const item = {
      appid: id,
      version: dl.version ? String(dl.version) : '',
      name,
      desc,
      icon,
      orientation,
      pkgFiles: dl.files,
      root: '',
      usrDir: '',
      iconFile: '',
    };
    const map = new Map([[id, { ...entry, appid: id, name, desc, icon }]]);
    const result = await wxgame.installLocalGameAsync({ store, catalog: map, item });
    try {
      await wxgame.downloadEntryCover({ store, http, game: result.game, entry: { icon }, fallbackIconFile: '' });
    } catch { /* 封面失败不影响游戏 */ }
    return result;
  }

  wrapHandler('wx:download', async ({ appid, orientation, name: itemName, icon: itemIcon }) => {
    if (typeof appid !== 'string' || !/^wx[0-9a-f]{16}$/i.test(appid)) {
      throw new AppError('INVALID_INPUT', '缺少正确的小游戏 appid');
    }
    const id = appid.toLowerCase();
    const catalog = wxCatalog();
    const existing = wxgame.findExistingGame(store, id);
    if (existing && fs.existsSync(path.join(store.gameDir(existing.id), 'wx', 'game.js'))
      && wxgame.listMissingSubpackages(path.join(store.gameDir(existing.id), 'wx')).length === 0) {
      return { game: existing, duplicate: true, state: currentState() };
    }
    const scanOnce = () => {
      try { return wxgame.scanLocalGames({ catalog, dataDir: store.dataDir, appid: id }); } catch { return { games: [] }; }
    };
    const cached = wxgame.loadScanCache(store.dataDir);
    let item = cached && Array.isArray(cached.games) ? cached.games.find((g) => g.appid === id) : null;
    if (!item) item = scanOnce().games.find((g) => g.appid === id) || null;
    let remoteFailure = null;
    // 优先走 wx-dump：软件内扫码登录后直接从微信平台下载完整的主包 + 全部分包，不必打开微信
    if (wxremote.isAvailable()) {
      const status = await wxremote.accountStatus({ dataDir: store.dataDir });
      if (status.loggedIn) {
        let dl = null;
        try {
          dl = await wxremote.downloadPackages(id, {
            dataDir: store.dataDir,
            outDir: path.join(store.dataDir, 'wx-downloads', id),
          });
        } catch (error) {
          if (error instanceof AppError && error.code === 'WX_LOGIN_REQUIRED') throw error;
          remoteFailure = error instanceof AppError ? error : null;
        }
        if (dl) {
          const meta = {
            name: itemName || (item && item.name) || '',
            icon: itemIcon || (item && item.icon) || '',
            orientation: orientation === 1 || orientation === '1' ? 'portrait' : orientation === 0 || orientation === '0' ? 'landscape' : '',
          };
          const result = await installRemoteDownload(id, dl, meta);
          return { ...result, source: 'remote', state: currentState() };
        }
        // 平台下载失败且本机缓存也没有包：直接返回平台失败原因，不再空等
        if (!item) throw remoteFailure || new AppError('WX_DOWNLOAD_FAILED', '微信平台没有返回这个游戏的安装包');
      } else if (!item) {
        throw new AppError('WX_LOGIN_REQUIRED', '需要先扫码登录微信账号，登录后会自动下载这个小游戏');
      }
    }
    if (!item && process.platform === 'darwin') {
      // macOS 版微信没有注册 WechatGameCenter 协议（那是 Windows 微信游戏中心的启动协议），
      // 无法从外部直接拉起小游戏；改为把微信切到前台，由用户在微信里打开一次这个游戏，
      // 微信会把代码包下载到本机缓存，这里轮询检测到后自动导入。
      const activated = await activateMacWeChat();
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        await sleep(1500);
        item = scanOnce().games.find((g) => g.appid === id) || null;
        if (item) break;
      }
      if (!item) {
        throw new AppError(
          activated ? 'WX_DOWNLOAD_TIMEOUT' : 'WX_LAUNCH_FAILED',
          activated
            ? '没有等到微信下载完成：请在微信里搜索并打开一次这个游戏（确保微信已登录），打开后本应用会自动导入'
            : '没有找到 Mac 版微信：请先安装并登录微信，或在微信里打开一次这个游戏后再回来扫描',
        );
      }
    } else if (!item) {
      // 用 PC 微信游戏中心自己的协议让本机微信打开一次该小游戏（官方 H5 点「开始游戏」同款），
      // 微信客户端会自行下载代码包到 radium 缓存；只由用户点击触发一次，不自动重试。
      let orient = orientation === 1 || orientation === '1' ? 1 : orientation === 0 || orientation === '0' ? 0 : -1;
      if (orient < 0) {
        const infoCache = wxgame.loadAppInfoCache(store.dataDir)[id];
        const known = infoCache && infoCache.orientation;
        if (known) orient = known === 'portrait' ? 1 : 0;
      }
      if (orient < 0) {
        try {
          const info = await wxgame.fetchAppInfo(id, http);
          if (info && info.orientation) orient = info.orientation === 'portrait' ? 1 : 0;
        } catch { /* 查不到就按横屏参数尝试 */ }
      }
      const launchUrl = wxsearch.buildLaunchUrl(id, orient === 1 ? 1 : 0);
      try {
        await shell.openExternal(launchUrl);
      } catch {
        throw new AppError('WX_LAUNCH_FAILED', '无法调起本机微信，请确认已安装并登录微信');
      }
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        await sleep(1000);
        item = scanOnce().games.find((g) => g.appid === id) || null;
        if (item) break;
      }
    }
    if (!item) {
      throw new AppError('WX_DOWNLOAD_TIMEOUT', '微信没有返回这个游戏的安装包（可能该游戏已下架、电脑端不支持，或微信未登录）。可以先在微信里打开一次这个游戏，再回来重新扫描');
    }
    // 用微信官方资料接口补全名称 / 图标后再入库
    try {
      await wxgame.enrichLocalGames([item], { dataDir: store.dataDir, http });
    } catch { /* ignore */ }
    const entry = catalog.get(id) || {};
    const result = await wxgame.installLocalGameAsync({ store, catalog: new Map([[id, { ...entry, appid: id }]]), item });
    try {
      const iconUrl = /^https?:/i.test(item.icon || '') ? item.icon : (entry.icon || '');
      await wxgame.downloadEntryCover({ store, http, game: result.game, entry: { icon: iconUrl }, fallbackIconFile: item.iconFile });
    } catch { /* 封面失败不影响游戏 */ }
    return { ...result, state: currentState() };
  });
}

function createMainWindow() {
  const saved = store.getPrefs().windowBounds;
  const width = saved && saved.width >= 1020 ? Math.min(saved.width, 1800) : 1240;
  const height = saved && saved.height >= 680 ? Math.min(saved.height, 1200) : 820;

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 1020,
    minHeight: 680,
    show: false,
    backgroundColor: '#f1f4f0',
    title: `${APP_NAME} · 小游戏盒`,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      spellcheck: false,
    },
  });

  if (saved && saved.x !== undefined && saved.y !== undefined) {
    try {
      mainWindow.setPosition(Math.round(saved.x), Math.round(saved.y));
    } catch {
      // 屏幕布局变化时忽略旧坐标
    }
  }

  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    if (params.partition !== ONLINE_PARTITION) params.partition = ONLINE_PARTITION;
    if (!/^https?:\/\//i.test(params.src || '')) {
      // 允许初始空白页；真正加载前由渲染层设置 https 地址
      if (params.src && params.src !== 'about:blank') event.preventDefault();
    }
  });

  mainWindow.on('close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        if (!mainWindow.isMinimized()) {
          const bounds = mainWindow.isMaximized() || mainWindow.isFullScreen() ? mainWindow.getNormalBounds() : mainWindow.getBounds();
          store.updatePrefs({ windowBounds: bounds });
        }
      } catch {
        // ignore
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    if (process.platform === 'win32' || process.platform === 'linux') Menu.setApplicationMenu(null);

    store = new Store(resolveDataDir());
    store.init();

    const onlineSession = session.fromPartition(ONLINE_PARTITION);
    // 长期保存 4399 / 7k7k 等站点的登录 Cookie：启动时回填，之后每次变化都备份到数据目录
    loginKeeper = new LoginKeeper();
    await loginKeeper.init(onlineSession, resolveDataDir());
    sniffer = new SwfSniffer({ session: onlineSession, send: sendToRenderer });
    http = createHttpClient(onlineSession, {
      onRenderStart: () => sniffer.beginParse(),
      onRenderEnd: () => sniffer.endParse(),
    });
    parser = new ParseService(http);
    library = new LibraryService({
      store,
      http,
      parser,
      trashItem: async (target) => shell.trashItem(target),
      // H5 抓取复用在线会话（用户在「在线游戏」页登录过 4399 后，保存需要登录的 H5 页游也能带上登录态）
      captureH5: async (entryUrl, options = {}) => {
        sniffer.beginParse();
        try {
          return await captureH5(entryUrl, {
            http,
            session: onlineSession,
            referer: options && options.referer ? options.referer : '',
          });
        } finally {
          sniffer.endParse();
        }
      },
    });
    // 启动时清掉历史重复保存的卡片和被误存的站点界面 SWF（移入回收目录，不直接删除）
    try {
      await library.dedupeSavedGames();
    } catch {
      // 清理失败不影响启动
    }
    localServer = createLocalServer({
      store,
      vendorDir: path.join(__dirname, '..', 'vendor', 'ruffle'),
      // 本地缺失的 H5 资源在联网时回源抓取并写回缓存
      fetchRemote: async (url, referer) => {
        const got = await http.fetchBinary(url, { referer, timeout: 45000, maxBytes: 160 * 1024 * 1024 });
        return { buffer: got.buffer, contentType: got.contentType };
      },
    });
    await localServer.start();
    launcher = new LauncherService({ store, localServer, http });
    sniffer.attach();

    app.on('web-contents-created', (_event, contents) => {
      if (contents.getType() !== 'webview') return;
      contents.setWindowOpenHandler(({ url }) => {
        // 很多小游戏站用 <base target="_blank"> / window.open 开新窗口，
        // 在在线页里统一改为当前 webview 打开；放到下一轮事件循环再加载，避免请求被同步丢弃
        if (/^https?:\/\//i.test(url)) {
          setImmediate(() => {
            if (!contents.isDestroyed()) contents.loadURL(url).catch(() => {});
          });
        }
        return { action: 'deny' };
      });
      const rescan = () => { if (sniffer && sniffer.parsingDepth === 0) scanWebview(contents); };
      contents.on('did-finish-load', rescan);
      contents.on('did-frame-finish-load', rescan);
      contents.on('did-stop-loading', rescan);
      contents.on('did-navigate-in-page', (_e, _url, isMainFrame) => { if (isMainFrame) rescan(); });
    });

    registerIpc();
    registerWxTouchIpc();
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    cancelAllWxLogins();
    if (loginKeeper) loginKeeper.flush().catch(() => {});
    try {
      session.fromPartition(ONLINE_PARTITION).cookies.flushStore().catch(() => {});
    } catch { /* ignore */ }
    if (launcher) launcher.closeAll();
    if (localServer) localServer.stop().catch(() => {});
  });
}

process.on('unhandledRejection', (error) => {
  console.error('[unhandledRejection]', error);
});
