'use strict';

const crypto = require('node:crypto');
const { isNoiseSwf } = require('./swf-filter');

class SwfSniffer {
  constructor({ session, send }) {
    this.session = session;
    this.send = send;
    this.items = [];
    this.parsingDepth = 0;
    this.context = { pageUrl: '', title: '' };
    this.attached = false;
  }

  attach() {
    if (this.attached) return;
    this.attached = true;
    this.session.webRequest.onCompleted({ urls: ['*://*/*'] }, (details) => {
      if (this.parsingDepth > 0) return;
      if (details.statusCode < 200 || details.statusCode >= 400) return;
      if (details.resourceType === 'mainFrame') return;
      const url = details.url || '';
      const headers = details.responseHeaders || {};
      let contentType = '';
      let contentLength = 0;
      for (const [key, values] of Object.entries(headers)) {
        const lower = key.toLowerCase();
        const v = Array.isArray(values) ? values[0] : values;
        if (lower === 'content-type') contentType = String(v || '').toLowerCase();
        if (lower === 'content-length') contentLength = Number(v) || 0;
      }
      const path = url.split(/[?#]/)[0];
      const looksSwf = /\.swf$/i.test(path) || /x-shockwave-flash/.test(contentType);
      if (!looksSwf) return;
      if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url)) return;
      if (isNoiseSwf(url, contentLength)) return;
      this.add({ url, size: contentLength, contentType });
    });
  }

  setContext(context) {
    if (!context || typeof context !== 'object') return;
    if (typeof context.pageUrl === 'string') this.context.pageUrl = context.pageUrl;
    if (typeof context.title === 'string') this.context.title = context.title;
  }

  beginParse() {
    this.parsingDepth++;
  }

  endParse() {
    this.parsingDepth = Math.max(0, this.parsingDepth - 1);
  }

  add({ url, size, contentType }) {
    if (isNoiseSwf(url, size)) return;
    if (this.items.some((it) => it.url === url)) return;
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      host = '';
    }
    const rawTitle = String(this.context.title || '').split(/[_,，|｜\-–—]/)[0].replace(/(?:小游戏|在线玩|专题)+$/g, '').trim();
    const item = {
      id: crypto.randomBytes(6).toString('hex'),
      url,
      host,
      title: rawTitle || host || '嗅探到的 Flash 游戏',
      pageUrl: this.context.pageUrl || '',
      size: Number(size) || 0,
      contentType: contentType || '',
      ts: Date.now(),
    };
    this.items.unshift(item);
    if (this.items.length > 60) this.items.length = 60;
    if (this.send) this.send('sniff:found', item);
  }

  clear() {
    this.items = [];
  }
}

module.exports = { SwfSniffer };
