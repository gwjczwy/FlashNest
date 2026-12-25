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

  /** 按需同步加载分包入口文件（WeChat 的 require 可以跨分包直接 require） */
  function ensureModuleFromServer(id) {
    if (findRegistered(id)) return true;
    const candidates = [id, id + '.js'];
    for (const c of candidates) {
      const code = fetchSync(ROOT + '/' + c);
      if (code !== null) {
        try { loadScriptByText(code, c); } catch (e) { logErr('eval module failed', c, e); }
        if (findRegistered(id)) return true;
      }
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
    // 非相对路径：如果当前模块在分包里，优先尝试分包内同名模块（Cocos 构建产物会这样写）
    if (req.charAt(0) !== '.' && req.charAt(0) !== '/' && from) {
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
  /** 在入口游戏脚本之前按顺序预加载所有声明的引擎插件（动态脚本 async=false 保证按插入顺序执行） */
  function preloadPlugins(cb) {
    const providers = [];
    for (const info of Object.values(config.gamePlugins || {})) {
      if (info && info.provider && !providers.includes(info.provider)) providers.push(info.provider);
    }
    if (providers.length === 0) { cb(); return; }
    let pending = providers.length;
    let finished = false;
    const finishOne = (p, state) => {
      if (pluginStates[p] === 'ok' || pluginStates[p] === 'failed') return;
      pluginStates[p] = state;
      if (state === 'ok') pluginLoaded.add(p);
      pending--;
      if (pending <= 0 && !finished) { finished = true; cb(); }
    };
    for (const p of providers) {
      pluginStates[p] = 'pending';
      const s = nativeCreateElement('script');
      s.src = ROOT + '/__plugin__/' + p + '/plugin.js';
      s.async = false;
      s.onload = () => finishOne(p, 'ok');
      s.onerror = () => finishOne(p, 'failed');
      headEl.appendChild(s);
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

  function requirePlugin(alias, options) {
    const name = String(alias || '').split('/')[0];
    try { if (W.__WXGAME__ && W.__WXGAME__.debug) console.log('[wxgame] requirePlugin', alias, 'plugins=', Object.keys(config.gamePlugins || {})); } catch (e) {}
    const rest = String(alias || '').slice(name.length).replace(/^\//, '');
    const info = (config.gamePlugins || {})[name];
    const provider = info && info.provider;
    if (!provider) return makePluginStub(name);
    if (name === 'MinigameLoading') return makePluginStub(name); // 加载过场动画直接跳过
    const ownKey = '__plugin__/' + provider;
    if (pluginStates[provider] !== 'ok') {
      // 正常情况下插件已在入口脚本之前预加载完成；缺失时退化为空壳，游戏仍可尝试启动
      if (pluginStates[provider] !== 'pending') logErr('plugin code missing:', provider, '(游戏会继续尝试运行)');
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
    };
    const done = (err) => {
      setTimeout(() => { try { err ? o.fail && o.fail(err) : o.success && o.success({ errMsg: 'loadSubpackage:ok' }); o.complete && o.complete(err || { errMsg: 'loadSubpackage:ok' }); } catch (e) { logErr(e); } }, 0);
    };
    if (!sp) { done({ errMsg: 'loadSubpackage:fail subpackage not found: ' + name }); return task; }
    const rootPath = normalize(sp.root || '') + '/game.js';
    if (subpackageLoaded.has(name)) { progressCbs.forEach((f) => { try { f({ progress: 100, totalBytesWritten: 1, totalBytesExpectedToWrite: 1 }); } catch (e) {} }); done(null); return task; }
    const s = nativeCreateElement('script');
    s.src = ROOT + '/' + rootPath;
    s.async = true;
    subpackageLoaded.set(name, true);
    s.onload = () => { if (CFG.debug) console.log('[wxgame] subpackage loaded', name); progressCbs.forEach((f) => { try { f({ progress: 100, totalBytesWritten: 1, totalBytesExpectedToWrite: 1 }); } catch (e) {} }); done(null); };
    s.onerror = () => { if (CFG.debug) console.log('[wxgame] subpackage load error', name); subpackageLoaded.delete(name); done({ errMsg: 'loadSubpackage:fail cannot load ' + rootPath }); };
    headEl.appendChild(s);
    return task;
  }
  if (W.wx) W.wx.loadSubpackage = loadSubpackage;
  W.wx && (W.wx.requirePlugin = requirePlugin);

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
    if (CFG.debug) console.log('[wxgame] boot: preloading plugins');
    preloadPlugins(() => {
      // 入口文件作为脚本加载（文件末尾会有 require("game.js") 启动游戏）
      if (CFG.debug) console.log('[wxgame] boot: plugins ready, loading entry');
      const s = nativeCreateElement('script');
      s.src = ROOT + '/game.js';
      s.async = false;
      s.onload = () => { if (CFG.debug) console.log('[wxgame] boot: entry script loaded'); };
      s.onerror = () => showFatal('无法加载游戏入口文件 game.js');
      headEl.appendChild(s);
    });
  }

  W.__WXGAME_RUNTIME__ = { start, requirePlugin, loadSubpackage, modules, cache };
  W.__WXGAME_READY__ = true;
})();
