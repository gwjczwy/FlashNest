'use strict';

/**
 * HTML5 / Web 游戏支持：
 * - 运行时捕获：用隐藏窗口打开游戏入口，等页面把脚本、图片、音频、JSON 等资源加载出来，
 *   再记录 performance 资源列表并把每个资源重新下载（复用在线会话的 Cookie / UA）。
 * - 资源映射：保存时按原始请求地址建立「host + path + search → 本地文件」映射，
 *   播放时页面通过本地 HTTP 服务按原路径访问，跨域绝对地址由播放窗口的会话重定向到本地。
 * - 在线回源：本地没有的资源可在联网时回源抓取并写回缓存，之后再离线也能加载。
 */

const crypto = require('node:crypto');
const path = require('node:path');
const { AppError } = require('./errors');
const { USER_AGENT } = require('./http');

const MAX_H5_FILE = 80 * 1024 * 1024;
const MAX_H5_TOTAL = 350 * 1024 * 1024;
const MAX_H5_FILES = 1200;

const MIME_BY_EXT = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  vtt: 'text/vtt; charset=utf-8',
  svg: 'image/svg+xml; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  webm: 'video/webm',
  mp4: 'video/mp4',
  ogv: 'video/ogg',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  wasm: 'application/wasm',
  swf: 'application/x-shockwave-flash',
  unityweb: 'application/octet-stream',
  data: 'application/octet-stream',
  mem: 'application/octet-stream',
  symbols: 'application/octet-stream',
  bundle: 'application/octet-stream',
  atlas: 'application/octet-stream',
  skel: 'application/octet-stream',
  bin: 'application/octet-stream',
};

const CT_TO_EXT = {
  'text/html': 'html',
  'application/xhtml+xml': 'html',
  'text/javascript': 'js',
  'application/javascript': 'js',
  'application/x-javascript': 'js',
  'text/ecmascript': 'js',
  'application/ecmascript': 'js',
  'text/css': 'css',
  'application/json': 'json',
  'application/manifest+json': 'json',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/webm': 'weba',
  'video/webm': 'webm',
  'video/mp4': 'mp4',
  'video/ogg': 'ogv',
  'font/woff': 'woff',
  'font/woff2': 'woff2',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
  'application/font-woff': 'woff',
  'application/font-woff2': 'woff2',
  'application/x-font-woff': 'woff',
  'application/x-font-ttf': 'ttf',
  'application/vnd.ms-fontobject': 'eot',
  'application/wasm': 'wasm',
  'application/x-shockwave-flash': 'swf',
  'text/xml': 'xml',
  'application/xml': 'xml',
  'text/vtt': 'vtt',
};

const TRACKING_HOST_SUFFIXES = [
  'hm.baidu.com',
  'google-analytics.com',
  'googletagmanager.com',
  'doubleclick.net',
  'cnzz.com',
  'umeng.com',
  '51.la',
  'tajs.qq.com',
  'pingjs.qq.com',
  'traceplay.5054399.com',
  '4399stat.com',
  'stat.4399.com',
  // 4399 H5 壳页面里附带的广告 / 统计 SDK，与游戏运行无关，不保存
  'mediav.com',
  'gdtimg.com',
  'talkingdata.com',
  '3edc.cn',
  'fenxi.com',
  'weixin.qq.com',
  'gatherer.qq.com',
  'beacon.qq.com',
  'e.qq.com',
  'media.5054399.net',
  'gatherer.m.qq.com',
  // 4399 平台的评论 / 防沉迷 / 消息接口：页面运行时按需调用，不属于游戏本体
  'h.api.4399.com',
  'pl.4399.com',
  'api.h5wan.4399sj.com',
];

const TRACKING_PATH_RE = /(?:^|\/)(?:4399stat|stat|trace|analytics|hm|cnzz|tongji|report|collect|beacon|reward_video|ad_sdk)(?:[._-][^/]*)?\.(?:js|html)$|\/trace\.js$|\/images\/20220323\/err-[^/]*\.png$/i;

