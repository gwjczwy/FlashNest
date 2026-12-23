'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { unwrapSwf, needsStage3D, needsMiniclipGate } = require('../src/main/lib/swf-unwrap');
const { decompressSwf, parseSwfHeader } = require('../src/main/lib/swf');

function makeSwf(version, width, height, extra = Buffer.alloc(0), signature = 'FWS') {
  const bits = [];
  const nBits = 15;
  const push = (value, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(nBits, 5);
  push(0, nBits);
  push(width * 20, nBits);
  push(0, nBits);
  push(height * 20, nBits);
  while (bits.length % 8) bits.push(0);
  const rect = Buffer.alloc(bits.length / 8);
  bits.forEach((b, i) => {
    if (b) rect[i >> 3] |= 0x80 >> (i & 7);
  });
  const body = Buffer.concat([rect, Buffer.from([0x00, 0x00]), extra]);
  const header = Buffer.alloc(8);
  header.write('FWS', 0, 'latin1');
  header[3] = version;
  header.writeUInt32LE(8 + body.length, 4);
  const plain = Buffer.concat([header, body]);
  if (signature === 'CWS') {
    const out = Buffer.alloc(8);
    out.write('CWS', 0, 'latin1');
    out[3] = version;
    out.writeUInt32LE(plain.length, 4);
    return Buffer.concat([out, zlib.deflateSync(body)]);
  }
  return plain;
}

function makeShell(embeddedList, { marker = 'Pre918Loader', width = 207, height = 60 } = {}) {
  const markerBuf = Buffer.from(`\u0000${marker}\u0000System4399Manager\u0000L4399Main_gamefile\u0000`, 'latin1');
  const extra = Buffer.concat([markerBuf, ...embeddedList]);
  return makeSwf(9, width, height, extra);
}

test('unwrapSwf 拆出 4399 壳里内嵌的真实游戏 SWF（含 Stage3D 检测）', () => {
  const inner = makeSwf(11, 640, 580, Buffer.concat([Buffer.from('real-game-payload-with-Stage3D-marker'), Buffer.alloc(1500, 0x41)]), 'CWS');
  const small = makeSwf(9, 80, 30, Buffer.from('tiny-helper'), 'CWS');
  // 小内嵌排在前面，也要选中体积更大的真实游戏
  const shell = makeShell([small, Buffer.from([0, 0, 0, 0]), inner]);
  const result = unwrapSwf(shell);
  assert.ok(result, '应该识别为壳并拆出内嵌 SWF');
  assert.equal(result.width, 640);
  assert.equal(result.height, 580);
  assert.equal(result.version, 11);
  assert.equal(result.stage3d, true);
  assert.equal(result.originalSize, shell.length);
  const plain = decompressSwf(result.buffer);
  assert.ok(plain);
  assert.ok(plain.includes(Buffer.from('real-game-payload')));
  assert.equal(parseSwfHeader(result.buffer).width, 640);
});

test('unwrapSwf 对普通游戏 SWF 和非壳数据返回 null', () => {
  const plainGame = makeSwf(11, 640, 580, Buffer.from('normal-game'), 'CWS');
  assert.equal(unwrapSwf(plainGame), null);
  const shellWithoutInner = makeShell([Buffer.from('no inner here')]);
  assert.equal(unwrapSwf(shellWithoutInner), null);
  assert.equal(unwrapSwf(Buffer.from('not a swf')), null);
});

test('needsStage3D 区分普通游戏与 3D 游戏', () => {
  assert.equal(needsStage3D(makeSwf(11, 640, 480, Buffer.from('plain'), 'CWS')), false);
  assert.equal(needsStage3D(makeSwf(19, 800, 500, Buffer.from('flash.display3D'), 'CWS')), true);
});

test('needsMiniclipGate 识别依赖 Miniclip 在线门控组件的游戏', () => {
  const gated = makeSwf(8, 590, 400, Buffer.from('http://www.miniclip.com/swfcontent/components/gatekeeper_as2.swf'), 'CWS');
  assert.equal(needsMiniclipGate(gated), true);
  assert.equal(needsMiniclipGate(makeSwf(8, 590, 400, Buffer.from('normal-game'), 'CWS')), false);
  assert.equal(needsMiniclipGate(Buffer.from('not a swf')), false);
});
