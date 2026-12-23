'use strict';

/**
 * FlashNest 端到端冒烟测试：
 * 启动真实 Electron 窗口 → 首页粘贴 4399 链接解析 → 保存到本地 → 本地页搜索/收藏/重命名
 * → 兼容内核离线启动 → 在线页 webview 打开 7k7k 页面并嗅探 → 保存 → 设置页。
 *
 * 运行：npm run test:e2e   （需要联网；可用 KEEP_E2E=1 保留临时数据目录）
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..');
const GAME_4399 = process.env.E2E_4399_URL || 'https://www.4399.com/flash/17826.htm';
const GAME_7K7K = process.env.E2E_7K7K_URL || 'https://www.7k7k.com/swf/27253.htm';
const SHOTS = process.env.E2E_SHOT_DIR || '';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flashnest-e2e-'));

const started = Date.now();
function log(step, extra) {
  const s = ((Date.now() - started) / 1000).toFixed(1).padStart(5, ' ');
  console.log(`[${s}s] ${step}${extra ? ' — ' + extra : ''}`);
}

async function waitFor(fn, { timeout = 15000, interval = 200, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`等待超时（${timeout}ms）：${label}${last instanceof Error ? '；' + last.message : ''}`);
}

async function shot(win, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await win.screenshot({ path: path.join(SHOTS, name) }).catch(() => {});
}

async function getState(win) {
  return win.evaluate(async () => {
    const res = await window.flashnest.getState();
    return { games: res.games || [], prefs: res.prefs, stats: res.stats, runtimes: res.runtimes, serverBase: res.serverBase, appInfo: res.appInfo };
  });
}

async function main() {
  log('启动应用', `数据目录 ${dataDir}`);
  const app = await electron.launch({
    args: [ROOT, '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', `--user-data-dir=${path.join(dataDir, 'userdata')}`],
    cwd: ROOT,
    env: {
      ...process.env,
      FLASHNEST_DATA_DIR: dataDir,
      ELECTRON_DISABLE_SANDBOX: '1',
    },
    timeout: 40000,
  });

  const windows = [];
  app.on('window', (w) => {
    windows.push(w);
    w.on('pageerror', (e) => console.log('   [window pageerror]', e.message));
  });

  const win = await app.firstWindow({ timeout: 30000 });
  win.on('pageerror', (e) => console.log('   [pageerror]', e.message));
  win.on('console', (m) => {
    if (m.type() === 'error') console.log('   [console.error]', m.text().slice(0, 200));
  });

  try {
    await win.waitForLoadState('domcontentloaded');

    // ------------------------------------------------------------------ 首页
    await win.waitForSelector('#hero-input', { timeout: 15000 });
    const initial = await getState(win);
    assert.equal(initial.games.length, 0, '初始本地库应为空');
    assert.match(await win.textContent('#home-content'), /把童年小游戏/, '首页 hero 应渲染');
    log('首页渲染正常', `本地库 0 款，数据目录 ${initial.appInfo.dataDir}`);
    await shot(win, '01-home-empty.png');

    // ------------------------------------------------- 解析 4399 并仅保存到本地
    log('解析 4399 游戏页', GAME_4399);
    await win.fill('#hero-input', GAME_4399);
    await win.press('#hero-input', 'Enter');
    await win.waitForSelector('#modal-root .parse-title', { timeout: 90000 });
    const parsedTitle = (await win.textContent('#modal-root .parse-title')).trim();
    const modalText = await win.textContent('#modal-root');
    const sizeMatch = modalText.match(/([\d.]+)\s*(B|KB|MB|GB)/i);
    log('解析成功弹窗出现', `《${parsedTitle}》 ${sizeMatch ? sizeMatch[0] : ''}`);
    assert.ok(parsedTitle.length > 0, '解析结果应有标题');
    await shot(win, '02-parse-modal.png');

    await win.click('#modal-root [data-modal-action="save-only"]');
    await waitFor(async () => (await win.locator('#modal-root').innerHTML()).trim() === '', { label: '解析弹窗关闭' });
    await waitFor(async () => (await win.textContent('#nav-count')).trim() === '1', { label: '侧栏计数变为 1' });
    const toast1 = await win.locator('#toast-stack .toast').last().textContent().catch(() => '');
    log('已保存到本地', `toast: ${String(toast1).trim().replace(/\s+/g, ' ')}`);

    // 磁盘校验
    const gamesRoot = path.join(dataDir, 'games');
    const dirs = fs.readdirSync(gamesRoot).filter((n) => !n.startsWith('.'));
    assert.equal(dirs.length, 1, '数据目录应只有一个游戏文件夹');
    const swfFile = path.join(gamesRoot, dirs[0], 'game.swf');
    assert.ok(fs.existsSync(swfFile), '应写入 game.swf');
    const swfBuf = fs.readFileSync(swfFile);
    assert.ok(['FWS', 'CWS', 'ZWS'].includes(swfBuf.subarray(0, 3).toString('latin1')), 'game.swf 文件头应为 SWF 格式');
    log('磁盘文件校验通过', `game.swf ${(swfBuf.length / 1024 / 1024).toFixed(2)} MB，开头 ${swfBuf.subarray(0, 3).toString('latin1')}`);

    // --------------------------------------------------------------- 本地游戏页
    await win.click('.nav-item[data-nav="local"]');
    await win.waitForSelector('#page-local.active .game-card', { timeout: 8000 });
    assert.equal(await win.locator('#local-body .game-card').count(), 1, '本地页应有 1 张卡片');
    const cardTitle0 = (await win.textContent('#local-body .card-title')).trim();
    assert.equal(cardTitle0, parsedTitle, '卡片标题应与解析标题一致');
    log('本地页卡片渲染正常');
    await shot(win, '03-local-list.png');

    // 搜索过滤
    await win.fill('#local-search', '肯定搜不到的关键词zzz');
    await win.waitForSelector('#local-body .empty-state', { timeout: 4000 });
    assert.match(await win.textContent('#local-body'), /没有找到匹配的游戏/, '搜索无结果时应显示空状态');
    await win.click('#local-body [data-action="clear-filters"]');
    await win.waitForSelector('#local-body .game-card', { timeout: 4000 });
    assert.equal(await win.inputValue('#local-search'), '', '清除筛选后搜索框应清空');
    log('搜索过滤与清除正常');

    // 收藏
    await win.click('#local-body .fav-btn');
    await waitFor(async () => (await win.locator('#local-body .fav-btn').getAttribute('class') || '').includes('active'), { label: '收藏按钮点亮' });
    assert.equal((await getState(win)).games[0].favorite, true, '收藏状态应写入数据');
    log('收藏切换正常');

    // 重命名 + 改分类
    const renamed = `${parsedTitle}·测试`;
    await win.click('#local-body .card-more-btn');
    await win.waitForSelector('#local-body .card-menu', { timeout: 3000 });
    await win.click('#local-body .card-menu [data-action="rename"]');
    await win.waitForSelector('#rename-title', { timeout: 3000 });
    await win.fill('#rename-title', renamed);
    const catOptions = await win.locator('#rename-category option').allTextContents();
    const nextCat = catOptions.find((c) => c.trim() !== '其他' && c.trim() !== '全部') || '其他';
    await win.selectOption('#rename-category', { label: nextCat });
    await win.click('#rename-save');
    await waitFor(async () => (await win.textContent('#local-body .card-title')).trim() === renamed, { label: '卡片标题更新' });
    const afterRename = (await getState(win)).games[0];
    assert.equal(afterRename.category, nextCat.trim(), '分类应更新');
    log('重命名与改分类正常', `《${renamed}》分类=${afterRename.category}`);

    // ------------------------------------------------------ 启动游戏（兼容内核）
    log('点击「开始游戏」');
    await win.click('#local-body .card-play-btn');
    // 默认直接用内置兼容内核启动，不再弹「还差一个播放环境」引导
    const playWin = await waitFor(() => app.windows().find((w) => /\/play\//.test(w.url())), {
      timeout: 20000, interval: 200, label: '本地播放窗口出现',
    }).catch(() => null);
    if (!playWin) {
      throw new Error('点击「开始游戏」后没有直接用内置内核打开独立播放窗口');
    }
    assert.equal(await win.locator('#modal-root [data-guide]').count(), 0, '默认启动不应弹运行时引导');
    {
      // 播放页角落不显示任何 FlashNest / 全屏字样；指南标签是小尺寸可拖动把手
      const chromeInfo = await playWin.evaluate(() => {
        const t = document.getElementById('fn-guide-tab');
        const r = t ? t.getBoundingClientRect() : null;
        return {
          floating: !!document.querySelector('.floating, #fs, .pill, #s3d-tip'),
          cornerText: /离线兼容内核|全屏/.test(document.body.innerText || ''),
          tab: r ? { w: Math.round(r.width), h: Math.round(r.height) } : null,
        };
      });
      assert.equal(chromeInfo.floating, false, '播放页不应显示角落浮层/全屏按钮');
      assert.equal(chromeInfo.cornerText, false, '播放页不应显示「离线兼容内核 / 全屏」字样');
      assert.ok(chromeInfo.tab && chromeInfo.tab.w <= 30, '操作指南标签应是小尺寸把手');
      // 操作指南应在游戏窗口内右侧的伸缩框里，而不是独立浮窗
      const heads = await waitFor(async () => {
        const info = await playWin.evaluate(() => {
          const tab = document.getElementById('fn-guide-tab');
          if (!tab) return null;
          tab.click();
          return Array.from(document.querySelectorAll('#fn-guide-panel .fg-sec h3')).map((x) => x.textContent);
        }).catch(() => null);
        return info && info.length ? info : null;
      }, { timeout: 8000, interval: 300, label: '游戏窗口内指南伸缩框' });
      assert.ok(heads.some((h) => /操作指南|操作说明/.test(h)), '游戏窗口右侧伸缩框应包含操作指南');
      assert.equal(app.windows().filter((w) => /\/guide\//.test(w.url())).length, 0, '不应再弹出独立指南窗口');
      await playWin.waitForTimeout(400);
      await shot(playWin, '05b-guide-drawer.png');
      await playWin.evaluate(() => { const b = document.getElementById('fn-guide-close'); if (b) b.click(); }).catch(() => {});
      log('游戏窗口内指南伸缩框正常', `${heads.join(' / ')}`);
      await playWin.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
      const playUrl = playWin.url();
      assert.match(playUrl, /^http:\/\/127\.0\.0\.1:\d+\/play\//, '新窗口应加载本地播放页');
      assert.match(playUrl, /engine=ruffle/, '兼容模式应使用 ruffle 引擎');
      log('兼容预览窗口已打开', playUrl);
      await playWin.waitForSelector('ruffle-player', { timeout: 20000 }).catch(() => {});
      const playerInfo = await waitFor(async () => playWin.evaluate(() => {
        const player = document.querySelector('ruffle-player');
        if (!player) return null;
        const loading = document.querySelector('#loading');
        return {
          hasPlayer: true,
          hidden: loading ? loading.classList.contains('hide') : true,
          loadingText: loading ? loading.textContent.trim().slice(0, 80) : '',
          swf: player.swf || (player.ruffle && player.ruffle().swf) || '',
          width: player.clientWidth,
          height: player.clientHeight,
        };
      }), { timeout: 25000, label: 'Ruffle 播放器实例化' }).catch(() => null);
      log('离线兼容内核状态', JSON.stringify(playerInfo));
      await playWin.waitForTimeout(4500);
      await shot(playWin, '05-ruffle-playing.png');
      // 校验本地 server 的 /health 与 SWF 路由可独立访问
      const base = playUrl.replace(/\/play\/.*$/, '');
      const health = await fetch(base + '/health').then((r) => r.json());
      assert.equal(health.ok, true, '本地服务器 /health 应返回 ok');
      const head = await fetch(playUrl, { method: 'HEAD' });
      assert.equal(head.status, 200, '播放页应可访问');
      const gameId = (await getState(win)).games[0].id;
      const swfHead = await fetch(`${base}/games/${gameId}/game.swf`, { method: 'HEAD' });
      assert.equal(swfHead.status, 200, '本地 SWF 路由应可访问');
      assert.match(swfHead.headers.get('content-type') || '', /shockwave-flash/);
      log('本地播放服务器校验通过', `/health ok，game.swf ${swfHead.headers.get('content-length')} 字节`);
      await playWin.close().catch(() => {});
    }

    await waitFor(async () => ((await getState(win)).games[0].playCount || 0) >= 1, { timeout: 8000, label: '启动次数写入' });
    const countLabel = (await win.textContent('#local-body .card-meta')).replace(/\s+/g, ' ');
    log('启动次数已记录', countLabel);

    // --------------------------------------------------------------- 在线游戏页
    log('打开在线页', GAME_7K7K);
    await win.click('.nav-item[data-nav="online"]');
    await win.waitForSelector('#page-online.active', { timeout: 5000 });
    await win.fill('#wb-address', GAME_7K7K);
    await win.press('#wb-address', 'Enter');
    const sniffItem = await waitFor(async () => {
      const n = await win.locator('#sniff-list .sniff-item').count();
      if (n > 0) return n;
      return null;
    }, { timeout: 70000, interval: 500, label: 'webview 加载并出现嗅探结果' }).catch(async (e) => {
      const addr = await win.inputValue('#wb-address').catch(() => '');
      const body = await win.locator('#page-online').innerText().catch(() => '');
      console.log('   [debug online]', addr, body.slice(0, 300).replace(/\s+/g, ' '));
      throw e;
    });
    // 嗅探结果默认收在右侧窄栏里，点一下展开后再保存
    if (await win.locator('#sniff-panel.collapsed').count()) {
      await win.click('#sniff-toggle');
      await win.waitForSelector('#sniff-panel:not(.collapsed)', { timeout: 3000 });
    }
    const sniffNames = await win.locator('#sniff-list .sniff-name').allTextContents();
    const sniffHosts = await win.locator('#sniff-list .sniff-host').allTextContents();
    log('webview 嗅探到游戏', `${sniffItem} 条：${sniffNames.map((n, i) => `${n.trim()}（${(sniffHosts[i] || '').split('·')[0].trim()}）`).join('、')}`);
    await shot(win, '06-online-sniff.png');
    assert.ok((await win.textContent('#sniff-count')).trim() !== '0', '嗅探计数应更新');

    const before = (await getState(win)).games.length;
    const saveBtn = win.locator('#sniff-list .sniff-save[data-action="save-sniff"]').first();
    await saveBtn.click();
    {
      const deadline = Date.now() + 90000;
      let saved = false;
      let lastToast = '';
      while (Date.now() < deadline) {
        if ((await win.locator('#sniff-list .sniff-saved-note').count()) > 0) { saved = true; break; }
        const toasts = await win.locator('#toast-stack .toast').allTextContents().catch(() => []);
        lastToast = toasts.join(' | ').trim();
        if (toasts.some((t) => /失败|出错|没有|无法|不支持|不是有效/.test(t))) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!saved) {
        const listHtml = await win.locator('#sniff-list').innerText().catch(() => '');
        throw new Error(`嗅探结果保存超时。toast=[${lastToast}] 列表=[${listHtml.replace(/\s+/g, ' ').slice(0, 200)}]`);
      }
    }
    // 在线页进入 7k7k 游戏页时可能已经自动保存过同一款游戏；嗅探保存命中已有记录也算成功
    const stateAfterSniff = await waitFor(async () => {
      const s = await getState(win);
      return s.games.some((g) => /森林冰火人|冰火人/.test(g.title || '')) ? s : null;
    }, { timeout: 8000, label: '本地库有嗅探到的游戏' });
    const latest = stateAfterSniff.games.find((g) => /森林冰火人|冰火人/.test(g.title || '')) || stateAfterSniff.games.find((g) => g.id !== afterRename.id);
    log('嗅探游戏保存成功', `《${latest.title}》 ${(latest.size / 1024 / 1024).toFixed(2)} MB，分类 ${latest.category}${stateAfterSniff.games.length === before ? '（在线页已自动入库）' : ''}`);
    assert.match(latest.title, /森林冰火人|冰火人/, '保存的应是页面对应的游戏');
    await shot(win, '07-online-saved.png');

    // 重复保存应提示已在本地库
    const dup = await win.evaluate(async (url) => window.flashnest.saveSniffed({ swfUrl: url, title: '重复测试', pageUrl: '' }), latest.swfUrl);
    assert.equal(dup.ok, true, '重复保存请求应成功返回');
    assert.equal(dup.duplicate, true, '相同 SWF 应识别为重复');
    log('重复保存去重正常', dup.game && dup.game.id === latest.id ? '返回已有游戏' : '');

    // ---------------------------------------------------------------- 设置页
    await win.click('.nav-item[data-nav="settings"]');
    await win.waitForSelector('#settings-content .settings-wrap', { timeout: 5000 });
    const settingsText = (await win.textContent('#settings-content')).replace(/\s+/g, ' ');
    assert.match(settingsText, /启动方式/, '设置页应包含启动方式');
    assert.match(settingsText, /内置兼容内核/, '设置页应包含内置兼容内核选项');
    log('设置页渲染正常');
    await shot(win, '08-settings.png');

    const finalState = await getState(win);
    log('全部通过', `本地库 ${finalState.games.length} 款 / 累计启动 ${finalState.stats.playCount} 次 / 占用 ${(finalState.stats.totalBytes / 1024 / 1024).toFixed(2)} MB`);
  } finally {
    await app.close().catch(() => {});
    if (process.env.KEEP_E2E === '1') console.log('保留数据目录：', dataDir);
    else {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

main().catch((error) => {
  console.error('\nE2E 失败:', error && error.stack ? error.stack : error);
  process.exit(1);
});
