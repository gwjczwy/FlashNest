'use strict';

const zlib = require('node:zlib');
const { isSwfBuffer, decompressSwf, parseSwfHeader } = require('./swf');

/**
 * 4399 的部分 SWF 是「壳」：外面套一层 Pre918Loader / System4399Manager，
 * 真正的游戏 SWF 以压缩字节内嵌在壳的数据里，运行时再自己加载。
 * 内置兼容内核跑这种壳会一直黑屏（壳还会联网请求 4399 的统计/广告 SWF）。
 * 这里把内嵌的真实游戏 SWF 直接拆出来，离线直接播放真游戏。
 */

const SHELL_MARKERS = ['Pre918Loader', 'System4399Manager', 'L4399Main_gamefile'].map((s) => Buffer.from(s, 'latin1'));
const MAX_INNER_SWF = 200 * 1024 * 1024;
const MAX_SCAN = 64 * 1024 * 1024;

function hasShellMarker(plain) {
  if (!plain || plain.length < 16) return false;
  const limit = Math.min(plain.length, 2 * 1024 * 1024);
  const head = plain.subarray(0, limit);
  return SHELL_MARKERS.some((marker) => head.includes(marker));
}

/**
 * 在已解压的壳数据里找内嵌的完整 SWF（CWS / FWS），返回最大的那个。
 */
function extractInnerSwf(plain) {
  const scanEnd = Math.min(plain.length, MAX_SCAN);
  // 先收集所有像样的内嵌 SWF 头，取体积最大的那个才是真正的游戏（壳里还嵌着小的提示组件）
  const candidates = [];
  for (let pos = 8; pos + 8 <= scanEnd; pos++) {
    const b0 = plain[pos];
    // 只找 CWS(0x43) / FWS(0x46)，逐字节扫描很快，命中后再完整校验
    if (b0 !== 0x43 && b0 !== 0x46) continue;
    if (plain[pos + 1] !== 0x57 || plain[pos + 2] !== 0x53) continue;
    const version = plain[pos + 3];
    if (version < 1 || version > 50) continue;
    const declared = plain.readUInt32LE(pos + 4);
    if (declared < 1024 || declared > MAX_INNER_SWF) continue;
    if (b0 === 0x43) candidates.push({ pos, compressed: true, version, declared });
    else if (pos + declared <= plain.length) candidates.push({ pos, compressed: false, version, declared });
  }
  candidates.sort((a, b) => b.declared - a.declared);
  for (const c of candidates) {
    const pos = c.pos;
    let out;
    if (c.compressed) {
      let inflated;
      try {
        inflated = zlib.inflateSync(plain.subarray(pos + 8), { maxOutputLength: MAX_INNER_SWF });
      } catch {
        continue;
      }
      if (inflated.length + 8 !== c.declared) continue;
      let compressed;
      try {
        compressed = zlib.deflateSync(inflated, { level: 6 });
      } catch {
        continue;
      }
      const header = Buffer.alloc(8);
      if (8 + compressed.length >= c.declared) {
        // 压缩后反而更大就直接存未压缩的 FWS，保证兼容
        header.write('FWS', 0, 'latin1');
        header[3] = c.version;
        header.writeUInt32LE(c.declared, 4);
        out = Buffer.concat([header, inflated]);
      } else {
        header.write('CWS', 0, 'latin1');
        header[3] = c.version;
        header.writeUInt32LE(c.declared, 4);
        out = Buffer.concat([header, compressed]);
      }
    } else {
      out = Buffer.from(plain.subarray(pos, pos + c.declared));
    }
    // 校验拆出来的东西是有效 SWF，并且它自己不是另一层壳
    const innerPlain = decompressSwf(out);
    if (!innerPlain || innerPlain.length < 17 || hasShellMarker(innerPlain)) continue;
    return out;
  }
  return null;
}

/** 是否是需要 3D 加速（Stage3D / Context3D）的游戏；内置兼容内核跑不了这类。 */
function needsStage3D(buffer) {
  if (!isSwfBuffer(buffer)) return false;
  const plain = decompressSwf(buffer);
  if (!plain) return false;
  return plain.includes(Buffer.from('flash.display3D')) || plain.includes(Buffer.from('Stage3D')) || plain.includes(Buffer.from('Context3D'));
}

/**
 * 识别 4399 壳并拆出真实游戏。
 * 成功返回 { buffer, originalSize, width, height, version, stage3d }；不是壳或拆不出来返回 null。
 */
function unwrapSwf(buffer) {
  if (!isSwfBuffer(buffer)) return null;
  const plain = decompressSwf(buffer);
  if (!plain || !hasShellMarker(plain)) return null;
  const inner = extractInnerSwf(plain);
  if (!inner) return null;
  const header = parseSwfHeader(inner);
  if (!header.valid) return null;
  return {
    buffer: inner,
    originalSize: buffer.length,
    width: header.width,
    height: header.height,
    version: header.version,
    stage3d: needsStage3D(inner),
  };
}

/**
 * 识别依赖 Miniclip 在线门控组件（gatekeeper_as2.swf 等）的老游戏。
 * 这类游戏本体只是一个加载壳，点「开始游戏」后还会去 miniclip.com 拉验证组件，
 * 组件早已下线，内置 Ruffle 内核会停在黑屏/无反应，需要在播放页给出明确提示。
 */
function needsMiniclipGate(buffer) {
  if (!isSwfBuffer(buffer)) return false;
  const plain = decompressSwf(buffer);
  if (!plain) return false;
  return plain.includes(Buffer.from('gatekeeper_as2.swf', 'latin1'))
    || plain.includes(Buffer.from('com.miniclip.gatekeeper', 'latin1'));
}

module.exports = { unwrapSwf, needsStage3D, hasShellMarker, needsMiniclipGate };
