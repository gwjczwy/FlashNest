'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mockFor, shouldMockGameUrl } = require('../src/main/lib/wxmock');

test('SF SDK（sfplay.net）假后端按接口返回正确结构', () => {
  const platform = mockFor('https://yuema.sfplay.net:9090/getPlatformInfo4');
  assert.equal(platform.status, 200);
  assert.deepEqual(JSON.parse(platform.body).data, []);

  // 统计服 app.* 的 getOpenId 需要 data 为字符串（SDK 调用 data.startsWith）
  const stat = JSON.parse(mockFor('https://app.sfplay.net:8010/getOpenId').body);
  assert.equal(typeof stat.data, 'string');
  assert.equal(stat.code, 0);

  // 游戏服 yuema.* 用 data.openid
  const game = JSON.parse(mockFor('https://yuema.sfplay.net:8050/getOpenId').body);
  assert.equal(typeof game.data, 'object');
  assert.ok(game.data.openid);

  const time = JSON.parse(mockFor('http://app.sfplay.net:8010/getTime').body);
  assert.equal(typeof time.data, 'number');

  const login = JSON.parse(mockFor('https://app.sfplay.net:8010/login').body);
  assert.equal(login.code, 0);

  const other = JSON.parse(mockFor('https://app.sfplay.net:8010/anythingElse').body);
  assert.equal(other.success, true);
  assert.equal(other.code, 0);
});

test('未知域名走通用兜底 JSON', () => {
  const res = mockFor('https://unknown.example.com/api/ping');
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.code, 0);
  assert.equal(body.success, true);
});

test('羊了个羊星球假登录：err_code=0、token/uid 齐全，静态配置 CDN 不被拦截', () => {
  const r = mockFor('https://cat-match.easygame2021.com/sheep/v1/user/login_wx');
  const body = JSON.parse(r.body);
  assert.equal(body.err_code, 0);
  assert.equal(typeof body.data.token, 'string');
  assert.ok(body.data.uid > 0);
  assert.ok(body.data.open_id);
  assert.equal(shouldMockGameUrl('https://cat-match.easygame2021.com/sheep/v1/user/login_wx'), true);
  assert.equal(shouldMockGameUrl('https://cat-match-static.easygame2021.com/baseconfig.json'), false);
  assert.equal(shouldMockGameUrl('https://cat-match.easygame2021.com/assets/baseconfig.json'), false);
});

test('快乐拼拼豆假登录与存档：外层 code=1，gmcfg 配置 CDN 走真实网络', () => {
  const login = JSON.parse(mockFor('https://gamesapi2.aslk2018.com/v2/game/login', { method: 'POST', body: Buffer.from('{}') }).body);
  assert.equal(login.code, 1);
  assert.equal(login.data.version, '1.0.12');
  assert.ok(login.data.token && login.data.user_id && login.data.openid);
  const save = JSON.parse(mockFor('https://gamesapi2.aslk2018.com/v2/saveArchive', { method: 'POST' }).body);
  assert.equal(save.code, 1);
  assert.equal(shouldMockGameUrl('https://gmcfg.aslk2018.com/gm_conf/wx_klppd/1.0.12_json.json'), false);
});

test('我爱打砖块假登录：返回地图矩阵、关卡表和 Cookie，避免点击开局崩掉', () => {
  const r = mockFor('https://wxapp.sp888.net/bricks/accounts/login?v=21', { method: 'POST' });
  assert.ok(r.headers && r.headers['X-Set-Cookie']);
  const body = JSON.parse(r.body);
  assert.equal(body.code, 0);
  assert.equal(body.data.id, 880001);
  assert.equal(body.config.is_check, 0);
  assert.ok(Array.isArray(body.maps) && body.maps.length >= 5);
  assert.equal(body.maps[0].content.length, 35);
  assert.equal(body.maps[0].content[0].length, 30);
  assert.ok(Array.isArray(body.level_map) && body.level_map.length >= 10);
  const maps = JSON.parse(mockFor('https://wxapp.sp888.net/bricks/game/get_maps?v=21').body);
  assert.equal(maps.code, 0);
  assert.ok(Array.isArray(maps.data) && maps.data.length >= 5);
});

