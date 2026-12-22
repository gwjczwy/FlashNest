'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { isSwfBuffer, decompressSwf, parseSwfHeader, extractSwfRefs } = require('../src/main/lib/swf');

/** 生成一个带舞台尺寸的最小 SWF 字节流（RECT + 帧率 + 帧数 + End 标签）。 */
function makeSwfBuffer(width, height, { signature = 'FWS', version = 10, extra = '' } = {}) {
  const nBits = 15;
  const xs = [0, Math.round(width * 20), 0, Math.round(height * 20)];
  let bits = '';
  const pushBits = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits += (value >> i) & 1;
  };
  pushBits(nBits, 5);
  for (const value of xs) pushBits(value < 0 ? (1 << nBits) + value : value, nBits);
  while (bits.length % 8 !== 0) bits += '0';
  const rect = Buffer.alloc(bits.length / 8);
  for (let i = 0; i < rect.length; i++) rect[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);

  const body = Buffer.concat([
    rect,
    Buffer.from([0x00, 0x18]), // 帧率 24fps
    Buffer.from([0x01, 0x00]), // 总帧数
    Buffer.from([0x40, 0x00]), // End 标签
    Buffer.from(extra, 'latin1'),
  ]);
  const header = Buffer.alloc(8);
  header.write(signature, 0, 'latin1');
  header[3] = version;
  header.writeUInt32LE(8 + body.length, 4);
  if (signature === 'CWS') return Buffer.concat([header, zlib.deflateSync(body)]);
  return Buffer.concat([header, body]);
}

test('isSwfBuffer 识别 FWS / CWS / ZWS 文件头', () => {
  for (const signature of ['FWS', 'CWS', 'ZWS']) {
    assert.equal(isSwfBuffer(makeSwfBuffer(800, 600, { signature })), true, signature);
  }
  assert.equal(isSwfBuffer(Buffer.from('not a swf file')), false);
  assert.equal(isSwfBuffer(Buffer.from('FWS')), false);
  assert.equal(isSwfBuffer(null), false);
});

test('parseSwfHeader 从未压缩的 FWS 中读出舞台尺寸和版本', () => {
  const header = parseSwfHeader(makeSwfBuffer(800, 600, { version: 9 }));
  assert.equal(header.valid, true);
  assert.equal(header.signature, 'FWS');
  assert.equal(header.version, 9);
  assert.equal(header.width, 800);
  assert.equal(header.height, 600);
  assert.equal(header.compressed, false);
});

test('parseSwfHeader 自动解压 CWS 并得到同样的尺寸', () => {
  const header = parseSwfHeader(makeSwfBuffer(700, 520, { signature: 'CWS', version: 10 }));
  assert.equal(header.signature, 'CWS');
  assert.equal(header.compressed, true);
  assert.equal(header.version, 10);
  assert.equal(header.width, 700);
  assert.equal(header.height, 520);
});

test('decompressSwf 把 CWS 还原成 FWS，非 CWS 原样返回', () => {
  const compressed = makeSwfBuffer(640, 480, { signature: 'CWS' });
  const plain = decompressSwf(compressed);
  assert.equal(plain.subarray(0, 3).toString('latin1'), 'FWS');
  assert.equal(parseSwfHeader(plain).width, 640);
  assert.equal(parseSwfHeader(plain).height, 480);

  const fws = makeSwfBuffer(640, 480);
  assert.equal(decompressSwf(fws), fws);

  const broken = Buffer.concat([Buffer.from('CWS'), Buffer.from([10, 0, 0, 0, 0]), Buffer.from('garbage')]);
  assert.equal(decompressSwf(broken), null);
});

test('parseSwfHeader 对非法数据返回 valid:false', () => {
  assert.equal(parseSwfHeader(Buffer.from('hello world')).valid, false);
  const zws = parseSwfHeader(makeSwfBuffer(800, 600, { signature: 'ZWS', version: 13 }));
  assert.equal(zws.valid, true);
  assert.equal(zws.lzma, true);
  assert.equal(zws.version, 13);
});

test('extractSwfRefs 从 CWS 加载器字符串里提取被引用的 SWF 名称', () => {
  const loader = makeSwfBuffer(800, 600, {
    signature: 'CWS',
    extra: '\0xieeyewan4.swf\0http://cdn.example.com/ad/banner.swf\0loader_extra.swf\0',
  });
  const refs = extractSwfRefs(loader);
  assert.ok(refs.includes('xieeyewan4.swf'), '应包含同目录游戏文件名');
  assert.ok(refs.includes('loader_extra.swf'), '应包含其它相对引用');
  assert.ok(!refs.some((r) => /^https?:/i.test(r)), '绝对地址不是同目录引用，交给调用方处理');
  assert.equal(new Set(refs.map((r) => r.toLowerCase())).size, refs.length, '引用应去重');
});
