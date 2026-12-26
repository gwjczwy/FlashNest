#!/usr/bin/env node
'use strict';
/**
 * 在 third_party/wx-dump 源码上打补丁并编译 wx-dump 与 wx-login-helper。
 * 用法：npm run prepare:wx-dump （需先克隆 weiguanght/wxapkg-cli 到 third_party/wxapkg-cli）
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const vendor = process.env.WXDUMP_SRC
  ? path.resolve(process.env.WXDUMP_SRC)
  : path.join(root, 'third_party', 'wxapkg-cli', 'vendor', 'wx-dump');
const remoteSrc = path.join(vendor, 'crates', 'wx-dump-remote', 'src');

if (!fs.existsSync(path.join(remoteSrc, 'lib.rs'))) {
  console.error(`未找到 wx-dump 源码：${vendor}\n请先执行：mkdir -p third_party && cd third_party && git clone https://github.com/weiguanght/wxapkg-cli.git`);
  process.exit(1);
}

function replaceOnce(file, from, to) {
  let s = fs.readFileSync(file, 'utf8');
  if (s.includes(to)) return;
  if (!s.includes(from)) {
    console.error(`补丁定位失败：${file} 中找不到 ${from}`);
    process.exit(1);
  }
  s = s.replace(from, to);
  fs.writeFileSync(file, s);
}

replaceOnce(path.join(remoteSrc, 'lib.rs'), 'mod appstore_device;', 'pub mod appstore_device;');
const ads = path.join(remoteSrc, 'appstore_device.rs');
replaceOnce(ads, 'pub(crate) struct DeviceSubscription {', 'pub struct DeviceSubscription {');
replaceOnce(ads, 'pub(crate) fn connect(', 'pub fn connect(');
replaceOnce(ads, 'pub(crate) fn ensure_ready(', 'pub fn ensure_ready(');

const binDir = path.join(remoteSrc, 'bin');
fs.mkdirSync(binDir, { recursive: true });
fs.copyFileSync(
  path.join(root, 'scripts', 'wx-dump-helper', 'wx-login-helper.rs'),
  path.join(binDir, 'wx-login-helper.rs'),
);

for (const args of [
  ['build', '--release', '-p', 'wx-dump-cli', '--bin', 'wx-dump', '--locked'],
  ['build', '--release', '-p', 'wx-dump-remote', '--bin', 'wx-login-helper'],
]) {
  console.log('cargo', args.join(' '));
  const r = spawnSync('cargo', args, { cwd: vendor, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
}
console.log('完成：wx-dump 与 wx-login-helper 已编译到', path.join(vendor, 'target', 'release'));
