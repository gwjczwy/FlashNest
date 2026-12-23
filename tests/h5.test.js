'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resourceKeys,
  stripHash,
  isTrackingUrl,
  isShellAsset,
  extForResource,
  mimeForResource,
  buildH5Index,
  findH5Resource,
  h5HostAllowed,
  isLoginUrl,
  sha1,
} = require('../src/main/lib/h5');

test('resourceKeys 把 URL 拆成 host + path + search 的映射键', () => {
  const k = resourceKeys('https://s8.4399.com/a/b/index.html?x=1#hash');
  assert.equal(k.host, 's8.4399.com');
  assert.equal(k.pathname, '/a/b/index.html');
  assert.equal(k.search, '?x=1');
  assert.equal(k.key, 's8.4399.com/a/b/index.html?x=1');
  assert.equal(k.baseKey, 's8.4399.com/a/b/index.html');
  assert.equal(stripHash('https://a.com/x.js#v'), 'https://a.com/x.js');
  assert.match(sha1('abc'), /^[a-f0-9]{40}$/);
});

test('isTrackingUrl 过滤统计 / 广告脚本但保留游戏资源', () => {
  const junk = [
    'https://hm.baidu.com/hm.js?abc',
    'https://www.4399.com/js/4399stat.js',
    'https://static.mediav.com/js/ad_sdk.js',
    'https://qzs.gdtimg.com/union/res/pc/ylh-pc-ad-sdk.v1.31.31.js',
    'https://jic.talkingdata.com/app/h5/v1?appid=x',
    'https://h.api.4399.com/intermodal/user/mini2',
    'https://stat.api.4399.com/statistics_html5/log.js',
  ];
  for (const u of junk) assert.equal(isTrackingUrl(u), true, u);
  const game = [
    'https://s8.4399.com/4399swf/upload_swf/ftp36/a/index.html',
    'https://s8.4399.com/4399swf/upload_swf/ftp36/a/Build/UnityLoader.js',
    'https://s8.4399.com/4399swf/upload_swf/ftp36/a/Build/data.unityweb',
    'https://cdn.example.com/game/assets/atlas.json',
  ];
  for (const u of game) assert.equal(isTrackingUrl(u), false, u);
});

test('isShellAsset 识别 4399 h5mini 壳脚本，不误伤游戏本体', () => {
  assert.equal(isShellAsset('https://cdn.h5wan.4399sj.com/h5mini-2.0/dist/static/js/app.0e6e.js'), true);
  assert.equal(isShellAsset('https://h.api.4399.com/h5mini-2.0/h5api-interface.php'), true);
  assert.equal(isShellAsset('https://cdn.h5wan.4399sj.com/h5web-frame/dist/static/img/loading-bg.jpg'), true);
  assert.equal(isShellAsset('https://s8.4399.com/4399swf/upload_swf/ftp46/03/gameIndex.html'), false);
  assert.equal(isShellAsset('https://s8.4399.com/4399swf/upload_swf/ftp46/03/Build/HTML5.wasm'), false);
});

test('buildH5Index / findH5Resource 支持精确、忽略查询串与根路径查找', () => {
  const map = {
    entryUrl: 'https://s8.4399.com/game/index.html',
    entryFinalUrl: 'https://s8.4399.com/game/index.html',
    entryKey: 's8.4399.com/game/index.html',
    shell: true,
    resources: [
      { key: 's8.4399.com/game/gameIndex.html', baseKey: 's8.4399.com/game/gameIndex.html', host: 's8.4399.com', file: 'web/a.html', contentType: 'text/html', size: 10 },
      { key: 'cdn.other.com/lib.js?v=2', baseKey: 'cdn.other.com/lib.js', host: 'cdn.other.com', file: 'web/b.js', contentType: 'application/javascript', size: 20 },
    ],
  };
  const index = buildH5Index(map);
  assert.equal(index.entryHost, 's8.4399.com');
  assert.equal(findH5Resource(index, 's8.4399.com/game/gameIndex.html', '').file, 'web/a.html');
  assert.equal(findH5Resource(index, 's8.4399.com/game/gameIndex.html', '?t=1').file, 'web/a.html');
  assert.equal(findH5Resource(index, 'cdn.other.com/lib.js', '?v=2').file, 'web/b.js');
  // 页面里的根路径资源：按入口 host 补齐
  assert.equal(findH5Resource(index, 'game/gameIndex.html', '').file, 'web/a.html');
  assert.equal(findH5Resource(index, 'unknown/x.js', ''), null);
});

test('buildH5Index 的 entryHost 取自 entryKey 对应资源（壳游戏的内层页面）', () => {
  const map = {
    entryKey: 'g2.4399.com/inner/gameIndex.html',
    entryFinalUrl: 'https://s8.4399.com/shell/index.html',
    resources: [
      { key: 'g2.4399.com/inner/gameIndex.html', baseKey: 'g2.4399.com/inner/gameIndex.html', host: 'g2.4399.com', file: 'web/x.html' },
    ],
  };
  const index = buildH5Index(map);
  assert.equal(index.entryHost, 'g2.4399.com');
});

test('h5HostAllowed 只允许已保存资源所在的站点根域', () => {
  const index = buildH5Index({
    entryKey: 's8.4399.com/game/index.html',
    resources: [{ key: 's8.4399.com/game/index.html', baseKey: 's8.4399.com/game/index.html', host: 's8.4399.com', file: 'web/a.html' }],
  });
  assert.equal(h5HostAllowed(index, 's8.4399.com'), true);
  assert.equal(h5HostAllowed(index, 'img.4399.com'), true);
  assert.equal(h5HostAllowed(index, 'evil.com'), false);
  assert.equal(h5HostAllowed(index, ''), false);
});

test('extForResource / mimeForResource 生成落盘扩展名与响应类型', () => {
  assert.equal(extForResource('https://a.com/game.json', 'application/json'), 'json');
  assert.equal(extForResource('https://a.com/Build/HTML5.wasm', 'application/wasm'), 'wasm');
  assert.equal(extForResource('https://a.com/Build/HTML5.dat', 'application/octet-stream'), 'dat');
  assert.equal(extForResource('https://a.com/load?id=1', 'text/javascript; charset=utf-8'), 'js');
  assert.equal(extForResource('https://a.com/x', 'application/wasm'), 'wasm');
  assert.equal(extForResource('https://a.com/x', ''), 'bin');
  assert.equal(mimeForResource('application/javascript; charset=utf-8', 'js'), 'application/javascript; charset=utf-8');
  assert.equal(mimeForResource('application/octet-stream', 'wasm'), 'application/wasm');
  assert.equal(mimeForResource('', 'html'), 'text/html; charset=utf-8');
});

test('isLoginUrl 只把从 4399 页面跳走的 SSO / 登录页判定为需要登录', () => {
  const entry = 'https://www.zxwyouxi.com/g/100067534';
  assert.equal(isLoginUrl('https://u.4399.com/sso/zxwyouxi/login.html?x=1', entry), true);
  assert.equal(isLoginUrl('https://ptlogin.4399.com/oauth2/authorize.do', entry), true);
  assert.equal(isLoginUrl('https://www.zxwyouxi.com/g/100067534', entry), false);
  // 同域跳转不算登录
  assert.equal(isLoginUrl('https://s8.4399.com/game/index.html', 'https://s8.4399.com/start.html'), false);
  // 非 4399 站点的登录页不误判
  assert.equal(isLoginUrl('https://example.com/login.html', 'https://game.example.com/index.html'), false);
});
