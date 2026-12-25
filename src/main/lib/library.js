'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { AppError } = require('./errors');
const { isSwfBuffer, parseSwfHeader } = require('./swf');
const { CATEGORY_WORDS } = require('./parse/html');
const { extForResource, sha1 } = require('./h5');
const { isNoiseSavedGame, isNoiseSwfUrl } = require('./swf-filter');
const { unwrapSwf, needsMiniclipGate } = require('./swf-unwrap');
const { detectExternalDeps } = require('./ext-deps');

const MAX_SWF_SIZE = 300 * 1024 * 1024;
const MAX_COVER_SIZE = 8 * 1024 * 1024;

/** 外链组件依赖标记：给播放时启用虚拟域名 + 外链资源本地兜底（通用，所有同类游戏自动生效） */
function compatPatchFor(payload) {
  const info = detectExternalDeps(payload);
  const patch = {};
  if (info.externalSwfs.length) patch.externalSwfs = info.externalSwfs;
  if (info.compatHost) patch.compatHost = info.compatHost;
  return patch;
}

function makeId() {
  return 'g' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

/** 同一游戏在不同站点入口下的来源页归一化：www 前缀、hash、4399 的 _1/_2 分页、7k7k 的 swf/flash。 */
function pageKey(value) {
  try {
    const u = new URL(String(value || ''));
    if (!/^https?:$/.test(u.protocol)) return '';
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    let p = u.pathname.toLowerCase().replace(/\/+$/, '');
    if (/(^|\.)4399\.com$/.test(host)) {
      p = p.replace(/^\/(?:flash|html5)\/(\d+)(?:_\d+)?\.html?$/i, '/flash/$1.htm');
    } else if (/(^|\.)7k7k\.com$/.test(host)) {
      p = p.replace(/^\/(?:flash|swf)\/(\d+)\.html?$/i, '/flash/$1.htm');
    }
    return host + p;
  } catch {
    return '';
  }
}

/** H5 入口地址归一化（忽略 hash / query / 末尾斜杠），用于判断两个 H5 记录是否同一游戏。 */
function entryKey(value) {
  try {
    const u = new URL(String(value || ''));
    if (!/^https?:$/.test(u.protocol)) return '';
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const p = u.pathname.replace(/\/+$/, '').toLowerCase();
    return host + p;
  } catch {
    return '';
  }
}

function sameGamePage(a, b) {
  const x = pageKey(a);
  const y = pageKey(b);
  return !!x && x === y;
}

/** 并发保存保护：同一个 key 正在保存时，后来的调用等待第一次结果并视为重复。 */
async function runPending(map, key, fn) {
  if (!key) return fn();
  const inflight = map.get(key);
  if (inflight) {
    const prev = await inflight.catch(() => null);
    if (prev && prev.game) return { game: prev.game, duplicate: true };
  }
  const task = fn();
  map.set(key, task);
  try {
    return await task;
  } finally {
    if (map.get(key) === task) map.delete(key);
  }
}

function cleanTitle(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function normalizeCategory(raw) {
  const value = String(raw || '').trim();
  if (!value) return '其他';
  if (value === '其他') return value;
  const direct = CATEGORY_WORDS.find((word) => value === word);
  if (direct) return direct;
  const contained = CATEGORY_WORDS.find((word) => value.includes(word));
  return contained || '其他';
}

function detectImageExt(buffer, contentType) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (/^image\/(jpeg|jpg|png|webp|gif)/i.test(contentType || '')) {
    const c = String(contentType).toLowerCase();
    if (c.includes('png')) return 'png';
    if (c.includes('webp')) return 'webp';
    if (c.includes('gif')) return 'gif';
    return 'jpg';
  }
  return null;
}

class LibraryService {
  constructor({ store, http, parser, trashItem, captureH5 }) {
    this.store = store;
    this.http = http;
    this.parser = parser;
    this.trashItem = trashItem || null;
    this.captureH5 = captureH5 || null;
    this.pendingSwf = new Map();
    this.pendingH5 = new Map();
  }

  async saveDraft({ token, draft }) {
    let cached = this.parser.getCached(token);
    if (!cached || !cached.draft) {
      // 缓存过期或应用刚重启：按页面地址重新解析一次再保存
      const pageUrl = draft && draft.source && draft.source.pageUrl;
      if (!pageUrl) throw new AppError('EXPIRED', '解析结果已过期，请重新解析后再保存');
      const fresh = await this.parser.parse(pageUrl);
      cached = this.parser.getCached(fresh.token);
      if (!cached || !cached.draft) throw new AppError('EXPIRED', '解析结果已过期，请重新解析后再保存');
      this.parser.invalidate(fresh.token);
    }

    // H5 / HTML5 游戏：保存时再抓取页面资源，单独走一套流程
    if (cached.draft.kind === 'h5') return this.saveH5Draft({ token, draft: cached.draft });

    const resolved = cached.resolved;
    const buffer = resolved && resolved.buffer;
    if (!isSwfBuffer(buffer)) throw new AppError('INVALID_SWF', '下载到的文件不是有效的 Flash 游戏');

    // 4399 壳 SWF（Pre918Loader / System4399Manager）：拆出内嵌的真实游戏 SWF 再保存，
    // 否则离线用内置内核播放会一直黑屏。
    const unwrapped = unwrapSwf(buffer);
    const payload = unwrapped ? unwrapped.buffer : buffer;
    const unwrapPatch = unwrapped
      ? { unwrapped: true, stage3d: !!unwrapped.stage3d, shellSize: buffer.length }
      : {};
    const gkPatch = (needsMiniclipGate(payload) || needsMiniclipGate(buffer)) ? { miniclipGate: true } : {};
    const extPatch = compatPatchFor(payload);

    const checksum = crypto.createHash('sha1').update(payload).digest('hex');
    // 同一个游戏正在保存 / 已经保存过：不再落盘建新卡片
    return runPending(this.pendingSwf, checksum, () => this._saveSwfDraft({
      token, cached, payload, buffer, unwrapped, unwrapPatch, gkPatch, extPatch, checksum,
    }));
  }

  async _saveSwfDraft({ token, cached, payload, unwrapped, unwrapPatch, gkPatch, extPatch, checksum }) {
    const existing = this.store.findByChecksum(checksum);
    if (existing) {
      await this.cleanupNoiseGames(cached.draft && cached.draft.source && cached.draft.source.pageUrl, existing.id);
      if (token) this.parser.invalidate(token);
      return { game: existing, duplicate: true };
    }

    // 同一页面以前保存过壳版本：原地升级成真实游戏，不重复建卡片
    const pageUrl = cached.draft && cached.draft.source && cached.draft.source.pageUrl;
    if (unwrapped && pageUrl) {
      const old = this.store.games.find((g) => g.kind !== 'h5' && g.source && sameGamePage(g.source.pageUrl || g.source.truePage, pageUrl));
      if (old) {
        const oldPath = path.join(this.store.gameDir(old.id), old.fileName || 'game.swf');
        let oldBuffer = null;
        try {
          oldBuffer = await fsp.readFile(oldPath);
        } catch {
          oldBuffer = null;
        }
        if (oldBuffer && unwrapSwf(oldBuffer)) {
          const oldHeader = parseSwfHeader(payload);
          await fsp.writeFile(oldPath, payload);
          const updated = this.store.updateGame(old.id, {
            size: payload.length,
            checksum,
            swfVersion: oldHeader.version,
            width: oldHeader.width || old.width || 800,
            height: oldHeader.height || old.height || 600,
            ...unwrapPatch,
            ...gkPatch,
            ...extPatch,
          });
          try {
            await this.store.writeGameMeta(updated);
          } catch {
            // 索引已更新，meta 写失败不影响使用
          }
          if (token) this.parser.invalidate(token);
          return { game: updated, duplicate: true };
        }
      }
    }

    // 同一来源页已经保存过有效游戏（SWF 内容可能不同/更新过）：也视为重复，不再建第二张卡
    if (pageUrl) {
      const samePage = this.store.games.find((g) => g.kind !== 'h5' && !isNoiseSavedGame(g) && g.source && sameGamePage(g.source.pageUrl || g.source.truePage, pageUrl));
      if (samePage) {
        await this.cleanupNoiseGames(pageUrl, samePage.id);
        if (token) this.parser.invalidate(token);
        return { game: this.store.getGame(samePage.id) || samePage, duplicate: true };
      }
    }

    const baseDraft = cached.draft;
    const header = parseSwfHeader(payload);
    const id = makeId();
    const dir = this.store.gameDir(id);
    const tmpDir = path.join(this.store.gamesDir, `.tmp-${id}`);
    await fsp.mkdir(tmpDir, { recursive: true });

    try {
      await fsp.writeFile(path.join(tmpDir, 'game.swf'), payload);

      let coverFile = null;
      if (baseDraft.coverUrl && /^https?:\/\//i.test(baseDraft.coverUrl)) {
        try {
          const cover = await this.http.fetchBinary(baseDraft.coverUrl, {
            referer: baseDraft.source.truePage || baseDraft.source.pageUrl,
            timeout: 15000,
            maxBytes: MAX_COVER_SIZE,
          });
          const ext = detectImageExt(cover.buffer, cover.contentType);
          if (ext) {
            coverFile = `cover.${ext}`;
            await fsp.writeFile(path.join(tmpDir, coverFile), cover.buffer);
          }
        } catch {
          coverFile = null; // 封面失败不影响游戏保存
        }
      }

      const now = new Date().toISOString();
      const meta = {
        id,
        title: cleanTitle(baseDraft.title) || '未命名小游戏',
        category: normalizeCategory(baseDraft.category),
        type: 'flash',
        source: baseDraft.source,
        swfUrl: baseDraft.swfUrl,
        coverUrl: baseDraft.coverUrl || '',
        coverFile,
        fileName: 'game.swf',
        size: payload.length,
        width: header.width || baseDraft.width || 800,
        height: header.height || baseDraft.height || 600,
        guide: baseDraft.guide || null,
        ...unwrapPatch,
        ...gkPatch,
        ...extPatch,
        swfVersion: header.version,
        checksum,
        loaderChain: baseDraft.loaderChain || [],
        createdAt: now,
        updatedAt: now,
        lastPlayedAt: null,
        playCount: 0,
        favorite: false,
      };
      await fsp.writeFile(path.join(tmpDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
      await fsp.rename(tmpDir, dir);
      const game = this.store.addGame(meta);
      // 新版重新解析成功后，顺手清掉同一页面以前被占位 SWF（如 4399 /jss/objtest.swf）误存的坏记录
      await this.cleanupNoiseGames(baseDraft.source && baseDraft.source.pageUrl, game.id);
      if (token) this.parser.invalidate(token);
      return { game, duplicate: false };
    } catch (error) {
      // 清理自己的临时目录；只删除本次创建的 .tmp-<id>
      try {
        await fsp.rm(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      if (error instanceof AppError) throw error;
      throw new AppError('SAVE_FAILED', '保存到本地时出错了：' + error.message);
    }
  }

  /** 保存 H5 / HTML5 游戏：运行时捕获页面资源，写入 web/ 与 web-map.json。 */
  async saveH5Draft(args) {
    const draft = args && args.draft;
    const page = pageKey(draft && draft.source && (draft.source.pageUrl || draft.source.playPageUrl || draft.source.truePage));
    const entry = entryKey(draft && draft.entryUrl);
    // 下载/抓取之前先查重：同一个页面或同一个 H5 入口已经保存过就不再抓取资源；
    // 同一个游戏正在抓取时（例如自动保存与手动点击同时触发），后来的等待并复用第一次结果。
    const lockKey = page ? 'page:' + page : (entry ? 'entry:' + entry : '');
    return runPending(this.pendingH5, lockKey, () => this._saveH5DraftCore(args));
  }

  async _saveH5DraftCore({ token, draft }) {
    if (!draft || !/^https?:\/\//i.test(draft.entryUrl || '')) {
      throw new AppError('INVALID_URL', '缺少 H5 游戏入口地址，请重新解析');
    }
    // 同一个游戏页面 / 同一个入口保存过就直接返回，不再重复抓取；
    // 如果以前被嗅探误存成了占位/辅助 SWF（如 cell.swf），忽略它，按 H5 正常保存并清掉旧坏记录。
    const pageUrl = draft.source && draft.source.pageUrl;
    const entryUrlKey = entryKey(draft.entryUrl);
    const existingRaw = this.store.games.find((g) => {
      if (g.kind !== 'h5' || isNoiseSavedGame(g) || !g.source) return false;
      const samePage = pageUrl && sameGamePage(g.source.pageUrl || g.source.playPageUrl || g.source.truePage, pageUrl);
      const sameEntry = entryUrlKey && entryKey(g.entryUrl || g.entryFinalUrl) === entryUrlKey;
      return samePage || sameEntry;
    });
    const existing = existingRaw ? this.store.getGame(existingRaw.id) : null;
    if (existing) {
      await this.cleanupNoiseGames(pageUrl, existing.id);
      if (token) this.parser.invalidate(token);
      return { game: existing, duplicate: true };
    }
    if (typeof this.captureH5 !== 'function') {
      throw new AppError('H5_CAPTURE_FAILED', '当前环境不支持捕获 H5 游戏资源');
    }

    let captured;
    try {
      const referer = (draft.source && (draft.source.playPageUrl || draft.source.pageUrl || draft.source.truePage)) || '';
      captured = await this.captureH5(draft.entryUrl, { referer });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('H5_CAPTURE_FAILED', '抓取 H5 游戏资源时出错了：' + ((error && error.message) || '未知错误'));
    }
    if (!captured || !Array.isArray(captured.resources) || captured.resources.length === 0) {
      throw new AppError('H5_CAPTURE_FAILED', '没有抓到这个 H5 游戏的页面资源');
    }

    const id = makeId();
    const dir = this.store.gameDir(id);
    const tmpDir = path.join(this.store.gamesDir, `.tmp-${id}`);
    const webDir = path.join(tmpDir, 'web');
    await fsp.mkdir(webDir, { recursive: true });
    try {
      const resources = [];
      let totalSize = 0;
      let entryResource = null;
      for (const r of captured.resources) {
        const buffer = r.buffer;
        const ext = extForResource(r.url, r.contentType);
        const file = `${sha1(r.url)}.${ext}`;
        await fsp.writeFile(path.join(webDir, file), buffer);
        const record = {
          url: r.url,
          key: r.key,
          baseKey: r.baseKey,
          host: r.host,
          pathname: r.pathname,
          search: r.search || '',
          file: 'web/' + file,
          contentType: r.contentType || '',
          size: buffer.length,
        };
        resources.push(record);
        totalSize += buffer.length;
        if (r.entry) entryResource = record;
      }
      if (!entryResource) entryResource = resources[0];
      if (!entryResource) throw new AppError('H5_CAPTURE_FAILED', '没有抓到 H5 入口页面');

      const entryUrl = captured.entryUrl || draft.entryUrl;
      const entryFinalUrl = captured.entryFinalUrl || captured.entryUrl || draft.entryUrl;
      const map = {
        version: 1,
        kind: 'h5',
        entryUrl,
        entryFinalUrl,
        // 4399 h5mini 壳页面：entryKey 指向内层真正的游戏页面，播放时跳过壳脚本
        entryKey: entryResource.key,
        shell: !!captured.shell,
        playEntryUrl: captured.playEntryUrl || '',
        resources,
      };
      await fsp.writeFile(path.join(tmpDir, 'web-map.json'), JSON.stringify(map, null, 2), 'utf8');

      let coverFile = null;
      if (draft.coverUrl && /^https?:\/\//i.test(draft.coverUrl)) {
        try {
          const cover = await this.http.fetchBinary(draft.coverUrl, {
            referer: (draft.source && draft.source.pageUrl) || entryUrl,
            timeout: 15000,
            maxBytes: MAX_COVER_SIZE,
          });
          const ext = detectImageExt(cover.buffer, cover.contentType);
          if (ext) {
            coverFile = `cover.${ext}`;
            await fsp.writeFile(path.join(tmpDir, coverFile), cover.buffer);
          }
        } catch {
          coverFile = null; // 封面失败不影响游戏保存
        }
      }

      const now = new Date().toISOString();
      const meta = {
        id,
        title: cleanTitle(draft.title) || '未命名 H5 游戏',
        category: normalizeCategory(draft.category),
        type: 'h5',
        kind: 'h5',
        source: draft.source,
        entryUrl,
        entryFinalUrl,
        entryKey: entryResource.key,
        h5Shell: !!captured.shell,
        playEntryUrl: captured.playEntryUrl || '',
        coverUrl: draft.coverUrl || '',
        coverFile,
        fileName: null,
        size: totalSize,
        fileCount: resources.length,
        width: Number(draft.width) || 0,
        height: Number(draft.height) || 0,
        guide: draft.guide || null,
        checksum: null,
        loaderChain: [],
        createdAt: now,
        updatedAt: now,
        lastPlayedAt: null,
        playCount: 0,
        favorite: false,
      };
      await fsp.writeFile(path.join(tmpDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
      await fsp.rename(tmpDir, dir);
      const game = this.store.addGame(meta);
      await this.cleanupNoiseGames(pageUrl || (draft.source && draft.source.truePage), game.id);
      if (token) this.parser.invalidate(token);
      return { game, duplicate: false };
    } catch (error) {
      try {
        await fsp.rm(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      if (error instanceof AppError) throw error;
      throw new AppError('SAVE_FAILED', '保存 H5 游戏到本地时出错了：' + error.message);
    }
  }

  async saveSniffed(meta) {
    if (!meta || !meta.swfUrl) throw new AppError('INVALID_URL', '缺少游戏文件地址');
    if (isNoiseSwfUrl(meta.swfUrl)) throw new AppError('NO_SWF', '这个 SWF 是页面辅助文件，不是游戏本体');
    // 下载前先按嗅探到的游戏地址查重：本地已有就不再下载
    const saved = this.store.games.find((g) => {
      if (g.kind === 'h5' || g.kind === 'wxgame' || isNoiseSavedGame(g)) return false;
      const urls = [g.swfUrl, g.source && g.source.swfUrl, g.source && g.source.finalSwfUrl];
      return urls.includes(meta.swfUrl);
    });
    if (saved) return { game: this.store.getGame(saved.id) || saved, duplicate: true, draft: null };
    const draft = await this.parser.fromSniffed(meta.swfUrl, meta);
    const result = await this.saveDraft({ token: draft.token, draft });
    return { ...result, draft };
  }

  /**
   * 启动时清理历史重复记录：同一 H5 入口/页面、同一 SWF 校验和、同一来源页只保留最早的一条；
   * 被误存的站点界面 SWF（如 4399 评论区 up.swf）也一并移入回收目录。文件不直接删除。
   */
  async dedupeSavedGames() {
    const removed = [];
    const seen = new Set();
    for (const g of [...this.store.games]) {
      if (g.kind === 'wxgame') continue;
      if (g.source && g.source.site === 'local') continue;
      const urls = [g.swfUrl, g.source && g.source.swfUrl, g.source && g.source.finalSwfUrl];
      if (urls.some((u) => u && isNoiseSwfUrl(u))) {
        try {
          await this.removeGame(g.id);
          removed.push({ id: g.id, title: g.title, reason: 'noise' });
        } catch {
          // 单个清理失败不影响启动
        }
        continue;
      }
      if (isNoiseSavedGame(g)) continue;
      const keys = [];
      if (g.kind === 'h5') {
        const ek = entryKey(g.entryUrl || g.entryFinalUrl);
        const pk = pageKey(g.source && (g.source.pageUrl || g.source.playPageUrl || g.source.truePage));
        if (ek) keys.push('h5-entry:' + ek);
        if (pk) keys.push('h5-page:' + pk);
      } else {
        if (g.checksum) keys.push('swf-sum:' + g.checksum);
        const pk = pageKey(g.source && (g.source.pageUrl || g.source.truePage));
        if (pk) keys.push('swf-page:' + pk);
      }
      if (keys.some((k) => seen.has(k))) {
        try {
          await this.removeGame(g.id);
          removed.push({ id: g.id, title: g.title, reason: 'duplicate' });
        } catch {
          // 单个清理失败不影响启动
        }
        continue;
      }
      for (const k of keys) seen.add(k);
    }
    return removed;
  }

  /** 删掉同一游戏页面上以前被占位/检测 SWF 误存的坏记录（真实游戏保留）。 */
  async cleanupNoiseGames(pageUrl, keepId) {
    if (!pageUrl) return;
    const junk = this.store.games.filter((g) => g.id !== keepId && g.source && sameGamePage(g.source.pageUrl || g.source.truePage, pageUrl) && isNoiseSavedGame(g));
    for (const old of junk) {
      try {
        await this.removeGame(old.id);
      } catch {
        // 清理失败不影响新游戏保存
      }
    }
  }

  async importSwfFile(filePath) {
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      throw new AppError('FILE_NOT_FOUND', '找不到这个文件');
    }
    if (!stat.isFile()) throw new AppError('INVALID_SWF', '请选择一个 .swf 游戏文件');
    if (stat.size > MAX_SWF_SIZE) throw new AppError('TOO_LARGE', '这个 SWF 文件超过了 300MB 上限');
    const buffer = await fsp.readFile(filePath);
    if (!isSwfBuffer(buffer)) throw new AppError('INVALID_SWF', '这个文件不是有效的 SWF 游戏（文件头应为 FWS、CWS 或 ZWS）');

    const unwrapped = unwrapSwf(buffer);
    const payload = unwrapped ? unwrapped.buffer : buffer;
    const unwrapPatch = unwrapped ? { unwrapped: true, stage3d: !!unwrapped.stage3d, shellSize: buffer.length } : {};
    const gkPatch = (needsMiniclipGate(payload) || needsMiniclipGate(buffer)) ? { miniclipGate: true } : {};
    const extPatch = compatPatchFor(payload);
    const checksum = crypto.createHash('sha1').update(payload).digest('hex');
    const existing = this.store.findByChecksum(checksum);
    if (existing) return { game: existing, duplicate: true };

    const header = parseSwfHeader(payload);
    const baseName = path.basename(filePath).replace(/\.swf$/i, '').replace(/[_]+/g, ' ').trim();
    const id = makeId();
    const dir = this.store.gameDir(id);
    const tmpDir = path.join(this.store.gamesDir, `.tmp-${id}`);
    await fsp.mkdir(tmpDir, { recursive: true });
    try {
      await fsp.writeFile(path.join(tmpDir, 'game.swf'), payload);
      const now = new Date().toISOString();
      const meta = {
        id,
        title: cleanTitle(baseName) || '本地 SWF 游戏',
        category: '其他',
        type: 'flash',
        source: { site: 'local', siteName: '本地导入', pageUrl: '', truePage: '', swfUrl: '', adapter: 'import' },
        swfUrl: '',
        coverUrl: '',
        coverFile: null,
        fileName: 'game.swf',
        size: payload.length,
        width: header.width || 800,
        height: header.height || 600,
        ...unwrapPatch,
        ...gkPatch,
        ...extPatch,
        swfVersion: header.version,
        checksum,
        loaderChain: [],
        createdAt: now,
        updatedAt: now,
        lastPlayedAt: null,
        playCount: 0,
        favorite: false,
      };
      await fsp.writeFile(path.join(tmpDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
      await fsp.rename(tmpDir, dir);
      return { game: this.store.addGame(meta), duplicate: false };
    } catch (error) {
      try {
        await fsp.rm(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      throw new AppError('SAVE_FAILED', '导入失败：' + error.message);
    }
  }

  async updateGame(id, patch) {
    const current = this.store.getGame(id);
    if (!current) throw new AppError('NOT_FOUND', '本地库里没有这个游戏');
    const next = {};
    if (typeof patch.title === 'string') {
      const title = cleanTitle(patch.title);
      if (!title) throw new AppError('INVALID_TITLE', '游戏名称不能为空');
      next.title = title;
    }
    if (typeof patch.category === 'string') next.category = normalizeCategory(patch.category);
    if (typeof patch.favorite === 'boolean') next.favorite = patch.favorite;
    const updated = this.store.updateGame(id, next);
    try {
      await this.store.writeGameMeta(updated);
    } catch {
      // 索引已经更新，meta.json 写入失败不阻塞界面
    }
    return updated;
  }

  recordPlay(id) {
    const current = this.store.getGame(id);
    if (!current) return null;
    const updated = this.store.updateGame(id, {
      playCount: (Number(current.playCount) || 0) + 1,
      lastPlayedAt: new Date().toISOString(),
    });
    this.store.writeGameMeta(updated).catch(() => {});
    return updated;
  }

  async removeGame(id) {
    const game = this.store.getGame(id);
    if (!game) throw new AppError('NOT_FOUND', '本地库里没有这个游戏');
    const dir = this.store.gameDir(id);
    this.store.removeGameRecord(id);
    let trashed = false;
    if (fs.existsSync(dir)) {
      try {
        if (this.trashItem) {
          await this.trashItem(dir);
          trashed = true;
        }
      } catch {
        trashed = false;
      }
      if (!trashed) {
        try {
          await fsp.mkdir(this.store.trashDir, { recursive: true });
          await fsp.rename(dir, path.join(this.store.trashDir, `${id}-${Date.now()}`));
          trashed = true;
        } catch {
          trashed = false;
        }
      }
    }
    return { id, trashed };
  }
}

module.exports = { LibraryService, normalizeCategory, cleanTitle, detectImageExt };
