'use strict';

// 小游戏上报 / 统计 / 登录 / 配置类接口域名：统一交给本地假后端快速应答
const WX_MOCK_HOST_RE = /(^|\.)(datanexus\.qq\.com|gravity-engine\.com|flysheep\.com|sfplay\.net|tencentscf\.com|cdp\.cloud\.unity\.cn|umeng\.com|growingio\.com|thinkingdata\.cn|gameanalytics\.com)$/i;

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { BrowserWindow, screen, session, shell, net, ipcMain } = require('electron');
const { detectRuntimes } = require('./runtime');
const { AppError } = require('./errors');
const { buildH5Index } = require('./h5');
const { USER_AGENT, ONLINE_PARTITION } = require('./http');
const { syncLoginCookies } = require('./login');
const { extractGuide } = require('./parse/html');
const { unwrapSwf, needsMiniclipGate } = require('./swf-unwrap');
const { detectExternalDeps, resolveExternalSwf, emptySwf } = require('./ext-deps');
const { parseSwfHeader } = require('./swf');
const wxgame = require('./wxgame');
const wxmock = require('./wxmock');
const wxremote = require('./wxremote');

// 播放页静音按钮：页面（play-preload.js / wxplay-preload.js）通过 IPC 让主进程把该窗口整体静音
let playAudioIpcInstalled = false;
function installPlayAudioIpc() {
  if (playAudioIpcInstalled) return;
  playAudioIpcInstalled = true;
  ipcMain.on('play:set-muted', (event, muted) => {
    try {
      const wc = event && event.sender;
      if (wc && !wc.isDestroyed()) wc.setAudioMuted(!!muted);
    } catch { /* ignore */ }
  });
  ipcMain.on('play:get-muted', (event) => {
    try {
      event.returnValue = !!(event.sender && !event.sender.isDestroyed() && event.sender.isAudioMuted());
    } catch {
      event.returnValue = false;
    }
  });
}

class LauncherService {
  constructor({ store, localServer, http }) {
    installPlayAudioIpc();
    this.store = store;
    this.localServer = localServer;
    this.http = http || null;
    this.playWindows = new Map();
    this.guideWindows = new Map();
    this.guideFetching = new Map();
    this.guideMiss = new Set();
    this.lastRuntimes = null;
    // 老游戏外链兼容：正在使用虚拟域名的站点集合，以及协议拦截是否已安装
    this.compatHosts = new Set();
    this.playProtocolInstalled = false;
  }

