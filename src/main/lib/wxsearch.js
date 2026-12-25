'use strict';

/**
 * 微信小游戏「搜一搜 / 游戏中心」同款搜索 + 微信客户端下载触发。
 *
 * 搜索接口（微信游戏中心 H5 使用，PC 微信 4.x 自带）：
 *   POST https://game.weixin.qq.com/cgi-bin/gamecenterpcwap/getpcverticalsearch
 *        ?uin=<uin>&key=<key>&pass_ticket=<pass_ticket>&auth_session_id=<auth_session_id>
 *   body: { search_key: "关键词", parent_id: 0, search_ctx: "", limit: 15, search_type: 2 }
 *   返回: data.block_list[].wxag_list.game_list[]，每项含
 *         app_info.base.{appid, appname, icon_url, game_type_main_name, game_type_sub_name}
 *         app_info.detail.brief_intro（简介）
 *   search_type=2 为小游戏；search_type=1 为手游。
 *   联想词：GET 同前缀 /getpcsearchsuggester?search_key=...
 *
 * 鉴权：实测这些搜索接口匿名调用会返回 {"errcode":40001,"errmsg":"invalid credential"}，
 * 必须带微信登录态；只有 getpcappinfo（单个小游戏资料）是匿名可用的。
 * 因此请求策略是「先匿名、后本机会话」：先不带任何账号参数请求一次；只有接口要求凭证时，
 * 才复用本机已登录微信客户端自己的会话参数：微信在打开小游戏 / 游戏中心 / 详情页时，
 * 会把 uin、key、pass_ticket、auth_session_id 拼在 webview 请求地址里，并缓存在
 *   <radium>/web/profiles/*\/Cache/Cache_Data/*
 * 我们只读取本机微信自己的缓存（只读、不联网上传任何凭据），请求频率严格限流，
 * 与用户手动在微信里搜索的行为一致；不涉及账号密码，也不绕过任何校验。
 *
 * 下载：通过微信官方 URL Scheme weixin://dl/business/?appid=<appid> 让本机微信打开一次该小游戏，
 * 微信客户端会自行把代码包下载到 radium 缓存目录，之后由 wxgame.scanLocalGames 扫描并导入。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AppError } = require('./errors');

const WECHAT_ORIGIN = 'https://game.weixin.qq.com';
const SEARCH_PATH = '/cgi-bin/gamecenterpcwap/getpcverticalsearch';
const SUGGEST_PATH = '/cgi-bin/gamecenterpcwap/getpcsearchsuggester';
const REFERER = 'https://game.weixin.qq.com/cgi-bin/h5/static/main-window/index.html';

const MIN_REQUEST_INTERVAL_MS = 1800;
const MAX_REQUESTS_PER_MINUTE = 10;
const AUTH_FILE_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

let lastRequestAt = 0;
let requestTimes = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// 本机微信 webview 缓存目录与会话参数提取
// ---------------------------------------------------------------------------
function radiumBaseDirs(options = {}) {
  const platform = options.platform || process.platform;
  const home = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const dirs = [];
  const push = (p) => { if (p && !dirs.includes(p)) dirs.push(p); };
  if (platform === 'darwin' || platform === 'linux') {
    const radium = path.join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data', 'Documents', 'app_data', 'radium');
    push(radium);
  }
  if (platform === 'win32' || options.allPlatforms) {
    const appdata = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    push(path.join(appdata, 'Tencent', 'xwechat', 'radium'));
    push(path.join(home, 'Documents', 'xwechat_files', 'radium'));
  }
  return dirs;
}

/** 微信 webview 缓存目录（含 profile 名和 Cache_Data 路径）。 */
function wechatWebCacheDirs(options = {}) {
  const out = [];
  for (const radium of radiumBaseDirs(options)) {
    const profiles = path.join(radium, 'web', 'profiles');
    let names = [];
    try { names = fs.readdirSync(profiles); } catch { continue; }
    for (const name of names) {
      const dir = path.join(profiles, name, 'Cache', 'Cache_Data');
      try {
        if (fs.statSync(dir).isDirectory()) out.push({ profile: name, dir });
      } catch { /* ignore */ }
    }
  }
  return out;
}

/**
 * 从一个 URL / 文本片段中提取微信会话参数。
 * 微信拼接格式：...&uin=<base64>&key=<hex>&pass_ticket=<urlencoded>&auth_session_id=<...>
 */
