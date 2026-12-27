/*
 * FlashNest 微信小游戏运行时垫片（wx API 模拟层）
 *
 * 目标：让「微信小游戏」包（Cocos / Laya / 原生 Canvas 等）在本地桌面环境离线运行。
 * 约定：
 *   1. 广告相关 API 全部「去广告」：不加载、不展示任何广告；激励视频直接按「已看完」回调，
 *      所以「看广告领奖励」会直接发奖（通用垫片，不针对任何单个游戏）。
 *   2. 其余 API 尽量按微信官方语义实现，无法实现的部分给出安全的空实现，避免游戏崩溃。
 */
(function () {
  'use strict';

  const W = window;
  const NativeXHR = W.XMLHttpRequest;
  const NativeImage = W.Image;
  const NativeAudio = W.Audio;
  // Unity 小游戏（官方转换插件）会把 window.AudioContext 换成「桥接到 wx.createWebAudioContext」的包装函数，
  // 如果 createWebAudioContext 再去 new window.AudioContext 就会无限递归，引擎会判定浏览器不支持 WebAudio、
  // 所有音频初始化报错。这里在游戏脚本执行前先保存原生构造器，供 createWebAudioContext 使用。
  const NativeAudioContext = W.AudioContext || W.webkitAudioContext;
  const NativeCreateElement = document.createElement.bind(document);
  const NativeGetElementById = document.getElementById ? document.getElementById.bind(document) : null;
  // web-adapter 会把 document 换成虚拟 DOM；提前保存真实舞台节点，
  // 避免运行时 appendChild 真实 <video>/<canvas> 到虚拟节点抛错或坐标换算失真
  const NativeStage = (NativeGetElementById && NativeGetElementById('wx-stage')) || document.body;
  function realStage() {
    return NativeStage || (NativeGetElementById && NativeGetElementById('wx-stage')) || document.body;
  }
  const NativeFetch = typeof W.fetch === 'function' ? W.fetch.bind(W) : null;
  // 提前保存原生 Image 的 src 读写器：个别引擎（Laya 3D 等）会把全局 HTMLImageElement 换成自己的类，
  // 运行时如果再去读全局 HTMLImageElement.prototype 就拿不到原生访问器了
  const NativeImgSrcDesc = (function () { try { return Object.getOwnPropertyDescriptor(NativeImage.prototype, 'src'); } catch (e) { return null; } })();
  // 适配器会把 window.localStorage 换成转发到 wx.setStorageSync 的垫片，先保存原生的避免互相递归
  const NativeStorage = W.localStorage;
  const CFG = W.__WXGAME__ || {};
  const GAME_ROOT = String(CFG.root || '').replace(/\/+$/, '');
  const APPID = CFG.appid || 'wx0000000000000000';
  const SDK_VERSION = '2.24.0';
  // 微信 PC 端 getSystemInfoSync().platform 返回 windows / mac；Unity 等引擎插件会按平台走 PC 输入分支
  const NATIVE_PLATFORM = /Mac/i.test((W.navigator && W.navigator.platform) || '') ? 'mac' : 'windows';
  const USER_DATA_PATH = 'wxfile://usr'; // 对外（wx.env.USER_DATA_PATH）保持微信的写法
  const UDIR = 'wxfile:/usr'; // 内部统一用的规范路径（多条斜杠被折叠）

  W.GameGlobal = W;
  try { W.global = W; } catch (e) { /* ignore */ }
  // 注意：老版 weapp-adapter 用 `"u" < typeof __devtoolssubcontext`（等价于 typeof === 'undefined'）判断，不能定义该全局

  // ---------------------------------------------------------------------------
  // 小工具
  // ---------------------------------------------------------------------------
  const noop = function () {};
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function nowStr() {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function makeErr(api, msg, extra) {
    return Object.assign({ errMsg: api + ':fail ' + (msg || '') }, extra || {});
  }
  function isFn(f) { return typeof f === 'function'; }
  // 同时支持回调风格与 Promise 风格（微信 2.10+ 起多数接口支持不传回调直接返回 Promise）
  function settle(opts, api, err, res) {
    const o = opts || {};
    let p;
    if (err) {
      const e = typeof err === 'string' ? makeErr(api, err) : err;
      if (isFn(o.fail)) { try { o.fail(e); } catch (x) { console.error(x); } }
      if (isFn(o.complete)) { try { o.complete(e); } catch (x) { console.error(x); } }
      p = Promise.reject(e);
    } else {
      const r = Object.assign({ errMsg: api + ':ok' }, res || {});
      if (isFn(o.success)) { try { o.success(r); } catch (x) { console.error(x); } }
      if (isFn(o.complete)) { try { o.complete(r); } catch (x) { console.error(x); } }
      p = Promise.resolve(r);
    }
    p.catch(noop);
    return p;
  }
  function clone(v) {
    if (v === undefined || v === null) return v;
    if (typeof v !== 'object') return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }
  function dbg() {
    if (!CFG.debug) return;
    try { console.log.apply(console, ['[wxgame]'].concat(Array.prototype.slice.call(arguments))); } catch (e) { /* ignore */ }
  }
  W.__wxgame_log = function () {
    try { console.log.apply(console, ['[wxgame]'].concat(Array.prototype.slice.call(arguments))); } catch (e) { /* ignore */ }
  };

  // 把包内相对路径 / wxfile:// 路径解析成当前本地服务能访问的 URL
  const blobUrls = {};
  function resolveUrl(p) {
    if (p === undefined || p === null) return p;
    let s = String(p);
    if (!s) return s;
    if (/^(https?:|data:|blob:|about:)/i.test(s)) return s;
    if (/^wxfile:\/+/i.test(s)) {
      const blobUrl = fs.getBlobUrl(s);
      if (blobUrl) return blobUrl;
      // 不在内存虚拟 FS 里的 usr 文件（如微信缓存导入的 gamecaches 图片）：走本地服务 HTTP 地址，
      // 否则浏览器会把 wxfile: 当作未知协议、且违反壳页 CSP 的 img-src 限制而拒绝加载
      const m = /^wxfile:\/+usr\/(.*)$/i.exec(s);
      if (m) {
        const id = CFG.id || String(GAME_ROOT || '').replace(/^\/wxgame\//, '');
        const rel = m[1].split('/').map((seg) => encodeURIComponent(seg)).join('/');
        return '/wxgame-usr/' + encodeURIComponent(id) + '/' + rel;
      }
      return s;
    }
    // 去掉 "game/" 之类的奇怪前缀不做处理；包内路径直接挂到 GAME_ROOT 下
    if (s.charAt(0) === '/') {
      // "/res/a.png" 与 "/assets/..." 都是包内绝对路径
      return GAME_ROOT + s;
    }
    return GAME_ROOT + '/' + s.replace(/^\.\//, '');
  }

  // ---------------------------------------------------------------------------
  // 虚拟文件系统（wx.getFileSystemManager / wx.env.UDIR）
  // 持久化在 localStorage 的 wxfs: 前缀下；读不到时会尝试从游戏包内读取同名文件。
  // ---------------------------------------------------------------------------
  const FS_PREFIX = 'wxfs:' + APPID + ':';
  const dirs = new Set([UDIR, UDIR + '/']);
  const files = new Map(); // virtual path -> { data: Uint8Array, encoding }
  const memBlob = new Map();

  function normPath(p) {
    let s = String(p || '').replace(/\\/g, '/');
    if (!s) s = UDIR + '/';
    s = s.replace(/\/+/g, '/');
    s = s.replace(/^wxfile:\/+usr(?=\/|$)/i, UDIR);
    if (s === UDIR || s === UDIR + '/') return UDIR + '/';
    if (s.indexOf(UDIR + '/') !== 0) s = UDIR + '/' + s.replace(/^\/+/, '');
    const parts = s.split('/');
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (!seg || seg === '.') continue;
      out.push(seg);
    }
    return out.join('/');
  }
  function parentOf(p) {
    const i = p.lastIndexOf('/');
    return i <= 0 ? p : p.slice(0, i);
  }
  // 哪些文件需要写入持久化存储（localStorage 配额有限，通常几 MB）：
  // 只存真正有价值的小文件（存档 / 配置等）；超过 1MB 的资源、插件临时文件、
  // Unity 资源包缓存不入库，避免挤占配额导致真正的存档写不进去。
  function shouldPersist(path, bytes) {
    if (bytes && bytes.length > 1024 * 1024) return false;
    if (/\/__PLUGIN_TMP__(\/|$)/i.test(path)) return false;
    if (/\/__GAME_FILE_CACHE\/WebGL\/[^/]+\.bundle$/i.test(path)) return false;
    if (/\/temp\//i.test(path)) return false;
    return true;
  }
  function loadPersisted() {
    try {
      const stale = [];
      for (let i = 0; i < NativeStorage.length; i++) {
        const k = NativeStorage.key(i);
        if (!k || k.indexOf(FS_PREFIX) !== 0) continue;
        const raw = NativeStorage.getItem(k);
        if (!raw) continue;
        const path = k.slice(FS_PREFIX.length);
        const obj = JSON.parse(raw);
        if (obj && obj.dir) { dirs.add(path); continue; }
        if (obj && typeof obj.data === 'string') {
          if (!shouldPersist(path, { length: Math.floor(obj.data.length * 3 / 4) })) { stale.push(k); continue; }
          files.set(path, { data: b64ToBytes(obj.data), encoding: obj.encoding || 'binary' });
          let d = parentOf(path);
          while (d && d.length >= UDIR.length) { dirs.add(d); if (d === UDIR) break; d = parentOf(d); }
        }
      }
      for (const k of stale) { try { NativeStorage.removeItem(k); } catch (e) {} }
    } catch (e) { /* ignore */ }
  }
  function persist(path) {
    try {
      const f = files.get(path);
      if (f) {
        if (shouldPersist(path, f.data)) NativeStorage.setItem(FS_PREFIX + path, JSON.stringify({ data: bytesToB64(f.data), encoding: f.encoding }));
        else NativeStorage.removeItem(FS_PREFIX + path);
      }
      else if (dirs.has(path)) NativeStorage.setItem(FS_PREFIX + path, JSON.stringify({ dir: true }));
      else NativeStorage.removeItem(FS_PREFIX + path);
    } catch (e) { /* 存储满了也不影响本次运行 */ }
  }
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(s);
  }
  function toBytes(data, encoding) {
    if (data instanceof Uint8Array) return new Uint8Array(data);
    if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    const s = String(data === undefined || data === null ? '' : data);
    if (encoding && /^(utf-?8|utf8)$/i.test(encoding)) return new TextEncoder().encode(s);
    // 默认按 latin1/二进制写入：保留每个字符的低 8 位
    if (encoding && /^(ascii|binary|latin1)$/i.test(encoding)) {
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
      return out;
    }
    return new TextEncoder().encode(s);
  }
  function decodeBytes(bytes, encoding) {
    if (encoding && /^(utf-?8|utf8)$/i.test(encoding)) return new TextDecoder('utf-8').decode(bytes);
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }
  function ensureDir(p) {
    let d = p;
    while (d && d.length >= UDIR.length) {
      if (!dirs.has(d)) { dirs.add(d); persist(d); }
      if (d === UDIR) break;
      d = parentOf(d);
    }
  }
  function isUnderUser(p) { return p === UDIR || p.indexOf(UDIR + '/') === 0; }

  // 包内文件清单：第一次用到时同步拉取一次（解包目录的全部相对路径），
  // 用于 wx.getFileSystemManager().access/stat 判断「包内自带文件」是否存在
  let pkgIndexSet = null;
  function pkgIndex() {
    if (pkgIndexSet) return pkgIndexSet;
    pkgIndexSet = new Set();
    try {
      const url = CFG.listUrl || (GAME_ROOT.replace(/^\/wxgame\//, '/wxgame-list/') + '.json');
      const xhr = new NativeXHR();
      xhr.open('GET', url, false);
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const arr = JSON.parse(xhr.responseText || '[]');
        if (Array.isArray(arr)) arr.forEach((f) => pkgIndexSet.add(String(f)));
      }
    } catch (e) { /* ignore */ }
    return pkgIndexSet;
  }
  function pkgRelFor(p) {
    const pre = UDIR + '/';
    return p.indexOf(pre) === 0 ? p.slice(pre.length) : '';
  }
  function pkgHas(p) {
    const rel = pkgRelFor(p);
    if (!rel) return false;
    return pkgIndex().has(rel);
  }
  function gameId() {
    return CFG.id || String(CFG.root || '').replace(/^\/wxgame\//, '');
  }
  // 包内文件真实大小（引擎插件会调用 getFileSize / stat 校验分包文件）
  let pkgSizeMap = null;
  function pkgSizes() {
    if (pkgSizeMap) return pkgSizeMap;
    pkgSizeMap = {};
    try {
      const xhr = new NativeXHR();
      xhr.open('GET', '/wxgame-sizes/' + encodeURIComponent(gameId()) + '.json', false);
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const obj = JSON.parse(xhr.responseText || '{}');
        if (obj && typeof obj === 'object') pkgSizeMap = obj;
      }
    } catch (e) { /* ignore */ }
    return pkgSizeMap;
  }
  function pkgSizeOf(rel) {
    const n = pkgSizes()[rel];
    return typeof n === 'number' ? n : 0;
  }
  // 个别游戏包与数据分包版本不一致：分包里实际是 brotli 压缩的 xxx.bin.br，
  // 但旧版引擎插件仍按未压缩的 xxx.bin.txt 去读。这里把缺失的路径映射到 .br，
  // 由本地服务解压后同步返回（插件拿到的内容与它期望的未压缩数据一致）。
  function altBrRelOf(rel) {
    if (!rel) return '';
    if (pkgIndex().has(rel)) return '';
    const cands = [];
    if (/\.txt$/i.test(rel)) cands.push(rel.replace(/\.txt$/i, '.br'));
    else cands.push(rel + '.br');
    for (const c of cands) if (pkgIndex().has(c)) return c;
    return '';
  }
  const brDecompCache = new Map();
  function fetchBrDecompSync(brRel) {
    if (brDecompCache.has(brRel)) return brDecompCache.get(brRel);
    const enc = brRel.split('/').map(encodeURIComponent).join('/');
    let bytes = fetchRawSync('/wxgame-br/' + encodeURIComponent(gameId()) + '/' + enc);
    if (!bytes) bytes = fetchB64Sync('/wxgame-br-b64/' + encodeURIComponent(gameId()) + '/' + enc);
    if (bytes) brDecompCache.set(brRel, bytes);
    return bytes;
  }
  const brDecompSizes = {};
  function brDecompSizeOf(brRel) {
    if (typeof brDecompSizes[brRel] === 'number') return brDecompSizes[brRel];
    let size = 0;
    try {
      const xhr = new NativeXHR();
      const enc = brRel.split('/').map(encodeURIComponent).join('/');
      xhr.open('GET', '/wxgame-br-meta/' + encodeURIComponent(gameId()) + '/' + enc, false);
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const obj = JSON.parse(xhr.responseText || '{}');
        if (obj && typeof obj.size === 'number') size = obj.size;
      }
    } catch (e) { /* ignore */ }
    brDecompSizes[brRel] = size;
    return size;
  }
  // 微信运行数据（安装时从本机微信 Applet/<hash>/<appid>/usr 导入的远程资源缓存）
  let usrIndexSet = null;
  function usrIndex() {
    if (usrIndexSet) return usrIndexSet;
    usrIndexSet = new Set();
    try {
      const base = CFG.root || '';
      const id = base.replace(/^\/wxgame\//, '');
      const xhr = new NativeXHR();
      xhr.open('GET', '/wxgame-usr-list/' + encodeURIComponent(id) + '.json', false);
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const arr = JSON.parse(xhr.responseText || '[]');
        if (Array.isArray(arr)) arr.forEach((f) => usrIndexSet.add(String(f)));
      }
    } catch (e) { /* ignore */ }
    return usrIndexSet;
  }
  function usrHas(p) {
    const rel = pkgRelFor(p);
    if (!rel) return false;
    return usrIndex().has(rel);
  }
  // usr 文件真实大小（引擎插件会校验缓存文件大小，缺失大小会被当成损坏缓存）
  let usrSizeMap = null;
  function usrSizes() {
    if (usrSizeMap) return usrSizeMap;
    usrSizeMap = {};
    try {
      const base = CFG.root || '';
      const id = base.replace(/^\/wxgame\//, '');
      const xhr = new NativeXHR();
      xhr.open('GET', '/wxgame-usr-sizes/' + encodeURIComponent(id) + '.json', false);
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const obj = JSON.parse(xhr.responseText || '{}');
        if (obj && typeof obj === 'object') usrSizeMap = obj;
      }
    } catch (e) { /* ignore */ }
    return usrSizeMap;
  }
  function usrSizeOf(p) {
    const rel = pkgRelFor(p);
    if (!rel) return 0;
    const n = usrSizes()[rel];
    return typeof n === 'number' ? n : 0;
  }
  // 按文件名在 usr 里找文件（如 __GAME_FILE_CACHE/<md5>.<name>.data.unityweb.bin）
  let usrBaseMap = null;
  function usrByBasename(name) {
    if (!name) return '';
    if (!usrBaseMap) {
      usrBaseMap = {};
      for (const rel of usrIndex()) {
        const parts = String(rel).split('/');
        const base = parts[parts.length - 1];
        if (!base || (usrBaseMap[base] && base.indexOf('__PLUGIN_TMP__') >= 0)) continue;
        const cur = usrBaseMap[base];
        if (!cur) usrBaseMap[base] = rel;
        else if (cur.indexOf('__GAME_FILE_CACHE/') !== 0 && rel.indexOf('__GAME_FILE_CACHE/') === 0) usrBaseMap[base] = rel;
      }
    }
    const hit = usrBaseMap[name];
    return hit && usrIndex().has(hit) ? hit : '';
  }
  function fetchB64Sync(url) {
    try {
      const xhr = new NativeXHR();
      xhr.open('GET', url, false);
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const obj = JSON.parse(xhr.responseText || '{}');
        if (obj && typeof obj.b64 === 'string') return b64ToBytes(obj.b64);
      }
    } catch (e) { /* ignore */ }
    return null;
  }
  // 同步读取原始二进制（比 base64 JSON 省掉服务端编码、客户端 JSON.parse/atob，10MB+ 数据包可省几百毫秒）
  function fetchRawSync(url) {
    try {
      const xhr = new NativeXHR();
      xhr.open('GET', url, false);
      try { xhr.overrideMimeType('text/plain; charset=x-user-defined'); } catch (e) { /* ignore */ }
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const s = xhr.responseText || '';
        const n = s.length;
        const out = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          const c = s.charCodeAt(i);
          // x-user-defined 映射：0x00-0x7F 原样，0x80-0xFF 映射到 U+F780..U+F7FF；其余字符说明未按逐字节返回
          if (c <= 0xff) out[i] = c;
          else if (c >= 0xf780 && c <= 0xf7ff) out[i] = c - 0xf700;
          else return null;
        }
        return out;
      }
    } catch (e) { /* ignore */ }
    return null;
  }
  const usrCache = new Map();
  const usrInflight = new Map();
  function usrRawUrl(rel) {
    const base = CFG.root || '';
    const id = CFG.id || base.replace(/^\/wxgame\//, '');
    return '/wxgame-usr-raw/' + encodeURIComponent(id) + '/' + rel.split('/').map(encodeURIComponent).join('/');
  }
  function usrB64Url(rel) {
    const base = CFG.root || '';
    const id = CFG.id || base.replace(/^\/wxgame\//, '');
    return '/wxgame-usr-b64/' + encodeURIComponent(id) + '/' + rel.split('/').map(encodeURIComponent).join('/');
  }
  function fetchUsrSync(rel) {
    if (usrCache.has(rel)) { if (CFG.debug) dbg('usrPrefetch HIT', rel); return usrCache.get(rel); }
    const inf = usrInflight.get(rel);
    if (inf) {
      // 预取还没落地：中止它，避免和同步 XHR 争抢同一条大文件传输
      if (CFG.debug) dbg('usrPrefetch MISS(inflight, abort)', rel);
      try { inf.ctrl && inf.ctrl.abort(); } catch (e) { /* ignore */ }
      usrInflight.delete(rel);
    }
    const bytes = fetchRawSync(usrRawUrl(rel)) || fetchB64Sync(usrB64Url(rel));
    usrCache.set(rel, bytes);
    return bytes;
  }
  // 大文件预取：启动时后台异步把即将被同步读取的数据包 / wasm 缓存拉进内存，
  // 避免主线程被 readFileSync 的大文件同步 XHR 卡住（插件加载阶段最明显的耗时之一）。
  let usrPrefetchStarted = false;
  function startUsrPrefetch(picks) {
    if (!Array.isArray(picks) || !picks.length) return;
    picks.forEach((rel) => {
      if (!rel || usrCache.has(rel) || usrInflight.has(rel)) return;
      if (CFG.debug) dbg('prefetch start', rel);
      let ctrl = null;
      try { ctrl = new AbortController(); } catch (e) { /* ignore */ }
      const p = fetch(usrRawUrl(rel), { credentials: 'omit', signal: ctrl ? ctrl.signal : undefined })
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((buf) => {
          if (buf && !usrCache.has(rel)) {
            const bytes = new Uint8Array(buf);
            if (bytes.length) usrCache.set(rel, bytes);
            if (CFG.debug) dbg('prefetch done', rel, bytes.length);
          }
        })
        .catch(() => {})
        .finally(() => { usrInflight.delete(rel); });
      usrInflight.set(rel, { promise: p, ctrl });
    });
  }
  function prefetchUsrLarge() {
    if (usrPrefetchStarted) return;
    usrPrefetchStarted = true;
    try {
      // 服务端生成播放页时直接注入候选大文件列表，省去启动阶段额外的清单请求往返
      if (Array.isArray(CFG.prefetch) && CFG.prefetch.length) {
        startUsrPrefetch(CFG.prefetch.map((x) => (typeof x === 'string' ? x : (x && x.rel))));
        return;
      }
      const base = CFG.root || '';
      const id = CFG.id || base.replace(/^\/wxgame\//, '');
      if (!id) return;
      Promise.all([
        fetch('/wxgame-usr-list/' + encodeURIComponent(id) + '.json', { credentials: 'omit' }).then((r) => (r.ok ? r.json() : [])),
        fetch('/wxgame-usr-sizes/' + encodeURIComponent(id) + '.json', { credentials: 'omit' }).then((r) => (r.ok ? r.json() : {})),
      ]).then(([list, sizes]) => {
        if (!Array.isArray(list) || !list.length) return;
        const score = (rel) => {
          const s = String(rel);
          if (/\.wasm\.br$/i.test(s)) return 4;
          if (/\.(bin|unityweb)(\.br)?$/i.test(s)) return 3;
          if (/^__GAME_FILE_CACHE\//.test(s)) return 2;
          return 1;
        };
        const cands = list
          .filter((rel) => /\.(bin|br|unityweb)(\.br)?$/i.test(String(rel)))
          .map((rel) => ({ rel, size: Number(sizes && sizes[rel]) || 0, sc: score(rel) }))
          .filter((x) => x.size >= 64 * 1024)
          .sort((a, b) => (b.sc - a.sc) || (b.size - a.size));
        let budget = 80 * 1024 * 1024;
        const picks = [];
        for (const c of cands) {
          if (picks.length >= 6 || budget <= 0) break;
          if (c.size > budget + 8 * 1024 * 1024) continue;
          picks.push(c.rel);
          budget -= c.size;
        }
        startUsrPrefetch(picks);
      }).catch(() => {});
    } catch (e) { /* ignore */ }
  }
  const pkgCache = new Map();
  // 尝试从游戏包内读取文件（Cocos 构建常把 assets 留在包内，按相对路径读取）
  function fetchPackageSync(rel) {
    if (pkgCache.has(rel)) return pkgCache.get(rel);
    const result = fetchPackageSyncRaw(rel);
    pkgCache.set(rel, result);
    return result;
  }
  function fetchPackageSyncRaw(rel) {
    dbg('pkg fetch', rel);
    const id = encodeURIComponent(CFG.id || '');
    const enc = rel.split('/').map(encodeURIComponent).join('/');
    const bytes = fetchRawSync('/wxgame-raw/' + id + '/' + enc) || fetchB64Sync('/wxgame-b64/' + id + '/' + enc);
    return bytes;
  }

  const fs = {
    getBlobUrl(path) {
      const p = normPath(path);
      const f = files.get(p);
      if (!f) return '';
      if (memBlob.has(p)) return memBlob.get(p);
      let url = '';
      try {
        url = URL.createObjectURL(new Blob([f.data], { type: guessMime(p) }));
      } catch (e) { url = ''; }
      if (url) memBlob.set(p, url);
      return url;
    },
  };
  function guessMime(p) {
    const ext = (String(p).split('.').pop() || '').toLowerCase();
    const map = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', mp4: 'video/mp4', json: 'application/json', txt: 'text/plain', js: 'text/javascript', html: 'text/html', plist: 'text/xml', atlas: 'text/plain' };
    return map[ext] || 'application/octet-stream';
  }

  function sliceBytes(bytes, position, length) {
    if (position === undefined && length === undefined) return bytes;
    const start = Math.max(0, Number(position) || 0);
    if (start >= bytes.length) return new Uint8Array(0);
    const end = length === undefined || length === null ? bytes.length : Math.min(bytes.length, start + Math.max(0, Number(length) || 0));
    return bytes.subarray(start, end);
  }
  function bytesToResult(bytes, encoding, position, length) {
    const view = sliceBytes(bytes, position, length);
    if (!encoding || /^binary$/i.test(encoding)) return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
    return decodeBytes(view, encoding);
  }
  function readFileSyncImpl(filePath, encoding, position, length) {
    const p = normPath(filePath);
    dbg('fs.readFileSync', p, encoding || '', position === undefined ? '' : ('@' + position + '+' + (length === undefined ? '' : length)));
    const f = files.get(p);
    if (f) return bytesToResult(f.data, encoding, position, length);
    // 包内自带文件 / 本机微信导入的资源缓存兜底
    const pkgRel = pkgRelFor(p);
    if (pkgRel && pkgHas(p)) {
      const bytes = fetchPackageSync(pkgRel);
      if (bytes) return bytesToResult(bytes, encoding, position, length);
    }
    if (pkgRel && usrHas(p)) {
      const bytes = fetchUsrSync(pkgRel);
      if (bytes) return bytesToResult(bytes, encoding, position, length);
    }
    if (pkgRel) {
      const brRel = altBrRelOf(pkgRel);
      if (brRel) {
        const bytes = fetchBrDecompSync(brRel);
        if (bytes) return bytesToResult(bytes, encoding, position, length);
      }
    }
    const e = new Error('readFileSync:fail no such file or directory ' + p);
    e.errMsg = 'readFileSync:fail no such file or directory ' + p;
    throw e;
  }
  function looksBinary(p) { return /\.(png|jpe?g|gif|webp|bmp|mp3|wav|ogg|m4a|aac|mp4|ttf|otf|woff2?|bin|zip|wxapkg|dat)$/i.test(String(p)); }

  function writeFileImpl(filePath, data, encoding, append) {
    const p = normPath(filePath);
    dbg('fs.writeFile', p, encoding || '', data && data.length !== undefined ? data.length : String(data).length);
    let bytes = toBytes(data, encoding);
    if (append) {
      const old = files.get(p);
      if (old) {
        const merged = new Uint8Array(old.data.length + bytes.length);
        merged.set(old.data, 0); merged.set(bytes, old.data.length);
        bytes = merged;
      }
    }
    ensureDir(parentOf(p));
    files.set(p, { data: bytes, encoding: (looksBinary(p) || !encoding || !/utf-?8/i.test(encoding)) ? 'binary' : 'utf8' });
    persist(p);
    memBlob.delete(p);
  }

  function statsOfPath(p, f) {
    if (f) return new Stats(true, f.data.length, p);
    if (pkgHas(p)) return new Stats(true, pkgSizeOf(pkgRelFor(p)), p);
    if (usrHas(p)) return new Stats(true, usrSizeOf(p), p);
    const brRel = altBrRelOf(pkgRelFor(p));
    if (brRel) return new Stats(true, brDecompSizeOf(brRel), p);
    if (dirs.has(p) || p === UDIR + '/') return new Stats(false, 0, p);
    return null;
  }
  function pathExists(p) { return !!statsOfPath(p, files.get(p)); }
  // 微信小游戏包里大量文本/二进制资源是 brotli 压缩存储的（首字节 0x1b），
  // 引擎（Laya 等）通过 wx.getFileSystemManager().readCompressedFile({compressionAlgorithm:'br'})
  // 直接读取解压后的内容。这里走本地服务的 /wxgame-br 路由同步解压返回。
  const cnBrCache = new Map();
  let cnBrCacheBytes = 0;
  const CN_BR_CACHE_MAX = 48 * 1024 * 1024;
  function brotliPkgBytesSync(p) {
    const pkgRel = pkgRelFor(p);
    if (!pkgRel) return null;
    let rel = pkgRel;
    if (!pkgIndex().has(rel)) {
      if (/\.br$/i.test(rel) && pkgIndex().has(rel)) { /* keep */ } else return null;
    }
    if (cnBrCache.has(rel)) return cnBrCache.get(rel);
    const enc = rel.split('/').map(encodeURIComponent).join('/');
    const bytes = fetchRawSync('/wxgame-br/' + encodeURIComponent(gameId()) + '/' + enc);
    if (!bytes || !bytes.length) return null;
    if (bytes.length <= 2 * 1024 * 1024) {
      cnBrCache.set(rel, bytes);
      cnBrCacheBytes += bytes.length;
      while (cnBrCacheBytes > CN_BR_CACHE_MAX && cnBrCache.size > 1) {
        const k = cnBrCache.keys().next().value;
        cnBrCacheBytes -= cnBrCache.get(k).length;
        cnBrCache.delete(k);
      }
    }
    return bytes;
  }
  function readCompressedFileImpl(o, extraAlg) {
    let opts = o;
    if (typeof o === 'string') opts = { filePath: o, compressionAlgorithm: extraAlg };
    opts = opts || {};
    const alg = String(opts.compressionAlgorithm || 'br').toLowerCase();
    const p = normPath(opts.filePath);
    dbg('fs.readCompressedFile', p, alg);
    if (alg === 'br' || alg === 'brotli') {
      const bytes = brotliPkgBytesSync(p);
      if (bytes) return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    const e = new Error('readCompressedFile:fail no such file or directory ' + p);
    e.errMsg = e.message;
    throw e;
  }
  const fsManager = {
    access(o) {
      const p = normPath(o && o.path);
      if (pathExists(p)) settle(o, 'access', null, {});
      else settle(o, 'access', 'no such file or directory', {});
    },
    accessSync(filePath) {
      const p = normPath(filePath);
      if (!pathExists(p)) {
        const e = new Error('accessSync:fail no such file or directory ' + p);
        e.errMsg = e.message; throw e;
      }
    },
    appendFile(o) { try { writeFileImpl(o.filePath, o.data, o.encoding, true); settle(o, 'appendFile', null, {}); } catch (e) { settle(o, 'appendFile', e.errMsg || String(e)); } },
    appendFileSync(filePath, data, encoding) { writeFileImpl(filePath, data, encoding, true); },
    copyFile(o) { try { fsManager.copyFileSync(o.srcPath, o.destPath); settle(o, 'copyFile', null, {}); } catch (e) { settle(o, 'copyFile', e.errMsg || String(e)); } },
    copyFileSync(srcPath, destPath) {
      const s = normPath(srcPath); const d = normPath(destPath);
      let f = files.get(s);
      if (!f) {
        const prefix = UDIR + '/';
        const rel = s.indexOf(prefix) === 0 ? s.slice(prefix.length) : '';
        const bytes = rel ? fetchPackageSync(rel) : null;
        if (bytes) { f = { data: bytes }; } else { const e = new Error('copyFileSync:fail no such file ' + s); e.errMsg = e.message; throw e; }
      }
      ensureDir(parentOf(d));
      files.set(d, { data: new Uint8Array(f.data), encoding: f.encoding || 'binary' });
      persist(d); memBlob.delete(d);
    },
    mkdir(o) { try { ensureDir(normPath(o.dirPath)); settle(o, 'mkdir', null, {}); } catch (e) { settle(o, 'mkdir', e.errMsg || String(e)); } },
    mkdirSync(dirPath, recursive) {
      const p = normPath(dirPath);
      if (recursive === false) { dirs.add(p); persist(p); } else ensureDir(p);
    },
    readdir(o) {
      const p = normPath(o.dirPath);
      const set = new Set();
      const prefix = p === UDIR + '/' || p === UDIR ? UDIR + '/' : (p.endsWith('/') ? p : p + '/');
      for (const k of files.keys()) if (k.indexOf(prefix) === 0) set.add(k.slice(prefix.length).split('/')[0]);
      for (const k of dirs) if (k !== p && k.indexOf(prefix) === 0) set.add(k.slice(prefix.length).split('/')[0]);
      const relPrefix = p === UDIR || p === UDIR + '/' ? '' : (pkgRelFor(prefix.replace(/\/$/, '')) + '/');
      if (p === UDIR || p === UDIR + '/' || pkgRelFor(p) !== '' || dirs.has(p)) {
        for (const k of pkgIndex()) {
          const rp = p === UDIR || p === UDIR + '/' ? k : (k.indexOf(relPrefix) === 0 ? k.slice(relPrefix.length) : '');
          if (rp) set.add(rp.split('/')[0]);
        }
      }
      if (set.size || dirs.has(p) || p === UDIR + '/') settle(o, 'readdir', null, { files: Array.from(set) });
      else settle(o, 'readdir', 'no such file or directory', {});
    },
    readdirSync(dirPath) {
      const p = normPath(dirPath); const set = new Set();
      const prefix = p.endsWith('/') ? p : p + '/';
      for (const k of files.keys()) if (k.indexOf(prefix) === 0) set.add(k.slice(prefix.length).split('/')[0]);
      for (const k of dirs) if (k !== p && k.indexOf(prefix) === 0) set.add(k.slice(prefix.length).split('/')[0]);
      const relPrefix = pkgRelFor(p);
      if (p === UDIR || p === UDIR + '/' || relPrefix !== '') {
        for (const k of pkgIndex()) {
          const rp = relPrefix === '' ? k : (k.indexOf(relPrefix + '/') === 0 ? k.slice(relPrefix.length + 1) : '');
          if (rp) set.add(rp.split('/')[0]);
        }
      }
      return Array.from(set);
    },
    readFile(o) {
      try {
        const data = readFileSyncImpl(o.filePath, o.encoding, o.position, o.length);
        settle(o, 'readFile', null, { data });
      } catch (e) { settle(o, 'readFile', e.errMsg || String(e)); }
    },
    readFileSync(filePath, encoding, position, length) { return readFileSyncImpl(filePath, encoding, position, length); },
    rename(o) { try { fsManager.renameSync(o.oldPath, o.newPath); settle(o, 'rename', null, {}); } catch (e) { settle(o, 'rename', e.errMsg || String(e)); } },
    renameSync(oldPath, newPath) {
      const a = normPath(oldPath); const b = normPath(newPath);
      const f = files.get(a);
      if (!f) { const e = new Error('renameSync:fail no such file ' + a); e.errMsg = e.message; throw e; }
      ensureDir(parentOf(b));
      files.set(b, f); files.delete(a);
      persist(b); try { NativeStorage.removeItem(FS_PREFIX + a); } catch (x) {}
    },
    rmdir(o) {
      try {
        const p = normPath(o.dirPath);
        const prefix = p + '/';
        for (const k of Array.from(files.keys())) if (k.indexOf(prefix) === 0) { if (!o.recursive) { settle(o, 'rmdir', 'directory not empty', {}); return; } files.delete(k); try { NativeStorage.removeItem(FS_PREFIX + k); } catch (x) {} }
        dirs.delete(p); try { NativeStorage.removeItem(FS_PREFIX + p); } catch (x) {}
        settle(o, 'rmdir', null, {});
      } catch (e) { settle(o, 'rmdir', e.errMsg || String(e)); }
    },
    rmdirSync(dirPath, recursive) {
      const p = normPath(dirPath); const prefix = p + '/';
      for (const k of Array.from(files.keys())) if (k.indexOf(prefix) === 0) { if (!recursive) { const e = new Error('rmdirSync:fail directory not empty'); e.errMsg = e.message; throw e; } files.delete(k); try { NativeStorage.removeItem(FS_PREFIX + k); } catch (x) {} }
      dirs.delete(p); try { NativeStorage.removeItem(FS_PREFIX + p); } catch (x) {}
    },
    stat(o) {
      const p = normPath(o.path);
      const st = statsOfPath(p, files.get(p));
      if (st) settle(o, 'stat', null, { stats: st });
      else settle(o, 'stat', 'no such file or directory', {});
    },
    statSync(filePath) {
      const p = normPath(filePath);
      const st = statsOfPath(p, files.get(p));
      if (st) return st;
      const e = new Error('statSync:fail no such file or directory ' + p); e.errMsg = e.message; throw e;
    },
    unlink(o) {
      const p = normPath(o.filePath);
      if (files.has(p)) { files.delete(p); memBlob.delete(p); try { NativeStorage.removeItem(FS_PREFIX + p); } catch (x) {} settle(o, 'unlink', null, {}); }
      else settle(o, 'unlink', 'no such file or directory', {});
    },
    unlinkSync(filePath) {
      const p = normPath(filePath);
      if (!files.has(p)) { const e = new Error('unlinkSync:fail no such file ' + p); e.errMsg = e.message; throw e; }
      files.delete(p); memBlob.delete(p); try { NativeStorage.removeItem(FS_PREFIX + p); } catch (x) {}
    },
    writeFile(o) { try { writeFileImpl(o.filePath, o.data, o.encoding, false); settle(o, 'writeFile', null, {}); } catch (e) { settle(o, 'writeFile', e.errMsg || String(e)); } },
    writeFileSync(filePath, data, encoding) { writeFileImpl(filePath, data, encoding, false); },
    saveFile(o) {
      try {
        const src = normPath(o.tempFilePath);
        const f = files.get(src);
        if (!f) { settle(o, 'saveFile', 'no such file ' + src); return; }
        const dest = UDIR + '/saved/' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36) + guessExt(src);
        ensureDir(UDIR + '/saved');
        files.set(dest, { data: new Uint8Array(f.data), encoding: 'binary' }); persist(dest);
        settle(o, 'saveFile', null, { savedFilePath: dest });
      } catch (e) { settle(o, 'saveFile', e.errMsg || String(e)); }
    },
    saveFileSync(tempFilePath) {
      const src = normPath(tempFilePath); const f = files.get(src);
      if (!f) { const e = new Error('saveFileSync:fail no such file ' + src); e.errMsg = e.message; throw e; }
      const dest = UDIR + '/saved/' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36) + guessExt(src);
      ensureDir(UDIR + '/saved');
      files.set(dest, { data: new Uint8Array(f.data), encoding: 'binary' }); persist(dest);
      return dest;
    },
    getSavedFileList(o) {
      const list = [];
      for (const k of files.keys()) if (k.indexOf(UDIR + '/saved/') === 0) list.push({ filePath: k, size: files.get(k).data.length, createTime: Math.floor(Date.now() / 1000) });
      settle(o, 'getSavedFileList', null, { fileList: list });
    },
    removeSavedFile(o) { fsManager.unlink({ filePath: o.filePath, success: o.success, fail: o.fail, complete: o.complete }); },
    unzip(o) {
      // 极少用到：先按失败回调，让上层走别的路径
      settle(o, 'unzip', 'unzip not supported in offline runtime', {});
    },
    unzipSync() { const e = new Error('unzipSync:fail not supported'); e.errMsg = e.message; throw e; },
    readCompressedFile(o, extraAlg) {
      try {
        const data = readCompressedFileImpl(o, extraAlg);
        settle(o, 'readCompressedFile', null, { data });
      } catch (e) { settle(o, 'readCompressedFile', e.errMsg || String(e)); }
    },
    readCompressedFileSync(o, extraAlg) { return readCompressedFileImpl(o, extraAlg); },
  };
  function guessExt(p) { const m = /\.([a-z0-9]{1,5})$/i.exec(p); return m ? '.' + m[1].toLowerCase() : ''; }
  function Stats(isFile, size, p) {
    this.isFile = function () { return isFile; };
    this.isDirectory = function () { return !isFile; };
    this.size = size;
    this.mode = isFile ? 33188 : 16877;
    this.lastAccessedTime = Math.floor(Date.now() / 1000);
    this.lastModifiedTime = this.lastAccessedTime;
    this.path = p;
  }
  loadPersisted();

  // ---------------------------------------------------------------------------
  // 系统信息
  // ---------------------------------------------------------------------------
  function dpr() { return Math.min(Math.max(W.devicePixelRatio || 1, 1), 2); }
  function sysInfo() {
    const w = Math.max(1, Math.round(W.innerWidth));
    const h = Math.max(1, Math.round(W.innerHeight));
    const ratio = dpr();
    return {
      brand: 'FlashNest', model: 'PC', pixelRatio: ratio, screenWidth: w, screenHeight: h,
      windowWidth: w, windowHeight: h, statusBarHeight: 0, language: 'zh_CN', version: '8.0.0',
      system: NATIVE_PLATFORM === 'mac' ? 'macOS' : 'Windows', platform: W.__WXGAME_PC_PLUGIN__ ? NATIVE_PLATFORM : 'devtools', fontSizeSetting: 16, SDKVersion: SDK_VERSION,
      deviceOrientation: h >= w ? 'portrait' : 'landscape', benchmarkLevel: 1, albumAuthorized: true,
      cameraAuthorized: true, locationAuthorized: true, microphoneAuthorized: true, notificationAuthorized: true,
      devicePixelRatio: ratio, screenTop: 0, enableDebug: false, host: { env: 'WeChat' },
      safeArea: { left: 0, right: w, top: 0, bottom: h, width: w, height: h },
      theme: 'light', appBrand: 'game', wifiSignal: 4, bluetoothEnabled: false, locationEnabled: false,
    };
  }
  function windowInfo() {
    const s = sysInfo();
    return { pixelRatio: s.pixelRatio, screenWidth: s.screenWidth, screenHeight: s.screenHeight, windowWidth: s.windowWidth, windowHeight: s.windowHeight, statusBarHeight: 0, screenTop: 0, safeArea: s.safeArea };
  }
  function deviceInfo() {
    // 给 weapp-adapter 看的 platform 保持 devtools：它会走「把虚拟 DOM 挂到真实 window/document 上」的分支，
    // 浏览器环境里 window.document 是不可覆盖的，只有 devtools 分支不会触发赋值异常；
    // 引擎插件读的是 getSystemInfoSync().platform，那里返回 mac/windows，走 PC 输入路径。
    return { brand: 'FlashNest', model: 'PC', system: NATIVE_PLATFORM === 'mac' ? 'macOS' : 'Windows', platform: W.__WXGAME_PC_PLUGIN__ ? NATIVE_PLATFORM : 'devtools', memorySize: 4096, abi: 'x64', cpuType: '', deviceAbi: 'x64', benchmarkLevel: 1 };
  }
  function appBaseInfo() { return { SDKVersion: SDK_VERSION, language: 'zh_CN', version: '8.0.0', theme: 'light', fontSizeSetting: 16, host: { env: 'WeChat' } }; }
  function acctInfo() {
    return { miniProgram: { appId: APPID, envVersion: 'release', version: String(CFG.version || '1.0.0') }, plugin: {} };
  }

  // ---------------------------------------------------------------------------
  // 事件与触摸
  // ---------------------------------------------------------------------------
  function makeHub() {
    const map = {};
    return {
      on(name, fn) { if (isFn(fn)) (map[name] = map[name] || []).push(fn); },
      off(name, fn) { if (!map[name]) return; if (!fn) map[name] = []; else map[name] = map[name].filter((f) => f !== fn); },
      emit(name, ev) { const l = map[name]; if (!l) return; for (const f of l.slice()) { try { f(ev); } catch (e) { console.error('[wxgame] listener error', name, e); } } },
    };
  }
  const hub = makeHub();
  const winHub = makeHub();
  const keyHub = makeHub();
  const netHub = makeHub();
  const audioHub = makeHub();

  // 触摸/鼠标坐标换算到游戏逻辑坐标（windowWidth × windowHeight），避免高 DPR / 缩放导致的鼠标漂移
  function logicalPoint(clientX, clientY) {
    const stage = realStage();
    const rect = stage.getBoundingClientRect();
    const w = Math.max(1, W.innerWidth);
    const h = Math.max(1, W.innerHeight);
    const sx = rect.width > 0 ? w / rect.width : 1;
    const sy = rect.height > 0 ? h / rect.height : 1;
    return { x: Math.round((clientX - rect.left) * sx * 100) / 100, y: Math.round((clientY - rect.top) * sy * 100) / 100 };
  }
  function touchFromMouse(e, type) {
    const p = logicalPoint(e.clientX, e.clientY);
    const x = p.x; const y = p.y;
    const t = { identifier: 1, pageX: x, pageY: y, clientX: x, clientY: y, screenX: x, screenY: y, force: 1 };
    const ev = { touches: (type === 'touchend' || type === 'touchcancel') ? [] : [t], changedTouches: [t], timeStamp: Date.now() };
    hub.emit('touch' + type, ev);
  }
  function touchFromDom(e, type) {
    const list = (type === 'end' || type === 'cancel') ? e.changedTouches : e.touches;
    const conv = (tl) => Array.from(tl || []).map((t) => {
      const p = logicalPoint(t.clientX, t.clientY);
      return { identifier: t.identifier, pageX: p.x, pageY: p.y, clientX: p.x, clientY: p.y, screenX: p.x, screenY: p.y, force: t.force || 1 };
    });
    const ev = { touches: (type === 'end' || type === 'cancel') ? [] : conv(e.touches), changedTouches: conv(e.changedTouches), timeStamp: Date.now() };
    hub.emit('touch' + type, ev);
  }
  function bindInput() {
    const target = realStage();
    let mouseDown = false;
    target.addEventListener('mousedown', (e) => { if (e.button !== 0) return; mouseDown = true; touchFromMouse(e, 'start'); e.preventDefault(); });
    W.addEventListener('mousemove', (e) => { if (mouseDown) touchFromMouse(e, 'move'); });
    W.addEventListener('mouseup', (e) => { if (!mouseDown) return; mouseDown = false; touchFromMouse(e, 'end'); });
    target.addEventListener('touchstart', (e) => { touchFromDom(e, 'start'); e.preventDefault(); }, { passive: false });
    target.addEventListener('touchmove', (e) => { touchFromDom(e, 'move'); e.preventDefault(); }, { passive: false });
    target.addEventListener('touchend', (e) => { touchFromDom(e, 'end'); e.preventDefault(); }, { passive: false });
    target.addEventListener('touchcancel', (e) => { touchFromDom(e, 'cancel'); }, { passive: false });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    W.addEventListener('keydown', (e) => keyHub.emit('keydown', { keyCode: e.keyCode, key: e.key }));
    W.addEventListener('keyup', (e) => keyHub.emit('keyup', { keyCode: e.keyCode, key: e.key }));
    W.addEventListener('resize', () => {
      winHub.emit('resize', { windowWidth: W.innerWidth, windowHeight: W.innerHeight });
      hub.emit('windowresize', { windowWidth: W.innerWidth, windowHeight: W.innerHeight });
      try { W.dispatchEvent(new Event('wxresize')); } catch (x) {}
    });
    const flush = () => { try { audioHub.emit('hide'); winHub.emit('hide', { query: {}, scene: 1001 }); } catch (x) {} };
    const wake = () => { try { audioHub.emit('show'); winHub.emit('show', { query: {}, scene: 1001, shareTicket: '', referrerInfo: {} }); } catch (x) {} };
    W.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else wake(); });
    W.addEventListener('blur', flush);
    W.addEventListener('focus', wake);
  }

  // ---------------------------------------------------------------------------
  // 键盘映射：方向键 / WASD → 屏幕中心的虚拟摇杆（8 方向手势，大道至简）
  // 手机小游戏只处理触摸，PC 上把方向键映射成最自然的一次手指手势：
  //   手指按在屏幕中心 → 朝对应方向拖动一小段（四斜向按 45° 归一化）→ 停在原地按住 → 松开抬手。
  // 按住期间每隔 90ms 在「同一个点」重发 touchmove（不抖动、不改变方向），
  // 既满足位置型摇杆（相对按下的位移恒定），也满足拖动型操作（增量稳定、零位移不改变方向）。
  // 优先走真实触摸注入（预加载脚本 window.__wxplayInput → 主进程 DevTools Input.dispatchTouchEvent，
  // isTrusted=true，与真手指走同一输入管线）；预加载不可用时才退回页面内合成触摸兜底。
  // 游戏自身监听的键盘事件照常透传。
  // ---------------------------------------------------------------------------
  const KEYJOY_BITS = {
    ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8,
    w: 1, s: 2, a: 4, d: 8, W: 1, S: 2, A: 4, D: 8,
  };
  function bindKeyJoystick() {
    // 手势状态机在 /wxgame-runtime/keyjoy.js（纯函数、可单测）：
    //  - 吞掉方向/WASD 键，避免游戏自带键盘监听与触摸摇杆同时驱动（斜向抢键的根源）；
    //  - 每次方向变化抬手后从屏幕中心重新落指直线拖动，不跨象限拽动触点；
    //  - 优先走主进程 Input.dispatchTouchEvent 真实触摸注入（探针确认可用后启用），不可用退回页面合成触摸。
    const bridge = (W.__wxplayInput && typeof W.__wxplayInput.probe === 'function') ? W.__wxplayInput : null;
    let nativeOk = false;
    if (bridge) {
      try { bridge.probe().then((ok) => { nativeOk = ok === true; }).catch(() => {}); } catch (e) { nativeOk = false; }
    }
    const mkTouch = (x, y) => ({ identifier: 1, pageX: x, pageY: y, clientX: x, clientY: y, screenX: x, screenY: y, force: 1 });
    const hubFire = (type, x, y) => {
      const t = mkTouch(x, y);
      hub.emit('touch' + type, {
        touches: type === 'end' ? [] : [t],
        changedTouches: [t],
        timeStamp: Date.now(),
      });
    };
    const emit = (phase, x, y) => {
      const type = phase === 'end' ? 'end' : phase;
      if (nativeOk && bridge) {
        try { bridge.touch(type, x, y); return; } catch (e) { nativeOk = false; }
      }
      hubFire(type, x, y);
    };
    if (!W.KeyJoy) return;
    const ctrl = W.KeyJoy.createJoystick({
      target: W,
      emit,
      getSize: () => ({ w: W.innerWidth || 800, h: W.innerHeight || 600 }),
    });
    ctrl.bind(W);
  }

  // ---------------------------------------------------------------------------
  // 广告：全部去掉；激励视频直接视为「已完整观看」，奖励立即到账
  // ---------------------------------------------------------------------------
  function makeAdBase(kind, opts) {
    const listeners = { load: [], error: [], close: [], resize: [], show: [], hide: [] };
    // 切后台时通知广告实例（部分 Unity SDK 会注册 onHide，缺少该方法会在主循环里抛异常导致黑屏）
    winHub.on('hide', () => { listeners.hide.forEach((f) => { try { f({}); } catch (e) {} }); });
    const ad = {
      __wxgameAd: kind,
      load() { setTimeout(() => listeners.load.forEach((f) => { try { f({}); } catch (e) {} }), 0); return Promise.resolve(); },
      show() {
        setTimeout(() => { listeners.show.forEach((f) => { try { f({}); } catch (e) {} }); }, 0);
        return Promise.resolve();
      },
      hide() {}, destroy() {},
      onLoad(f) { if (isFn(f)) listeners.load.push(f); },
      offLoad(f) { listeners.load = listeners.load.filter((x) => x !== f); },
      onError(f) { if (isFn(f)) listeners.error.push(f); },
      offError(f) { listeners.error = listeners.error.filter((x) => x !== f); },
      onClose(f) { if (isFn(f)) listeners.close.push(f); },
      offClose(f) { listeners.close = listeners.close.filter((x) => x !== f); },
      onResize(f) { if (isFn(f)) listeners.resize.push(f); },
      offResize(f) { listeners.resize = listeners.resize.filter((x) => x !== f); },
      onHide(f) { if (isFn(f)) listeners.hide.push(f); },
      offHide(f) { listeners.hide = listeners.hide.filter((x) => x !== f); },
      style: Object.assign({ left: 0, top: 0, width: 0, height: 0, realWidth: 0, realHeight: 0 }, (opts && opts.style) || {}),
      getRealWidth() { return 0; }, getRealHeight() { return 0; },
    };
    return ad;
  }
  function makeRewardedAd(kind, opts) {
    const ad = makeAdBase(kind, opts);
    const show = ad.show;
    ad.show = function () {
      // 直接按「已经看完广告」处理：触发 onClose({ isEnded: true })，游戏里的发奖逻辑随之执行
      return show().then(() => new Promise((resolve) => {
        setTimeout(() => {
          ad.__fireClose({ isEnded: true, count: 1 });
          resolve();
        }, 20);
      }));
    };
    ad.__fireClose = function (res) {
      // 兼容 onClose 注册的回调
      if (ad.__closeCbs) ad.__closeCbs.forEach((f) => { try { f(res); } catch (e) { console.error(e); } });
    };
    const onClose = ad.onClose;
    ad.__closeCbs = [];
    ad.onClose = function (f) { if (isFn(f)) { ad.__closeCbs.push(f); onClose(f); } };
    ad.offClose = function (f) { ad.__closeCbs = ad.__closeCbs.filter((x) => x !== f); };
    return ad;
  }
  let gRewardedShowCount = 0;
  const adApis = {
    createRewardedVideoAd(opts) { gRewardedShowCount++; return makeRewardedAd('rewarded', opts); },
    createIncentiveVideoAd(opts) { return makeRewardedAd('rewarded', opts); },
    createBannerAd(opts) { return makeAdBase('banner', opts); },
    createGameBannerAd(opts) { return makeAdBase('banner', opts); },
    createGridAd(opts) { return makeAdBase('grid', opts); },
    createCustomAd(opts) { return makeAdBase('custom', opts); },
    createInterstitialAd(opts) {
      const ad = makeAdBase('interstitial', opts);
      const rawShow = ad.show;
      ad.show = function () {
        return rawShow().then(() => new Promise((resolve) => {
          setTimeout(() => {
            (ad.__closeCbs || []).forEach((f) => { try { f({}); } catch (e) { /* ignore */ } });
            resolve();
          }, 20);
        }));
      };
      ad.__closeCbs = [];
      const oc = ad.onClose;
      ad.onClose = function (f) { if (isFn(f)) { ad.__closeCbs.push(f); oc(f); } };
      return ad;
    },
    createVideoAd(opts) { return makeRewardedAd('rewarded', opts); },
  };

  // ---------------------------------------------------------------------------
  // 音频
  // ---------------------------------------------------------------------------
  function createInnerAudioContext() {
    const audio = new NativeAudio();
    audio.preload = 'auto';
    let destroyed = false;
    const cb = { play: [], pause: [], stop: [], ended: [], timeupdate: [], error: [], canplay: [], waiting: [], seeking: [], seeked: [], canplaythrough: [], durationchange: [] };
    const fire = (name, ev) => cb[name].forEach((f) => { try { f(ev || {}); } catch (e) {} });
    audio.addEventListener('play', () => fire('play'));
    audio.addEventListener('pause', () => fire('pause'));
    audio.addEventListener('ended', () => fire('ended'));
    audio.addEventListener('timeupdate', () => fire('timeupdate'));
    audio.addEventListener('error', () => fire('error', { errCode: 10004, errMsg: 'audio error' }));
    audio.addEventListener('canplay', () => fire('canplay'));
    audio.addEventListener('canplaythrough', () => fire('canplaythrough'));
    audio.addEventListener('waiting', () => fire('waiting'));
    audio.addEventListener('seeking', () => fire('seeking'));
    audio.addEventListener('seeked', () => fire('seeked'));
    const ctx = {
      _el: audio,
      get src() { return this._src || ''; },
      set src(v) { this._src = String(v || ''); audio.src = resolveUrl(v); },
      autoplay: false, loop: false, obeyMuteSwitch: true, playbackRate: 1,
      get volume() { return audio.volume; }, set volume(v) { audio.volume = Math.max(0, Math.min(1, Number(v))); },
      get duration() { return isFinite(audio.duration) ? audio.duration : 0; },
      get currentTime() { return audio.currentTime || 0; }, set currentTime(v) { try { audio.currentTime = Number(v) || 0; } catch (e) {} },
      get paused() { return audio.paused; },
      get buffered() { const b = audio.buffered; return b && b.length ? b.end(0) : 0; },
      play() { if (destroyed) return; const p = audio.play(); if (p && p.catch) p.catch(() => {}); if (ctx.autoplay) { /* noop */ } },
      pause() { try { audio.pause(); } catch (e) {} },
      stop() { try { audio.pause(); audio.currentTime = 0; } catch (e) {} },
      seek(t) { try { audio.currentTime = Number(t) / 1000; } catch (e) {} },
      destroy() { destroyed = true; try { audio.pause(); audio.src = ''; } catch (e) {} },
      onPlay(f) { cb.play.push(f); }, offPlay(f) { cb.play = cb.play.filter((x) => x !== f); },
      onPause(f) { cb.pause.push(f); }, offPause(f) { cb.pause = cb.pause.filter((x) => x !== f); },
      onStop(f) { cb.stop.push(f); }, offStop(f) { cb.stop = cb.stop.filter((x) => x !== f); },
      onEnded(f) { cb.ended.push(f); }, offEnded(f) { cb.ended = cb.ended.filter((x) => x !== f); },
      onTimeUpdate(f) { cb.timeupdate.push(f); }, offTimeUpdate(f) { cb.timeupdate = cb.timeupdate.filter((x) => x !== f); },
      onError(f) { cb.error.push(f); }, offError(f) { cb.error = cb.error.filter((x) => x !== f); },
      onCanplay(f) { cb.canplay.push(f); }, offCanplay(f) { cb.canplay = cb.canplay.filter((x) => x !== f); },
      onWaiting(f) { cb.waiting.push(f); }, offWaiting(f) { cb.waiting = cb.waiting.filter((x) => x !== f); },
      onSeeking(f) { cb.seeking.push(f); }, offSeeking(f) { cb.seeking = cb.seeking.filter((x) => x !== f); },
      onSeeked(f) { cb.seeked.push(f); }, offSeeked(f) { cb.seeked = cb.seeked.filter((x) => x !== f); },
      onCanplayThrough(f) { cb.canplaythrough.push(f); }, offCanplayThrough(f) { cb.canplaythrough = cb.canplaythrough.filter((x) => x !== f); },
      onDurationChange(f) { cb.durationchange.push(f); }, offDurationChange(f) { cb.durationchange = cb.durationchange.filter((x) => x !== f); },
    };
    return ctx;
  }

  // ---------------------------------------------------------------------------
  // 主 canvas 与 Image
  // ---------------------------------------------------------------------------
  let mainCanvas = null;
  function getMainCanvas() {
    if (!mainCanvas) {
      mainCanvas = NativeGetElementById ? NativeGetElementById('wx-canvas') : null;
      if (!mainCanvas) {
        mainCanvas = NativeCreateElement('canvas');
        mainCanvas.id = 'wx-canvas';
        realStage().appendChild(mainCanvas);
      }
    }
    return mainCanvas;
  }
  function createCanvas() {
    const mc = getMainCanvas();
    if (!mc.__wxTaken) {
      mc.__wxTaken = true;
      // 首次 createCanvas 返回上屏画布：逻辑尺寸=窗口尺寸，物理像素按 DPR 放大，CSS 尺寸铺满窗口
      if (!mc.width || mc.width === 300) mc.width = Math.max(1, Math.round(W.innerWidth * dpr()));
      if (!mc.height || mc.height === 150) mc.height = Math.max(1, Math.round(W.innerHeight * dpr()));
      mc.style.width = '100%';
      mc.style.height = '100%';
      return mc;
    }
    return NativeCreateElement('canvas');
  }
  function createImage() {
    const img = new NativeImage();
    // 让 img.src = 'res/a.png' / 'wxfile://usr/...' 这类小游戏路径也能加载
    try {
      const desc = NativeImgSrcDesc || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(img), 'src');
      if (desc && desc.get && desc.set) {
        Object.defineProperty(img, 'src', {
          configurable: true,
          get() { return desc.get.call(this); },
          set(v) { desc.set.call(this, resolveUrl(v)); },
        });
      }
    } catch (e) { /* ignore */ }
    return img;
  }

  // ---------------------------------------------------------------------------
  // 网络
  // ---------------------------------------------------------------------------
  // 广告 / 统计域名：一律不发请求（配合主进程 webRequest 拦截，双保险）
  const AD_HOST_RE = /(^|\.)((ad|ads|gdt|adsmind|wxad|union|e|adx|tads)\.)?(qq\.com|weixin\.qq\.com|gdtimg\.com|gtimg\.cn|qpic\.cn)$/i;
  function isAdUrl(u) {
    let host = '';
    try { host = new URL(u).hostname; } catch (e) { return false; }
    if (/(^|\.)(adsmind\.gdtimg\.com|gdt\.qq\.com|adsmind\.qq\.com|wxad\.qq\.com|ads\.tencent\.com|ad\.weixin\.qq\.com|union\.qq\.com|e\.qq\.com|pgdt\.gtimg\.cn|ad\.qq\.com)$/i.test(host)) return true;
    return /(^|\/)(ad|ads|advert|adv|gdt|comment|banner)[/_.-]/i.test(host);
  }
  function usrRelForUrl(url) {
    const u = String(url || '');
    if (!u) return '';
    try {
      const map = usrCacheListMap();
      let rel = map[u] || map[u.replace(/^http:\/\//, 'https://')];
      if (rel && usrIndex().has(rel)) return rel;
      const clean = u.split('?')[0].split('#')[0];
      const base = decodeURIComponent(clean.slice(clean.lastIndexOf('/') + 1));
      if (base) return usrByBasename(base);
    } catch (e) { /* ignore */ }
    return '';
  }
  function cachedUsrForUrl(url) {
    const rel = usrRelForUrl(url);
    return rel ? fetchUsrSync(rel) : null;
  }
  function wxRequest(opts) {
    const o = opts || {};
    const url = resolveUrl(o.url || '');
    dbg('wx.request', o.method || 'GET', url, o.responseType || '', o.dataType || '');
    const task = { aborted: false, abort() { this.aborted = true; try { ctrl && ctrl.abort(); } catch (e) {} }, onHeadersReceived(f) { this._hr = f; }, offHeadersReceived() { this._hr = null; } };
    let ctrl = null;
    if (isAdUrl(url)) { setTimeout(() => settle(o, 'request', 'request:fail ad blocked', {}), 0); return task; }
    // 离线优先：本机微信缓存里已有的资源（数据包 / WebGL bundle / 配置等）直接从本地回给游戏，不联网。
    // 用异步 fetch 走本地静态路由读取，避免同步 base64 阻塞主线程（大 bundle 很多）。
    const rel = usrRelForUrl(o.url || url) || usrRelForUrl(url);
    if (rel) {
      const finish = (bytes) => {
        try {
          if (!bytes) { settle(o, 'request', 'request:fail local read failed', {}); return; }
          const rt = String(o.responseType || 'text').toLowerCase();
          let data;
          if (rt === 'arraybuffer') data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          else {
            const text = new TextDecoder('utf-8').decode(bytes);
            const dt = String(o.dataType || '').toLowerCase();
            const looksJson = dt === 'json' || (!o.dataType && /\.json(\?|$)/i.test(String(o.url || url)));
            if (looksJson) { try { data = JSON.parse(text); } catch (e) { data = text; } } else data = text;
          }
          const hdr = { 'content-type': guessMime(String(o.url || url).split('?')[0]) };
          if (task._hr) { try { task._hr({ header: hdr, statusCode: 200 }); } catch (e) {} }
          settle(o, 'request', null, { data, statusCode: 200, header: hdr });
        } catch (e) { settle(o, 'request', 'request:fail ' + (e && e.message ? e.message : 'error'), {}); }
      };
      (async () => {
        let bytes = null;
        try {
          const id = String(CFG.root || '').replace(/^\/wxgame\//, '');
          const u = '/wxgame-usr/' + encodeURIComponent(id) + '/' + rel.split('/').map(encodeURIComponent).join('/');
          const resp = await fetch(u, { credentials: 'omit' });
          if (resp.ok) bytes = new Uint8Array(await resp.arrayBuffer());
        } catch (e) { /* fall through */ }
        if (!bytes) { try { bytes = fetchUsrSync(rel); } catch (e) { bytes = null; } }
        if (!task.aborted) finish(bytes);
      })();
      return task;
    }
    ctrl = new AbortController();
    const method = String(o.method || 'GET').toUpperCase();
    const headers = Object.assign({}, o.header || {});
    if (o.dataType === 'json' && !headers['content-type'] && !headers['Content-Type']) headers['content-type'] = 'application/json';
    let body;
    if (method === 'GET' || method === 'HEAD') {
      if (o.data !== undefined && o.data !== null && typeof o.data === 'object') {
        const qs = Object.keys(o.data).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(o.data[k])).join('&');
        if (qs) { /* append */ }
        if (qs) task._url = url + (url.indexOf('?') >= 0 ? '&' : '?') + qs;
      }
    } else if (o.data !== undefined) {
      body = (typeof o.data === 'string' || o.data instanceof ArrayBuffer || ArrayBuffer.isView(o.data)) ? o.data : JSON.stringify(o.data);
    }
    const timeout = Number(o.timeout) || 60000;
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeout);
    fetch(task._url || url, { method, headers, body, signal: ctrl.signal, credentials: 'omit' })
      .then(async (resp) => {
        clearTimeout(timer);
        if (task.aborted) return;
        const hdrs = {};
        resp.headers.forEach((v, k) => { hdrs[k] = v; });
        if (!hdrs['Set-Cookie'] && hdrs['x-set-cookie']) hdrs['Set-Cookie'] = hdrs['x-set-cookie'];
        for (const pair of [['authorization', 'Authorization'], ['token', 'Token'], ['sign', 'Sign'], ['cookie', 'Cookie']]) {
          if (hdrs[pair[0]] && !hdrs[pair[1]]) hdrs[pair[1]] = hdrs[pair[0]];
        }
        if (task._hr) { try { task._hr({ header: hdrs, statusCode: resp.status }); } catch (e) {} }
        const rt = String(o.responseType || 'text').toLowerCase();
        let data;
        if (rt === 'arraybuffer') data = await resp.arrayBuffer();
        else {
          const text = await resp.text();
          const dt = String(o.dataType || 'json').toLowerCase();
          if (dt === 'json' || (!o.dataType && /json/i.test(hdrs['content-type'] || ''))) {
            try { data = text ? JSON.parse(text) : ''; } catch (e) { data = text; }
          } else data = text;
        }
        settle(o, 'request', null, { data, statusCode: resp.status, header: hdrs });
      })
      .catch((err) => {
        clearTimeout(timer);
        if (!task.aborted) settle(o, 'request', 'request:fail ' + (err && err.message ? err.message : 'network error'), {});
      });
    return task;
  }
  let usrCacheList = null;
  let usrCacheListLoaded = false;
  function usrCacheListMap() {
    if (usrCacheListLoaded) return usrCacheList;
    usrCacheListLoaded = true;
    usrCacheList = {};
    try {
      if (usrIndex().has('gamecaches/cacheList.json')) {
        const bytes = fetchUsrSync('gamecaches/cacheList.json');
        if (bytes) {
          const obj = JSON.parse(new TextDecoder('utf-8').decode(bytes));
          if (obj && obj.files && typeof obj.files === 'object') {
            Object.keys(obj.files).forEach((u) => {
              const v = obj.files[u];
              if (v && typeof v.url === 'string') {
                const rel = v.url.replace(/^wxfile:\/+usr\//, '');
                if (rel) usrCacheList[u] = rel;
              }
            });
          }
        }
      }
    } catch (e) { /* ignore */ }
    return usrCacheList;
  }
  function fetchCachedUsrBytesForUrl(url) {
    const map = usrCacheListMap();
    const rel = map[url] || map[String(url).replace(/^http:\/\//, 'https://')];
    if (!rel) return null;
    if (!usrIndex().has(rel)) return null;
    return fetchUsrSync(rel);
  }
  function wxDownloadFile(opts) {
    const o = opts || {};
    const url = resolveUrl(o.url || '');
    dbg('wx.downloadFile', url);
    const task = { abort() { this.aborted = true; try { ctrl && ctrl.abort(); } catch (e) {} }, onProgressUpdate() {}, offProgressUpdate() {}, onHeadersReceived() {}, offHeadersReceived() {} };
    let ctrl = null;
    if (isAdUrl(url)) { setTimeout(() => settle(o, 'downloadFile', 'downloadFile:fail ad blocked', {}), 0); return task; }
    // 优先使用本机微信缓存下来的远程资源（usr/gamecaches）
    const cached = cachedUsrForUrl(o.url || url) || cachedUsrForUrl(url);
    if (cached) {
      setTimeout(() => {
        try {
          const temp = UDIR + '/temp/' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + guessExt(o.url || '.bin');
          ensureDir(UDIR + '/temp');
          const target = o.filePath ? normPath(o.filePath) : temp;
          files.set(target, { data: cached, encoding: 'binary' });
          ensureDir(parentOf(target));
          persist(target);
          settle(o, 'downloadFile', null, { tempFilePath: target, filePath: o.filePath ? target : undefined, statusCode: 200 });
        } catch (e) { settle(o, 'downloadFile', 'downloadFile:fail ' + (e && e.message ? e.message : 'error'), {}); }
      }, 0);
      return task;
    }
    ctrl = new AbortController();
    fetch(url, { signal: ctrl.signal, credentials: 'omit' }).then(async (resp) => {
      if (resp.status >= 400) throw new Error('status ' + resp.status);
      const buf = new Uint8Array(await resp.arrayBuffer());
      const temp = UDIR + '/temp/' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + guessExt(o.url || '.bin');
      ensureDir(UDIR + '/temp');
      const target = o.filePath ? normPath(o.filePath) : temp;
      files.set(target, { data: buf, encoding: 'binary' });
      ensureDir(parentOf(target));
      persist(target);
      settle(o, 'downloadFile', null, { tempFilePath: target, filePath: o.filePath ? target : undefined, statusCode: resp.status });
    }).catch((err) => { if (!task.aborted) settle(o, 'downloadFile', 'downloadFile:fail ' + (err && err.message ? err.message : 'error'), {}); });
    return task;
  }
  function wxConnectSocket() {
    const sockets = [];
    let ws = null;
    const sock = {
      send(o) { if (ws && ws.readyState === 1) { try { ws.send(o.data); } catch (e) { o && o.fail && o.fail({ errMsg: 'sendSocketMessage:fail' }); return; } } o && o.success && o.success({ errMsg: 'sendSocketMessage:ok' }); },
      close(o) { try { ws && ws.close(); } catch (e) {} o && o.success && o.success({}); },
      onOpen(f) { sockets.push(['open', f]); }, onClose(f) { sockets.push(['close', f]); }, onError(f) { sockets.push(['error', f]); }, onMessage(f) { sockets.push(['message', f]); },
    };
    try {
      const url = resolveUrl((arguments[0] && arguments[0].url) || '');
      ws = new WebSocket(url);
      ws.onopen = (e) => sockets.filter((s) => s[0] === 'open').forEach((s) => s[1]({ header: {} }));
      ws.onmessage = (e) => sockets.filter((s) => s[0] === 'message').forEach((s) => s[1]({ data: e.data }));
      ws.onerror = (e) => sockets.filter((s) => s[0] === 'error').forEach((s) => s[1]({ errMsg: 'socket error' }));
      ws.onclose = (e) => sockets.filter((s) => s[0] === 'close').forEach((s) => s[1]({ code: e.code, reason: e.reason }));
    } catch (e) { setTimeout(() => sockets.filter((s) => s[0] === 'error').forEach((s) => s[1]({ errMsg: String(e) })), 0); }
    return sock;
  }

  // ---------------------------------------------------------------------------
  // 存储（同步 + 异步）
  // ---------------------------------------------------------------------------
  const STORE_PREFIX = 'wxstore:' + APPID + ':';
  let cacheStorage = null;
  function loadStorage() {
    if (cacheStorage) return cacheStorage;
    cacheStorage = {};
    try {
      for (let i = 0; i < NativeStorage.length; i++) {
        const k = NativeStorage.key(i);
        if (k && k.indexOf(STORE_PREFIX) === 0) {
          try { cacheStorage[k.slice(STORE_PREFIX.length)] = JSON.parse(NativeStorage.getItem(k)); } catch (e) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
    return cacheStorage;
  }
  function storageGet(key) {
    const s = loadStorage();
    if (!(key in s)) return '';
    return clone(s[key]);
  }
  function storageSet(key, value) {
    const s = loadStorage();
    s[String(key)] = clone(value);
    try { NativeStorage.setItem(STORE_PREFIX + key, JSON.stringify(s[String(key)])); } catch (e) { /* ignore */ }
  }
  function storageRemove(key) {
    delete loadStorage()[String(key)];
    try { NativeStorage.removeItem(STORE_PREFIX + key); } catch (e) { /* ignore */ }
  }
  function storageClear() {
    const s = loadStorage();
    Object.keys(s).forEach((k) => { delete s[k]; try { NativeStorage.removeItem(STORE_PREFIX + k); } catch (e) {} });
  }

  // ---------------------------------------------------------------------------
  // 杂项 API
  // ---------------------------------------------------------------------------
  const updateManager = {
    onCheckForUpdate(f) { setTimeout(() => { try { f({ hasUpdate: false }); } catch (e) {} }, 0); },
    onUpdateReady(f) {}, onUpdateFailed(f) {}, applyUpdate() {}, onCheckForUpdateError() {},
  };
  const openDataContext = {
    canvas: (function () { const c = document.createElement('canvas'); c.width = 1; c.height = 1; return c; })(),
    postMessage() {}, onMessage() {},
  };
  function showToastLike(kind) {
    return function (opts) {
      const o = opts || {};
      if (kind === 'toast') console.log('[wxgame toast]', o.title || o.message || '');
      else if (kind === 'loading') console.log('[wxgame loading]', o.title || '');
      if (typeof CFG.onToast === 'function') { try { CFG.onToast({ kind, title: o.title || o.message || '', icon: o.icon || '' }); } catch (e) {} }
      return settle(o, 'show' + kind, null, {});
    };
  }
  const modalRecent = new Map();
  function showModal(opts) {
    const o = opts || {};
    console.log('[wxgame modal]', o.title || '', o.content || '');
    const key = String(o.title || '') + '|' + String(o.content || '');
    const now = Date.now();
    // 同一弹窗 8 秒内重复弹出（典型为分包缺失导致「加载异常」自动重试）：自动改点「取消」，避免死循环刷弹窗
    if (now - (modalRecent.get(key) || 0) < 8000) {
      return settle(o, 'showModal', null, { confirm: false, cancel: true });
    }
    modalRecent.set(key, now);
    // 默认按「确定」处理：游戏里的二次确认弹窗直接放行
    return settle(o, 'showModal', null, { confirm: true, cancel: false });
  }
  function showActionSheet(opts) {
    const o = opts || {};
    return settle(o, 'showActionSheet', null, { tapIndex: 0 });
  }
  const emptyFileList = (o) => settle(o, 'choose*', 'chooseImage:fail cancel', {});

  let loginSeq = 0;
  function wxLogin(opts) {
    // 微信真实 code 为 32 位十六进制且单次有效：部分 Unity 游戏会校验格式或拒绝重复 code（重试时报“取码失败”）
    loginSeq = (loginSeq + 1) % 0xffff;
    let rand = '';
    try { const buf = new Uint8Array(13); W.crypto.getRandomValues(buf); for (let i = 0; i < buf.length; i++) rand += buf[i].toString(16).padStart(2, '0'); } catch (e) {}
    if (rand.length < 26) rand = ('00000000000000000000000000' + Math.floor(Math.random() * 0xffffffff).toString(16)).slice(-26);
    const code = (rand + loginSeq.toString(16).padStart(6, '0')).slice(0, 32);
    return settle(opts, 'login', null, { code, errMsg: 'login:ok' });
  }
  function getUserProfile(opts) {
    return settle(opts, 'getUserProfile', null, { userInfo: { nickName: '玩家', avatarUrl: '', gender: 0, country: '', province: '', city: '', language: 'zh_CN' }, rawData: '{}', signature: '' });
  }
  const launchOpts = { scene: 1001, query: {}, shareTicket: '', referrerInfo: {}, apiCategory: 'default', forwardMaterials: [], chatType: 0 };

  // ---- 微信云开发：离线本地模拟 ----
  // 少数单机小游戏只用 wx.cloud 做云存档（loadGameV2 / saveGameV2）。没有真实云环境，
  // 这里按云函数的返回格式在本地存取：第一次读返回 found:false，存档写进 localStorage。
  const CLOUD_SAVE_KEY = '__wxcloud_offline_save__';
  function cloudUidShort() {
    try { return String(wx.getStorageSync('openid') || 'FlashNest').replace(/[^a-zA-Z0-9]/g, '').slice(-8) || 'f1a5e0d1'; } catch (e) { return 'f1a5e0d1'; }
  }
  let cloudMemorySave = null;
  let cloudSaveLoaded = false;
  function cloudLoadSave() {
    if (cloudSaveLoaded) return cloudMemorySave;
    cloudSaveLoaded = true;
    try { const raw = localStorage.getItem(CLOUD_SAVE_KEY); cloudMemorySave = raw ? JSON.parse(raw) : null; } catch (e) { cloudMemorySave = null; }
    return cloudMemorySave;
  }
  function cloudStoreSave(obj) {
    cloudMemorySave = obj;
    cloudSaveLoaded = true;
    try {
      if (obj) localStorage.setItem(CLOUD_SAVE_KEY, JSON.stringify(obj));
      else localStorage.removeItem(CLOUD_SAVE_KEY);
    } catch (e) { /* ignore */ }
  }
  function cloudCall(name, data) {
    const fn = String(name || '');
    const now = Date.now();
    const uid = cloudUidShort();
    const requestID = 'offline-cloud-' + now;
    dbg('wx.cloud.callFunction', fn);
    if (/loadGame/i.test(fn)) {
      const saved = cloudLoadSave();
      if (saved && saved.saveData !== undefined && saved.saveData !== null) {
        return { result: { success: true, found: true, saveData: saved.saveData, schemaVersion: saved.schemaVersion || 0, migrated: false, revision: saved.revision || ('offline-' + (saved.savedAt || now)), uidShort: uid, serverTime: now, protocol: 2 }, errMsg: 'cloud.callFunction:ok', requestID };
      }
      return { result: { success: true, found: false, uidShort: uid, serverTime: now, protocol: 2 }, errMsg: 'cloud.callFunction:ok', requestID };
    }
    if (/saveGame/i.test(fn)) {
      const d = (data && typeof data === 'object') ? data : {};
      const payload = d.saveData !== undefined ? d.saveData : d;
      const rev = 'offline-' + now;
      cloudStoreSave({ saveData: payload, schemaVersion: Number(d.schemaVersion || 0), revision: rev, savedAt: now });
      return { result: { success: true, backedUp: false, safeToOverwrite: true, protocol: 2, uidShort: uid, serverTime: now, revision: rev }, errMsg: 'cloud.callFunction:ok', requestID };
    }
    if (/resetSave/i.test(fn)) {
      cloudStoreSave(null);
      return { result: { success: true }, errMsg: 'cloud.callFunction:ok', requestID };
    }
    return { result: { success: true, data: {}, uidShort: uid, serverTime: now }, errMsg: 'cloud.callFunction:ok', requestID };
  }
  function cloudCallFunction(opts) {
    const o = opts || {};
    let res;
    try { res = cloudCall(o.name, o.data); } catch (e) {
      const err = { errMsg: 'cloud.callFunction:fail ' + (e && e.message ? e.message : e) };
      setTimeout(() => { try { o.fail && o.fail(err); } catch (x) {} try { o.complete && o.complete(err); } catch (x) {} }, 0);
      return Promise.reject(err);
    }
    setTimeout(() => {
      try { o.success && o.success(res); } catch (e) { console.error(e); }
      try { o.complete && o.complete(res); } catch (e) { /* ignore */ }
    }, 0);
    return Promise.resolve(res);
  }
  function CloudCtor(cfg) {
    this.config = cfg || {};
    this.callFunction = cloudCallFunction;
    this.callContainer = cloudCallFunction;
    this.CloudID = function (x) { return x; };
    this.CDN = function (x) { return x; };
    this.database = function () { return { collection: function () { return {}; } }; };
  }
  const cloudApi = {
    init(opts) { dbg('wx.cloud.init'); return { errMsg: 'cloud.init:ok' }; },
    Cloud: CloudCtor,
    callFunction: cloudCallFunction,
    callContainer: cloudCallFunction,
    CloudID(x) { return x; },
    CDN(x) { return x; },
    database() { return { collection() { return {}; } }; },
  };

  const wx = {
    env: { USER_DATA_PATH },
    cloud: cloudApi,
    // ---- 广告（全部去广告）----
    ...adApis,
    // ---- 系统 ----
    getSystemInfoSync: sysInfo,
    getSystemInfo(o) { settle(o, 'getSystemInfo', null, sysInfo()); },
    getWindowInfo: windowInfo, getWindowInfoSync: windowInfo, getDeviceInfo: deviceInfo, getAppBaseInfo: appBaseInfo, getSystemSetting() { return { bluetoothEnabled: false, locationEnabled: false, wifiEnabled: true, deviceOrientation: sysInfo().deviceOrientation }; },
    getAppAuthorizeSetting() { return { albumAuthorized: 'authorized', cameraAuthorized: 'authorized', locationAuthorized: 'authorized', microphoneAuthorized: 'authorized', notificationAuthorized: 'authorized' }; },
    getAccountInfoSync: acctInfo,
    getLaunchOptionsSync() { return clone(launchOpts); },
    getEnterOptionsSync() { return clone(launchOpts); },
    getSystemInfoAsync(o) { settle(o, 'getSystemInfoAsync', null, sysInfo()); },
    getMenuButtonBoundingClientRect() { const s = sysInfo(); return { width: 87, height: 32, top: 24, right: s.windowWidth - 10, bottom: 56, left: s.windowWidth - 97 }; },
    getBatteryInfoSync() { return { level: 100, isCharging: true }; },
    getBatteryInfo(o) { settle(o, 'getBatteryInfo', null, { level: 100, isCharging: true }); },
    getNetworkType(o) { settle(o, 'getNetworkType', null, { networkType: 'wifi', errMsg: 'getNetworkType:ok' }); },
    onNetworkStatusChange(f) { netHub.on('change', f); }, offNetworkStatusChange(f) { netHub.off('change', f); },
    onDeviceOrientationChange(f) { winHub.on('orientation', f); }, offDeviceOrientationChange(f) { winHub.off('orientation', f); },
    onWindowResize(f) { winHub.on('resize', f); }, offWindowResize(f) { winHub.off('resize', f); },
    onShow(f) { winHub.on('show', f); }, offShow(f) { winHub.off('show', f); },
    onHide(f) { winHub.on('hide', f); }, offHide(f) { winHub.off('hide', f); },
    onError(f) { hub.on('error', f); }, offError(f) { hub.off('error', f); },
    onAudioInterruptionBegin(f) { audioHub.on('hide', f); }, onAudioInterruptionEnd(f) { audioHub.on('show', f); },
    onMemoryWarning(f) { hub.on('memory', f); },
    onUnhandledRejection(f) {}, onThemeChange(f) {},
    onAppShow(f) {}, onAppHide(f) {},
    // ---- 触摸 / 键盘 ----
    onTouchStart(f) { hub.on('touchstart', f); }, offTouchStart(f) { hub.off('touchstart', f); },
    onTouchMove(f) { hub.on('touchmove', f); }, offTouchMove(f) { hub.off('touchmove', f); },
    onTouchEnd(f) { hub.on('touchend', f); }, offTouchEnd(f) { hub.off('touchend', f); },
    onTouchCancel(f) { hub.on('touchcancel', f); }, offTouchCancel(f) { hub.off('touchcancel', f); },
    onKeyDown(f) { keyHub.on('keydown', f); }, offKeyDown(f) { keyHub.off('keydown', f); },
    onKeyUp(f) { keyHub.on('keyup', f); }, offKeyUp(f) { keyHub.off('keyup', f); },
    onAccelerometerChange(f) { winHub.on('accel', f); }, offAccelerometerChange(f) { winHub.off('accel', f); },
    startAccelerometer(o) { winHub.emit('accel', { x: 0, y: 0, z: -1 }); settle(o, 'startAccelerometer', null, {}); },
    stopAccelerometer(o) { settle(o, 'stopAccelerometer', null, {}); },
    startDeviceMotionListening(o) { settle(o, 'startDeviceMotionListening', null, {}); }, stopDeviceMotionListening(o) { settle(o, 'stopDeviceMotionListening', null, {}); },
    onGyroscopeChange(f) {}, startGyroscope(o) { settle(o, 'startGyroscope', null, {}); }, stopGyroscope(o) { settle(o, 'stopGyroscope', null, {}); },
    // ---- 画布 / 图片 / 音频 / 视频 ----
    createCanvas, createImage,
    createScreenCanvas(w, h) { const c = NativeCreateElement('canvas'); if (w) c.width = w; if (h) c.height = h; return c; },
    createOffscreenCanvas(o) { const c = NativeCreateElement('canvas'); if (o && o.width) c.width = o.width; if (o && o.height) c.height = o.height; return c; },
    createWorker() { return { postMessage() {}, onMessage() {}, onError() {}, onProcessKilled() {}, terminate() {} }; },
    getPrivateFileSystemManager() { return fsManager; },
    createInnerAudioContext,
    createWebAudioContext() { return NativeAudioContext ? new NativeAudioContext() : null; },
    createVideo(o) {
      const opts = o || {};
      const v = NativeCreateElement('video');
      v.playsInline = true; v.webkitPlaysInline = true;
      v.style.position = 'absolute'; v.style.left = '0'; v.style.top = '0'; v.style.width = '100%'; v.style.height = '100%';
      v.style.display = 'none'; v.style.zIndex = '10';
      realStage().appendChild(v);
      const wrap = {
        _el: v,
        get src() { return v.src; }, set src(x) { v.src = resolveUrl(x); if (!x) v.style.display = 'none'; },
        get width() { return v.clientWidth; }, set width(x) { v.style.width = (typeof x === 'number' ? x + 'px' : x); },
        get height() { return v.clientHeight; }, set height(x) { v.style.height = (typeof x === 'number' ? x + 'px' : x); },
        get x() { return parseFloat(v.style.left) || 0; }, set x(val) { v.style.left = (Number(val) || 0) + 'px'; },
        get y() { return parseFloat(v.style.top) || 0; }, set y(val) { v.style.top = (Number(val) || 0) + 'px'; },
        get muted() { return v.muted; }, set muted(val) { v.muted = !!val; },
        get loop() { return v.loop; }, set loop(val) { v.loop = !!val; },
        get autoplay() { return v.autoplay; }, set autoplay(val) { v.autoplay = !!val; },
        get poster() { return v.poster; }, set poster(val) { v.poster = resolveUrl(val || ''); },
        get volume() { return v.volume; }, set volume(val) { try { v.volume = Math.max(0, Math.min(1, Number(val))); } catch (e) {} },
        play() { v.style.display = 'block'; const p = v.play(); if (p && p.catch) p.catch(() => {}); return p || Promise.resolve(); },
        pause() { v.pause(); }, stop() { try { v.pause(); v.currentTime = 0; } catch (e) {} },
        seek(t) { try { v.currentTime = Number(t) || 0; } catch (e) {} },
        requestFullScreen() { try { v.requestFullscreen && v.requestFullscreen(); } catch (e) {} },
        exitFullScreen() { try { document.exitFullscreen && document.exitFullscreen(); } catch (e) {} },
        showStatusBar() {}, hideStatusBar() {}, destroy() { try { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); } catch (e) {} },
        onPlay(f) { v.addEventListener('play', f); return wrap; }, offPlay(f) { v.removeEventListener('play', f); },
        onPause(f) { v.addEventListener('pause', f); return wrap; }, offPause(f) { v.removeEventListener('pause', f); },
        onEnded(f) { v.addEventListener('ended', f); return wrap; }, offEnded(f) { v.removeEventListener('ended', f); },
        onError(f) { v.addEventListener('error', f); return wrap; }, offError(f) { v.removeEventListener('error', f); },
        onTimeUpdate(f) { v.addEventListener('timeupdate', f); return wrap; }, offTimeUpdate(f) { v.removeEventListener('timeupdate', f); },
        onWaiting(f) { v.addEventListener('waiting', f); return wrap; }, onProgress(f) {},
        onLoadedData(f) { v.addEventListener('loadeddata', f); return wrap; },
        onLoadedMetadata(f) { v.addEventListener('loadedmetadata', f); return wrap; },
      };
      // Unity 等插件把 video.onplay 当方法调用（loadingVideo.onplay(cb)），其它游戏当属性赋值（video.onplay = cb）：
      // getter 恒返回“注册回调”的方法（因此永远可调用），setter 记录属性回调并由内部监听触发。
      const evtPairs = [['onplay', 'play'], ['onpause', 'pause'], ['onended', 'ended'], ['onerror', 'error'],
        ['ontimeupdate', 'timeupdate'], ['onloadeddata', 'loadeddata'], ['onloadedmetadata', 'loadedmetadata'], ['onwaiting', 'waiting']];
      for (const pair of evtPairs) {
        const prop = pair[0]; const evt = pair[1];
        let propFn = null;
        v.addEventListener(evt, function (ev) { if (typeof propFn === 'function') { try { propFn(ev); } catch (e) {} } });
        const method = function (f) { if (typeof f === 'function') v.addEventListener(evt, f); return wrap; };
        try { Object.defineProperty(wrap, prop, { configurable: true, get() { return method; }, set(f) { propFn = typeof f === 'function' ? f : null; } }); } catch (e) {}
      }
      if (opts.width != null) wrap.width = opts.width;
      if (opts.height != null) wrap.height = opts.height;
      if (opts.x != null) wrap.x = opts.x;
      if (opts.y != null) wrap.y = opts.y;
      if (opts.muted != null) wrap.muted = opts.muted;
      if (opts.loop != null) wrap.loop = opts.loop;
      if (opts.poster) wrap.poster = opts.poster;
      if (opts.src) wrap.src = opts.src;
      if (opts.autoplay) setTimeout(() => { try { wrap.play(); } catch (e) {} }, 0);
      return wrap;
    },
    loadFont(path) {
      try {
        const url = resolveUrl(path);
        const name = 'wxfont' + Math.floor(Math.random() * 1e9);
        const ff = new FontFace(name, 'url("' + url + '")');
        ff.load().then((f) => { document.fonts.add(f); }).catch(() => {});
        return name;
      } catch (e) { return ''; }
    },
    loadSubpackage: null, // 由 runtime.js 注入
    setPreferredFramesPerSecond(f) { wx.__fps = f; },
    triggerGC() {}, setKeepScreenOn(o) { settle(o, 'setKeepScreenOn', null, {}); },
    vibrateShort(o) { settle(o, 'vibrateShort', null, {}); }, vibrateLong(o) { settle(o, 'vibrateLong', null, {}); },
    // ---- 存储 ----
    setStorageSync(key, value) { storageSet(key, value); },
    getStorageSync(key) { return storageGet(key); },
    removeStorageSync(key) { storageRemove(key); },
    clearStorageSync() { storageClear(); },
    getStorageInfoSync() {
      const s = loadStorage(); const keys = Object.keys(s);
      let kb = 0; try { kb = Math.ceil(JSON.stringify(s).length / 1024); } catch (e) {}
      return { keys, currentSize: kb, limitSize: 10240 };
    },
    setStorage(o) { try { storageSet(o.key, o.data); settle(o, 'setStorage', null, {}); } catch (e) { settle(o, 'setStorage', String(e)); } },
    getStorage(o) {
      const s = loadStorage();
      if (!(String(o.key) in s)) settle(o, 'getStorage', 'data not found', {});
      else settle(o, 'getStorage', null, { data: clone(s[String(o.key)]) });
    },
    removeStorage(o) { storageRemove(o.key); settle(o, 'removeStorage', null, {}); },
    clearStorage(o) { storageClear(); settle(o, 'clearStorage', null, {}); },
    getStorageInfo(o) {
      const s = loadStorage(); const keys = Object.keys(s);
      settle(o, 'getStorageInfo', null, { keys, currentSize: Math.ceil(JSON.stringify(s).length / 1024), limitSize: 10240 });
    },
    // ---- 文件 ----
    getFileSystemManager() { return fsManager; },
    getSavedFileList(o) { fsManager.getSavedFileList(o); },
    removeSavedFile(o) { fsManager.removeSavedFile(o); },
    saveFile(o) { fsManager.saveFile(o); },
    getFileInfo(o) { fsManager.stat({ path: o.filePath, success: (r) => settle(o, 'getFileInfo', null, { size: r.stats.size, digest: '' }), fail: (e) => settle(o, 'getFileInfo', e) }); },
    getFileSystemManagerSync() { return fsManager; },
    // ---- 网络 ----
    request: wxRequest,
    downloadFile: wxDownloadFile,
    uploadFile(o) {
      const task = { abort() {}, onProgressUpdate() {}, offProgressUpdate() {}, onHeadersReceived() {}, offHeadersReceived() {} };
      setTimeout(() => settle(o, 'uploadFile', 'uploadFile:fail offline', {}), 0);
      return task;
    },
    connectSocket: wxConnectSocket,
    createTCPSocket() { return { connect() {}, write() {}, close() {}, onConnect(f) {}, onClose(f) {}, onError(f) {}, onMessage(f) {} }; },
    createUDPSocket() { return { bind() {}, send() {}, close() {}, onMessage(f) {}, onError(f) {} }; },
    // ---- 界面 / 交互 ----
    showToast: showToastLike('toast'),
    showLoading: showToastLike('loading'),
    hideLoading(o) { settle(o, 'hideLoading', null, {}); },
    hideToast(o) { settle(o, 'hideToast', null, {}); },
    showModal,
    showActionSheet,
    showShareMenu(o) { settle(o, 'showShareMenu', null, {}); },
    hideShareMenu(o) { settle(o, 'hideShareMenu', null, {}); },
    updateShareMenu(o) { settle(o, 'updateShareMenu', null, {}); },
    onShareAppMessage(f) { wx.__shareHandler = f; },
    offShareAppMessage() { wx.__shareHandler = null; },
    shareAppMessage(o) { console.log('[wxgame share]', (o && o.title) || ''); settle(o, 'shareAppMessage', null, {}); },
    onShareTimeline(f) {}, shareTimeline(o) { settle(o, 'shareTimeline', null, {}); },
    getShareInfo(o) { settle(o, 'getShareInfo', 'getShareInfo:fail offline', {}); },
    navigateToMiniProgram(o) { console.warn('[wxgame] 忽略跳转其它小游戏', o && o.appId); settle(o, 'navigateToMiniProgram', null, {}); },
    navigateBackMiniProgram(o) { settle(o, 'navigateBackMiniProgram', null, {}); },
    exitMiniProgram(o) { settle(o, 'exitMiniProgram', null, {}); },
    restartMiniProgram(o) { try { location.reload(); } catch (e) {} },
    openUrl(o) { console.log('[wxgame openUrl]', o && o.url); settle(o, 'openUrl', null, {}); },
    openSetting(o) { settle(o, 'openSetting', null, { authSetting: {} }); },
    authorize(o) { settle(o, 'authorize', null, {}); },
    getSetting(o) { settle(o, 'getSetting', null, { authSetting: { 'scope.userInfo': true, 'scope.userLocation': true, 'scope.writePhotosAlbum': true, 'scope.record': true, 'scope.camera': true } }); },
    login: wxLogin, checkSession(o) { settle(o, 'checkSession', null, {}); },
    getUserInfo: getUserProfile, getUserProfile,
    createUserInfoButton() { return { show() {}, hide() {}, destroy() {}, onTap() {}, offTap() {} }; },
    createGameClubButton() { return { show() {}, hide() {}, destroy() {}, onTap() {}, offTap() {} }; },
    createFeedbackButton() { return { show() {}, hide() {}, destroy() {}, onTap() {}, offTap() {} }; },
    chooseImage: emptyFileList, chooseMedia: emptyFileList, chooseVideo: emptyFileList,
    saveImageToPhotosAlbum(o) { settle(o, 'saveImageToPhotosAlbum', 'saveImageToPhotosAlbum:fail cancel', {}); },
    saveVideoToPhotosAlbum(o) { settle(o, 'saveVideoToPhotosAlbum', 'saveVideoToPhotosAlbum:fail cancel', {}); },
    previewImage(o) { settle(o, 'previewImage', null, {}); },
    showKeyboard(o) { settle(o, 'showKeyboard', null, {}); }, hideKeyboard(o) { settle(o, 'hideKeyboard', null, {}); }, updateKeyboard(o) { settle(o, 'updateKeyboard', null, {}); },
    onKeyboardInput(f) { keyHub.on('kbinput', f); }, onKeyboardConfirm(f) { keyHub.on('kbconfirm', f); }, onKeyboardComplete(f) { keyHub.on('kbcomplete', f); },
    offKeyboardInput(f) { keyHub.off('kbinput', f); }, offKeyboardConfirm(f) { keyHub.off('kbconfirm', f); }, offKeyboardComplete(f) { keyHub.off('kbcomplete', f); },
    getUpdateManager() { return updateManager; },
    getPerformance() {
      const p = W.performance || {};
      return {
        now: () => p.now(),
        getEntries: () => (p.getEntries ? p.getEntries() : []),
        getEntriesByType: (t) => (p.getEntriesByType ? p.getEntriesByType(t) : []),
        getEntriesByName: (n, t) => (p.getEntriesByName ? p.getEntriesByName(n, t) : []),
        mark() {}, measure() {}, clearMarks() {}, clearMeasures() {},
      };
    },
    // WASM 分包（wasmcode1/wasmcode2）同步信号：子包已在本地同步编译好，wait 无需阻塞
    createSignal() { return { wait() {}, notify() {} }; },
    getOpenDataContext() { return openDataContext; },
    getSharedCanvas() { return openDataContext.canvas; },
    onMessage(f) {}, getFriendCloudStorage(o) { settle(o, 'getFriendCloudStorage', null, { data: [] }); },
    getUserCloudStorage(o) { settle(o, 'getUserCloudStorage', null, { KVDataList: [] }); },
    setUserCloudStorage(o) { settle(o, 'setUserCloudStorage', null, {}); },
    getGroupCloudStorage(o) { settle(o, 'getGroupCloudStorage', null, { data: [] }); },
    removeUserCloudStorage(o) { settle(o, 'removeUserCloudStorage', null, {}); },
    reportGameEvent() {}, reportEvent() {}, reportMonitor() {},
    getRealtimeLogManager() { return { info() {}, warn() {}, error() {}, setFilterMsg() {}, addFilterMsg() {}, in() { return this; } }; },
    getLogManager() { return { log() {}, info() {}, warn() {}, error() {}, debug() {} }; },
    setClipboardData(o) { try { navigator.clipboard && navigator.clipboard.writeText(o.data || '').catch(noop); } catch (e) {} settle(o, 'setClipboardData', null, {}); },
    getClipboardData(o) { settle(o, 'getClipboardData', null, { data: '' }); },
    setScreenBrightness(o) { settle(o, 'setScreenBrightness', null, {}); }, getScreenBrightness(o) { settle(o, 'getScreenBrightness', null, { value: 80 }); },
    setKeepScreenOnSync() {},
    addCard(o) { settle(o, 'addCard', null, {}); },
    checkIsSupportSoterAuthentication() {}, checkIsSoterEnrolledInDevice() {},
    requestMidasPayment(o) { settle(o, 'requestMidasPayment', 'requestMidasPayment:fail offline', {}); },
    requestVirtualPayment(o) { settle(o, 'requestVirtualPayment', 'requestVirtualPayment:fail offline', {}); },
    createRewardedVideoAd: adApis.createRewardedVideoAd,
    reportUserBehaviorBranchAnalytics() {},
    // 未列出的 API：统一给出安全的空实现（返回 Promise，带 success 回调时异步成功）
    __fallback(name) {
      return function (opts) {
        console.warn('[wxgame] 未实现的 wx API 已忽略：' + name);
        if (opts && typeof opts === 'object') return settle(opts, name, null, {});
        return Promise.resolve({ errMsg: name + ':ok' });
      };
    },
  };

  // 明确不支持的扩展能力：必须保持 undefined，否则插件/游戏的能力探测（wx.xxx ? ... : ...）会误判为支持
  const WX_ABSENT = new Set([
    'getGameAudits', 'getGameLogManager', 'getGamePerformance', 'getPowerModeManager', 'getDirectAdStatusSync',
    'createGameClub', 'createGameTimeLine', 'createPopupActivity', 'createPrivacy', 'createGameRewarded',
    'createGameLivePlatform', 'getRankManager', 'createAccountTransfer', 'createShortDrama', 'onGameAuditStateChange',
  ]);
  // 用 Proxy 兜底未实现的 API；但不要干扰 Promise / 特殊属性探测
  const wxProxy = new Proxy(wx, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== 'string') return undefined;
      if (prop === 'then' || prop === 'toJSON' || prop === 'inspect' || prop === 'constructor' || prop === '__esModule' || prop[0] === '_') return undefined;
      if (WX_ABSENT.has(prop)) return undefined;
      if (/^(on|off)[A-Z]/.test(prop)) return noop;
      if (/^create/.test(prop)) return function () { const o = {}; return o; };
      const fn = target.__fallback(prop);
      try { target[prop] = fn; } catch (e) {}
      return fn;
    },
  });
  try { Object.defineProperty(wx, 'then', { value: undefined }); } catch (e) {}
  W.wx = wxProxy;

  // ---------------------------------------------------------------------------
  // 离线假后端：上报 / 统计 / 登录 / 配置类外网接口改走本地 /wxmock 立即应答
  // （保留原请求方法、请求体与响应格式，避免加载阶段被外网请求拖慢或报错）
  // ---------------------------------------------------------------------------
  const MOCK_HOST_RE = /(^|\.)(datanexus\.qq\.com|gravity-engine\.com|flysheep\.com|tencentscf\.com|cdp\.cloud\.unity\.cn|umeng\.com|growingio\.com|thinkingdata\.cn|gameanalytics\.com|appsflyer\.com|adjust\.com)$/i;
  const ASSET_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|mp3|wav|ogg|m4a|aac|mp4|webm|bundle|bin|br|wasm|zip|ttf|otf|woff2?|atlas|plist|skel|dat|unityweb|js|css|html?)$/i;
  // 各小游戏登录 / 账号 / 存档接口的路径级拦截（只拦 API 路径，不拦同域或静态 CDN 的资源文件）
  const GAME_MOCK_RES = [
    /^https?:\/\/gamesapi2\.aslk2018\.com\/v2\//i,
    /^https?:\/\/wxapp\.sp888\.net\/bricks\//i,
    /^https?:\/\/cat-match\.easygame2021\.com\/sheep\//i,
    /^https?:\/\/shu\.easygame2021\.com\//i,
    /^https?:\/\/satisminigame\.dishudong\.cc\/v1\//i,
    /^https?:\/\/data\.satisminigame\.dishudong\.cc\//i,
    /^https?:\/\/prod-zhuadae\.lanfeitech\.com\/api\//i,
    /^https?:\/\/receiver-kta\.lanfeitech\.com\/sync/i,
    /^https?:\/\/(?:beta-)?game-account\.easygame2021\.com\/user\//i,
    /^https?:\/\/[a-z-]*screw-puzzle[a-z-]*\.easygame2021\.com\/sheep\//i,
    /^https?:\/\/[a-z-]*screw-puzzle[a-z-]*\.easygame2021\.com\/cps\b/i,
    /^https?:\/\/[^/]+\/maps\/fnlocalmap[^/]*\.map(?:[?#]|$)/i,
  ];
  function isMockableUrl(raw) {
    let u;
    try { u = new URL(String(raw), location.href); } catch (e) { return false; }
    const host = u.hostname.toLowerCase();
    if (!host || host === location.hostname || host === '127.0.0.1' || host === 'localhost') return false;
    if (MOCK_HOST_RE.test(host)) return true;
    for (const re of GAME_MOCK_RES) { if (re.test(u.href)) return !ASSET_EXT_RE.test(u.pathname); }
    // 常见接口子域（api. / report. / log. 等）：只拦接口调用，不拦静态资源
    if (/^(api|report|report-api|log|logs|analytics|stat|stats|track|tracker|monitor|metrics|sdk|gateway|passport|login|user|account|pay|service)\./i.test(host)) {
      return !ASSET_EXT_RE.test(u.pathname);
    }
    return false;
  }
  function mockUrlFor(raw) {
    try {
      return '/wxmock?url=' + encodeURIComponent(new URL(String(raw), location.href).href);
    } catch (e) { return raw; }
  }
  try {
    const origXhrOpen = NativeXHR.prototype.open;
    NativeXHR.prototype.open = function (method, url) {
      let target = url;
      try { if (isMockableUrl(target)) target = mockUrlFor(target); } catch (e) { /* ignore */ }
      if (arguments.length > 2) return origXhrOpen.apply(this, [method, target, arguments[2], arguments[3], arguments[4]]);
      return origXhrOpen.call(this, method, target);
    };
  } catch (e) { /* ignore */ }
  if (NativeFetch) {
    // 用原生的 fetch 发出去（input 可能是字符串 / URL / Request），只把命中假后端的 URL 改写成 /wxmock
    W.fetch = function (input, init) {
      let target = input;
      try {
        const raw = typeof input === 'string' ? input : (input && input.url) || '';
        if (raw && isMockableUrl(raw)) target = mockUrlFor(raw);
      } catch (e) { /* ignore */ }
      return NativeFetch(target, init);
    };
  }

  // ---------------------------------------------------------------------------
  // WXWebAssembly：Unity 等引擎插件通过它加载 wasm（wasmcode/*.wasm.br）
  // 服务端对 .br 文件返回 Content-Encoding: br，fetch 拿到的是解压后的 wasm 字节
  // ---------------------------------------------------------------------------
  const RealWA = W.WebAssembly;
  function wasmRelPath(p) {
    let s = String(p || '').trim();
    if (!s) return '';
    if (/^wxfile:/i.test(s)) return pkgRelFor(normPath(s));
    if (/^https?:/i.test(s)) return '';
    return s.replace(/^\/+/, '').replace(/^\.\//, '');
  }
  function wasmUrlCandidates(p) {
    const s = String(p || '').trim();
    const out = [];
    if (/^https?:/i.test(s)) { out.push(s); return out; }
    const id = String(CFG.root || '').replace(/^\/wxgame\//, '');
    const enc = (rel) => rel.split('/').map(encodeURIComponent).join('/');
    if (/^wxfile:/i.test(s)) {
      const rel = pkgRelFor(normPath(s));
      if (rel) {
        out.push('/wxgame-usr/' + encodeURIComponent(id) + '/' + enc(rel));
        out.push(GAME_ROOT + '/' + enc(rel));
      }
      return out;
    }
    const rel = s.replace(/^\/+/, '').replace(/^\.\//, '');
    if (rel) {
      out.push(GAME_ROOT + '/' + enc(rel));
      out.push('/wxgame-usr/' + encodeURIComponent(id) + '/' + enc(rel));
      out.push('/wxgame-usr/' + encodeURIComponent(id) + '/' + encodeURIComponent('__GAME_FILE_CACHE') + '/' + enc(rel));
    }
    return out;
  }
  function looksLikeWasm(bytes) {
    return !!bytes && bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;
  }
  async function wxWasmBytes(p) {
    let lastErr = null;
    const cands = wasmUrlCandidates(p);
    for (const u of cands) {
      try {
        const resp = await fetch(u, { credentials: 'omit' });
        if (!resp.ok) { lastErr = new Error('WXWebAssembly: HTTP ' + resp.status + ' ' + u); continue; }
        const buf = await resp.arrayBuffer();
        let bytes = new Uint8Array(buf);
        if (looksLikeWasm(bytes)) return bytes;
        // 少数环境不会自动解码 br，再尝试一次 DecompressionStream
        if (typeof W.DecompressionStream === 'function') {
          try {
            const stream = new W.Blob([buf]).stream().pipeThrough(new W.DecompressionStream('br'));
            const dec = new Uint8Array(await new W.Response(stream).arrayBuffer());
            if (looksLikeWasm(dec)) return dec;
          } catch (e) { /* ignore */ }
        }
        lastErr = new Error('WXWebAssembly: 不是有效的 wasm 文件 ' + u);
      } catch (e) { lastErr = e; }
    }
    // 兜底：同步从包 / usr base64 读取
    try {
      const rel = wasmRelPath(p);
      if (rel) {
        let bytes = pkgHas(UDIR + '/' + rel) ? fetchPackageSync(rel) : null;
        if (!bytes && usrHas(UDIR + '/' + rel)) bytes = fetchUsrSync(rel);
        if (bytes && looksLikeWasm(bytes)) return bytes;
      }
    } catch (e) { /* ignore */ }
    throw lastErr || new Error('WXWebAssembly: 无法加载 ' + p);
  }
  // 代码分包（wasmcode1/wasmcode2）预编译缓存：
  // 主线程不允许同步编译 >8MB 的 wasm，所以在启动后后台 fetch + WebAssembly.compile，
  // 游戏首次触发缺失函数时直接用已编译 Module 同步 new Instance（瞬间完成，保证 signal.wait() 前函数表就绪）
  const subWasmCache = new Map(); // rel -> { state, module, promise }
  function subWasmRelOf(p) {
    const s = String(p || '').trim().replace(/^\.?\/+/, '');
    const m = /^(wasmcode[12]\/[^?#]+)/i.exec(s);
    return m ? m[1] : '';
  }
  function loadSubWasmModule(rel) {
    if (subWasmCache.has(rel)) return subWasmCache.get(rel);
    const entry = { state: 'pending', module: null, promise: null };
    subWasmCache.set(rel, entry);
    const url = GAME_ROOT + '/' + rel.split('/').map(encodeURIComponent).join('/');
    entry.promise = (async () => {
      let lastErr = null;
      try {
        const resp = await fetch(url, { credentials: 'omit' });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        let bytes = new Uint8Array(await resp.arrayBuffer());
        if (!looksLikeWasm(bytes) && typeof W.DecompressionStream === 'function') {
          try {
            const stream = new W.Blob([bytes]).stream().pipeThrough(new W.DecompressionStream('br'));
            const dec = new Uint8Array(await new W.Response(stream).arrayBuffer());
            if (looksLikeWasm(dec)) bytes = dec;
          } catch (e) { /* ignore */ }
        }
        if (!looksLikeWasm(bytes)) throw new Error('不是有效的 wasm 文件');
        const mod = await RealWA.compile(bytes);
        entry.module = mod;
        entry.state = 'ok';
        if (CFG.debug) dbg('precompiled subwasm', rel, bytes.length);
        return mod;
      } catch (e) {
        lastErr = e;
        entry.state = 'fail';
        throw lastErr;
      }
    })();
    entry.promise.catch(() => {});
    return entry;
  }
  function precompileSubWasms(list) {
    if (!Array.isArray(list)) return;
    list.forEach((rel) => { if (typeof rel === 'string' && /^wasmcode[12]\//i.test(rel)) loadSubWasmModule(rel); });
  }
  // 同步 thenable：让 .then(fn) 立即执行，供代码分包（wasm-split）在 wait() 前同步完成实例化
  function syncThenable(value, err) {
    let state = err ? -1 : 1;
    let val = err || value;
    const make = () => ({
      then(onF, onR) {
        if (state === 1) {
          if (typeof onF === 'function') {
            try { return syncThenable(onF(val)); } catch (e) { return syncThenable(null, e); }
          }
          return make();
        }
        if (typeof onR === 'function') {
          try { return syncThenable(onR(val)); } catch (e) { return syncThenable(null, e); }
        }
        return make();
      },
      catch(onR) { return this.then(null, onR); },
      finally(fn) { try { if (typeof fn === 'function') fn(); } catch (e) {} return make(); },
    });
    return make();
  }
  function isSubWasmPath(p) {
    return /^wasmcode[12]\//i.test(String(p || '').replace(/^\.?\/+/, ''));
  }
  // 同步取已编译子 wasm Module：优先复用异步预编译结果，未就绪则用服务端同步 brotli 解压 + 同步编译。
  // 配合主进程 WebAssemblyUnlimitedSyncCompilation 开关，>8MB 子 wasm 也能在主线程同步实例化。
  function subWasmModuleSync(rel) {
    const entry = subWasmCache.get(rel);
    if (entry && entry.state === 'ok' && entry.module) return entry.module;
    try {
      let bytes = fetchBrDecompSync(rel);
      if (!bytes || !looksLikeWasm(bytes)) {
        const raw = fetchRawSync(GAME_ROOT + '/' + rel.split('/').map(encodeURIComponent).join('/'));
        if (raw && looksLikeWasm(raw)) bytes = raw;
      }
      if (!bytes || !looksLikeWasm(bytes)) return null;
      const mod = new RealWA.Module(bytes);
      subWasmCache.set(rel, { state: 'ok', module: mod, promise: Promise.resolve(mod) });
      if (CFG.debug) dbg('sync compiled subwasm', rel, bytes.length);
      return mod;
    } catch (e) {
      if (CFG.debug) dbg('subWasmModuleSync failed', rel, e && e.message);
      return null;
    }
  }
  function wxInstantiateSync(p, imports) {
    const rel = subWasmRelOf(p);
    if (!rel) return null;
    const mod = subWasmModuleSync(rel);
    if (mod) {
      try {
        const instance = new RealWA.Instance(mod, imports);
        if (CFG.debug) dbg('WXWebAssembly sync instantiate OK', rel);
        return syncThenable({ module: mod, instance });
      } catch (e) {
        if (CFG.debug) dbg('WXWebAssembly sync instantiate failed', rel, e && e.message);
      }
    }
    const entry = loadSubWasmModule(rel);
    if (entry.state === 'pending' && entry.promise) {
      return entry.promise.then((m) => ({ module: m, instance: new RealWA.Instance(m, imports) }));
    }
    return null;
  }
  function wxInstantiate(wasmOrPath, imports, opts) {
    const isBytes = wasmOrPath && (wasmOrPath instanceof ArrayBuffer || ArrayBuffer.isView(wasmOrPath));
    if (isBytes) return RealWA.instantiate(wasmOrPath, imports);
    if (isSubWasmPath(wasmOrPath)) {
      const r = wxInstantiateSync(wasmOrPath, imports);
      if (r) return r;
    }
    return wxWasmBytes(wasmOrPath).then((bytes) => RealWA.instantiate(bytes, imports));
  }
  async function wxInstantiateStreaming(source, imports, opts) {
    try {
      let resp = source;
      if (typeof source === 'string') {
        const bytes = await wxWasmBytes(source);
        return RealWA.instantiate(bytes, imports);
      }
      if (resp && typeof resp.then === 'function') resp = await resp;
      if (resp && typeof resp.arrayBuffer === 'function') {
        const bytes = new Uint8Array(await resp.arrayBuffer());
        if (looksLikeWasm(bytes)) return RealWA.instantiate(bytes, imports);
      }
    } catch (e) { /* fall through to native streaming */ }
    return RealWA.instantiateStreaming(source, imports);
  }
  function wxCompile(wasmOrPath) {
    const isBytes = wasmOrPath && (wasmOrPath instanceof ArrayBuffer || ArrayBuffer.isView(wasmOrPath));
    if (isBytes) return RealWA.compile(wasmOrPath);
    return wxWasmBytes(wasmOrPath).then((bytes) => RealWA.compile(bytes));
  }
  async function wxCompileStreaming(source) {
    if (typeof source === 'string') return RealWA.compile(await wxWasmBytes(source));
    return RealWA.compileStreaming(source);
  }
  let WXWebAssembly = null;
  if (RealWA) {
    WXWebAssembly = {
      instantiate: wxInstantiate,
      instantiateStreaming: wxInstantiateStreaming,
      compile: wxCompile,
      compileStreaming: wxCompileStreaming,
    };
    try {
      for (const k of Reflect.ownKeys(RealWA)) {
        if (k in WXWebAssembly) continue;
        try { Object.defineProperty(WXWebAssembly, k, Object.getOwnPropertyDescriptor(RealWA, k)); } catch (e) { try { WXWebAssembly[k] = RealWA[k]; } catch (x) {} }
      }
      // 兼容微信 WXWebAssembly.Instance 直接传路径字符串（如 new WXWebAssembly.Instance('wasmcode1/xx.br', imports)）
      const NativeInstance = RealWA.Instance;
      const WXInstance = function (modOrPath, imports) {
        if (typeof modOrPath === 'string') {
          const rel = subWasmRelOf(modOrPath);
          const mod = rel ? subWasmModuleSync(rel) : null;
          if (mod) return new NativeInstance(mod, imports);
        }
        return new NativeInstance(modOrPath, imports);
      };
      WXInstance.prototype = NativeInstance.prototype;
      WXWebAssembly.Instance = WXInstance;
      WXWebAssembly.__native = RealWA;
    } catch (e) { /* ignore */ }
    W.WXWebAssembly = WXWebAssembly;
  }
  // 引擎插件与游戏通过 GameGlobal.WXWASMSDK 交互（多数由游戏包内的 unity-sdk 覆盖赋值），先放一份安全占位
  if (!W.WXWASMSDK || typeof W.WXWASMSDK !== 'object') {
    W.WXWASMSDK = {
      WXUncaughtException() {}, WXLaunchOperaBridgeToC() {},
      WXLogManagerDebug() {}, WXLogManagerInfo() {}, WXLogManagerWarn() {}, WXLogManagerError() {},
    };
  }
  if (!W.__wxgame_no_global_canvas) { /* 保持真实 document/window，适配器会自行接管 */ }

  // 统一错误上报：让游戏 onError 能收到真正的异常
  W.addEventListener('error', (e) => {
    if (CFG.debug) dbg('window error', e.message || '', (e.error && e.error.stack) || '');
    hub.emit('error', { message: e.message || String(e.error || ''), stack: (e.error && e.error.stack) || '' });
  });
  W.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    if (CFG.debug) dbg('unhandledrejection', (r && r.stack) || String(r));
    if (r && r.errMsg && /request:fail/.test(r.errMsg)) return;
    hub.emit('error', { message: (r && r.message) || String(r), stack: (r && r.stack) || '' });
  });

  bindInput();
  bindKeyJoystick();
  // 启动后立刻在后台预取大资源（数据包 / wasm），赶在插件同步 readFileSync 前就绪
  prefetchUsrLarge();
  // 代码分包 wasm 提前异步编译，等游戏首次用到时同步实例化
  precompileSubWasms(CFG.precompile);

  // 供 runtime.js 使用
  W.__WXGAME_SHIM__ = { resolveUrl, hub, settle, sysInfo };
  // 提前初始化 fs 与物理尺寸
  W.__wxgame_log('wx shim ready', APPID, GAME_ROOT);
})();
