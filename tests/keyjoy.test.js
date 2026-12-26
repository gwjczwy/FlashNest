'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { computePoint, directionVector, createJoystick } = require('../src/vendor/wxgame/keyjoy');

function fakeKey(key, extra = {}) {
  const calls = { prevent: 0, stop: 0 };
  return {
    key,
    target: null,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    preventDefault() { calls.prevent++; },
    stopImmediatePropagation() { calls.stop++; },
    _calls: calls,
    ...extra,
  };
}

test('方向计算：单方向与 4 个斜向模长一致（1/√2 归一化）', () => {
  const up = computePoint(1, 800, 600);
  const right = computePoint(8, 800, 600);
  const upRight = computePoint(9, 800, 600);
  const downLeft = computePoint(6, 800, 600);
  const len = (p) => Math.hypot(p.tx - p.ox, p.ty - p.oy);
  assert.ok(Math.abs(len(up) - len(upRight)) <= 2); // 取整误差 <= 2px
  assert.ok(Math.abs(len(right) - len(downLeft)) <= 2);
  assert.ok(upRight.tx > upRight.ox && upRight.ty < upRight.oy);
  assert.ok(downLeft.tx < downLeft.ox && downLeft.ty > downLeft.oy);
  assert.deepEqual(directionVector(3), { dx: 0, dy: 0 }); // 上+下抵消
  assert.deepEqual(directionVector(12), { dx: 0, dy: 0 }); // 左+右抵消
});

test('单按 -> 按住加按斜向 -> 松开一个回单方向：每次重开干净手势，无跨方向拽动与抢键', () => {
  const seq = [];
  const ctrl = createJoystick({ getSize: () => ({ w: 800, h: 600 }), emit: (ph, x, y) => seq.push([ph, x, y]) });

  const kd1 = fakeKey('ArrowUp');
  ctrl.keyDown(kd1);
  assert.equal(kd1._calls.prevent, 1);
  assert.equal(kd1._calls.stop, 1); // 吞掉方向键，避免游戏自带键盘监听抢键

  const phaseTypes = () => seq.map((s) => s[0]).join(' ');
  assert.equal(phaseTypes(), 'start move move');
  assert.deepEqual(seq[0], ['start', 400, 300]); // 起点永远是屏幕中心
  const upEnd = seq[seq.length - 1];

  seq.length = 0;
  ctrl.keyDown(fakeKey('ArrowRight')); // 切到右上斜向
  // 旧手指先抬手 end，然后新的 start(中心) -> move -> move(斜向)，不保留上一次方向点
  assert.equal(seq[0][0], 'end');
  assert.deepEqual(seq[0].slice(1), upEnd.slice(1));
  assert.equal(seq[1][0], 'start');
  assert.deepEqual(seq[1], ['start', 400, 300]);
  const diagEnd = seq[seq.length - 1];
  assert.ok(diagEnd[1] > 400 && diagEnd[2] < 300);

  seq.length = 0;
  ctrl.keyUp(fakeKey('ArrowUp')); // 松开上，只留右
  assert.equal(seq[0][0], 'end');
  assert.equal(seq[1][0], 'start');
  const rightEnd = seq[seq.length - 1];
  assert.ok(rightEnd[1] > 400 && rightEnd[2] === 300);

  seq.length = 0;
  ctrl.keyUp(fakeKey('ArrowRight')); // 全松开 -> 只发一次 end
  assert.deepEqual(seq, [['end', rightEnd[1], rightEnd[2]]]);
  assert.equal(ctrl.isActive(), false);

  // 全部松开后再按不会残留旧状态
  seq.length = 0;
  ctrl.keyUp(fakeKey('ArrowRight'));
  assert.equal(seq.length, 0);
});

test('对向键同按停住抬手，blur 清空；输入框与组合键不拦截', () => {
  const seq = [];
  const ctrl = createJoystick({ getSize: () => ({ w: 800, h: 600 }), emit: (ph, x, y) => seq.push([ph, x, y]) });
  ctrl.keyDown(fakeKey('ArrowLeft'));
  seq.length = 0;
  ctrl.keyDown(fakeKey('ArrowRight')); // 左+右相消
  assert.equal(seq[seq.length - 1][0], 'end');
  assert.equal(ctrl.isActive(), false);
  seq.length = 0;
  ctrl.keyUp(fakeKey('ArrowLeft')); // 剩右，恢复向右
  assert.equal(seq[seq.length - 1][0], 'move');
  ctrl.reset();
  assert.equal(ctrl.isActive(), false);

  const inInput = fakeKey('ArrowUp', { target: { tagName: 'INPUT' } });
  assert.equal(ctrl.keyDown(inInput), false);
  assert.equal(inInput._calls.prevent, 0);
  const withMeta = fakeKey('ArrowUp', { metaKey: true });
  assert.equal(ctrl.keyDown(withMeta), false);
});

test('keyjoy.js 先于 shim.js 加载到微信小游戏运行页', () => {
  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'lib', 'server.js'), 'utf8');
  const i1 = serverSrc.indexOf('/wxgame-runtime/keyjoy.js');
  const i2 = serverSrc.indexOf('/wxgame-runtime/shim.js');
  assert.ok(i1 > 0 && i2 > i1);
});
