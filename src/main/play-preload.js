'use strict';

/**
 * 播放窗口的预加载脚本（sandbox + contextIsolation）。
 * 只向页面暴露「静音」相关的桥：页面上的静音按钮通过它让主进程把当前窗口整体静音
 * （对 Ruffle 内核、H5 iframe、微信小游戏、外部 Flash 插件都生效）。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__flashnestAudio', {
  /** 设置当前窗口是否静音 */
  setMuted: (muted) => {
    try { ipcRenderer.send('play:set-muted', !!muted); } catch { /* ignore */ }
  },
  /** 读取当前窗口的静音状态（同步，仅用于按钮初始状态） */
  getMuted: () => {
    try { return ipcRenderer.sendSync('play:get-muted') === true; } catch { return false; }
  },
});
