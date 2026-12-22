'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const { BrowserWindow, screen } = require('electron');
const { detectRuntimes } = require('./runtime');
const { AppError } = require('./errors');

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