  /**
   * 给内置内核播放会话（persist:play）安装通用外链兼容协议处理器：
   * - 虚拟域名（如 www.miniclip.com）上的本地播放页/游戏/内核资源转发到本地服务；
   * - 任意外站 SWF（老门控组件/统计/排行榜等）走 resolveExternalSwf：内置垫片 → 缓存 → 联网/存档站 → 空 SWF 兜底；
   * - 其余请求保持正常联网。
   * 该机制是通用的，所有检测到外链组件依赖的游戏自动启用，不需要逐个改游戏。
   */
  async ensurePlayProtocol() {
    if (this.playProtocolInstalled) return;
    this.playProtocolInstalled = true;
    const ses = session.fromPartition('persist:play');
    const handler = async (request) => {
      const u = (() => { try { return new URL(request.url); } catch { return null; } })();
      if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
        return net.fetch(request, { bypassCustomProtocolHandlers: true });
      }
      const host = u.hostname.toLowerCase();
      const localBase = this.localServer.urlFor('');
      const localHost = new URL(localBase).hostname.toLowerCase();
      if (host === localHost || host === '127.0.0.1' || host === 'localhost') {
        return net.fetch(request, { bypassCustomProtocolHandlers: true });
      }
      const isAppPath = /^\/(?:play|games|ruffle|guide|cover|api)(?:\/|$)/.test(u.pathname) || u.pathname === '/favicon.ico';
      if (isAppPath && this.compatHosts.has(host)) {
        const gm = /^\/games\/([a-z0-9_\-]+)\/([A-Za-z0-9_.\-]+\.swf)$/i.exec(u.pathname);
        if (gm) {
          // 游戏本体/同目录 SWF 直接读本地文件，避免大文件再经本地服务转一圈
          const game = this.store.getGame(gm[1]);
          if (game) {
            const reqFile = gm[2];
            const fp = reqFile === 'game.swf'
              ? path.join(this.store.gameDir(game.id), game.fileName || 'game.swf')
              : path.join(this.store.gameDir(game.id), reqFile);
            try {
              const buf = await fsp.readFile(fp);
              return new Response(buf, {
                status: 200,
                headers: {
                  'Content-Type': 'application/x-shockwave-flash',
                  'Content-Length': String(buf.length),
                  'Access-Control-Allow-Origin': '*',
                  'Cache-Control': 'no-cache',
                },
              });
            } catch {
              /* fallthrough to local server */
            }
          }
        }
        try {
          return await net.fetch(localBase + u.pathname + u.search, { bypassCustomProtocolHandlers: true });
        } catch {
          /* fallthrough */
        }
      }
      if (/\.swf$/i.test(u.pathname) || /\/swfcontent\/components\//i.test(u.pathname)) {
        let ext;
        try {
          ext = await resolveExternalSwf(request.url, {
            cacheDir: path.join(this.store.dataDir, 'ext-cache'),
            referer: (request.headers && typeof request.headers.get === 'function' && request.headers.get('referer')) || '',
          });
        } catch {
          ext = { buffer: emptySwf() };
        }
        return new Response(ext.buffer, {
          status: 200,
          headers: {
            'Content-Type': 'application/x-shockwave-flash',
            'Content-Length': String(ext.buffer.length),
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
          },
        });
      }
      try {
        return await net.fetch(request, { bypassCustomProtocolHandlers: true });
      } catch {
        return new Response('', { status: 502 });
      }
    };
    try {
      ses.protocol.handle('http', handler);
      ses.protocol.handle('https', handler);
    } catch {
      this.playProtocolInstalled = false;
    }
  }

  /**
   * 取游戏的「操作指南 / 如何开始 / 游戏目标」等说明。
   * 新保存的游戏在保存时已经写进 meta.guide；旧游戏在首次播放时联网补抓并缓存到本地。
   */
  async ensureGuide(game) {
    if (game && game.guide && Array.isArray(game.guide.sections) && game.guide.sections.length) return game.guide;
    if (!game) return null;
    if (this.guideMiss.has(game.id)) return null;
    const pageUrl = (game.source && game.source.pageUrl) || '';
    if (!/^https?:\/\//i.test(pageUrl) || !this.http || typeof this.http.fetchText !== 'function') return null;
    if (this.guideFetching.has(game.id)) return this.guideFetching.get(game.id);
    const task = (async () => {
      try {
        const page = await this.http.fetchText(pageUrl, { referer: pageUrl, timeout: 8000 });
        const guide = extractGuide((page && page.html) || '');
        if (guide && guide.sections.length) {
          const updated = this.store.updateGame(game.id, { guide });
          this.store.writeGameMeta(updated).catch(() => {});
          return guide;
        }
      } catch {
        // 离线或页面打不开：保留已有信息，不影响游戏本身启动
      }
      this.guideMiss.add(game.id);
      return null;
    })();
    this.guideFetching.set(game.id, task);
    try {
      return await task;
    } finally {
      this.guideFetching.delete(game.id);
    }
  }

  /** 把操作指南悬浮窗放到游戏窗口旁边（右侧优先，空间不够放左侧，再不行贴屏幕内） */
  placeGuideBeside(win, anchor) {
    if (!win || win.isDestroyed()) return;
    let area;
    let anchorBounds = null;
    if (anchor && !anchor.isDestroyed()) {
      try {
        anchorBounds = anchor.getBounds();
      } catch {
        anchorBounds = null;
      }
    }
    try {
      area = anchorBounds ? screen.getDisplayMatching(anchorBounds).workArea : screen.getPrimaryDisplay().workArea;
    } catch {
      return;
    }
    const [w, h] = win.getSize();
    let x;
    let y;
    if (anchorBounds) {
      const gap = 12;
      const leftLimit = area.x + 8;
      const rightLimit = area.x + area.width - 8;
      if (anchorBounds.x + anchorBounds.width + gap + w <= rightLimit) {
        // 1) 游戏窗口右侧放得下
        x = anchorBounds.x + anchorBounds.width + gap;
      } else if (anchorBounds.x - gap - w >= leftLimit) {
        // 2) 左侧放得下
        x = anchorBounds.x - gap - w;
      } else if (anchorBounds.width + gap + w <= rightLimit - leftLimit) {
        // 3) 两侧都放不下但屏幕整体能容纳：把游戏窗口靠左挪一点，给指南腾出位置
        try {
          anchor.setPosition(leftLimit, anchorBounds.y);
          anchorBounds.x = leftLimit;
        } catch {
          // 挪动失败就按原位置继续
        }
        x = anchorBounds.x + anchorBounds.width + gap;
      } else {
        // 4) 屏幕实在太窄：贴右边缘，允许少量遮挡
        x = rightLimit - w;
      }
      y = anchorBounds.y + Math.round(Math.max(0, Math.min(56, (anchorBounds.height - h) / 2)));
    } else {
      x = area.x + area.width - w - 18;
      y = area.y + Math.round((area.height - h) / 2);
    }
    x = Math.max(area.x + 8, Math.min(area.x + area.width - w - 8, x));
    y = Math.max(area.y + 8, Math.min(area.y + area.height - h - 8, y));
    win.setPosition(Math.round(x), Math.round(y), false);
  }

  /**
   * 独立的「操作指南」悬浮窗：不抢游戏焦点、浮在其它窗口上方、可拖动/缩放/关闭。
   * 说明文字随游戏保存在本地，断网也能看。
   */
  async openGuideWindow(game, anchor) {
    if (!game) return null;
    const key = 'guide:' + game.id;
    const existing = this.guideWindows.get(key);
    await this.ensureGuide(game);
    if (existing && !existing.isDestroyed()) {
      existing.loadURL(this.localServer.urlFor(`/guide/${encodeURIComponent(game.id)}`)).catch(() => {});
      if (existing.isMinimized()) existing.restore();
      this.placeGuideBeside(existing, anchor);
      existing.showInactive();
      return existing;
    }

    const width = 320;
    const height = 440;
    const win = new BrowserWindow({
      width,
      height,
      minWidth: 250,
      minHeight: 220,
      show: false,
      frame: false,
      backgroundColor: '#f4f8f5',
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      roundedCorners: true,
      hasShadow: true,
      autoHideMenuBar: true,
      title: `操作指南 · ${game.title}`,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    win.setMenuBarVisibility(false);
    try {
      win.setAlwaysOnTop(true, 'floating');
    } catch {
      // ignore
    }
    const localBase = this.localServer.urlFor('');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(localBase)) event.preventDefault();
    });
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        if (!win.isDestroyed()) win.close();
      }
    });
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    win.on('closed', () => this.guideWindows.delete(key));
    this.guideWindows.set(key, win);
    this.placeGuideBeside(win, anchor);
    if (anchor && !anchor.isDestroyed()) {
      // 游戏窗口真正显示后位置才最终确定，再贴靠一次
      anchor.once('show', () => {
        if (!win.isDestroyed()) this.placeGuideBeside(win, anchor);
      });
    }
    win.loadURL(this.localServer.urlFor(`/guide/${encodeURIComponent(game.id)}`)).catch(() => {});
    return win;
  }

  /** 只打开操作指南悬浮窗（本地库卡片的「操作指南」菜单） */
  async showGuide(id) {
    const game = this.store.getGame(id);
    if (!game) throw new AppError('NOT_FOUND', '本地库里没有这个游戏');
    const anchor = this.playWindows.get(id) || this.playWindows.get('h5:' + id) || null;
    await this.openGuideWindow(game, anchor);
    return { ok: true };
  }

  getRuntimes() {
    this.lastRuntimes = detectRuntimes(this.store.getPrefs());
    return this.lastRuntimes;
  }

  /**
   * 旧版本保存的 4399 壳 SWF（壳里嵌着真游戏）：播放前自动拆出真实游戏并回写，
   * 老记录点「开始游戏」就能直接玩，不用用户重新保存。
   */
  async ensureUnwrapped(game) {
    if (!game || game.kind === 'h5' || game.kind === 'wxgame' || game.unwrapped) return game;
    const filePath = path.join(this.store.gameDir(game.id), game.fileName || 'game.swf');
    let buffer;
    try {
      buffer = await fsp.readFile(filePath);
    } catch {
      return game;
    }
    const unwrapped = unwrapSwf(buffer);
    if (!unwrapped) return game;
    const tmp = `${filePath}.unwrap.tmp`;
    try {
      await fsp.writeFile(tmp, unwrapped.buffer);
      await fsp.rename(tmp, filePath);
    } catch {
      try {
        await fsp.unlink(tmp);
      } catch {
        // ignore
      }
      return game;
    }
    const checksum = crypto.createHash('sha1').update(unwrapped.buffer).digest('hex');
    const updated = this.store.updateGame(game.id, {
      size: unwrapped.buffer.length,
      checksum,
      swfVersion: unwrapped.version || game.swfVersion,
      width: unwrapped.width || game.width || 800,
      height: unwrapped.height || game.height || 600,
      unwrapped: true,
      stage3d: !!unwrapped.stage3d,
      shellSize: buffer.length,
    });
    try {
      await this.store.writeGameMeta(updated);
    } catch {
      // 索引已更新，meta 写失败不影响使用
    }
    return updated;
  }

  async play(id, options = {}) {
    let game = this.store.getGame(id);
    if (!game) throw new AppError('NOT_FOUND', '本地库里没有这个游戏');
    if (!game.exists) throw new AppError('FILE_MISSING', '游戏文件不见了，可能被手动移动或删除了');

    // 4399 壳游戏：自动拆壳，播放真实游戏
    game = await this.ensureUnwrapped(game);

    // H5 / HTML5 游戏：本地服务 + 独立播放会话，不需要 Flash 运行时
    if (game.kind === 'h5') {
      await this.openH5(game);
      return { ok: true, engine: 'h5', game: this.record(id) };
    }

    // 微信小游戏：本地服务里的离线运行时（wx API 垫片 + 去广告），独立窗口
    if (game.kind === 'wxgame') {
      await this.openWxGame(game);
      return { ok: true, engine: 'wxgame', game: this.record(id) };
    }

    const prefs = this.store.getPrefs();
    // 默认直接用内置兼容内核启动；只有用户在设置里明确选了本机播放器 / Flash 浏览器才走外部程序
    const mode = options.engine || prefs.launchMode || 'compatible';
    const swfPath = path.join(this.store.gameDir(id), game.fileName || 'game.swf');

    if (mode === 'compatible') {
      await this.openCompatible(game);
      return { ok: true, engine: 'compatible', game: this.record(id) };
    }

    const runtimes = this.getRuntimes();
    const player = runtimes.players[0];
    const browser = runtimes.browsers[0];

    let engine = null;
    if (mode === 'player') {
      if (!player) return this.noRuntime('没有找到 Flash 独立播放器，请在设置里选择 flashplayer.exe，或改用内置兼容预览');
      engine = 'player';
    } else if (mode === 'browser') {
      if (!browser) return this.noRuntime('没有找到支持 Flash 的浏览器（如 360 极速/安全、QQ、搜狗等），请在设置里手动指定');
      engine = 'browser';
    } else {
      // 旧的 auto：有本机播放器/浏览器就用，都没有时退回内置兼容内核（不再弹引导卡住）
      if (player) engine = 'player';
      else if (browser) engine = 'browser';
      else {
        await this.openCompatible(game);
        return { ok: true, engine: 'compatible', game: this.record(id) };
      }
    }

    try {
      if (engine === 'player') {
        this.spawnDetached(player.path, [swfPath]);
      } else {
        const url = this.localServer.urlFor(`/play/${encodeURIComponent(id)}?engine=flash`);
        this.spawnDetached(browser.path, [`--app=${url}`, '--window-size=1024,768']);
      }
    } catch (error) {
      throw new AppError('LAUNCH_FAILED', `启动播放程序失败：${error.message}`);
    }

    return { ok: true, engine, runtime: engine === 'player' ? player : browser, game: this.record(id) };
  }

  noRuntime(message) {
    return {
      ok: false,
      code: 'NO_FLASH_RUNTIME',
      message: message || '这台电脑上还没有检测到可用的 Flash 播放环境。',
      runtimes: this.getRuntimes(),
    };
  }

  record(id) {
    const updated = this.store.updateGame(id, {
      playCount: (Number((this.store.getGame(id) || {}).playCount) || 0) + 1,
      lastPlayedAt: new Date().toISOString(),
    });
    this.store.writeGameMeta(updated).catch(() => {});
    return updated;
  }

  spawnDetached(command, args) {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
  }

  /**
   * H5 / HTML5 游戏播放窗口：
   * - 页面从本地服务加载（原始 host + path 结构保留在路径里，相对路径直接命中本地资源）；
   * - 页面里写死的跨域绝对地址由本窗口专属会话的 webRequest 重定向回本地服务；
   * - 本地没有的资源不拦截，正常联网走原站（在线时还能自动回源补齐，离线时只依赖已保存资源）。
   */
  async openH5(game) {
    const existing = this.playWindows.get('h5:' + game.id);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return Promise.resolve({ reused: true });
    }
    let map;
    try {
      map = JSON.parse(fs.readFileSync(path.join(this.store.gameDir(game.id), 'web-map.json'), 'utf8'));
    } catch {
      throw new AppError('FILE_MISSING', '这个 H5 游戏的本地资源不见了，请重新保存');
    }
    const index = buildH5Index(map);
    const entryRec = index.byKey.get(map.entryKey) || index.byBase.get(map.entryKey);
    if (!entryRec) throw new AppError('FILE_MISSING', 'H5 游戏入口文件缺失，请重新保存');

    const shellMode = !!(game.h5Shell || map.shell);
    const localBase = `http://127.0.0.1:${this.localServer.port}`;
    const sess = session.fromPartition(`h5play-${game.id}-${Date.now().toString(36)}`);
    try {
      sess.setUserAgent(USER_AGENT);
    } catch {
      /* ignore */
    }
    // 把在线页登录过的 4399 / 7k7k Cookie 带进本地 H5 播放会话（需要登录的 H5 游戏不再提示未登录）
    try {
      await syncLoginCookies(session.fromPartition(ONLINE_PARTITION), sess);
    } catch {
      /* ignore */
    }
    const debugH5 = process.env.FLASHNEST_H5_DEBUG === '1';
    // 跨域 XHR 的 CORS 预检（OPTIONS）不能重定向（Chromium 会崩），
    // 改为放行到网络并改写预检响应头，让本地源也能通过预检。
    const preflights = new Map();
    sess.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      try {
        if (details.method === 'OPTIONS') {
          const h = details.requestHeaders || {};
          const pick = (name) => {
            const key = Object.keys(h).find((k) => k.toLowerCase() === name);
            return key ? h[key] : '';
          };
          preflights.set(details.id, {
            method: pick('access-control-request-method'),
            headers: pick('access-control-request-headers'),
          });
        }
      } catch {
        /* ignore */
      }
      callback({ requestHeaders: details.requestHeaders });
    });
    sess.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      try {
        const isPreflight = details.method === 'OPTIONS';
        const isXhr = details.resourceType === 'xhr' || details.resourceType === 'fetch';
        if (isPreflight || isXhr) {
          const u = new URL(details.url);
          if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost' && index.hosts.has(u.host)) {
            const headers = {};
            for (const [k, v] of Object.entries(details.responseHeaders || {})) {
              if (isPreflight && /^(content-length|content-type|content-encoding|transfer-encoding)$/i.test(k)) continue;
              if (/^access-control-allow-(origin|credentials|methods|headers)$/i.test(k)) continue;
              headers[k] = v;
            }
            headers['Access-Control-Allow-Origin'] = [localBase];
            headers['Access-Control-Allow-Credentials'] = ['true'];
            if (isPreflight) {
              const saved = preflights.get(details.id) || {};
              preflights.delete(details.id);
              headers['Access-Control-Allow-Methods'] = [saved.method || 'GET, POST, OPTIONS'];
              headers['Access-Control-Allow-Headers'] = [saved.headers || '*'];
              headers['Access-Control-Max-Age'] = ['600'];
              const status = Number((/^HTTP\/[\d.]+\s+(\d+)/.exec(details.statusLine || '') || [])[1] || 0);
              if (status < 200 || status >= 300) {
                callback({ responseHeaders: headers, statusLine: 'HTTP/1.1 204 No Content' });
                return;
              }
            } else {
              preflights.delete(details.id);
            }
            callback({ responseHeaders: headers });
            return;
          }
        }
      } catch {
        /* ignore */
      }
      callback({});
    });

    // 只在这个播放窗口的会话里做重定向，不影响其它窗口
    sess.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      try {
        // 4399 h5mini 壳游戏的本地播放：直接跑内层真实游戏页，壳脚本一律不加载
        if (shellMode && /h5mini-2\.0|h5web-frame|h5api-interface\.php/i.test(details.url)) {
          callback({ cancel: true });
          return;
        }
        const method = String(details.method || 'GET').toUpperCase();
        // 只接管静态资源与页面导航（以及已缓存的 GET XHR）；POST 等接口请求照常走网络
        if (method !== 'GET' && method !== 'HEAD') {
          callback({});
          return;
        }
        const u = new URL(details.url);
        const isLocal = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
        if (isLocal) {
          // 页面里以根路径写死的资源（/js/main.js）会被解析到本地服务根上：
          // 归到入口站点命名空间 /h5/<id>/<入口host>/... 下，才能命中本地缓存或回源。
          const p = u.pathname;
          if (p.startsWith('/h5/') || p.startsWith('/cover/') || p.startsWith('/games/') || p.startsWith('/play/') || p.startsWith('/ruffle/') || p === '/favicon.ico') {
            callback({});
            return;
          }
          const k1 = index.entryHost + p + u.search;
          const k2 = index.entryHost + p;
          if (index.byKey.has(k1) || index.byBase.has(k2) || index.hosts.size > 0) {
            callback({ redirectURL: `${localBase}/h5/${game.id}/${index.entryHost}${p}${u.search}` });
            return;
          }
        } else {
          const k1 = u.host + u.pathname + u.search;
          const k2 = u.host + u.pathname;
          if (index.byKey.has(k1) || index.byBase.has(k2)) {
            if (debugH5) console.log('[h5play] redirect', method, details.resourceType, details.url.slice(0, 140));
            callback({ redirectURL: `${localBase}/h5/${game.id}/${u.host}${u.pathname}${u.search}` });
            return;
          }
        }
      } catch {
        /* ignore */
      }
      callback({});
    });

    const ratio = (Number(game.width) || 0) / (Number(game.height) || 0);
    const work = screen.getPrimaryDisplay().workAreaSize;
    const maxW = Math.max(640, Math.min(1280, work.width - 60));
    const maxH = Math.max(480, Math.min(900, work.height - 80));
    let contentW = Math.min(1080, maxW);
    let contentH = Math.min(720, maxH);
    if (ratio > 0.3 && ratio < 3.2) {
      contentH = Math.min(maxH, Math.round(Math.min(maxW, 1080) / ratio));
      contentW = Math.round(contentH * ratio);
      if (contentW > maxW) {
        contentW = maxW;
        contentH = Math.round(contentW / ratio);
      }
      contentW = Math.max(480, Math.min(maxW, contentW));
      contentH = Math.max(360, Math.min(maxH, contentH));
    }

    const win = new BrowserWindow({
      width: contentW,
      height: contentH,
      useContentSize: true,
      minWidth: Math.min(420, contentW),
      minHeight: Math.min(340, contentH),
      show: false,
      title: `${game.title} · H5 小游戏`,
      backgroundColor: '#0b100e',
      autoHideMenuBar: true,
      webPreferences: {
        session: sess,
        // 播放页静音按钮（所有游戏通用）
        preload: path.join(__dirname, '..', 'play-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        autoplayPolicy: 'no-user-gesture-required',
        backgroundThrottling: false,
      },
    });
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url) && !url.startsWith(localBase)) shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = String(input.key || '').toLowerCase();
      if (key === 'f5' || ((input.control || input.meta) && key === 'r')) {
        win.webContents.reload();
        event.preventDefault();
      } else if (key === 'f11') {
        win.setFullScreen(!win.isFullScreen());
        event.preventDefault();
      } else if (key === 'escape' && win.isFullScreen()) {
        win.setFullScreen(false);
      }
    });
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => this.playWindows.delete('h5:' + game.id));
    this.playWindows.set('h5:' + game.id, win);

    // 用带右侧指南伸缩框的本地壳页包住 H5 入口（iframe 里跑真实游戏）
    const shellUrl = `${localBase}/play/${encodeURIComponent(game.id)}?engine=h5`;
    win.loadURL(shellUrl).catch(() => {});
    return Promise.resolve({ reused: false });
  }

  /**
   * 微信小游戏播放窗口：
   * - 本地服务提供解包后的游戏包（/wxgame/<id>/...）和运行时垫片（/wxgame-runtime/...）；
   * - 独立会话里拦截广告 / 统计域名，广告位不加载，激励视频由垫片直接按“已看完”回调发奖；
   * - 不携带任何微信登录态，完全离线可玩。
   */
  async openWxGame(game) {
    // 旧版安装的记录可能缺少引擎插件（UnityPlugin 等）：播放前从本机微信缓存补拷
    try {
      const repaired = await wxgame.ensureInstalledPlugins(this.store, game);
      if (repaired) game = repaired;
    } catch { /* 插件补齐失败仍尝试启动 */ }
    // 先增量同步电脑微信里新下载的分包 .wxapkg 与远程资源缓存（不覆盖 FlashNest 本地存档），
    // 再判断是否还缺分包：用户只要在电脑微信里打开过这个游戏，这里就能把分包自动补齐
    try {
      const syncRes = wxgame.syncLocalCache(this.store, game);
      if (syncRes && (syncRes.addedSubpackages.length || syncRes.syncedFiles)) {
        console.log('[wxplay] 已同步本机微信新缓存：分包', syncRes.addedSubpackages.length, '个，资源文件', syncRes.syncedFiles, '个');
      }
    } catch (error) {
      console.warn('[wxplay] 同步本机微信缓存失败:', error && error.message ? error.message : error);
    }
    // 本机微信缓存常常只有主包（没打开过的章节/分包不会下载），缺分包的小游戏会卡在加载或黑屏：
    // 本机缓存补不齐时，若已用 wx-dump 扫码登录过，启动前再从微信平台补齐主包 + 全部分包。
    try {
      const wxDir = path.join(this.store.gameDir(game.id), 'wx');
      const missing = wxgame.listMissingSubpackages(wxDir);
      if (missing.length && game.appid && wxremote.isAvailable()) {
        const status = await wxremote.accountStatus({ dataDir: this.store.dataDir });
        if (status.loggedIn) {
          const dl = await wxremote.downloadPackages(game.appid, {
            dataDir: this.store.dataDir,
            outDir: path.join(this.store.dataDir, 'wx-downloads', game.appid),
          });
          wxgame.extractPackagesIntoExistingGame(wxDir, dl.files, game.appid);
        }
      }
    } catch (error) {
      console.warn('[wxplay] 补齐分包失败:', error && error.message ? error.message : error);
    }
    const key = 'wxplay:' + game.id;
    const existing = this.playWindows.get(key);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return Promise.resolve({ reused: true });
    }
    const localBase = `http://127.0.0.1:${this.localServer.port}`;
    // 持久化会话分区：localStorage（wx.setStorageSync）与 wxfile 存档随应用退出保留，
    // 每次打开同一个游戏都复用同一份存档（之前每次新建临时分区导致每次从头开始玩）
    const sess = session.fromPartition(`persist:wxplay-${game.id}`);
    const debug = process.env.FLASHNEST_WX_DEBUG === '1';
    // 去广告：广告 / 统计域名一律不请求（运行时垫片里还有一层拦截）
    const AD_BLOCK = [
      /(^|\.)ad\.weixin\.qq\.com$/i, /(^|\.)adsmind\.gdtimg\.com$/i, /(^|\.)adsmind\.qq\.com$/i,
      /(^|\.)gdt\.qq\.com$/i, /(^|\.)wxad\.qq\.com$/i, /(^|\.)e\.qq\.com$/i, /(^|\.)ad\.qq\.com$/i,
      /(^|\.)ads\.tencent\.com$/i, /(^|\.)pgdt\.gtimg\.cn$/i, /(^|\.)union\.qq\.com$/i,
      /(^|\.)adx\.qq\.com$/i, /(^|\.)tads\.qq\.com$/i, /(^|\.)gdtimg\.com$/i,
      /(^|\.)ad\.weixin\.qq\.com$/i,
    ];
    // 调试用网络日志：FLASHNEST_WX_NETLOG=<文件路径> 时，把每次外部请求的开始/结束/耗时/状态码写入文件（分析加载慢用）
    const netLogFile = process.env.FLASHNEST_WX_NETLOG || '';
    const netStart = new Map();
    const netLog = (line) => {
      try { console.log('[wxnet] ' + line); } catch { /* ignore */ }
      if (!netLogFile) return;
      try { fs.appendFileSync(netLogFile, `${game.id}\t${Date.now()}\t${line}\n`); } catch { /* ignore */ }
    };
    const netOn = !!netLogFile;
    sess.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      let blocked = '';
      try {
        const u = new URL(details.url);
        const isLocal = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
        if (netOn) {
          let body = '';
          try {
            if (Array.isArray(details.uploadData) && details.uploadData.length) {
              const buf = Buffer.concat(details.uploadData.map((d) => (d.bytes ? Buffer.from(d.bytes) : Buffer.from(String(d.file || '')))));
              body = ' body=' + JSON.stringify(buf.toString('utf8').slice(0, 1500));
            }
          } catch { /* ignore */ }
          netStart.set(details.id, { t: Date.now(), url: details.url });
          netLog(`START ${details.id} ${details.method} ${details.resourceType || ''} ${details.url}${body}`);
        }
        if (!isLocal && AD_BLOCK.some((re) => re.test(u.hostname))) {
          if (debug) console.log('[wxplay] block ad request', details.url.slice(0, 140));
          if (netOn) netLog(`BLOCK-AD ${details.id} ${details.url}`);
          callback({ cancel: true });
          return;
        }
        if (!isLocal && /(^|\.)(ad|ads|adx|gdt|advert)[.-]/i.test(u.hostname)) {
          if (debug) console.log('[wxplay] block ad-like request', details.url.slice(0, 140));
          if (netOn) netLog(`BLOCK-AD ${details.id} ${details.url}`);
          callback({ cancel: true });
          return;
        }
        // 兜底：没走垫片 XHR/fetch 的上报 / 登录 / 配置类外网请求（img、sendBeacon、引擎原生请求等），
        // 一律改到本地假后端立即应答，避免加载阶段被外网请求拖住
        if (!isLocal && (WX_MOCK_HOST_RE.test(u.hostname) || ((details.method === 'GET' || details.method === 'HEAD') && wxmock.shouldMockGameUrl(details.url)))) {
          if (netOn) netLog(`MOCK ${details.id} ${details.url}`);
          callback({ redirectURL: `${localBase}/wxmock?url=${encodeURIComponent(details.url)}` });
          return;
        }
      } catch {
        /* ignore */
      }
      callback({});
    });
    if (netOn) {
      sess.webRequest.onCompleted({ urls: ['http://*/*', 'https://*/*'] }, (details) => {
        const st = netStart.get(details.id);
        const ms = st ? Date.now() - st.t : -1;
        netLog(`DONE ${details.id} ${details.statusCode} ${ms}ms ${details.ip || ''} ${details.url}`);
      });
      sess.webRequest.onErrorOccurred({ urls: ['http://*/*', 'https://*/*'] }, (details) => {
        const st = netStart.get(details.id);
        const ms = st ? Date.now() - st.t : -1;
        netLog(`ERROR ${details.id} ${ms}ms ${details.error || ''} ${details.url}`);
      });
    }

    const work = screen.getPrimaryDisplay().workAreaSize;
    const maxW = Math.max(480, Math.min(1280, work.width - 60));
    const maxH = Math.max(480, Math.min(960, work.height - 80));
    let contentW;
    let contentH;
    if (game.orientation === 'landscape') {
      contentW = Math.min(1000, maxW);
      contentH = Math.round(contentW * 9 / 16);
      if (contentH > maxH) { contentH = maxH; contentW = Math.round(contentH * 16 / 9); }
    } else {
      contentH = Math.min(780, maxH);
      contentW = Math.round(contentH * 9 / 16);
      if (contentW > maxW) { contentW = maxW; contentH = Math.round(contentW * 16 / 9); }
      contentW = Math.max(360, contentW);
    }

    const win = new BrowserWindow({
      width: contentW,
      height: contentH,
      useContentSize: true,
      minWidth: Math.min(360, contentW),
      minHeight: Math.min(480, contentH),
      show: false,
      title: `${game.title} · 微信小游戏`,
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      webPreferences: {
        session: sess,
        // 键盘虚拟摇杆：页面通过该预加载脚本把摇杆指令发给主进程，由主进程注入真实触摸事件
        preload: path.join(__dirname, '..', 'wxplay-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: false, // 小游戏引擎直接请求 CDN / 本地文件，关闭同源限制避免 CORS 拦截（离线游戏窗口内可信内容）
        autoplayPolicy: 'no-user-gesture-required',
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url) && !url.startsWith(localBase)) shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const k = String(input.key || '').toLowerCase();
      if (k === 'f5' || ((input.control || input.meta) && k === 'r')) {
        win.webContents.reload();
        event.preventDefault();
      } else if (k === 'f11') {
        win.setFullScreen(!win.isFullScreen());
        event.preventDefault();
      } else if (k === 'escape' && win.isFullScreen()) {
        win.setFullScreen(false);
      }
    });
    if (debug) {
      win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
        console.log(`[wxplay:${level}] ${message} (${String(sourceId || '').split('/').pop()}:${line})`);
      });
      win.webContents.on('did-fail-load', (_e, code, desc, url) => {
        console.log('[wxplay] did-fail-load', code, desc, url);
      });
    } else if (netOn) {
      win.webContents.on('console-message', (_e, level, message) => {
        if (level >= 2) netLog(`CONSOLE-${level} ${String(message).slice(0, 400)}`);
      });
      win.webContents.on('did-fail-load', (_e, code, desc, url) => {
        netLog(`FAIL-LOAD ${code} ${desc} ${url}`);
      });
    }
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => this.playWindows.delete(key));
    this.playWindows.set(key, win);

    const shellUrl = `${localBase}/play/${encodeURIComponent(game.id)}?engine=wxgame`;
    win.loadURL(shellUrl).catch(() => {});
    return Promise.resolve({ reused: false });
  }

  async openCompatible(game) {
    const existing = this.playWindows.get(game.id);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return Promise.resolve({ reused: true });
    }

    // 智能检测游戏本体真实的舞台尺寸：旧记录里的宽高可能不准，导致窗口比例不对、四周留黑边
    if (game && game.kind !== 'h5') {
      try {
        const fileName = game.entryFile || game.fileName || 'game.swf';
        const buf = await fsp.readFile(path.join(this.store.gameDir(game.id), fileName));
        const header = parseSwfHeader(buf);
        const patch = {};
        if (header.valid && header.width > 0 && header.height > 0) {
          if (Math.abs(header.width - (Number(game.width) || 0)) > 2 || Math.abs(header.height - (Number(game.height) || 0)) > 2) {
            patch.width = header.width;
            patch.height = header.height;
          }
        }
        if (game.miniclipGate === undefined) patch.miniclipGate = needsMiniclipGate(buf);
        // 旧记录没检测过外链组件依赖：首次播放时补检测并写回（新保存的游戏在保存时已写入）
        if (game.compatHost === undefined || game.externalSwfs === undefined) {
          const deps = detectExternalDeps(buf);
          patch.externalSwfs = deps.externalSwfs;
          patch.compatHost = deps.compatHost;
        }
        if (Object.keys(patch).length) {
          const updated = this.store.updateGame(game.id, patch);
          if (updated) {
            this.store.writeGameMeta(updated).catch(() => {});
            game = updated;
          } else {
            game = Object.assign({}, game, patch);
          }
        }
      } catch {
        // 读不到文件时沿用记录里的尺寸
      }
    }

    const compatHost = game && typeof game.compatHost === 'string' ? game.compatHost.toLowerCase() : '';
    if (compatHost) {
      this.compatHosts.add(compatHost);
      await this.ensurePlayProtocol();
    }

    const aspect = Math.min(3, Math.max(0.45, (game.width || 800) / (game.height || 600)));
    const work = screen.getPrimaryDisplay().workAreaSize;
    const maxW = Math.min(1180, work.width - 80);
    const maxH = Math.min(840, work.height - 100);
    let contentW;
    let contentH;
    if (aspect >= 1) {
      contentW = Math.min(maxW, 980);
      contentH = Math.round(contentW / aspect);
      if (contentH > maxH) {
        contentH = maxH;
        contentW = Math.round(contentH * aspect);
      }
    } else {
      contentH = Math.min(maxH, 760);
      contentW = Math.round(contentH * aspect);
      if (contentW < 460) {
        contentW = Math.min(460, maxW);
        contentH = Math.round(contentW / aspect);
      }
    }

    // 本地兼容窗口也带上在线页的登录 Cookie（单机游戏无影响；联网校验的游戏不会提示未登录）
    try {
      await syncLoginCookies(session.fromPartition(ONLINE_PARTITION), session.fromPartition('persist:play'));
    } catch {
      /* ignore */
    }
    const win = new BrowserWindow({
      width: contentW,
      height: contentH,
      useContentSize: true,
      minWidth: Math.min(420, contentW),
      minHeight: Math.min(360, contentH),
      show: false,
      title: `${game.title} · 兼容预览`,
      backgroundColor: '#0b100e',
      autoHideMenuBar: true,
      webPreferences: {
        partition: 'persist:play',
        // 播放页静音按钮（所有游戏通用）
        preload: path.join(__dirname, '..', 'play-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const allowedOrigins = [this.localServer.urlFor('')];
    if (compatHost) {
      allowedOrigins.push(`http://${compatHost}`);
      allowedOrigins.push(`https://${compatHost}`);
    }
    win.webContents.on('will-navigate', (event, url) => {
      if (!allowedOrigins.some((origin) => url.startsWith(origin))) event.preventDefault();
    });
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => this.playWindows.delete(game.id));
    this.playWindows.set(game.id, win);

    const playPath = `/play/${encodeURIComponent(game.id)}?engine=ruffle&embed=1`;
    // 有外链组件依赖的游戏：用外链站点域名承载本地播放页（流量欺骗），让老游戏的域名/门控校验自然通过
    const url = compatHost ? `http://${compatHost}${playPath}` : this.localServer.urlFor(playPath);
    win.loadURL(url).catch(() => {});
    // 操作指南内置在播放页右侧的伸缩框里，随游戏窗口一起关闭
    return Promise.resolve({ reused: false });
  }

  closeAll() {
    for (const win of this.playWindows.values()) {
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch {
        // ignore
      }
    }
    this.playWindows.clear();
    for (const win of this.guideWindows.values()) {
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch {
        // ignore
      }
    }
    this.guideWindows.clear();
  }
}

module.exports = { LauncherService };
