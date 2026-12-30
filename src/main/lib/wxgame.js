'use strict';

/**
 * 微信小游戏支持：
 *  - 扫描本机微信缓存（macOS / Windows 常见路径，兼容新版 4.x 目录）里的小游戏包（*.wxapkg）
 *  - 识别小游戏（主包内含 game.js）并解析名称 / 图标 / 简介 / 版本 / 分包 / 引擎插件
 *  - 把本机缓存或公开镜像里的包解包进本地游戏库（kind: 'wxgame'），之后完全离线运行
 *  - 免登录搜索：目录来自公开数据（内置目录 + 用户可增补的目录文件），不依赖微信账号或 token
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const {
  parseWxapkg, extractWxapkg, readWxapkgEntry,
} = require('./wxapkg');
const { AppError } = require('./errors');

const CATALOG_PATH = path.join(__dirname, 'wxgame-catalog.json');
const WX_ID_PREFIX = 'wx_';
const MAX_ICON_BYTES = 512 * 1024;

function loadBundledCatalog() {
  try {
    const raw = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
    return Array.isArray(raw.games) ? raw.games : [];
  } catch {
    return [];
  }
}

/** 合并内置目录与数据目录里的自定义目录（用户可自行增补 pkgUrl 指向的免登录镜像）。 */
function loadCatalog(dataDir) {
  const map = new Map();
  const add = (entries) => {
    for (const e of entries || []) {
      if (!e || !e.appid || !/^[a-z0-9_-]{3,64}$/i.test(String(e.appid))) continue;
      const prev = map.get(e.appid) || {};
      map.set(e.appid, {
        ...prev,
        ...e,
        appid: e.appid,
        name: String(e.name || prev.name || '').trim(),
        desc: String(e.desc || prev.desc || '').trim(),
        icon: String(e.icon || prev.icon || '').trim(),
      });
    }
  };
  add(loadBundledCatalog());
  if (dataDir) {
    try {
      const file = path.join(dataDir, 'wxgame-catalog.json');
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        add(Array.isArray(raw) ? raw : raw && Array.isArray(raw.games) ? raw.games : []);
      }
    } catch {
      // 自定义目录损坏时忽略
    }
  }
  return map;
}

