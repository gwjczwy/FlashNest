'use strict';

/**
 * 轻量 HTML 读取工具：不依赖 DOM 库，足以应付小游戏站点的静态页面解析。
 * 对于确实由 JS 动态渲染的页面，主进程还会用隐藏的浏览器窗口兜底。
 */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  middot: '·',
  copy: '©',
  reg: '®',
  times: '×',
};

function decodeEntities(input) {
  if (!input) return '';
  return String(input)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z][a-z0-9]+);/gi, (m, name) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : m;
    });
}

function safeCodePoint(code) {
  try {
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  } catch {
    return '';
  }
}

function stripTags(input) {
  return decodeEntities(String(input || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCharset(charset) {
  const c = String(charset || '').trim().toLowerCase().replace(/["']/g, '');
  if (!c) return '';
  if (c === 'gb2312' || c === 'gbk' || c === 'gb_2312' || c === 'x-gbk') return 'gb18030';
  if (c === 'utf8') return 'utf-8';
  return c;
}

function detectCharset(buffer, contentType) {
  const headerMatch = /charset=([^;\s]+)/i.exec(contentType || '');
  if (headerMatch) return normalizeCharset(headerMatch[1]);

  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return 'utf-8';
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf-16le';
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf-16be';

  const head = buffer.subarray(0, Math.min(buffer.length, 8192)).toString('latin1');
  const metaCharset = /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_\-]+)/i.exec(head);
  if (metaCharset) return normalizeCharset(metaCharset[1]);
  const httpEquiv = /<meta[^>]+content\s*=\s*["'][^"']*charset=([a-z0-9_\-]+)/i.exec(head);
  if (httpEquiv) return normalizeCharset(httpEquiv[1]);
  return '';
}

/**
 * 中文小游戏站点仍大量使用 GBK。优先按响应头/页面 meta 解码；
 * 若声明为 UTF-8 却出现大量替换符，再回退到 GB18030。
 */
function decodeHtml(buffer, contentType = '') {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const declared = detectCharset(buf, contentType);

  const tryDecode = (enc) => {
    try {
      return new TextDecoder(enc, { fatal: false }).decode(buf);
    } catch {
      return null;
    }
  };

  let text = declared ? tryDecode(declared) : null;
  if (!text) {
    const utf8 = tryDecode('utf-8') || '';
    const bad = (utf8.match(/\ufffd/g) || []).length;
    text = bad > Math.max(3, utf8.length * 0.002) ? tryDecode('gb18030') || utf8 : utf8;
  }
  return text.replace(/^\uFEFF/, '');
}

function getAttr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  if (!m) return '';
  return decodeEntities((m[1] ?? m[2] ?? m[3] ?? '').trim());
}

function findMeta(html, key) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  const lower = key.toLowerCase();
  for (const tag of tags) {
    const name = (getAttr(tag, 'property') || getAttr(tag, 'name') || getAttr(tag, 'itemprop')).toLowerCase();
    if (name === lower) return getAttr(tag, 'content');
  }
  return '';
}

function cleanSiteTitle(raw) {
  let title = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  // "邪恶夜晚4小游戏,在线玩,4399小游戏" -> "邪恶夜晚4"
  // "森林冰火人,森林冰火人游戏在线玩_7k7k冒险游戏_7k7k小游戏" -> "森林冰火人"
  title = title.replace(/[_|｜]\s*[^_|｜]*(?:小游戏|游戏|7k7k|4399)[^_|｜]*$/i, '');
  title = title.replace(/\s*[-–—]\s*(?:4399|7k7k|17yy|7724|小游戏).*$/i, '');
  title = title.split(/[,，]/)[0];
  title = title.replace(/(?:小游戏)?(?:在线玩|游戏在线玩|小游戏大全)$/i, '');
  title = title.replace(/(?:小游戏|在线玩)$/i, '');
  title = title.replace(/^\s*(?:4399|7k7k)\s*/i, '');
  return title.trim().slice(0, 80);
}

function extractTitle(html) {
  const og = cleanSiteTitle(findMeta(html, 'og:title') || findMeta(html, 'twitter:title'));
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const h1 = h1Match ? stripTags(h1Match[1]) : '';
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const rawTitle = titleMatch ? stripTags(titleMatch[1]) : '';
  const fromTitle = cleanSiteTitle(rawTitle);

  // og:title 在 7k7k 上常带 "7k7k...小游戏" 的前后缀，仍然优先使用更干净的标题标签
  if (fromTitle && !/^(首页|小游戏|4399小游戏|7k7k小游戏)$/i.test(fromTitle)) return fromTitle;
  if (h1) return h1.slice(0, 80);
  if (og) return og;
  return rawTitle.slice(0, 80) || '未命名小游戏';
}

const CATEGORY_WORDS = [
  '冒险', '益智', '动作', '射击', '双人', '体育', '赛车', '策略', '休闲', '女生',
  '装扮', '儿童', '解谜', '格斗', '塔防', '棋牌', '养成', '经营', '音乐', '搞笑',
  '男生', '闯关', '敏捷', '战争', '宠物', '模拟', '换装', '做饭', '测试', '过关',
];

function normalizeCategory(raw) {
  const text = String(raw || '');
  if (!text) return '';
  // 先去掉"小游戏/游戏/类"等后缀，避免"冒险游戏"被识别成两个词
  const plain = text.replace(/小游戏|游戏/g, '').replace(/\s+/g, '');
  for (const word of CATEGORY_WORDS) {
    if (plain.includes(word)) return word;
  }
  return '';
}

function extractCategory(html) {
  const meta = [findMeta(html, 'keywords'), findMeta(html, 'description'), findMeta(html, 'og:description')].join(',');
  const labeled = [];
  const labelRe = /(?:分类|类型|类别)\s*[:：]\s*(?:<[^>]+>\s*)*([^<|,，\n]{2,30})/gi;
  let m;
  while ((m = labelRe.exec(html)) && labeled.length < 6) labeled.push(m[1]);
  for (const text of [...labeled, meta]) {
    const c = normalizeCategory(text);
    if (c) return c;
  }
  // 链接里的分类路径，如 /maoxian/、/flash_fl/6_1.htm 无法直接知道名称，返回其他
  return '其他';
}

function resolveUrl(raw, baseUrl) {
  if (!raw) return '';
  let value = decodeEntities(String(raw).trim()).replace(/\\\//g, '/');
  if (!value || /^(?:javascript|about|data|blob):/i.test(value) || value === '#') return '';
  if (value.startsWith('//')) value = 'https:' + value;
  try {
    const u = new URL(value, baseUrl);
    if (!/^https?:$/i.test(u.protocol)) return '';
    return u.toString();
  } catch {
    return '';
  }
}

function extractCover(html, baseUrl) {
  const candidates = [];
  const og = findMeta(html, 'og:image') || findMeta(html, 'twitter:image');
  if (og) candidates.push(og);

  const patterns = [
    /\b_strGamePic\s*=\s*["']([^"']+)["']/i,
    /\byy_img\s*=\s*["']([^"']+)["']/i,
    /\b(?:game_?pic|game_?img|game_?cover|cover_?url|thumb_?url|pic_?url)\s*[:=]\s*["']([^"']+)["']/i,
    /<link[^>]+rel=["'](?:image_src|icon)["'][^>]+href=["']([^"']+)["']/i,
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (m) candidates.push(m[1]);
  }

  for (const raw of candidates) {
    const url = resolveUrl(raw, baseUrl);
    if (url && /\.(?:jpe?g|png|webp|gif|bmp)(?:\?|$)/i.test(url)) return url;
  }
  return '';
}

function extractSwfCandidates(html, pageUrl) {
  const found = [];
  const push = (raw) => {
    const url = resolveUrl(raw, pageUrl);
    if (!url) return;
    if (!/\.swf(?:$|[?#])/i.test(url)) return;
    if (!found.includes(url)) found.push(url);
  };

  const tagRe = /<(embed|object|param)\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const tag = m[0];
    const tagName = m[1].toLowerCase();
    if (tagName === 'embed') {
      push(getAttr(tag, 'src'));
      push(getAttr(tag, 'data'));
    } else if (tagName === 'object') {
      push(getAttr(tag, 'data'));
    } else if (tagName === 'param') {
      const name = getAttr(tag, 'name').toLowerCase();
      if (name === 'movie' || name === 'src' || name === 'data') push(getAttr(tag, 'value'));
    }
  }

  // 内联脚本里拼接的地址，如 var gameUrl = "https://.../game.swf"
  const rawRe = /(?:https?:)?\/\/[^\s"'<>\\]+?\.swf(?:\?[^\s"'<>\\]*)?|["']([^"'\s<>\\]+?\.swf(?:\?[^"'\s<>\\]*)?)["']/gi;
  while ((m = rawRe.exec(html))) {
    push(m[1] || m[0]);
  }
  return found;
}

function extractFrames(html, pageUrl) {
  const frames = [];
  const re = /<(?:iframe|frame)\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const src = getAttr(m[0], 'src');
    const url = resolveUrl(src, pageUrl);
    if (url && !frames.includes(url)) frames.push(url);
  }
  return frames;
}

function extractDimensions(html) {
  const w = /\b_w\s*=\s*["']?(\d{2,4})/i.exec(html) || /\bflash_w\s*=\s*["']?(\d{2,4})/i.exec(html);
  const h = /\b_h\s*=\s*["']?(\d{2,4})/i.exec(html) || /\bflash_h\s*=\s*["']?(\d{2,4})/i.exec(html);
  const width = w ? Number(w[1]) : 0;
  const height = h ? Number(h[1]) : 0;
  if (width >= 200 && width <= 3000 && height >= 200 && height <= 3000) return { width, height };
  return { width: 0, height: 0 };
}

module.exports = {
  decodeEntities,
  stripTags,
  decodeHtml,
  detectCharset,
  getAttr,
  findMeta,
  cleanSiteTitle,
  extractTitle,
  extractCategory,
  normalizeCategory,
  resolveUrl,
  extractCover,
  extractSwfCandidates,
  extractFrames,
  extractDimensions,
  CATEGORY_WORDS,
};
