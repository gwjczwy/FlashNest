'use strict';

const {
  extractTitle, extractCategory, extractCover, extractSwfCandidates, extractFrames, extractDimensions, extractGuide,
} = require('../html');

/**
 * 通用站点解析：扫描页面中的 embed/object/param 与脚本里的 .swf 地址；
 * 没有就直接找同站 iframe / frame 再试一层或两层。许多小型小游戏站都是这种结构。
 */
async function parse(rawUrl, ctx) {
  const seen = new Set();
  const visitedFrames = [];

  async function crawl(url, depth, parentInfo) {
    if (!url || seen.has(url) || depth > 2) return null;
    seen.add(url);

    let page;
    try {
      page = await ctx.fetchText(url, { referer: parentInfo ? parentInfo.pageUrl : url, timeout: 25000 });
    } catch {
      return null;
    }
    const finalUrl = page.finalUrl || url;
    const html = page.html || '';
    if (html.length > 15 * 1024 * 1024) return null;

    const swfCandidates = extractSwfCandidates(html, finalUrl);
    if (swfCandidates.length > 0) {
      const dims = extractDimensions(html);
      const rawTitle = extractTitle(html);
      return {
        title: parentInfo && parentInfo.title ? parentInfo.title : rawTitle,
        category: extractCategory(html),
        coverUrl: extractCover(html, finalUrl) || (parentInfo ? parentInfo.coverUrl : ''),
        width: dims.width || (parentInfo ? parentInfo.width : 0),
        height: dims.height || (parentInfo ? parentInfo.height : 0),
        guide: extractGuide(html),
        truePage: finalUrl,
        swfCandidates,
        source: {
          site: 'generic',
          siteName: hostLabel(finalUrl),
          pageUrl: rawUrl,
          truePage: finalUrl,
        },
        adapter: 'generic',
      };
    }

    if (depth >= 2) return null;
    const info = {
      title: extractTitle(html),
      coverUrl: extractCover(html, finalUrl),
      width: extractDimensions(html).width,
      height: extractDimensions(html).height,
      pageUrl: finalUrl,
    };
    // 同站 iframe 优先，避免误入广告联盟
    const host = safeHost(finalUrl);
    const frames = extractFrames(html, finalUrl)
      .filter((f) => !/^about:/i.test(f))
      .sort((a, b) => Number(safeHost(b) === host) - Number(safeHost(a) === host));

    for (const frame of frames.slice(0, 6)) {
      visitedFrames.push(frame);
      const result = await crawl(frame, depth + 1, info);
      if (result) return result;
    }
    return null;
  }

  const result = await crawl(rawUrl, 0, null);
  if (!result) return null;
  if (result.title === '未命名小游戏' && result.truePage) {
    result.title = hostLabel(result.truePage).replace(/^www\./, '');
  }
  result.framesTried = visitedFrames.slice(0, 8);
  return result;
}

function safeHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function hostLabel(url) {
  const host = safeHost(url);
  return host || '其他网站';
}

module.exports = { match: () => true, parse, hostLabel };
