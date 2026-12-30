/*
 * FlashNest 微信小游戏运行时：define / require / requirePlugin / loadSubpackage 加载器
 * 与微信小游戏基础库的模块机制保持一致（define(路径, 工厂函数) + CommonJS require）。
 */
(function () {
  'use strict';

  const W = window;
  // 适配器启动后会接管 window.document（替换 createElement / head 等），这里先保存真实节点的引用
  const nativeCreateElement = document.createElement.bind(document);
  const headEl = document.head || document.documentElement;
  const CFG = W.__WXGAME__ || {};
  const ROOT = String(CFG.root || '').replace(/\/+$/, '');
  const modules = new Map(); // id -> { factory, deps }
  const cache = new Map(); // id -> module
  const subpackageByRoot = {};
  let config = { subPackages: [], gamePlugins: {} };

  function logErr() {
    try { console.error.apply(console, ['[wxgame]'].concat(Array.prototype.slice.call(arguments))); } catch (e) { /* ignore */ }
  }

  function normalize(id) {
    const parts = String(id || '').replace(/\\/g, '/').replace(/^\/+/, '').split('/');
    const out = [];
    for (const seg of parts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { if (out.length) out.pop(); continue; }
      out.push(seg);
    }
    return out.join('/');
  }
  function dirname(id) {
    const i = String(id || '').lastIndexOf('/');
    return i < 0 ? '' : String(id).slice(0, i);
  }
  function stripJs(id) { return String(id).replace(/\.js$/i, ''); }

  function subpackageFor(id) {
    // 找到 id 所属分包（按 root 前缀，长前缀优先）
    let best = null;
    for (const sp of config.subPackages || []) {
      const root = normalize(sp.root || '');
      if (!root) continue;
      if (id === root + '/game.js' || id.indexOf(root + '/') === 0) {
        if (!best || root.length > best.length) best = root;
      }
    }
    return best;
  }

  function findRegistered(id) {
    if (modules.has(id)) return id;
    if (modules.has(id + '.js')) return id + '.js';
    // 兼容 define 里带 "./" 前缀或目录 index
    if (modules.has(id + '/index.js')) return id + '/index.js';
    return '';
  }

  function loadScriptByText(code, label) {
    const s = nativeCreateElement('script');
    s.textContent = code + '\n//# sourceURL=' + location.origin + ROOT + '/' + label;
    headEl.appendChild(s);
    s.remove();
  }

  // 适配器接管 window.XMLHttpRequest 之前先留一个原生引用，之后同步读取本地文件只能靠它
  const NativeXHR = W.XMLHttpRequest;
  function fetchSync(url) {
    try {
      const xhr = new NativeXHR();
      xhr.open('GET', url, false);
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) return xhr.responseText;
    } catch (e) { /* 读取失败按缺失处理 */ }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 缺分包自动补齐：本地服务会从「电脑微信缓存」里把新出现的分包 .wxapkg 解包进已安装游戏。
  // 这样用户只要先在电脑微信里打开一次这个游戏（让它把分包下下来），回到 FlashNest 重进这一关就行，
  // 不需要重新添加游戏，也不需要扫码登录。
  // ---------------------------------------------------------------------------
  const ensureTried = new Map(); // name -> 上次尝试时间
  function ensureSubpackageFromCache(name) {
    const want = String(name || '').trim();
    const appid = ((W.__WXGAME__ && W.__WXGAME__.id) || '').trim();
    if (!want || !appid) return false;
    const last = ensureTried.get(want) || 0;
    if (Date.now() - last < 3000) return false;
    ensureTried.set(want, Date.now());
    try {
      const xhr = new NativeXHR();
      xhr.open('GET', '/wxgame-ensure-subpackage/' + encodeURIComponent(appid) + '?name=' + encodeURIComponent(want), false);
      xhr.send(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const out = JSON.parse(xhr.responseText || '{}');
        if (out && out.ok) {
          if (CFG.debug) console.log('[wxgame] 已从本机微信缓存补齐分包', want, out.root || '');
          return true;
        }
      }
    } catch (e) { /* 读不到按未补齐处理 */ }
    return false;
  }

  /** 按需同步加载分包入口文件（WeChat 的 require 可以跨分包直接 require） */
  function ensureModuleFromServer(id) {
    if (findRegistered(id)) return true;
    const candidates = [id, id + '.js'];
    const tryLoad = () => {
      for (const c of candidates) {
        const code = fetchSync(ROOT + '/' + c);
        if (code !== null) {
          try { loadScriptByText(code, c); } catch (e) { logErr('eval module failed', c, e); }
          if (findRegistered(id)) return true;
        }
      }
      return false;
    };
    if (tryLoad()) return true;
    // 模块在某个还没下载到本地的分包里：先请主进程从微信缓存补齐，再试一次
    const sp = subpackageFor(id);
    if (sp) {
      let spName = sp;
      for (const item of config.subPackages || []) {
        if (normalize(item.root || '') === sp) { spName = item.name || sp; break; }
      }
      if (ensureSubpackageFromCache(spName) && tryLoad()) return true;
    }
    return false;
  }

  function resolveId(fromId, request) {
    const req = String(request || '').replace(/\\/g, '/');
    const from = fromId || '';
    let base;
    if (req.charAt(0) === '/') base = normalize(req);
    else if (req.charAt(0) === '.') base = normalize(dirname(from) + '/' + req);
    else base = normalize(req);
    const candidates = [base];
    // 非相对路径：插件包内部（__plugin__/<provider>/...）按包里绝对路径解析（其 define 的 id 都带 __plugin__/<provider>/ 前缀）
    if (req.charAt(0) !== '.' && req.charAt(0) !== '/' && from) {
      const pm = /^(__plugin__\/[^/]+)\//.exec(from);
      if (pm) candidates.unshift(pm[1] + '/' + base);
      // 如果当前模块在分包里，优先尝试分包内同名模块（Cocos 构建产物会这样写）
      const sp = subpackageFor(from);
      if (sp) candidates.push(normalize(sp + '/' + req));
    }
    for (const cand of candidates) {
      const hit = findRegistered(cand);
      if (hit) return hit;
    }
    // 还没注册：尝试从本地服务同步加载（分包入口文件等）
    for (const cand of candidates) {
      if (ensureModuleFromServer(cand)) { const hit = findRegistered(cand); if (hit) return hit; }
    }
    // 最后兜底：按文件名在所有已注册模块里找唯一匹配（个别构建的路径写法差异）
    const tail = '/' + stripJs(base).split('/').slice(-2).join('/');
    let match = '';
    for (const key of modules.keys()) {
      if (stripJs(key).endsWith(tail)) { if (match) return ''; match = key; }
    }
    return match;
  }

  let runCount = 0;
  function runModule(id) {
    if (cache.has(id)) return cache.get(id).exports;
    const def = modules.get(id);
    if (CFG.debug && runCount++ < 400 && !/^@babel\/runtime/.test(id) && id.indexOf('__plugin__/wxbd') !== 0) console.log('[wxgame] run', id);
    if (!def) throw new Error("Cannot find module '" + id + "'");
    const mod = { id, exports: {}, loaded: false };
    cache.set(id, mod);
    const localRequire = function (request) { return requireFrom(id, request); };
    try {
      if (def.deps && def.deps.length) {
        // define(path, deps, factory) 形式（AMD 风格，极少见）
        const args = def.deps.map((d) => (d === 'require' ? localRequire : d === 'module' ? mod : d === 'exports' ? mod.exports : localRequire(d)));
        def.factory.apply(mod.exports, args);
      } else {
        def.factory.call(mod.exports, localRequire, mod, mod.exports);
      }
      mod.loaded = true;
    } catch (e) {
      cache.delete(id);
      logErr('module error in ' + id + ':', e && e.stack ? e.stack : e);
      throw e;
    }
    return mod.exports;
  }

  function requireFrom(fromId, request) {
    const req = String(request || '');
    // 插件别名支持：require('cocos') / requirePlugin('cocos')
    if (config.gamePlugins && config.gamePlugins[req] && !findRegistered(normalize(req))) return requirePlugin(req);
    const id = resolveId(fromId, req);
    if (!id) throw new Error("Cannot find module '" + req + "' from '" + fromId + "'");
    return runModule(id);
  }

  let defineCount = 0;
  function define(path, deps, factory) {
    if (typeof deps === 'function') { factory = deps; deps = null; }
    const id = normalize(path);
    modules.set(id, { factory, deps });
    if (CFG.debug && defineCount++ < 12) console.log('[wxgame] define', id);
  }

  // 全局（入口文件 / 分包入口文件顶层）require：相对游戏根目录
  W.define = define;
  W.require = function (request) { return requireFrom('', request); };
  W.module = { exports: {} }; // 个别老包会访问全局 module
  W.exports = W.module.exports;

  const pluginLoaded = new Set();
  const pluginStates = {}; // provider -> 'pending' | 'ok' | 'failed'
  function makePluginEnv(options) {
    const ce = Object.assign({}, (options && options.customEnv) || {});
    if (!ce.wx) ce.wx = W.wx;
    if (!ce.canvas) ce.canvas = W.canvas || (W.GameGlobal && W.GameGlobal.canvas) || document.getElementById('wx-canvas');
    if (!ce.document) ce.document = (W.GameGlobal && W.GameGlobal.document) || document;
    if (!ce.events) {
      ce.events = (W.GameGlobal && W.GameGlobal.events) || {
        on() {}, off() {}, emit() {}, trigger() {}, addEventListener() {}, removeEventListener() {},
      };
    }
    return {
      instanceId: 'flashnest-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36),
      customEnv: ce,
      // 插件里的上报 / 联网请求：离线运行时直接按成功空结果回调（协议是回调式：req.success({ rawData })）。
      // 注意必须真正回调 success，否则插件拉 patch/特性开关会一直等到 10 秒超时才继续启动。
      gameTransfer(req) {
        const p = String((req && req.req_path) || '');
        let payload = { errcode: 0, errmsg: 'ok' };
        if (p === 'unity.queryfeatureflags') {
          payload = { errcode: 0, errmsg: 'ok', feature_list: [] };
        } else if (p === 'gamewxagwasmsplit_getwasmpatch') {
          // 没有远端 patch：插件拿到空 buffer 后立即跳过 patch 编译
          payload = {
            errcode: 0, errmsg: 'ok', use_patch: true, buffer: '', create_time: 0,
            redir_mod_index_list: [], patch_func_index_list: [],
          };
        }
        try {
          if (req && typeof req.success === 'function') {
            req.success({ req_path: p, statusCode: 200, rawData: JSON.stringify(payload) });
          }
        } catch (e) { logErr('gameTransfer callback failed', e && e.message ? e.message : e); }
        return Promise.resolve({ req_path: p, rsp_list: [], data: {} });
      },
      reportKeyValue() {},
      setFileSpaceStatistics() {},
      getPrivateFileSystemManager() { return W.wx.getFileSystemManager(); },
      getWxCommonFont() { return ''; },
    };
  }
  /** 按需同步加载引擎插件：和微信一致，插件在 requirePlugin(alias, options) 调用时才求值，
   *  求值前把 pluginEnv（含 customEnv）放到全局，插件代码会据此走「小游戏插件」分支并拿到宿主注入的 wx/canvas 等。 */
  function ensurePluginLoaded(provider, options) {
    if (pluginStates[provider] === 'ok') {
      if (options && options.customEnv && W.pluginEnv) Object.assign(W.pluginEnv.customEnv, options.customEnv);
      return true;
    }
    if (pluginStates[provider] === 'failed') return false;
    if (!W.pluginEnv) W.pluginEnv = makePluginEnv(options);
    else if (options && options.customEnv) Object.assign(W.pluginEnv.customEnv, options.customEnv);
    const label = '__plugin__/' + provider + '/plugin.js';
    const code = fetchSync(ROOT + '/' + label);
    if (code === null) { pluginStates[provider] = 'failed'; return false; }
    try {
      loadScriptByText(code, label);
      pluginStates[provider] = 'ok';
      pluginLoaded.add(provider);
      return true;
    } catch (e) {
      pluginStates[provider] = 'failed';
      logErr('plugin eval failed', provider, e && e.message ? e.message : e);
      return false;
    }
  }
  function makePluginStub(alias) {
    // 加载动画 / 未知插件：给一个「任何方法都能调用」的空壳（loading.start() 等直接完成）。
    // 注意空壳本身不能是 thenable，否则 Promise 会无限展开它。
    const base = {
      __stub: true,
      start: () => Promise.resolve(), load: () => Promise.resolve(), show: () => undefined, hide: () => undefined, close: () => undefined,
      onProgressUpdate: () => proxy, onError: () => proxy, onLoaded: () => proxy, onClose: () => proxy,
    };
    const proxy = new Proxy(base, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string' || prop === 'toJSON' || prop === 'constructor' || prop === '__esModule' || prop === 'then' || prop === 'catch' || prop === 'finally') return undefined;
        return () => Promise.resolve();
      },
    });
    return { default: proxy, errMsg: 'requirePlugin:ok', __stub: true };
  }

  // 个别 Unity 包（如黑洞吞噬进化）没有在 GameGlobal.managerConfig / unityNamespace 里带 DATA_FILE_SIZE，
  // 引擎插件拿不到期望大小会把合法数据包判成 "mismatch data size" 导致黑屏。
  // 插件初始化前用本地数据包 .br 解压后的真实大小补齐（与插件读到的 rawData.byteLength 一致）。
  let unityDataSizePatched = false;
  function patchUnityDataSize(options) {
    if (unityDataSizePatched) return;
    try {
      const gg = W.GameGlobal || W;
      const ns = (options && options.customEnv && options.customEnv.unityNamespace) || gg.unityNamespace;
      const mc = gg.managerConfig;
      const md5 = (ns && ns.DATA_FILE_MD5) || (mc && mc.DATA_FILE_MD5) || '';
      if (!md5) return;
      const okVal = (v) => v !== undefined && v !== null && v !== '' && !Number.isNaN(Number(v));
      if (okVal(ns && ns.DATA_FILE_SIZE) || okVal(mc && mc.DATA_FILE_SIZE)) { unityDataSizePatched = true; return; }
      unityDataSizePatched = true;
      const id = String(CFG.id || String(CFG.root || '').replace(/^\/wxgame\//, ''));
      const listRaw = fetchSync('/wxgame-sizes/' + encodeURIComponent(id) + '.json');
      const sizes = listRaw ? JSON.parse(listRaw) : {};
      let rel = '';
      for (const k of Object.keys(sizes || {})) {
        if (k.indexOf('data-package/') === 0 && k.indexOf(md5) >= 0 && /\.br$/i.test(k)) { rel = k; break; }
      }
      if (!rel) return;
      const metaRaw = fetchSync('/wxgame-br-meta/' + encodeURIComponent(id) + '/' + rel.split('/').map(encodeURIComponent).join('/'));
      const meta = metaRaw ? JSON.parse(metaRaw) : null;
      const size = meta && Number(meta.size);
      if (!size) return;
      const str = String(size);
      if (ns && !okVal(ns.DATA_FILE_SIZE)) ns.DATA_FILE_SIZE = str;
      if (mc && !okVal(mc.DATA_FILE_SIZE)) mc.DATA_FILE_SIZE = str;
      if (CFG.debug) console.log('[wxgame] patched DATA_FILE_SIZE', md5, str);
    } catch (e) { /* ignore */ }
  }

  function requirePlugin(alias, options) {
    const name = String(alias || '').split('/')[0];
    try { if (W.__WXGAME__ && W.__WXGAME__.debug) console.log('[wxgame] requirePlugin', alias, 'plugins=', Object.keys(config.gamePlugins || {})); } catch (e) {}
    const rest = String(alias || '').slice(name.length).replace(/^\//, '');
    const info = (config.gamePlugins || {})[name];
    const provider = info && info.provider;
    if (!provider) return makePluginStub(name);
    if (name === 'MinigameLoading') return makePluginStub(name); // 加载过场动画直接跳过
    // Unity 插件按 getSystemInfoSync().platform 判断是否为 PC 端（走键鼠输入 / PC 资源路径）；
    // 其它引擎沿用 devtools，避免老适配器把虚拟 DOM 直接赋值给真实 window 只读属性时抛错。
    if (name === 'UnityPlugin' || provider === 'wxe5a48f1ed5f544b7') {
      try { W.__WXGAME_PC_PLUGIN__ = true; } catch (e) { /* ignore */ }
      patchUnityDataSize(options);
    }
    const ownKey = '__plugin__/' + provider;
    if (!ensurePluginLoaded(provider, options)) {
      logErr('plugin code missing:', provider, '(游戏会继续尝试运行)');
      return makePluginStub(name);
    }
    try {
      const base = rest ? ownKey + '/' + normalize(rest) : ownKey;
      if (findRegistered(base)) return runModule(findRegistered(base));
      return W.require(ownKey);
    } catch (e) {
      logErr('requirePlugin failed:', name, e && e.message ? e.message : e);
      return makePluginStub(name);
    }
  }
  W.requirePlugin = requirePlugin;

  // 分包加载：直接加载分包的 game.js
  const subpackageLoaded = new Map();
  function loadSubpackage(opts) {
    const o = opts || {};
    if (CFG.debug) console.log('[wxgame] loadSubpackage', o.name || '');
    const name = o.name || '';
    const sp = (config.subPackages || []).find((x) => x.name === name || normalize(x.root || '') === normalize(name));
    const progressCbs = [];
    const task = {
      onProgressUpdate(f) { if (typeof f === 'function') progressCbs.push(f); return task; },
      offProgressUpdate(f) { const i = progressCbs.indexOf(f); if (i >= 0) progressCbs.splice(i, 1); return task; },
      abort() { return task; },
      await() { return Promise.resolve(); },
    };
    const done = (err) => {
      setTimeout(() => { try { err ? o.fail && o.fail(err) : o.success && o.success({ errMsg: 'loadSubpackage:ok' }); o.complete && o.complete(err || { errMsg: 'loadSubpackage:ok' }); } catch (e) { logErr(e); } }, 0);
    };
    if (!sp) { done({ errMsg: 'loadSubpackage:fail subpackage not found: ' + name }); return task; }
    const rootPath = normalize(sp.root || '') + '/game.js';
    // 代码分包（wasmcode1/wasmcode2）：代码先同步编译就绪，回调仍异步派发（避免 T = loadSubpackage(...) 赋值前触发重入）
    if (name === 'wasmcode1' || name === 'wasmcode2') {
      if (!subpackageLoaded.has(name)) {
        let code = fetchSync(ROOT + '/' + rootPath);
        if (code === null && ensureSubpackageFromCache(name)) code = fetchSync(ROOT + '/' + rootPath);
        if (code !== null) {
          try { loadScriptByText(code, rootPath); } catch (e) { logErr('eval subpackage failed', rootPath, e); }
          subpackageLoaded.set(name, true);
        }
      }
      if (subpackageLoaded.has(name)) {
        // wasm-split 的 U() 依赖 loadSubpackage 回调内同步完成子 wasm 实例化（O=true），
        // 异步派发会让 redir_* 在子 wasm 尚未就绪时立即重试同一函数表项导致无限递归（栈溢出）。
        try {
          if (typeof o.success === 'function') o.success({ errMsg: 'loadSubpackage:ok' });
        } catch (e) { logErr(e); }
        progressCbs.forEach((f) => { try { f({ progress: 100, totalBytesWritten: 1, totalBytesExpectedToWrite: 1 }); } catch (e) {} });
        try { if (typeof o.complete === 'function') o.complete({ errMsg: 'loadSubpackage:ok' }); } catch (e) { logErr(e); }
        return task;
      }
      missingSubpackageHint(name, rootPath);
      done({ errMsg: 'loadSubpackage:fail cannot load ' + rootPath });
      return task;
    }
    if (subpackageLoaded.has(name)) { progressCbs.forEach((f) => { try { f({ progress: 100, totalBytesWritten: 1, totalBytesExpectedToWrite: 1 }); } catch (e) {} }); done(null); return task; }
    // 首次 404 时先请主进程从电脑微信缓存补齐（用户只要在微信里打开过这个游戏就行），再重试一次
    const loadOnce = (retried) => {
      const s = nativeCreateElement('script');
      s.src = ROOT + '/' + rootPath + (retried ? '?r=' + Date.now() : '');
      s.async = true;
      subpackageLoaded.set(name, true);
      s.onload = () => { if (CFG.debug) console.log('[wxgame] subpackage loaded', name); progressCbs.forEach((f) => { try { f({ progress: 100, totalBytesWritten: 1, totalBytesExpectedToWrite: 1 }); } catch (e) {} }); done(null); };
      s.onerror = () => {
        if (CFG.debug) console.log('[wxgame] subpackage load error', name, retried ? '(已重试)' : '');
        subpackageLoaded.delete(name);
        if (!retried && ensureSubpackageFromCache(name)) {
          loadOnce(true);
          return;
        }
        missingSubpackageHint(name, rootPath);
        done({ errMsg: 'loadSubpackage:fail cannot load ' + rootPath });
      };
      headEl.appendChild(s);
    };
    loadOnce(false);
    return task;
  }
  if (W.wx) W.wx.loadSubpackage = loadSubpackage;
  W.wx && (W.wx.requirePlugin = requirePlugin);

  // 缺分包提示：只说清「怎么把它补齐」，不假装成功（分包代码不在本地是真的没法跑）
  const missingHintShown = new Set();
  function missingSubpackageHint(name, rootPath) {
    const key = String(name || rootPath || '');
    if (!key || missingHintShown.has(key)) return;
    missingHintShown.add(key);
    const title = (W.__WXGAME__ && W.__WXGAME__.title) || '这个游戏';
    showFatal('缺少分包 ' + key + '：请先在电脑微信里打开《' + title + '》并进入这个玩法一次（微信会把分包下到本机），'
      + '然后回 FlashNest 重进这一关即可，FlashNest 会自动从微信缓存补齐，不用重新添加游戏。');
  }

  // 错误提示条
  function showFatal(msg) {
    let el = document.getElementById('wxg-error');
    if (!el) {
      el = document.createElement('div');
      el.id = 'wxg-error';
      el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;padding:8px 12px;background:rgba(20,20,20,.88);color:#ffd9d9;font:12px/1.5 -apple-system,"PingFang SC",sans-serif;white-space:pre-wrap;word-break:break-all;max-height:40vh;overflow:auto;cursor:pointer';
      el.title = '点击关闭';
      el.addEventListener('click', () => el.remove());
      document.body.appendChild(el);
    }
    const text = String(msg || '');
    el.textContent = (el.textContent ? el.textContent + '\n' : '') + text.slice(0, 600);
  }
  W.__wxgame_showError = showFatal;
  W.addEventListener('error', (e) => {
    if (e && e.message && /Cannot find module|wxgame/.test(e.message)) showFatal(e.message);
  });

  function start() {
    // 先同步读取 app-config.json，拿到分包与插件配置
    const raw = fetchSync(ROOT + '/app-config.json');
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        config = {
          subPackages: parsed.subPackages || parsed.subpackages || [],
          gamePlugins: parsed.gamePlugins || parsed.plugins || {},
        };
      } catch (e) { logErr('bad app-config.json', e); }
    }
    W.__WXGAME__.config = config;
    // 入口文件作为脚本加载（文件末尾会有 require("game.js") 启动游戏）；引擎插件在 requirePlugin 时按需加载
    if (CFG.debug) console.log('[wxgame] boot: loading entry');
    const s = nativeCreateElement('script');
    s.src = ROOT + '/game.js';
    s.async = false;
    s.onload = () => { if (CFG.debug) console.log('[wxgame] boot: entry script loaded'); };
    s.onerror = () => showFatal('无法加载游戏入口文件 game.js');
    headEl.appendChild(s);
  }

  W.__WXGAME_RUNTIME__ = { start, requirePlugin, loadSubpackage, modules, cache };
  W.__WXGAME_READY__ = true;
})();
