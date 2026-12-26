'use strict';

/**
 * 软件内下载微信小游戏（电脑端免开微信手动操作）：
 * 复用开源组件 wx-dump（weiguanght/wxapkg-cli 的 vendor/wx-dump，MIT，Rust）的「平台包下载」能力：
 *   1. 微信扫码登录一次（单进程 `login --wait N --qr-out <png> --no-terminal` 保持同一条设备连接直到确认；账号持久保存在本应用数据目录 `wx-dump/`）
 *   2. 按 AppID 从微信平台拉取主包与全部分包：`download <appid> -o <目录> --json`
 *   3. 返回下载好的 *.wxapkg 列表，由 wxgame.js 解密/解包并入库（wxapkg.js 已支持 V1MMWX）
 *
 * wx-dump 二进制位置（按顺序找）：
 *   - 环境变量 FLASHNEST_WXDUMP_BIN
 *   - 打包后：<Resources>/bin/wx-dump
 *   - 开发时：third_party/wxapkg-cli/vendor/wx-dump/target/release/wx-dump
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { AppError } = require('./errors');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let loginSeq = 0;

/** 从命令行输出里取出第一个 JSON 对象（wx-dump --json 会带缩进换行）。 */
function parseJsonOutput(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

const BIN_NAME = process.platform === 'win32' ? 'wx-dump.exe' : 'wx-dump';
const DEFAULT_TIMEOUT = 20000;

function resolveWxDumpBin(options = {}) {
  // 显式配置优先且具备权威性：指定了但文件不存在时直接视为不可用，不再回退到其它路径
  const explicit = options.bin || process.env.FLASHNEST_WXDUMP_BIN;
  if (explicit) {
    try { return fs.statSync(explicit).isFile() ? explicit : ''; } catch { return ''; }
  }
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', BIN_NAME));
  const root = path.resolve(__dirname, '..', '..', '..');
  candidates.push(path.join(root, 'third_party', 'wxapkg-cli', 'vendor', 'wx-dump', 'target', 'release', BIN_NAME));
  candidates.push(path.join(root, 'third_party', 'wxapkg-cli', 'vendor', 'wx-dump', 'target', 'debug', BIN_NAME));
  for (const file of candidates) {
    try {
      if (file && fs.statSync(file).isFile()) return file;
    } catch { /* try next */ }
  }
  return '';
}

function isAvailable(options = {}) {
  return !!resolveWxDumpBin(options);
}

function remoteHome(dataDir) {
  return path.join(dataDir, 'wx-dump');
}

/** 跑一次 wx-dump 并解析 --json 输出；失败时尽量从 JSON 的 error 字段取出人话。 */
function runWxDump(args, options = {}) {
  const bin = options.bin || resolveWxDumpBin();
  if (!bin) return Promise.reject(new AppError('WX_DUMP_MISSING', '没有找到 wx-dump 下载组件'));
  const home = options.home || remoteHome(options.dataDir || os.tmpdir());
  try { fs.mkdirSync(home, { recursive: true }); } catch { /* ignore */ }
  const env = {
    ...process.env,
    WXAPKG_REMOTE_HOME: home,
    WXAPKG_LANG: 'zh-Hans',
  };
  delete env.NO_COLOR;
  return new Promise((resolve, reject) => {
    execFile(bin, ['--json', ...args], {
      env,
      timeout: options.timeoutMs || DEFAULT_TIMEOUT,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const text = String(stdout || '').trim();
      const parsed = text ? parseJsonOutput(text) : null;
      if (parsed) { resolve(parsed); return; }
      if (error) {
        const msg = String(stderr || error.message || '').trim().slice(0, 300);
        reject(new AppError('WX_DUMP_FAILED', msg || 'wx-dump 执行失败'));
        return;
      }
      reject(new AppError('WX_DUMP_FAILED', 'wx-dump 返回了无法解析的内容'));
    });
  });
}

function errorText(parsed, fallback) {
  const e = parsed && parsed.error;
  if (!e) return fallback || '微信平台下载失败';
  return String(e.message || e.code || fallback || '微信平台下载失败');
}

async function accountStatus(options = {}) {
  try {
    const res = await runWxDump(['account-status'], options);
    const account = res && res.data && res.data.account;
    if (!account || res.ok === false) return { loggedIn: false, account: null };
    // state=stale 表示登录已过期，需要重新扫码
    const stale = String(account.state || '').toLowerCase() === 'stale'
      || (Array.isArray(res.data.warnings) && res.data.warnings.some((w) => /过期|expired/i.test(String(w))));
    return { loggedIn: !stale, account, stale };
  } catch {
    return { loggedIn: false, account: null };
  }
}

/**
 * 启动「单进程长连接」扫码登录：
 *   wx-dump --json login --wait 240 --qr-out <png> --no-terminal
 *
 * 关键点：二维码生成、设备订阅、扫码确认、换取登录态必须发生在同一个 wx-dump 进程里
 * （wx-dump 源码 Remote::poll 要求 QR 创建到确认使用同一条设备连接）。旧实现每次轮询都
 * 新起一个 `login check-qr` 进程，扫码确认后软件不会跳转、账号也存不下来。
 *
 * 返回 { qrFile, qrDataUrl, expiresIn, result, cancel }：
 *   result 是一个 Promise，进程退出后 resolve：
 *     { status: 'confirmed', nickName, openid }  扫码确认并已保存账号
 *     { status: 'expired', message }             二维码过期/被取消
 *     { status: 'cancelled' }                    应用主动取消（刷新/关闭弹窗）
 *     { status: 'error', message }               其它失败
 */
async function startQrLogin(options = {}) {
  const bin = options.bin || resolveWxDumpBin();
  if (!bin) throw new AppError('WX_DUMP_MISSING', '没有找到 wx-dump 下载组件');
  const dataDir = options.dataDir || os.tmpdir();
  const qrDir = path.join(dataDir, 'wx-dump');
  fs.mkdirSync(qrDir, { recursive: true });
  // 每次二维码用新文件名，旧图留在目录不删除（遵守不执行 rm/unlink 的约定）
  const qrFile = path.join(qrDir, `login-qr-${Date.now()}-${++loginSeq}.png`);
  const home = options.home || remoteHome(dataDir);
  fs.mkdirSync(home, { recursive: true });
  const env = {
    ...process.env,
    WXAPKG_REMOTE_HOME: home,
    WXAPKG_LANG: 'zh-Hans',
  };
  delete env.NO_COLOR;
  const waitSec = Math.max(30, Math.min(600, Number(options.waitSec) || 240));
  const child = spawn(bin, [
    '--json', 'login',
    '--wait', String(waitSec),
    '--qr-out', qrFile,
    '--no-terminal',
  ], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

  let stdout = '';
  let stderr = '';
  let cancelled = false;
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; if (stderr.length > 20000) stderr = stderr.slice(-20000); });

  let exitInfo = null;
  const exited = new Promise((resolve) => {
    child.once('error', (error) => { if (!exitInfo) { exitInfo = { spawnError: error }; resolve(exitInfo); } });
    child.once('close', (code, signal) => { if (!exitInfo) { exitInfo = { code, signal }; resolve(exitInfo); } });
  });

  const result = exited.then((info) => {
    if (cancelled) return { status: 'cancelled' };
    const parsed = parseJsonOutput(stdout);
    if (parsed && parsed.ok === true) {
      const data = parsed.data || {};
      return { status: 'confirmed', nickName: data.nick_name || '', openid: data.openid || '' };
    }
    const error = parsed && parsed.error;
    const code = (error && error.code) || '';
    const raw = String(stderr || (info && info.spawnError && info.spawnError.message) || '').trim();
    const message = (error && error.message) || raw.slice(0, 240) || '微信登录失败';
    if (code === 'session_expired' || code === 'not_logged_in' || /expired|cancelled|过期|取消/i.test(message)) {
      return { status: 'expired', message };
    }
    return { status: 'error', message };
  });

  // 等 wx-dump 把二维码图片写完整（写完才弹窗；进程提前退出说明出错）
  const readyDeadline = Date.now() + (Number(options.readyTimeoutMs) || 30000);
  let lastSize = -1;
  let ready = false;
  while (Date.now() < readyDeadline) {
    try {
      const st = fs.statSync(qrFile);
      if (st.size > 0 && st.size === lastSize) { ready = true; break; }
      lastSize = st.size;
    } catch { lastSize = -1; }
    if (exitInfo) {
      // 进程已退出时再确认一次文件（扫码立即确认的极快场景也能拿到图）
      try { if (fs.statSync(qrFile).size > 0) { ready = true; break; } } catch { /* ignore */ }
      break;
    }
    await sleep(80);
  }
  if (!ready) {
    cancelled = true;
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    const r = await result;
    throw new AppError('WX_LOGIN_FAILED', (r && r.message) || '获取微信登录二维码失败，请检查网络后重试');
  }

  let qrDataUrl = '';
  try {
    const buf = fs.readFileSync(qrFile);
    if (buf.length) {
      let mime = 'image/png';
      if (buf[0] === 0xff && buf[1] === 0xd8) mime = 'image/jpeg';
      else if (buf.subarray(0, 4).toString('ascii') === 'GIF8') mime = 'image/gif';
      qrDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    }
  } catch { qrDataUrl = ''; }

  return {
    qrFile,
    qrDataUrl,
    expiresIn: waitSec,
    result,
    cancel() {
      cancelled = true;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    },
  };
}