function wxIdFor(appid) {
  const clean = String(appid || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
  return (WX_ID_PREFIX + clean).replace(/[^a-z0-9_\-]/g, '').slice(0, 60);
}

function appidFromWxId(id) {
  return String(id || '').replace(/^wx_/, '');
}

// ---------------------------------------------------------------------------
// 本机微信缓存路径
// ---------------------------------------------------------------------------

/**
 * 返回可能的微信小游戏缓存根目录（根目录下包含 packages/<appid>/<version>/*.wxapkg 与 icon/<appid>.png）。
 * 支持两种目录布局：
 *  - 旧版（3.x / 早期 4.x）：<根>/packages、<根>/icon、<根>/Applet/<hash>/<appid>/usr
 *  - 微信 4.x（xwechat / radium，本机 4.2.1 实测）：
 *      ~/Library/Containers/com.tencent.xinWeChat/Data/Documents/app_data/radium/users/<hash>/applet
 *      ├─ packages/<appid>/<version>/{__WITHOUT_MULTI_PLUGINCODE__.wxapkg,_libs_.wxapkg,...}
 *      ├─ local/<appid>/usr/{gamecaches,__GAME_FILE_CACHE,...}
 *      └─ icon/<appid>_<hash>.png
 * 带 * 的路径由 existingWechatRoots() 展开。
 */
function wechatCacheRoots(options = {}) {
  const platform = options.platform || process.platform;
  const home = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const roots = [];
  const push = (p) => { if (p && !roots.includes(p)) roots.push(p); };
  if (platform === 'darwin' || platform === 'linux') {
    const container = path.join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data');
    const radium = path.join(container, 'Documents', 'app_data', 'radium');
    // 微信 4.x（xwechat / radium）每个登录账号一个 <hash> 目录：优先用最新的 4.x 缓存
    push(path.join(radium, 'users', '*', 'applet'));
    push(path.join(radium, 'Applet'));
    push(path.join(radium, 'users', '*', 'Applet'));
    push(path.join(container, '.wxapplet'));
    push(path.join(container, 'Documents', 'xwechat_files', 'Applet'));
    push(path.join(container, 'Documents', 'xwechat_files', 'applet'));
    push(path.join(home, 'Library', 'Application Support', 'com.tencent.xinWeChat', '.wxapplet'));
  }
  if (platform === 'win32' || options.allPlatforms) {
    const appdata = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    push(path.join(appdata, 'Tencent', 'xwechat', 'radium', 'users', '*', 'applet'));
    push(path.join(appdata, 'Tencent', 'xwechat', 'radium', 'Applet'));
    push(path.join(appdata, 'Tencent', 'xwechat', 'All Users', 'config', 'radium', 'users', '*', 'applet'));
    push(path.join(appdata, 'Tencent', 'xwechat', 'All Users', 'config', 'radium', 'Applet'));
    push(path.join(appdata, 'Tencent', 'WeChat', 'Applet'));
    push(path.join(home, 'Documents', 'WeChat Files', 'Applet'));
    push(path.join(home, 'Documents', 'WeChat Files', 'AppData', 'radium', 'users', '*', 'applet'));
    push(path.join(home, 'Documents', 'xwechat_files', 'Applet'));
    push(path.join(home, 'Documents', 'xwechat_files', 'applet'));
  }
  return roots;
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** 展开路径里的 *（只匹配目录，忽略隐藏目录）。 */
function expandGlob(pattern) {
  const star = pattern.indexOf('*');
  if (star < 0) return [pattern];
  const dir = pattern.slice(0, star).replace(/[\\/]+$/, '') || path.sep;
  const rest = pattern.slice(star + 1).replace(/^[\\/]+/, '');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const candidate = path.join(dir, name, rest);
    if (rest.includes('*')) out.push(...expandGlob(candidate));
    else if (isDir(candidate)) out.push(candidate);
  }
  return out;
}

function existingWechatRoots(options = {}) {
  const out = [];
  for (const pattern of wechatCacheRoots(options)) {
    for (const p of expandGlob(pattern)) {
      if (!out.includes(p) && isDir(p)) out.push(p);
    }
  }
  return out;
}

function readIconData(file, mime) {
  try {
    const buf = fs.readFileSync(file);
    if (!buf.length || buf.length > MAX_ICON_BYTES) return '';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

/** 微信 4.x 的图标文件名是 <appid>_<hash>.png；旧版是 <appid>.png。 */
function findIconFile(root, appid) {
  const iconDir = path.join(root, 'icon');
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
    const file = path.join(iconDir, appid + ext);
    try {
      if (fs.statSync(file).size > 0) return file;
    } catch { /* continue */ }
  }
  let names = [];
  try { names = fs.readdirSync(iconDir); } catch { return ''; }
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
    const hit = names.find((n) => n.startsWith(appid + '_') && n.toLowerCase().endsWith(ext));
    if (hit) {
      const file = path.join(iconDir, hit);
      try { if (fs.statSync(file).size > 0) return file; } catch { /* ignore */ }
    }
  }
  return '';
}

function versionParts(v) {
  return String(v || '').split(/[^0-9]+/).filter(Boolean).map((n) => Number(n) || 0);
}
function compareVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function listVersions(pkgDir) {
  let names = [];
  try {
    names = fs.readdirSync(pkgDir).filter((n) => {
      try {
        return fs.statSync(path.join(pkgDir, n)).isDirectory();
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
  return names.sort((a, b) => compareVersion(b, a));
}

function mainPackageRank(name) {
  // 微信 4.x 小游戏（尤其是 Cocos / Unity / Laya）主包叫 __WITHOUT_MULTI_PLUGINCODE__.wxapkg，
  // 旧版是 __APP__.wxapkg；其余 _libs_ / _subpackages_* / _wasmcode_ 等都算分包。
  if (name === '__WITHOUT_MULTI_PLUGINCODE__.wxapkg') return 0;
  if (name === '__APP__.wxapkg') return 1;
  if (name === '__FULL__.wxapkg') return 2;
  return 3;
}

function listWxapkgFiles(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((n) => /\.wxapkg$/i.test(n))
      .map((n) => ({ name: n, file: path.join(dir, n) }))
      .sort((a, b) => mainPackageRank(a.name) - mainPackageRank(b.name) || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

function detectEngine(gamePlugins, files) {
  const plugins = gamePlugins || {};
  if (plugins.cocos || (plugins.Cocos && plugins.Cocos.provider)) return 'Cocos';
  const names = new Set(files.map((f) => f.name));
  if (names.has('cocos2d-js-min.js') || names.has('cocos/cocos2d-js-min.js')) return 'Cocos';
  if (names.has('laya.core.js') || [...names].some((n) => /^laya\./i.test(n))) return 'Laya';
  if (names.has('egret.js') || [...names].some((n) => /^egret\./i.test(n))) return 'Egret';
  return '原生';
}

// 主包解析缓存：wx:scan / wx:search / wx:add 会反复扫描同一批缓存包，避免每次重新解密解包。
const mainParseCache = new Map();
const MAIN_CACHE_LIMIT = 160;

function parsePackageCached(file, appid) {
  let stats;
  try {
    stats = fs.statSync(file);
  } catch {
    return null;
  }
  const key = `${file}|${stats.size}|${stats.mtimeMs}|${appid || ''}`;
  const hit = mainParseCache.get(key);
  if (hit) return hit;
  let value = null;
  try {
    const parsed = parseWxapkg(fs.readFileSync(file), { appid });
    let config = {};
    try {
      const raw = readWxapkgEntry(parsed, 'app-config.json');
      if (raw) config = JSON.parse(raw.toString('utf8'));
    } catch { config = {}; }
    value = {
      names: parsed.files.map((f) => f.name),
      fileCount: parsed.files.length,
      encrypted: parsed.encrypted,
      config,
      mtimeMs: stats.mtimeMs,
    };
  } catch {
    value = null;
  }
  if (mainParseCache.size >= MAIN_CACHE_LIMIT) mainParseCache.clear();
  mainParseCache.set(key, value);
  return value;
}

/** 解析某个版本目录下的小游戏信息；不是小游戏（没有 game.js）返回 null。 */
function inspectVersionDir(versionDir, extra = {}) {
  const files = listWxapkgFiles(versionDir);
  if (files.length === 0) return null;
  // 主包一般是排序后的第一个；个别游戏根目录 game.js 放在别的包里，再顺序找一遍。
  let main = null;
  let parsed = null;
  for (const f of files) {
    const info = parsePackageCached(f.file, extra.appid);
    if (!info) continue;
    if (info.names.includes('game.js')) { main = f; parsed = info; break; }
    if (!main && !parsed) { main = f; parsed = info; }
  }
  if (!parsed) return null;
  if (!parsed.names.includes('game.js')) return { isGame: false };
  const config = parsed.config || {};
  let totalSize = 0;
  const pkgFiles = [];
  for (const f of files) {
    try {
      totalSize += fs.statSync(f.file).size;
      pkgFiles.push(f.file);
    } catch { /* ignore */ }
  }
  // 把主包挪到 pkgFiles 第一位，安装时先解主包
  if (main && pkgFiles[0] !== main.file) {
    const idx = pkgFiles.indexOf(main.file);
    if (idx > 0) { pkgFiles.splice(idx, 1); pkgFiles.unshift(main.file); }
  }
  return {
    isGame: true,
    appid: extra.appid,
    version: extra.version,
    engine: detectEngine(config.gamePlugins || config.plugins, parsed.names.map((name) => ({ name }))),
    orientation: config.deviceOrientation === 'landscape' ? 'landscape' : 'portrait',
    subPackages: Array.isArray(config.subPackages) ? config.subPackages.map((s) => s.name || s.root || '').filter(Boolean) : [],
    gamePlugins: config.gamePlugins || config.plugins || {},
    pkgFiles,
    fileCount: parsed.fileCount,
    size: totalSize,
    mtimeMs: parsed.mtimeMs || 0,
    encrypted: parsed.encrypted,
  };
}

// ---------------------------------------------------------------------------
// 插件包（__plugin__/<provider>/<ver>/__PLUGINCODE__.wxapkg）
// ---------------------------------------------------------------------------
function listPluginCandidates(root, provider) {
  const out = [];
  const seen = new Set();
  // 旧版布局：packages/__plugin__/<provider>/<ver>/__PLUGINCODE__.wxapkg
  // 微信 4.x 布局：packages/<provider>/<ver>/__PLUGINCODE__.wxapkg（如 UnityPlugin wxe5a48f1ed5f544b7）
  const dirs = [
    path.join(root, 'packages', '__plugin__', provider),
    path.join(root, 'packages', provider),
  ];
  for (const dir of dirs) {
    for (const v of listVersions(dir)) {
      const pkg = path.join(dir, v, '__PLUGINCODE__.wxapkg');
      if (seen.has(pkg) || !fs.existsSync(pkg)) continue;
      seen.add(pkg);
      out.push({ file: pkg, version: v });
    }
  }
  return out;
}

const pluginTokensCache = new Map();
function versionTokensInJs(code) {
  const set = new Set();
  const m = String(code || '').match(/\b\d+\.\d+\.\d+\b/g) || [];
  for (const v of m) set.add(v);
  return set;
}

/** 读取插件包里 plugin.js 出现过的完整 x.y.z 版本号集合（带缓存）。 */
function pluginPackageVersionTokens(pkgFile, provider) {
  try {
    const st = fs.statSync(pkgFile);
    const key = `${pkgFile}|${st.size}|${st.mtimeMs}`;
    if (pluginTokensCache.has(key)) return pluginTokensCache.get(key);
    const parsed = parseWxapkg(fs.readFileSync(pkgFile), { appid: provider });
    const raw = readWxapkgEntry(parsed, 'plugin.js');
    const tokens = raw ? versionTokensInJs(raw.toString('utf8')) : new Set();
    if (pluginTokensCache.size > 80) pluginTokensCache.clear();
    pluginTokensCache.set(key, tokens);
    return tokens;
  } catch {
    return new Set();
  }
}

function installedPluginVersionTokens(wxDir, provider) {
  try {
    const file = path.join(wxDir, '__plugin__', provider, 'plugin.js');
    const st = fs.statSync(file);
    const key = `${file}|${st.size}|${st.mtimeMs}`;
    if (pluginTokensCache.has(key)) return pluginTokensCache.get(key);
    const tokens = versionTokensInJs(fs.readFileSync(file, 'utf8'));
    if (pluginTokensCache.size > 80) pluginTokensCache.clear();
    pluginTokensCache.set(key, tokens);
    return tokens;
  } catch {
    return new Set();
  }
}

function normalizePluginWants(providersOrMap, versions) {
  const out = [];
  const seen = new Map();
  const push = (provider, wantVersion) => {
    const p = String(provider || '').trim();
    if (!p) return;
    const want = String(wantVersion || '').trim();
    const cleanWant = want && want.toLowerCase() !== 'latest' ? want : '';
    if (!seen.has(p)) {
      const item = { provider: p, wantVersion: cleanWant };
      seen.set(p, item);
      out.push(item);
    } else if (cleanWant && !seen.get(p).wantVersion) {
      seen.get(p).wantVersion = cleanWant;
    }
  };
  if (Array.isArray(providersOrMap)) {
    for (const p of providersOrMap) {
      if (typeof p === 'string') push(p, versions && versions[p]);
      else if (p && typeof p === 'object') push(p.provider, p.version || (versions && versions[p.provider]));
    }
  } else if (providersOrMap && typeof providersOrMap === 'object') {
    for (const entry of Object.values(providersOrMap)) {
      if (entry && typeof entry === 'object') push(entry.provider, entry.version);
    }
  }
  return out;
}

function pickPluginFromCandidates(candidates, wantVersion) {
  if (!candidates || !candidates.length) return null;
  if (wantVersion) {
    for (const c of candidates) {
      if (pluginPackageVersionTokens(c.file, c.provider || '').has(wantVersion)) {
        return { file: c.file, version: c.version, matched: true, declaredVersion: wantVersion };
      }
    }
  }
  const first = candidates[0];
  return { file: first.file, version: first.version, matched: !wantVersion, declaredVersion: wantVersion || '' };
}

/** 在单个微信缓存根里找插件包：优先匹配游戏声明的 version（在 plugin.js 中核对完整版本号）。 */
function findPluginPackages(root, providersOrMap, versions) {
  const out = {};
  for (const { provider, wantVersion } of normalizePluginWants(providersOrMap, versions)) {
    const cands = listPluginCandidates(root, provider).map((c) => ({ ...c, provider }));
    const picked = pickPluginFromCandidates(cands, wantVersion);
    if (picked) out[provider] = picked;
  }
  return out;
}

/** 跨多个缓存根找插件：任一缓存根有声明的精确版本就优先使用，避免装了高版本导致 SystemJS 找不到 chunk。 */
function findPluginPackagesMultiRoot(roots, providersOrMap, versions) {
  const rootList = (roots || []).filter(Boolean);
  const out = {};
  for (const { provider, wantVersion } of normalizePluginWants(providersOrMap, versions)) {
    const cands = [];
    for (const root of rootList) {
      for (const c of listPluginCandidates(root, provider)) cands.push({ ...c, provider });
    }
    const picked = pickPluginFromCandidates(cands, wantVersion);
    if (picked) out[provider] = picked;
  }
  return out;
}

function pluginMismatchWarnings(copied) {
  const warnings = [];
  for (const c of copied || []) {
    if (c && c.matched === false && c.declaredVersion) {
      warnings.push(`引擎插件需要版本 ${c.declaredVersion}，本机微信缓存里没找到该版本，已用其他版本代替，可能导致加载报错`);
    }
  }
  return warnings;
}

function dirSize(dir, limit = 400 * 1024 * 1024) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const p = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.isFile()) {
        try { total += fs.statSync(p).size; } catch { /* ignore */ }
        if (total > limit) return total;
      }
    }
  }
  return total;
}

/**
 * 找到微信为该小游戏保存的运行数据目录（里面有 gamecaches / __GAME_FILE_CACHE 等远程资源缓存）。
 * 微信 4.x：<根>/local/<appid>/usr
 * 旧版：<根>/Applet/<hash>/<appid>/usr
 */
function findAppletUsrDir(root, appid) {
  let best = '';
  let bestSize = -1;
  const candidates = [path.join(root, 'local', appid, 'usr')];
  const appletDir = path.join(root, 'Applet');
  try {
    const hashes = fs.readdirSync(appletDir).filter((n) => n !== 'shared');
    for (const hash of hashes) candidates.push(path.join(appletDir, hash, appid, 'usr'));
  } catch { /* ignore */ }
  for (const usr of candidates) {
    if (!isDir(usr)) continue;
    const size = dirSize(usr, 200 * 1024 * 1024);
    if (size > bestSize) { bestSize = size; best = usr; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 扫描
// ---------------------------------------------------------------------------
function scanLocalGames(options = {}) {
  const catalog = options.catalog || loadCatalog(options.dataDir);
  const roots = options.roots || existingWechatRoots(options);
  const onlyAppid = String(options.appid || '').toLowerCase();
  const games = [];
  const seen = new Set();
  let miniPrograms = 0;
  let totalMiniPrograms = 0;
  for (const root of roots) {
    const pkgsDir = path.join(root, 'packages');
    let appDirs = [];
    try {
      appDirs = fs.readdirSync(pkgsDir).filter((n) => {
        if (n === '__plugin__' || n.startsWith('.')) return false;
        try { return fs.statSync(path.join(pkgsDir, n)).isDirectory(); } catch { return false; }
      });
    } catch {
      continue;
    }
    for (const appid of appDirs) {
      if (onlyAppid && appid.toLowerCase() !== onlyAppid) continue;
      if (seen.has(appid)) continue;
      const versions = listVersions(path.join(pkgsDir, appid));
      let found = null;
      let checkedAny = false;
      for (const version of versions) {
        const info = inspectVersionDir(path.join(pkgsDir, appid, version), { appid, version });
        if (!info) continue;
        checkedAny = true;
        if (info.isGame) { found = info; break; }
      }
      if (!found) {
        // 同一个 appid 多个版本都可能不是小游戏；只统计一次
        if (checkedAny) { miniPrograms++; totalMiniPrograms++; }
        continue;
      }
      seen.add(appid);
      const entry = catalog.get(appid) || {};
      const iconFile = findIconFile(root, appid);
      const icon = (iconFile && readIconData(iconFile, /\.png$/i.test(iconFile) ? 'image/png' : 'image/jpeg')) || entry.icon || '';
      const providers = Object.values(found.gamePlugins || {}).map((p) => p && p.provider).filter(Boolean);
      const plugins = findPluginPackagesMultiRoot(roots, found.gamePlugins);
      const usrDir = findAppletUsrDir(root, appid);
      const usrSize = usrDir ? dirSize(usrDir, 400 * 1024 * 1024) : 0;
      const name = entry.name || `微信小游戏 ${appid.slice(-4).toUpperCase()}`;
      games.push({
        appid,
        name,
        desc: entry.desc || '',
        icon,
        iconFile,
        version: found.version,
        engine: found.engine,
        orientation: found.orientation,
        subPackages: found.subPackages,
        gamePlugins: found.gamePlugins,
        plugins: Object.keys(plugins),
        pluginPackages: plugins,
        pkgFiles: found.pkgFiles,
        usrDir,
        usrSize,
        size: found.size + usrSize,
        fileCount: found.fileCount,
        mtimeMs: found.mtimeMs,
        root,
        named: !!entry.name,
      });
    }
  }
  return { games, roots, miniPrograms: totalMiniPrograms, scannedAt: new Date().toISOString() };
}

// ---------------------------------------------------------------------------
// 微信官方小游戏资料（免登录）：名称 / 图标 / 横竖屏
// GET https://game.weixin.qq.com/cgi-bin/gamecenterpcwap/getpcappinfo?appid=<appid>
// ---------------------------------------------------------------------------
const APPINFO_URL = 'https://game.weixin.qq.com/cgi-bin/gamecenterpcwap/getpcappinfo?appid=';
const APPINFO_TTL = 7 * 24 * 3600 * 1000;
const APPINFO_FAIL_TTL = 3600 * 1000;

function appInfoCachePath(dataDir) {
  return dataDir ? path.join(dataDir, 'wxappinfo-cache.json') : '';
}

function loadAppInfoCache(dataDir) {
  const file = appInfoCachePath(dataDir);
  if (!file) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function saveAppInfoCache(dataDir, cache) {
  const file = appInfoCachePath(dataDir);
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache, null, 2), 'utf8');
  } catch { /* 缓存写不进去不影响结果 */ }
}

function appInfoFromPayload(payload) {
  if (!payload || payload.errcode !== 0 || !payload.data) return null;
  const info = payload.data;
  const app = info.app_info || {};
  const name = String(app.app_name || '').trim();
  if (!name) return null;
  return {
    appid: String(info.appid || '').toLowerCase(),
    app_name: name,
    app_icon: String(app.app_icon || '').trim(),
    desc: String(app.app_desc || app.desc || info.desc || '').trim(),
    orientation: info.device_orientation === 'landscape' ? 'landscape' : info.device_orientation === 'portrait' ? 'portrait' : '',
    updatedAt: Date.now(),
  };
}

async function fetchAppInfo(appid, http, options = {}) {
  const got = await http.request(APPINFO_URL + encodeURIComponent(appid), {
    timeout: options.timeout || 8000,
    maxBytes: 512 * 1024,
  });
  const text = got.buffer.toString('utf8');
  return appInfoFromPayload(JSON.parse(text));
}

/**
 * 用微信官方资料接口补全本机扫描结果里的真实游戏名/图标/横竖屏（匿名接口，不需要登录）。
 * 结果缓存到 <dataDir>/wxappinfo-cache.json，7 天内不再重复请求；失败 1 小时后才重试。
 */
async function enrichLocalGames(games, options = {}) {
  const { dataDir, http, concurrency = 4 } = options;
  if (!Array.isArray(games) || !http || typeof http.request !== 'function') return games;
  const cache = loadAppInfoCache(dataDir);
  const now = Date.now();
  const queued = games.filter((g) => {
    if (!g || !g.appid) return false;
    const c = cache[g.appid];
    if (!c) return true;
    if (c.app_name) return now - (c.updatedAt || 0) > APPINFO_TTL;
    return now - (c.failAt || 0) > APPINFO_FAIL_TTL;
  }).slice(0, 40);
  let cursor = 0;
  const worker = async () => {
    while (cursor < queued.length) {
      const g = queued[cursor++];
      try {
        const info = await fetchAppInfo(g.appid, http, { timeout: options.timeout || 8000 });
        if (info) cache[g.appid] = info;
        else cache[g.appid] = { ...(cache[g.appid] || {}), appid: g.appid, updatedAt: now, failAt: now };
      } catch {
        cache[g.appid] = { ...(cache[g.appid] || {}), appid: g.appid, updatedAt: now, failAt: now };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queued.length || 1)) }, () => worker()));
  if (queued.length) saveAppInfoCache(dataDir, cache);
  for (const g of games) {
    const info = g && cache[g.appid];
    if (!info) continue;
    if (info.app_name) { g.name = info.app_name; g.named = true; }
    if (info.app_icon && !g.icon) g.icon = info.app_icon;
    if (info.orientation) g.orientation = info.orientation;
  }
  return games;
}

// ---------------------------------------------------------------------------
// 安装（解包到本地游戏库）
// ---------------------------------------------------------------------------
function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function copyPlugins(wxDir, providers, pluginPackages) {
  const copied = [];
  for (const provider of providers || []) {
    const info = pluginPackages && pluginPackages[provider];
    if (!info || !info.file) continue;
    try {
      const parsed = parseWxapkg(fs.readFileSync(info.file), { appid: provider });
      const destDir = path.join(wxDir, '__plugin__', provider);
      fs.mkdirSync(destDir, { recursive: true });
      for (const f of parsed.files) {
        if (f.rawName.endsWith('/')) continue;
        if (f.name !== 'plugin.js' && f.name !== 'plugin.json' && !/^[a-z0-9_.-]+$/i.test(f.name)) continue;
        fs.writeFileSync(path.join(destDir, f.name), parsed.buffer.subarray(f.offset, f.offset + f.size));
      }
      if (fs.existsSync(path.join(destDir, 'plugin.js'))) {
        copied.push({ provider, version: info.version, matched: info.matched !== false, declaredVersion: info.declaredVersion || '' });
      }
    } catch {
      // 单个插件失败不影响主流程；运行时 requirePlugin 会退化为空壳
    }
  }
  return copied;
}

function buildGameRecord({ appid, version, name, desc, engine, orientation, subPackages, size, cover, providers, copiedPlugins, origin, sourceKind }) {
  const id = wxIdFor(appid);
  const now = new Date().toISOString();
  return {
    id,
    title: name || `微信小游戏 ${String(appid).slice(-4).toUpperCase()}`,
    kind: 'wxgame',
    category: '微信小游戏',
    description: desc || '',
    fileName: 'game.js',
    entryFile: 'game.js',
    size: Number(size) || 0,
    checksum: 'wxapkg:' + appid + ':' + version,
    width: orientation === 'landscape' ? 1280 : 720,
    height: orientation === 'landscape' ? 720 : 1280,
    appid,
    wxVersion: String(version || ''),
    wxEngine: engine || '原生',
    orientation: orientation === 'landscape' ? 'landscape' : 'portrait',
    subPackages: subPackages || [],
    plugins: (copiedPlugins || []).map((p) => p.provider),
    missingPlugins: (providers || []).filter((p) => !(copiedPlugins || []).some((c) => c.provider === p)),
    iconUrl: cover || '',
    source: {
      site: 'wxgame',
      siteName: sourceKind === 'mirror' ? '微信小游戏 · 公开镜像' : '微信小游戏 · 本机微信',
      pageUrl: origin || '',
      appid,
    },
    createdAt: now,
    updatedAt: now,
    playCount: 0,
    favorite: false,
  };
}

function saveCover(store, id, iconBuffer) {
  if (!iconBuffer || !iconBuffer.length) return;
  try {
    fs.writeFileSync(path.join(store.gameDir(id), 'cover.png'), iconBuffer);
  } catch { /* ignore */ }
}

function findExistingGame(store, appid) {
  const id = wxIdFor(appid);
  const game = store.getGame(id);
  return game || null;
}

function extractPackagesIntoWxDir(wxDir, pkgs, appid) {
  fs.mkdirSync(wxDir, { recursive: true });
  let total = 0;
  for (const pkg of pkgs) {
    const res = extractWxapkg(pkg.buffer, { appid, outDir: wxDir });
    total += res.bytes;
  }
  if (!fs.existsSync(path.join(wxDir, 'game.js'))) throw new AppError('WXGAME_INCOMPLETE', '包里没有 game.js 主入口，请先在电脑微信里完整打开一次该小游戏再添加');
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(path.join(wxDir, 'app-config.json'), 'utf8'));
  } catch { config = {}; }
  return { total, config };
}

