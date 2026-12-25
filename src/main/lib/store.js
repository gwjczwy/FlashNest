'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_PREFS = {
  launchMode: 'compatible', // compatible（默认，内置内核）| player | browser
  playerPath: '',
  browserPath: '',
  lastOnlineUrl: 'https://www.4399.com/',
  lastPage: 'home',
  windowBounds: null,
  sidebarCollapsed: false,
  sniffCollapsed: true,
};

function atomicWriteJson(file, data) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.gamesDir = path.join(dataDir, 'games');
    this.libraryFile = path.join(dataDir, 'library.json');
    this.prefsFile = path.join(dataDir, 'prefs.json');
    this.trashDir = path.join(dataDir, 'trash');
    this.games = [];
    this.prefs = { ...DEFAULT_PREFS };
  }

  init() {
    fs.mkdirSync(this.gamesDir, { recursive: true });
    fs.mkdirSync(this.trashDir, { recursive: true });

    if (fs.existsSync(this.libraryFile)) {
      try {
        const data = JSON.parse(fs.readFileSync(this.libraryFile, 'utf8'));
        this.games = Array.isArray(data) ? data : Array.isArray(data.games) ? data.games : [];
      } catch {
        // 损坏的索引不丢弃：改名留档，再以空库启动
        const backup = `${this.libraryFile}.broken-${Date.now()}`;
        try {
          fs.renameSync(this.libraryFile, backup);
        } catch {
          // ignore
        }
        this.games = [];
      }
    }

    const savedPrefs = readJson(this.prefsFile, null);
    if (savedPrefs && typeof savedPrefs === 'object') {
      this.prefs = { ...DEFAULT_PREFS, ...savedPrefs };
      // 旧版默认的 auto 迁移为内置内核；其它非法值也回到默认
      if (!['compatible', 'player', 'browser'].includes(this.prefs.launchMode)) this.prefs.launchMode = 'compatible';
    }
    this.persistLibrary();
    this.persistPrefs();
  }

  persistLibrary() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    atomicWriteJson(this.libraryFile, { version: 1, updatedAt: new Date().toISOString(), games: this.games });
  }

  persistPrefs() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    atomicWriteJson(this.prefsFile, this.prefs);
  }

  getGames() {
    return this.games.map((g) => this.decorate(g));
  }

  decorate(game) {
    const dir = this.gameDir(game.id);
    const mainFile = game.kind === 'h5'
      ? path.join(dir, 'web-map.json')
      : game.kind === 'wxgame'
        ? path.join(dir, 'wx', 'game.js')
        : path.join(dir, game.fileName || 'game.swf');
    return {
      ...game,
      exists: fs.existsSync(mainFile),
    };
  }

  getGame(id) {
    const game = this.games.find((g) => g.id === id);
    return game ? this.decorate(game) : null;
  }

  gameDir(id) {
    if (!/^[a-z0-9_\-]+$/i.test(String(id || ''))) throw new Error('Invalid game id');
    return path.join(this.gamesDir, id);
  }

  addGame(game) {
    const index = this.games.findIndex((g) => g.id === game.id);
    if (index >= 0) this.games[index] = game;
    else this.games.push(game);
    this.persistLibrary();
    return this.decorate(game);
  }

  updateGame(id, patch) {
    const index = this.games.findIndex((g) => g.id === id);
    if (index < 0) return null;
    const next = { ...this.games[index], ...patch, id, updatedAt: new Date().toISOString() };
    this.games[index] = next;
    this.persistLibrary();
    return this.decorate(next);
  }

  removeGameRecord(id) {
    const index = this.games.findIndex((g) => g.id === id);
    if (index < 0) return null;
    const [removed] = this.games.splice(index, 1);
    this.persistLibrary();
    return removed;
  }

  findByChecksum(checksum) {
    if (!checksum) return null;
    const found = this.games.find((g) => g.checksum === checksum);
    return found ? this.decorate(found) : null;
  }

  findByPageUrl(pageUrl) {
    if (!pageUrl) return null;
    const normalized = String(pageUrl).replace(/\/+$/, '').toLowerCase();
    const found = this.games.find((g) => String(g.source && g.source.pageUrl || '').replace(/\/+$/, '').toLowerCase() === normalized);
    return found ? this.decorate(found) : null;
  }

  getPrefs() {
    return { ...this.prefs };
  }

  updatePrefs(patch) {
    this.prefs = { ...this.prefs, ...(patch || {}) };
    this.persistPrefs();
    return { ...this.prefs };
  }

  async writeGameMeta(game) {
    const dir = this.gameDir(game.id);
    await fsp.mkdir(dir, { recursive: true });
    const { exists, ...rest } = game;
    await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify(rest, null, 2), 'utf8');
  }

  stats() {
    let totalBytes = 0;
    for (const game of this.games) {
      totalBytes += Number(game.size) || 0;
      try {
        const cover = this.findCoverFile(game.id);
        if (cover) totalBytes += fs.statSync(cover).size;
      } catch {
        // ignore
      }
    }
    return {
      count: this.games.length,
      totalBytes,
      playCount: this.games.reduce((sum, g) => sum + (Number(g.playCount) || 0), 0),
      dataDir: this.dataDir,
      gamesDir: this.gamesDir,
    };
  }

  findCoverFile(id) {
    const dir = this.gameDir(id);
    for (const name of ['cover.jpg', 'cover.png', 'cover.webp', 'cover.gif']) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return file;
    }
    return null;
  }
}

module.exports = { Store, DEFAULT_PREFS };
