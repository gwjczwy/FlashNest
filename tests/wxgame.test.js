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