// ---------------------------------------------------------------------------
// 添加时完整性检测：拦截缺启动核心分包（data-package / wasmcode* / main 等）或大量分包未下载的包
// ---------------------------------------------------------------------------
const CORE_SUBPACKAGE_NAMES = /^(wasmcode\d*|data-package|main|libs|scripts?)$/i;

function subPackageSpecs(config) {
  const list = Array.isArray(config && config.subPackages) ? config.subPackages : [];
  const out = [];
  for (const sp of list) {
    if (!sp) continue;
    const root = String(sp.root || (sp.name ? sp.name + '/' : '')).replace(/^\/+|\/+$/g, '');
    if (!root) continue;
    const name = String(sp.name || root);
    const lastSeg = root.split('/').pop();
    out.push({ name, root, core: CORE_SUBPACKAGE_NAMES.test(lastSeg) || CORE_SUBPACKAGE_NAMES.test(name) });
  }
  return out;
}

function evaluateSubpackages(config, hasRootFn) {
  const specs = subPackageSpecs(config);
  const missing = specs.filter((s) => !hasRootFn(s.root));
  const coreMissing = missing.filter((s) => s.core);
  const ratio = specs.length ? missing.length / specs.length : 0;
  // 分包缺失不再硬拦截添加（微信按需下载分包，Mac 微信 wasm 还走原生桥不落分包文件）：
  // 先保证能进主菜单/主玩法，分包与 usr 缓存由 syncLocalCache 在添加和启动时自动补齐。
  const hardBlocked = false;
  return {
    total: specs.length,
    missing: missing.map((s) => s.name),
    coreMissing: coreMissing.map((s) => s.name),
    missingRatio: ratio,
    ok: missing.length === 0,
    hardBlocked,
  };
}

