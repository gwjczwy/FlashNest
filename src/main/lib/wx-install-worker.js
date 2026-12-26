'use strict';

/**
 * 微信小游戏安装 worker：解包 wxapkg、复制运行缓存、拷贝引擎插件。
 * 全部同步文件 I/O 放在 worker 线程执行，避免主进程 / 界面卡死。
 */
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const { extractWxapkg, parseWxapkg } = require('./wxapkg');

function copyPlugins(wxDir, providers, pluginPackages) {
  const copied = [];
  for (const provider of providers || []) {
    const info = pluginPackages && pluginPackages[provider];
    if (!info || !info.file) continue;
    try {
      const parsed = parseWxapkg(fs.readFileSync(info.file), { appid: provider });
      const destDir = path.join(wxDir, '__plugin__', provider);
      fs.mkdirSync(destDir, { recursive: true });
      for (const f of parsed.files) {
        if (f.rawName.endsWith('/')) continue;
        if (f.name !== 'plugin.js' && f.name !== 'plugin.json' && !/^[a-z0-9_.-]+$/i.test(f.name)) continue;
        fs.writeFileSync(path.join(destDir, f.name), parsed.buffer.subarray(f.offset, f.offset + f.size));
      }
      if (fs.existsSync(path.join(destDir, 'plugin.js'))) {
        copied.push({ provider, version: info.version, matched: info.matched !== false, declaredVersion: info.declaredVersion || '' });
      }
    } catch {
      // 单个插件失败不影响主流程
    }
  }
  return copied;
}

function dirSize(dir, limit = 400 * 1024 * 1024) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const p = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.isFile()) {
        try { total += fs.statSync(p).size; } catch { /* ignore */ }
        if (total > limit) return total;
      }
    }
  }
  return total;
}

function findPluginPackages(roots, providers) {
  const out = {};
  for (const provider of providers || []) {
    for (const root of roots || []) {
      const dirs = [path.join(root, 'packages', provider), path.join(root, 'packages', '__plugin__', provider)];
      for (const d of dirs) {
        let versions = [];
        try { versions = fs.readdirSync(d).filter((n) => fs.statSync(path.join(d, n)).isDirectory()); } catch { continue; }
        versions.sort((a, b) => String(b).localeCompare(String(a), undefined, { numeric: true }));
        for (const v of versions) {
          const pkg = path.join(d, v, '__PLUGINCODE__.wxapkg');
          if (fs.existsSync(pkg)) { out[provider] = { file: pkg, version: v }; break; }
        }
        if (out[provider]) break;
      }
      if (out[provider]) break;
    }
  }
  return out;
}

function run() {
  const { dir, wxDir, appid, pkgs, usrDir, pluginPackages, roots } = workerData || {};
  fs.mkdirSync(wxDir, { recursive: true });
  let total = 0;
  for (const file of pkgs || []) {
    const res = extractWxapkg(fs.readFileSync(file), { appid, outDir: wxDir });
    total += res.bytes;
  }
  if (!fs.existsSync(path.join(wxDir, 'game.js'))) throw new Error('这个包里没有 game.js，不是微信小游戏');
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(wxDir, 'app-config.json'), 'utf8')); } catch { config = {}; }
  let usrSize = 0;
  try {
    if (usrDir && fs.existsSync(usrDir)) {
      const destUsr = path.join(dir, 'wxdata', 'usr');
      fs.mkdirSync(path.dirname(destUsr), { recursive: true });
      fs.cpSync(usrDir, destUsr, { recursive: true });
      usrSize = dirSize(destUsr);
    }
  } catch { /* 运行数据复制失败不影响游戏本体 */ }
  const providers = Object.values(config.gamePlugins || config.plugins || {}).map((p) => p && p.provider).filter(Boolean);
  const available = Object.assign({}, findPluginPackages(roots || [], providers), pluginPackages || {});
  const copied = copyPlugins(wxDir, providers, available);
  return { ok: true, total, usrSize, config, copied };
}

try {
  parentPort.postMessage(run());
} catch (error) {
  parentPort.postMessage({ ok: false, error: (error && error.message) || '解包小游戏失败' });
}
