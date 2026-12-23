'use strict';

const crypto = require('node:crypto');
const { AppError } = require('../errors');
const { resolveGameSwf } = require('./resolver');
const { parseSwfHeader } = require('../swf');
const { isNoiseSwfUrl } = require('../swf-filter');
const {
  cleanSiteTitle, extractSwfCandidates, extractTitle, extractCategory, extractCover, resolveUrl, extractGuide,
} = require('./html');
const adapter4399 = require('./adapters/site4399');
const adapter7k7k = require('./adapters/site7k7k');
const generic = require('./adapters/generic');

const SITE_ADAPTERS = [adapter4399, adapter7k7k];
const CACHE_TTL = 10 * 60 * 1000;

function normalizeInputUrl(raw) {
  let value = String(raw || '').trim();
  if (!value) throw new AppError('INVALID_URL', '请输入小游戏页面链接');
  value = value.replace(/^[<（(]+|[>）)]+$/g, '');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new AppError('INVALID_URL', '这个链接看起来不太对，请粘贴完整的网页地址');
  }
  if (!/^https?:$/i.test(u.protocol)) {
    throw new AppError('INVALID_URL', '只支持 http 或 https 开头的网页链接');
  }
  return u.toString();
}

function looksLikeUrl(text) {
  const value = String(text || '').trim();
  if (!value || /\s/.test(value)) return false;
  return /^https?:\/\//i.test(value) || /^[\w-]+(\.[\w-]+)+(\/.*)?$/i.test(value);
}

function siteLabelFromUrl(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    if (/4399\.com$/i.test(host)) return '4399小游戏';
    if (/7k7k\.com$/i.test(host)) return '7k7k小游戏';
    return host;
  } catch {
    return '其他网站';
  }
}

function titleFromSwfUrl(url) {
  try {
    const base = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'game.swf');
    return base.replace(/\.swf$/i, '').replace(/[_-]+/g, ' ').trim() || '未命名小游戏';
  } catch {
    return '未命名小游戏';
  }
}

class ParseService {
  constructor(ctx) {
    this.ctx = ctx;
    this.cache = new Map();
  }

  prune() {
    const now = Date.now();
    for (const [key, item] of this.cache) {
      if (item.expiresAt < now) this.cache.delete(key);
    }
    while (this.cache.size > 24) {
      this.cache.delete(this.cache.keys().next().value);
    }
  }

  putCache(internal) {
    const token = crypto.randomBytes(12).toString('hex');
    internal.draft.token = token;
    this.cache.set(token, { ...internal, expiresAt: Date.now() + CACHE_TTL });
    this.prune();
    return internal.draft;
  }

  getCached(token) {
    if (!token) return null;
    const item = this.cache.get(token);
    if (!item) return null;
    if (item.expiresAt < Date.now()) {
      this.cache.delete(token);
      return null;
    }
    return item;
  }

  invalidate(token) {
    if (token) this.cache.delete(token);
  }

  async parse(rawUrl) {
    const url = normalizeInputUrl(rawUrl);
    const path = (() => {
      try {
        return new URL(url).pathname.toLowerCase();
      } catch {
        return '';
      }
    })();

    // 直接粘贴 .swf 文件地址
    if (path.endsWith('.swf')) {
      const siteName = siteLabelFromUrl(url);
      return this.resolveDraft({
        title: titleFromSwfUrl(url),
        category: '其他',
        coverUrl: '',
        source: { site: 'direct', siteName, pageUrl: url, truePage: url },
        swfCandidates: [url],
        adapter: 'direct',
        referer: url,
      });
    }

    let draft = null;
    let lastError = null;
    const adapter = SITE_ADAPTERS.find((a) => a.match(url));
    if (adapter) {
      try {
        draft = await adapter.parse(url, this.ctx);
      } catch (error) {
        lastError = error;
        if (error instanceof AppError && (error.code === 'NETWORK' || error.code === 'TIMEOUT')) throw error;
      }
    }
    if (!draft) {
      try {
        draft = await generic.parse(url, this.ctx);
      } catch (error) {
        lastError = error;
      }
    }

    // 静态解析没拿到游戏时，用隐藏浏览器把动态页面渲染一遍再嗅探
    let renderedDraft = null;
    if (!draft && this.ctx.renderPage) {
      try {
        renderedDraft = await this.fromRenderedPage(url);
      } catch {
        renderedDraft = null;
      }
    }
    const chosen = draft || renderedDraft;
    if (!chosen) {
      if (lastError instanceof AppError && lastError.code === 'NETWORK') throw lastError;
      throw new AppError(
        'UNSUPPORTED_PAGE',
        '这个页面里没有找到可保存的游戏资源（Flash SWF、H5 / Unity Web 入口都看了）。它可能是游戏专题页、需要登录的页游，或游戏入口藏在更深的页面里，可以点进具体游戏页再试一次。',
      );
    }

    // H5 / HTML5 / Unity WebGL：保存时再抓取页面资源，这里只登记入口
    if (chosen.kind === 'h5') return this.putH5Draft(chosen, url);

    const referer = chosen.truePage || chosen.source.playPageUrl || url;
    try {
      return await this.resolveDraft({ ...chosen, referer });
    } catch (error) {
      // 静态页拿到的候选资源失效时，再尝试一次浏览器渲染兜底
      if (renderedDraft && renderedDraft !== chosen) {
        return this.resolveDraft({ ...renderedDraft, referer: renderedDraft.truePage || url });
      }
      if (renderedDraft === null && this.ctx.renderPage && chosen.adapter === 'generic') {
        try {
          const fallback = await this.fromRenderedPage(url);
          if (fallback) return await this.resolveDraft({ ...fallback, referer: fallback.truePage || url });
        } catch {
          // 忽略兜底失败，抛出原始错误
        }
      }
      throw error;
    }
  }

