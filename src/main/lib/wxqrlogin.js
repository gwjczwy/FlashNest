'use strict';
/**
 * 微信远程下载登录（已验证路径）：
 *   真实 Chromium（隐藏 BrowserWindow，全新内存 partition）完成应用宝 OAuth 扫码
 *   + 独立 OLA 设备身份（qimei-device.json）+ 原生 WSS 设备订阅（wx-login-helper device），
 *   扫码确认拿到浏览器 Cookie 后交给 Rust wx-login-helper finalize 完成
 *   check_login -> login_buffer -> ManualAuth -> fresh launch_buffer -> 写入账号库。
 *
 * 为什么不直接用纯 Rust HTTP 扫码（wx-dump login）：
 *   上游 wx-dump 文档 docs/login-repair.md 明确记载，纯 HTTP 传输 OAuth 回调会被拒绝
 *   （403 / -107 / RC_NO_AUTH_ERR），只有真实浏览器传输（官方 iframe + 浏览器 Cookie/HTTP2）
 *   走通了完整登录。这就是此前“手机扫码了但软件报错/不跳转”的根因。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { AppError } = require('./errors');

const OAUTH_APP_ID = 'wxd44977328b36e647';
const OAUTH_REDIRECT_URI = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth?login_type=WX';
const YYB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0 CefView/1.0 (Windows; en-us) YYBAppClient/5.10.8100.6910 Safari/537.36';

let seq = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveHelperBin(options = {}) {
  const explicit = options.helperBin || process.env.FLASHNEST_WX_LOGIN_HELPER;
  if (explicit) {
    try { return fs.statSync(explicit).isFile() ? explicit : ''; } catch { return ''; }
  }
  const name = process.platform === 'win32' ? 'wx-login-helper.exe' : 'wx-login-helper';
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', name));
  const root = path.resolve(__dirname, '..', '..', '..');
  candidates.push(path.join(root, 'third_party', 'wxapkg-cli', 'vendor', 'wx-dump', 'target', 'release', name));
  for (const file of candidates) {
    try { if (fs.statSync(file).isFile()) return file; } catch { /* next */ }
  }
  return '';
}

function helperEnv(dataDir) {
  const env = { ...process.env, WXAPKG_REMOTE_HOME: path.join(dataDir, 'wx-dump') };
  delete env.NO_COLOR;
  return env;
}

/** 解析 stdout 里最后一行可解析的 JSON 对象（Rust helper 每行输出一条 JSON）。 */
function lastJsonLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { const v = JSON.parse(lines[i]); if (v && typeof v === 'object') return v; } catch { /* continue */ }
  }
  return null;
}

/** 把浏览器 cookie 列表整理成最终换票需要的结构。 */
function extractOauthCredentials(cookies) {
  const list = Array.isArray(cookies) ? cookies : [];
  const visible = {};
  for (const c of list) {
    const bare = String(c.domain || '').replace(/^\.+/, '');
    if (bare === 'qq.com' || bare === 'yybadaccess.3g.qq.com') visible[c.name] = c.value;
  }
  if (!visible.accesstoken || !visible.openid) return null;
  const now = Math.floor(Date.now() / 1000);
  return {
    source: 'new standalone browser QR authorization',
    createdAtUtc: new Date().toISOString(),
    cookies: list.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain || '',
      path: c.path || '/',
      expires: typeof c.expirationDate === 'number' ? c.expirationDate : -1,
      secure: !!c.secure,
    })),
    userInfo: {
      accessToken: visible.accesstoken,
      openId: visible.openid,
      refreshToken: visible.refreshtoken || '',
      loginType: 'WX',
      scope: visible.scope || '',
      expireTime: now + (Number(visible.expires_in) || 7200),
    },
  };
}

function friendlyOauthHttpError(statusCode) {
  const sc = Number(statusCode) || 0;
  if (sc === 403) {
    return '应用宝风控拒绝（HTTP 403，code -105）：微信授权本身已成功，但应用宝提示“您的账号存在登录风险，暂时无法登录PC应用宝”。这是应用宝服务端对当前账号的临时风控限制，连续重扫无效还可能延长限制，请停止重试并等待数小时至 24 小时后再试（或切换常用网络）';
  }
  return `应用宝登录换票接口返回 HTTP ${sc || '错误'}，未下发登录凭证，请稍后重试`;
}