test('再玩亿关假登录：信封/JWT/snapshot 严格校验全通过', () => {
  const r = mockFor('https://satisminigame.dishudong.cc/v1/auth/login', { method: 'POST' });
  const body = JSON.parse(r.body);
  assert.equal(body.code, 'OK');
  assert.ok(Number.isInteger(body.server_time) && body.server_time > 0);
  assert.ok(typeof body.request_id === 'string' && body.request_id.length > 0);
  const d = body.data;
  const parts = d.token.split('.');
  assert.equal(parts.length, 3);
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.match(payload.uid, /^[1-9][0-9]*$/);
  assert.equal(payload.platform, 'weixin');
  assert.ok(Number.isInteger(payload.token_version) && payload.token_version > 0);
  assert.equal(d.uid, payload.uid);
  assert.equal(d.platform, 'weixin');
  assert.equal(d.token_expires_at, payload.exp);
  assert.ok(payload.exp > Math.floor(Date.now() / 1000));
  const s = d.state;
  assert.ok(s.state_version > 0 && s.coins >= 0);
  assert.equal(typeof s.share_reward_claimed, 'boolean');
  assert.equal(typeof s.channels_reward_claimed, 'boolean');
  assert.ok(Number.isInteger(s.passed_level) && s.passed_level >= 0);
  assert.ok(Number.isInteger(s.unlocked_level) && s.unlocked_level >= 10 && s.unlocked_level % 10 === 0 && s.unlocked_level >= s.passed_level);
});

test('抓大鹅与拔了个罐假后端：登录返回带自定义响应头与基础字段', () => {
  const zde = mockFor('https://prod-zhuadae.lanfeitech.com/api/user/auth', { method: 'POST' });
  assert.ok(zde.headers.authorization);
  assert.equal(zde.headers.code, '0');
  const zb = JSON.parse(zde.body);
  assert.equal(zb.code, 0);
  assert.ok(zb.token && zb.data.uid && zb.data.token && zb.data.openid);
  assert.equal(typeof zb.data.uid, 'string');
  assert.equal(typeof zb.data.userid, 'string');
  assert.equal(typeof zb.data.sdkid, 'string');
  assert.ok(Number.isInteger(zb.data.timestamp) && zb.data.timestamp > 0);
  assert.equal('sign' in zde.headers, false);
  const zarch = JSON.parse(mockFor('https://prod-zhuadae.lanfeitech.com/api/archive/get', { method: 'POST' }).body);
  assert.equal(zarch.code, 0);
  assert.ok(Array.isArray(zarch.data.archives) && zarch.data.archives.length >= 1);
  const zinfo = JSON.parse(mockFor('https://prod-zhuadae.lanfeitech.com/api/user/get_info', { method: 'POST' }).body);
  assert.equal(zinfo.code, 0);
  assert.ok(Array.isArray(zinfo.data.goose_list) && Array.isArray(zinfo.data.user_goods));
  assert.equal(shouldMockGameUrl('https://prod-zhuadae.lanfeitech.com/api/user/auth'), true);
  assert.equal(shouldMockGameUrl('https://prod-zhuadae.lanfeitech.com/res/config.json'), false);

  const bg = JSON.parse(mockFor('https://game-account.easygame2021.com/user/login', { method: 'POST' }).body);
  assert.equal(bg.err_code, 0);
  assert.ok(bg.data.token && bg.data.uid);
});

test('羊了个羊健康检查/校时/开关服与再玩亿关累计统计结构', () => {
  const base = 'https://cat-match.easygame2021.com';
  assert.equal(JSON.parse(mockFor(base + '/sheep/v1/health').body).data, 'ok');
  assert.equal(JSON.parse(mockFor(base + '/sheep/config/server/status').body).data.status, 0);
  assert.ok(JSON.parse(mockFor(base + '/sheep/v1/server_time').body).data.utc_ms > 0);
  assert.equal(JSON.parse(mockFor(base + '/sheep/v1/data_version').body).err_code, 0);
  assert.equal(JSON.parse(mockFor(base + '/sheep/v1/game/open_activity').body).data.length, 0);
  assert.equal(JSON.parse(mockFor(base + '/sheep/v1/game/get_host').body).err_code, 10017);
  const pb = mockFor(base + '/sheep/v1/game/skin/ids');
  assert.ok(Buffer.isBuffer(pb.body) && pb.body.length === 0);
  const cum = JSON.parse(mockFor('https://data.satisminigame.dishudong.cc/v1/analytics/cumulative').body);
  assert.equal(cum.code, 'OK');
  assert.ok(Number.isSafeInteger(cum.data.cumulative.play_time));
  assert.ok(typeof cum.data.cumulative.updated_at === 'string');
});

