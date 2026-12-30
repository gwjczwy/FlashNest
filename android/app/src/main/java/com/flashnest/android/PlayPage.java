package com.flashnest.android;

/** 本地播放页 HTML：Ruffle 内核 + 方向键 + 自定义虚拟按键 + 静音按钮。 */
public class PlayPage {

    private static String esc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;").replace("'", "&#39;");
    }

    private static String jsStr(String s) {
        if (s == null) return "\"\"";
        String t = s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "").replace("<", "\\u003c");
        return "\"" + t + "\"";
    }

    /** 生成 SWF 播放页。swfUrl 为本地服务上的游戏地址（如 /g/<id>/game.swf）。 */
    public static String swfHtml(Game game, String swfUrl) {
        StringBuilder b = new StringBuilder(16000);
        b.append("<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n");
        b.append("<meta charset=\"utf-8\">\n");
        b.append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no\">\n");
        b.append("<title>").append(esc(game.title)).append(" · FlashNest</title>\n");
        b.append("<style>\n");
        b.append("html,body{margin:0;height:100%;background:#0b100e;overflow:hidden;-webkit-user-select:none;user-select:none;touch-action:none}\n");
        b.append("#stage{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#0b100e}\n");
        b.append("#stage ruffle-player{position:absolute;inset:0;width:100%;height:100%;display:block}\n");
        b.append("#loading{position:fixed;inset:0;display:flex;flex-direction:column;gap:14px;align-items:center;justify-content:center;color:#b9c9c0;font:14px/1.6 -apple-system,\"PingFang SC\",sans-serif;pointer-events:none;transition:opacity .3s}\n");
        b.append("#loading.hide{opacity:0}\n");
        b.append(".spinner{width:30px;height:30px;border-radius:50%;border:3px solid rgba(255,255,255,.14);border-top-color:#43d67c;animation:spin .9s linear infinite}\n");
        b.append("@keyframes spin{to{transform:rotate(360deg)}}\n");
        b.append("#err{position:fixed;inset:0;display:none;align-items:center;justify-content:center;padding:24px;text-align:center;color:#ffd9d9;font:14px/1.8 -apple-system,\"PingFang SC\",sans-serif;white-space:pre-wrap}\n");
        // 顶部按钮
        b.append("#topbar{position:fixed;right:10px;top:10px;z-index:40;display:flex;gap:8px}\n");
        b.append(".tbtn{height:36px;min-width:36px;padding:0 10px;border-radius:999px;border:1px solid rgba(255,255,255,.18);background:rgba(15,22,19,.72);color:#e9f2ec;font:13px/1 -apple-system,\"PingFang SC\",sans-serif;display:inline-flex;align-items:center;justify-content:center;backdrop-filter:blur(6px)}\n");
        b.append(".tbtn.on{border-color:rgba(240,120,120,.75);color:#ffd9d9}\n");
        b.append(".tbtn:active{transform:scale(.95)}\n");
        // 虚拟按键
        b.append("#pad{position:fixed;left:0;right:0;bottom:0;z-index:30;pointer-events:none}\n");
        b.append(".vk{pointer-events:auto;position:absolute;display:flex;align-items:center;justify-content:center;border-radius:50%;background:rgba(255,255,255,.10);border:1.5px solid rgba(255,255,255,.28);color:#fff;font:600 15px/1 -apple-system,\"PingFang SC\",sans-serif;box-sizing:border-box;touch-action:none;-webkit-tap-highlight-color:transparent}\n");
        b.append(".vk.down{background:rgba(67,214,124,.45);border-color:rgba(67,214,124,.9)}\n");
        b.append(".vk.arrow{width:58px;height:58px;font-size:20px}\n");
        b.append("#dpad{position:fixed;left:14px;bottom:14px;width:190px;height:190px;z-index:31;pointer-events:none}\n");
        b.append("#dpad .vk.u{left:66px;top:0}\n#dpad .vk.l{left:0;top:66px}\n#dpad .vk.r{left:132px;top:66px}\n#dpad .vk.d{left:66px;top:132px}\n");
        b.append("#vkeys{position:fixed;right:14px;bottom:14px;width:180px;z-index:31;display:flex;flex-wrap:wrap-reverse;justify-content:flex-end;gap:10px;pointer-events:none}\n");
        b.append("#vkeys .vk{position:relative;min-width:64px;height:52px;padding:0 12px;border-radius:16px;font-size:14px}\n");
        // 设置面板
        b.append("#panel{position:fixed;inset:0;z-index:60;display:none;background:rgba(4,8,7,.72);align-items:center;justify-content:center;padding:18px}\n");
        b.append("#panel.show{display:flex}\n");
        b.append("#panel .box{width:100%;max-width:420px;max-height:86%;overflow:auto;border-radius:16px;background:#111a16;border:1px solid rgba(255,255,255,.12);padding:16px;color:#e9f2ec;font:14px/1.6 -apple-system,\"PingFang SC\",sans-serif;box-sizing:border-box}\n");
        b.append("#panel h3{margin:0 0 10px;font-size:16px}\n");
        b.append("#panel .row{display:flex;gap:8px;margin:8px 0;align-items:center}\n");
        b.append("#panel input{flex:1;min-width:0;height:38px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:#0b100e;color:#e9f2ec;padding:0 10px;font-size:14px;box-sizing:border-box}\n");
        b.append("#panel .pbtn{height:38px;padding:0 12px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:#1b2a22;color:#e9f2ec;font-size:14px}\n");
        b.append("#panel .pbtn.primary{background:#2f6fe0;border-color:#2f6fe0}\n");
        b.append("#panel .pbtn.danger{background:#3a1e1e;border-color:#7a3535;color:#ffd9d9}\n");
        b.append("#panel .hint{color:#8fa69a;font-size:12px;line-height:1.7;margin:6px 0 10px}\n");
        b.append("#panel .krow{display:flex;gap:8px;align-items:center;margin:6px 0}\n");
        b.append("#panel .krow .kn{flex:1;color:#cfe0d6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n");
        b.append("</style>\n</head>\n<body>\n");
        b.append("<div id=\"stage\"></div>\n");
        b.append("<div id=\"loading\"><div class=\"spinner\"></div><span>正在加载游戏…</span></div>\n");
        b.append("<div id=\"err\"></div>\n");
        b.append("<div id=\"topbar\">\n");
        b.append("  <button class=\"tbtn\" id=\"muteBtn\" type=\"button\">静音</button>\n");
        b.append("  <button class=\"tbtn\" id=\"vkBtn\" type=\"button\">按键</button>\n");
        b.append("</div>\n");
        b.append("<div id=\"dpad\">\n");
        b.append("  <button class=\"vk arrow u\" type=\"button\" data-key=\"ArrowUp\" aria-label=\"上\">▲</button>\n");
        b.append("  <button class=\"vk arrow l\" type=\"button\" data-key=\"ArrowLeft\" aria-label=\"左\">◀</button>\n");
        b.append("  <button class=\"vk arrow r\" type=\"button\" data-key=\"ArrowRight\" aria-label=\"右\">▶</button>\n");
        b.append("  <button class=\"vk arrow d\" type=\"button\" data-key=\"ArrowDown\" aria-label=\"下\">▼</button>\n");
        b.append("</div>\n");
        b.append("<div id=\"vkeys\"></div>\n");
        b.append("<div id=\"panel\"><div class=\"box\">\n");
        b.append("  <h3>自定义虚拟按键</h3>\n");
        b.append("  <div class=\"hint\">方向键固定在左下角。这里可以加常用按键（如 a、s、d、w、Space、Enter、Shift、数字）。点游戏画面外的按键即可发按键，适配 Flash 小游戏的操作。</div>\n");
        b.append("  <div id=\"klist\"></div>\n");
        b.append("  <div class=\"row\">\n");
        b.append("    <input id=\"kname\" type=\"text\" placeholder=\"显示名称（如 跳跃）\" autocomplete=\"off\">\n");
        b.append("    <input id=\"kcode\" type=\"text\" placeholder=\"键值（如 Space / a / Enter）\" autocomplete=\"off\">\n");
        b.append("  </div>\n");
        b.append("  <div class=\"row\">\n");
        b.append("    <button class=\"pbtn primary\" id=\"kadd\" type=\"button\">添加按键</button>\n");
        b.append("    <button class=\"pbtn\" id=\"kreset\" type=\"button\">恢复默认</button>\n");
        b.append("    <button class=\"pbtn\" id=\"kclose\" type=\"button\">完成</button>\n");
        b.append("  </div>\n");
        b.append("</div></div>\n");
        b.append("<script src=\"/r/ruffle.js\"></script>\n");
        b.append("<script>\n");
        b.append("window.RufflePlayer = window.RufflePlayer || {};\n");
        b.append("window.RufflePlayer.config = Object.assign({\n");
        b.append("  autoplay: \"on\", unmuteOverlay: \"hidden\", splashScreen: false, letterbox: \"on\",\n");
        b.append("  scale: \"showAll\", forceScale: true, quality: \"high\", allowScriptAccess: true,\n");
        b.append("  openUrlMode: \"confirm\", showSwfDownload: false\n");
        b.append("}, window.RufflePlayer.config || {});\n");
        b.append("(function(){\n");
        b.append("  var loading=document.getElementById('loading');\n");
        b.append("  var stage=document.getElementById('stage');\n");
        b.append("  var errBox=document.getElementById('err');\n");
        b.append("  var playerEl=null;\n");
        b.append("  function fail(msg){ errBox.style.display='flex'; errBox.textContent='游戏加载失败：'+msg; }\n");
        b.append("  function boot(){\n");
        b.append("    try{\n");
        b.append("      var ruffle=window.RufflePlayer.newest();\n");
        b.append("      if(!ruffle) throw new Error('内核尚未就绪');\n");
        b.append("      var player=ruffle.createPlayer();\n");
        b.append("      player.style.width='100%'; player.style.height='100%';\n");
        b.append("      stage.appendChild(player); playerEl=player;\n");
        b.append("      var p=typeof player.load==='function'?player:(typeof player.ruffle==='function'?player.ruffle():player);\n");
        b.append("      var r=p.load({url:").append(jsStr(swfUrl)).append("});\n");
        b.append("      function reportDims(){ try{ var md=p.metadata; if(md&&md.width&&window.FlashNest&&window.FlashNest.setOrientation){ window.FlashNest.setOrientation(md.width, md.height); return true; } }catch(e){} return false; }\n");
        b.append("      if(r&&typeof r.then===\'function\'){ r.then(function(){ loading.classList.add(\'hide\'); for(var n=0;n<20&&!reportDims();n++){ setTimeout(reportDims,300*n); } }).catch(function(e){fail(e&&e.message?e.message:e);}); }\n");
        b.append("      setTimeout(function(){loading.classList.add('hide');},4000);\n");
        b.append("      applyMuted();\n");
        b.append("    }catch(e){ fail(e&&e.message?e.message:e); }\n");
        b.append("  }\n");
        b.append("  function playerTarget(){ return playerEl || document.querySelector('ruffle-player') || document.body; }\n");
        b.append("  // ---------------- 虚拟按键 -> KeyboardEvent ----------------\n");
        b.append("  var KC={ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,' ':32,Space:32,Enter:13,Shift:16,Control:17,Alt:18,Escape:27,Esc:27,Tab:9,Backspace:8,Delete:46,Insert:45,Home:36,End:35,PageUp:33,PageDown:34};\n");
        b.append("  function normKey(k){ k=String(k==null?'':k); if(k==='Space'||k==='spacebar') return ' '; if(k==='Esc') return 'Escape'; return k; }\n");
        b.append("  function codeOf(k){ k=normKey(k); if(k===' ') return 'Space'; if(/^[a-zA-Z]$/.test(k)) return 'Key'+k.toUpperCase(); if(/^[0-9]$/.test(k)) return 'Digit'+k; if(k==='Escape') return 'Escape'; if(k==='Enter') return 'Enter'; if(k.length>1) return k; return ''; }\n");
        b.append("  function keyCodeOf(k){ k=normKey(k); if(KC[k]) return KC[k]; if(/^[a-zA-Z]$/.test(k)) return k.toUpperCase().charCodeAt(0); if(/^[0-9]$/.test(k)) return 48+k.charCodeAt(0)-48; var c=codeOf(k); if(KC[c]) return KC[c]; if(c.indexOf('Key')===0) return 65+c.charCodeAt(3)-65; if(c.indexOf('Digit')===0) return 48+c.charCodeAt(5)-48; return 0; }\n");
        b.append("  function fire(k, down){\n");
        b.append("    var key=normKey(k); var code=codeOf(key); var kc=keyCodeOf(key);\n");
        b.append("    var ev; try{ ev=new KeyboardEvent(down?'keydown':'keyup',{key:key,code:code,bubbles:true,cancelable:true,composed:true}); }catch(e){ ev=document.createEvent('Event'); ev.initEvent(down?'keydown':'keyup',true,true); }\n");
        b.append("    try{ Object.defineProperty(ev,'keyCode',{get:function(){return kc;}}); Object.defineProperty(ev,'which',{get:function(){return kc;}}); }catch(e){}\n");
        b.append("    var t=playerTarget(); try{ t.dispatchEvent(ev); }catch(e){}\n");
        b.append("  }\n");
        b.append("  function bindVk(el, k){\n");
        b.append("    var down=false;\n");
        b.append("    function press(e){ if(e&&e.cancelable) e.preventDefault(); if(down) return; down=true; el.classList.add('down'); fire(k,true); }\n");
        b.append("    function release(e){ if(e&&e.cancelable) e.preventDefault(); if(!down) return; down=false; el.classList.remove('down'); fire(k,false); }\n");
        b.append("    el.addEventListener('touchstart',press,{passive:false});\n");
        b.append("    el.addEventListener('touchend',release,{passive:false});\n");
        b.append("    el.addEventListener('touchcancel',release,{passive:false});\n");
        b.append("    el.addEventListener('mousedown',press);\n");
        b.append("    el.addEventListener('mouseup',release);\n");
        b.append("    el.addEventListener('mouseleave',release);\n");
        b.append("  }\n");
        b.append("  ['ArrowUp','ArrowLeft','ArrowRight','ArrowDown'].forEach(function(k){ var el=document.querySelector('#dpad [data-key=\"'+k+'\"]'); if(el) bindVk(el,k); });\n");
        b.append("  // ---------------- 自定义按键（localStorage 持久化） ----------------\n");
        b.append("  var DEFAULTS=[{name:'跳跃',key:'Space'},{name:'A',key:'a'},{name:'S',key:'s'},{name:'D',key:'d'}];\n");
        b.append("  var VK_KEY='fn_vkeys';\n");
        b.append("  function loadVk(){ try{ var raw=localStorage.getItem(VK_KEY); if(!raw) return DEFAULTS.slice(); var arr=JSON.parse(raw); return (arr&&arr.length)?arr:DEFAULTS.slice(); }catch(e){ return DEFAULTS.slice(); } }\n");
        b.append("  function saveVk(arr){ try{ localStorage.setItem(VK_KEY, JSON.stringify(arr)); }catch(e){} }\n");
        b.append("  function renderVk(){\n");
        b.append("    var host=document.getElementById('vkeys'); host.innerHTML=''; var arr=loadVk();\n");
        b.append("    arr.forEach(function(item){ var el=document.createElement('button'); el.type='button'; el.className='vk'; el.textContent=item.name||item.key; el.title='键值：'+item.key; bindVk(el,item.key); host.appendChild(el); });\n");
        b.append("  }\n");
        b.append("  var panel=document.getElementById('panel');\n");
        b.append("  function renderPanel(){\n");
        b.append("    var list=document.getElementById('klist'); var arr=loadVk(); list.innerHTML='';\n");
        b.append("    arr.forEach(function(item,idx){\n");
        b.append("      var row=document.createElement('div'); row.className='krow';\n");
        b.append("      var n=document.createElement('span'); n.className='kn'; n.textContent=(item.name||'(未命名)')+'  ·  '+item.key; row.appendChild(n);\n");
        b.append("      var del=document.createElement('button'); del.type='button'; del.className='pbtn danger'; del.textContent='删除'; del.onclick=function(){ var a=loadVk(); a.splice(idx,1); saveVk(a); renderPanel(); renderVk(); }; row.appendChild(del);\n");
        b.append("      list.appendChild(row);\n");
        b.append("    });\n");
        b.append("  }\n");
        b.append("  // 虚拟键盘（方向键+自定义按键）默认收起：简单点击/拖拽的 H5、Flash 游戏用不到，点「按键」再展开\n");
        b.append("  var keypadOn=false;\n");
        b.append("  function paintKeypad(){ document.getElementById('dpad').style.display=keypadOn?'block':'none'; document.getElementById('vkeys').style.display=keypadOn?'flex':'none'; }\n");
        b.append("  document.getElementById('vkBtn').onclick=function(){ keypadOn=!keypadOn; if(keypadOn) renderPanel(); paintKeypad(); };\n");
        b.append("  paintKeypad();\n");
        b.append("  document.getElementById('kclose').onclick=function(){ panel.classList.remove('show'); };\n");
        b.append("  document.getElementById('kadd').onclick=function(){\n");
        b.append("    var nm=document.getElementById('kname').value.trim(); var cd=document.getElementById('kcode').value.trim();\n");
        b.append("    if(!cd){ cd=nm; } if(!cd){ return; }\n");
        b.append("    if(!nm) nm=cd; var arr=loadVk(); arr.push({name:nm,key:cd}); saveVk(arr); document.getElementById('kname').value=''; document.getElementById('kcode').value=''; renderPanel(); renderVk();\n");
        b.append("  };\n");
        b.append("  document.getElementById('kreset').onclick=function(){ saveVk(DEFAULTS.slice()); renderPanel(); renderVk(); };\n");
        b.append("  // ---------------- 静音 ----------------\n");
        b.append("  var muted=false;\n");
        b.append("  function applyMuted(){\n");
        b.append("    try{ var p=playerEl; if(p){ try{ p.volume = muted ? 0 : 1; }catch(e){} try{ p.muted = muted; }catch(e){} } }catch(e){}\n");
        b.append("  }\n");
        b.append("  try{ muted = localStorage.getItem('fn_muted')==='1'; }catch(e){}\n");
        b.append("  (function(){ var btn=document.getElementById('muteBtn');\n");
        b.append("    function paint(){ btn.classList.toggle('on', muted); btn.textContent = muted ? '取消静音' : '静音'; }\n");
        b.append("    paint();\n");
        b.append("    btn.onclick=function(){ muted=!muted; try{ localStorage.setItem('fn_muted', muted?'1':'0'); }catch(e){} applyMuted(); paint(); };\n");
        b.append("  })();\n");
        b.append("  renderVk();\n");
        b.append("  if(window.RufflePlayer && typeof window.RufflePlayer.newest==='function'){ boot(); }\n");
        b.append("  else { setTimeout(function(){ if(playerEl) return; try{ boot(); }catch(e){ fail(e&&e.message?e.message:e); } }, 600); }\n");
        b.append("})();\n");
        b.append("</script>\n</body>\n</html>\n");
        return b.toString();
    }

    /** H5 游戏播放页：iframe 指向本地镜像入口。 */
    public static String h5Html(Game game, String entryUrl) {
        StringBuilder b = new StringBuilder(4000);
        b.append("<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n");
        b.append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no\">\n");
        b.append("<title>").append(esc(game.title)).append(" · FlashNest</title>\n");
        b.append("<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}#f{position:fixed;inset:0;width:100%;height:100%;border:0;display:block}</style>\n");
        b.append("</head>\n<body>\n");
        b.append("<iframe id=\"f\" src=\"").append(esc(entryUrl)).append("\" allow=\"autoplay; fullscreen\" allowfullscreen></iframe>\n");
        b.append("</body>\n</html>\n");
        return b.toString();
    }
}
