'use strict';

const { isSwfBuffer, parseSwfHeader, extractSwfRefs } = require('../swf');
const { AppError } = require('../errors');
const { isNoiseSwfUrl } = require('../swf-filter');

const MAX_LOADER_SIZE = 1024 * 1024; // 超过 1MB 的游戏基本不会只是加载器
const MAX_FILE_SIZE = 300 * 1024 * 1024;

function resolveRef(ref, baseUrl) {
  const normalized = String(ref || '').replace(/\\/g, '/').trim();
  if (!normalized) return '';
  try {
    if (/^https?:\/\//i.test(normalized)) return new URL(normalized).toString();
    if (normalized.startsWith('//')) return new URL('https:' + normalized).toString();
    // 加载器内通常写的是同目录文件名，按 SWF 所在地址解析
    const base = baseUrl.endsWith('/') ? baseUrl : baseUrl.replace(/[^/]*$/, '');
    return new URL(normalized.replace(/^\.\//, ''), base).toString();
  } catch {
    return '';
  }
}

/**
 * 下载一个候选 SWF；如果它是加载器，继续顺着它引用的 .swf 找到真正的游戏。
 * 返回 { buffer, swfUrl, width, height, trace, loaderChain }。
 */
async function resolveGameSwf({ swfCandidates, ctx, referer, onTrace }) {
  const trace = [];
  const usable = (Array.isArray(swfCandidates) ? swfCandidates : []).filter((u) => u && !isNoiseSwfUrl(u));
  if (usable.length === 0) {
    throw new AppError('NO_SWF', swfCandidates && swfCandidates.length
      ? '这个页面只找到站点的辅助 SWF，没有找到 Flash 游戏本体'
      : '这个页面里没有找到 Flash 游戏文件');
  }

  const visited = new Set();

  async function follow(url, depth, ref) {
    if (!url || visited.has(url) || depth > 3) return null;
    visited.add(url);
    let got;
    try {
      got = await ctx.fetchBinary(url, { referer: ref || referer, maxBytes: MAX_FILE_SIZE, timeout: 45000 });
    } catch (error) {
      trace.push({ url, size: 0, depth, status: 'error', error: error.message });
      if (onTrace) onTrace(trace[trace.length - 1]);
      return null;
    }
    const buffer = got.buffer;
    if (!isSwfBuffer(buffer)) {
      trace.push({ url, size: buffer.length, depth, status: 'not-swf' });
      if (onTrace) onTrace(trace[trace.length - 1]);
      return null;
    }
    const header = parseSwfHeader(buffer);
    const self = {
      buffer,
      swfUrl: got.finalUrl || url,
      width: header.width,
      height: header.height,
      swfVersion: header.version,
      traceUrl: url,
    };
    trace.push({ url: got.finalUrl || url, size: buffer.length, depth, status: 'ok', picked: false });
    const selfTrace = trace[trace.length - 1];

    if (depth < 3 && buffer.length <= MAX_LOADER_SIZE) {
      const refs = extractSwfRefs(buffer).slice(0, 8);
      let best = self;
      for (const childRef of refs) {
        const childUrl = resolveRef(childRef, got.finalUrl || url);
        if (!childUrl || childUrl === (got.finalUrl || url) || isNoiseSwfUrl(childUrl)) continue;
        const child = await follow(childUrl, depth + 1, got.finalUrl || url);
        if (!child) continue;
        // 小加载器（<64KB）引用的有效 SWF 基本就是真游戏；稍大的文件只在子文件更大时才替换
        const shouldReplace = buffer.length < 64 * 1024 ? child.buffer.length >= 1024 : child.buffer.length > best.buffer.length;
        if (shouldReplace && child.buffer.length > best.buffer.length) {
          best = child;
        }
      }
      if (best !== self) return best;
    }
    if (selfTrace.status === 'ok') selfTrace.picked = true;
    return self;
  }

  const candidates = usable.slice(0, 4);
  let best = null;
  for (const candidate of candidates) {
    const resolved = await follow(candidate, 0, referer);
    if (resolved && (!best || resolved.buffer.length > best.buffer.length)) best = resolved;
  }

  if (!best) {
    throw new AppError('DOWNLOAD_FAILED', '找到了游戏地址，但下载失败。可能是资源已失效，或站点限制了外部访问');
  }
  // 回写 trace：把最终选中的那条标为 picked
  for (const item of trace) item.picked = false;
  const finalTrace = trace.find((x) => x.url === best.swfUrl || x.url === best.traceUrl);
  if (finalTrace) finalTrace.picked = true;

  return {
    buffer: best.buffer,
    swfUrl: best.swfUrl,
    width: best.width,
    height: best.height,
    swfVersion: best.swfVersion,
    trace,
    loaderChain: trace.filter((x) => x.status === 'ok').map((x) => x.url),
  };
}

module.exports = { resolveGameSwf, resolveRef };
