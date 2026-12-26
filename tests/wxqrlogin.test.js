'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const wxqrlogin = require('../src/main/lib/wxqrlogin');

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function makeFakeHelper(dir) {
  const file = path.join(dir, 'fake-helper.js');
  fs.writeFileSync(file, `#!/usr/bin/env node
const fs = require('node:fs');
const mode = process.argv[2];
if (mode === 'device') {
  process.stdout.write(JSON.stringify({ ready: true, guid: 'a'.repeat(32), qimei36: 'b'.repeat(36) }) + '\\n');
  setInterval(() => {}, 10000);
} else if (mode === 'finalize') {
  const payload = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
  if (payload.userInfo.accessToken === 'bad-token') {
    process.stdout.write(JSON.stringify({ ok: false, error: 'the service rejected the login (ret -107)' }) + '\\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ stage: 'oauth-check-login', ok: true, details: {} }) + '\\n');
  process.stdout.write(JSON.stringify({ stage: 'account-saved', ok: true, details: { openid: payload.userInfo.openId, nick_name: '测试昵称' } }) + '\\n');
  process.exit(0);
} else {
  process.exit(2);
}
`, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return file;
}

function makeFakeElectron(opts = {}) {
  const sessions = [];
  const windows = [];
  const electron = {
    session: {
      fromPartition(partition) {
        const store = new Map();
        const state = { destroyed: false, handler: null, filter: null, cookies: store };
        const ses = {
          state,
          setUserAgent() {},
          webRequest: {
            onBeforeRequest(filter, cb) {
              state.filter = filter;
              state.handler = cb || null;
            },
          },
          cookies: {
            async get(q) {
              const all = [...store.values()];
              if (q && q.name) return all.filter((c) => c.name === q.name);
              return all;
            },
            async set(c) {
              store.set(c.name, { ...c, domain: c.domain || '.qq.com' });
              return {};
            },
          },
          async fetch() {
            return { ok: true, arrayBuffer: async () => new Uint8Array(PNG_1PX).buffer };
          },
          async clearStorageData() {},
          async clearCache() {},
        };
        state.ses = ses;
        sessions.push(state);
        return ses;
      },
    },
    BrowserWindow: class FakeWindow {
      constructor() {
        this.destroyed = false;
        windows.push(this);
        this.webContents = {
          setUserAgent() {},
          on() {},
          executeJavaScript: async (code) => {
            if (code.includes('wx-qr-frame')) {
              const sesState = this.sessionState;
              if (sesState && sesState.handler) {
                sesState.handler({ url: 'https://open.weixin.qq.com/connect/qrcode/xyz123' }, (v) => v);
              }
              // 模拟用户在 0.4 秒后完成扫码，浏览器收到 OAuth 回调 Cookie
              setTimeout(() => {
                if (sesState) {
                  sesState.cookies.set('accesstoken', { name: 'accesstoken', value: opts.badToken ? 'bad-token' : 'tok123', domain: '.qq.com', path: '/' });
                  sesState.cookies.set('openid', { name: 'openid', value: 'openid-abc', domain: '.qq.com', path: '/' });
                }
              }, 400);
            }
            return true;
          },
        };
        this.loadURL = async (url) => {
          const st = this.sessionState;
          if (st && String(url).includes('pc.yyb.qq.com')) {
            st.cookies.set('yybClient-id', { name: 'yybClient-id', value: 'cid-123', domain: '.qq.com', path: '/' });
          }
        };
        this.isDestroyed = () => this.destroyed;
        this.destroy = () => { this.destroyed = true; };
        // 绑定当前 partition 的 session 状态方便测试触发回调
        const last = sessions[sessions.length - 1];
        this.sessionState = last || null;
      }
    },
  };
  return { electron, sessions, windows };
}

test('extractOauthCredentials requires accesstoken and openid and maps cookie jar', () => {
  assert.equal(wxqrlogin.extractOauthCredentials([{ name: 'openid', value: 'x', domain: '.qq.com' }]), null);
  const payload = wxqrlogin.extractOauthCredentials([
    { name: 'accesstoken', value: 'A', domain: '.qq.com', path: '/', expirationDate: 999, secure: true },
    { name: 'openid', value: 'OID', domain: '.qq.com' },
    { name: 'refreshtoken', value: 'R', domain: 'yybadaccess.3g.qq.com' },
    { name: 'other', value: 'Z', domain: 'example.com' },
  ]);
  assert.equal(payload.source, 'new standalone browser QR authorization');
  assert.equal(payload.userInfo.accessToken, 'A');
  assert.equal(payload.userInfo.openId, 'OID');
  assert.equal(payload.userInfo.refreshToken, 'R');
  assert.equal(payload.cookies.length, 4);
});

test('startBrowserQrLogin completes browser QR flow and saves via Rust finalizer', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxqrlogin-'));
  const helperBin = makeFakeHelper(dir);
  assert.equal(wxqrlogin.resolveHelperBin({ helperBin }), helperBin);

  const { electron, sessions, windows } = makeFakeElectron();
  const handle = await wxqrlogin.startBrowserQrLogin({ dataDir: dir, helperBin, electron });
  t.after(() => handle.cancel());
  assert.ok(handle.qrDataUrl.startsWith('data:image/png;base64,'));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].cookies.get('guid').value, 'a'.repeat(32));
  assert.equal(sessions[0].cookies.get('qimei36').value, 'b'.repeat(36));

  const outcome = await handle.result;
  assert.deepEqual(outcome, { status: 'confirmed', nickName: '测试昵称', openid: 'openid-abc' });
  assert.equal(windows[0].isDestroyed(), true);
  const privFiles = fs.readdirSync(path.join(dir, 'wx-dump')).filter((f) => f.startsWith('login-private-'));
  assert.equal(privFiles.length, 1);
});

test('startBrowserQrLogin surfaces finalizer error and supports cancel cleanup', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxqrlogin-'));
  const helperBin = makeFakeHelper(dir);

  const bad = makeFakeElectron({ badToken: true });
  const h1 = await wxqrlogin.startBrowserQrLogin({ dataDir: dir, helperBin, electron: bad.electron });
  const r1 = await h1.result;
  assert.equal(r1.status, 'error');
  assert.match(r1.message, /403|107|换票|拦截|失败/);

  const c = makeFakeElectron();
  const h2 = await wxqrlogin.startBrowserQrLogin({ dataDir: dir, helperBin, electron: c.electron, waitSec: 60 });
  h2.cancel();
  const r2 = await h2.result;
  assert.equal(r2.status, 'cancelled');
  assert.equal(c.windows[0].isDestroyed(), true);
  t.after(() => { h2.cancel(); });
});