function parseAuthFromText(text) {
  const s = Buffer.isBuffer(text) ? text.toString('latin1') : String(text || '');
  let idx = -1;
  while ((idx = s.indexOf('uin=', idx + 1)) >= 0) {
    // 取值：URL query 允许的字符（含 base64 的 + / = 和 %xx）
    let end = idx;
    while (end < s.length && end - idx < 1600) {
      const ch = s[end];
      if (/[A-Za-z0-9\-._~%&+=/]/.test(ch)) end++;
      else break;
    }
    let params;
    try {
      params = new URLSearchParams(s.slice(idx, end));
    } catch { continue; }
    const uin = params.get('uin') || '';
    const key = params.get('key') || '';
    const passTicket = params.get('pass_ticket') || '';
    if (!uin || !key || !passTicket) continue;
    if (key.length < 32) continue;
    if (uin.length < 4 || uin.length > 64) continue;
    // key 是十六进制；部分老缓存里可能混入别的内容
    if (!/^[0-9a-f]+$/i.test(key)) continue;
    return {
      uin,
      key,
      pass_ticket: passTicket,
      auth_session_id: params.get('auth_session_id') || '',
    };
  }
  return null;
}

/**
 * 扫描本机微信 webview 缓存，按文件时间从新到旧返回若干组会话参数。
 * 只读取最近 maxAgeDays 天内、小于 300KB 的缓存条目。
 */
function findAuthCandidates(options = {}) {
  const maxAgeMs = options.maxAgeMs || AUTH_FILE_MAX_AGE_MS;
  const now = Date.now();
  const files = [];
  for (const { dir, profile } of wechatWebCacheDirs(options)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const file = path.join(dir, name);
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile() || st.size < 800 || st.size > 300 * 1024) continue;
      if (now - st.mtimeMs > maxAgeMs) continue;
      files.push({ file, mtimeMs: st.mtimeMs, profile });
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out = [];
  const seen = new Set();
  for (const f of files) {
    if (out.length >= (options.limit || 6)) break;
    let buf;
    try { buf = fs.readFileSync(f.file); } catch { continue; }
    if (!buf.includes('pass_ticket=') || !buf.includes('uin=')) continue;
    const auth = parseAuthFromText(buf);
    if (!auth) continue;
    const dedupeKey = auth.key + '|' + auth.pass_ticket + '|' + auth.auth_session_id;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({ ...auth, sourceFile: f.file, mtimeMs: f.mtimeMs, profile: f.profile });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 官方搜索接口
// ---------------------------------------------------------------------------
function authQuery(auth) {
  if (!auth) return '';
  const usp = new URLSearchParams();
  usp.set('uin', auth.uin);
  usp.set('key', auth.key);
  usp.set('pass_ticket', auth.pass_ticket);
  usp.set('auth_session_id', auth.auth_session_id || '');
  return usp.toString();
}

function buildSearchBody(query, options = {}) {
  return {
    search_key: String(query || '').trim(),
    parent_id: 0,
    search_ctx: '',
    limit: Math.max(1, Math.min(Number(options.limit) || 15, 30)),
    search_type: options.searchType === 1 ? 1 : 2,
  };
}

function normalizeGame(item) {
  if (!item || typeof item !== 'object') return null;
  const info = item.app_info || {};
  const base = info.base || {};
  const detail = info.detail || {};
  const appid = String(base.appid || '').toLowerCase();
  if (!/^wx[0-9a-f]{16}$/.test(appid)) return null;
  const tags = [];
  if (base.game_type_main_name) tags.push(String(base.game_type_main_name));
  if (base.game_type_sub_name && base.game_type_sub_name !== base.game_type_main_name) {
    tags.push(String(base.game_type_sub_name));
  }
  for (const t of detail.tag_list || []) {
    const name = typeof t === 'string' ? t : t && (t.title || t.tag_name || t.name || t.text);
    if (name && !tags.includes(String(name))) tags.push(String(name));
  }
  return {
    appid,
    name: String(base.appname || item.game_title || '').trim() || `微信小游戏 ${appid.slice(-4).toUpperCase()}`,
    desc: String(detail.brief_intro || detail.desc || '').trim(),
    icon: String(base.icon_url || base.icon || '').trim(),
    tags: tags.slice(0, 4),
    category: String(base.game_type_main_name || ''),
    docid: String(item.docid || ''),
    source: 'wechat',
  };
}

/** 解析 getpcverticalsearch / getpcmixsearch 的返回。 */
function parseSearchPayload(payload) {
  if (!payload || typeof payload !== 'object') return { errcode: -1, errmsg: 'empty response', games: [] };
  const errcode = Number(payload.errcode || 0);
  const errmsg = String(payload.errmsg || '');
  if (errcode !== 0) return { errcode, errmsg, games: [] };
  const blocks = (payload.data && Array.isArray(payload.data.block_list)) ? payload.data.block_list : [];
  const games = [];
  const seen = new Set();
  const add = (item) => {
    const g = normalizeGame(item);
    if (!g || seen.has(g.appid)) return;
    seen.add(g.appid);
    games.push(g);
  };
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.game_list)) node.game_list.forEach(add);
    if (node.app_info && node.app_info.base) add(node);
  };
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.wxag_list) collect(block.wxag_list);
    if (block.direct_card) {
      const card = block.direct_card.wxag_card || block.direct_card;
      collect(card);
      if (card.wxag_list) collect(card.wxag_list);
    }
    if (block.wxag_card) collect(block.wxag_card);
    // 兜底：某些模板直接把 game_list 放在 block 上
    if (Array.isArray(block.game_list)) block.game_list.forEach(add);
  }
  return { errcode, errmsg, games };
}

