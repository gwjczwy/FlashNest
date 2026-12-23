'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 小游戏站相关域：在线页登录的 Cookie 都来自这些站（含 4399 统一登录域）
const SITE_COOKIE_RE = /(?:^|\.)(?:4399\.com|7k7k\.com|3304399\.net|5054399\.com|4399\.net|17yy\.com|7724\.com|zxwyouxi\.com)$/i;
const BACKUP_FILE = 'login-state.json';
const BACKUP_VERSION = 1;
const MIN_TTL_SECONDS = 365 * 24 * 60 * 60;
const ALLOWED_SAME_SITE = new Set(['unspecified', 'no_restriction', 'lax', 'strict']);

function isSiteCookie(cookie) {
  if (!cookie || !cookie.name || typeof cookie.domain !== 'string') return false;
  const host = cookie.domain.replace(/^\./, '').toLowerCase();
  return SITE_COOKIE_RE.test(host);
}

function cookieKey(cookie) {
  return `${cookie.domain || ''}|${cookie.name || ''}|${cookie.path || '/'}`;
}

function cookieUrl(cookie) {
  const host = String(cookie.domain || '').replace(/^\./, '');
  const proto = cookie.secure ? 'https' : 'http';
  const p = cookie.path && cookie.path.startsWith('/') ? cookie.path : '/';
  return `${proto}://${host}${p}`;
}

function serializeCookie(cookie) {
  return {
    name: cookie.name,
    value: String(cookie.value == null ? '' : cookie.value),
    domain: cookie.domain,
    path: cookie.path || '/',
    secure: !!cookie.secure,
    httpOnly: !!cookie.httpOnly,
    hostOnly: !!cookie.hostOnly,
    sameSite: ALLOWED_SAME_SITE.has(cookie.sameSite) ? cookie.sameSite : 'unspecified',
    expirationDate: cookie.session ? null : (Number(cookie.expirationDate) || null),
  };
}

/**
 * 把备份里的 Cookie 转成 session.cookies.set 参数。
 * 登录 Cookie 默认至少再保留一年，避免因浏览器会话 Cookie 过期/丢失而掉登录；
 * Cookie 是否仍然被站点认可仍由站点服务端校验。
 */
function toCookieDetails(raw, nowSec) {
  if (!raw || !isSiteCookie(raw) || typeof raw.name !== 'string' || !raw.name) return null;
  if (raw.value == null) return null;
  const now = Number(nowSec) || Math.floor(Date.now() / 1000);
  let secure = !!raw.secure;
  let sameSite = ALLOWED_SAME_SITE.has(raw.sameSite) ? raw.sameSite : 'unspecified';
  if (sameSite === 'no_restriction' && !secure) sameSite = 'unspecified';
  const originalExp = Number(raw.expirationDate) || 0;
  const expirationDate = Math.max(originalExp, now + MIN_TTL_SECONDS);
  if (!isSiteCookie(raw)) return null;
  const details = {
    url: cookieUrl({ domain: raw.domain, path: raw.path, secure }),
    name: raw.name,
    value: String(raw.value),
    path: raw.path && raw.path.startsWith('/') ? raw.path : '/',
    secure,
    httpOnly: !!raw.httpOnly,
    expirationDate,
    sameSite,
  };
  if (!raw.hostOnly) details.domain = raw.domain;
  return details;
}

class LoginKeeper {
  constructor() {
    this.session = null;
    this.file = '';
    this.timer = null;
    this.queue = Promise.resolve();
  }

  /** 启动时恢复备份并开始监听 Cookie 变化（在线页打开前调用） */
  async init(onlineSession, dataDir) {
    this.session = onlineSession;
    this.file = path.join(dataDir, BACKUP_FILE);
    await fs.promises.mkdir(dataDir, { recursive: true }).catch(() => {});
    await this.restore();
    try {
      onlineSession.cookies.on('changed', (_event, cookie) => {
        if (!isSiteCookie(cookie)) return;
        this.scheduleBackup();
      });
    } catch {
      /* ignore */
    }
    await this.backup();
  }

  async restore() {
    let data;
    try {
      data = JSON.parse(await fs.promises.readFile(this.file, 'utf8'));
    } catch {
      return;
    }
    const list = data && Array.isArray(data.cookies) ? data.cookies : [];
    if (!list.length) return;
    const existing = new Set();
    try {
      for (const c of await this.session.cookies.get({})) existing.add(cookieKey(c));
    } catch {
      /* ignore */
    }
    const nowSec = Math.floor(Date.now() / 1000);
    for (const raw of list) {
      if (!isSiteCookie(raw)) continue;
      if (existing.has(cookieKey(raw))) continue;
      const details = toCookieDetails(raw, nowSec);
      if (!details) continue;
      try {
        await this.session.cookies.set(details);
      } catch {
        /* 单条失败不影响其它 Cookie */
      }
    }
  }

  scheduleBackup() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.backup().catch(() => {});
    }, 900);
  }

  /** 把当前在线会话里的小游戏站 Cookie 快照到本地数据目录（600 权限） */
  async backup() {
    if (!this.session || !this.file) return;
    let cookies;
    try {
      cookies = await this.session.cookies.get({});
    } catch {
      return;
    }
    const list = cookies.filter(isSiteCookie).map(serializeCookie);
    const payload = JSON.stringify({
      version: BACKUP_VERSION,
      updatedAt: new Date().toISOString(),
      cookies: list,
    }, null, 2);
    this.queue = this.queue.then(async () => {
      const tmp = `${this.file}.tmp`;
      try {
        await fs.promises.writeFile(tmp, payload, { mode: 0o600 });
        await fs.promises.rename(tmp, this.file);
      } catch {
        /* ignore */
      }
    }).catch(() => {});
    return this.queue;
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    return this.backup();
  }
}

/**
 * 把在线会话里的登录 Cookie 同步到本地播放窗口/局部会话，
 * 这样保存到本地后需要登录的 H5 游戏也带着 4399 / 7k7k 登录态。
 */
async function syncLoginCookies(source, target) {
  if (!source || !target) return;
  let src;
  try {
    src = (await source.cookies.get({})).filter(isSiteCookie);
  } catch {
    return;
  }
  let old = [];
  try {
    old = (await target.cookies.get({})).filter(isSiteCookie);
  } catch {
    /* ignore */
  }
  const incoming = new Set(src.map(cookieKey));
  for (const c of old) {
    if (incoming.has(cookieKey(c))) continue;
    try {
      await target.cookies.remove(cookieUrl(c), c.name);
    } catch {
      /* ignore */
    }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  for (const c of src) {
    const details = toCookieDetails(serializeCookie(c), nowSec);
    if (!details) continue;
    try {
      await target.cookies.set(details);
    } catch {
      /* ignore */
    }
  }
}

module.exports = {
  LoginKeeper,
  syncLoginCookies,
  isSiteCookie,
  serializeCookie,
  toCookieDetails,
  cookieUrl,
  SITE_COOKIE_RE,
};
