'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('flashnest', {
  getState: () => invoke('app:state'),
  parseUrl: (url) => invoke('parse:url', { url }),
  saveDraft: (payload) => invoke('library:saveDraft', payload),
  saveSniffed: (payload) => invoke('library:saveSniffed', payload),
  play: (id, options) => invoke('library:play', { id, options: options || {} }),
  updateGame: (id, patch) => invoke('library:update', { id, patch }),
  showGuide: (id) => invoke('library:guide', { id }),
  removeGame: (id) => invoke('library:remove', { id }),
  importSwf: () => invoke('library:importDialog'),
  importSwfPaths: (paths) => invoke('library:importPaths', { paths }),
  chooseExecutable: (kind) => invoke('dialog:chooseExecutable', { kind }),
  updatePrefs: (patch) => invoke('prefs:update', patch),
  getRuntimes: () => invoke('runtimes:get'),
  openDataDir: () => invoke('app:openDataDir'),
  openExternal: (url) => invoke('app:openExternal', { url }),
  revealGame: (id) => invoke('library:reveal', { id }),

  sniffList: () => invoke('sniff:list'),
  sniffAdd: (item) => invoke('sniff:add', item),
  sniffClear: () => invoke('sniff:clear'),
  sniffSetContext: (context) => invoke('sniff:context', context),

  wxScan: () => invoke('wx:scan'),
  wxScanCached: () => invoke('wx:scanCached'),
  wxAdd: (appid) => invoke('wx:add', { appid }),
  wxSearch: (query) => invoke('wx:search', { query }),
  wxDownload: (appid, orientation, meta) => invoke('wx:download', { appid, orientation, ...(meta || {}) }),
  wxRemoteAccount: () => invoke('wx:remoteAccount'),
  wxRemoteLogin: () => invoke('wx:remoteLogin'),
  wxRemoteLoginPoll: (gen) => invoke('wx:remoteLoginPoll', { gen }),
  wxRemoteLoginCancel: (gen) => invoke('wx:remoteLoginCancel', { gen }),
  wxRemoveCacheEntry: (appid) => invoke('wx:removeCacheEntry', { appid }),
  onSniffFound: (callback) => {
    const listener = (_event, item) => callback(item);
    ipcRenderer.on('sniff:found', listener);
    return () => ipcRenderer.removeListener('sniff:found', listener);
  },

  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});
