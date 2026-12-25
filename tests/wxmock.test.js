'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mockFor } = require('../src/main/lib/wxmock');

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
