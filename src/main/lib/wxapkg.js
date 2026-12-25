'use strict';

/**
 * 微信小程序 / 小游戏代码包（.wxapkg）解析与解包。
 *
 * 明文包（Android / macOS 本机缓存）：
 *   [0]        0xBE 标记
 *   [14..18)   文件数量（uint32 BE）
 *   [18..)     目录表：每条 = 名称长度(4) + 名称 + 数据偏移(4) + 数据大小(4)
 * 数据偏移是相对整个文件的绝对偏移。
 *
 * PC 端加密包以 "V1MMWX" 开头：
 *   去掉 6 字节魔数后用 PBKDF2(appid, 'saltiest', 1000) 派生的 32 字节 key + 固定 IV
 *   做 AES-256-CBC 解密前 1024 字节；之后每个字节与 appid 倒数第二个字符异或。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PC_MAGIC = Buffer.from('V1MMWX', 'ascii');
const PC_SALT = 'saltiest';
const PC_IV = Buffer.from('the iv: 16 bytes', 'latin1');
const PC_HEAD_SIZE = 1024;

function isPcEncrypted(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > PC_MAGIC.length && buffer.subarray(0, PC_MAGIC.length).equals(PC_MAGIC);
}

function decryptPcWxapkg(buffer, appid) {
  if (!appid || !/^[a-z0-9_-]{4,64}$/i.test(appid)) throw new Error('PC 加密包需要提供 appid 才能解密');
  const body = buffer.subarray(PC_MAGIC.length);
  if (body.length < PC_HEAD_SIZE) throw new Error('wxapkg 文件不完整');
  const key = crypto.pbkdf2Sync(appid, PC_SALT, 1000, 32, 'sha1');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, PC_IV);
  decipher.setAutoPadding(false);
  const head = Buffer.concat([decipher.update(body.subarray(0, PC_HEAD_SIZE)), decipher.final()]);
  // 加密头按 1024 字节补齐做 PKCS#7，明文可能不足 1024 字节：去掉末尾填充，
  // 否则目录表正好跨过 1024 边界时会错位（微信 4.x 多分包小游戏常见）。
  let prefix = head;
  const pad = head[PC_HEAD_SIZE - 1];
  if (pad >= 1 && pad <= 16) {
    let valid = true;
    for (let i = PC_HEAD_SIZE - pad; i < PC_HEAD_SIZE; i++) {
      if (head[i] !== pad) { valid = false; break; }
    }
    if (valid) prefix = head.subarray(0, PC_HEAD_SIZE - pad);
  }
  const rest = Buffer.from(body.subarray(PC_HEAD_SIZE));
  const xorKey = appid.charCodeAt(appid.length - 2) & 0xff;
  for (let i = 0; i < rest.length; i++) rest[i] ^= xorKey;
  return Buffer.concat([prefix, rest]);
}

/** 把包内路径变成安全的相对路径；非法路径返回空串。 */
function safeEntryName(raw) {
  const name = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!name) return '';
  const parts = [];
  for (const seg of name.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return '';
    if (/[\0]/.test(seg)) return '';
    parts.push(seg);
  }
  return parts.join('/');
}

function parseWxapkg(input, options = {}) {
  let buffer = input;
  let encrypted = false;
  if (isPcEncrypted(buffer)) {
    buffer = decryptPcWxapkg(buffer, options.appid);
    encrypted = true;
  }
  if (!Buffer.isBuffer(buffer) || buffer.length < 18) throw new Error('不是有效的 wxapkg 文件（长度不足）');
  if (buffer[0] !== 0xbe) throw new Error('不是有效的 wxapkg 文件（缺少 0xBE 标记）');
  const count = buffer.readUInt32BE(14);
  if (count > 200000) throw new Error('wxapkg 目录表异常');
  const files = [];
  let pos = 18;
  for (let i = 0; i < count; i++) {
    if (pos + 4 > buffer.length) throw new Error('wxapkg 目录表被截断');
    const nameLen = buffer.readUInt32BE(pos);
    pos += 4;
    if (nameLen > 4096 || pos + nameLen + 8 > buffer.length) throw new Error('wxapkg 目录项异常');
    const rawName = buffer.subarray(pos, pos + nameLen).toString('utf8');
    pos += nameLen;
    const offset = buffer.readUInt32BE(pos);
    const size = buffer.readUInt32BE(pos + 4);
    pos += 8;
    const name = safeEntryName(rawName);
    if (!name) continue;
    if (offset + size > buffer.length) {
      // 有些包尾部会截断无用条目，跳过而不是整体失败
      continue;
    }
    files.push({ name, rawName, offset, size });
  }
  return { buffer, encrypted, files };
}

function readWxapkgEntry(parsed, targetName) {
  const want = String(targetName || '').replace(/^\/+/, '');
  const hit = parsed.files.find((f) => f.name === want || f.rawName === '/' + want);
  if (!hit) return null;
  return parsed.buffer.subarray(hit.offset, hit.offset + hit.size);
}

function extractWxapkg(input, options = {}) {
  const parsed = parseWxapkg(input, options);
  const outDir = options.outDir;
  if (!outDir) throw new Error('缺少解包输出目录');
  const root = path.resolve(outDir);
  let written = 0;
  let bytes = 0;
  for (const file of parsed.files) {
    // 以 "/" 结尾或大小为 0 且无扩展名的条目是目录
    if (file.rawName.endsWith('/')) continue;
    const dest = path.resolve(root, file.name);
    if (dest !== root && !dest.startsWith(root + path.sep)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, parsed.buffer.subarray(file.offset, file.offset + file.size));
    written++;
    bytes += file.size;
  }
  return { files: parsed.files, written, bytes, encrypted: parsed.encrypted };
}

module.exports = {
  isPcEncrypted,
  decryptPcWxapkg,
  parseWxapkg,
  readWxapkgEntry,
  extractWxapkg,
  safeEntryName,
};