async function throttle() {
  const now = Date.now();
  requestTimes = requestTimes.filter((t) => now - t < 60000);
  if (requestTimes.length >= MAX_REQUESTS_PER_MINUTE) {
    throw new AppError('WX_RATE_LIMIT', '搜索太频繁了，已自动限速，请稍等片刻再试');
  }
  const wait = lastRequestAt + MIN_REQUEST_INTERVAL_MS - now;
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
  requestTimes.push(lastRequestAt);
}

async function callOfficial(http, auth, pathname, options = {}) {
  const qs = authQuery(auth);
  // auth 为空时完全不带 uin/key/pass_ticket/auth_session_id，做匿名请求
  const url = `${WECHAT_ORIGIN}${pathname}${qs ? `?${qs}` : ''}`;
  if (!options.noThrottle) await throttle();
  const headers = {
    Accept: 'application/json, text/plain, */*',
    Referer: REFERER,
    Origin: WECHAT_ORIGIN,
    'Content-Type': 'application/json',
  };
  const isPost = options.method !== 'GET';
  try {
    const got = await http.request(url, {
      method: isPost ? 'POST' : 'GET',
      headers,
      body: isPost ? JSON.stringify(options.body || {}) : null,
      timeout: options.timeout || 12000,
      maxBytes: 2 * 1024 * 1024,
    });
    return JSON.parse(got.buffer.toString('utf8'));
  } catch (error) {
    const st = error && (error.status || (error.details && error.details.status));
    if (st === 401 || st === 403) return { errcode: 40001, errmsg: 'invalid credential', httpStatus: st };
    throw error;
  }
}

function isAuthError(errcode) {
  return errcode === 40001 || errcode === 40003 || errcode === 41001;
}

/**
 * 在微信服务器上实时搜索小游戏（对应微信「搜一搜 → 小游戏」/ 游戏中心搜索）。
 * 先匿名请求一次（不带任何账号参数）；接口要求登录态时，才复用本机微信缓存里的会话参数，
 * 并且只挑最近的少数几个候选、限频调用。全部失效时给出明确提示。
 */
