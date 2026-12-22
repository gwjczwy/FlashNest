'use strict';

/**
 * 生成应用图标：src/assets/icon.png 供窗口使用，build/ 下的 png / ico / icns 供 electron-builder 打包。
 * 依赖：sharp、png-to-ico；macOS 上额外用系统自带的 iconutil 生成 .icns。
 * 运行：npm run icons
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');
const pngToIcoModule = require('png-to-ico');

const ROOT = path.resolve(__dirname, '..');
const SRC_ASSETS = path.join(ROOT, 'src', 'assets');
const BUILD_DIR = path.join(ROOT, 'build');
const pngToIco = pngToIcoModule.default || pngToIcoModule;

// 与侧栏品牌标记同一套造型：绿色圆角方块 + 白色 F + 黄色播放三角
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#45e089"/>
      <stop offset="0.5" stop-color="#1fae56"/>
      <stop offset="1" stop-color="#0a6e34"/>
    </linearGradient>
    <linearGradient id="shine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.32"/>
      <stop offset="0.55" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.82" cy="0.12" r="0.7">
      <stop offset="0" stop-color="#b7ffd2" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#b7ffd2" stop-opacity="0"/>
    </radialGradient>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="1.3" stdDeviation="1.3" flood-color="#053d1d" flood-opacity="0.35"/>
    </filter>
  </defs>
  <rect x="2" y="2" width="60" height="60" rx="17" fill="url(#bg)"/>
  <rect x="2" y="2" width="60" height="60" rx="17" fill="url(#glow)"/>
  <rect x="2" y="2" width="60" height="32" rx="17" fill="url(#shine)"/>
  <rect x="3.2" y="3.2" width="57.6" height="57.6" rx="15.8" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="0.9"/>
  <g filter="url(#soft)">
    <path d="M17.5 15h24.2v9.6H29.8v6.6H39.6v9.2h-9.8V49H17.5V15Z" fill="#ffffff"/>
    <path d="M43.2 37.6v11.2a.8.8 0 0 0 1.22.68l9.1-5.6a.8.8 0 0 0 0-1.36l-9.1-5.6a.8.8 0 0 0-1.22.68Z" fill="#ffe08a"/>
  </g>
</svg>`;

async function renderPng(size, outPath) {
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  await sharp(Buffer.from(ICON_SVG), { density: 384 })
    .resize(size, size, { kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toFile(outPath);
}

async function makeIcns(masterPng) {
  if (process.platform !== 'darwin') return false;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'flashnest-iconset-'));
  const iconset = path.join(tmp, 'icon.iconset');
  await fsp.mkdir(iconset, { recursive: true });
  const specs = [
    [16, 'icon_16x16.png'],
    [32, 'icon_16x16@2x.png'],
    [32, 'icon_32x32.png'],
    [64, 'icon_32x32@2x.png'],
    [128, 'icon_128x128.png'],
    [256, 'icon_128x128@2x.png'],
    [256, 'icon_256x256.png'],
    [512, 'icon_256x256@2x.png'],
    [512, 'icon_512x512.png'],
    [1024, 'icon_512x512@2x.png'],
  ];
  for (const [size, name] of specs) {
    await sharp(masterPng).resize(size, size, { kernel: 'lanczos3' }).png().toFile(path.join(iconset, name));
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(BUILD_DIR, 'icon.icns')]);
  fs.rmSync(tmp, { recursive: true, force: true });
  return true;
}

async function main() {
  const master = path.join(BUILD_DIR, 'icon.png');
  await renderPng(1024, master);
  await renderPng(512, path.join(SRC_ASSETS, 'icon.png'));
  await renderPng(256, path.join(SRC_ASSETS, 'icon-256.png'));

  const ico = await pngToIco(master);
  await fsp.writeFile(path.join(BUILD_DIR, 'icon.ico'), ico);

  const madeIcns = await makeIcns(master).catch((error) => {
    console.warn('生成 .icns 失败（不影响其它平台）：', error.message);
    return false;
  });

  console.log('图标已生成：');
  for (const rel of ['build/icon.png', 'build/icon.ico', 'src/assets/icon.png', 'src/assets/icon-256.png', ...(madeIcns ? ['build/icon.icns'] : [])]) {
    const p = path.join(ROOT, rel);
    console.log(`  ${rel}  ${(fs.statSync(p).size / 1024).toFixed(1)} KB`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
