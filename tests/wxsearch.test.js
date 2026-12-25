'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wxsearch = require('../src/main/lib/wxsearch');

const SAMPLE_URL = 'https://game.weixin.qq.com/cgi-bin/h5/static/purecenter/detail.html?embed_tab=1'
  + '&appid=wx7c8d593b2c3a7703&uin=MjU0NDcxMjA%3D&key=' + 'ab'.repeat(64)
  + '&pass_ticket=MV%2FlIAYX8cyuPDVb5hU9WEgCGx4KWERHiJ5E27SuAmC%3D%3D&auth_session_id=B56AlggBEAEa';

function makeCacheFile(root, profile, name, content, mtimeMs) {
  const dir = path.join(root, 'web', 'profiles', profile, 'Cache', 'Cache_Data');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  if (mtimeMs) fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
}

test('parseAuthFromText 能从微信 webview 缓存里提取会话参数', () => {
  const auth = wxsearch.parseAuthFromText('\u0000binary...' + SAMPLE_URL + '\u0000tail');
  assert.ok(auth);
  assert.equal(auth.uin, 'MjU0NDcxMjA=');
  assert.equal(auth.key, 'ab'.repeat(64));
  assert.equal(auth.pass_ticket, 'MV/lIAYX8cyuPDVb5hU9WEgCGx4KWERHiJ5E27SuAmC==');
  assert.equal(auth.auth_session_id, 'B56AlggBEAEa');
  // 缺少 key / pass_ticket 时不识别
  assert.equal(wxsearch.parseAuthFromText('https://x/y?uin=abc&key=short&pass_ticket=x'), null);
  assert.equal(wxsearch.parseAuthFromText('https://x/y?uin=abc&pass_ticket=zzzzzzzzzzzz'), null);
});