async function searchGames(query, options = {}) {
  const q = String(query || '').trim();
  if (!q) return { query: '', total: 0, results: [], source: 'wechat', anonymous: false };
  const http = options.http;
  if (!http || typeof http.request !== 'function') throw new AppError('WX_SEARCH_FAILED', '网络组件不可用');
  const body = buildSearchBody(q, options);
  let lastErr = null;
  let rejectedAnonymous = false;

  // 1) 先匿名：不带 uin/key/pass_ticket/auth_session_id
  if (!options.skipAnonymous) {
    try {
      const payload = await callOfficial(http, null, SEARCH_PATH, { body, noThrottle: options.noThrottle });
      const parsed = parseSearchPayload(payload);
      if (parsed.errcode === 0) {
        const results = parsed.games.map((g) => ({ ...g, downloadable: true }));
        return { query: q, total: results.length, results, source: 'wechat', anonymous: true };
      }
      if (isAuthError(parsed.errcode)) {
        rejectedAnonymous = true;
      } else {
        lastErr = new AppError('WX_SEARCH_FAILED', `微信搜索接口返回错误：${parsed.errmsg || parsed.errcode}`);
      }
    } catch (error) {
      lastErr = error;
    }
  }

  // 2) 匿名被拒（或参数要求登录）时，用本机微信自己的登录态
  const candidates = Array.isArray(options.authCandidates) ? options.authCandidates : findAuthCandidates(options);
  if (!candidates.length) {
    throw new AppError('WX_AUTH_REQUIRED', rejectedAnonymous
      ? '微信搜索接口需要登录态（匿名请求被拒绝）：请先在电脑微信里打开任意小游戏，再回来搜索'
      : '还没找到本机微信的搜索会话：请先在电脑微信里打开任意小游戏（例如从最近使用里点开一个），再回来搜索');
  }
  const maxTries = Math.max(1, Math.min(Number(options.maxAuthTries) || 4, candidates.length));
  for (const auth of candidates.slice(0, maxTries)) {
    let payload;
    try {
      payload = await callOfficial(http, auth, SEARCH_PATH, { body, noThrottle: options.noThrottle });
    } catch (error) {
      lastErr = error;
      continue;
    }
    const parsed = parseSearchPayload(payload);
    if (parsed.errcode === 0) {
      const results = parsed.games.map((g) => ({ ...g, downloadable: true }));
      return { query: q, total: results.length, results, source: 'wechat', anonymous: false };
    }
    if (isAuthError(parsed.errcode)) {
      lastErr = new AppError('WX_AUTH_REQUIRED', '本机微信的搜索会话已过期：在电脑微信里打开任意小游戏后再试');
      continue;
    }
    throw new AppError('WX_SEARCH_FAILED', `微信搜索接口返回错误：${parsed.errmsg || parsed.errcode}`);
  }
  throw lastErr || new AppError('WX_AUTH_REQUIRED', '本机微信的搜索会话不可用：在电脑微信里打开任意小游戏后再试');
}

/** 搜索联想词：同样先匿名，被拒再用本机会话。 */
async function suggestGames(query, options = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const http = options.http;
  const tryFetch = async (auth) => {
    const qs = authQuery(auth);
    const url = `${WECHAT_ORIGIN}${SUGGEST_PATH}?search_key=${encodeURIComponent(q)}${qs ? `&${qs}` : ''}`;
    if (!options.noThrottle) await throttle();
    const got = await http.request(url, {
      timeout: 10000,
      maxBytes: 512 * 1024,
      headers: { Accept: 'application/json, text/plain, */*', Referer: REFERER },
    });
    const payload = JSON.parse(got.buffer.toString('utf8'));
    if (payload && payload.errcode === 0) {
      const list = (payload.data && payload.data.word_list) || [];
      return list.map((w) => String(w.word || '').trim()).filter(Boolean).slice(0, 10);
    }
    return null;
  };
  if (!options.skipAnonymous) {
    try {
      const words = await tryFetch(null);
      if (words) return words;
    } catch { /* 继续用本机会话 */ }
  }
  const candidates = Array.isArray(options.authCandidates) ? options.authCandidates : findAuthCandidates(options);
  for (const auth of candidates.slice(0, 2)) {
    try {
      const words = await tryFetch(auth);
      if (words) return words;
    } catch { /* 试下一个 */ }
  }
  return [];
}

/** 微信客户端协议：打开指定 appid 的小游戏（微信会下载代码包到本机缓存）。 */
function buildLaunchUrl(appid) {
  const id = String(appid || '').toLowerCase();
  if (!/^wx[0-9a-f]{16}$/.test(id)) throw new AppError('INVALID_INPUT', '小游戏 appid 不合法');
  return `weixin://dl/business/?appid=${id}`;
}

module.exports = {
  SEARCH_PATH,
  SUGGEST_PATH,
  wechatWebCacheDirs,
  parseAuthFromText,
  findAuthCandidates,
  buildSearchBody,
  parseSearchPayload,
  searchGames,
  suggestGames,
  buildLaunchUrl,
  normalizeGame,
};
