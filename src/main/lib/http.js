'use strict';

const { BrowserWindow } = require('electron');
const { AppError } = require('./errors');
const { decodeHtml } = require('./parse/html');

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ONLINE_PARTITION = 'persist:online';

function friendlyNetworkError(error, url) {
  const raw = String((error && error.message) || error || '');
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    host = '目标网站';
  }
  if (error && (error.name === 'AbortError' || /abort/i.test(raw))) {
    return new AppError('TIMEOUT', `访问 ${host} 超时了，请检查网络后再试一次`);
  }
  const code = /net::(ERR_[A-Z_]+)/.exec(raw);
  if (code) {
    const map = {
      ERR_NAME_NOT_RESOLVED: '域名解析失败',
      ERR_INTERNET_DISCONNECTED: '当前没有网络连接',
      ERR_CONNECTION_REFUSED: '连接被拒绝',
      ERR_CONNECTION_RESET: '连接被重置',
      ERR_CONNECTION_TIMED_OUT: '连接超时',
      ERR_TIMED_OUT: '连接超时',
      ERR_CERT_AUTHORITY_INVALID: '网站证书校验失败',
      ERR_TOO_MANY_REDIRECTS: '重定向次数过多',
    };
    return new AppError('NETWORK', `${map[code[1]] || '网络请求失败'}（${host}）`);
  }
  return new AppError('NETWORK', `无法访问 ${host}，请检查网络或链接是否正确`);
}

function headerValue(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : '';
}

function createHttpClient(session, hooks = {}) {
  const defaultHeaders = {
    'User-Agent': USER_AGENT,
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
  };

  async function request(url, options = {}) {
    const {
      binary = false, referer = '', timeout = 25000, maxBytes = 300 * 1024 * 1024,
      method = 'GET', body = null, headers: extraHeaders = {},
    } = options;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const headers = {
      ...defaultHeaders,
      Accept: binary
        ? '*/*'
        : 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      ...extraHeaders,
    };
    // Chromium 网络栈会把 Referer 当成受限头：直接放在 headers 里时，默认的 referrer 策略在
    // 跨域 / 重定向场景下会报 invalid referrer 并取消请求。改用 headers.Referer + referrerPolicy:
    // 'unsafe-url' 才能把 Referer 稳定地带给 4399/7k7k 的静态资源服务器（它们会校验来源页）。
    if (referer) headers.Referer = referer;
    let response;
    try {
      const fetchOptions = {
        method,
        headers,
        redirect: 'follow',
        credentials: 'include',
        signal: controller.signal,
      };
      if (body !== null && body !== undefined) fetchOptions.body = body;
      if (referer || headers.Referer) fetchOptions.referrerPolicy = 'unsafe-url';
      response = await session.fetch(url, fetchOptions);
    } catch (error) {
      clearTimeout(timer);
      throw friendlyNetworkError(error, url);
    }

    try {
      const status = response.status;
      if (status >= 400) {
        throw new AppError('HTTP_ERROR', `页面返回了 ${status}（${url}）`, { status, url });
      }
      const declared = Number(headerValue(response.headers, 'content-length') || 0);
      if (declared && declared > maxBytes) {
        throw new AppError('TOO_LARGE', '这个文件太大，已超过保存上限');
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > maxBytes) {
        throw new AppError('TOO_LARGE', '这个文件太大，已超过保存上限');
      }
      return {
        buffer,
        status,
        finalUrl: response.url || url,
        contentType: headerValue(response.headers, 'content-type') || '',
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw friendlyNetworkError(error, url);
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchText(url, opts = {}) {
    const got = await request(url, { ...opts, binary: false });
    return {
      html: decodeHtml(got.buffer, got.contentType),
      finalUrl: got.finalUrl,
      contentType: got.contentType,
      status: got.status,
    };
  }

  async function fetchBinary(url, opts = {}) {
    return request(url, { ...opts, binary: true });
  }

  /**
   * 用隐藏窗口加载页面（不显示、静音），读取 JS 执行后的 iframe / embed / 元数据。
   * 主要给首页由脚本动态拼游戏地址的站点兜底。
   */
  async function renderPage(url, options = {}) {
    const { timeout = 12000, waitAfterLoad = 2400 } = options;
    if (hooks.onRenderStart) hooks.onRenderStart();
    let win = null;
    try {
      win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        webPreferences: {
          partition: ONLINE_PARTITION,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          backgroundThrottling: false,
          webSecurity: true,
        },
      });
      win.webContents.setAudioMuted(true);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.setUserAgent(USER_AGENT);

      const loadPromise = win.loadURL(url).catch(() => null);
      await Promise.race([loadPromise, new Promise((resolve) => setTimeout(resolve, timeout))]);
      await new Promise((resolve) => setTimeout(resolve, waitAfterLoad));

      const collect = `(() => {
        const abs = (v) => { try { const u = new URL(v, location.href); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch { return ''; } };
        const meta = (name) => { const el = document.querySelector('meta[property="' + name + '"],meta[name="' + name + '"]'); return el ? el.content || '' : ''; };
        const frames = [...document.querySelectorAll('iframe,frame')].map(f => abs(f.getAttribute('src') || '')).filter(Boolean);
        const swfs = [];
        for (const el of document.querySelectorAll('embed,object')) {
          const v = el.getAttribute('src') || el.getAttribute('data') || '';
          if (/\\.swf(?:$|[?#])/i.test(v)) swfs.push(abs(v));
        }
        for (const el of document.querySelectorAll('param[name="movie"],param[name="src"]')) {
          const v = el.getAttribute('value') || '';
          if (/\\.swf(?:$|[?#])/i.test(v)) swfs.push(abs(v));
        }
        return {
          url: location.href,
          title: document.title || '',
          ogTitle: meta('og:title'),
          cover: meta('og:image') || meta('twitter:image'),
          keywords: (meta('keywords') + ' ' + meta('description')).trim(),
          frames: [...new Set(frames)].slice(0, 12),
          swfs: [...new Set(swfs)].slice(0, 12),
        };
      })()`;

      const deadline = Date.now() + timeout;
      let info = null;
      while (Date.now() < deadline) {
        try {
          info = await win.webContents.executeJavaScript(collect, true);
        } catch {
          info = null;
        }
        if (info && (info.swfs.length > 0 || info.frames.length > 0)) {
          // 给动态 iframe 多一点时间稳定
          if (info.swfs.length > 0) break;
        }
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      return info;
    } finally {
      if (win) {
        try {
          win.destroy();
        } catch {
          // ignore
        }
      }
      if (hooks.onRenderEnd) hooks.onRenderEnd();
    }
  }

  return { request, fetchText, fetchBinary, renderPage };
}

module.exports = { createHttpClient, USER_AGENT, ONLINE_PARTITION };
