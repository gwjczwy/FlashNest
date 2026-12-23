'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store, DEFAULT_PREFS } = require('../src/main/lib/store');

function tmpDir(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `flashnest-test-${name}-`));
  return dir;
}

function sampleGame(id, overrides = {}) {
  return {
    id,
    title: '森林冰火人',
    category: '冒险',
    type: 'flash',
    source: { site: '7k7k', siteName: '7k7k小游戏', pageUrl: 'https://www.7k7k.com/swf/27253.htm' },
    swfUrl: 'https://flash.7k7k.com/cms/27.swf',
    coverFile: null,
    fileName: 'game.swf',
    size: 1855972,
    width: 640,
    height: 480,
    checksum: 'abc123',
    createdAt: '2026-01-01T00:00:00.000Z',
    playCount: 0,
    ...overrides,
  };
}

test('Store 初始化会创建目录、索引和默认偏好', () => {
  const dir = tmpDir('init');
  const store = new Store(dir);
  store.init();
  assert.equal(fs.existsSync(path.join(dir, 'games')), true);
  assert.equal(fs.existsSync(path.join(dir, 'library.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'prefs.json')), true);
  assert.deepEqual(store.getPrefs(), DEFAULT_PREFS);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Store 增删改查与持久化', () => {
  const dir = tmpDir('crud');
  const store = new Store(dir);
  store.init();

  const game = sampleGame('g1');
  store.addGame(game);
  assert.equal(store.getGames().length, 1);
  assert.equal(store.getGames()[0].exists, false, '还没写入 game.swf 时 exists 应为 false');

  // 写文件后 exists 变 true；findByChecksum / findByPageUrl 均能命中
  fs.mkdirSync(store.gameDir('g1'), { recursive: true });
  fs.writeFileSync(path.join(store.gameDir('g1'), 'game.swf'), Buffer.from('FWS'));
  assert.equal(store.getGame('g1').exists, true);
  assert.equal(store.findByChecksum('abc123').id, 'g1');
  assert.equal(store.findByPageUrl('https://www.7k7k.com/swf/27253.htm/').id, 'g1');

  // 更新
  const updated = store.updateGame('g1', { title: '新名字', playCount: 3 });
  assert.equal(updated.title, '新名字');
  assert.equal(updated.playCount, 3);
  assert.equal(updated.size, 1855972, '未修改的字段应保留');

  // 重新打开后仍在
  const reopened = new Store(dir);
  reopened.init();
  assert.equal(reopened.getGame('g1').title, '新名字');
  assert.equal(reopened.getGame('g1').playCount, 3);

  // 删除
  reopened.removeGameRecord('g1');
  assert.equal(reopened.getGames().length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Store 统计占用空间（含封面）并校验非法 id', () => {
  const dir = tmpDir('stats');
  const store = new Store(dir);
  store.init();
  store.addGame(sampleGame('g1', { size: 1000 }));
  store.addGame(sampleGame('g2', { size: 500, checksum: 'x', source: { pageUrl: 'https://a.example/2.htm' } }));
  fs.mkdirSync(store.gameDir('g1'), { recursive: true });
  fs.writeFileSync(path.join(store.gameDir('g1'), 'cover.jpg'), Buffer.alloc(300));
  const stats = store.stats();
  assert.equal(stats.count, 2);
  assert.equal(stats.totalBytes, 1000 + 500 + 300);
  assert.equal(stats.playCount, 0);
  assert.throws(() => store.gameDir('../evil'), /Invalid game id/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Store 默认启动方式为内置内核，旧的 auto 偏好自动迁移', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flashnest-store-'));
  try {
    const s1 = new Store(dir);
    s1.init();
    assert.equal(s1.getPrefs().launchMode, 'compatible');
    fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({ launchMode: 'auto' }));
    const s2 = new Store(dir);
    s2.init();
    assert.equal(s2.getPrefs().launchMode, 'compatible');
    fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({ launchMode: 'player' }));
    const s3 = new Store(dir);
    s3.init();
    assert.equal(s3.getPrefs().launchMode, 'player');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store 兼容损坏的索引文件：改名留档并以空库启动', () => {
  const dir = tmpDir('corrupt');
  fs.mkdirSync(path.join(dir, 'games'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'library.json'), '{ this is not json');
  const store = new Store(dir);
  store.init();
  assert.deepEqual(store.getGames(), []);
  const backups = fs.readdirSync(dir).filter((n) => n.startsWith('library.json.broken-'));
  assert.equal(backups.length, 1, '损坏索引应被改名留档');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Store 偏好读写与默认值合并', () => {
  const dir = tmpDir('prefs');
  fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({ launchMode: 'compatible', custom: 1 }));
  const store = new Store(dir);
  store.init();
  const prefs = store.getPrefs();
  assert.equal(prefs.launchMode, 'compatible');
  assert.equal(prefs.lastPage, 'home', '缺省字段用默认值补齐');
  store.updatePrefs({ playerPath: '/opt/flashplayer' });
  const reopened = new Store(dir);
  reopened.init();
  assert.equal(reopened.getPrefs().playerPath, '/opt/flashplayer');
  fs.rmSync(dir, { recursive: true, force: true });
});