function friendlyError(raw) {
  const msg = String(raw || '').trim();
  if (/-105\b/.test(msg)) {
    return '应用宝账号风控拒绝（-105 暂时无法登录PC应用宝）：微信授权已成功但应用宝未放行，请等待数小时至 24 小时后再试，期间不要反复扫码';
  }
  if (/\b403\b/.test(msg)) return friendlyOauthHttpError(403);
  if (/RC_NO_AUTH_ERR|-107/.test(msg)) {
    return '微信授权换票被拒绝（' + msg.slice(0, 140) + '），请刷新二维码后重试';
  }
  if (/timed out|timeout|ETIMEDOUT/i.test(msg)) {
    return '连接微信服务器超时（' + msg.slice(0, 140) + '），请检查网络后重试';
  }
  if (/session_expired|expired/i.test(msg)) return msg;
  return (msg || '登录换票失败').slice(0, 240);
}

/** 跑 finalize 子进程，把浏览器 Cookie 换成 wx-dump 账号库里的在线账号。 */
function finalizeWithHelper(helperBin, privateFile, home, env, isCancelled) {
  return new Promise((resolve) => {
    const child = spawn(helperBin, ['finalize', privateFile, home], {
      env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    }, 90000);
    child.stdout.on('data', (d) => { stdout += d; if (stdout.length > 200000) stdout = stdout.slice(-100000); });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-10000); });
    child.once('error', (err) => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ status: 'error', message: '登录组件启动失败：' + err.message });
    });
    child.once('close', (code) => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (isCancelled()) { resolve({ status: 'cancelled' }); return; }
      const savedLine = stdout.split(/\r?\n/).find((l) => l.includes('"account-saved"') && l.includes('"ok":true'));
      if (code === 0 && savedLine) {
        let info = {};
        try { info = (JSON.parse(savedLine).details) || {}; } catch { info = {}; }
        resolve({ status: 'confirmed', nickName: info.nick_name || '', openid: info.openid || '' });
        return;
      }
      const errObj = lastJsonLine(stdout) || lastJsonLine(stderr);
      const raw = (errObj && errObj.error) || stderr.trim() || `退出码 ${code}`;
      resolve({ status: 'error', message: friendlyError(raw) });
    });
  });
}

/**
 * 启动「真实浏览器 OAuth 扫码 + Rust 换票保存」登录。
 * 返回 Promise<{ qrFile, qrDataUrl, expiresIn, progress, result, cancel }>，与 wxremote.startQrLogin 同接口。
 */