function dirHasFiles(p) {
  try {
    const st = fs.statSync(p);
    if (st.isFile()) return st.size > 0;
    if (!st.isDirectory()) return false;
    return fs.readdirSync(p).length > 0;
  } catch { return false; }
}

function checkDiskSubpackages(wxDir) {
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(wxDir, 'app-config.json'), 'utf8')); } catch { config = {}; }
  return evaluateSubpackages(config, (root) => dirHasFiles(path.join(wxDir, root)));
}

function checkPkgFilesSubpackages(pkgFiles, appid) {
  let config = {};
  const allNames = [];
  for (const f of pkgFiles || []) {
    const info = parsePackageCached(f, appid);
    if (!info) continue;
    if (!Array.isArray(config.subPackages) && info.config && Array.isArray(info.config.subPackages)) config = info.config || {};
    for (const n of info.names) allNames.push(String(n).replace(/^\/+/, ''));
  }
  return evaluateSubpackages(config, (root) => {
    const prefix = root + '/';
    for (const n of allNames) { if (n === root || n.startsWith(prefix)) return true; }
    return false;
  });
}

function incompleteError(check) {
  const detail = check && check.coreMissing && check.coreMissing.length
    ? `缺少主入口分包：${check.coreMissing.slice(0, 4).join('、')}`
    : '缺少 game.js 主入口文件';
  return new AppError('WXGAME_INCOMPLETE', `本机微信主包不完整（${detail}），请先在电脑微信里打开这个游戏并进入主界面，再回来添加`);
}