/** 生成登录二维码：返回 { session, qrFile, qrDataUrl, expiresIn } */
async function beginLogin(options = {}) {
  const dataDir = options.dataDir || os.tmpdir();
  const qrDir = path.join(dataDir, 'wx-dump');
  fs.mkdirSync(qrDir, { recursive: true });
  // 每次二维码用新文件名，旧图自然留在目录里不删除（避免 rm/unlink）
  const qrFile = path.join(qrDir, `login-qr-${Date.now()}.png`);
  const res = await runWxDump(['login', 'get-qr', '--qr-out', qrFile], { ...options, timeoutMs: options.timeoutMs || 30000 });
  if (!res || res.ok === false || !res.data || !res.data.session) {
    throw new AppError('WX_LOGIN_FAILED', errorText(res, '获取微信登录二维码失败，请检查网络后重试'));
  }
  let qrDataUrl = '';
  try {
    const buf = fs.readFileSync(qrFile);
    if (buf.length) {
      // wx-dump 输出的二维码可能是 JPEG 或 PNG，按文件头选 MIME
      let mime = 'image/png';
      if (buf[0] === 0xff && buf[1] === 0xd8) mime = 'image/jpeg';
      else if (buf.subarray(0, 4).toString('ascii') === 'GIF8') mime = 'image/gif';
      qrDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    }
  } catch { qrDataUrl = ''; }
  return {
    session: String(res.data.session),
    qrDataUrl,
    expiresIn: Number(res.data.expires_in) || 240,
  };
}

