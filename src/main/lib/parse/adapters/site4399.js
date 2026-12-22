'use strict';

const {
  extractTitle, extractCategory, extractCover, extractSwfCandidates, extractDimensions, resolveUrl,
} = require('../html');

const SITE = { key: '4399', name: '4399小游戏' };

function parseId(input) {
  const m = /\/(?:flash|html5|shouyou|webgame)\/(\d+)(?:_\d+)?\.(?:htm|html)(?:$|[?#])/i.exec(input);
  return m ? m[1] : null;
}

function is4399Page(html) {
  return /页面不存在|您访问的页面不存在|404\s*Not\s*Found/i.test(String(html || '').slice(0, 6000));
}

async function parse(rawUrl, ctx) {
  const id = parseId(rawUrl);
  if (!id) return null;

  const originUrl = `https://www.4399.com/flash/${id}.htm`;
  const origin = await ctx.fetchText(originUrl, { referer: 'https://www.4399.com/' });
  if (is4399Page(origin.html)) return null;

  let playUrl = originUrl;
  if (!/_strGamePath\s*=\s*["'][^"']+["']/i.test(origin.html)) {
    const next = new RegExp(`/flash/${id}_\\d+\\.htm`, 'i').exec(origin.html);
    if (!next) return null;
    playUrl = new URL(next[0], 'https://www.4399.com').toString();
  }

  const play = await ctx.fetchText(playUrl, { referer: originUrl });
  const pathMatch = /_strGamePath\s*=\s*["']([^"']+)["']/i.exec(play.html);
  if (!pathMatch) return null;
  const gamePath = pathMatch[1].trim();

  let trueUrl;
  if (/^https?:\/\//i.test(gamePath)) {
    trueUrl = gamePath;
  } else if (gamePath.startsWith('//')) {
    trueUrl = 'https:' + gamePath;
  } else {
    // 4399 的 _strGamePath 使用站点 CDN 前缀 + 相对路径；s8 是长期可用的入口
    let server = 'https://s8.4399.com/4399swf';
    const pageServer = /webServer\s*=\s*["']([^"']+)["']/i.exec(play.html);
    if (pageServer && pageServer[1]) {
      const s = pageServer[1].trim();
      if (s.startsWith('//')) server = 'https:' + s;
      else if (/^https?:\/\//i.test(s)) server = s;
    }
    trueUrl = server.replace(/\/+$/, '') + '/' + gamePath.replace(/^\/+/, '');
  }

  const truth = await ctx.fetchText(trueUrl, { referer: playUrl });
  const swfCandidates = extractSwfCandidates(truth.html, truth.finalUrl || trueUrl);
  if (swfCandidates.length === 0) return null;

  const dims = extractDimensions(play.html);
  const title = extractTitle(play.html) || extractTitle(origin.html);
  const cover = extractCover(play.html, playUrl) || extractCover(origin.html, originUrl);
  const category = extractCategory(play.html) !== '其他' ? extractCategory(play.html) : extractCategory(origin.html);

  return {
    title,
    category,
    coverUrl: cover || '',
    width: dims.width,
    height: dims.height,
    truePage: truth.finalUrl || trueUrl,
    swfCandidates,
    source: {
      site: SITE.key,
      siteName: SITE.name,
      pageUrl: originUrl,
      playPageUrl: playUrl,
      truePage: truth.finalUrl || trueUrl,
    },
    adapter: SITE.key,
  };
}

function match(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return /(^|\.)4399\.com$/i.test(u.hostname) && /^\/flash\/\d+/i.test(u.pathname);
  } catch {
    return false;
  }
}

module.exports = { key: SITE.key, name: SITE.name, match, parse, parseId, resolveUrl };
