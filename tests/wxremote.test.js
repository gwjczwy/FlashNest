'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wxremote = require('../src/main/lib/wxremote');

const FAKE_BIN = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2).filter((a) => a !== '--json');
const mode = process.env.FLASHNEST_TEST_WX_MODE || 'logged_out';
const cmd = args[0];
const out = (obj) => process.stdout.write(JSON.stringify(obj));
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
try { fs.appendFileSync(process.env.FLASHNEST_TEST_WX_LOG || '/dev/null', JSON.stringify(args) + '\\n'); } catch {}
if (cmd === 'account-status') {
  if (mode === 'logged_in') return out({ ok: true, data: { account: { nick_name: '测试号', state: 'active' }, warnings: [] } });
  if (mode === 'stale') return out({ ok: true, data: { account: { nick_name: '测试号', state: 'stale' }, warnings: ['登录已过期，请重新扫码登录'] } });
  return out({ ok: true, data: { account: null, warnings: [] } });
}
if (cmd === 'login' && args[1] === 'get-qr') {
  const file = opt('--qr-out');
  if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from('89504e47', 'hex')); }
  return out({ ok: true, data: { session: 'sess-123', qr_url: 'https://example/qr', qr_image: file || null, expires_in: 180 } });
}
if (cmd === 'login' && args[1] === 'check-qr') {
  return out({ ok: true, data: { status: 'confirmed', nick_name: '小明', openid: 'openid-1' } });
}
if (cmd === 'download') {
  if (mode === 'not_logged_in') {
    out({ ok: false, error: { code: 'not_logged_in', message: '尚未登录' } });
    process.exit(4);
  }
  const appid = args[1];
  const outRoot = opt('-o');
  const dir = path.join(outRoot, 'original_wxapkg', appid, 'wxapkg');
  fs.mkdirSync(dir, { recursive: true });
  const main = path.join(dir, '__WITHOUT_MULTI_PLUGINCODE__.wxapkg');
  const sub = path.join(dir, 'sub_1.wxapkg');
  fs.writeFileSync(main, 'main');
  fs.writeFileSync(sub, 'sub');
  return out({
    ok: true,
    data: {
      out_dir: dir,
      version: 42,
      packages: [
        { saved_path: sub, module: 'sub', error: '' },
        { saved_path: main, module: '', error: '' },
        { saved_path: '', module: 'bad', error: 'boom' },
      ],
    },
  });
}
out({ ok: false, error: { code: 'unknown', message: 'unexpected command' } });
`;

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wxremote-test-'));
  const bin = path.join(base, 'wx-dump');
  fs.writeFileSync(bin, FAKE_BIN, { mode: 0o755 });
  const logFile = path.join(base, 'calls.log');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const env = {
    bin,
    dataDir,
    logFile,
  };
  const withMode = async (mode, fn) => {
    const prevMode = process.env.FLASHNEST_TEST_WX_MODE;
    const prevLog = process.env.FLASHNEST_TEST_WX_LOG;
    process.env.FLASHNEST_TEST_WX_MODE = mode;
    process.env.FLASHNEST_TEST_WX_LOG = logFile;
    try { return await fn(); } finally {
      if (prevMode === undefined) delete process.env.FLASHNEST_TEST_WX_MODE; else process.env.FLASHNEST_TEST_WX_MODE = prevMode;
      if (prevLog === undefined) delete process.env.FLASHNEST_TEST_WX_LOG; else process.env.FLASHNEST_TEST_WX_LOG = prevLog;
    }
  };
  return { base, bin, dataDir, logFile, withMode };
}

test('resolveWxDumpBin 优先使用显式配置/环境变量', () => {
  const ctx = setup();
  try {
    const prev = process.env.FLASHNEST_WXDUMP_BIN;
    process.env.FLASHNEST_WXDUMP_BIN = ctx.bin;
    try {
      assert.equal(wxremote.resolveWxDumpBin(), ctx.bin);
      assert.equal(wxremote.isAvailable(), true);
    } finally {
      if (prev === undefined) delete process.env.FLASHNEST_WXDUMP_BIN; else process.env.FLASHNEST_WXDUMP_BIN = prev;
    }
    assert.equal(wxremote.resolveWxDumpBin({ bin: path.join(ctx.base, 'missing') }), '');
  } finally {
    fs.rmSync(ctx.base, { recursive: true, force: true });
  }
});

test('accountStatus 区分离线/在线/过期账号', async () => {
  const ctx = setup();
  try {
    const loggedOut = await ctx.withMode('logged_out', () => wxremote.accountStatus({ bin: ctx.bin, dataDir: ctx.dataDir }));
    assert.equal(loggedOut.loggedIn, false);
    const loggedIn = await ctx.withMode('logged_in', () => wxremote.accountStatus({ bin: ctx.bin, dataDir: ctx.dataDir }));
    assert.equal(loggedIn.loggedIn, true);
    assert.equal(loggedIn.account.nick_name, '测试号');
    const stale = await ctx.withMode('stale', () => wxremote.accountStatus({ bin: ctx.bin, dataDir: ctx.dataDir }));
    assert.equal(stale.loggedIn, false);
    assert.equal(stale.stale, true);
  } finally {
    fs.rmSync(ctx.base, { recursive: true, force: true });
  }
});

test('beginLogin 生成二维码并返回 session 与 dataUrl；checkLogin 轮询带 --wait', async () => {
  const ctx = setup();
  try {
    const qr = await ctx.withMode('logged_out', () => wxremote.beginLogin({ bin: ctx.bin, dataDir: ctx.dataDir }));
    assert.equal(qr.session, 'sess-123');
    assert.equal(qr.expiresIn, 180);
    assert.match(qr.qrDataUrl, /^data:image\/(png|jpeg|gif);base64,/);
    assert.ok(fs.readdirSync(path.join(ctx.dataDir, 'wx-dump')).some((n) => /^login-qr-\d+\.png$/.test(n)));

    const status = await ctx.withMode('logged_out', () => wxremote.checkLogin('sess-123', { bin: ctx.bin, dataDir: ctx.dataDir, wait: 2 }));
    assert.equal(status.status, 'confirmed');
    assert.equal(status.nickName, '小明');
    const calls = fs.readFileSync(ctx.logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const check = calls.find((c) => c[0] === 'login' && c[1] === 'check-qr');
    assert.ok(check.includes('--wait'));
    assert.equal(check[check.indexOf('--wait') + 1], '2');
  } finally {
    fs.rmSync(ctx.base, { recursive: true, force: true });
  }
});

test('downloadPackages 收集下载好的 wxapkg 并主包优先排序；未登录映射 WX_LOGIN_REQUIRED', async () => {
  const ctx = setup();
  try {
    const appid = 'wx22b85c4a9758efd1';
    const outRoot = path.join(ctx.base, 'dl');
    const dl = await ctx.withMode('logged_in', () => wxremote.downloadPackages(appid, { bin: ctx.bin, dataDir: ctx.dataDir, outDir: outRoot }));
    assert.equal(dl.version, 42);
    assert.equal(dl.files.length, 2);
    assert.equal(path.basename(dl.files[0]), '__WITHOUT_MULTI_PLUGINCODE__.wxapkg');
    assert.ok(fs.existsSync(dl.files[1]));

    await assert.rejects(
      () => ctx.withMode('not_logged_in', () => wxremote.downloadPackages(appid, { bin: ctx.bin, dataDir: ctx.dataDir, outDir: outRoot })),
      (err) => err.code === 'WX_LOGIN_REQUIRED',
    );
  } finally {
    fs.rmSync(ctx.base, { recursive: true, force: true });
  }
});