  async fromRenderedPage(url) {
    const info = await this.ctx.renderPage(url);
    if (!info) return null;
    const candidates = [];
    const push = (u) => {
      if (u && /\.swf(?:$|[?#])/i.test(u) && !isNoiseSwfUrl(u) && !candidates.includes(u)) candidates.push(u);
    };
    for (const u of info.swfs || []) push(u);
    let truePage = info.url || url;
    for (const frame of (info.frames || []).slice(0, 5)) {
      if (/^about:/i.test(frame)) continue;
      if (/\.swf(?:$|[?#])/i.test(frame)) {
        push(frame);
        continue;
      }
      try {
        const page = await this.ctx.fetchText(frame, { referer: info.url || url, timeout: 20000 });
        const found = extractSwfCandidates(page.html, page.finalUrl || frame);
        if (found.length) {
          truePage = page.finalUrl || frame;
          for (const f of found) push(f);
        }
      } catch {
        // 忽略单个 iframe 失败
      }
    }
    if (candidates.length === 0) return null;
    const title = cleanSiteTitle(info.ogTitle || info.title || info.htmlTitle || '') || extractTitle(info.html || '') || '未命名小游戏';
    const category = extractCategory(info.html || info.keywords || '') || '其他';
    const coverUrl = resolveUrl(info.cover || '', info.url || url) || '';
    return {
      title,
      category,
      coverUrl,
      width: 0,
      height: 0,
      guide: extractGuide(info.html || ''),
      truePage,
      swfCandidates: candidates,
      source: {
        site: 'generic',
        siteName: siteLabelFromUrl(info.url || url),
        pageUrl: url,
        truePage,
      },
      adapter: 'rendered',
    };
  }

  /** H5 / HTML5 游戏草稿：保存时由 H5 捕获器下载页面资源，本地弹窗只展示入口信息。 */
  putH5Draft(chosen, url) {
    const entryUrl = chosen.entryUrl;
    if (!entryUrl || !/^https?:\/\//i.test(entryUrl)) {
      throw new AppError('H5_CAPTURE_FAILED', '没有找到这个 H5 游戏的入口地址');
    }
    const publicDraft = {
      kind: 'h5',
      title: cleanSiteTitle(chosen.title || '') || '未命名 H5 游戏',
      category: chosen.category && chosen.category !== '其他' ? chosen.category : '其他',
      coverUrl: chosen.coverUrl || '',
      width: Number(chosen.width) || 0,
      height: Number(chosen.height) || 0,
      guide: chosen.guide || null,
      size: 0,
      entryUrl,
      source: {
        site: (chosen.source && chosen.source.site) || 'generic',
        siteName: (chosen.source && chosen.source.siteName) || siteLabelFromUrl(entryUrl),
        pageUrl: url,
        playPageUrl: (chosen.source && chosen.source.playPageUrl) || url,
        truePage: entryUrl,
        entryUrl,
        adapter: chosen.adapter || 'generic',
      },
      loaderChain: [],
    };
    return this.putCache({ draft: publicDraft, resolved: null, createdAt: Date.now() });
  }

  async resolveDraft(draft) {
    if (!draft || !Array.isArray(draft.swfCandidates) || draft.swfCandidates.length === 0) {
      throw new AppError('NO_SWF', '这个页面里没有找到 Flash 游戏文件');
    }
    const resolved = await resolveGameSwf({
      swfCandidates: draft.swfCandidates,
      ctx: this.ctx,
      referer: draft.referer || draft.truePage || (draft.source && draft.source.truePage),
    });
    const header = parseSwfHeader(resolved.buffer);
    const width = header.width || draft.width || 800;
    const height = header.height || draft.height || 600;
    const source = {
      site: (draft.source && draft.source.site) || 'generic',
      siteName: (draft.source && draft.source.siteName) || siteLabelFromUrl(draft.swfUrl),
      pageUrl: (draft.source && draft.source.pageUrl) || draft.swfUrl,
      truePage: (draft.source && draft.source.truePage) || draft.truePage || draft.swfUrl,
      swfUrl: resolved.swfUrl,
      finalSwfUrl: resolved.swfUrl,
      adapter: draft.adapter || (draft.source && draft.source.site) || 'generic',
    };
    const publicDraft = {
      title: cleanSiteTitle(draft.title) || titleFromSwfUrl(resolved.swfUrl),
      category: draft.category && draft.category !== '其他' ? draft.category : '其他',
      coverUrl: draft.coverUrl || '',
      width,
      height,
      guide: draft.guide || null,
      swfUrl: resolved.swfUrl,
      size: resolved.buffer.length,
      swfVersion: header.version,
      source,
      loaderChain: resolved.loaderChain || [],
    };
    return this.putCache({ draft: publicDraft, resolved, createdAt: Date.now() });
  }

  /**
   * 在线嗅探直接抓到 .swf 时使用：无需再次访问游戏页，直接下载并解析加载器。
   */
  async fromSniffed(swfUrl, meta = {}) {
    const pageUrl = meta.pageUrl || swfUrl;
    const title = cleanSiteTitle(meta.title || '') || titleFromSwfUrl(swfUrl);
    return this.resolveDraft({
      title,
      category: meta.category || '其他',
      coverUrl: meta.coverUrl || '',
      guide: meta.guide || null,
      truePage: pageUrl,
      referer: pageUrl,
      swfCandidates: [swfUrl],
      source: {
        site: meta.site || 'sniffed',
        siteName: siteLabelFromUrl(pageUrl),
        pageUrl,
        truePage: pageUrl,
      },
      adapter: 'sniffed',
    });
  }
}

module.exports = { ParseService, normalizeInputUrl, looksLikeUrl, siteLabelFromUrl };