/** 4399 H5 壳（h5mini）自身的脚本与加载动画：壳页面游戏改用内层真实游戏页播放，这些不需要保存。 */
function isShellAsset(url) {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    if (h === 'cdn.h5wan.4399sj.com' && /^\/(?:h5mini-2\.0|h5web-frame)\//i.test(u.pathname)) return true;
    if (h === 'h.api.4399.com' && /^\/h5mini-2\.0\//i.test(u.pathname)) return true;
    if (h === 'cdn.h5wan.4399sj.com' && /^\/(?:h5mini-2\.0|h5web-frame)$/i.test(u.pathname)) return true;
  } catch {
    /* ignore */
  }
  return false;
}

function looksLikeH5miniShell(html) {
  return /cdn\.h5wan\.4399sj\.com\/h5mini|h5mini-2\.0\/dist\/static\/js\/index\.js/i.test(String(html || ''));
}

function looksLikeHtml(buffer) {
  const head = String(buffer || '').slice(0, 600).trimStart().toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

function stripHash(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return String(url || '').split('#')[0];
  }
}

/** 把 URL 变成用于映射的键：host + pathname + search（host 含端口，与请求地址一致）。 */
function resourceKeys(url) {
  const u = new URL(url);
  return {
    url: u.href,
    host: u.host,
    pathname: u.pathname,
    search: u.search,
    key: u.host + u.pathname + u.search,
    baseKey: u.host + u.pathname,
  };
}

function isTrackingUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  const host = u.hostname.toLowerCase();
  if (TRACKING_HOST_SUFFIXES.some((h) => host === h || host.endsWith('.' + h))) return true;
  if (/(?:^|\.)(?:hm|cnzz|umeng|tajs|pingjs)\./i.test(host)) return true;
  if (/(?:^|\.)data\.zz\.bdim\.net$/i.test(host)) return true;
  if (/^stat\./i.test(host) || /(?:^|\.)stat\.api\./i.test(host)) return true;
  if (/(?:^|[-.])(?:ad|ads|adserver|adservice|beacon)[-.\d]/i.test(host)) return true;
  return TRACKING_PATH_RE.test(u.pathname);
}

