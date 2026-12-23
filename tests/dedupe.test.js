'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/lib/store');
const { LibraryService } = require('../src/main/lib/library');
const adapter4399 = require('../src/main/lib/parse/adapters/site4399');
const { extractSwfCandidates } = require('../src/main/lib/parse/html');
const { isNoiseSwfUrl, isNoiseSavedGame } = require('../src/main/lib/swf-filter');

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `flashnest-${name}-`));
}

function h5Record(id, overrides = {}) {
  return {
    id,
    title: '救火消防员',
    type: 'h5',
    kind: 'h5',
    source: {
      site: '4399',
      siteName: '4399小游戏',
      pageUrl: 'https://www.4399.com/flash/228662_2.htm',
      playPageUrl: 'https://www.4399.com/flash/228662.htm',
      truePage: 'https://s8.4399.com/4399swf/upload_swf/ftp39/cwb/20220727/01a/index.html',
    },
    entryUrl: 'https://s8.4399.com/4399swf/upload_swf/ftp39/cwb/20220727/01a/index.html',
    entryFinalUrl: 'https://s8.4399.com/4399swf/upload_swf/ftp39/cwb/20220727/01a/index.html',
    size: 4833932,
    width: 0,
    height: 0,
    createdAt: '2026-12-23T07:41:56.787Z',
    ...overrides,
  };
}

function flashRecord(id, overrides = {}) {
  return {
    id,
    title: '森林冰火人',
    type: 'flash',
    kind: 'flash',
    source: {
      site: '4399',
      siteName: '4399小游戏',
      pageUrl: 'https://www.4399.com/flash/43841_1.htm',
      truePage: 'https://www.4399.com/flash/43841.htm',
    },
    swfUrl: 'https://s8.4399.com/4399swf/upload_swf/ftp2/haibo/20101207/4.swf',
    fileName: 'game.swf',
    size: 16391466,
    width: 640,
    height: 480,
    checksum: 'sum-1',
    ...overrides,
  };
}

test('4399 页面纯辅助 SWF（评论区 up.swf）会被识别为噪声并从候选中剔除', () => {
  const url = 'https://www.4399.com/comment/img/up.swf?0819';
  assert.equal(isNoiseSwfUrl(url), true);
  assert.equal(isNoiseSavedGame({ swfUrl: url, size: 20548, width: 800, height: 600 }), true);
  const html = `<embed src="${url}"><embed src="https://s8.4399.com/4399swf/upload_swf/ftp2/haibo/20101207/4.swf">`;
  const found = extractSwfCandidates(html, 'https://www.4399.com/flash/43841_1.htm');
  assert.deepEqual(found, ['https://s8.4399.com/4399swf/upload_swf/ftp2/haibo/20101207/4.swf']);
});

test('4399 页面的 _strGamePath 直接指向 .swf 时按游戏本体处理（勇者之路）', async () => {
  const calls = [];
  const ctx = {
    fetchText: async (url) => {
      calls.push(url);
      return {
        html: '<title>勇者之路</title><script>var _w = 750, _h = 563, _strGamePath="/upload_swf/ftp2/haibo/20101207/4.swf";</script>',
        finalUrl: url,
        contentType: 'text/html',
      };
    },
  };
  const draft = await adapter4399.parse('https://www.4399.com/flash/43841_1.htm', ctx);
  assert.ok(draft, '应解析成功而不是返回 null');
  assert.deepEqual(draft.swfCandidates, ['https://s8.4399.com/4399swf/upload_swf/ftp2/haibo/20101207/4.swf']);
  assert.equal(draft.truePage, 'https://www.4399.com/flash/43841.htm');
  assert.equal(draft.width, 750);
  assert.equal(draft.height, 563);
  // 不再把 .swf 当网页抓一遍（以前会因此解析失败回退渲染嗅探）
  assert.equal(calls.length, 1);
});

test('dedupeSavedGames 清理历史重复 H5 卡片与被误存的界面 SWF（移入回收，不直接删除）', async () => {
  const dir = tmpDir('dedupe');
  const store = new Store(dir);
  store.init();
  const dupH5 = h5Record('g-h5-2', {
    source: {
      site: '4399',
      siteName: '4399小游戏',
      pageUrl: 'https://www.4399.com/flash/228662.htm#search3-4235',
      playPageUrl: 'https://www.4399.com/flash/228662.htm',
      truePage: 'https://s8.4399.com/4399swf/upload_swf/ftp39/cwb/20220727/01a/index.html',
    },
    createdAt: '2026-12-23T07:42:37.687Z',
  });
  const noise = flashRecord('g-noise', {
    swfUrl: 'https://www.4399.com/comment/img/up.swf?0819',
    size: 20548,
    checksum: 'noise-sum',
    source: { site: '4399', pageUrl: 'https://www.4399.com/flash/43841_1.htm', truePage: 'https://www.4399.com/comment/www/pl3.html' },
  });
  const flashDup = flashRecord('g-swf-2', { createdAt: '2026-12-23T08:00:00.000Z' });
  for (const g of [h5Record('g-h5-1'), dupH5, noise, flashRecord('g-swf-1'), flashDup]) {
    fs.mkdirSync(store.gameDir(g.id), { recursive: true });
    store.addGame(g);
  }

  const trashed = [];
  const library = new LibraryService({
    store,
    http: {},
    parser: { invalidate() {} },
    trashItem: async (target) => { trashed.push(target); },
  });
  const removed = await library.dedupeSavedGames();
  assert.deepEqual(store.games.map((g) => g.id), ['g-h5-1', 'g-swf-1']);
  assert.deepEqual(removed.map((r) => r.id).sort(), ['g-h5-2', 'g-noise', 'g-swf-2']);
  assert.equal(trashed.length, 3);
});

