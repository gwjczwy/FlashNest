'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isNoiseSwf, isNoiseSwfUrl, isNoiseSavedGame } = require('../src/main/lib/swf-filter');

test('占位/检测 SWF 会被识别为噪声', () => {
  assert.equal(isNoiseSwfUrl('https://www.4399.com/jss/objtest.swf'), true);
  assert.equal(isNoiseSwfUrl('https://www.4399.com/jss/other/detect.swf'), true);
  assert.equal(isNoiseSwfUrl('https://www.4399.com/flash/cell.swf'), true);
  assert.equal(isNoiseSwfUrl('https://s8.4399.com/4399swf/upload_swf/game.swf'), false);
  assert.equal(isNoiseSwf('https://s8.4399.com/4399swf/main.swf', 0), false);
  assert.equal(isNoiseSwf('https://s8.4399.com/4399swf/main.swf', 484), true);
  assert.equal(isNoiseSwf('https://s8.4399.com/4399swf/main.swf', 52000), false);
  assert.equal(isNoiseSwf('not a url', 0), false);
});

test('isNoiseSavedGame 识别被占位 SWF 误存的旧记录', () => {
  assert.equal(isNoiseSavedGame({ swfUrl: 'https://www.4399.com/jss/objtest.swf', size: 484 }), true);
  assert.equal(isNoiseSavedGame({ source: { finalSwfUrl: 'https://www.4399.com/jss/objtest.swf' }, size: 9999 }), true);
  assert.equal(isNoiseSavedGame({ swfUrl: 'https://www.4399.com/flash/cell.swf', size: 3643, width: 550, height: 12 }), true);
  assert.equal(isNoiseSavedGame({ swfUrl: 'https://s8.4399.com/4399swf/main.swf', size: 3643, width: 550, height: 12 }), true);
  assert.equal(isNoiseSavedGame({ swfUrl: 'https://s8.4399.com/4399swf/main.swf', size: 120000, width: 800, height: 600 }), false);
  assert.equal(isNoiseSavedGame(null), false);
});

test('SwfSniffer 忽略 jss 占位 SWF，只收真实游戏', () => {
  const { SwfSniffer } = require('../src/main/lib/sniffer');
  const sn = new SwfSniffer({ session: null, send: null });
  sn.add({ url: 'https://www.4399.com/jss/objtest.swf', size: 484 });
  sn.add({ url: 'https://s8.4399.com/4399swf/main.swf', size: 52000 });
  assert.deepEqual(sn.items.map((i) => i.url), ['https://s8.4399.com/4399swf/main.swf']);
});
