'use strict';

/**
 * 操作指南悬浮窗页面：由本地 HTTP 服务提供给独立的无边框小窗，
 * 内容来自保存游戏时从游戏页面抽取的 guide（离线可用）。
 */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderRow(row) {
  const keys = Array.isArray(row && row.keys) ? row.keys.filter(Boolean) : [];
  const text = row && row.text ? String(row.text) : '';
  if (!keys.length && !text) return '';
  const keyHtml = keys.length ? `<span class="keys">${keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('')}</span>` : '';
  const textHtml = text ? `<span class="row-text">${escapeHtml(text)}</span>` : '';
  return `<div class="row">${keyHtml}${textHtml}</div>`;
}

function renderSection(section) {
  const rows = Array.isArray(section && section.rows) ? section.rows : [];
  const body = rows.map(renderRow).filter(Boolean).join('');
  if (!body) return '';
  return `<section class="card">
    <h2>${escapeHtml(section.title || '操作指南')}</h2>
    ${body}
  </section>`;
}

function renderGuideHtml(game) {
  const title = String((game && game.title) || '小游戏');
  const category = String((game && game.category) || '其他');
  const siteName = String((game && game.source && game.source.siteName) || '');
  const sections = (game && game.guide && Array.isArray(game.guide.sections)) ? game.guide.sections : [];
  const content = sections.map(renderSection).filter(Boolean).join('');

  const emptyCard = `<section class="card empty">
      <div class="empty-ico" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/><path d="M8 7.5h8M8 11h5"/></svg>
      </div>
      <h2>这个游戏没有附带文字说明</h2>
      <p class="empty-text">游戏页面里没有找到操作指南。进入游戏后跟着画面提示操作即可；键盘控制方向、鼠标点击按钮是最常见的玩法。</p>
    </section>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>操作指南 · ${escapeHtml(title)}</title>
<style>
  :root {
    --bg: #f4f8f5;
    --card: #ffffff;
    --line: #e1ece5;
    --ink: #1f2e27;
    --muted: #6d8077;
    --accent: #1f9d55;
    --accent-soft: #eaf6ee;
    --accent-line: #bfe3cd;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    background: var(--bg);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
    font-size: 13px;
    line-height: 1.6;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-radius: 12px;
  }
  .topbar {
    flex: 0 0 auto;
    height: 38px;
    padding: 0 6px 0 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: #ffffff;
    border-bottom: 1px solid var(--line);
    -webkit-app-region: drag;
    user-select: none;
  }
  .topbar-label {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: #2f5d48;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
    flex: 0 0 auto;
  }
  .close {
    -webkit-app-region: no-drag;
    width: 26px; height: 26px;
    border: 0; border-radius: 8px;
    background: transparent;
    color: #6d8077;
    font-size: 13px; line-height: 1;
    cursor: pointer;
    flex: 0 0 auto;
  }
  .close:hover { background: #edf4ef; color: #22372d; }
  .page {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 12px 12px 18px;
  }
  .page::-webkit-scrollbar { width: 8px; }
  .page::-webkit-scrollbar-track { background: transparent; }
  .page::-webkit-scrollbar-thumb { background: #cfe0d5; border-radius: 8px; border: 2px solid var(--bg); }
  .page::-webkit-scrollbar-thumb:hover { background: #b4cfbf; }
  .hero {
    background: linear-gradient(160deg, #ffffff 0%, #f3fbf6 100%);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 13px 14px 12px;
    margin-bottom: 10px;
    box-shadow: 0 6px 16px rgba(23, 62, 43, 0.05);
  }
  .hero-kicker {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.12em;
    color: var(--accent);
    margin-bottom: 4px;
  }
  .hero h1 {
    margin: 0;
    font-size: 17px;
    line-height: 1.35;
    font-weight: 700;
    word-break: break-word;
  }
  .hero-meta {
    margin-top: 6px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    color: var(--muted);
    font-size: 11.5px;
  }
  .hero-meta span {
    background: #eef5f0;
    border: 1px solid #e0ece4;
    border-radius: 999px;
    padding: 1px 8px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 12px 14px;
    margin-bottom: 10px;
    box-shadow: 0 4px 14px rgba(23, 62, 43, 0.04);
  }
  .card h2 {
    margin: 0 0 8px;
    font-size: 13px;
    font-weight: 700;
    color: #1e4634;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .card h2::before {
    content: "";
    width: 3px;
    height: 13px;
    border-radius: 3px;
    background: var(--accent);
    flex: 0 0 auto;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    padding: 5px 0;
    border-top: 1px dashed #e7f0ea;
  }
  .row:first-of-type { border-top: 0; padding-top: 0; }
  .keys { display: inline-flex; flex-wrap: wrap; gap: 4px; }
  kbd {
    display: inline-flex;
    align-items: center;
    min-height: 22px;
    padding: 1px 7px;
    border-radius: 7px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-line);
    border-bottom-width: 2px;
    color: #17663d;
    font-family: "SF Mono", "JetBrains Mono", Menlo, Consolas, "PingFang SC", monospace;
    font-size: 11.5px;
    font-weight: 700;
    white-space: nowrap;
  }
  .row-text {
    color: #2b3c33;
    word-break: break-word;
    flex: 1 1 120px;
  }
  .empty { text-align: center; padding: 22px 16px; }
  .empty-ico {
    width: 44px; height: 44px;
    margin: 0 auto 10px;
    border-radius: 14px;
    background: var(--accent-soft);
    color: var(--accent);
    display: flex; align-items: center; justify-content: center;
  }
  .empty h2 { justify-content: center; margin-bottom: 6px; }
  .empty h2::before { display: none; }
  .empty-text { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
  .hint {
    margin: 12px 2px 0;
    color: #85968d;
    font-size: 11px;
    line-height: 1.6;
    text-align: center;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #121a16;
      --card: #19231d;
      --line: #26352c;
      --ink: #e6f0e9;
      --muted: #93a79b;
      --accent: #49c07f;
      --accent-soft: #1d3327;
      --accent-line: #2c5340;
    }
    .topbar { background: #18221c; }
    .topbar-label { color: #bfe3cd; }
    .close { color: #93a79b; }
    .close:hover { background: #24342b; color: #e6f0e9; }
    .hero { background: linear-gradient(160deg, #1b2620 0%, #17251d 100%); box-shadow: none; }
    .card { box-shadow: none; }
    .card h2 { color: #cdebd9; }
    .hero-meta span { background: #1f2e26; border-color: #2a3d32; }
    .row { border-color: #243329; }
    .row-text { color: #d4e2d9; }
    kbd { color: #9fe3bd; }
    .page::-webkit-scrollbar-thumb { background: #2f4438; border-color: var(--bg); }
  }
</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-label"><span class="dot"></span>操作指南</div>
    <button class="close" id="close" type="button" title="关闭（Esc）" aria-label="关闭">✕</button>
  </header>
  <main class="page">
    <div class="hero">
      <div class="hero-kicker">GAME GUIDE</div>
      <h1>${escapeHtml(title)}</h1>
      <div class="hero-meta">
        ${siteName ? `<span>${escapeHtml(siteName)}</span>` : ''}
        <span>${escapeHtml(category)}</span>
        <span>已保存到本地</span>
      </div>
    </div>
    ${content || emptyCard}
    <p class="hint">拖动标题栏可移到任意位置，窗口会一直浮在游戏上方<br>按右上角 ✕ 或 Esc 关闭</p>
  </main>
  <script>
    document.getElementById('close').addEventListener('click', function () { window.close(); });
  </script>
</body>
</html>`;
}


