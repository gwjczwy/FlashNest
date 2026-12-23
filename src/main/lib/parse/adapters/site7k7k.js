'use strict';

const {
  extractTitle, extractCategory, extractCover, extractSwfCandidates, extractDimensions, extractGuide,
} = require('../html');

const SITE = { key: '7k7k', name: '7k7k小游戏' };

function parseId(input) {
  const m = /\/(?:swf|flash)\/(\d+)\.htm(?:$|[?#])/i.exec(input);
  return m ? m[1] : null;
}

async function parse(rawUrl, ctx) {
  const id = parseId(rawUrl);
  if (!id) return null;

  // 7k7k 的 /flash/<id>.htm 详情页会引导到 /swf/<id>.htm 播放页，后者直接带 SWF 地址
  const pageUrl = `https://www.7k7k.com/swf/${id}.htm`;
  const page = await ctx.fetchText(pageUrl, { referer: 'https://www.7k7k.com/' });
  const swfCandidates = extractSwfCandidates(page.html, page.finalUrl || pageUrl);
  if (swfCandidates.length === 0) return null;

  const dims = extractDimensions(page.html);
  const category = extractCategory(page.html);
  const cover = extractCover(page.html, page.finalUrl || pageUrl);
  const guide = extractGuide(page.html);

  return {
    title: extractTitle(page.html),
    category,
    coverUrl: cover || '',
    width: dims.width,
    height: dims.height,
    guide,
    truePage: page.finalUrl || pageUrl,
    swfCandidates,
    source: {
      site: SITE.key,
      siteName: SITE.name,
      pageUrl: `https://www.7k7k.com/flash/${id}.htm`,
      playPageUrl: pageUrl,
      truePage: page.finalUrl || pageUrl,
    },
    adapter: SITE.key,
  };
}

function match(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return /(^|\.)7k7k\.com$/i.test(u.hostname) && /\/(?:swf|flash)\/\d+\.htm/i.test(u.pathname);
  } catch {
    return false;
  }
}

module.exports = { key: SITE.key, name: SITE.name, match, parse, parseId };