function subpackageWarnings(check) {
  if (!check || !check.missing.length) return [];
  return [`有 ${check.missing.length} 个分包暂未在本机微信缓存（${check.missing.slice(0, 3).join('、')}${check.missing.length > 3 ? ' 等' : ''}）。若之后在电脑微信里玩到对应玩法，启动时会自动同步`];
}

function isInstalledComplete(wxDir) {
  return dirHasFiles(path.join(wxDir, 'game.js'));
}

// 微信运行目录里允许“增量覆盖更新”的远程资源缓存目录（不是玩家存档，更新它只会更全）
const USR_CACHE_SYNC_DIRS = ['gamecaches', '__GAME_FILE_CACHE'];

function walkFilesSync(rootDir, onFile) {
  const stack = [rootDir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile()) onFile(full);
    }
  }
}

/**
 * 增量同步电脑微信里该小游戏新产生的缓存：
 * 1) local/<appid>/usr 下的远程资源缓存（gamecaches / __GAME_FILE_CACHE）：目标缺失或源更大/更新时拷贝；
 * 2) 其它 usr 文件/配置：只在目标不存在时补拷，绝不覆盖玩家在 FlashNest 里的本地存档；
 * 3) packages/<appid>/<ver>/ 里本机新下载的分包 .wxapkg：只提取 wx/ 里仍缺失的分包目录（不动主包与存档）。
 */
function syncLocalCache(store, game, options = {}) {
  const result = { addedSubpackages: [], syncedFiles: 0, syncedBytes: 0 };
  if (!store || !game || !game.appid) return result;
  const dir = store.gameDir(game.id);
  const wxDir = path.join(dir, 'wx');
  if (!dirHasFiles(path.join(wxDir, 'game.js'))) return result;
  const destUsr = path.join(dir, 'wxdata', 'usr');
  const roots = Array.isArray(options.roots) && options.roots.length ? options.roots : existingWechatRoots();

  for (const root of roots) {
    let usrDir = '';
    try { usrDir = findAppletUsrDir(root, game.appid); } catch { usrDir = ''; }
    if (usrDir) {
      walkFilesSync(usrDir, (srcFile) => {
        try {
          const rel = path.relative(usrDir, srcFile).split(path.sep).join('/');
          if (!rel) return;
          const isCacheFile = USR_CACHE_SYNC_DIRS.some((d) => rel.startsWith(d + '/'));
          const dstFile = path.join(destUsr, ...rel.split('/'));
          const st = fs.statSync(srcFile);
          if (st.size > 200 * 1024 * 1024) return;
          let copyIt = false;
          if (!fs.existsSync(dstFile)) copyIt = true;
          else if (isCacheFile) {
            const dstSt = fs.statSync(dstFile);
            if (dstSt.size !== st.size || st.mtimeMs > dstSt.mtimeMs + 2000) copyIt = true;
          }
          if (!copyIt) return;
          fs.mkdirSync(path.dirname(dstFile), { recursive: true });
          fs.copyFileSync(srcFile, dstFile);
          try { fs.utimesSync(dstFile, st.atime, st.mtime); } catch { /* ignore */ }
          result.syncedFiles++;
          result.syncedBytes += st.size;
        } catch { /* 单文件失败不影响其它文件 */ }
      });
    }
  }

  // 分包 .wxapkg 增量补全（优先当前记录版本目录，再试其它版本）
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(wxDir, 'app-config.json'), 'utf8')); } catch { config = {}; }
  const pendingSpecs = subPackageSpecs(config).filter((s) => !dirHasFiles(path.join(wxDir, s.root)));
  if (pendingSpecs.length) {
    const pendingRoots = new Set(pendingSpecs.map((s) => s.root));
    const specByRoot = new Map(pendingSpecs.map((s) => [s.root, s]));
    const pkgDirs = [];
    for (const root of roots) {
      const appPkgDir = path.join(root, 'packages', game.appid);
      const versions = listVersions(appPkgDir);
      versions.sort((a, b) => {
        const want = String(game.wxVersion || '');
        if (a === want && b !== want) return -1;
        if (b === want && a !== want) return 1;
        return compareVersion(b, a);
      });
      for (const v of versions) pkgDirs.push(path.join(appPkgDir, v));
    }
    for (const verDir of pkgDirs) {
      if (!pendingRoots.size) break;
      let files = [];
      try { files = fs.readdirSync(verDir).filter((n) => n.endsWith('.wxapkg')).sort(); } catch { continue; }
      // 优先解名字里带分包路径的包，最后才看无特征文件名
      for (const fn of files) {
        if (!pendingRoots.size) break;
        if (/^__(APP|WITHOUT_MULTI_PLUGINCODE|PLUGINCODE)__/i.test(fn)) continue;
        const file = path.join(verDir, fn);
        let parsed = null;
        try { parsed = parseWxapkg(fs.readFileSync(file), { appid: game.appid }); } catch { continue; }
        const matchedRoots = [];
        for (const f of parsed.files || []) {
          if (f.rawName && String(f.rawName).endsWith('/')) continue;
          const norm = String(f.name || f.rawName || '').replace(/^\/+/, '');
          for (const pr of pendingRoots) {
            if (norm.startsWith(pr + '/')) { if (!matchedRoots.includes(pr)) matchedRoots.push(pr); }
          }
        }
        if (!matchedRoots.length) continue;
        for (const f of parsed.files || []) {
          if (f.rawName && String(f.rawName).endsWith('/')) continue;
          const norm = String(f.name || f.rawName || '').replace(/^\/+/, '');
          const hitRoot = matchedRoots.find((pr) => norm.startsWith(pr + '/'));
          if (!hitRoot) continue;
          const segs = norm.split('/').filter((seg) => seg && seg !== '.' && seg !== '..');
          if (!segs.length) continue;
          const outFile = path.join(wxDir, ...segs);
          if (!outFile.startsWith(wxDir + path.sep)) continue;
          try {
            fs.mkdirSync(path.dirname(outFile), { recursive: true });
            fs.writeFileSync(outFile, parsed.buffer.subarray(f.offset, f.offset + f.size));
          } catch { /* ignore */ }
        }
        for (const pr of matchedRoots) {
          pendingRoots.delete(pr);
          const sp = specByRoot.get(pr);
          if (sp && dirHasFiles(path.join(wxDir, pr)) && !result.addedSubpackages.includes(sp.name)) result.addedSubpackages.push(sp.name);
        }
      }
    }
  }
  return result;
}

function syncCacheWarnings(syncRes) {
  if (!syncRes) return [];
  const parts = [];
  if (syncRes.addedSubpackages && syncRes.addedSubpackages.length) parts.push(`自动补入分包 ${syncRes.addedSubpackages.length} 个`);
  if (syncRes.syncedFiles) parts.push(`同步微信新缓存文件 ${syncRes.syncedFiles} 个`);
  return parts.length ? [`已从电脑微信${parts.join('、')}`] : [];
}