async function startBrowserQrLogin(options = {}) {
  const dataDir = options.dataDir || os.tmpdir();
  const electron = options.electron || require('electron');
  const helperBin = resolveHelperBin(options);
  if (!helperBin) throw new AppError('WX_HELPER_MISSING', '缺少登录辅助组件 wx-login-helper');

  const home = path.join(dataDir, 'wx-dump');
  fs.mkdirSync(home, { recursive: true });
  const qrFile = path.join(home, `login-qr-${Date.now()}-${++seq}.png`);
  const env = helperEnv(dataDir);
  const waitSec = Math.max(60, Math.min(600, Number(options.waitSec) || 240));
  const state = { cancelled: false, progress: 'waiting' };

  // 1. 启动并常驻设备订阅进程（与扫码确认同一设备身份、同一条 WSS 长连接）
  const deviceChild = spawn(helperBin, ['device'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const identity = await new Promise((resolve, reject) => {
    let buf = '';
    let errBuf = '';
    const timer = setTimeout(() => reject(new Error('设备身份初始化超时')), 35000);
    const fail = (msg) => { clearTimeout(timer); reject(new Error(msg)); };
    deviceChild.stdout.on('data', (chunk) => {
      buf += chunk;
      const idx = buf.indexOf('\n');
      if (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        try {
          const obj = JSON.parse(line);
          if (obj && obj.ready && obj.guid && obj.qimei36) { clearTimeout(timer); resolve(obj); }
          else fail('设备身份返回异常');
        } catch { fail('设备身份返回解析失败'); }
      }
    });
    deviceChild.stderr.on('data', (d) => { errBuf += d; if (errBuf.length > 8000) errBuf = errBuf.slice(-4000); });
    deviceChild.once('error', (e) => fail('设备订阅组件启动失败：' + e.message));
    deviceChild.once('exit', (code) => fail(errBuf.trim().slice(0, 200) || `设备订阅提前退出（${code}）`));
  }).catch((err) => {
    try { deviceChild.kill('SIGKILL'); } catch { /* ignore */ }
    throw new AppError('WX_LOGIN_FAILED', (err && err.message) || '初始化微信登录设备失败');
  });

  const mySeq = ++seq;
  const partition = `wxqrlogin-${Date.now()}-${mySeq}`;
  const ses = electron.session.fromPartition(partition);
  const win = new electron.BrowserWindow({
    show: false,
    width: 480,
    height: 680,
    webPreferences: {
      partition,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  ses.setUserAgent(YYB_UA);
  win.webContents.setUserAgent(YYB_UA);

  let oauthRedirectSeen = false;
  let oauthStartedAt = 0;
  let oauthHttpError = 0;
  let qrUrlResolve = null;
  const qrUrlPromise = new Promise((resolve) => { qrUrlResolve = resolve; });
  const filter = {
    urls: [
      'https://open.weixin.qq.com/connect/qrcode/*',
      'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth*',
    ],
  };
  ses.webRequest.onBeforeRequest(filter, (details, callback) => {
    if (details.url.startsWith('https://open.weixin.qq.com/connect/qrcode/') && qrUrlResolve) {
      qrUrlResolve(details.url);
      qrUrlResolve = null;
    } else if (details.url.includes('/pc_yyb/pcyyb_oauth')) {
      oauthRedirectSeen = true;
      if (!oauthStartedAt) oauthStartedAt = Date.now();
    }
    callback({});
  });
  // 应用宝风控拒绝（如 HTTP 403 / code -105）不会下发 accesstoken Cookie，
  // 必须监听 onCompleted 状态码主动终止，否则前端会在 scanned 状态空等数分钟。
  if (typeof ses.webRequest.onCompleted === 'function') {
    ses.webRequest.onCompleted(filter, (details) => {
      if (details && details.url && details.url.includes('/pc_yyb/pcyyb_oauth')
          && Number(details.statusCode) >= 400) {
        oauthHttpError = Number(details.statusCode);
      }
    });
  }

  let winDestroyed = false;
  const cleanup = () => {
    if (winDestroyed) return;
    winDestroyed = true;
    try { ses.webRequest.onBeforeRequest(null); } catch { /* ignore */ }
    try { if (typeof ses.webRequest.onCompleted === 'function') ses.webRequest.onCompleted(null); } catch { /* ignore */ }
    try { deviceChild.kill('SIGKILL'); } catch { /* ignore */ }
    try { if (!win.isDestroyed()) win.destroy(); } catch { /* ignore */ }
    ses.clearStorageData().catch(() => {});
    ses.clearCache().catch(() => {});
  };

  // 供取消时终止正在进行的换票子进程
  const activeChildren = new Set();
  deviceChild.on('exit', () => activeChildren.delete(deviceChild));
  activeChildren.add(deviceChild);

  const cancel = () => {
    if (state.cancelled) return;
    state.cancelled = true;
    cleanup();
  };

  try {
    // 2. 先请求应用宝首页拿官方下发的 yybClient-id（HttpOnly/接口响应都会写进 .qq.com Cookie 罐）
    await ses.fetch('https://pc.yyb.qq.com/', { headers: { 'User-Agent': YYB_UA } }).catch(() => null);
    // 再用无业务脚本的静态文档作为 iframe 宿主（首页 SPA 在部分 Chromium 版本下会自跳到 error_page.html，
    // 把里面的二维码 iframe 一起销毁，导致长轮询 ERR_ABORTED —— 之前“扫码失败/没反应”的隐患之一）
    await win.loadURL('https://pc.yyb.qq.com/robots.txt').catch(() => {});
    const deadlineBoot = Date.now() + 25000;
    let clientId = '';
    while (Date.now() < deadlineBoot && !state.cancelled) {
      const list = await ses.cookies.get({ name: 'yybClient-id' }).catch(() => []);
      clientId = (list && list[0] && list[0].value) || '';
      if (clientId) break;
      await sleep(300);
    }
    if (!clientId) throw new Error('应用宝登录页未下发 yybClient-id，请检查网络或系统代理');

    // 3. 写入与设备订阅一致的 guid/qimei36 身份 Cookie
    const expire = Math.floor(Date.now() / 1000) + 31536000;
    const jar = {
      guid: identity.guid,
      qimei36: identity.qimei36,
      openid: '',
      refreshtoken: '',
      logintype: '',
      nickname: '',
      head_img_url: '',
      scope: '',
    };
    for (const [name, value] of Object.entries(jar)) {
      await ses.cookies.set({
        url: 'https://pc.yyb.qq.com/',
        name,
        value,
        domain: '.qq.com',
        path: '/',
        expirationDate: expire,
      }).catch(() => {});
    }

    // 4. 在真实页面里插入官方 OAuth iframe，捕获官方二维码图片地址
    const qrPageUrl = `https://open.weixin.qq.com/connect/qrconnect?appid=${OAUTH_APP_ID}`
      + `&redirect_uri=${encodeURIComponent(OAUTH_REDIRECT_URI)}&response_type=code`
      + `&scope=${encodeURIComponent('snsapi_login,snsapi_runtime_pcsdk')}`
      + `&self_redirect=true&state=${identity.guid}&fast_login=1`;
    await win.webContents.executeJavaScript(
      `(()=>{document.open();document.write('<!doctype html><html><body style="margin:0;background:#fff"></body></html>');document.close();const f=document.createElement('iframe');f.id='wx-qr-frame';f.src=${JSON.stringify(qrPageUrl)};f.style.cssText='width:400px;height:520px;border:0;background:#fff';document.body.appendChild(f);return true})()`
    );
    win.webContents.on('will-navigate', (ev) => ev.preventDefault());
    const qrUrl = await Promise.race([
      qrUrlPromise,
      sleep(30000).then(() => null),
    ]);
    if (!qrUrl || state.cancelled) {
      cleanup();
      if (state.cancelled) throw new AppError('WX_LOGIN_CANCELLED', '已取消登录');
      throw new Error('二维码图片加载超时，请刷新重试');
    }

    // 用同一 Chromium 会话的网络栈取回二维码位图（保留 Cookie 与 HTTP/2 上下文）
    let qrDataUrl = '';
    const imgRes = await ses.fetch(qrUrl, { headers: { Referer: 'https://open.weixin.qq.com/' } });
    if (imgRes && imgRes.ok) {
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.length) {
        fs.writeFileSync(qrFile, buf);
        let mime = 'image/png';
        if (buf[0] === 0xff && buf[1] === 0xd8) mime = 'image/jpeg';
        else if (buf.subarray(0, 4).toString('ascii') === 'GIF8') mime = 'image/gif';
        qrDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      }
    }

    // 5. 后台轮询浏览器 Cookie；拿到 accesstoken+openid 后交给 Rust 完成 ManualAuth 并入库
    const deadline = Date.now() + waitSec * 1000;
    const result = (async () => {
      try {
        while (!state.cancelled && Date.now() < deadline) {
          // 收到 pcyyb_oauth 回调说明微信侧已经确认，正在等应用宝换票（而非还在等手机确认）
          if (oauthRedirectSeen) state.progress = 'finalizing';
          const cookies = await ses.cookies.get({}).catch(() => []);
          const payload = extractOauthCredentials(cookies);
          if (!payload && oauthHttpError >= 400) {
            cleanup();
            return {
              status: 'error',
              retryable: false,
              message: friendlyOauthHttpError(oauthHttpError),
            };
          }
          if (!payload && oauthStartedAt && Date.now() - oauthStartedAt > 45000) {
            cleanup();
            return {
              status: 'error',
              message: '应用宝换票回调超过 45 秒仍未返回登录凭证，可能被风控拦截或网络异常，请稍后重试',
            };
          }
          if (payload) {
            state.progress = 'finalizing';
            const privateFile = path.join(home, `login-private-${Date.now()}-${mySeq}.json`);
            fs.writeFileSync(privateFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
            // finalize 子进程一旦开始就不再被普通关窗中断杀掉，避免账号写一半；结果通过取消标记忽略。
            const r = await finalizeWithHelper(helperBin, privateFile, home, env, () => false);
            cleanup();
            if (state.cancelled) return { status: 'cancelled' };
            return r;
          }
          await sleep(600);
        }
        cleanup();
        if (state.cancelled) return { status: 'cancelled' };
        return { status: 'expired', message: '二维码已过期，请刷新后重新扫码' };
      } catch (err) {
        cleanup();
        return { status: 'error', message: friendlyError((err && err.message) || String(err)) };
      }
    })();

    return { qrFile, qrDataUrl, expiresIn: waitSec, state, result, cancel };
  } catch (err) {
    cleanup();
    throw err instanceof AppError ? err : new AppError('WX_LOGIN_FAILED', friendlyError(err && err.message));
  }
}

module.exports = {
  YYB_UA,
  resolveHelperBin,
  extractOauthCredentials,
  friendlyError,
  friendlyOauthHttpError,
  startBrowserQrLogin,
};
