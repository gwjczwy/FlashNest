'use strict';

/**
 * 生成 README 用的真实界面截图（docs/screenshots/*.png）。
 * 启动真实 Electron 应用，用临时数据目录，真实解析几款 4399 / 7k7k 小游戏并保存到本地，
 * 然后依次截图：首页、解析弹窗、本地游戏、启动引导、兼容内核试玩、在线嗅探、设置。
 *
 * 运行：npm run screenshots（需要联网）
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');

// 截图用的真实游戏页（按顺序保存，后面的页面会排在本地库前面）
const SEEDS = [
  'https://www.7k7k.com/swf/157797.htm',
  'https://www.4399.com/flash/87425.htm',
  'https://www.4399.com/flash/117227.htm',
  'https://www.4399.com/flash/68901.htm',
  'https://www.7k7k.com/swf/27253.htm',
  'https://www.4399.com/flash/17826.htm',
];

const PARSE_DEMO_URL = 'https://www.4399.com/flash/17826.htm';
const ONLINE_DEMO_URL = 'https://www.7k7k.com/swf/27253.htm';

function log(msg) {
  console.log(`[screenshots] ${msg}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 30000, interval = 300, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时（${label}）${last instanceof Error ? '：' + last.message : ''}`);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // 用固定的短路径，避免设置页截图里出现带用户名的家目录或带随机串的临时目录；开始前清掉上次的残留
  const dataDir = process.platform === 'win32'
    ? path.join(process.env.PUBLIC || os.tmpdir(), 'FlashNestShots')
    : '/tmp/FlashNestShots';
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  log(`临时数据目录：${dataDir}`);

  // 软件 WebGL：让兼容内核（Ruffle）有 WebGL 可用，截图中不会出现“硬件加速被禁用”的提示条
  const app = await electron.launch({
    args: [ROOT, '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', `--user-data-dir=${path.join(dataDir, 'userdata')}`],
    cwd: ROOT,
    env: { ...process.env, FLASHNEST_DATA_DIR: dataDir, ELECTRON_DISABLE_SANDBOX: '1' },
    timeout: 40000,
  });

  const win = await app.firstWindow({ timeout: 30000 });
  const shot = async (page, name) => {
    await page.screenshot({ path: path.join(OUT_DIR, name) });
    log(`已截图 ${name}`);
  };

  try {
    await win.waitForSelector('#hero-input', { timeout: 15000 });

    // ---------------------------------------------------- 准备本地库数据（真实解析）
    log('解析并保存示例游戏…');
    const results = await win.evaluate(async (seeds) => {
      const out = [];
      for (const url of seeds) {
        try {
          const res = await window.flashnest.parseUrl(url);
          if (!res || !res.ok) {
            out.push({ url, ok: false, error: res && res.error && res.error.message });
            continue;
          }
          const saved = await window.flashnest.saveDraft({ token: res.draft.token, draft: res.draft });
          out.push({ url, ok: !!(saved && saved.ok), title: saved && saved.game && saved.game.title, duplicate: saved && saved.duplicate, error: saved && saved.error && saved.error.message });
        } catch (error) {
          out.push({ url, ok: false, error: String(error && error.message) });
        }
      }
      return out;
    }, SEEDS);
    for (const r of results) log(`  ${r.ok ? '✓' : '✗'} ${r.url} ${r.title ? '《' + r.title + '》' : ''}${r.duplicate ? '（已存在）' : ''}${r.error ? ' ' + r.error : ''}`);
    const okCount = results.filter((r) => r.ok && !r.duplicate).length;
    if (okCount < 2) throw new Error(`示例游戏保存成功数过少（${okCount}），请检查网络后重试`);

    await win.reload();
    await win.waitForSelector('#hero-input', { timeout: 15000 });
    await waitFor(async () => (await win.locator('#nav-count').textContent()) === String(okCount), { label: '侧栏数量刷新' });
    await sleep(900);

    // ---------------------------------------------------- 01 首页（已有本地游戏）
    await win.evaluate(() => document.querySelector('#main').scrollTo(0, 0));
    await sleep(300);
    await shot(win, '01-home.png');

    // ---------------------------------------------------- 03 本地游戏页
    await win.click('.nav-item[data-nav="local"]');
    await win.waitForSelector('#page-local.active .game-card', { timeout: 8000 });
    await sleep(1200); // 等封面图加载
    await shot(win, '03-local.png');

    // ---------------------------------------------------- 02 解析弹窗（再解析一个页面，只截图不保存）
    await win.click('.nav-item[data-nav="home"]');
    await win.waitForSelector('#hero-input', { timeout: 5000 });
    await win.fill('#hero-input', PARSE_DEMO_URL);
    await win.press('#hero-input', 'Enter');
    const modalShown = await waitFor(async () => (await win.locator('#modal-root .parse-title').count()) > 0, { timeout: 90000, interval: 400, label: '解析结果弹窗' }).then(() => true).catch(() => false);
    if (modalShown) {
      await sleep(700);
      await shot(win, '02-parse-modal.png');
      await win.keyboard.press('Escape');
      await sleep(300);
    } else {
      log('解析弹窗未出现，跳过 02-parse-modal.png');
      await win.keyboard.press('Escape');
    }

    // ---------------------------------------------------- 04 启动引导 + 06 兼容内核试玩
    await win.click('.nav-item[data-nav="local"]');
    await win.waitForSelector('#page-local.active .game-card', { timeout: 8000 });
    await sleep(500);
    log('启动《森林冰火人》…');
    const playWindowPromise = app.waitForEvent('window', { timeout: 25000 }).catch(() => null);
    // 选一个进入画面快的游戏来做兼容内核截图
    const demoCard = win.locator('#local-body .game-card', { has: win.locator('.card-title', { hasText: /^森林冰火人$/ }) }).first();
    const playBtn = (await demoCard.count()) ? demoCard.locator('.card-play-btn') : win.locator('#local-body .card-play-btn').first();
    await playBtn.click();
    const guideShown = await waitFor(async () => (await win.locator('#modal-root [data-guide="compatible"]').count()) > 0, { timeout: 6000, label: '引导弹窗' }).then(() => true).catch(() => false);
    if (guideShown) {
      await sleep(500);
      await shot(win, '04-runtime-guide.png');
      await win.click('#modal-root [data-guide="compatible"]');
    } else {
      log('本机检测到可用 Flash 运行时，未出现引导弹窗；跳过 04-runtime-guide.png');
    }
    const playWin = await playWindowPromise;
    if (playWin) {
      await playWin.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
      await playWin.waitForSelector('ruffle-player', { timeout: 20000 }).catch(() => {});
      log('等待兼容内核渲染画面…');
      await sleep(9000);
      // 截图环境是软件渲染（无 GPU），Ruffle 会在鼠标移入时弹出“启用硬件加速”提示层；
      // 真实有 GPU 的电脑不会出现。截图前把它关掉，避免误导。
      await playWin.locator('#hardware-acceleration-modal .close-modal').click({ timeout: 1500 }).catch(() => {});
      await playWin.evaluate(() => {
        try {
          const root = document.querySelector('ruffle-player') && document.querySelector('ruffle-player').shadowRoot;
          const modal = root && root.getElementById('hardware-acceleration-modal');
          if (modal) modal.classList.add('hidden');
        } catch { /* ignore */ }
      }).catch(() => {});
      await sleep(300);
      await playWin.screenshot({ path: path.join(OUT_DIR, '06-compatible-play.png') });
      log('已截图 06-compatible-play.png');
      await playWin.close().catch(() => {});
    } else {
      log('未打开兼容预览窗口，跳过 06-compatible-play.png');
    }
    await sleep(600);

    // ---------------------------------------------------- 05 在线页 + 嗅探面板
    log('打开在线游戏页…');
    await win.click('.nav-item[data-nav="online"]');
    await win.waitForSelector('#page-online.active', { timeout: 5000 });
    await win.fill('#wb-address', ONLINE_DEMO_URL);
    await win.press('#wb-address', 'Enter');
    const gotSniff = await waitFor(async () => (await win.locator('#sniff-list .sniff-item').count()) > 0, { timeout: 60000, interval: 500, label: '嗅探结果' }).then(() => true).catch(() => false);
    if (gotSniff) {
      log(`嗅探到：${(await win.locator('#sniff-list .sniff-name').allTextContents()).join('、')}`);
      await sleep(900);
      await shot(win, '05-online.png');
    } else {
      log('在线页 60 秒内未嗅探到 SWF，跳过 05-online.png');
      await shot(win, '05-online.png');
    }

    // ---------------------------------------------------- 07 设置页
    await win.click('.nav-item[data-nav="settings"]');
    await win.waitForSelector('#settings-content .settings-wrap', { timeout: 6000 });
    await sleep(500);
    await shot(win, '07-settings.png');

    log('完成，共生成：');
    for (const f of fs.readdirSync(OUT_DIR).filter((n) => n.endsWith('.png')).sort()) {
      const stat = fs.statSync(path.join(OUT_DIR, f));
      log(`  docs/screenshots/${f}  ${(stat.size / 1024).toFixed(0)} KB`);
    }
  } finally {
    await app.close().catch(() => {});
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((error) => {
  console.error('[screenshots] 失败：', error && error.stack ? error.stack : error);
  process.exit(1);
});