/** 把扫描到的本机小游戏添加到本地库。同 appid 已完整入库时返回已有记录；缓存不完整时阻止入库并说明原因。 */
function installLocalGame({ store, catalog, item }) {
  if (!item || !item.appid) throw new AppError('INVALID_INPUT', '缺少小游戏信息，请重新扫描');
  const map = catalog instanceof Map ? catalog : loadCatalog();
  const entry = map.get(item.appid) || {};
  const existing = findExistingGame(store, item.appid);
  const id = wxIdFor(item.appid);
  const dir = store.gameDir(id);
  const wxDir = path.join(dir, 'wx');
  if (existing && isInstalledComplete(wxDir)) {
    let syncRes = null;
    try { syncRes = syncLocalCache(store, existing); } catch { /* ignore */ }
    return { game: existing, duplicate: true, warnings: syncCacheWarnings(syncRes) };
  }

  const freshInstall = !fs.existsSync(path.join(wxDir, 'game.js'));
  if (freshInstall && !item.pkgFiles?.length) {
    throw new AppError('FILE_MISSING', '没有找到可解包的小游戏文件');
  }
  const pkgs = (item.pkgFiles || []).map((file) => {
    try {
      return { file, buffer: fs.readFileSync(file) };
    } catch {
      throw new AppError('FILE_MISSING', '读取微信缓存包失败，可能已被微信清理');
    }
  });
  if (pkgs.length === 0) throw new AppError('FILE_MISSING', '没有找到可解包的小游戏文件');
  const { total, config } = extractPackagesIntoWxDir(wxDir, pkgs, item.appid);
  // 把微信里已经缓存好的远程资源（usr/ 下的 gamecaches 等）一并搬过来，离线也能直接读缓存
  let usrSize = 0;
  try {
    const usrDir = item.usrDir || findAppletUsrDir(item.root, item.appid);
    if (usrDir && fs.existsSync(usrDir)) {
      const destUsr = path.join(dir, 'wxdata', 'usr');
      fs.mkdirSync(path.dirname(destUsr), { recursive: true });
      fs.cpSync(usrDir, destUsr, { recursive: true });
      usrSize = dirSize(destUsr, 400 * 1024 * 1024);
    }
  } catch { /* 运行数据复制失败不影响游戏本体 */ }
  const providers = Object.values(config.gamePlugins || config.plugins || {}).map((p) => p && p.provider).filter(Boolean);
  const roots = item.root ? [item.root] : existingWechatRoots();
  const allRoots = Array.from(new Set([...roots, ...existingWechatRoots()]));
  const resolvedPlugins = findPluginPackagesMultiRoot(allRoots, config.gamePlugins || config.plugins || {});
  for (const [prov, info] of Object.entries(item.pluginPackages || {})) {
    if (!resolvedPlugins[prov] || (!resolvedPlugins[prov].matched && info && info.matched)) resolvedPlugins[prov] = info;
  }
  const pluginPackages = Object.assign({}, item.pluginPackages || {}, resolvedPlugins);
  const copied = copyPlugins(wxDir, providers, pluginPackages);
  const diskCheck = checkDiskSubpackages(wxDir);
  const warnings = [...subpackageWarnings(diskCheck), ...pluginMismatchWarnings(copied)];
  let iconBuf = null;
  if (item.iconFile && fs.existsSync(item.iconFile)) {
    try { iconBuf = fs.readFileSync(item.iconFile); } catch { iconBuf = null; }
  }
  try {
    const iconFile = findIconFile(item.root, item.appid);
    if (iconFile) {
      fs.copyFileSync(iconFile, path.join(dir, 'cover.png'));
    } else if (iconBuf) saveCover(store, id, iconBuf);
  } catch { /* ignore */ }
  const record = buildGameRecord({
    appid: item.appid,
    version: item.version,
    name: item.name || entry.name,
    desc: item.desc || entry.desc,
    engine: item.engine,
    orientation: config.deviceOrientation === 'landscape' ? 'landscape' : (item.orientation || 'portrait'),
    subPackages: Array.isArray(config.subPackages) ? config.subPackages.map((s) => s.name || s.root || '').filter(Boolean) : [],
    size: (total || item.size) + usrSize,
    cover: /^https?:/i.test(item.icon || '') ? item.icon : (entry.icon || ''),
    providers,
    copiedPlugins: copied,
    origin: '',
    sourceKind: 'local',
  });
  record.hasUsrData = usrSize > 0;
  const game = store.addGame(record);
  try {
    const syncRes = syncLocalCache(store, game, { roots: Array.from(new Set([item.root, ...allRoots].filter(Boolean))) });
    warnings.push(...syncCacheWarnings(syncRes));
  } catch { /* ignore */ }
  try { writeJson(path.join(dir, 'wxgame.json'), { appid: record.appid, version: record.wxVersion, plugins: copied, installedAt: record.createdAt }); } catch { /* ignore */ }
  return { game, duplicate: false, warnings };
}

/** 在 worker 线程里解包安装：主进程不卡 UI（大包解压 / 复制运行缓存放到后台线程）。 */
function installLocalGameAsync({ store, catalog, item }) {
  if (!item || !item.appid) return Promise.reject(new AppError('INVALID_INPUT', '缺少小游戏信息，请重新扫描'));
  const map = catalog instanceof Map ? catalog : loadCatalog();
  const entry = map.get(item.appid) || {};
  const existing = findExistingGame(store, item.appid);
  const id = wxIdFor(item.appid);
  const dir = store.gameDir(id);
  const wxDir = path.join(dir, 'wx');
  if (existing && isInstalledComplete(wxDir)) {
    let syncRes = null;
    try { syncRes = syncLocalCache(store, existing); } catch { /* ignore */ }
    return Promise.resolve({ game: existing, duplicate: true, warnings: syncCacheWarnings(syncRes) });
  }

  const pkgs = [];
  for (const file of item.pkgFiles || []) {
    if (!fs.existsSync(file)) return Promise.reject(new AppError('FILE_MISSING', '读取微信缓存包失败，可能已被微信清理'));
    pkgs.push(file);
  }
  if (pkgs.length === 0) return Promise.reject(new AppError('FILE_MISSING', '没有找到可解包的小游戏文件'));
  if (!item.usrDir) {
    try { item.usrDir = findAppletUsrDir(item.root, item.appid); } catch { item.usrDir = ''; }
  }
  const roots = item.root && !existingWechatRoots().includes(item.root) ? [item.root, ...existingWechatRoots()] : existingWechatRoots();
  const mainInfo = parsePackageCached(pkgs[0], item.appid);
  const gamePlugins = (mainInfo && mainInfo.config && (mainInfo.config.gamePlugins || mainInfo.config.plugins)) || item.gamePlugins || {};
  const pluginPackages = findPluginPackagesMultiRoot(roots, gamePlugins);
  // 缓存扫描里已匹配好的版本作为兜底，主进程按声明版本挑到的精确版本优先
  for (const [prov, info] of Object.entries(item.pluginPackages || {})) {
    if (!pluginPackages[prov] || (!pluginPackages[prov].matched && info && info.matched)) pluginPackages[prov] = info;
  }
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(path.join(__dirname, 'wx-install-worker.js'), {
        workerData: {
          dir,
          wxDir,
          appid: item.appid,
          pkgs,
          usrDir: item.usrDir || '',
          pluginPackages,
          roots,
        },
      });
    } catch (error) {
      // 极端环境无法创建 worker：回退同步安装
      try { resolve(installLocalGame({ store, catalog: map, item })); } catch (e) { reject(e); }
      return;
    }
    let settled = false;
    worker.once('message', async (msg) => {
      if (settled) return;
      settled = true;
      try { worker.terminate(); } catch { /* ignore */ }
      if (!msg || !msg.ok) {
        const err = new AppError('WXGAME_INVALID', (msg && msg.error) || '解包小游戏失败');
        reject(err);
        return;
      }
      try {
        const config = msg.config || {};
        const copied = msg.copied || [];
        const diskCheck = checkDiskSubpackages(wxDir);
        let syncRes = null;
        try { syncRes = syncLocalCache(store, { id, appid: item.appid, wxVersion: item.version }); } catch { /* ignore */ }
        const warnings = [...syncCacheWarnings(syncRes), ...subpackageWarnings(checkDiskSubpackages(wxDir)), ...pluginMismatchWarnings(copied)];
        const allProviders = Object.values(config.gamePlugins || config.plugins || {}).map((p) => p && p.provider).filter(Boolean);
        let iconBuf = null;
        if (item.iconFile && fs.existsSync(item.iconFile)) {
          try { iconBuf = fs.readFileSync(item.iconFile); } catch { iconBuf = null; }
        }
        try {
          const iconFile = findIconFile(item.root, item.appid);
          if (iconFile) fs.copyFileSync(iconFile, path.join(dir, 'cover.png'));
          else if (iconBuf) saveCover(store, id, iconBuf);
        } catch { /* ignore */ }
        const record = buildGameRecord({
          appid: item.appid,
          version: item.version,
          name: item.name || entry.name,
          desc: item.desc || entry.desc,
          engine: item.engine,
          orientation: config.deviceOrientation === 'landscape' ? 'landscape' : (item.orientation || 'portrait'),
          subPackages: Array.isArray(config.subPackages) ? config.subPackages.map((sp) => sp.name || sp.root || '').filter(Boolean) : [],
          size: (msg.total || item.size) + (msg.usrSize || 0),
          cover: /^https?:/i.test(item.icon || '') ? item.icon : (entry.icon || ''),
          providers: allProviders,
          copiedPlugins: copied,
          origin: '',
          sourceKind: 'local',
        });
        record.hasUsrData = (msg.usrSize || 0) > 0;
        const game = store.addGame(record);
        try { writeJson(path.join(dir, 'wxgame.json'), { appid: record.appid, version: record.wxVersion, plugins: copied, installedAt: record.createdAt }); } catch { /* ignore */ }
        resolve({ game, duplicate: false, warnings });
      } catch (error) {
        reject(error);
      }
    });
    worker.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(new AppError('SAVE_FAILED', '解包小游戏失败：' + ((error && error.message) || '未知错误')));
    });
  });
}