/**
 * 嵌在游戏窗口右侧的「操作指南」伸缩抽屉（HTML + CSS + JS 片段）。
 * 没有说明内容时返回空字符串；有内容时默认收起成右侧竖排标签，点开从右边滑出。
 */
function guideDrawerAssets(game) {
  const sections = (game && game.guide && Array.isArray(game.guide.sections)) ? game.guide.sections : [];
  const parts = [];
  for (const section of sections) {
    const rows = Array.isArray(section && section.rows) ? section.rows : [];
    const body = rows.map((row) => {
      const keys = Array.isArray(row && row.keys) ? row.keys.filter(Boolean) : [];
      const text = row && row.text ? String(row.text) : '';
      if (!keys.length && !text) return '';
      const keyHtml = keys.length ? keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('') : '';
      const textHtml = text ? `<span class="fg-text">${escapeHtml(text)}</span>` : '';
      return `<div class="fg-row">${keyHtml}${textHtml}</div>`;
    }).filter(Boolean).join('');
    if (!body) continue;
    parts.push(`<section class="fg-sec"><h3>${escapeHtml(section.title || '操作指南')}</h3>${body}</section>`);
  }
  if (!parts.length) return '';
  return `
<style>
#fn-guide-tab{position:fixed;right:0;top:50%;transform:translateY(-50%);z-index:60;display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 5px;border:0;border-radius:10px 0 0 10px;background:rgba(17,26,22,.82);color:#e9f2ec;font:600 11px/1.1 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;cursor:grab;box-shadow:0 6px 16px rgba(0,0,0,.28);backdrop-filter:blur(6px);transition:top .22s ease,left .22s ease,right .22s ease,opacity .18s,background .18s;touch-action:none;user-select:none;-webkit-user-select:none}
#fn-guide-tab:hover{background:rgba(31,157,85,.92)}
#fn-guide-tab.dragging{cursor:grabbing;transition:none;opacity:.94}
#fn-guide-tab.on-left{right:auto;left:0;border-radius:0 10px 10px 0}
#fn-guide-tab svg{width:13px;height:13px;flex:0 0 auto;pointer-events:none}
#fn-guide-tab span{writing-mode:vertical-rl;letter-spacing:1px;pointer-events:none}
#fn-guide-panel{position:fixed;top:0;bottom:0;width:min(252px,78vw);z-index:65;background:rgba(13,21,17,.96);backdrop-filter:blur(12px);color:#e9f2ec;display:flex;flex-direction:column;transition:transform .22s ease;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;text-align:left}
#fn-guide-panel.on-right{right:0;left:auto;border-left:1px solid rgba(255,255,255,.1);box-shadow:-14px 0 34px rgba(0,0,0,.38);transform:translateX(102%)}
#fn-guide-panel.on-left{left:0;right:auto;border-right:1px solid rgba(255,255,255,.1);box-shadow:14px 0 34px rgba(0,0,0,.38);transform:translateX(-102%)}
body.fn-guide-open #fn-guide-panel{transform:translateX(0)}
body.fn-guide-open #fn-guide-tab{opacity:0;pointer-events:none}
#fn-guide-panel .fg-head{display:flex;align-items:center;gap:6px;padding:9px 10px 9px 12px;border-bottom:1px solid rgba(255,255,255,.08);flex:0 0 auto}
#fn-guide-panel .fg-head strong{font-size:12px;letter-spacing:.5px;flex:1}
#fn-guide-panel .fg-head svg{width:14px;height:14px;color:#54dd8c}
#fn-guide-close{width:24px;height:24px;border-radius:7px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.05);color:#dcebe2;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
#fn-guide-close:hover{background:rgba(255,255,255,.14)}
#fn-guide-close svg{width:11px;height:11px;color:inherit}
#fn-guide-panel .fg-body{flex:1;min-height:0;overflow:auto;padding:10px 12px 16px;overscroll-behavior:contain}
#fn-guide-panel .fg-body::-webkit-scrollbar{width:5px}
#fn-guide-panel .fg-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.18);border-radius:999px}
.fg-sec{margin:0 0 12px}
.fg-sec:last-child{margin-bottom:0}
.fg-sec h3{margin:0 0 5px;font-size:11px;font-weight:700;letter-spacing:1px;color:#6fdc9d}
.fg-row{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;margin:5px 0;font-size:11.5px;line-height:1.55;color:#dcebe2}
.fg-row kbd{display:inline-flex;align-items:center;justify-content:center;min-width:20px;padding:1px 5px;border-radius:5px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.16);border-bottom-width:2px;font:600 10px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:#f4faf6;white-space:nowrap}
.fg-row .fg-text{flex:1 1 auto;min-width:0}
.fg-tip{margin:14px 0 0;padding-top:10px;border-top:1px solid rgba(255,255,255,.08);font-size:10.5px;line-height:1.7;color:#8ba398}
</style>
<button id="fn-guide-tab" type="button" aria-label="展开操作指南" aria-expanded="false" title="操作指南">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21V5.5Z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/><path d="M8 7.5h8M8 11h5"/></svg>
  <span>操作指南</span>
</button>
<aside id="fn-guide-panel" aria-hidden="true" aria-label="操作指南">
  <div class="fg-head">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21V5.5Z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/><path d="M8 7.5h8M8 11h5"/></svg>
    <strong>操作指南</strong>
    <button id="fn-guide-close" type="button" aria-label="收起操作指南" title="收起">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
    </button>
  </div>
  <div class="fg-body">
    ${parts.join('')}
    <p class="fg-tip">画面一直黑屏或空白？部分 AS3 / 3D 游戏暂时不被内置兼容内核支持，可以在「设置 → 启动方式」改用本机 Flash 播放器或支持 Flash 的浏览器。</p>
  </div>
</aside>
<script>
(function(){
  var body=document.body;
  var tab=document.getElementById('fn-guide-tab');
  var panel=document.getElementById('fn-guide-panel');
  var close=document.getElementById('fn-guide-close');
  if(!tab||!panel||!close) return;
  var KEY='fn-guide-pos';
  var pos={side:'right',y:0.5};
  try{
    var saved=JSON.parse(localStorage.getItem(KEY)||'null');
    if(saved && (saved.side==='left'||saved.side==='right') && typeof saved.y==='number'){
      pos.side=saved.side;
      pos.y=Math.min(1,Math.max(0,saved.y));
    }
  }catch(e){}
  var dragging=false, moved=false, suppressClick=false, startY=0, startTop=0, curTop=0;
  function tabHeight(){ return tab.offsetHeight || 64; }
  function layout(){
    var vh=window.innerHeight||document.documentElement.clientHeight||600;
    var th=tabHeight();
    var top=Math.round((vh-th)*pos.y);
    top=Math.max(4,Math.min(Math.max(4,vh-th-4),top));
    curTop=top;
    tab.style.top=top+'px';
    tab.style.transform='none';
    tab.classList.toggle('on-left',pos.side==='left');
    panel.classList.toggle('on-left',pos.side==='left');
    panel.classList.toggle('on-right',pos.side!=='left');
  }
  function save(){
    try{ localStorage.setItem(KEY,JSON.stringify({side:pos.side,y:pos.y})); }catch(e){}
  }
  function setOpen(open){
    body.classList.toggle('fn-guide-open',!!open);
    panel.setAttribute('aria-hidden',open?'false':'true');
    tab.setAttribute('aria-expanded',open?'true':'false');
  }
  function endDrag(e){
    if(!dragging) return;
    dragging=false;
    tab.classList.remove('dragging');
    try{ tab.releasePointerCapture(e.pointerId); }catch(_){}
    if(!moved){ setOpen(true); return; }
    suppressClick=true;
    setTimeout(function(){ suppressClick=false; },0);
    var vw=window.innerWidth||800;
    var x=(e && typeof e.clientX==='number') ? e.clientX : null;
    if(x!==null && window.innerWidth) pos.side = x < vw/2 ? 'left' : 'right';
    var vh=window.innerHeight||600;
    pos.y = Math.min(1, Math.max(0, curTop / Math.max(1, vh - tabHeight())));
    layout();
    save();
  }
  tab.addEventListener('pointerdown',function(e){
    if(typeof e.button==='number' && e.button!==0) return;
    dragging=true; moved=false;
    startY=e.clientY; startTop=curTop;
    try{ tab.setPointerCapture(e.pointerId); }catch(_){}
    tab.classList.add('dragging');
    e.preventDefault();
  });
  tab.addEventListener('pointermove',function(e){
    if(!dragging) return;
    var dy=e.clientY-startY;
    if(!moved && Math.abs(dy)>4) moved=true;
    var vh=window.innerHeight||600;
    var th=tabHeight();
    var top=Math.max(4,Math.min(Math.max(4,vh-th-4),startTop+dy));
    curTop=top;
    tab.style.top=top+'px';
  });
  tab.addEventListener('pointerup',endDrag);
  tab.addEventListener('pointercancel',endDrag);
  tab.addEventListener('click',function(){ if(!suppressClick) setOpen(true); });
  window.addEventListener('resize',layout);
  close.addEventListener('click',function(){ setOpen(false); });
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape' && body.classList.contains('fn-guide-open')){ setOpen(false); e.preventDefault(); e.stopPropagation(); }
  },true);
  layout();
})();
</script>`;
}

module.exports = { renderGuideHtml, guideDrawerAssets };
