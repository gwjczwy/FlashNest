'use strict';

const zlib = require('node:zlib');

const SWF_SIGNATURES = new Set(['FWS', 'CWS', 'ZWS']);

function isSwfBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 8 && SWF_SIGNATURES.has(buffer.subarray(0, 3).toString('latin1'));
}

/**
 * 把 CWS（zlib 压缩）还原为未压缩的 SWF 字节。ZWS（LZMA）保持原样。
 */
function decompressSwf(buffer) {
  if (!isSwfBuffer(buffer)) return null;
  const signature = buffer.subarray(0, 3).toString('latin1');
  if (signature !== 'CWS') return buffer;
  try {
    const inflated = zlib.inflateSync(buffer.subarray(8));
    const out = Buffer.concat([Buffer.from('FWS', 'latin1'), buffer.subarray(3, 8), inflated]);
    out.writeUInt32LE(8 + inflated.length, 4);
    return out;
  } catch {
    return null;
  }
}

function parseSwfHeader(buffer) {
  if (!isSwfBuffer(buffer)) {
    return { valid: false, error: '不是有效的 SWF 文件' };
  }
  const signature = buffer.subarray(0, 3).toString('latin1');
  const version = buffer[3];
  const declaredLength = buffer.readUInt32LE(4);
  const compressed = signature === 'CWS';
  const lzma = signature === 'ZWS';
  const result = {
    valid: true,
    signature,
    version,
    compressed,
    lzma,
    declaredLength,
    width: 0,
    height: 0,
  };

  const plain = decompressSwf(buffer);
  if (!plain || plain.length < 17) return result;

  try {
    let bitPos = 8 * 8; // 跳过 8 字节文件头
    const readUB = (bits) => {
      let value = 0;
      for (let i = 0; i < bits; i++) {
        const byte = plain[Math.floor(bitPos / 8)] || 0;
        value = (value << 1) | ((byte >> (7 - (bitPos % 8))) & 1);
        bitPos++;
      }
      return value >>> 0;
    };
    const readSB = (bits) => {
      const value = readUB(bits);
      const sign = 1 << (bits - 1);
      return (value & sign) ? value - (sign << 1) : value;
    };
    const nBits = readUB(5);
    if (nBits < 8 || nBits > 24) return result;
    const xMin = readSB(nBits);
    const xMax = readSB(nBits);
    const yMin = readSB(nBits);
    const yMax = readSB(nBits);
    const width = Math.round((xMax - xMin) / 20);
    const height = Math.round((yMax - yMin) / 20);
    if (width > 0 && height > 0 && width <= 10000 && height <= 10000) {
      result.width = width;
      result.height = height;
    }
  } catch {
    // 尺寸解析失败不影响保存和播放
  }
  return result;
}

/**
 * 从 SWF 中提取它可能加载/引用的其它 .swf 文件名。
 * 4399 的 play.swf 加载器只有几百字节，真正的游戏名就写在它的字符串表里。
 */
function extractSwfRefs(buffer) {
  const plain = decompressSwf(buffer);
  if (!plain) return [];
  const refs = [];
  const text = plain.toString('latin1');
  const re = /[A-Za-z0-9_\-./\\:%?&=]+\.swf(?:\?[A-Za-z0-9_=&%.\-]*)?/gi;
  let m;
  while ((m = re.exec(text))) {
    let ref = m[0];
    // 排除二进制前缀粘连的乱码，只保留可打印片段
    const cleanMatch = /[A-Za-z0-9_\-./\\:%?&=]+\.swf(?:\?[A-Za-z0-9_=&%.\-]*)?$/i.exec(ref);
    if (!cleanMatch) continue;
    ref = cleanMatch[0].replace(/\\/g, '/');
    if (/^(?:http|https|file|fscommand):/i.test(ref)) continue;
    if (/^\//.test(ref) && !/^\/[\w.-]+\/[\w./-]+\.swf/i.test(ref)) continue;
    // 过滤 Flash 播放器/站点公共资源，它们通常不是真正的游戏
    if (/^(?:null|null\.swf|undefined\.swf)$/i.test(ref)) continue;
    if (/^(?:play|main|index|loader|loading|preloader|game)\.swf$/i.test(ref) && ref.length < 16) {
      // 仍然保留，真正筛选交给解析器逐个探测；这里只去重
    }
    if (!refs.some((x) => x.toLowerCase() === ref.toLowerCase())) refs.push(ref);
    if (refs.length >= 16) break;
  }
  return refs;
}

module.exports = {
  isSwfBuffer,
  decompressSwf,
  parseSwfHeader,
  extractSwfRefs,
};