/** 已安装的小游戏缺少引擎插件，或已装插件与声明版本不符且缓存里有精确版本时，从本机微信缓存补拷/纠正。 */
async function ensureInstalledPlugins(store, game, options = {}) {
  if (!game || game.kind !== 'wxgame' || !game.appid) return game;
  const dir = store.gameDir(game.id);
  const wxDir = path.join(dir, 'wx');
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(wxDir, 'app-config.json'), 'utf8')); } catch { return game; }
  const gamePlugins = config.gamePlugins || config.plugins || {};
  const wants = normalizePluginWants(gamePlugins);
  const providers = wants.map((w) => w.provider);
  if (!providers.length) return game;
  const roots = Array.isArray(options.roots) && options.roots.length ? options.roots : existingWechatRoots();
  const available = findPluginPackagesMultiRoot(roots, gamePlugins);
  const toFix = [];
  for (const { provider, wantVersion } of wants) {
    const installedFile = path.join(wxDir, '__plugin__', provider, 'plugin.js');
    if (!fs.existsSync(installedFile)) { toFix.push(provider); continue; }
    if (wantVersion) {
      const tokens = installedPluginVersionTokens(wxDir, provider);
      const exactAvailable = available[provider] && available[provider].matched;
      if (tokens.size > 0 && !tokens.has(wantVersion) && exactAvailable) toFix.push(provider);
    }
  }
  if (!toFix.length) {
    if (game.missingPlugins && game.missingPlugins.length) {
      const updated = store.updateGame(game.id, { missingPlugins: providers.filter((p) => !fs.existsSync(path.join(wxDir, '__plugin__', p, 'plugin.js'))) });
      if (updated) { try { await store.writeGameMeta(updated); } catch { /* ignore */ } }
      return updated || game;
    }
    return game;
  }
  const pickedPackages = {};
  for (const p of toFix) if (available[p]) pickedPackages[p] = available[p];
  const copied = copyPlugins(wxDir, toFix, pickedPackages);
  if (!copied.length) return game;
  const plugins = Array.from(new Set([...(game.plugins || []), ...copied.map((c) => c.provider)]));
  const missingPlugins = providers.filter((p) => !fs.existsSync(path.join(wxDir, '__plugin__', p, 'plugin.js')));
  const updated = store.updateGame(game.id, { plugins, missingPlugins });
  if (updated) { try { await store.writeGameMeta(updated); } catch { /* ignore */ } }
  return updated || game;
}

/** 本机扫描结果缓存：进入页面 / 搜索时直接读上次结果，不再每次全量扫描。 */
function scanCachePath(dataDir) {
  return dataDir ? path.join(dataDir, 'wx-scan-cache.json') : '';
}

function saveScanCache(dataDir, scan) {
  const file = scanCachePath(dataDir);
  if (!file || !scan) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJson(file, scan);
  } catch { /* ignore */ }
}

function loadScanCache(dataDir) {
  const file = scanCachePath(dataDir);
  if (!file) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || !Array.isArray(raw.games)) return null;
    // 校验缓存里的包路径还在（微信清缓存后自动剔除失效项）
    raw.games = raw.games.filter((g) => g && g.appid && Array.isArray(g.pkgFiles) && g.pkgFiles.length && g.pkgFiles.some((f) => { try { return fs.existsSync(f); } catch { return false; } }));
    return raw;
  } catch {
    return null;
  }
}

/** 从公开镜像下载的 wxapkg 安装到本地库（免登录，不带任何微信凭据）。 */
function installMirrorPackage({ store, catalog, entry, pkgBuffer, version, extraPkgs = [], pluginRoots = [] }) {
  const appid = entry.appid;
  const existing = findExistingGame(store, appid);
  const id = wxIdFor(appid);
  const dir = store.gameDir(id);
  const wxDir = path.join(dir, 'wx');
  if (existing && fs.existsSync(path.join(wxDir, 'game.js'))) return { game: existing, duplicate: true };
  const pkgs = [{ buffer: pkgBuffer }].concat(extraPkgs.map((buffer) => ({ buffer })));
  const { total, config } = extractPackagesIntoWxDir(wxDir, pkgs, appid);
  const providers = Object.values(config.gamePlugins || config.plugins || {}).map((p) => p && p.provider).filter(Boolean);
  const pluginPackages = {};
  for (const root of pluginRoots.length ? pluginRoots : existingWechatRoots()) {
    Object.assign(pluginPackages, findPluginPackages(root, providers));
  }
  const copied = copyPlugins(wxDir, providers, pluginPackages);
  const orientation = config.deviceOrientation === 'landscape' ? 'landscape' : 'portrait';
  const record = buildGameRecord({
    appid,
    version: version || 'mirror',
    name: entry.name,
    desc: entry.desc,
    engine: detectEngine(config.gamePlugins || config.plugins, [{ name: 'game.js' }]),
    orientation,
    subPackages: Array.isArray(config.subPackages) ? config.subPackages.map((s) => s.name || s.root || '').filter(Boolean) : [],
    size: total,
    cover: entry.icon || '',
    providers,
    copiedPlugins: copied,
    origin: entry.pkgUrl || '',
    sourceKind: 'mirror',
  });
  const game = store.addGame(record);
  try {
    writeJson(path.join(dir, 'wxgame.json'), {
      appid: record.appid, version: record.wxVersion, plugins: copied, mirror: entry.pkgUrl || '', installedAt: record.createdAt,
    });
  } catch { /* ignore */ }
  return { game, duplicate: false };
}

