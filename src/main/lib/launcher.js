'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { BrowserWindow, screen, session, shell } = require('electron');
const { detectRuntimes } = require('./runtime');
const { AppError } = require('./errors');
const { buildH5Index } = require('./h5');
const { USER_AGENT } = require('./http');

class LauncherService {
  constructor({ store, localServer }) {
    this.store = store;
    this.localServer = localServer;
    this.playWindows = new Map();
    this.lastRuntimes = null;
  }

  getRuntimes() {
    this.lastRuntimes = detectRuntimes(this.store.getPrefs());
    return this.lastRuntimes;
  }

  async play(id, options = {}) {
    const game = this.store.getGame(id);
    if (!game) throw new AppError('NOT_FOUND', '本地库里没有这个游戏');
    if (!game.exists) throw new AppError('FILE_MISSING', '游戏文件不见了，可能被手动移动或删除了');

    // H5 / HTML5 游戏：本地服务 + 独立播放会话，不需要 Flash 运行时
    if (game.kind === 'h5') {
      await this.openH5(game);
      return { ok: true, engine: 'h5', game: this.record(id) };
    }

    const prefs = this.store.getPrefs();
    const mode = options.engine || prefs.launchMode || 'auto';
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
      // auto：本机 Flash 优先，其次 Flash 浏览器；都没有时让界面引导用户选择
      if (player) engine = 'player';
      else if (browser) engine = 'browser';
      else return this.noRuntime();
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
  openH5(game) {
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

    const entryUrl = `${localBase}/h5/${game.id}/${entryRec.host}${entryRec.pathname}${entryRec.search || ''}`;
    win.loadURL(entryUrl).catch(() => {});
    return Promise.resolve({ reused: false });
  }

  openCompatible(game) {
    const existing = this.playWindows.get(game.id);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return Promise.resolve({ reused: true });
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
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const allowedOrigin = this.localServer.urlFor('');
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(allowedOrigin)) event.preventDefault();
    });
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => this.playWindows.delete(game.id));
    this.playWindows.set(game.id, win);

    const url = this.localServer.urlFor(`/play/${encodeURIComponent(game.id)}?engine=ruffle&embed=1`);
    win.loadURL(url).catch(() => {});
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
  }
}

module.exports = { LauncherService };