test('拔了个罐 logic_server：AES-192-CBC 请求解密与 LogicMsg_Ack 响应结构', () => {
  const crypto = require('node:crypto');
  const vi = (n) => { const a = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; a.push(b); } while (n); return Buffer.from(a); };
  const fldBytes = (num, b) => Buffer.concat([vi((num << 3) | 2), vi(b.length), b]);
  const encLogic = (op, body = Buffer.alloc(0)) => {
    const p = Buffer.concat([Buffer.from([0, (op >> 8) & 255, op & 255]), body]);
    const c = crypto.createCipheriv('aes-192-cbc', Buffer.from('eyJhbGciOiJIUzI1NiIsInR5'), Buffer.from('hRvUT4MjyJ1mComp'));
    return fldBytes(1, Buffer.concat([c.update(p), c.final()]));
  };
  const url = 'https://screw-puzzle.easygame2021.com/sheep/v1/game/logic_server/v1';
  const u = mockFor(url, { body: encLogic(30108, fldBytes(4, Buffer.from('oFlashNestLocalPlayer0001'))) });
  assert.equal(u.status, 200);
  assert.equal(u.type, 'application/x-protobuf');
  // 外层 LogicMsg_Ack: field1 errorCode=1, field3 内层数据以 0x08 0x01 (ackCode=1) 开头
  assert.ok(u.body[0] === 0x08 && u.body[1] === 0x01);
  assert.ok(Buffer.from(u.body).includes(Buffer.from([0x1a])));
  const u30181 = mockFor(url, { body: encLogic(30181, Buffer.from([0x08, 0x80, 0x02])) });
  assert.equal(Buffer.from(u30181.body).toString('hex'), '080112026f6b1a020801');
  const u30202 = mockFor(url, { body: encLogic(30202) });
  assert.ok(u30202.body.length > 20 && u30202.body[0] === 0x08 && u30202.body[1] === 0x01);

  const bs = JSON.parse(mockFor('https://game-account.easygame2021.com/user/promoter_invite_code/get_bind_status', { method: 'POST' }).body);
  assert.equal(bs.err_code, 0);
  assert.equal(typeof bs.data.shareCode, 'string');
});

test('拔了个罐关卡列表与开局/结算 Ack：dailyStages、gameToken 非空、End_Game 回传 StageData', () => {
  const crypto = require('node:crypto');
  const vi = (n) => { const a = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; a.push(b); } while (n); return Buffer.from(a); };
  const fldBytes = (num, b) => Buffer.concat([vi((num << 3) | 2), vi(b.length), b]);
  const encLogic = (op, body = Buffer.alloc(0)) => {
    const p = Buffer.concat([Buffer.from([0, (op >> 8) & 255, op & 255]), body]);
    const c = crypto.createCipheriv('aes-192-cbc', Buffer.from('eyJhbGciOiJIUzI1NiIsInR5'), Buffer.from('hRvUT4MjyJ1mComp'));
    return fldBytes(1, Buffer.concat([c.update(p), c.final()]));
  };
  const fields = (buf) => {
    const out = []; let p = 0;
    const rv = () => { let r = 0n, s = 0n; while (p < buf.length) { const b = buf[p++]; r |= BigInt(b & 127) << s; if (!(b & 128)) break; s += 7n; } return Number(r); };
    while (p < buf.length) {
      const tag = rv(), wt = tag & 7;
      if (wt === 0) out.push({ n: tag >> 3, v: rv() });
      else if (wt === 2) { const l = rv(); out.push({ n: tag >> 3, b: buf.subarray(p, p + l) }); p += l; }
      else throw new Error('unexpected wire type ' + wt);
    }
    return out;
  };
  const ackInner = (op, reqBody) => {
    const res = mockFor('https://screw-puzzle.easygame2021.com/sheep/v1/game/logic_server/v1', { body: encLogic(op, reqBody) });
    const outer = fields(Buffer.from(res.body));
    assert.equal(outer[0].n, 1); assert.equal(outer[0].v, 1); // errorCode = Success(1)
    const inner = fields(outer.find((f) => f.n === 3).b);
    assert.equal(inner[0].n, 1); assert.equal(inner[0].v, 1); // ackCode = Success(1)
    return inner;
  };
  const info = ackInner(30171);
  const stages = info.filter((f) => f.n === 2).map((f) => fields(f.b));
  assert.equal(stages.length, 4);
  assert.equal(stages[0].find((f) => f.n === 9).b.toString(), '1'); // mapId = 本地内置 Official_1
  const start = ackInner(30109, fldBytes(2, Buffer.from('1')));
  assert.ok(start.find((f) => f.n === 2).b.toString().length > 8); // gameToken 非空
  const end = ackInner(30110);
  assert.equal(end.find((f) => f.n === 2).v, 1); // dailyPassedCount
  assert.ok(fields(end.find((f) => f.n === 5).b).some((f) => f.n === 6 && f.v === 1)); // stageData.isPassed
});
