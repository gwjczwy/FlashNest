'use strict';

/**
 * 键盘虚拟摇杆的「真实触摸注入」。
 *
 * 背景：小游戏里由页面脚本自己 dispatch/emit 出来的合成触摸事件，部分引擎（尤其是 Unity 小游戏）
 * 只当成「点了一下」——人物转个方向或走两步就停；只有浏览器原生输入管线送进来的 touch 事件
 * （isTrusted=true）才会被这些引擎当成长按拖动。页面自己造的 TouchEvent 无法伪造 isTrusted。
 *
 * 做法：微信小游戏播放窗口加载了 wxplay-preload.js，页面里的方向键摇杆通过它把 start/move/end
 * 发给主进程；主进程用 webContents.debugger 走 Chromium DevTools 协议的
 * Input.dispatchTouchEvent 把事件注入到该窗口，效果与真实手指触摸完全一致
 * （兼容 Unity / Cocos / Laya 等所有引擎，不针对任何单个游戏）。
 * 如果调试通道不可用（例如窗口已打开 DevTools），探针返回 false，渲染层里的垫片会自动退回
 * 页面内合成触摸的兜底方案。
 */

const attached = new WeakSet();
const queues = new WeakMap();

/** 是否是微信小游戏播放窗口的地址（/play/<id>?engine=wxgame） */
function isWxPlayUrl(url) {
  const s = String(url || '');
  return /\/play\/[^/?#]+\?/.test(s) && /[?&]engine=wxgame(?:&|#|$)/.test(s);
}

/**
 * 把摇杆指令翻译成 DevTools 协议 Input.dispatchTouchEvent 的参数。
 * phase: 'start' | 'move' | 'end' | 'cancel'；x/y 为窗口视口内的 CSS 像素坐标。
 * 返回 null 表示参数无效、无需发送。
 */
function buildTouchCommand(phase, x, y) {
  const TOUCH_ID = 1;
  if (phase === 'start' || phase === 'move') {
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
    return { type: phase === 'start' ? 'touchStart' : 'touchMove', touchPoints: [{ x: nx, y: ny, id: TOUCH_ID }] };
  }
  if (phase === 'end') return { type: 'touchEnd', touchPoints: [] };
  if (phase === 'cancel') return { type: 'touchCancel', touchPoints: [] };
  return null;
}

function ensureAttached(wc) {
  if (!wc || wc.isDestroyed()) return false;
  if (attached.has(wc)) return true;
  const dbg = wc.debugger;
  try {
    if (!dbg.isAttached()) dbg.attach('1.3');
  } catch {
    try {
      if (!dbg.isAttached()) dbg.attach('1.2');
    } catch {
      return false;
    }
  }
  attached.add(wc);
  try {
    dbg.once('detach', () => attached.delete(wc));
  } catch { /* ignore */ }
  return true;
}

/** 同一个窗口的触摸指令按顺序串行发送，避免多条 dispatchTouchEvent 并发乱序。 */
function sendCommand(wc, method, params) {
  const prev = queues.get(wc) || Promise.resolve();
  const next = prev.then(() => {
    if (!attached.has(wc) || wc.isDestroyed()) return undefined;
    return wc.debugger.sendCommand(method, params);
  }).catch(() => {});
  queues.set(wc, next);
  return next;
}

function registerWxTouchIpc(ipcMain = require('electron').ipcMain) {
  if (!ipcMain) return;

  // 探针：告诉页面「本窗口是否支持真实触摸注入」
  ipcMain.handle('wxplay:touch-probe', (event) => {
    const wc = event.sender;
    if (!isWxPlayUrl(wc.getURL())) return false;
    return ensureAttached(wc);
  });

  // 摇杆指令：{ phase: 'start' | 'move' | 'end' | 'cancel', x, y }
  ipcMain.on('wxplay:touch', (event, payload) => {
    const wc = event.sender;
    if (!payload || !isWxPlayUrl(wc.getURL())) return;
    const cmd = buildTouchCommand(String(payload.phase || ''), payload.x, payload.y);
    if (!cmd) return;
    if (!ensureAttached(wc)) return;
    sendCommand(wc, 'Input.dispatchTouchEvent', cmd);
  });
}

module.exports = { registerWxTouchIpc, isWxPlayUrl, buildTouchCommand };