async function downloadEntryCover({ store, http, game, entry, fallbackIconFile }) {
  const dir = store.gameDir(game.id);
  const coverFile = path.join(dir, 'cover.png');
  if (fs.existsSync(coverFile)) return;
  if (fallbackIconFile && fs.existsSync(fallbackIconFile)) {
    try { fs.copyFileSync(fallbackIconFile, coverFile); return; } catch { /* ignore */ }
  }
  if (!entry || !entry.icon || !http || typeof http.fetchBinary !== 'function') return;
  try {
    const got = await http.fetchBinary(String(entry.icon), { timeout: 15000, maxBytes: 2 * 1024 * 1024 });
    if (got && got.buffer && got.buffer.length) {
      const type = String(got.contentType || '').toLowerCase();
      let name = 'cover.png';
      if (type.includes('jpeg') || type.includes('jpg')) name = 'cover.jpg';
      else if (type.includes('webp')) name = 'cover.webp';
      else if (type.includes('gif')) name = 'cover.gif';
      fs.writeFileSync(path.join(dir, name), got.buffer);
    }
  } catch { /* 封面失败不影响游戏 */ }
}

// ---------------------------------------------------------------------------
// 已安装游戏的分包完整性：微信本机缓存往往只有主包，app-config 里声明的分包缺失时
// 引擎会卡在加载 wasmcode/资源分包（黑屏或进度条不动），需要从平台补齐完整包。
// ---------------------------------------------------------------------------
function listMissingSubpackages(wxDir) {
  return checkDiskSubpackages(wxDir).missing;
}

/** 在 app-config.json 的 subPackages 里按名称 / 根目录找分包声明。 */
function findSubPackage(config, name) {
  const want = String(name || '').trim();
  if (!want) return null;
  const normWant = want.replace(/^\/+|\/+$/g, '');
  for (const sp of subPackageSpecs(config)) {
    if (sp.name === want || sp.root === normWant || sp.root.split('/').pop() === normWant) return sp;
  }
  return null;
}

/**
 * 按需补齐一个代码/资源分包：运行时 wx.loadSubpackage 找不到分包文件时，本地服务会调用这里。
 * 不需要扫码登录，也不用重新添加游戏 —— 直接从本机微信缓存里把新出现的分包 .wxapkg（以及新缓存的
 * usr 远程资源）解包同步进已安装游戏，用户「先在电脑微信打开一次游戏 → 回来重进这一关」即可。
 *
 * 返回 { ok, name, root, exists, added, syncedFiles, syncedBytes, reason }
 */
function ensureSubpackage(store, game, name, options = {}) {
  const want = String(name || '').trim().slice(0, 120);
  const out = {
    ok: false, name: want, root: '', exists: false, added: [], syncedFiles: 0, syncedBytes: 0, reason: '',
  };
  if (!store || !game || !want) { out.reason = 'invalid-input'; return out; }
  const wxDir = path.join(store.gameDir(game.id), 'wx');
  if (!dirHasFiles(path.join(wxDir, 'game.js'))) { out.reason = 'not-installed'; return out; }
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(wxDir, 'app-config.json'), 'utf8')); } catch { config = {}; }
  const spec = findSubPackage(config, want);
  if (!spec) { out.reason = 'unknown-subpackage'; return out; }
  out.root = spec.root;
  if (dirHasFiles(path.join(wxDir, spec.root))) { out.ok = true; out.exists = true; return out; }
  let syncRes = null;
  try { syncRes = syncLocalCache(store, game, options); } catch { syncRes = null; }
  if (syncRes) {
    out.added = Array.isArray(syncRes.addedSubpackages) ? syncRes.addedSubpackages.slice() : [];
    out.syncedFiles = Number(syncRes.syncedFiles) || 0;
    out.syncedBytes = Number(syncRes.syncedBytes) || 0;
  }
  out.exists = dirHasFiles(path.join(wxDir, spec.root));
  out.ok = out.exists;
  if (!out.ok) out.reason = 'not-in-wechat-cache';
  return out;
}

/** 把从微信平台下载的完整包（主包 + 分包）解包进已安装游戏的 wx 目录（覆盖补全）。 */
function extractPackagesIntoExistingGame(wxDir, files, appid) {
  const pkgs = [];
  for (const file of files || []) {
    try { pkgs.push({ file, buffer: fs.readFileSync(file) }); } catch { /* 单个包读失败跳过 */ }
  }
  if (!pkgs.length) throw new AppError('FILE_MISSING', '没有可解包的小游戏文件');
  return extractPackagesIntoWxDir(wxDir, pkgs, appid);
}

// ---------------------------------------------------------------------------
// 免登录搜索
// ---------------------------------------------------------------------------
function gameStatus(appid, ctx) {
  const id = wxIdFor(appid);
  const installed = ctx && ctx.games ? ctx.games.find((g) => g.id === id || g.appid === appid) : null;
  if (installed) return { status: 'installed', installedId: installed.id };
  const local = ctx && ctx.localByAppid ? ctx.localByAppid.get(appid) : null;
  if (local) return { status: 'local', localVersion: local.version };
  return { status: 'catalog' };
}

function searchWxGames(query, ctx = {}) {
  const catalog = ctx.catalog || loadCatalog();
  const q = String(query || '').trim().toLowerCase();
  const localByAppid = ctx.localByAppid || new Map();
  const games = ctx.games || [];
  const list = [];
  for (const entry of catalog.values()) {
    const hay = [entry.name, entry.desc, entry.appid].filter(Boolean).join(' ').toLowerCase();
    if (q && !q.split(/\s+/).every((token) => hay.includes(token))) continue;
    const st = gameStatus(entry.appid, { games, localByAppid });
    const local = localByAppid.get(entry.appid);
    list.push({
      appid: entry.appid,
      name: entry.name || (local && local.name) || `微信小游戏 ${entry.appid.slice(-4).toUpperCase()}`,
      desc: entry.desc || (local && local.desc) || '',
      icon: (local && local.icon) || entry.icon || '',
      downloadable: !!entry.pkgUrl,
      pkgUrl: entry.pkgUrl || '',
      pkgNote: entry.pkgNote || '',
      mirror: entry.mirror || '',
      ...st,
    });
  }
  // 本机已缓存但不在目录里的游戏也能被搜到
  for (const [appid, local] of localByAppid) {
    if (catalog.has(appid)) continue;
    const hay = [local.name, local.desc, appid].filter(Boolean).join(' ').toLowerCase();
    if (q && !q.split(/\s+/).every((token) => hay.includes(token))) continue;
    const st = gameStatus(appid, { games, localByAppid });
    list.push({
      appid,
      name: local.name,
      desc: local.desc || `本机微信缓存 · 版本 ${local.version}`,
      icon: local.icon || '',
      downloadable: false,
      pkgUrl: '',
      pkgNote: '',
      mirror: '',
      ...st,
    });
  }
  const rank = { installed: 0, local: 1, catalog: 2 };
  list.sort((a, b) => {
    const sa = a.status === 'catalog' && a.downloadable ? 1 : rank[a.status];
    const sb = b.status === 'catalog' && b.downloadable ? 1 : rank[b.status];
    return sa - sb || String(a.name).localeCompare(String(b.name), 'zh-CN');
  });
  return { query: q, total: list.length, results: list.slice(0, 80) };
}

module.exports = {
  CATALOG_PATH,
  loadCatalog,
  loadBundledCatalog,
  wechatCacheRoots,
  existingWechatRoots,
  expandGlob,
  scanLocalGames,
  inspectVersionDir,
  fetchAppInfo,
  enrichLocalGames,
  loadAppInfoCache,
  saveAppInfoCache,
  findPluginPackages,
  findPluginPackagesMultiRoot,
  installLocalGame,
  installLocalGameAsync,
  syncLocalCache,
  listMissingSubpackages,
  checkDiskSubpackages,
  ensureSubpackage,
  extractPackagesIntoExistingGame,
  ensureInstalledPlugins,
  scanCachePath,
  saveScanCache,
  loadScanCache,
  installMirrorPackage,
  downloadEntryCover,
  searchWxGames,
  wxIdFor,
  appidFromWxId,
  compareVersion,
  findExistingGame,
  findIconFile,
  findAppletUsrDir,
  dirSize,
  detectEngine,
};
