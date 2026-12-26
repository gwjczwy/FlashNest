'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wxgame = require('../src/main/lib/wxgame');
const { Store } = require('../src/main/lib/store');

function buildWxapkg(entries) {
  const tableParts = [];
  const dataParts = [];
  let tableLen = 0;
  for (const [name] of entries) tableLen += 4 + Buffer.from(name, 'utf8').length + 8;
  let offset = 18 + tableLen;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const head = Buffer.alloc(4 + nameBuf.length + 8);
    head.writeUInt32BE(nameBuf.length, 0);
    nameBuf.copy(head, 4);
    head.writeUInt32BE(offset, 4 + nameBuf.length);
    head.writeUInt32BE(data.length, 4 + nameBuf.length + 4);
    tableParts.push(head);
    dataParts.push(data);
    offset += data.length;
  }
  const header = Buffer.alloc(18);
  header[0] = 0xbe;
  header.writeUInt32BE(entries.length, 14);
  return Buffer.concat([header, ...tableParts, ...dataParts]);
}

function makeMockWechatRoot(root) {
  const pkgDir = path.join(root, 'packages', 'wxgame000000000001', '3');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, '__APP__.wxapkg'), buildWxapkg([
    ['game.js', 'require("game.js");'],
    ['app-config.json', JSON.stringify({
      deviceOrientation: 'landscape',
      subPackages: [{ name: 'main', root: '/subpackages/main/' }],
      gamePlugins: { cocos: { provider: 'wxplugin0000000001', version: '2.4.15' } },
    })],
  ]));
  fs.writeFileSync(path.join(pkgDir, '_subpackages_main_.wxapkg'), buildWxapkg([
    ['subpackages/main/game.js', '// sub game'],
  ]));
  const pluginDir = path.join(root, 'packages', '__plugin__', 'wxplugin0000000001', '2.4.15');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, '__PLUGINCODE__.wxapkg'), buildWxapkg([
    ['plugin.js', 'define("__plugin__/wxplugin0000000001", function(){});'],
    ['plugin.json', '{}'],
  ]));
  // 普通小程序（没有 game.js）不应被当作小游戏
  const miniDir = path.join(root, 'packages', 'wxmini000000000002', '1');
  fs.mkdirSync(miniDir, { recursive: true });
  fs.writeFileSync(path.join(miniDir, '__APP__.wxapkg'), buildWxapkg([
    ['app.js', 'App({})'],
    ['app.json', '{}'],
  ]));
  fs.mkdirSync(path.join(root, 'icon'), { recursive: true });
  fs.writeFileSync(path.join(root, 'icon', 'wxgame000000000001.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const usrDir = path.join(root, 'Applet', 'd84a4766fe98d9fc5ce867cc29dd9e5d', 'wxgame000000000001', 'usr');
  fs.mkdirSync(path.join(usrDir, 'gamecaches', 'MainView'), { recursive: true });
  fs.writeFileSync(path.join(usrDir, 'gamecaches', 'cacheList.json'), '{"files":{}}');
  fs.writeFileSync(path.join(usrDir, 'gamecaches', 'MainView', '1.json'), '{}');
  return { root, usrDir };
}

test('微信缓存根目录覆盖 macOS / Windows 常见路径', () => {
  const mac = wxgame.wechatCacheRoots({ platform: 'darwin', homeDir: '/Users/demo', env: {} });
  assert.ok(mac.some((p) => p.endsWith(path.join('.wxapplet'))));
  assert.ok(mac.some((p) => p.includes(path.join('Documents', 'app_data', 'radium', 'Applet'))));
  const win = wxgame.wechatCacheRoots({ platform: 'win32', homeDir: 'C:\\Users\\demo', env: { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' } });
  assert.ok(win.some((p) => p.toLowerCase().includes('xwechat')));
  assert.ok(win.some((p) => p.toLowerCase().includes('wechat files')));
});

test('扫描本机缓存：只收小游戏，解析引擎/分包/插件/运行缓存', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxroot-'));
  try {
    makeMockWechatRoot(root);
    const res = wxgame.scanLocalGames({ catalog: new Map(), roots: [root] });
    assert.equal(res.miniPrograms, 1);
    assert.equal(res.games.length, 1);
    const g = res.games[0];
    assert.equal(g.appid, 'wxgame000000000001');
    assert.equal(g.version, '3');
    assert.equal(g.engine, 'Cocos');
    assert.equal(g.orientation, 'landscape');
    assert.deepEqual(g.subPackages, ['main']);
    assert.deepEqual(g.plugins, ['wxplugin0000000001']);
    assert.ok(g.icon.startsWith('data:image/png;base64,'));
    assert.ok(g.usrSize > 0);
    assert.ok(g.pkgFiles.length >= 2);
    assert.equal(g.name, '微信小游戏 0001');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('扫描微信 4.x（radium）缓存布局：__WITHOUT_MULTI_PLUGINCODE__、local/<appid>/usr、icon/<appid>_<hash>.png', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wx4x-'));
  const applet = path.join(base, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data', 'Documents', 'app_data', 'radium', 'users', 'd84a4766fe98d9fc5ce867cc29dd9e5d', 'applet');
  const appid = 'wx7eff530bd5794fc3';
  try {
    fs.mkdirSync(path.join(applet, 'packages'), { recursive: true });
    // 4.x 根目录由 existingWechatRoots 通过 * 通配展开发现
    const roots = wxgame.existingWechatRoots({ platform: 'darwin', homeDir: base, env: {} });
    assert.ok(roots.some((p) => p === applet), 'should discover 4.x radium users/*/applet root');

    const verDir = path.join(applet, 'packages', appid, '88');
    fs.mkdirSync(verDir, { recursive: true });
    const mainPkg = path.join(verDir, '__WITHOUT_MULTI_PLUGINCODE__.wxapkg');
    fs.writeFileSync(mainPkg, buildWxapkg([
      ['/game.js', 'require("./wasmcode/game.js")'],
      ['/app-config.json', JSON.stringify({ deviceOrientation: 'portrait', subPackages: [{ name: 'wasmcode', root: '/wasmcode/' }] })],
    ]));
    fs.writeFileSync(path.join(verDir, '_libs_.wxapkg'), buildWxapkg([['/libs/game.js', '// libs']]));
    const usrDir = path.join(applet, 'local', appid, 'usr');
    fs.mkdirSync(path.join(usrDir, '__GAME_FILE_CACHE', 'WebGL'), { recursive: true });
    fs.writeFileSync(path.join(usrDir, '__GAME_FILE_CACHE', 'WebGL', 'x.bundle'), 'bundle');
    fs.writeFileSync(path.join(usrDir, 'gamecaches.tmp'), 'cache');
    fs.mkdirSync(path.join(applet, 'icon'), { recursive: true });
    fs.writeFileSync(path.join(applet, 'icon', `${appid}_22e3e8e8ef7a5d38523915410a98c8d7.png`), Buffer.from('89504e470d0a1a0a', 'hex'));
    // 0 字节图标应被忽略
    fs.writeFileSync(path.join(applet, 'icon', 'wx0000000000000001_abc.png'), '');

    const res = wxgame.scanLocalGames({ catalog: new Map(), roots: [applet] });
    assert.equal(res.games.length, 1);
    const g = res.games[0];
    assert.equal(g.appid, appid);
    assert.equal(g.version, '88');
    assert.equal(g.usrDir, usrDir);
    assert.ok(g.usrSize > 0);
    assert.equal(g.pkgFiles[0], mainPkg, 'main package should be sorted first');
    assert.ok(g.icon.startsWith('data:image/png;base64,'));
    assert.ok(g.iconFile.includes(`${appid}_`));
    assert.equal(wxgame.findIconFile(applet, 'wx0000000000000001'), '');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('enrichLocalGames 用微信官方资料接口补全真实游戏名 / 图标并缓存', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxinfo-'));
  try {
    let calls = 0;
    const http = {
      request: async (url) => {
        calls++;
        assert.ok(url.includes('getpcappinfo?appid=wx7eff530bd5794fc3'));
        return {
          buffer: Buffer.from(JSON.stringify({
            errcode: 0,
            data: {
              appid: 'wx7eff530bd5794fc3',
              app_info: { app_name: '挪车车达人', app_icon: 'https://mmbiz.qpic.cn/icon.png' },
              device_orientation: 'portrait',
            },
          })),
        };
      },
    };
    const games = [{ appid: 'wx7eff530bd5794fc3', name: '微信小游戏 4FC3', icon: '', named: false }];
    await wxgame.enrichLocalGames(games, { dataDir, http });
    assert.equal(games[0].name, '挪车车达人');
    assert.equal(games[0].named, true);
    assert.equal(games[0].icon, 'https://mmbiz.qpic.cn/icon.png');
    assert.equal(calls, 1);
    // 第二次命中缓存，不再请求
    const again = [{ appid: 'wx7eff530bd5794fc3', name: '微信小游戏 4FC3', icon: '' }];
    await wxgame.enrichLocalGames(again, { dataDir, http });
    assert.equal(again[0].name, '挪车车达人');
    assert.equal(calls, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('从本机缓存添加到本地库并生成 wxgame 记录', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxadd-'));
  const root = path.join(base, 'wxroot');
  const dataDir = path.join(base, 'data');
  try {
    makeMockWechatRoot(root);
    const store = new Store(dataDir);
    store.init();
    const catalog = new Map([['wxgame000000000001', { appid: 'wxgame000000000001', name: '测试小游戏', desc: '简介', icon: 'https://example.com/i.png' }]]);
    const scan = wxgame.scanLocalGames({ catalog, roots: [root] });
    const item = scan.games[0];
    const res = wxgame.installLocalGame({ store, catalog, item });
    assert.equal(res.duplicate, false);
    assert.equal(res.game.id, 'wx_wxgame000000000001');
    assert.equal(res.game.kind, 'wxgame');
    assert.equal(res.game.title, '测试小游戏');
    assert.equal(res.game.description, '简介');
    assert.equal(res.game.appid, 'wxgame000000000001');
    assert.equal(res.game.wxEngine, 'Cocos');
    assert.equal(res.game.orientation, 'landscape');
    assert.equal(res.game.exists, true);
    assert.equal(res.game.hasUsrData, true);
    const dir = store.gameDir(res.game.id);
    assert.equal(fs.existsSync(path.join(dir, 'wx', 'game.js')), true);
    assert.equal(fs.existsSync(path.join(dir, 'wx', 'subpackages', 'main', 'game.js')), true);
    assert.equal(fs.existsSync(path.join(dir, 'wx', '__plugin__', 'wxplugin0000000001', 'plugin.js')), true);
    assert.equal(fs.existsSync(path.join(dir, 'wxdata', 'usr', 'gamecaches', 'cacheList.json')), true);
    assert.equal(fs.existsSync(path.join(dir, 'cover.png')), true);
    // 重复添加直接返回已有记录
    const again = wxgame.installLocalGame({ store, catalog, item });
    assert.equal(again.duplicate, true);
    assert.equal(again.game.id, res.game.id);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('免登录搜索：排序、状态与可下载标记', () => {
  const catalog = new Map([
    ['wxAAA', { appid: 'wxAAA', name: '跳一跳', desc: '经典跳跃', icon: 'https://i/a.png', pkgUrl: 'https://mirror/a.wxapkg', pkgNote: '公开镜像' }],
    ['wxBBB', { appid: 'wxBBB', name: '羊了个羊', desc: '消除闯关', icon: 'https://i/b.png' }],
    ['wxCCC', { appid: 'wxCCC', name: '森林冰火人', desc: '双人合作' }],
  ]);
  const localByAppid = new Map([
    ['wxBBB', { appid: 'wxBBB', name: '羊了个羊', version: '7', icon: 'data:image/png;base64,AA' }],
    ['wxDDD', { appid: 'wxDDD', name: '本机游戏', version: '1' }],
  ]);
  const games = [
    { id: 'wx_wxCCC', kind: 'wxgame', appid: 'wxCCC', title: '森林冰火人' },
  ];
  const res = wxgame.searchWxGames('', { catalog, localByAppid, games });
  assert.equal(res.total, 4);
  const byId = Object.fromEntries(res.results.map((r) => [r.appid, r]));
  // 已安装的排最前；可下载条目带下载地址
  assert.equal(res.results[0].appid, 'wxCCC');
  assert.equal(byId.wxAAA.downloadable, true);
  assert.ok(byId.wxAAA.pkgUrl.includes('mirror'));
  assert.equal(byId.wxAAA.status, 'catalog');
  assert.equal(byId.wxBBB.status, 'local');
  assert.equal(byId.wxBBB.icon.startsWith('data:'), true);
  assert.equal(byId.wxCCC.status, 'installed');
  assert.equal(byId.wxDDD.status, 'local');
  assert.equal(byId.wxBBB.downloadable, false);
  // 关键词过滤（按名称或简介）
  const q1 = wxgame.searchWxGames('羊', { catalog, localByAppid, games });
  assert.deepEqual(q1.results.map((r) => r.appid), ['wxBBB']);
  const q2 = wxgame.searchWxGames('合作', { catalog, localByAppid, games });
  assert.deepEqual(q2.results.map((r) => r.appid), ['wxCCC']);
  const q3 = wxgame.searchWxGames('不存在', { catalog, localByAppid, games });
  assert.equal(q3.total, 0);
});

test('内置免登录目录包含公开小游戏信息', () => {
  const cat = wxgame.loadCatalog();
  assert.ok(cat.size >= 20);
  for (const entry of cat.values()) {
    assert.match(entry.appid, /^wx[0-9a-f]{16}$/i);
    assert.ok(entry.name);
  }
  const tiao = cat.get('wx7c8d593b2c3a7703');
  assert.ok(tiao);
  assert.ok(tiao.pkgUrl);
  assert.equal(tiao.name, '跳一跳');
});

test('微信 4.x 插件包在 packages/<provider>/<版本>，异步安装会拷贝引擎插件到 __plugin__', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxplug-'));
  const applet = path.join(base, 'applet');
  const appid = 'wx7eff530bd5794fc3';
  const provider = 'wxe5a48f1ed5f544b7';
  const dataDir = path.join(base, 'data');
  try {
    const verDir = path.join(applet, 'packages', appid, '88');
    fs.mkdirSync(verDir, { recursive: true });
    fs.writeFileSync(path.join(verDir, '__WITHOUT_MULTI_PLUGINCODE__.wxapkg'), buildWxapkg([
      ['game.js', 'require("./main.js")'],
      ['app-config.json', JSON.stringify({
        deviceOrientation: 'portrait',
        subPackages: [{ name: 'data-package', root: '/data-package/' }],
        gamePlugins: { UnityPlugin: { version: '1.2.83', provider } },
      })],
    ]));
    fs.writeFileSync(path.join(verDir, '_data-package_.wxapkg'), buildWxapkg([
      ['data-package/game.js', '// data-package'],
    ]));
    // 4.x 真实布局：packages/<provider>/<版本>/__PLUGINCODE__.wxapkg
    const plugDir = path.join(applet, 'packages', provider, '337');
    fs.mkdirSync(plugDir, { recursive: true });
    fs.writeFileSync(path.join(plugDir, '__PLUGINCODE__.wxapkg'), buildWxapkg([
      ['plugin.js', 'var engineVer="1.2.83"; define("__plugin__/' + provider + '", function(){});'],
      ['plugin.json', '{}'],
    ]));
    const usrDir = path.join(applet, 'local', appid, 'usr');
    fs.mkdirSync(path.join(usrDir, 'gamecaches'), { recursive: true });
    fs.writeFileSync(path.join(usrDir, 'gamecaches', 'cacheList.json'), '{}');

    const scan = wxgame.scanLocalGames({ catalog: new Map(), roots: [applet] });
    assert.equal(scan.games.length, 1);
    const item = scan.games[0];
    assert.deepEqual(item.plugins, [provider]);
    assert.ok(item.pluginPackages[provider].file.includes(path.join(provider, '337', '__PLUGINCODE__.wxapkg')));

    // 扫描缓存读写
    wxgame.saveScanCache(dataDir, scan);
    const cached = wxgame.loadScanCache(dataDir);
    assert.ok(cached);
    assert.equal(cached.games.length, 1);

    const store = new Store(dataDir);
    store.init();
    const res = await wxgame.installLocalGameAsync({ store, catalog: new Map(), item });
    assert.equal(res.duplicate, false);
    assert.equal(res.game.kind, 'wxgame');
    const pluginFile = path.join(store.gameDir(res.game.id), 'wx', '__plugin__', provider, 'plugin.js');
    assert.ok(fs.existsSync(pluginFile), 'async install should copy engine plugin');
    const record = store.getGame(res.game.id);
    assert.ok(record.plugins.includes(provider));
    assert.deepEqual(record.missingPlugins, []);

    // 插件丢失时 ensureInstalledPlugins 自动从微信缓存补齐
    fs.rmSync(path.join(store.gameDir(res.game.id), 'wx', '__plugin__'), { recursive: true, force: true });
    const repaired = await wxgame.ensureInstalledPlugins(store, store.updateGame(res.game.id, { plugins: [], missingPlugins: [provider], appId: appid, root: applet }), { roots: [applet] });
    assert.ok(fs.existsSync(pluginFile), 'ensureInstalledPlugins should restore plugin');
    assert.ok(repaired.plugins.includes(provider));

    // 包文件被清理后缓存自动剔除失效项
    for (const f of item.pkgFiles) fs.rmSync(f, { force: true });
    const cached2 = wxgame.loadScanCache(dataDir);
    assert.equal(cached2.games.length, 0);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('插件版本按游戏声明精确匹配：避开高版本目录，启动前自动纠正已装错版本插件', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxpver-'));
  const applet = path.join(base, 'applet');
  const appid = 'wx1111222233334444';
  const provider = 'wx0446ba2621dda60a';
  const dataDir = path.join(base, 'data');
  try {
    const verDir = path.join(applet, 'packages', appid, '10');
    fs.mkdirSync(verDir, { recursive: true });
    fs.writeFileSync(path.join(verDir, '__WITHOUT_MULTI_PLUGINCODE__.wxapkg'), buildWxapkg([
      ['game.js', 'requirePlugin("cocos");'],
      ['app-config.json', JSON.stringify({
        deviceOrientation: 'portrait',
        gamePlugins: { cocos: { provider, version: '3.8.5' } },
      })],
    ]));
    // 目录号 41=3.8.5、44=3.8.8：按目录数字降序默认会误拿 44
    for (const [dirVer, pluginVer] of [['41', '3.8.5'], ['44', '3.8.8']]) {
      const d = path.join(applet, 'packages', provider, dirVer);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, '__PLUGINCODE__.wxapkg'), buildWxapkg([
        ['plugin.js', `var ver="${pluginVer}"; define("__plugin__/${provider}", function(){});`],
        ['plugin.json', '{}'],
      ]));
    }
    const scan = wxgame.scanLocalGames({ catalog: new Map(), roots: [applet] });
    const item = scan.games[0];
    assert.equal(item.pluginPackages[provider].version, '41');
    assert.equal(item.pluginPackages[provider].matched, true);

    const store = new Store(dataDir);
    store.init();
    const res = await wxgame.installLocalGameAsync({ store, catalog: new Map(), item });
    assert.equal(res.duplicate, false);
    assert.deepEqual(res.warnings, []);
    const installedJs = path.join(store.gameDir(res.game.id), 'wx', '__plugin__', provider, 'plugin.js');
    assert.ok(fs.readFileSync(installedJs, 'utf8').includes('3.8.5'));

    // 人为换成错误的 3.8.8：ensureInstalledPlugins 应在启动前换回 3.8.5
    fs.writeFileSync(installedJs, `var ver="3.8.8";`);
    const repaired = await wxgame.ensureInstalledPlugins(store, res.game, { roots: [applet] });
    assert.ok(repaired.plugins.includes(provider));
    assert.ok(fs.readFileSync(installedJs, 'utf8').includes('3.8.5'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('插件声明版本缓存里没有时回退安装并返回警告', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxpwarn-'));
  const applet = path.join(base, 'applet');
  const appid = 'wx5555666677778888';
  const provider = 'wx0446ba2621dda60a';
  try {
    const verDir = path.join(applet, 'packages', appid, '1');
    fs.mkdirSync(verDir, { recursive: true });
    fs.writeFileSync(path.join(verDir, '__APP__.wxapkg'), buildWxapkg([
      ['game.js', '1'],
      ['app-config.json', JSON.stringify({ gamePlugins: { cocos: { provider, version: '3.8.0' } } })],
    ]));
    const d = path.join(applet, 'packages', provider, '44');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '__PLUGINCODE__.wxapkg'), buildWxapkg([
      ['plugin.js', 'var ver="3.8.8";'],
      ['plugin.json', '{}'],
    ]));
    const scan = wxgame.scanLocalGames({ catalog: new Map(), roots: [applet] });
    const item = scan.games[0];
    assert.equal(item.pluginPackages[provider].matched, false);
    const store = new Store(path.join(base, 'data'));
    store.init();
    const res = wxgame.installLocalGame({ store, catalog: new Map(), item });
    assert.equal(res.duplicate, false);
    assert.ok(res.warnings.some((w) => w.includes('3.8.0')));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('添加时完整性检测：缺核心分包或大量分包未缓存直接拦截；少量非核心缺失给警告；已装残缺可补全', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxcomp-'));
  const appid = 'wx9999888877776666';
  const makeItemRoot = (name, subSpecs, includeNames) => {
    const root = path.join(base, name);
    const pkgDir = path.join(root, 'packages', appid, '2');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, '__APP__.wxapkg'), buildWxapkg([
      ['game.js', '1'],
      ['app-config.json', JSON.stringify({ subPackages: subSpecs })],
    ]));
    for (const sp of subSpecs) {
      if (!includeNames.includes(sp.name)) continue;
      const r = sp.root.replace(/^\/+|\/+$/g, '');
      const fileName = '_' + r.replace(/\//g, '_') + '_.wxapkg';
      fs.writeFileSync(path.join(pkgDir, fileName), buildWxapkg([[`${r}/game.js`, '// sub']]));
    }
    const scan = wxgame.scanLocalGames({ catalog: new Map(), roots: [root] });
    return scan.games[0];
  };
  try {
    const store = new Store(path.join(base, 'data'));
    store.init();
    // 1) 缺 data-package：同步与异步都拦截，不入库
    const spData = [{ name: 'wasmcode', root: '/wasmcode/' }, { name: 'data-package', root: '/data-package/' }];
    const missingData = makeItemRoot('m1', spData, ['wasmcode']);
    assert.throws(() => wxgame.installLocalGame({ store, catalog: new Map(), item: missingData }), (e) => e.code === 'WXGAME_INCOMPLETE');
    await assert.rejects(wxgame.installLocalGameAsync({ store, catalog: new Map(), item: missingData }), (e) => e.code === 'WXGAME_INCOMPLETE');
    assert.equal(store.getGame(wxgame.wxIdFor(appid)), null);

    // 2) 缺 wasmcode2：拦截
    const missingWasm2 = makeItemRoot('m2', [
      { name: 'wasmcode', root: '/wasmcode/' }, { name: 'data-package', root: '/data-package/' },
      { name: 'wasmcode1', root: '/wasmcode1/' }, { name: 'wasmcode2', root: '/wasmcode2/' },
    ], ['wasmcode', 'data-package', 'wasmcode1']);
    await assert.rejects(wxgame.installLocalGameAsync({ store, catalog: new Map(), item: missingWasm2 }), (e) => e.code === 'WXGAME_INCOMPLETE' && e.message.includes('wasmcode2'));
    assert.equal(store.getGame(wxgame.wxIdFor(appid)), null);

    // 3) 缺 >=50% 非核心分包：拦截（模拟羊了个羊 / 再玩亿关卡一半）
    const manySps = Array.from({ length: 6 }, (_, i) => ({ name: `level${i}`, root: `/subpackages/level${i}/` }));
    const missingHalf = makeItemRoot('m3', manySps, ['level0', 'level1']);
    assert.throws(() => wxgame.installLocalGame({ store, catalog: new Map(), item: missingHalf }), (e) => e.code === 'WXGAME_INCOMPLETE');

    // 4) 仅缺 1 个非核心分包（1/6 < 50%）：允许入库但带警告
    const minorMiss = makeItemRoot('m4', manySps, ['level0', 'level1', 'level2', 'level3', 'level4']);
    const okRes = await wxgame.installLocalGameAsync({ store, catalog: new Map(), item: minorMiss });
    assert.equal(okRes.duplicate, false);
    assert.ok(okRes.warnings.some((w) => w.includes('level5')));
    assert.ok(store.getGame(okRes.game.id));

    // 5) 已安装记录分包目录变空目录也算缺失；本机缓存补下后重新添加可修复（不走 duplicate 短路）
    const wxDir = path.join(store.gameDir(okRes.game.id), 'wx');
    fs.mkdirSync(path.join(wxDir, 'subpackages', 'level5'), { recursive: true });
    assert.deepEqual(wxgame.listMissingSubpackages(wxDir), ['level5']);
    const fullItem = makeItemRoot('m5', manySps, ['level0', 'level1', 'level2', 'level3', 'level4', 'level5']);
    const repaired = await wxgame.installLocalGameAsync({ store, catalog: new Map(), item: fullItem });
    assert.equal(repaired.duplicate, false);
    assert.deepEqual(repaired.warnings, []);
    assert.deepEqual(wxgame.listMissingSubpackages(wxDir), []);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
