'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const {
  buildH5Index, findH5Resource, h5HostAllowed, mimeForResource, extForResource, sha1,
} = require('./h5');
const { renderGuideHtml, guideDrawerAssets } = require('./guide');
const { mockFor } = require('./wxmock');
const wxgame = require('./wxgame');

// 缺分包按需补齐：同一 (游戏, 分包) 短时间内只同步一次，避免运行时反复重试时反复扫微信缓存
const WX_ENSURE_THROTTLE_MS = 4000;
const wxEnsureThrottle = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.swf': 'application/x-shockwave-flash',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.plist': 'application/xml; charset=utf-8',
  '.atlas': 'text/plain; charset=utf-8',
  '.fnt': 'text/plain; charset=utf-8',
  '.bin': 'application/octet-stream',
};

/** 小游戏静态资源：带 Range 支持（音频/视频可拖动）与 no-cache，文件必须位于 baseDir 内。 */
function serveStaticFile(req, res, baseDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relPath || '');
  } catch {
    decoded = relPath || '';
  }
  if (!decoded || decoded.includes('\0')) {
    send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
    return;
  }
  const base = path.resolve(baseDir);
  const target = path.resolve(base, decoded.replace(/^\/+/, ''));
  if (target !== base && !target.startsWith(base + path.sep)) {
    send(res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden');
    return;
  }
  let stat;
  try {
    stat = fs.statSync(target);
    if (!stat.isFile()) throw new Error('not a file');
  } catch {
    send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
    return;
  }
  const ext = path.extname(target).toLowerCase();
  const isBr = ext === '.br';
  // 微信小游戏的 wasm 代码包是 brotli 压缩的 .wasm.br：交给 Chromium 解压（Content-Encoding: br），
  // 页面里 fetch 拿到的就是解压后的 wasm 字节，可直接 WebAssembly.instantiate
  const innerExt = isBr ? path.extname(target.slice(0, -3)).toLowerCase() : ext;
  const headers = {
    'Content-Type': MIME[innerExt] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
  };
  if (isBr) headers['Content-Encoding'] = 'br';
  const range = req.headers.range;
  if (range) {
    const rm = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (rm) {
      let start = rm[1] === '' ? null : Number(rm[1]);
      let end = rm[2] === '' ? null : Number(rm[2]);
      if (start === null && end !== null) {
        start = Math.max(0, stat.size - end);
        end = stat.size - 1;
      } else {
        if (start === null) start = 0;
        if (end === null || end >= stat.size) end = stat.size - 1;
      }
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < stat.size) {
        res.writeHead(206, {
          ...headers,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': end - start + 1,
        });
        if (req.method === 'HEAD') res.end();
        else fs.createReadStream(target, { start, end }).pipe(res);
        return;
      }
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') res.end();
  else fs.createReadStream(target).pipe(res);
}

const COVER_THEMES = [
  ['#1f9d55', '#0d6b3a', '#8ff0b2'],
  ['#e07b39', '#a8461c', '#ffd7a8'],
  ['#2f7ed8', '#174a8c', '#a9d5ff'],
  ['#8b5cf6', '#4c2ba8', '#d8c6ff'],
  ['#e05263', '#8f2334', '#ffc6ce'],
  ['#0f9b8e', '#075e58', '#a6f4eb'],
  ['#c58b16', '#7a4f06', '#ffe6a3'],
];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hashString(value) {
  let h = 0;
  for (let i = 0; i < value.length; i++) h = ((h << 5) - h + value.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function placeholderCoverSvg(title, category) {
  const text = Array.from(String(title || '游').trim())[0] || '游';
  const h = hashString(String(title || '') + String(category || ''));
  const [c1, c2, accent] = COVER_THEMES[h % COVER_THEMES.length];
  const rotate = 12 + (h % 5) * 7;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="512" height="512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/>
    </linearGradient>
    <radialGradient id="r" cx="0.78" cy="0.16" r="0.72">
      <stop offset="0" stop-color="${accent}" stop-opacity="0.65"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="256" height="256" rx="56" fill="url(#g)"/>
  <rect width="256" height="256" rx="56" fill="url(#r)"/>
  <g transform="rotate(${rotate} 128 128)" opacity="0.16" fill="none" stroke="#fff" stroke-width="18">
    <rect x="34" y="34" width="188" height="188" rx="40"/>
    <rect x="74" y="74" width="108" height="108" rx="24"/>
  </g>
  <circle cx="48" cy="208" r="7" fill="#fff" opacity="0.35"/>
  <circle cx="212" cy="54" r="10" fill="#fff" opacity="0.22"/>
  <circle cx="216" cy="196" r="4" fill="#fff" opacity="0.4"/>
  <text x="122" y="154" text-anchor="middle" font-family="'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif" font-size="104" font-weight="800" fill="#ffffff" opacity="0.96">${escapeHtml(text)}</text>
  <path d="M174 166l30 0 0 -30" fill="none" stroke="${accent}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>
  <text x="128" y="218" text-anchor="middle" font-family="'PingFang SC','Microsoft YaHei',sans-serif" font-size="16" font-weight="600" letter-spacing="2" fill="#ffffff" opacity="0.72">${escapeHtml(category || 'Flash 小游戏')}</text>
</svg>`;
}

function fitScript(aspect) {
  return `(function(){var a=${Number(aspect) || 4 / 3};function fit(){var vw=window.innerWidth,vh=window.innerHeight;var w=vw,h=vw/a;if(h>vh){h=vh;w=vh*a;}var s=document.getElementById('stage');if(s){s.style.width=Math.round(w)+'px';s.style.height=Math.round(h)+'px';}}window.addEventListener('resize',fit);fit();})();`;
}

function gameSwfUrl(game) {
  const file = game.entryFile || game.fileName || 'game.swf';
  return `/games/${encodeURIComponent(game.id)}/${encodeURIComponent(file)}`;
}

/**
 * 播放页右下角的静音按钮（所有游戏通用：Ruffle / Flash 插件页 / H5 / 微信小游戏）。
 * 走预加载脚本 `play:set-muted` / `play:get-muted` 让主进程把当前窗口整体静音，
 * 不依赖游戏自己的设置界面，也不改游戏代码。
 */
function audioBarAssets() {
  return `<style>
  #fn-audio{position:fixed;right:12px;bottom:12px;z-index:2147483000;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;min-width:34px;padding:0 10px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(15,22,19,.78);color:#e9f2ec;font:12.5px/1 -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;cursor:pointer;backdrop-filter:blur(8px);box-shadow:0 8px 20px rgba(0,0,0,.3);user-select:none;-webkit-user-select:none;outline:none;touch-action:manipulation}
  #fn-audio:hover{background:rgba(24,36,30,.94)}
  #fn-audio:active{transform:scale(.96)}
  #fn-audio.on{border-color:rgba(240,120,120,.7);color:#ffd9d9}
  #fn-audio svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;display:block}
  #fn-audio .fn-mute-slash{display:none}
  #fn-audio.on .fn-mute-slash{display:inline}
  #fn-audio .fn-label{display:none}
  </style>
  <button id="fn-audio" type="button" aria-label="静音" aria-pressed="false" title="静音">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z"/><path class="fn-mute-wave" d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path class="fn-mute-wave" d="M17.8 6.8a7.2 7.2 0 0 1 0 10.4"/><g class="fn-mute-slash"><path d="M4 4l16 16"/></g></svg>
  </button>
  <script>
  (function(){
    var btn = document.getElementById('fn-audio');
    if (!btn) return;
    var api = window.__flashnestAudio || null;
    var muted = false;
    function paint() {
      btn.classList.toggle('on', muted);
      btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
      btn.title = muted ? '取消静音' : '静音';
      btn.setAttribute('aria-label', muted ? '取消静音' : '静音');
    }
    try { if (api && typeof api.getMuted === 'function') { var v = api.getMuted(); if (v && typeof v.then === 'function') { v.then(function(r){ muted = r === true; paint(); }); } else { muted = v === true; } } } catch (e) {}
    paint();
    function toggle(ev) {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      muted = !muted;
      try { if (api && typeof api.setMuted === 'function') api.setMuted(muted); } catch (e) {}
      paint();
    }
    btn.addEventListener('click', toggle);
    btn.addEventListener('touchend', function(ev){ toggle(ev); }, { passive: false });
  })();
  </script>`;
}

function flashPlayHtml(game, { embed = false } = {}) {
  const aspect = (game.width || 800) / (game.height || 600);
  const swf = gameSwfUrl(game);
  const header = embed ? '' : `<header><div class="brand"><span class="dot"></span>${escapeHtml(game.title)}</div><div class="meta">FlashNest · 本机 Flash 播放</div></header>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(game.title)} · FlashNest</title>
<style>
  html,body{margin:0;height:100%;background:#0c1210;color:#e9f2ec;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;overflow:hidden}
  body{display:flex;flex-direction:column}
  header{height:48px;flex:0 0 48px;display:flex;align-items:center;justify-content:space-between;padding:0 18px;background:#111a16;border-bottom:1px solid rgba(255,255,255,.07);font-size:13px}
  .brand{display:flex;align-items:center;gap:9px;font-weight:600;letter-spacing:.2px}
  .dot{width:8px;height:8px;border-radius:50%;background:#3fd579;box-shadow:0 0 0 4px rgba(63,213,121,.14)}
  .meta{color:#8fa69a;font-size:12px}
  main{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box}
  #stage{position:relative;max-width:100%;max-height:100%;background:#000;box-shadow:0 22px 60px rgba(0,0,0,.5);border-radius:10px;overflow:hidden}
  #stage object,#stage embed{display:block;width:100%;height:100%}
  .fallback{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px;color:#b9c9c0;font-size:14px;line-height:1.8}
</style>
</head>
<body>
${header}
<main><div id="stage" style="aspect-ratio:${(game.width || 800)}/${(game.height || 600)}">
  <object id="flash-game" type="application/x-shockwave-flash" data="${swf}" width="100%" height="100%">
    <param name="movie" value="${swf}">
    <param name="quality" value="high">
    <param name="allowScriptAccess" value="always">
    <param name="allowFullScreen" value="true">
    <param name="wmode" value="direct">
    <div class="fallback">当前浏览器没有启用 Flash 插件。<br>请使用已安装 Flash 的浏览器打开这个本地页面，或在 FlashNest 设置里选择 Flash 独立播放器。</div>
  </object>
</div></main>
${guideDrawerAssets(game)}
${audioBarAssets()}
<script>${embed ? '' : fitScript(aspect)}</script>
</body>
</html>`;
}

function rufflePlayHtml(game, { embed = false } = {}) {
  const swf = gameSwfUrl(game);
  const topbar = embed
    ? ''
    : `<header><div class="brand"><span class="dot"></span>${escapeHtml(game.title)}</div><div class="meta">离线兼容预览 · Ruffle 内核</div></header>`;
  const stage3dTip = game.stage3d
    ? `<div id="s3d-tip">这个游戏需要本机 Flash 才能运行，请在「设置 → 启动方式」里切换</div>`
    : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="/games/${encodeURIComponent(game.id)}/">
<title>${escapeHtml(game.title)} · FlashNest 兼容预览</title>
<style>
  html,body{margin:0;height:100%;background:#0b100e;color:#e9f2ec;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;overflow:hidden}
  body{display:flex;flex-direction:column}
  header{height:48px;flex:0 0 48px;display:flex;align-items:center;justify-content:space-between;padding:0 18px;background:#111a16;border-bottom:1px solid rgba(255,255,255,.07);font-size:13px}
  .brand{display:flex;align-items:center;gap:9px;font-weight:600}
  .dot{width:8px;height:8px;border-radius:50%;background:#f0b84b;box-shadow:0 0 0 4px rgba(240,184,75,.15)}
  .meta{color:#8fa69a;font-size:12px}
  main{position:relative;flex:1;min-height:0;background:radial-gradient(1200px 600px at 50% 20%,#17231d 0%,#0b100e 70%)}
  #stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center}
  #stage ruffle-player{width:100%;height:100%}
  #loading{position:absolute;inset:0;display:flex;flex-direction:column;gap:14px;align-items:center;justify-content:center;color:#b9c9c0;font-size:14px;pointer-events:none;transition:opacity .35s}
  #loading.hide{opacity:0}
  .spinner{width:28px;height:28px;border-radius:50%;border:3px solid rgba(255,255,255,.14);border-top-color:#43d67c;animation:spin .9s linear infinite}
  @keyframes spin{to{transform:rotate(360deg)}}
  #s3d-tip{position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:30;max-width:86vw;padding:9px 16px;border-radius:999px;background:rgba(17,26,22,.92);border:1px solid rgba(255,255,255,.14);color:#e9f2ec;font-size:12.5px;line-height:1.5;text-align:center;backdrop-filter:blur(8px);box-shadow:0 8px 24px rgba(0,0,0,.35);transition:opacity .6s}
  #s3d-tip.hide{opacity:0}
  .err{max-width:480px;text-align:center;line-height:1.8;color:#ffd9d9;padding:24px}
</style>
</head>
<body>
${topbar}
<main>
  <div id="stage"></div>
  <div id="loading"><div class="spinner"></div><span>正在加载游戏…</span></div>
</main>
${stage3dTip}
${guideDrawerAssets(game)}
${audioBarAssets()}
<script src="/ruffle/ruffle.js"></script>
<script>
window.RufflePlayer = window.RufflePlayer || {};
window.RufflePlayer.config = Object.assign({
  autoplay: "on",
  unmuteOverlay: "hidden",
  splashScreen: false,
  letterbox: "on",
  scale: "showAll",
  forceScale: true,
  quality: "high",
  allowScriptAccess: true,
  openUrlMode: "confirm",
  showSwfDownload: false
}, window.RufflePlayer.config || {});
(function(){
  var loading = document.getElementById('loading');
  var stage = document.getElementById('stage');
  function fail(msg){ loading.innerHTML = '<div class="err">'+msg+'</div>'; }
  try {
    var ruffle = window.RufflePlayer.newest();
    if(!ruffle) throw new Error('内核尚未就绪');
    var player = ruffle.createPlayer();
    player.style.width = '100%';
    player.style.height = '100%';
    stage.appendChild(player);
    var p = typeof player.load === 'function' ? player : (typeof player.ruffle === 'function' ? player.ruffle() : player);
    var maybe = p.load({ url: ${JSON.stringify(swf)} });
    if(maybe && typeof maybe.then === 'function') {
      maybe.then(function(){ loading.classList.add('hide'); }).catch(function(e){ fail('游戏加载失败：' + (e && e.message ? e.message : e)); });
    } else {
      setTimeout(function(){ loading.classList.add('hide'); }, 500);
    }
    setTimeout(function(){ loading.classList.add('hide'); }, 4000);
  } catch (e) {
    fail('内置内核启动失败：' + (e && e.message ? e.message : e));
  }
  var tip = document.getElementById('s3d-tip');
  if (tip) setTimeout(function(){ tip.classList.add('hide'); }, 8000);
})();
</script>
</body>
</html>`;
}

function h5PlayHtml(game, entrySrc) {
  const drawer = guideDrawerAssets(game);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(game.title)} · FlashNest H5</title>
<style>
  html,body{margin:0;height:100%;background:#0b100e;overflow:hidden}
  #h5-frame{position:fixed;inset:0;width:100%;height:100%;border:0;background:#0b100e;display:block}
</style>
</head>
<body>
<iframe id="h5-frame" src="${escapeHtml(entrySrc)}" allow="autoplay; fullscreen; pointer-lock; gamepad" allowfullscreen></iframe>
${drawer}
${audioBarAssets()}
</body>
</html>`;
}

/** 微信小游戏播放壳页：只提供舞台画布 + 运行时垫片，游戏包本身由 /wxgame/<id>/ 提供 */
function wxPrefetchList(store, game) {
  try {
    const usrRoot = path.join(store.gameDir(game.id), 'wxdata', 'usr');
    const out = [];
    const walk = (dir, rel, depth) => {
      if (depth > 6) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        const childRel = rel ? rel + '/' + ent.name : ent.name;
        if (ent.isDirectory()) walk(path.join(dir, ent.name), childRel, depth + 1);
        else if (ent.isFile() && /\.(bin|br|unityweb)(\.br)?$/i.test(ent.name)) {
          let size = 0;
          try { size = fs.statSync(path.join(dir, ent.name)).size; } catch { /* ignore */ }
          if (size >= 64 * 1024) out.push({ rel: childRel, size });
        }
      }
    };
    walk(usrRoot, '', 0);
    const score = (rel) => (/\.wasm\.br$/i.test(rel) ? 4 : (/\.(bin|unityweb)(\.br)?$/i.test(rel) ? 3 : 2));
    out.sort((a, b) => (score(b.rel) - score(a.rel)) || (b.size - a.size));
    const picks = [];
    let budget = 80 * 1024 * 1024;
    for (const c of out) {
      if (picks.length >= 6 || budget <= 0) break;
      if (c.size > budget + 8 * 1024 * 1024) continue;
      picks.push(c);
      budget -= c.size;
    }
    return picks;
  } catch {
    return [];
  }
}

/** 代码分包（wasmcode1/wasmcode2）的 wasm 文件：页面启动后后台预编译，等游戏首次用到时可直接同步实例化 */
function wxPrecompileList(store, game) {
  const out = [];
  try {
    const wxRoot = path.join(store.gameDir(game.id), 'wx');
    for (const dirName of ['wasmcode1', 'wasmcode2']) {
      let entries = [];
      try { entries = fs.readdirSync(path.join(wxRoot, dirName), { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        if (ent.isFile() && /\.wasm(\.br)?$/i.test(ent.name)) out.push(dirName + '/' + ent.name);
      }
    }
  } catch { /* ignore */ }
  return out;
}

function wxgamePlayHtml(game, prefetch, precompile) {
  const appid = game.appid || '';
  const cfg = JSON.stringify({
    id: game.id,
    root: `/wxgame/${encodeURIComponent(game.id)}`,
    appid,
    version: game.wxVersion || '',
    title: game.title || '',
    debug: process.env.FLASHNEST_WX_DEBUG === '1',
    prefetch: Array.isArray(prefetch) ? prefetch : [],
    precompile: Array.isArray(precompile) ? precompile : [],
  }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; media-src 'self' data: blob: https: http:; connect-src 'self' data: blob: https: http: ws: wss:; font-src 'self' data: blob:; worker-src 'self' blob:;">
<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<title>${escapeHtml(game.title || '微信小游戏')} · FlashNest</title>
<style>
  html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000;touch-action:none;-webkit-user-select:none;user-select:none}
  #wx-stage{position:fixed;left:0;top:0;right:0;bottom:0;overflow:hidden;background:#000}
  #wx-canvas{display:block;position:absolute;left:0;top:0;width:100%;height:100%;outline:none}
  #wx-toast{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);max-width:70%;padding:10px 16px;border-radius:8px;background:rgba(17,17,17,.82);color:#fff;font:14px/1.5 "PingFang SC","Microsoft YaHei",sans-serif;text-align:center;pointer-events:none;opacity:0;transition:opacity .18s;z-index:9999;white-space:pre-wrap;word-break:break-word}
  #wx-toast.show{opacity:1}
  #wx-boot{position:fixed;left:0;top:0;right:0;bottom:0;z-index:50;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:0 24px;text-align:center;background:radial-gradient(120% 90% at 50% 18%,#1c2942 0%,#0d1322 55%,#070a11 100%);color:#eef3ff;font:14px/1.6 "PingFang SC","Microsoft YaHei",sans-serif;pointer-events:none;transition:opacity .35s ease;opacity:1}
  #wx-boot.done{opacity:0}
  #wx-boot.gone{display:none}
  #wx-boot .s{width:34px;height:34px;border-radius:50%;border:3px solid rgba(150,180,240,.22);border-top-color:#6ea8ff;animation:wxspin .9s linear infinite}
  #wx-boot .t{font-size:20px;font-weight:600;letter-spacing:.5px;max-width:86%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #wx-boot .m{color:#a9bad8;font-size:13px}
  #wx-boot .h{color:#66789b;font-size:12px}
  @keyframes wxspin{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div id="wx-stage"><canvas id="wx-canvas"></canvas></div>
<div id="wx-boot"><div class="s"></div><div class="t">${escapeHtml(game.title || '微信小游戏')}</div><div class="m" id="wx-boot-msg">正在加载游戏…</div><div class="h">首次加载需要几秒钟，请稍候</div></div>
<div id="wx-toast"></div>
${audioBarAssets()}
<script>
window.__WXGAME__ = ${cfg};
(function(){
  var el = document.getElementById('wx-toast'); var timer = null;
  window.__WXGAME__.onToast = function (info) {
    if (!el || !info || !info.title) return;
    el.textContent = info.title; el.classList.add('show');
    clearTimeout(timer); timer = setTimeout(function () { el.classList.remove('show'); }, info.kind === 'loading' ? 1500 : 1600);
  };
  window.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // ---- 启动加载遮罩：游戏真正画出非黑画面后自动淡出 ----
  (function () {
    var boot = document.getElementById('wx-boot');
    var msg = document.getElementById('wx-boot-msg');
    // 提前保存画布引用：部分引擎（Unity weapp-adapter）会改写 document.getElementById，之后再用 id 查找会找不到
    var bootCanvas = document.getElementById('wx-canvas');
    if (!boot) return;
    var done = false;
    var frames = 0;
    function finish() {
      if (done) return;
      done = true;
      boot.classList.add('done');
      setTimeout(function () { boot.classList.add('gone'); }, 420);
    }
    window.__wxBootDone = finish;
    // 记录每个 canvas 的绘图上下文（不在探针里 getContext，避免影响引擎选择 webgl/2d）
    var ctxMap = new WeakMap();
    var origGet = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type) {
      var c = origGet.apply(this, arguments);
      if (c) { try { ctxMap.set(this, { ctx: c, type: String(type) }); } catch (e) {} }
      return c;
    };
    var rafNative = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
    var lastProbe = 0;
    var px = null;
    var pts = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25]];
    function probe(ts) {
      if (done) return;
      var now = (typeof ts === 'number' && ts) || performance.now();
      if (now - lastProbe < 180) return;
      lastProbe = now;
      frames += 3;
      if (msg) msg.textContent = frames > 240 ? '仍在加载，游戏资源较大请再稍候…' : '正在加载游戏…';
      var c = bootCanvas;
      var rec = c && ctxMap.get(c);
      if (!c || !rec || c.width < 2 || c.height < 2) return;
      var ctx = rec.ctx;
      try {
        if (rec.type === '2d') {
          // Canvas2D 内容随时可读
          for (var i = 0; i < pts.length; i++) {
            var d = ctx.getImageData(Math.floor(c.width * pts[i][0]), Math.floor(c.height * pts[i][1]), 1, 1).data;
            if (d[0] + d[1] + d[2] > 12 || d[3] > 16) { finish(); return; }
          }
        } else if (rec.type && rec.type.indexOf('webgl') >= 0) {
          // 在游戏本帧渲染结束后立刻采样默认帧缓冲（preserveDrawingBuffer=false 也能读到当前帧）
          if (!px) px = new Uint8Array(4);
          ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
          for (var j = 0; j < pts.length; j++) {
            ctx.readPixels(Math.floor(c.width * pts[j][0]), Math.floor(c.height * pts[j][1]), 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, px);
            if (px[0] + px[1] + px[2] > 12) { finish(); return; }
          }
        }
      } catch (e) {}
    }
    if (rafNative) {
      window.requestAnimationFrame = function (cb) {
        if (typeof cb !== 'function') return rafNative.call(window, cb);
        return rafNative.call(window, function (ts) {
          try { cb(ts); } finally { try { probe(ts); } catch (e) {} }
        });
      };
    }
    // 兜底：45 秒仍未检测到画面 / 用户已开始交互时收起遮罩
    setTimeout(finish, 45000);
    window.addEventListener('pointerdown', function () { setTimeout(finish, 400); }, { once: true, capture: true });
    window.addEventListener('keydown', function () { setTimeout(finish, 400); }, { once: true, capture: true });
  })();
})();
</script>
<script src="/wxgame-runtime/keyjoy.js"></script>
<script src="/wxgame-runtime/shim.js"></script>
<script src="/wxgame-runtime/runtime.js"></script>
<script>window.__WXGAME_RUNTIME__.start();</script>
</body>
</html>`;
}

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  if (body === undefined) res.end();
  else res.end(body);
}

function serveFile(res, filePath, { contentType, cache = 'no-cache' } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType || MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(filePath).pipe(res);
}

/** H5 资源响应带的 CORS 头：页面脚本里的跨域 XHR 被重定向到本地后仍能读取响应。 */
function h5CorsHeaders(req) {
  const origin = req.headers && req.headers.origin;
  if (origin) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      Vary: 'Origin',
    };
  }
  return { 'Access-Control-Allow-Origin': '*' };
}

/** 带 Range 支持的静态文件响应（H5 游戏的音频、视频、大 WASM 会用到）。 */
function serveH5File(req, res, filePath, meta = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
    return;
  }
  const ext = path.extname(filePath).slice(1);
  const headers = {
    'Content-Type': mimeForResource(meta.contentType, ext),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    ...h5CorsHeaders(req),
  };
  const range = req.headers.range;
  if (range) {
    const rm = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (rm) {
      let start = rm[1] === '' ? null : Number(rm[1]);
      let end = rm[2] === '' ? null : Number(rm[2]);
      if (start === null && end !== null) {
        start = Math.max(0, stat.size - end);
        end = stat.size - 1;
      } else {
        if (start === null) start = 0;
        if (end === null || end >= stat.size) end = stat.size - 1;
      }
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < stat.size) {
        res.writeHead(206, {
          ...headers,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': end - start + 1,
        });
        if (req.method === 'HEAD') res.end();
        else fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') res.end();
  else fs.createReadStream(filePath).pipe(res);
}

function createLocalServer({ store, vendorDir, fetchRemote, wxRuntimeDir }) {
  const wxRuntimeRoot = path.resolve(wxRuntimeDir || path.join(__dirname, '..', '..', 'vendor', 'wxgame'));
  let port = 0;
  // H5 游戏资源索引缓存：id -> { stamp, mapFile, dir, map, index }
  const h5StateCache = new Map();
  const h5InFlight = new Map();
  // 微信小游戏：包内 .br 文件按需解压后的缓存（key: id/rel，限制总内存占用）
  const wxBrCache = new Map();
  let wxBrCacheBytes = 0;
  const WX_BR_CACHE_MAX = 128 * 1024 * 1024;

  function loadH5(id) {
    const game = store.getGame(id);
    if (!game || game.kind !== 'h5') return null;
    const dir = store.gameDir(id);
    const mapFile = path.join(dir, 'web-map.json');
    let stat;
    try {
      stat = fs.statSync(mapFile);
    } catch {
      return null;
    }
    const cached = h5StateCache.get(id);
    if (cached && cached.stamp === stat.mtimeMs) return cached;
    let map;
    try {
      map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    } catch {
      return null;
    }
    const state = { stamp: stat.mtimeMs, mapFile, dir, map, index: buildH5Index(map) };
    h5StateCache.set(id, state);
    return state;
  }

  /** 在线回源：本地没有的资源，联网时从原站抓回来并写回缓存。 */
  async function fetchAndCacheH5(state, host, pathname, search, referer) {
    if (typeof fetchRemote !== 'function') return null;
    if (!h5HostAllowed(state.index, host)) return null;
    const remoteUrl = `https://${host}${pathname}${search || ''}`;
    if (h5InFlight.has(remoteUrl)) return h5InFlight.get(remoteUrl);
    const task = (async () => {
      try {
        const got = await fetchRemote(remoteUrl, referer);
        if (!got || !got.buffer) return null;
        const ext = extForResource(remoteUrl, got.contentType);
        const file = `${sha1(remoteUrl)}.${ext}`;
        const abs = path.join(state.dir, 'web', file);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, got.buffer);
        const u = new URL(remoteUrl);
        const rec = {
          url: remoteUrl,
          key: u.host + u.pathname + u.search,
          baseKey: u.host + u.pathname,
          host: u.host,
          pathname: u.pathname,
          search: u.search,
          file: 'web/' + file,
          contentType: got.contentType || '',
          size: got.buffer.length,
        };
        state.map.resources.push(rec);
        state.index.byKey.set(rec.key, rec);
        if (!state.index.byBase.has(rec.baseKey)) state.index.byBase.set(rec.baseKey, rec);
        state.index.hosts.add(rec.host);
        try {
          const tmp = `${state.mapFile}.${process.pid}.${Date.now()}.tmp`;
          fs.writeFileSync(tmp, JSON.stringify(state.map));
          fs.renameSync(tmp, state.mapFile);
          state.stamp = fs.statSync(state.mapFile).mtimeMs;
        } catch {
          // 写回索引失败不影响本次响应
        }
        return { file: rec.file, contentType: rec.contentType };
      } catch {
        return null;
      } finally {
        h5InFlight.delete(remoteUrl);
      }
    })();
    h5InFlight.set(remoteUrl, task);
    return task;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        const origin = req.headers.origin || '*';
        const headers = {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, PATCH, OPTIONS',
          'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*',
          'Access-Control-Max-Age': '600',
        };
        if (origin !== '*') {
          headers['Access-Control-Allow-Credentials'] = 'true';
          headers.Vary = 'Origin';
        }
        res.writeHead(204, headers);
        res.end();
        return;
      }
      // ---- 本地假后端：小游戏的上报 / 登录 / 配置类外网请求转到这里立即应答（支持 POST）----
      {
        const mu = new URL(req.url, 'http://127.0.0.1');
        if (mu.pathname === '/wxmock') {
          // 读取完整请求体交给假后端（登录参数/存档上传可能用到），并透传自定义响应头（sign/authorization/Set-Cookie 等）
          let bodyBuf = null;
          try {
            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
              size += chunk.length;
              if (size > 16 * 1024 * 1024) break;
              chunks.push(chunk);
            }
            if (chunks.length) bodyBuf = Buffer.concat(chunks);
          } catch { /* ignore */ }
          const r = mockFor(mu.searchParams.get('url') || '', { method: req.method, headers: req.headers, body: bodyBuf });
          send(res, r.status || 200, {
            'Content-Type': r.type || 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Expose-Headers': '*',
            ...(r.headers || {}),
          }, req.method === 'HEAD' ? undefined : r.body);
          return;
        }
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Method not allowed');
        return;
      }
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);

      if (pathname === '/health') {
        send(res, 200, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ ok: true, name: 'FlashNest', port }));
        return;
      }

      let m = /^\/cover\/([a-z0-9_\-]+)$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        if (!game) {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        const cover = store.findCoverFile(m[1]);
        if (cover) {
          serveFile(res, cover, { cache: 'public, max-age=3600' });
        } else {
          const svg = placeholderCoverSvg(game.title, game.category);
          send(res, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }, svg);
        }
        return;
      }

      m = /^\/games\/([a-z0-9_\-]+)\/([A-Za-z0-9_.\-]+\.swf)$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        if (!game) {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        const reqFile = m[2];
        const filePath = reqFile === 'game.swf'
          ? path.join(store.gameDir(game.id), game.fileName || 'game.swf')
          : path.join(store.gameDir(game.id), reqFile);
        let stat;
        try {
          stat = fs.statSync(filePath);
        } catch {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        const headers = {
          'Content-Type': 'application/x-shockwave-flash',
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
          'Access-Control-Allow-Origin': '*',
          'Content-Disposition': `inline; filename="${reqFile}"`,
        };
        const range = req.headers.range;
        if (range) {
          const rm = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
          if (rm) {
            let start = rm[1] === '' ? null : Number(rm[1]);
            let end = rm[2] === '' ? null : Number(rm[2]);
            if (start === null && end !== null) {
              start = Math.max(0, stat.size - end);
              end = stat.size - 1;
            } else {
              if (start === null) start = 0;
              if (end === null || end >= stat.size) end = stat.size - 1;
            }
            if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < stat.size) {
              res.writeHead(206, {
                ...headers,
                'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                'Content-Length': end - start + 1,
              });
              if (req.method === 'HEAD') res.end();
              else fs.createReadStream(filePath, { start, end }).pipe(res);
              return;
            }
            res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
            res.end();
            return;
          }
        }
        res.writeHead(200, { ...headers, 'Content-Length': stat.size });
        if (req.method === 'HEAD') res.end();
        else fs.createReadStream(filePath).pipe(res);
        return;
      }

      // ---- H5 / HTML5 游戏本地资源 ----
      const h5m = /^\/h5\/([a-z0-9_\-]+)(?:\/(.*))?$/i.exec(url.pathname);
      if (h5m) {
        const h5id = h5m[1];
        const state = loadH5(h5id);
        if (!state) {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        const rest = h5m[2] || '';
        if (!rest) {
          // /h5/<id>：跳转到入口页面在本地服务里的原始路径
          const entryRec = state.index.byKey.get(state.map.entryKey) || state.index.byBase.get(state.map.entryKey);
          if (entryRec) {
            res.writeHead(302, { Location: `/h5/${h5id}/${entryRec.host}${entryRec.pathname}${entryRec.search || ''}` });
            res.end();
          } else {
            send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          }
          return;
        }
        const search = url.search || '';
        let hit = findH5Resource(state.index, rest, search);
        let filePath = hit ? path.join(state.dir, hit.file) : null;
        if (!hit) {
          // 本地没有：联网时回源抓取并写回缓存（离线时请求失败即 404）
          const seg = rest.split('/')[0] || '';
          let host = '';
          let restPath = '';
          if (seg.includes('.') || seg.includes(':')) {
            host = seg;
            restPath = '/' + rest.slice(seg.length).replace(/^\/+/, '');
          } else {
            host = state.index.entryHost;
            restPath = '/' + rest;
          }
          if (host) {
            const got = await fetchAndCacheH5(state, host, restPath, search, state.map.entryFinalUrl || state.map.entryUrl);
            if (got) {
              hit = { file: got.file, contentType: got.contentType };
              filePath = path.join(state.dir, got.file);
            }
          }
        }
        if (!hit || !filePath) {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        serveH5File(req, res, filePath, hit);
        return;
      }

      // 操作指南悬浮窗：独立无边框小窗加载的说明页（离线可用）
      m = /^\/guide\/([a-z0-9_\-]+)$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        if (!game) {
          send(res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, '<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:24px">没有找到这个本地游戏。</body>');
          return;
        }
        const html = renderGuideHtml(game);
        send(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, req.method === 'HEAD' ? undefined : html);
        return;
      }

      // ---- 微信小游戏：运行时资源 ----
      if (pathname.startsWith('/wxgame-runtime/')) {
        const name = pathname.slice('/wxgame-runtime/'.length);
        if (!/^[a-z0-9_.\-]+$/i.test(name) || name.includes('..')) {
          send(res, 400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Bad path');
          return;
        }
        serveStaticFile(req, res, wxRuntimeRoot, name);
        return;
      }

      // ---- 微信小游戏：运行时发现缺分包时按需补齐（从本机微信缓存同步，不用重新添加/扫码）----
      m = /^\/wxgame-ensure-subpackage\/([a-z0-9_\-]+)$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        const wantName = String(url.searchParams.get('name') || '').slice(0, 120);
        if (!game || game.kind !== 'wxgame') {
          send(res, 404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify({ ok: false, name: wantName, reason: 'not-found' }));
          return;
        }
        let out;
        const key = game.id + '|' + wantName;
        const now = Date.now();
        const prev = wxEnsureThrottle.get(key);
        if (prev && now - prev.at < WX_ENSURE_THROTTLE_MS) {
          out = prev.result;
        } else {
          try {
            out = wxgame.ensureSubpackage(store, game, wantName);
          } catch (error) {
            out = { ok: false, name: wantName, reason: 'sync-failed', message: String((error && error.message) || error) };
          }
          wxEnsureThrottle.set(key, { at: now, result: out });
          if (wxEnsureThrottle.size > 128) {
            for (const [k, v] of wxEnsureThrottle) {
              if (now - v.at > 60000) wxEnsureThrottle.delete(k);
            }
          }
          if (out && out.ok && Array.isArray(out.added) && out.added.length) {
            console.log('[wxgame] 已按需同步分包', wantName, '→', out.added.join(','));
          }
        }
        send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(out));
        return;
      }

      // ---- 微信小游戏：包内文件清单（运行时垫片据此判断“包内自带文件”是否存在）----
      m = /^\/wxgame-list\/([a-z0-9_\-]+)\.json$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        if (!game || game.kind !== 'wxgame') {
          send(res, 404, { 'Content-Type': 'application/json; charset=utf-8' }, '[]');
          return;
        }
        const baseDir = path.join(store.gameDir(game.id), 'wx');
        const list = [];
        const walk = (dir, rel, depth) => {
          if (depth > 12) return;
          let entries = [];
          try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
          for (const ent of entries) {
            const childRel = rel ? rel + '/' + ent.name : ent.name;
            if (ent.isDirectory()) walk(path.join(dir, ent.name), childRel, depth + 1);
            else if (ent.isFile()) list.push(childRel);
          }
        };
        walk(baseDir, '', 0);
        send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(list));
        return;
      }

      // ---- 微信小游戏：从本机微信导入的运行数据（/wxgame-usr-list/<id>.json、/wxgame-usr/<id>/<路径>）----
      m = /^\/wxgame-usr-list\/([a-z0-9_\-]+)\.json$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        const list = [];
        if (game && game.kind === 'wxgame') {
          const usrRoot = path.join(store.gameDir(game.id), 'wxdata', 'usr');
          const walk = (dir, rel, depth) => {
            if (depth > 12) return;
            let entries = [];
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const ent of entries) {
              const childRel = rel ? rel + '/' + ent.name : ent.name;
              if (ent.isDirectory()) walk(path.join(dir, ent.name), childRel, depth + 1);
              else if (ent.isFile()) list.push(childRel);
            }
          };
          walk(usrRoot, '', 0);
        }
        send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(list));
        return;
      }
      // 运行数据（usr）文件大小表：插件会校验缓存文件大小（stat），需要返回真实字节数
      m = /^\/wxgame-usr-sizes\/([a-z0-9_\-]+)\.json$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        const sizes = {};
        if (game && game.kind === 'wxgame') {
          const usrRoot = path.join(store.gameDir(game.id), 'wxdata', 'usr');
          const walk = (dir, rel, depth) => {
            if (depth > 12) return;
            let entries = [];
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const ent of entries) {
              const childRel = rel ? rel + '/' + ent.name : ent.name;
              if (ent.isDirectory()) walk(path.join(dir, ent.name), childRel, depth + 1);
              else if (ent.isFile()) {
                try { sizes[childRel] = fs.statSync(path.join(dir, ent.name)).size; } catch { /* ignore */ }
              }
            }
          };
          walk(usrRoot, '', 0);
        }
        send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(sizes));
        return;
      }
      // 包内文件大小表（引擎插件 stat / getFileSize 分包文件时使用）
      m = /^\/wxgame-sizes\/([a-z0-9_\-]+)\.json$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        const sizes = {};
        if (game && game.kind === 'wxgame') {
          const wxRoot = path.join(store.gameDir(game.id), 'wx');
          const walk = (dir, rel, depth) => {
            if (depth > 12) return;
            let entries = [];
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const ent of entries) {
              const childRel = rel ? rel + '/' + ent.name : ent.name;
              if (ent.isDirectory()) walk(path.join(dir, ent.name), childRel, depth + 1);
              else if (ent.isFile()) {
                try { sizes[childRel] = fs.statSync(path.join(dir, ent.name)).size; } catch { /* ignore */ }
              }
            }
          };
          walk(wxRoot, '', 0);
        }
        send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(sizes));
        return;
      }

      // 包内 .br 文件按需解压：旧版引擎插件把数据分包按未压缩文件名（如 xxx.bin.txt）读取时，
      // 运行时垫片会映射到实际存在的 xxx.bin.br 并从这里取解压后的字节
      const wxbr = /^\/wxgame-br(?:-b64|-meta)?\/([a-z0-9_\-]+)\/(.*)$/i.exec(pathname);
      if (wxbr) {
        const kind = pathname.startsWith('/wxgame-br-meta/') ? 'meta' : (pathname.startsWith('/wxgame-br-b64/') ? 'b64' : 'raw');
        const game = store.getGame(wxbr[1]);
        if (!game || game.kind !== 'wxgame') {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        const baseDir = path.resolve(path.join(store.gameDir(game.id), 'wx'));
        let target;
        try { target = path.resolve(baseDir, wxbr[2] || ''); } catch { target = ''; }
        if (!target || (target !== baseDir && !target.startsWith(baseDir + path.sep))) {
          send(res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden');
          return;
        }
        const key = game.id + '/' + path.relative(baseDir, target);
        let entry = wxBrCache.get(key);
        if (!entry) {
          try {
            const stat = fs.statSync(target);
            if (!stat.isFile() || stat.size > 128 * 1024 * 1024) throw new Error('bad file');
            const data = zlib.brotliDecompressSync(fs.readFileSync(target));
            entry = { data };
            wxBrCache.set(key, entry);
            wxBrCacheBytes += data.length;
            while (wxBrCacheBytes > WX_BR_CACHE_MAX && wxBrCache.size > 1) {
              const oldest = wxBrCache.keys().next().value;
              wxBrCacheBytes -= wxBrCache.get(oldest).data.length;
              wxBrCache.delete(oldest);
            }
          } catch {
            send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
            return;
          }
        }
        if (kind === 'meta') {
          send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify({ size: entry.data.length }));
        } else if (kind === 'b64') {
          send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify({ b64: entry.data.toString('base64') }));
        } else {
          send(res, 200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': entry.data.length,
            'Cache-Control': 'no-cache',
            'Access-Control-Allow-Origin': '*',
          }, req.method === 'HEAD' ? undefined : entry.data);
        }
        return;
      }

      const wxusrm = /^\/wxgame-usr\/([a-z0-9_\-]+)\/(.*)$/i.exec(pathname);
      if (wxusrm) {
        const game = store.getGame(wxusrm[1]);
        if (!game || game.kind !== 'wxgame') {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        serveStaticFile(req, res, path.join(store.gameDir(game.id), 'wxdata', 'usr'), wxusrm[2] || '');
        return;
      }

      // ---- 微信小游戏：原始二进制读取（同步 XHR + x-user-defined 逐字节映射，比 base64 JSON 快很多）----
      const wxrawm = /^\/wxgame(?:-usr)?-raw\/([a-z0-9_\-]+)\/(.*)$/i.exec(pathname);
      if (wxrawm) {
        const game = store.getGame(wxrawm[1]);
        if (!game || game.kind !== 'wxgame') {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        const isUsr = pathname.startsWith('/wxgame-usr-raw/');
        const baseDir = path.resolve(isUsr ? path.join(store.gameDir(game.id), 'wxdata', 'usr') : path.join(store.gameDir(game.id), 'wx'));
        serveStaticFile(req, res, baseDir, wxrawm[2] || '');
        return;
      }

      // ---- 微信小游戏：base64 读取（运行时垫片做同步二进制读取用，避免文本编码破坏字节）----
      const wxbm = /^\/wxgame(?:-usr)?-b64\/([a-z0-9_\-]+)\/(.*)$/i.exec(pathname);
      if (wxbm) {
        const game = store.getGame(wxbm[1]);
        if (!game || game.kind !== 'wxgame') {
          send(res, 404, { 'Content-Type': 'application/json; charset=utf-8' }, '{}');
          return;
        }
        const isUsr = pathname.startsWith('/wxgame-usr-b64/');
        const baseDir = path.resolve(isUsr ? path.join(store.gameDir(game.id), 'wxdata', 'usr') : path.join(store.gameDir(game.id), 'wx'));
        const target = path.resolve(baseDir, String(wxbm[2] || '').replace(/^\/+/, ''));
        if (!(target === baseDir || target.startsWith(baseDir + path.sep))) {
          send(res, 403, { 'Content-Type': 'application/json; charset=utf-8' }, '{}');
          return;
        }
        try {
          const stat = fs.statSync(target);
          if (!stat.isFile() || stat.size > 80 * 1024 * 1024) throw new Error('bad file');
          const b64 = fs.readFileSync(target).toString('base64');
          send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify({ b64 }));
        } catch {
          send(res, 404, { 'Content-Type': 'application/json; charset=utf-8' }, '{}');
        }
        return;
      }

      // ---- 微信小游戏：解包后的游戏包文件（/wxgame/<id>/game.js、__plugin__/...、res/...）----
      const wxm = /^\/wxgame\/([a-z0-9_\-]+)\/(.*)$/i.exec(pathname);
      if (wxm) {
        const game = store.getGame(wxm[1]);
        if (!game || game.kind !== 'wxgame') {
          send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
          return;
        }
        const rel = wxm[2] || '';
        const baseDir = path.join(store.gameDir(game.id), 'wx');
        serveStaticFile(req, res, baseDir, rel);
        return;
      }

      m = /^\/play\/([a-z0-9_\-]+)$/i.exec(pathname);
      if (m) {
        const game = store.getGame(m[1]);
        if (!game) {
          send(res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, '<!doctype html><meta charset="utf-8"><body style="background:#0c1210;color:#fff;font-family:sans-serif;padding:40px">没有找到这个本地游戏。</body>');
          return;
        }
        const engineParam = url.searchParams.get('engine');
        const embed = url.searchParams.get('embed') === '1';
        let engine;
        if (game.kind === 'wxgame') engine = 'wxgame';
        else engine = engineParam === 'ruffle' ? 'ruffle' : engineParam === 'h5' ? 'h5' : 'flash';
        let html;
        if (engine === 'wxgame') {
          html = wxgamePlayHtml(game, wxPrefetchList(store, game), wxPrecompileList(store, game));
        } else if (engine === 'h5') {
          const state = loadH5(game.id);
          const entryRec = state && (state.index.byKey.get(state.map.entryKey) || state.index.byBase.get(state.map.entryKey));
          if (!entryRec) {
            send(res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, '<!doctype html><meta charset="utf-8"><body style="background:#0c1210;color:#fff;font-family:sans-serif;padding:40px">H5 游戏资源缺失，请重新保存。</body>');
            return;
          }
          const entrySrc = `/h5/${game.id}/${entryRec.host}${entryRec.pathname}${entryRec.search || ''}`;
          html = h5PlayHtml(game, entrySrc);
        } else {
          html = engine === 'ruffle' ? rufflePlayHtml(game, { embed }) : flashPlayHtml(game, { embed });
        }
        send(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, req.method === 'HEAD' ? undefined : html);
        return;
      }

      if (pathname.startsWith('/ruffle/')) {
        const name = pathname.slice('/ruffle/'.length);
        if (!/^[a-z0-9_.\-]+$/i.test(name) || name.includes('..')) {
          send(res, 400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Bad path');
          return;
        }
        const filePath = path.join(vendorDir, name);
        if (!filePath.startsWith(vendorDir + path.sep)) {
          send(res, 400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Bad path');
          return;
        }
        serveFile(res, filePath, { cache: 'public, max-age=86400' });
        return;
      }

      send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
    } catch (error) {
      send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Internal error: ' + error.message);
    }
  });

  return {
    server,
    get port() {
      return port;
    },
    start(preferredPort) {
      return new Promise((resolve, reject) => {
        const tryListen = (p) => {
          const onError = (err) => {
            // 预先选好的端口如果恰好被占用，就退回随机端口，不影响启动
            if (p && err && err.code === 'EADDRINUSE') { server.removeListener('error', onError); tryListen(0); return; }
            reject(err);
          };
          server.once('error', onError);
          server.listen(p, '127.0.0.1', () => {
            server.removeListener('error', onError);
            port = server.address().port;
            resolve(port);
          });
        };
        tryListen(preferredPort || 0);
      });
    },
    stop() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
    urlFor(pathname) {
      return `http://127.0.0.1:${port}${pathname}`;
    },
  };
}

module.exports = { createLocalServer, placeholderCoverSvg, escapeHtml };
