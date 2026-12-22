'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { AppError } = require('./errors');
const { isSwfBuffer, parseSwfHeader } = require('./swf');
const { CATEGORY_WORDS } = require('./parse/html');

const MAX_SWF_SIZE = 300 * 1024 * 1024;
const MAX_COVER_SIZE = 8 * 1024 * 1024;

function makeId() {
  return 'g' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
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
  constructor({ store, http, parser, trashItem }) {
    this.store = store;
    this.http = http;
    this.parser = parser;
    this.trashItem = trashItem || null;
  }

  async saveDraft({ token, draft }) {
    let cached = this.parser.getCached(token);
    if (!cached) {
      // 缓存过期或应用刚重启：按页面地址重新解析一次再保存
      const pageUrl = draft && draft.source && draft.source.pageUrl;
      if (!pageUrl) throw new AppError('EXPIRED', '解析结果已过期，请重新解析后再保存');
      const fresh = await this.parser.parse(pageUrl);
      cached = this.parser.getCached(fresh.token);
      if (!cached) throw new AppError('EXPIRED', '解析结果已过期，请重新解析后再保存');
      this.parser.invalidate(fresh.token);
    }

    const resolved = cached.resolved;
    const buffer = resolved.buffer;
    if (!isSwfBuffer(buffer)) throw new AppError('INVALID_SWF', '下载到的文件不是有效的 Flash 游戏');

    const checksum = crypto.createHash('sha1').update(buffer).digest('hex');
    const existing = this.store.findByChecksum(checksum);
    if (existing) {
      if (token) this.parser.invalidate(token);
      return { game: existing, duplicate: true };
    }

    const baseDraft = cached.draft;
    const header = parseSwfHeader(buffer);
    const id = makeId();
    const dir = this.store.gameDir(id);
    const tmpDir = path.join(this.store.gamesDir, `.tmp-${id}`);
    await fsp.mkdir(tmpDir, { recursive: true });

    try {
      await fsp.writeFile(path.join(tmpDir, 'game.swf'), buffer);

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
        size: buffer.length,
        width: header.width || baseDraft.width || 800,
        height: header.height || baseDraft.height || 600,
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

  async saveSniffed(meta) {
    if (!meta || !meta.swfUrl) throw new AppError('INVALID_URL', '缺少游戏文件地址');
    const draft = await this.parser.fromSniffed(meta.swfUrl, meta);
    const result = await this.saveDraft({ token: draft.token, draft });
    return { ...result, draft };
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

    const checksum = crypto.createHash('sha1').update(buffer).digest('hex');
    const existing = this.store.findByChecksum(checksum);
    if (existing) return { game: existing, duplicate: true };

    const header = parseSwfHeader(buffer);
    const baseName = path.basename(filePath).replace(/\.swf$/i, '').replace(/[_]+/g, ' ').trim();
    const id = makeId();
    const dir = this.store.gameDir(id);
    const tmpDir = path.join(this.store.gamesDir, `.tmp-${id}`);
    await fsp.mkdir(tmpDir, { recursive: true });
    try {
      await fsp.writeFile(path.join(tmpDir, 'game.swf'), buffer);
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
        size: buffer.length,
        width: header.width || 800,
        height: header.height || 600,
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