test('findAuthCandidates 按时间从新到旧扫描本机微信缓存', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-wxauth-'));
  try {
    // 模拟 macOS 目录结构
    const radium = path.join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data', 'Documents', 'app_data', 'radium');
    const now = Date.now();
    makeCacheFile(radium, 'webview_d84a', 'new_0', Buffer.concat([Buffer.from('junk'), Buffer.from(SAMPLE_URL.replace('B56AlggBEAEa', 'NEWSESSION')), Buffer.alloc(1024, 0x20)]), now - 1000);
    const older = SAMPLE_URL.replace('ab'.repeat(64), 'cd'.repeat(64)).replace('B56AlggBEAEa', 'OLDSESSION');
    makeCacheFile(radium, 'multitab_d84a', 'old_0', Buffer.concat([Buffer.from(older), Buffer.alloc(1024, 0x20)]), now - 3600 * 1000);
    // 太老的文件会被忽略
    makeCacheFile(radium, 'webview_d84a', 'ancient_0', Buffer.concat([Buffer.from(SAMPLE_URL.replace('ab'.repeat(64), 'ef'.repeat(64))), Buffer.alloc(1024, 0x20)]), now - 40 * 24 * 3600 * 1000);
    const list = wxsearch.findAuthCandidates({ platform: 'darwin', homeDir: home, env: {}, maxAgeMs: 30 * 24 * 3600 * 1000 });
    assert.ok(list.length >= 2);
    assert.equal(list[0].auth_session_id, 'NEWSESSION');
    assert.ok(list.some((c) => c.auth_session_id === 'OLDSESSION'));
    assert.ok(!list.some((c) => c.key === 'ef'.repeat(64)));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('buildSearchBody 使用微信游戏中心搜索参数（小游戏 search_type=2）', () => {
  const body = wxsearch.buildSearchBody('跳一跳');
  assert.deepEqual(body, { search_key: '跳一跳', parent_id: 0, search_ctx: '', limit: 15, search_type: 2 });
  const body2 = wxsearch.buildSearchBody('羊', { limit: 99, searchType: 1 });
  assert.equal(body2.limit, 30);
  assert.equal(body2.search_type, 1);
});

test('parseSearchPayload 解析微信小游戏结果（名称/图标/简介/分类）', () => {
  const payload = {
    errcode: 0,
    errmsg: 'ok',
    data: {
      block_list: [
        {
          tpl_id: 7,
          wxag_list: {
            game_list: [
              {
                app_info: {
                  base: {
                    appid: 'wx141bfb9b73c970a9',
                    appname: '羊了个羊：星球',
                    icon_url: 'https://mmbiz.qpic.cn/a.png',
                    game_type_main_name: '休闲',
                    game_type_sub_name: '消除',
                  },
                  detail: { brief_intro: '通关率仅有百分之0.01，快来挑战！~', tag_list: [] },
                },
              },
              {
                app_info: {
                  base: { appid: 'wx141bfb9b73c970a9', appname: '重复项' },
                },
              },
              {
                app_info: {
                  base: { appid: 'not-an-appid', appname: '坏数据' },
                },
              },
            ],
          },
        },
      ],
    },
  };
  const parsed = wxsearch.parseSearchPayload(payload);
  assert.equal(parsed.errcode, 0);
  assert.equal(parsed.games.length, 1);
  const g = parsed.games[0];
  assert.equal(g.appid, 'wx141bfb9b73c970a9');
  assert.equal(g.name, '羊了个羊：星球');
  assert.equal(g.desc, '通关率仅有百分之0.01，快来挑战！~');
  assert.equal(g.icon, 'https://mmbiz.qpic.cn/a.png');
  assert.deepEqual(g.tags, ['休闲', '消除']);
  // 错误响应
  const bad = wxsearch.parseSearchPayload({ errcode: 40001, errmsg: 'invalid credential' });
  assert.equal(bad.errcode, 40001);
  assert.equal(bad.games.length, 0);
});

test('searchGames 直接携带本机微信会话参数请求官方接口', async () => {
  const calls = [];
  const http = {
    request: async (url, opts) => {
      calls.push({ url, opts });
      return {
        status: 200,
        buffer: Buffer.from(JSON.stringify({
          errcode: 0,
          data: {
            block_list: [{
              wxag_list: {
                game_list: [{
                  app_info: {
                    base: { appid: 'wx7c8d593b2c3a7703', appname: '跳一跳', icon_url: '', game_type_main_name: '休闲' },
                    detail: { brief_intro: '经典跳跃' },
                  },
                }],
              },
            }],
          },
        })),
      };
    },
  };
  const res = await wxsearch.searchGames('跳一跳', {
    http,
    authCandidates: [{ uin: 'u1', key: 'a'.repeat(64), pass_ticket: 'p1', auth_session_id: 's1' }],
    noThrottle: true,
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/cgi-bin\/gamecenterpcwap\/getpcverticalsearch\?uin=u1&key=/);
  assert.match(calls[0].url, /pass_ticket=p1/);
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(res.source, 'wechat');
  assert.equal(res.total, 1);
  assert.equal(res.results[0].name, '跳一跳');
  assert.equal(res.results[0].downloadable, true);
});

test('searchGames 会话过期时自动换下一个候选会话', async () => {
  const calls = [];
  const http = {
    request: async (url, opts) => {
      calls.push({ url, opts });
      const payload = calls.length === 2
        ? {
          errcode: 0,
          data: {
            block_list: [{
              wxag_list: {
                game_list: [{
                  app_info: {
                    base: { appid: 'wx7c8d593b2c3a7703', appname: '跳一跳', icon_url: '', game_type_main_name: '休闲' },
                    detail: { brief_intro: '经典跳跃' },
                  },
                }],
              },
            }],
          },
        }
        : { errcode: 40001, errmsg: 'invalid credential' };
      return { status: 200, buffer: Buffer.from(JSON.stringify(payload)) };
    },
  };
  const authCandidates = [
    { uin: 'u1', key: 'a'.repeat(64), pass_ticket: 'p1', auth_session_id: '' },
    { uin: 'u2', key: 'b'.repeat(64), pass_ticket: 'p2', auth_session_id: 's2' },
  ];
  const res = await wxsearch.searchGames('跳一跳', { http, authCandidates, noThrottle: true });
  assert.equal(res.source, 'wechat');
  assert.equal(res.total, 1);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/cgi-bin\/gamecenterpcwap\/getpcverticalsearch\?uin=u1&key=/);
  assert.match(calls[1].url, /uin=u2&key=/);
  assert.equal(calls[0].opts.method, 'POST');
  const sent = JSON.parse(calls[0].opts.body);
  assert.equal(sent.search_key, '跳一跳');
  assert.equal(sent.search_type, 2);
  assert.equal(sent.parent_id, 0);
});

test('searchGames 没有可用会话时给出明确错误', async () => {
  const http = { request: async () => ({ status: 200, buffer: Buffer.from('{"errcode":40001,"errmsg":"invalid credential"}') }) };
  await assert.rejects(
    () => wxsearch.searchGames('跳一跳', {
      http,
      authCandidates: [{ uin: 'u', key: 'a'.repeat(64), pass_ticket: 'p', auth_session_id: '' }],
      noThrottle: true,
    }),
    (err) => err.code === 'WX_AUTH_REQUIRED',
  );
  await assert.rejects(
    () => wxsearch.searchGames('跳一跳', { http, authCandidates: [], noThrottle: true }),
    (err) => err.code === 'WX_AUTH_REQUIRED',
  );
});

test('buildLaunchUrl 使用游戏中心启动协议并校验 appid', () => {
  assert.equal(wxsearch.buildLaunchUrl('wx7c8d593b2c3a7703'), 'WechatGameCenter://launch?appid=wx7c8d593b2c3a7703&orientation=0');
  assert.equal(wxsearch.buildLaunchUrl('wx7c8d593b2c3a7703', 1), 'WechatGameCenter://launch?appid=wx7c8d593b2c3a7703&orientation=1');
  assert.equal(wxsearch.buildLaunchUrl('wx7c8d593b2c3a7703', 'portrait'), 'WechatGameCenter://launch?appid=wx7c8d593b2c3a7703&orientation=0');
  assert.throws(() => wxsearch.buildLaunchUrl('not-appid'), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => wxsearch.buildLaunchUrl('wx7c8d593b2c3a7703&x=1'), (e) => e.code === 'INVALID_INPUT');
});
