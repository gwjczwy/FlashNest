'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isWxPlayUrl, buildTouchCommand } = require('../src/main/lib/wxtouch');

test('只识别微信小游戏播放窗口地址', () => {
  assert.equal(isWxPlayUrl('http://127.0.0.1:4567/play/wx_wx22b85c4a9758efd1?engine=wxgame'), true);
  assert.equal(isWxPlayUrl('http://127.0.0.1:4567/play/wx_wx22b85c4a9758efd1?foo=1&engine=wxgame'), true);
  assert.equal(isWxPlayUrl('http://127.0.0.1:4567/play/wx_wx22b85c4a9758efd1?engine=h5'), false);
  assert.equal(isWxPlayUrl('http://127.0.0.1:4567/play/wx_wx22b85c4a9758efd1?engine=wxgame2'), false);
  assert.equal(isWxPlayUrl('http://127.0.0.1:4567/play/g1'), false);
  assert.equal(isWxPlayUrl('file:///Applications/FlashNest.app/src/renderer/index.html'), false);
  assert.equal(isWxPlayUrl(''), false);
  assert.equal(isWxPlayUrl(null), false);
});

test('摇杆指令翻译为 DevTools 触摸事件（start/move/end/cancel）', () => {
  assert.deepEqual(buildTouchCommand('start', 220, 390), {
    type: 'touchStart', touchPoints: [{ x: 220, y: 390, id: 1 }],
  });
  assert.deepEqual(buildTouchCommand('move', 290.5, 320.25), {
    type: 'touchMove', touchPoints: [{ x: 290.5, y: 320.25, id: 1 }],
  });
  assert.deepEqual(buildTouchCommand('end', 290, 390), { type: 'touchEnd', touchPoints: [] });
  assert.deepEqual(buildTouchCommand('cancel', 290, 390), { type: 'touchCancel', touchPoints: [] });
  // 无效输入不发送
  assert.equal(buildTouchCommand('start', NaN, 100), null);
  assert.equal(buildTouchCommand('move', 100, Infinity), null);
  assert.equal(buildTouchCommand('tap', 100, 100), null);
  assert.equal(buildTouchCommand('', 0, 0), null);
});
