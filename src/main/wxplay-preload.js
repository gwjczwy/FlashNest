'use strict';

/**
 * 微信小游戏播放窗口的预加载脚本（sandbox + contextIsolation）。
 * 只向页面暴露键盘虚拟摇杆需要的两个方法，走主进程的真实触摸注入（见 lib/wxtouch.js）。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__wxplayInput', {
  /** 探测本窗口能否注入真实触摸（调试通道是否可用） */
  probe: () => ipcRenderer.invoke('wxplay:touch-probe').then((ok) => ok === true).catch(() => false),
  /** 发送摇杆触摸事件：phase = 'start' | 'move' | 'end' | 'cancel'，x/y 为窗口内 CSS 像素坐标 */
  touch: (phase, x, y) => {
    try { ipcRenderer.send('wxplay:touch', { phase, x, y }); } catch { /* ignore */ }
  },
});
