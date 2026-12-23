'use strict';

const {
  extractTitle, extractCategory, extractCover, extractSwfCandidates, extractDimensions, extractGuide, resolveUrl,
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

  const play = playUrl === originUrl && /_strGamePath\s*=\s*["'][^"']+["']/i.test(origin.html)
    ? origin
    : await ctx.fetchText(playUrl, { referer: originUrl });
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

  // H5 / HTML5 / Unity WebGL 游戏：
  // - transfer.html 中转的页游（PC 端会 location.replace 到 zxwyouxi.com/g/<gameId>）
  // - 播放页标记 isHTML5=1
  // - _strGamePath 指向 .html/.htm 页面，且页面内容里没有 SWF 引用
  //   （老式 Flash 加载页如 game2.htm 虽然也是 .htm，但里面嵌的是 SWF，仍按 Flash 处理）
  const isTransfer = /transfer\.html/i.test(gamePath);
  const markedH5 = isTransfer || /isHTML5\s*=\s*1/i.test(play.html);
  const pathNoQuery = gamePath.split('?')[0];
  const looksH5Path = !markedH5 && /\.html?$/i.test(pathNoQuery) && !/\.swf/i.test(pathNoQuery);

  let entryUrl = '';
  let prefetched = null;
  if (isTransfer) {
    entryUrl = trueUrl;
    const gm = /[?&]gameId=(\d+)/i.exec(gamePath);
    if (gm) entryUrl = `https://www.zxwyouxi.com/g/${gm[1]}`;
  } else if (markedH5) {
    entryUrl = trueUrl;
  } else if (looksH5Path) {
    prefetched = await ctx.fetchText(trueUrl, { referer: playUrl });
    const html = prefetched.html || '';
    const hasSwf = /\.swf(?:["'?\s)<>]|$)/i.test(html)
      || extractSwfCandidates(html, prefetched.finalUrl || trueUrl).length > 0;
    if (!hasSwf) entryUrl = prefetched.finalUrl || trueUrl;
  }

  const guide = extractGuide(play.html) || extractGuide(origin.html);

  if (entryUrl) {
    const dims = extractDimensions(play.html);
    const title = extractTitle(play.html) || extractTitle(origin.html);
    const cover = extractCover(play.html, playUrl) || extractCover(origin.html, originUrl);
    const category = extractCategory(play.html) !== '其他' ? extractCategory(play.html) : extractCategory(origin.html);
    return {
      kind: 'h5',
      title,
      category,
      coverUrl: cover || '',
      width: dims.width || 0,
      height: dims.height || 0,
      guide,
      entryUrl,
      truePage: entryUrl,
      swfCandidates: [],
      source: {
        site: SITE.key,
        siteName: SITE.name,
        pageUrl: originUrl,
        playPageUrl: playUrl,
        truePage: entryUrl,
        entryUrl,
      },
      adapter: SITE.key,
    };
  }

  // 有些 4399 游戏（多为较早的 Flash）_strGamePath 直接就是游戏本体 .swf（如
  // /upload_swf/ftp2/haibo/20101207/4.swf），过去按“包装页 .htm”去抓会把二进制当网页解析，
  // 找不到候选后回退浏览器渲染，结果误存页面 UI 小 SWF。这里直接把它当游戏本体下载。
  const isDirectSwf = /\.swf$/i.test(gamePath.split('?')[0]);
  const truth = isDirectSwf
    ? { html: '', finalUrl: trueUrl, contentType: 'application/x-shockwave-flash' }
    : (prefetched || (await ctx.fetchText(trueUrl, { referer: playUrl })));
  const swfCandidates = isDirectSwf
    ? [trueUrl]
    : extractSwfCandidates(truth.html, truth.finalUrl || trueUrl);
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
    guide,
    // 本体直接是 SWF 时用播放页作来源页，下载 Referer 与封面请求才符合 4399 的校验
    truePage: isDirectSwf ? playUrl : (truth.finalUrl || trueUrl),
    swfCandidates,
    source: {
      site: SITE.key,
      siteName: SITE.name,
      pageUrl: originUrl,
      playPageUrl: playUrl,
      truePage: isDirectSwf ? playUrl : (truth.finalUrl || trueUrl),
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
