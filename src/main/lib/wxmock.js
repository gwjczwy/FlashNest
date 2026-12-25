'use strict';

// 本地“假后端”：小游戏加载 / 启动阶段发出的上报、统计、登录、配置类外网请求，
// 由本地服务立即按规则应答，不依赖外网，也不会把加载流程卡在等待响应上。
// 返回结构尽量贴近对应接口的真实返回（例如数据上报接口真实返回体就是纯文本 success）。

function json(obj) {
  return { status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify(obj) };
}

// 本地玩家标识：替代真实微信登录换取的 openid
const OPENID = 'oFlashNestLocalPlayer0001';
const SESSION_KEY = 'flashnest_session';
// 个别 Laya 游戏会把服务端下发的 session_key 做字母表反转（a<->z）后存储，
// 这里按其客户端解码规则生成对应的 sk 字段，避免登录回调解析报错
function atbashLetters(str) {
  return String(str || '').replace(/[a-z]/gi, (ch) => {
    const upper = ch === ch.toUpperCase();
    const code = 219 - ch.toLowerCase().charCodeAt(0);
    const out = String.fromCharCode(code);
    return upper ? out.toUpperCase() : out;
  });
}

const RULES = [
  // 腾讯数据上报 SDK（@dn-sdk/minigame）：日志上报真实返回纯文本 success
  { re: /^https?:\/\/api\.datanexus\.qq\.com\/data-nexus-trace\/log/i, res: () => ({ status: 200, type: 'text/plain; charset=utf-8', body: 'success' }) },
  { re: /^https?:\/\/api\.datanexus\.qq\.com\//i, res: () => json({ code: 0, message: 'ok', msg: 'ok', data: {} }) },
  // Unity 统计配置
  { re: /^https?:\/\/cdp\.cloud\.unity\.cn\//i, res: () => json({ code: 0, msg: 'ok', data: {} }) },
  // 引力引擎 / 微信 code2Session 登录
  { re: /^https?:\/\/api\.gravity-engine\.com\/.*code2session/i, res: () => json({ code: 0, msg: 'ok', data: { openid: OPENID, unionid: OPENID, session_key: 'flashnest_session', access_token: 'flashnest_token' } }) },
  { re: /^https?:\/\/api\.gravity-engine\.com\//i, res: () => json({ code: 0, msg: 'ok', data: {} }) },
  // 飞羊（挪车车达人等）：用登录 code 换 openid / 服务端周数据
  { re: /^https?:\/\/api\.flysheep\.com\/api\/expro\/getopenid/i, res: () => json({ code: 0, errCode: 0, msg: 'ok', success: true, openid: OPENID, unionid: OPENID, data: { openid: OPENID, unionid: OPENID } }) },
  { re: /^https?:\/\/api\.flysheep\.com\//i, res: () => json({ code: 0, errCode: 0, msg: 'ok', success: true, data: {} }) },
  // 实丰 SF SDK（小兵要战斗等）：开关配置、openid、时间、存档、活动接口；按各接口真实结构返回，避免 SDK 迭代空数据或反复重试
  { re: /^https?:\/\/[^/]*sfplay\.net(?::\d+)?\/getPlatformInfo4\b/i, res: () => json({ code: 0, msg: 'ok', data: [] }) },
  // 统计服 app.sfplay.net:8010 的 getOpenId 直接把 data 当字符串（data.startsWith）；游戏服 yuema.* 用的是 data.openid
  { re: /^https?:\/\/[^/]*sfplay\.net(?::\d+)?\/getOpenId\b/i, res: (u) => (/\/\/app\./.test(u)
      ? json({ code: 0, errCode: 0, msg: 'ok', openid: OPENID, unionid: OPENID, data: OPENID })
      : json({ code: 0, errCode: 0, msg: 'ok', openid: OPENID, unionid: OPENID, data: { openid: OPENID, unionid: OPENID } })) },
  { re: /^https?:\/\/[^/]*sfplay\.net(?::\d+)?\/getTime\b/i, res: () => json({ code: 0, data: Math.floor(Date.now() / 1000) }) },
  { re: /^https?:\/\/[^/]*sfplay\.net(?::\d+)?\/isholiday\b/i, res: () => json({ code: 0, holiday: 0, type: { week: 1 } }) },
  { re: /^https?:\/\/[^/]*sfplay\.net(?::\d+)?\/(?:login|loginData)\b/i, res: () => json({ code: 0, msg: 'ok', data: 'flashnest_token', token: 'flashnest_token' }) },
  { re: /^https?:\/\/[^/]*sfplay\.net(?::\d+)?\//i, res: () => json({ code: 0, errCode: 0, msg: 'ok', message: 'ok', success: true, data: {} }) },
  // 微信云开发 HTTP 访问服务（云函数，如 getOpenID）：离线时直接按本地玩家返回，不依赖外网
  { re: /^https?:\/\/[^/]+\.tencentscf\.com\/.*getopenid/i, res: () => json({
      code: 0, errCode: 0, errcode: 0, errMsg: 'ok', msg: 'ok', success: true,
      openid: OPENID, unionid: OPENID, session_key: SESSION_KEY, sk: atbashLetters(SESSION_KEY),
      data: { openid: OPENID, unionid: OPENID, session_key: SESSION_KEY, sk: atbashLetters(SESSION_KEY), code: 0 },
      result: { openid: OPENID, unionid: OPENID },
    }) },
  { re: /^https?:\/\/[^/]+\.tencentscf\.com\//i, res: () => json({ code: 0, errCode: 0, errcode: 0, errMsg: 'ok', msg: 'ok', success: true, data: {}, result: {} }) },
];

const FALLBACK = { status: 200, type: 'application/json; charset=utf-8', body: '{"code":0,"errCode":0,"errMsg":"ok","msg":"ok","success":true,"data":{}}' };

function mockFor(rawUrl) {
  const url = String(rawUrl || '');
  for (const r of RULES) {
    let hit = false;
    try { hit = r.re.test(url); } catch { hit = false; }
    if (hit) {
      try { return r.res(url); } catch { return FALLBACK; }
    }
  }
  return FALLBACK;
}

module.exports = { mockFor };
