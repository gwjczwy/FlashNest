'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  isPcEncrypted,
  decryptPcWxapkg,
  parseWxapkg,
  readWxapkgEntry,
  extractWxapkg,
  safeEntryName,
} = require('../src/main/lib/wxapkg');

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

function encryptPc(plain, appid) {
  const key = crypto.pbkdf2Sync(appid, 'saltiest', 1000, 32, 'sha1');
  const iv = Buffer.from('the iv: 16 bytes', 'latin1');
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  const head = Buffer.concat([cipher.update(plain.subarray(0, 1024)), cipher.final()]);
  const rest = Buffer.from(plain.subarray(1024));
  const xorKey = appid.charCodeAt(appid.length - 2) & 0xff;
  for (let i = 0; i < rest.length; i++) rest[i] ^= xorKey;
  return Buffer.concat([Buffer.from('V1MMWX', 'ascii'), head, rest]);
}

test('解析明文 wxapkg 并读取包内文件', () => {
  const pkg = buildWxapkg([
    ['game.js', 'require("game.js")'],
    ['app-config.json', JSON.stringify({ deviceOrientation: 'portrait' })],
    ['dir/sub.txt', 'hello'],
  ]);
  const parsed = parseWxapkg(pkg);
  assert.equal(parsed.encrypted, false);
  assert.deepEqual(parsed.files.map((f) => f.name), ['game.js', 'app-config.json', 'dir/sub.txt']);
  assert.equal(readWxapkgEntry(parsed, 'game.js').toString('utf8'), 'require("game.js")');
  assert.equal(readWxapkgEntry(parsed, 'missing.js'), null);
});

test('解包到目录并保持子目录结构', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxapkg-'));
  try {
    const pkg = buildWxapkg([
      ['game.js', 'console.log(1)'],
      ['sub/config.json', '{"a":1}'],
    ]);
    const res = extractWxapkg(pkg, { outDir: dir });
    assert.equal(res.written, 2);
    assert.equal(fs.readFileSync(path.join(dir, 'game.js'), 'utf8'), 'console.log(1)');
    assert.equal(fs.readFileSync(path.join(dir, 'sub', 'config.json'), 'utf8'), '{"a":1}');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('safeEntryName 拒绝越界路径与空字节', () => {
  assert.equal(safeEntryName('/game.js'), 'game.js');
  assert.equal(safeEntryName('sub\\win.js'), 'sub/win.js');
  assert.equal(safeEntryName('../evil.js'), '');
  assert.equal(safeEntryName('a/../../evil.js'), '');
  assert.equal(safeEntryName('a/\0b.js'), '');
});

test('PC 加密包可脱敏还原，round-trip 一致', () => {
  const body = buildWxapkg([['game.js', 'x'.repeat(64)]]);
  const plain = Buffer.concat([body, Buffer.alloc(Math.max(0, 1024 + 32 - body.length))]);
  const appid = 'wx0123456789abcdef';
  const enc = encryptPc(plain, appid);
  assert.equal(isPcEncrypted(enc), true);
  assert.equal(isPcEncrypted(plain), false);
  const dec = decryptPcWxapkg(enc, appid);
  assert.equal(dec.length, plain.length);
  assert.equal(dec.equals(plain), true);
  const parsed = parseWxapkg(enc, { appid });
  assert.equal(parsed.encrypted, true);
  assert.equal(readWxapkgEntry(parsed, 'game.js').toString('utf8'), 'x'.repeat(64));
});

test('PC 加密包头含 PKCS7 填充（微信 4.x）时目录表跨界仍能正确解析', () => {
  // 构造一个目录表跨过 1024 字节边界的大包
  const entries = [];
  for (let i = 0; i < 40; i++) entries.push([`assets/some/long/path/file_${i}.json`, '{"i":' + i + '}']);
  entries.push(['game.js', 'require("game.js");']);
  entries.push(['app-config.json', JSON.stringify({ deviceOrientation: 'portrait', subPackages: [{ name: 'wasmcode', root: '/wasmcode/' }] })]);
  const body = buildWxapkg(entries);
  assert.ok(body.length > 1400);
  const appid = 'wx7eff530bd5794fc3';
  const pad = 7;
  const prefixLen = 1024 - pad;
  const prefix = body.subarray(0, prefixLen);
  const paddedHead = Buffer.concat([prefix, Buffer.alloc(pad, pad)]);
  assert.equal(paddedHead.length, 1024);
  const key = crypto.pbkdf2Sync(appid, 'saltiest', 1000, 32, 'sha1');
  const cipher = crypto.createCipheriv('aes-256-cbc', key, Buffer.from('the iv: 16 bytes', 'latin1'));
  cipher.setAutoPadding(false);
  const encHead = Buffer.concat([cipher.update(paddedHead), cipher.final()]);
  const rest = Buffer.from(body.subarray(prefixLen));
  const xorKey = appid.charCodeAt(appid.length - 2) & 0xff;
  for (let i = 0; i < rest.length; i++) rest[i] ^= xorKey;
  const enc = Buffer.concat([Buffer.from('V1MMWX', 'ascii'), encHead, rest]);
  const parsed = parseWxapkg(enc, { appid });
  assert.equal(parsed.encrypted, true);
  assert.equal(parsed.files.length, entries.length);
  assert.equal(readWxapkgEntry(parsed, 'game.js').toString('utf8'), 'require("game.js");');
  assert.equal(readWxapkgEntry(parsed, 'assets/some/long/path/file_39.json').toString('utf8'), '{"i":39}');
  const dec = decryptPcWxapkg(enc, appid);
  assert.equal(dec.equals(body), true);
});

test('非法包会给出明确错误', () => {
  assert.throws(() => parseWxapkg(Buffer.from('not a wxapkg')), /wxapkg/);
  assert.throws(() => parseWxapkg(Buffer.from('short')), /wxapkg/);
  assert.throws(() => decryptPcWxapkg(Buffer.from('V1MMWX' + 'x'.repeat(2000)), ''), /appid/);
});