test('保存 H5 之前先按入口/页面查重：已有记录时不再抓取资源', async () => {
  const dir = tmpDir('h5-pre');
  const store = new Store(dir);
  store.init();
  store.addGame(h5Record('g-h5-1'));
  let captured = 0;
  const library = new LibraryService({
    store,
    http: {},
    parser: { invalidate() {} },
    captureH5: async () => { captured += 1; return { resources: [] }; },
  });
  // 同一游戏的不同页面地址写法（规范页 + 带 hash 的搜索来源页）
  const draft = {
    kind: 'h5',
    title: '救火消防员',
    entryUrl: 'https://s8.4399.com/4399swf/upload_swf/ftp39/cwb/20220727/01a/index.html',
    source: {
      site: '4399',
      pageUrl: 'https://www.4399.com/flash/228662.htm#search3-4235',
      playPageUrl: 'https://www.4399.com/flash/228662.htm',
    },
  };
  const res = await library.saveH5Draft({ token: '', draft });
  assert.equal(res.duplicate, true);
  assert.equal(res.game.id, 'g-h5-1');
  assert.equal(captured, 0, '重复时不应再下载/抓取');
});

test('H5 同时触发两次保存只抓取一次，第二次直接返回重复', async () => {
  const dir = tmpDir('h5-race');
  const store = new Store(dir);
  store.init();
  let captured = 0;
  const library = new LibraryService({
    store,
    http: {},
    parser: { invalidate() {} },
    captureH5: async () => {
      captured += 1;
      await new Promise((r) => setTimeout(r, 30));
      return {
        entryUrl: 'https://s8.4399.com/g/index.html',
        resources: [{
          url: 'https://s8.4399.com/g/index.html',
          key: 's8.4399.com/g/index.html',
          baseKey: 's8.4399.com/g/',
          host: 's8.4399.com',
          pathname: '/g/index.html',
          search: '',
          buffer: Buffer.alloc(2048, 1),
          contentType: 'text/html',
          entry: true,
        }],
      };
    },
  });
  const mk = (pageUrl) => ({
    token: '',
    draft: {
      kind: 'h5',
      title: '救火消防员',
      entryUrl: 'https://s8.4399.com/g/index.html',
      source: { site: '4399', pageUrl },
    },
  });
  const [a, b] = await Promise.all([
    library.saveH5Draft(mk('https://www.4399.com/flash/228662_2.htm')),
    library.saveH5Draft(mk('https://www.4399.com/flash/228662.htm#search3-4235')),
  ]);
  assert.equal(captured, 1);
  assert.equal(store.games.length, 1);
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(a.game.id, b.game.id);
});

test('saveSniffed 按已保存的 SWF 地址先查重，重复时不再下载解析', async () => {
  const dir = tmpDir('sniff-dup');
  const store = new Store(dir);
  store.init();
  store.addGame(flashRecord('g-swf-1'));
  let parsed = 0;
  const library = new LibraryService({
    store,
    http: {},
    parser: { invalidate() {}, fromSniffed: async () => { parsed += 1; throw new Error('不应下载'); } },
    trashItem: async () => {},
  });
  const res = await library.saveSniffed({
    swfUrl: 'https://s8.4399.com/4399swf/upload_swf/ftp2/haibo/20101207/4.swf',
    pageUrl: 'https://www.4399.com/flash/43841_1.htm',
    title: '勇者之路',
  });
  assert.equal(res.duplicate, true);
  assert.equal(res.game.id, 'g-swf-1');
  assert.equal(parsed, 0);
});

test('同一来源页已保存过有效 Flash 游戏时，再保存不同内容的 SWF 也视为重复', async () => {
  const dir = tmpDir('swf-page-dup');
  const store = new Store(dir);
  store.init();
  store.addGame(flashRecord('g-swf-1'));
  const payload = Buffer.from('FWS\0');
  const parser = {
    invalidate() {},
    getCached: () => ({
      draft: {
        kind: 'flash',
        title: '勇者之路',
        category: '其他',
        coverUrl: '',
        swfUrl: 'https://s8.4399.com/other.swf',
        source: { site: '4399', siteName: '4399小游戏', pageUrl: 'https://www.4399.com/flash/43841_2.htm', truePage: 'https://www.4399.com/flash/43841.htm' },
      },
      resolved: { buffer: payload },
    }),
  };
  const library = new LibraryService({ store, http: {}, parser, trashItem: async () => {} });
  // 用真正的 SWF 头才能通过 isSwfBuffer；用一个最小合法 FWS 头
  const header = Buffer.alloc(8 + 4);
  header.write('FWS', 0, 'latin1');
  header[3] = 9;
  header.writeUInt32LE(header.length, 4);
  parser.getCached = () => ({
    draft: {
      kind: 'flash',
      title: '勇者之路',
      category: '其他',
      coverUrl: '',
      swfUrl: 'https://s8.4399.com/other.swf',
      source: { site: '4399', siteName: '4399小游戏', pageUrl: 'https://www.4399.com/flash/43841_2.htm', truePage: 'https://www.4399.com/flash/43841.htm' },
    },
    resolved: { buffer: header },
  });
  const res = await library.saveDraft({ token: 't', draft: null });
  assert.equal(res.duplicate, true);
  assert.equal(res.game.id, 'g-swf-1');
  assert.equal(store.games.length, 1);
});
