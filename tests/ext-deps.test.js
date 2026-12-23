'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {
  emptySwf, gatekeeperShim, extractExternalSwfs, detectExternalDeps, resolveExternalSwf, extCacheFile,
} = require('../src/main/lib/ext-deps');
const { isSwfBuffer } = require('../src/main/lib/swf');

function makeSwf(text, signature = 'CWS') {
  const bits = [];
  const nBits = 15;
  const push = (value, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(nBits, 5);
  push(0, nBits);
  push(590 * 20, nBits);
  push(0, nBits);
  push(400 * 20, nBits);
  while (bits.length % 8) bits.push(0);
  const rect = Buffer.alloc(bits.length / 8);
  bits.forEach((b, i) => {
    if (b) rect[i >> 3] |= 0x80 >> (i & 7);
  });
  const body = Buffer.concat([rect, Buffer.from([0x00, 0x00]), Buffer.from(text, 'latin1')]);
  const header = Buffer.alloc(8);
  header.write('FWS', 0, 'latin1');
  header[3] = 8;
  header.writeUInt32LE(8 + body.length, 4);
  const plain = Buffer.concat([header, body]);
  if (signature === 'CWS') {
    const out = Buffer.alloc(8);
    out.write('CWS', 0, 'latin1');
    out[3] = 8;
    out.writeUInt32LE(plain.length, 4);
    return Buffer.concat([out, zlib.deflateSync(body)]);
  }
  return plain;
}

test('extractExternalSwfs 从压缩 SWF 里提取外链 SWF 地址并去重', () => {
  const swf = makeSwf([
    'http://www.miniclip.com/swfcontent/components/gatekeeper_as2.swf',
    'http://www.miniclip.com/swfcontent/components/gatekeeper_as2.swf',
    'https://cdn.example.com/assets/logo.png',
    'http://www.miniclip.com/swfcontent/components/game_offsite_as2.swf',
  ].join('\0'));
  const urls = extractExternalSwfs(swf);
  assert.deepEqual(urls, [
    'http://www.miniclip.com/swfcontent/components/gatekeeper_as2.swf',
    'http://www.miniclip.com/swfcontent/components/game_offsite_as2.swf',
  ]);
});

test('detectExternalDeps 识别老门控游戏并给出虚拟域名', () => {
  const gated = makeSwf('new com.miniclip.gatekeeper.GatekeeperLoader(); http://www.miniclip.com/swfcontent/components/gatekeeper_as2.swf');
  const info = detectExternalDeps(gated);
  assert.equal(info.compatHost, 'www.miniclip.com');
  assert.equal(info.gate, true);
  assert.ok(info.externalSwfs.length >= 1);

  // 只有来源站 CDN 的外链 SWF 时不启用虚拟域名（避免把页面域名改成 4399 资源站）
  const cdnOnly = makeSwf('http://s8.4399.com/4399swf/demo/part.swf');
  assert.equal(detectExternalDeps(cdnOnly).compatHost, '');

  // 普通游戏不受影响
  assert.equal(detectExternalDeps(makeSwf('normal-game-no-links')).compatHost, '');
  assert.equal(detectExternalDeps(Buffer.from('not swf')).compatHost, '');
});

test('内置门控垫片与空 SWF 兜底都是合法 SWF', () => {
  const shim = gatekeeperShim();
  assert.ok(isSwfBuffer(shim));
  assert.ok(shim.length > 100);
  assert.ok(isSwfBuffer(emptySwf()));
});

test('resolveExternalSwf 优先内置垫片、使用缓存，并在离线/失败时回退空 SWF', async () => {
  const shimHit = await resolveExternalSwf('http://www.miniclip.com/swfcontent/components/gatekeeper_as2.swf', {});
  assert.equal(shimHit.source, 'shim');
  assert.equal(shimHit.buffer.length, gatekeeperShim().length);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-ext-'));
  const url = 'http://legacy.invalid/components/missing.swf';
  assert.ok(extCacheFile(dir, url).startsWith(dir));
  const cachedSwf = makeSwf('cached-component');
  try {
    fs.writeFileSync(extCacheFile(dir, url), cachedSwf);
    const cached = await resolveExternalSwf(url, { cacheDir: dir });
    assert.equal(cached.source, 'cache');
    assert.equal(cached.buffer.length, cachedSwf.length);

    const missingUrl = 'http://legacy.invalid/components/not-cached.swf';
    const miss = await resolveExternalSwf(missingUrl, { cacheDir: dir, timeoutMs: 20, waybackTimeoutMs: 20 });
    assert.equal(miss.source, 'empty');
    assert.ok(isSwfBuffer(miss.buffer));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
