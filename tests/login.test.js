'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isSiteCookie, serializeCookie, toCookieDetails, cookieUrl } = require('../src/main/lib/login');

test('isSiteCookie 只保留小游戏站点与统一登录域的 Cookie', () => {
  assert.equal(isSiteCookie({ name: 'Pauth', domain: '.4399.com' }), true);
  assert.equal(isSiteCookie({ name: 'VUSERID', domain: '.7k7k.com' }), true);
  assert.equal(isSiteCookie({ name: 'login', domain: 'ptlogin.3304399.net' }), true);
  assert.equal(isSiteCookie({ name: 'BAIDUID', domain: '.baidu.com' }), false);
  assert.equal(isSiteCookie({ domain: '.4399.com' }), false);
  assert.equal(isSiteCookie(null), false);
});

test('toCookieDetails 长期保留登录 Cookie 并保留属性', () => {
  const now = 1_700_000_000;
  const raw = serializeCookie({
    name: 'Pauth', value: 'secret', domain: '.4399.com', path: '/', secure: true, httpOnly: false,
    sameSite: 'lax', session: true, hostOnly: false,
  });
  assert.equal(raw.expirationDate, null);
  const d = toCookieDetails(raw, now);
  assert.equal(d.url, 'https://4399.com/');
  assert.equal(d.domain, '.4399.com');
  assert.equal(d.expirationDate, now + 365 * 24 * 3600);
  assert.equal(d.sameSite, 'lax');
  assert.equal(d.secure, true);
  assert.equal(d.value, 'secret');
});

test('toCookieDetails 保留更晚的原过期时间，host-only 不写 domain', () => {
  const now = 1_700_000_000;
  const far = now + 800 * 24 * 3600;
  const d = toCookieDetails({
    name: 'Puser', value: 'u1', domain: 'www.4399.com', path: '/flash', hostOnly: true, secure: false,
    sameSite: 'no_restriction', expirationDate: far,
  }, now);
  assert.equal(d.url, 'http://www.4399.com/flash');
  assert.equal(d.expirationDate, far);
  assert.equal('domain' in d, false);
  assert.equal(d.sameSite, 'unspecified');
  assert.equal(toCookieDetails({ name: 'x', value: '1', domain: 'example.com' }, now), null);
  assert.equal(cookieUrl({ domain: '.7k7k.com', path: '/a', secure: true }), 'https://7k7k.com/a');
});