function urlExt(url) {
  try {
    const m = /\.([a-z0-9]{1,10})$/i.exec(new URL(url).pathname);
    return m ? m[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

function contentTypeOnly(contentType) {
  return String(contentType || '').split(';')[0].trim().toLowerCase();
}

/** 资源落盘用的扩展名：优先 URL 扩展名，其次 Content-Type。 */
function extForResource(url, contentType) {
  const byUrl = urlExt(url);
  if (byUrl) return byUrl;
  const ct = contentTypeOnly(contentType);
  if (CT_TO_EXT[ct]) return CT_TO_EXT[ct];
  return 'bin';
}

function mimeForResource(contentType, ext) {
  const ct = contentTypeOnly(contentType);
  if (ct && ct !== 'application/octet-stream') return contentType;
  return MIME_BY_EXT[String(ext || '').toLowerCase()] || ct || 'application/octet-stream';
}

function sha1(value) {
  return crypto.createHash('sha1').update(value).digest('hex');
}

/** 从 web-map.json 构建查询索引。 */
function buildH5Index(map) {
  const byKey = new Map();
  const byBase = new Map();
  const hosts = new Set();
  for (const r of map.resources || []) {
    if (!r || !r.key || !r.file) continue;
    byKey.set(r.key, r);
    if (r.baseKey && !byBase.has(r.baseKey)) byBase.set(r.baseKey, r);
    if (r.host) hosts.add(r.host);
  }
  let entryHost = '';
  const entryRec = map.entryKey ? byKey.get(map.entryKey) || byBase.get(map.entryKey) : null;
  if (entryRec && entryRec.host) entryHost = entryRec.host;
  else if (map.entry && map.entry.host) entryHost = map.entry.host;
  else if (map.entryFinalUrl) {
    try {
      entryHost = new URL(map.entryFinalUrl).host;
    } catch {
      entryHost = '';
    }
  }
  return { byKey, byBase, hosts, entryHost };
}

function lookupKeys(index, rest, search) {
  const keys = [];
  const full = rest + (search || '');
  keys.push(full, rest);
  const seg = rest.split('/')[0] || '';
  // 页面里写的是根路径（/js/main.js）：本地路径里没有 host 段，按入口 host 补齐
  if (index.entryHost && seg && !seg.includes('.') && !seg.includes(':')) {
    keys.push(index.entryHost + '/' + rest + (search || ''), index.entryHost + '/' + rest);
  }
  return keys;
}

/** 按本地路径（host/path 或 /path）找到对应的已保存资源。 */
function findH5Resource(index, rest, search) {
  for (const key of lookupKeys(index, rest, search || '')) {
    const hit = index.byKey.get(key) || index.byBase.get(key);
    if (hit) return hit;
  }
  return null;
}

/** 在线回源：只允许访问入口/已保存资源所在的站点根域，避免变成任意代理。 */
function h5HostAllowed(index, host) {
  if (!host) return false;
  if (index.hosts.has(host)) return true;
  const bare = host.replace(/:\d+$/, '').toLowerCase();
  const rootOf = (h) => h.replace(/:\d+$/, '').toLowerCase().split('.').slice(-2).join('.');
  const root = rootOf(bare);
  if (!root || !root.includes('.')) return false;
  for (const h of index.hosts) {
    if (rootOf(h) === root) return true;
  }
  return false;
}

function isLoginUrl(finalUrl, entryUrl) {
  let fu;
  let eu;
  try {
    fu = new URL(finalUrl);
    eu = new URL(entryUrl);
  } catch {
    return false;
  }
  if (fu.host === eu.host) return false;
  const hp = (fu.hostname + fu.pathname).toLowerCase();
  const is4399Login = /(^|\.)4399\.com$/.test(eu.hostname.replace(/^www\./i, '')) || /4399\.com$/.test(eu.hostname);
  const hit = /(^|\.)ptlogin\.|\/sso\/|login\.html|\/login(?:\/|$|\.)|passport\.|account\.4399\.com\/login/i.test(hp);
  if (!hit) return false;
  // 只在从 4399 系页面跳走时判定，避免误伤其它站点正常的登录页
  return is4399Login || /4399/.test(fu.hostname) || /ptlogin/.test(fu.hostname);
}

async function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const COLLECT_RESOURCES_JS = `(function(){
  var out = [];
  try {
    var entries = performance.getEntriesByType('resource') || [];
    for (var i = 0; i < entries.length; i++) { if (entries[i].name) out.push(entries[i].name); }
  } catch (e) {}
  try {
    var sel = 'script[src],link[href],img[src],source[src],video[src],audio[src],embed[src],object[data],iframe[src]';
    var nodes = document.querySelectorAll(sel);
    for (var j = 0; j < nodes.length; j++) {
      var el = nodes[j];
      var raw = el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('data');
      if (!raw) continue;
      try { out.push(new URL(raw, document.baseURI).href); } catch (e) {}
    }
  } catch (e) {}
  return out;
})()`;

const ENTRY_NAMES_JS = `(function(){
  try {
    var list = performance.getEntriesByType('resource') || [];
    var out = [];
    for (var i = 0; i < list.length; i++) { if (list[i].name) out.push(list[i].name); }
    return out;
  } catch (e) { return []; }
})()`;

/** 收集各 frame 里已经完成的资源名（performance 资源计时）。 */
async function collectEntryNames(frame, out) {
  try {
    const list = await frame.executeJavaScript(ENTRY_NAMES_JS, false);
    for (const n of list || []) {
      if (typeof n === 'string' && /^https?:/i.test(n)) out.add(stripHash(n));
    }
  } catch {
    /* 跨域 iframe 或已销毁的 frame：忽略 */
  }
  let children = [];
  try {
    children = frame.frames || [];
  } catch {
    children = [];
  }
  for (const child of children) await collectEntryNames(child, out);
}

async function collectFromFrame(frame, out) {
  try {
    if (frame.url && /^https?:/i.test(frame.url)) out.add(stripHash(frame.url));
  } catch {
    /* ignore */
  }
  try {
    const list = await frame.executeJavaScript(COLLECT_RESOURCES_JS, false);
    for (const u of list || []) {
      if (typeof u === 'string' && /^https?:/i.test(u)) out.add(stripHash(u));
    }
  } catch {
    /* 跨域 iframe 或已销毁的 frame：忽略 */
  }
  let children = [];
  try {
    children = frame.frames || [];
  } catch {
    children = [];
  }
  for (const child of children) await collectFromFrame(child, out);
}

/**
 * 运行时捕获一个 H5 游戏的全部已加载资源。
 * @returns {{ entryUrl, entryFinalUrl, resources: Array<{url,key,baseKey,host,pathname,search,contentType,size,buffer,entry}>, failed: Array, totalSize: number, elapsedMs: number }}
 */
async function captureH5(entryUrl, options = {}) {
  const {
    http,
    session,
    maxFileBytes = MAX_H5_FILE,
    maxTotalBytes = MAX_H5_TOTAL,
    maxFiles = MAX_H5_FILES,
    loadTimeout = 25000,
    minWaitMs = 4500,
    maxWaitMs = 22000,
    onProgress = null,
    referer = '',
  } = options;

  if (!http || !session) throw new AppError('INTERNAL', 'H5 捕获器缺少网络会话');
  if (!/^https?:\/\//i.test(String(entryUrl || ''))) {
    throw new AppError('INVALID_URL', 'H5 游戏入口地址不正确');
  }
  // 4399 的 H5 入口页会校验来源页：隐藏窗口直接打开（无 Referer）会返回「page err」错误页，
  // 必须带上来源页 / 站点首页作为 Referer。没有传入时退回入口同源首页。
  let entryReferer = String(referer || '').trim();
  if (!entryReferer) {
    try { entryReferer = new URL(entryUrl).origin + '/'; } catch { entryReferer = ''; }
  }
  // 延迟加载：纯工具函数（索引、映射、过滤规则）可以在普通 Node 环境里测试
  const { BrowserWindow } = require('electron');
  const startedAt = Date.now();
  const debug = process.env.FLASHNEST_H5_DEBUG === '1';
  const dbg = (...args) => {
    if (debug) console.log('[h5]', ...args);
  };
  const progress = (phase) => {
    try {
      if (onProgress) onProgress(phase);
    } catch {
      /* ignore */
    }
  };

  let win = null;
  let entryFinalUrl = stripHash(entryUrl);
  const collected = new Set();
  // 请求开始记录：不依赖 performance（大文件下载期间没有新条目，单靠条目数会误判加载完成）
  const startedAtByUrl = new Map();
  let lastActivityAt = Date.now();
  let hooked = false;

  try {
    progress('opening');
    win = new BrowserWindow({
      show: false,
      width: 1100,
      height: 800,
      webPreferences: {
        session,
        backgroundThrottling: false,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    const wc = win.webContents;
    const wcId = wc.id;
    try {
      wc.setUserAgent(USER_AGENT);
    } catch {
      /* ignore */
    }
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    try {
      session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        try {
          const sameWindow = details.webContentsId === wcId || (details.webContentsId === undefined && details.resourceType !== 'mainFrame');
          if (sameWindow && /^https?:/i.test(details.url) && !isTrackingUrl(details.url)) {
            const clean = stripHash(details.url);
            if (!startedAtByUrl.has(clean)) {
              startedAtByUrl.set(clean, Date.now());
              lastActivityAt = Date.now();
            }
          }
        } catch {
          /* ignore */
        }
        callback({});
      });
      hooked = true;
    } catch {
      hooked = false;
    }

    let loaded = false;
    let failed = '';
    wc.on('did-finish-load', () => {
      loaded = true;
      try {
        const u = stripHash(wc.getURL());
        if (u) {
          startedAtByUrl.delete(u);
          collected.add(u);
        }
        startedAtByUrl.delete(stripHash(entryUrl));
      } catch {
        /* ignore */
      }
    });
    wc.on('did-fail-load', (_event, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) failed = `${code} ${desc || ''}`.trim();
    });

    try {
      await wc.loadURL(entryUrl, entryReferer ? { httpReferrer: entryReferer } : {});
    } catch (error) {
      // 页面自身跳转时 loadURL 会以 ERR_ABORTED 结束，这种不算失败
      const msg = String((error && error.message) || error || '');
      if (!/ERR_ABORTED/i.test(msg)) failed = msg.slice(0, 120);
    }
    if (!loaded && !failed) {
      const deadline = Date.now() + loadTimeout;
      while (!loaded && !failed && Date.now() < deadline) await wait(250);
    }
    if (failed) {
      throw new AppError('H5_CAPTURE_FAILED', `H5 游戏页面没有打开成功：${failed}`);
    }

    // 等动态资源加载完：请求都已出现在 performance 条目里，且连续一段时间没有新请求
    let stable = 0;
    let loginHit = false;
    let pendingSeen = false;
    let lastPending = -1;
    const waitStart = Date.now();
    for (;;) {
      // 有正在下载的大文件（例如 Unity 的 data.unityweb）时多给一些时间，但不无限等
      const limit = pendingSeen ? Math.max(maxWaitMs, 75000) : maxWaitMs;
      if (Date.now() - waitStart >= limit) break;
      if (Date.now() - waitStart > 800 && isLoginUrl(wc.getURL(), entryUrl)) {
        loginHit = true;
        break;
      }
      const seen = new Set();
      try {
        await collectEntryNames(wc.mainFrame, seen);
      } catch {
        /* ignore */
      }
      const current = stripHash(wc.getURL() || entryUrl);
      if (current) seen.add(current);
      let newSeen = 0;
      for (const name of seen) {
        if (!collected.has(name)) {
          collected.add(name);
          newSeen += 1;
        }
      }
      // 正在进行中的请求：已开始但还没有完成条目（重定向后的旧地址可能一直等不到，交给超时兜底）
      let pending = 0;
      for (const u of startedAtByUrl.keys()) {
        if (!seen.has(u) && !collected.has(u)) pending += 1;
      }
      if (pending > 0) pendingSeen = true;
      const now = Date.now();
      if (newSeen > 0 || pending !== lastPending) lastActivityAt = now;
      lastPending = pending;
      // 网络安静一段时间才算加载完：H5 壳子常常先请求接口、隔几秒再动态加载游戏 iframe
      const quiet = now - lastActivityAt >= 5000;
      if (now - waitStart >= minWaitMs && pending === 0 && quiet) stable += 1;
      else stable = 0;
      if (stable >= 2) break;
      await wait(750);
    }

    entryFinalUrl = stripHash(wc.getURL() || entryUrl);
    dbg('capture window done', {
      ms: Date.now() - waitStart,
      finalUrl: entryFinalUrl,
      collected: collected.size,
      started: startedAtByUrl.size,
      pending: [...startedAtByUrl.keys()].filter((u) => !collected.has(u)).slice(0, 8),
    });
    if (loginHit || isLoginUrl(entryFinalUrl, entryUrl)) {
      throw new AppError(
        'H5_LOGIN_REQUIRED',
        '这个 H5 游戏需要登录 4399 账号：请先到「在线游戏」页打开 4399 并登录一次，再回来保存。',
      );
    }

    try {
      await collectFromFrame(wc.mainFrame, collected);
    } catch {
      /* ignore */
    }
  } finally {
    if (hooked) {
      try {
        session.webRequest.onBeforeRequest(null);
      } catch {
        /* ignore */
      }
    }
    try {
      if (win && !win.isDestroyed()) win.destroy();
    } catch {
      /* ignore */
    }
  }

  collected.add(entryFinalUrl);
  // 请求记录里的 URL 也一并下载（XHR/fetch 偶尔没有 performance 条目）
  for (const u of startedAtByUrl.keys()) {
    if (/^https?:/i.test(u) && !isTrackingUrl(u)) collected.add(u);
  }
  progress('downloading');

  const allUrls = [...collected].filter((u) => /^https?:/i.test(u));
  const queue = [];
  // 入口页面优先下载
  queue.push(entryFinalUrl);
  for (const u of allUrls) {
    if (u === entryFinalUrl) continue;
    if (isTrackingUrl(u)) continue;
    queue.push(u);
  }

  const resources = [];
  const failed = [];
  let totalSize = 0;
  let index = 0;
  let entryFound = false;

  const worker = async () => {
    while (index < queue.length) {
      if (resources.length >= maxFiles) return;
      const current = queue[index];
      index += 1;
      try {
        const got = await http.fetchBinary(current, {
          referer: entryFinalUrl,
          timeout: 60000,
          maxBytes: maxFileBytes,
        });
        const buffer = got.buffer;
        if (resources.length >= maxFiles) return;
        // 空响应的统计打点之类不保存（入口页面除外）
        if (buffer.length === 0 && current !== entryFinalUrl) continue;
        if (totalSize + buffer.length > maxTotalBytes && current !== entryFinalUrl) {
          failed.push({ url: current, error: '超过保存体积上限，已跳过' });
          continue;
        }
        const keys = resourceKeys(current);
        const contentType = got.contentType || '';
        const size = buffer.length;
        totalSize += size;
        const item = {
          ...keys,
          url: current,
          contentType,
          size,
          buffer,
          entry: current === entryFinalUrl,
        };
        resources.push(item);
        if (item.entry) entryFound = true;
      } catch (error) {
        if (current === entryFinalUrl) {
          throw new AppError(
            'H5_CAPTURE_FAILED',
            `H5 游戏入口页面下载失败：${(error && error.message) || '未知错误'}`,
          );
        }
        failed.push({ url: current, error: (error && error.message) || '下载失败' });
        dbg('download failed', current, (error && error.message) || error);
      }
    }
  };

  try {
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('H5_CAPTURE_FAILED', '抓取 H5 资源时出错了：' + ((error && error.message) || '未知错误'));
  }

  if (!entryFound || resources.length === 0) {
    throw new AppError('H5_CAPTURE_FAILED', '这个 H5 页面没有抓到可保存的游戏资源，可能它需要登录或不是网页游戏。');
  }

  // 4399 h5mini 壳：真正的游戏放在内层页面里。壳在 127.0.0.1 源下会因为「非 4399 域」
  // 校验和接口鉴权起不来，所以改把内层游戏页面当成本地播放入口，壳自己的脚本不保存。
  let shell = false;
  let playEntryUrl = '';
  const entryItem = resources.find((r) => r.entry);
  if (entryItem && looksLikeHtml(entryItem.buffer) && looksLikeH5miniShell(entryItem.buffer.toString('utf8'))) {
    const candidates = resources.filter((r) => (
      r !== entryItem
      && !isShellAsset(r.url)
      && /\.html?$/i.test(r.pathname)
      && looksLikeHtml(r.buffer)
      && !looksLikeH5miniShell(r.buffer.toString('utf8'))
    ));
    const inner = candidates.find((r) => /<canvas|unityloader|createunityinstance|webgl/i.test(String(r.buffer).slice(0, 30000))) || candidates[0];
    if (inner) {
      const keep = resources.filter((r) => r === inner || !isShellAsset(r.url));
      resources.length = 0;
      resources.push(...keep);
      totalSize = 0;
      for (const r of resources) {
        r.entry = r === inner;
        totalSize += r.size;
      }
      shell = true;
      playEntryUrl = inner.url;
    }
  }

  // 入口放最前面，其余按大小降序（方便排查）
  resources.sort((a, b) => Number(b.entry) - Number(a.entry));
  progress('done');
  dbg('captured', { shell, playEntryUrl, resources: resources.length, totalSize, failed: failed.length });
  return {
    entryUrl: stripHash(entryUrl),
    entryFinalUrl,
    resources,
    failed,
    totalSize,
    elapsedMs: Date.now() - startedAt,
    shell,
    playEntryUrl,
  };
}

module.exports = {
  captureH5,
  resourceKeys,
  stripHash,
  isTrackingUrl,
  isShellAsset,
  extForResource,
  mimeForResource,
  buildH5Index,
  findH5Resource,
  h5HostAllowed,
  isLoginUrl,
  sha1,
  MAX_H5_FILE,
  MAX_H5_TOTAL,
  MAX_H5_FILES,
};
