'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { isSwfBuffer, decompressSwf } = require('./swf');

/**
 * 老 Flash 游戏的「外链组件」离线兼容层（通用，不针对某一个游戏）：
 * - 很多早年游戏（Miniclip 等）运行时还要去老站点加载 gatekeeper / 统计 / 排行榜等外部 SWF；
 *   这些站点/组件早已下线，内置内核直接播会卡在加载、点开始没反应或黑屏。
 * - 做法：
 *   1) 扫描游戏 SWF 里的外链 SWF 地址，得到外部组件站点（如 www.miniclip.com）；
 *   2) 播放时用虚拟域名（该外部站点域名）承载本地播放页与本地游戏文件，让游戏的域名校验自然通过；
 *   3) 播放会话拦截所有外链 SWF 请求：已知的老组件返回内置兼容垫片，其余先查本地缓存、再联网/存档站回源，
 *      都失败时回一个合法空 SWF，保证加载回调照常触发，不再卡死。
 * 这样任何依赖同类已下线外部组件的游戏都能离线跑，不用逐个拆包改游戏。
 */

const EMPTY_SWF = Buffer.from('46575308190000007800055f00000fa000000c010040000000', 'hex');
const GATEKEEPER_SHIM_FILE = path.join(__dirname, 'compat', 'gatekeeper_as2.swf');
const MAX_EXT_SWF = 64 * 1024 * 1024;
const SOURCE_SITE_HOSTS = /(?:^|\.)(?:4399\.com|5054399\.com|7k7k\.com|7k7kimg\.com|7k7kcdn\.com)$/i;

let gatekeeperShimCache = null;
function gatekeeperShim() {
  if (!gatekeeperShimCache) {
    try {
      const buf = fs.readFileSync(GATEKEEPER_SHIM_FILE);
      gatekeeperShimCache = isSwfBuffer(buf) ? buf : EMPTY_SWF;
    } catch {
      gatekeeperShimCache = EMPTY_SWF;
    }
  }
  return gatekeeperShimCache;
}

function emptySwf() {
  return EMPTY_SWF;
}

/** 扫描已解压 SWF 里的外链 SWF 地址（http/https，去重，最多 40 条）。 */
function extractExternalSwfs(buffer) {
  if (!isSwfBuffer(buffer)) return [];
  const plain = decompressSwf(buffer);
  if (!plain) return [];
  const text = plain.toString('latin1');
  const re = /https?:\/\/[^\s'"<>\\\x00-\x1f]{3,300}?\.swf(?:\?[^\s'"<>\\\x00-\x1f]*)?/gi;
  const found = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(text))) {
    if (found.length >= 40) break;
    let raw = m[0].replace(/[)\]}>,;。]+$/, '');
    let norm;
    try {
      const u = new URL(raw);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      norm = u.href;
    } catch {
      continue;
    }
    if (seen.has(norm)) continue;
    seen.add(norm);
    found.push(norm);
  }
  return found;
}

/** 判断是否是依赖 Miniclip 老门控组件的游戏（用于兜底确保虚拟域名正确）。 */
function mentionsMiniclipGate(buffer) {
  if (!isSwfBuffer(buffer)) return false;
  const plain = decompressSwf(buffer);
  if (!plain) return false;
  return plain.includes(Buffer.from('gatekeeper_as2.swf', 'latin1'))
    || plain.includes(Buffer.from('com.miniclip.gatekeeper', 'latin1'));
}

/**
 * 分析游戏依赖的外链资源，返回 { externalSwfs, compatHost }。
 * compatHost 是播放时要伪装的站点域名：优先老门控组件所在站点（miniclip.com），否则取第一个非来源站外链域名。
 */
function detectExternalDeps(buffer) {
  const externalSwfs = extractExternalSwfs(buffer);
  const gate = mentionsMiniclipGate(buffer);
  const hosts = [];
  for (const item of externalSwfs) {
    try {
      const h = new URL(item).hostname.toLowerCase();
      if (!h || hosts.includes(h) || SOURCE_SITE_HOSTS.test(h)) continue;
      hosts.push(h);
    } catch {
      /* ignore */
    }
  }
  let compatHost = hosts.find((h) => /(^|\.)miniclip\.com$/i.test(h)) || hosts[0] || '';
  if (!compatHost && gate) compatHost = 'www.miniclip.com';
  return { externalSwfs, compatHost, gate };
}

function extCacheFile(cacheDir, url) {
  return path.join(cacheDir, crypto.createHash('sha1').update(String(url)).digest('hex') + '.swf');
}

function getFetch() {
  try {
    // 运行时在 Electron 主进程里：用 net.fetch 走系统网络/代理；单测里退回 Node fetch
    const electron = require('electron');
    if (electron && electron.net && typeof electron.net.fetch === 'function') {
      return (url, opts) => electron.net.fetch(url, opts);
    }
  } catch {
    /* not in electron */
  }
  return typeof fetch === 'function' ? (url, opts) => fetch(url, opts) : null;
}

async function fetchSwfBytes(url, opts = {}) {
  const doFetch = getFetch();
  if (!doFetch) return null;
  const timeoutMs = opts.timeoutMs || 6000;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  }, timeoutMs);
  try {
    const headers = { 'User-Agent': opts.userAgent || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' };
    if (opts.referer) headers.Referer = opts.referer;
    const res = await doFetch(url, { method: 'GET', headers, signal: controller.signal, redirect: 'follow' });
    if (!res || !res.ok) return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > MAX_EXT_SWF) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_EXT_SWF || !isSwfBuffer(buf)) return null;
    return buf;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 取一个外部 SWF 的可用字节：
 * 内置组件垫片 → 本地缓存 → 原站联网 → 互联网档案馆（Wayback）→ 合法空 SWF 兜底。
 */
async function resolveExternalSwf(urlString, options = {}) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return { buffer: emptySwf(), source: 'empty' };
  }
  const baseName = path.posix.basename(parsed.pathname).toLowerCase();
  if (baseName === 'gatekeeper_as2.swf' || /com\.miniclip\.gatekeeper/i.test(urlString)) {
    return { buffer: gatekeeperShim(), source: 'shim' };
  }
  const cacheDir = options.cacheDir;
  const cacheFile = cacheDir ? extCacheFile(cacheDir, urlString) : null;
  if (cacheFile) {
    try {
      const cached = await fsp.readFile(cacheFile);
      if (isSwfBuffer(cached)) return { buffer: cached, source: 'cache' };
    } catch {
      /* cache miss */
    }
  }
  let got = await fetchSwfBytes(urlString, { referer: options.referer, timeoutMs: options.timeoutMs || 6000 });
  if (!got && /^https?:\/\//i.test(urlString)) {
    // 老站点组件常已下线，去互联网档案馆找存档
    for (const stamp of ['2014', '2010']) {
      got = await fetchSwfBytes(`https://web.archive.org/web/${stamp}id_/${urlString}`, { timeoutMs: options.waybackTimeoutMs || 8000 });
      if (got) break;
    }
  }
  if (got) {
    if (cacheFile) {
      try {
        await fsp.mkdir(cacheDir, { recursive: true });
        await fsp.writeFile(cacheFile, got);
      } catch {
        /* 缓存写失败不影响播放 */
      }
    }
    return { buffer: got, source: 'network' };
  }
  return { buffer: emptySwf(), source: 'empty' };
}

module.exports = {
  emptySwf,
  gatekeeperShim,
  extractExternalSwfs,
  detectExternalDeps,
  resolveExternalSwf,
  extCacheFile,
};
