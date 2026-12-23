'use strict';

const fs = require('node:fs');
const path = require('node:path');

function resolveExecutable(input) {
  if (!input) return '';
  let value = String(input).trim().replace(/^"|"$/g, '');
  if (!value) return '';
  if (value.startsWith('~')) value = path.join(process.env.HOME || process.env.USERPROFILE || '', value.slice(1));
  value = value.replace(/%([^%]+)%/g, (m, name) => process.env[name] || m);
  try {
    if (!fs.existsSync(value)) return '';
    const stat = fs.statSync(value);
    if (stat.isDirectory() && value.toLowerCase().endsWith('.app')) {
      const macos = path.join(value, 'Contents', 'MacOS');
      if (fs.existsSync(macos)) {
        const files = fs.readdirSync(macos).filter((f) => {
          try {
            return fs.statSync(path.join(macos, f)).isFile();
          } catch {
            return false;
          }
        });
        return files.length ? path.join(macos, files[0]) : '';
      }
      return '';
    }
    return stat.isFile() ? value : '';
  } catch {
    return '';
  }
}

function pathCandidates(platform, env) {
  const players = [];
  const browsers = [];
  const win = platform === 'win32';
  const mac = platform === 'darwin';
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || '';
  const roaming = env.APPDATA || '';
  const home = env.USERPROFILE || env.HOME || '';

  if (win) {
    for (const p of [
      { path: path.join(pf, 'Flash Player', 'flashplayer.exe'), name: 'Flash Player 独立播放器' },
      { path: path.join(pf86, 'Flash Player', 'flashplayer.exe'), name: 'Flash Player 独立播放器（32 位）' },
      { path: path.join(env.WINDIR || 'C:\\Windows', 'System32', 'Macromed', 'Flash', 'FlashPlayerProjector.exe'), name: 'Flash Player Projector' },
      { path: path.join(home, 'Desktop', 'flashplayer.exe'), name: 'Flash Player（桌面）' },
      { path: path.join(home, 'Downloads', 'flashplayer.exe'), name: 'Flash Player（下载）' },
      { path: path.join(home, 'Desktop', 'flashplayer_32_sa.exe'), name: 'Flash Player 32 SA' },
    ]) players.push(p);

    for (const p of [
      { path: path.join(local, '360ChromeX', 'Chrome', 'Application', '360ChromeX.exe'), name: '360 极速浏览器 X' },
      { path: path.join(pf, '360', '360ChromeX', 'Chrome', 'Application', '360ChromeX.exe'), name: '360 极速浏览器 X' },
      { path: path.join(pf86, '360', '360Chrome', 'Chrome', 'Application', '360chrome.exe'), name: '360 极速浏览器' },
      { path: path.join(pf86, '360', '360Chrome', 'Chrome', 'Application', '360ChromeX.exe'), name: '360 极速浏览器 X' },
      { path: path.join(pf86, '360', '360se6', 'Application', '360se.exe'), name: '360 安全浏览器' },
      { path: path.join(roaming, '360se6', 'Application', '360se.exe'), name: '360 安全浏览器' },
      { path: path.join(pf86, 'Tencent', 'QQBrowser', 'QQBrowser.exe'), name: 'QQ 浏览器' },
      { path: path.join(local, 'Tencent', 'QQBrowser', 'QQBrowser.exe'), name: 'QQ 浏览器' },
      { path: path.join(pf86, 'SogouExplorer', 'SogouExplorer.exe'), name: '搜狗高速浏览器' },
      { path: path.join(local, 'SogouExplorer', 'SogouExplorer.exe'), name: '搜狗高速浏览器' },
      { path: path.join(pf86, '2345Explorer', '2345Explorer.exe'), name: '2345 加速浏览器' },
    ]) browsers.push(p);
  } else if (mac) {
    for (const p of [
      { path: '/Applications/Flash Player.app', name: 'Flash Player 独立播放器' },
      { path: '/Applications/FlashPlayer.app', name: 'Flash Player' },
      { path: path.join(env.HOME || '', 'Applications/Flash Player.app'), name: 'Flash Player 独立播放器' },
    ]) players.push(p);
    for (const p of [
      { path: '/Applications/360Chrome.app', name: '360 极速浏览器' },
      { path: '/Applications/360极速浏览器.app', name: '360 极速浏览器' },
      { path: '/Applications/360浏览器.app', name: '360 浏览器' },
      { path: '/Applications/QQ浏览器.app', name: 'QQ 浏览器' },
    ]) browsers.push(p);
  }

  return { players, browsers };
}

function scanPathDirs(names, env) {
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  const found = [];
  for (const dir of dirs) {
    for (const name of names) {
      const p = resolveExecutable(path.join(dir, name));
      if (p) found.push(p);
    }
  }
  return found;
}

/**
 * 探测本机可用的 Flash 独立播放器和仍支持 Flash 的浏览器。
 * 只检查常见安装位置与用户手动指定的路径，不遍历整块磁盘。
 */
function detectRuntimes(prefs = {}, { platform = process.platform, env = process.env } = {}) {
  const lists = pathCandidates(platform, env);
  const players = [];
  const browsers = [];
  const seen = new Set();

  const add = (list, item, source) => {
    if (!item.path) return;
    const resolved = resolveExecutable(item.path);
    if (!resolved) return;
    const key = resolved.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ path: resolved, name: item.name, source });
  };

  // 用户手动选择的程序优先显示
  if (prefs.playerPath) add(players, { path: prefs.playerPath, name: customName(prefs.playerPath, '自定义 Flash 播放器') }, 'custom');
  if (prefs.browserPath) add(browsers, { path: prefs.browserPath, name: customName(prefs.browserPath, '自定义 Flash 浏览器') }, 'custom');

  for (const item of lists.players) add(players, item, 'detected');
  for (const item of lists.browsers) add(browsers, item, 'detected');

  if (platform === 'win32') {
    for (const p of scanPathDirs(['flashplayer.exe', 'FlashPlayerProjector.exe'], env)) {
      add(players, { path: p, name: 'Flash Player（PATH）' }, 'detected');
    }
  } else {
    for (const p of scanPathDirs(['flashplayer', 'ruffle'], env)) {
      add(players, { path: p, name: customName(p, 'Flash Player（PATH）') }, 'detected');
    }
  }

  return {
    platform,
    players,
    browsers,
    recommendedPlayer: players[0] || null,
    recommendedBrowser: browsers[0] || null,
    canNativeFlash: players.length > 0 || browsers.length > 0,
  };
}

function customName(filePath, fallback) {
  try {
    const base = path.basename(filePath);
    return base ? `${fallback.split('（')[0]} · ${base}` : fallback;
  } catch {
    return fallback;
  }
}

module.exports = { detectRuntimes, resolveExecutable, pathCandidates };