/** 轮询扫码状态：waiting | scanned | confirmed | expired | cancelled */
async function checkLogin(session, options = {}) {
  if (!session) return { status: 'expired' };
  // --wait N 是「长轮询最多等 N 秒」：每次只等 1~2 秒，返回 waiting 由渲染层继续轮询
  const wait = Math.max(1, Math.min(10, Number(options.wait) || 1));
  const res = await runWxDump(['login', 'check-qr', '--session', String(session), '--wait', String(wait)], { ...options, timeoutMs: options.timeoutMs || 30000 });
  if (!res || res.ok === false) {
    return { status: 'error', message: errorText(res, '查询扫码状态失败') };
  }
  const data = (res && res.data) || {};
  return {
    status: String(data.status || 'waiting'),
    nickName: data.nick_name || '',
    openid: data.openid || '',
  };
}

function listWxapkgFiles(dir, out = [], depth = 0) {
  if (depth > 8) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listWxapkgFiles(full, out, depth + 1);
    else if (ent.isFile() && /\.wxapkg$/i.test(ent.name)) out.push(full);
  }
  return out;
}

/**
 * 用已登录账号按 AppID 从微信平台下载全部代码分包，返回 wxapkg 文件路径列表。
 * 输出落在临时目录（下载完由 wxgame 解包入库）。
 */
async function downloadPackages(appid, options = {}) {
  const outRoot = options.outDir || fs.mkdtempSync(path.join(os.tmpdir(), 'flashnest-wxdl-'));
  fs.mkdirSync(outRoot, { recursive: true });
  const args = ['download', String(appid), '-o', outRoot, '--concurrency', '4', '--resume'];
  const res = await runWxDump(args, { ...options, timeoutMs: options.timeoutMs || 10 * 60 * 1000 });
  if (!res || res.ok === false) {
    const code = res && res.error && res.error.code;
    throw new AppError(
      code === 'not_logged_in' || code === 'session_expired' ? 'WX_LOGIN_REQUIRED' : 'WX_DOWNLOAD_FAILED',
      errorText(res, '微信平台没有返回这个游戏的安装包'),
    );
  }
  const data = (res && res.data) || {};
  const collected = [];
  for (const pkg of Array.isArray(data.packages) ? data.packages : []) {
    if (pkg && pkg.saved_path && !pkg.error) {
      try { if (fs.statSync(pkg.saved_path).isFile()) collected.push(pkg.saved_path); } catch { /* ignore */ }
    }
  }
  const dirs = [data.out_dir, path.join(outRoot, 'original_wxapkg', appid, 'wxapkg'), outRoot].filter(Boolean);
  let files = Array.from(new Set(collected));
  for (const dir of dirs) {
    if (files.length) break;
    files = listWxapkgFiles(dir);
    if (files.length) break;
  }
  if (!files.length) {
    const failed = (Array.isArray(data.packages) ? data.packages : [])
      .filter((p) => p && p.error && !p.skipped)
      .map((p) => `${p.module || '主包'}: ${p.error}`);
    throw new AppError('WX_DOWNLOAD_EMPTY', failed.length
      ? '下载失败：' + failed.slice(0, 3).join('；')
      : '下载完成但没有找到小游戏代码包（.wxapkg）');
  }
  // 主包优先：名字里带 __WITHOUT_MULTI_PLUGINCODE__ / __APP__ 的排前面
  const rank = (f) => {
    const n = path.basename(f);
    if (n.includes('__WITHOUT_MULTI_PLUGINCODE__')) return 0;
    if (n === '__APP__.wxapkg') return 1;
    if (n === '__FULL__.wxapkg') return 2;
    return 3;
  };
  files.sort((a, b) => rank(a) - rank(b) || path.basename(a).localeCompare(path.basename(b)));
  return { files, outDir: outRoot, version: data.version || data.selected_version || '' };
}

module.exports = {
  resolveWxDumpBin,
  isAvailable,
  remoteHome,
  runWxDump,
  accountStatus,
  beginLogin,
  checkLogin,
  startQrLogin,
  downloadPackages,
  listWxapkgFiles,
};
