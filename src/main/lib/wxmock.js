'use strict';

const crypto = require('node:crypto');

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

// ---- 各小游戏登录 / 账号 / 存档接口的本地假后端（只拦接口路径，不拦资源 CDN） ----
function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function nowSec() { return Math.floor(Date.now() / 1000); }
function rid() {
  const hex = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 32; i++) {
    if (i === 8 || i === 12 || i === 16 || i === 20) s += '-';
    s += i === 12 ? '4' : i === 16 ? 'a' : hex[Math.floor(Math.random() * 16)];
  }
  return s;
}

// 再玩亿关：JWT 需满足 payload 含数字字符串 uid、platform、token_version、exp
function makeZwygToken(uid, exp) {
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ uid: String(uid), platform: 'weixin', token_version: 1, exp })}.fnlocaloffline`;
}
function zwygState() {
  return {
    state_version: 1,
    coins: 8000,
    share_reward_claimed: false,
    channels_reward_claimed: false,
    recommend_reward_claimed: false,
    sidebar_reward_claimed: false,
    desktop_reward_claimed: false,
    follow_account_reward_claimed: false,
    feed_subscription_reward_claimed: false,
    passed_level: 0,
    unlocked_level: 10,
  };
}
function zwygEnvelope(data) {
  return { code: 'OK', message: 'ok', server_time: nowSec(), request_id: rid(), data };
}

// 快乐拼拼豆：seeg 网关要求外层 code === 1，data 内含 token/user_id/openid 与配置版本
function pdGameData(route, u) {
  if (/game\/login|noauth\/login/i.test(u)) {
    return {
      version: '1.0.12',
      token: 'fn_klppd_local_token',
      is_active: 1,
      user_id: 880001,
      openid: OPENID,
      avatar: '',
      nickname: '本地玩家',
      is_white_list: 1,
      add_time: 1700000000,
      update_time: nowSec(),
      is_new: 0,
      login_num: 8,
      login_day: 30,
    };
  }
  if (/loadArchive/i.test(u)) return { archives: {} };
  if (/saveArchive|batchEdit|inviter\//i.test(u)) return {};
  return {};
}

// 羊了个羊星球：响应字段 err_code=0，data 里 token/time/uid/open_id
function sheepLoginData() {
  return {
    token: 'fn_sheep_local_token',
    time: Date.now() + 7 * 86400000,
    uid: 98765432,
    open_id: OPENID,
    union_id: '',
    is_register: 0,
    created_at: 1700000000,
    nick_name: '本地玩家',
    avatar: '',
    channel: 0,
    free_ad: 0,
  };
}

// 羊了个羊：离线本地生成一关可消除的 GameMap（.map 文件前 21 字节为头，之后是 GameMap protobuf）
function pbVarint(n) {
  const out = [];
  let v = Math.max(0, Math.floor(Number(n) || 0));
  while (v > 127) { out.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
  out.push(v & 0x7f);
  return Buffer.from(out);
}
function pbInt(field, val) { return Buffer.concat([pbVarint((field << 3) | 0), pbVarint(val)]); }
function pbStr(field, str) {
  const b = Buffer.from(String(str), 'utf8');
  return Buffer.concat([pbVarint((field << 3) | 2), pbVarint(b.length), b]);
}
function pbMsg(field, buf) {
  return Buffer.concat([pbVarint((field << 3) | 2), pbVarint(buf.length), buf]);
}
function pbBytes(field, buf) { return pbMsg(field, buf); }

function pbReadFields(buf) {
  const out = [];
  let p = 0;
  const n = Buffer.isBuffer(buf) ? buf.length : 0;
  function readVarint() {
    let r = 0n, shift = 0n;
    while (p < n && shift <= 63n) {
      const b = buf[p++];
      r |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return Number(r);
      shift += 7n;
    }
    return 0;
  }
  while (p < n) {
    const tag = readVarint();
    const fn = tag >> 3, wt = tag & 7;
    if (!fn) break;
    if (wt === 0) out.push({ num: fn, wt, val: readVarint() });
    else if (wt === 2) {
      const len = readVarint();
      if (len < 0 || p + len > n) break;
      out.push({ num: fn, wt, val: buf.subarray(p, p + len) });
      p += len;
    } else if (wt === 5) {
      if (p + 4 > n) break;
      out.push({ num: fn, wt, val: buf.readUInt32LE(p) });
      p += 4;
    } else if (wt === 1) {
      if (p + 8 > n) break;
      out.push({ num: fn, wt, val: buf.subarray(p, p + 8) });
      p += 8;
    } else break;
  }
  return out;
}

// 拔了个罐（screw-puzzle）：logic_server 请求外层 LogicMsg.data 为 AES-192-CBC(PKCS7) 密文
// Key = 登录 token UTF8 前 24 字节（本地 mock JWT 恒为 'eyJhbGciOiJIUzI1NiIsInR5'），IV 固定 'hRvUT4MjyJ1mComp'
const BGC_AES_IV = Buffer.from('hRvUT4MjyJ1mComp', 'utf8');
const BGC_DEFAULT_KEY = 'eyJhbGciOiJIUzI1NiIsInR5';
function bgcAesKey(meta) {
  const headers = (meta && meta.headers) || {};
  let token = headers.token || headers.Token || headers.authorization || headers.Authorization || '';
  token = String(token || '').replace(/^Bearer\s+/i, '');
  if (!token || token.length < 24) token = BGC_DEFAULT_KEY;
  return Buffer.from(token, 'utf8').subarray(0, 24);
}
function bgcDecryptRequest(dataBuf, meta) {
  try {
    const decipher = crypto.createDecipheriv('aes-192-cbc', bgcAesKey(meta), BGC_AES_IV);
    const plain = Buffer.concat([decipher.update(dataBuf), decipher.final()]);
    return plain;
  } catch (e) {
    return null;
  }
}
function bgcLogicAck(innerBuf) {
  // LogicMsg_Ack { errorCode = 1 (Success=1), errorMsg = 2, data = 3 }
  const parts = [pbInt(1, 1), pbStr(2, 'ok')];
  if (innerBuf && innerBuf.length) parts.push(pbBytes(3, innerBuf));
  return Buffer.concat(parts);
}
function bgcDailyStage(stageId, mapId) {
  // protocol.StageData: stageId=1, stageStar=2, dailyPassedCount=3, designerId=4, designerType=5(Official=1),
  // isPassed=6, stageMd5=7, dailyChallengeCount=8, mapId=9
  return Buffer.concat([
    pbInt(1, stageId), pbInt(2, 0), pbInt(3, 0),
    pbStr(4, 'default'), pbInt(5, 1),
    pbStr(7, '00000000000000000000000000000000'),
    pbInt(8, 0), pbStr(9, String(mapId)),
  ]);
}

function bgcLogicResponse(opCode, plainBody, meta) {
  if (opCode === 30108) {
    // Client2Server.C2LS_UserBaseInfo -> Server2Client.LS2C_UserBaseInfo_Ack
    // ackCode=1 (Success), userInfo={uid, isNew, type, liteId, isAdUser}, characterData={nickname, isPassedGuideLevel, ...}
    const uid = '87654321';
    const avatar = 'https://cat-match-static.easygame2021.com/images/rank_icon_default.png';
    const userInfo = Buffer.concat([
      pbStr(1, uid), pbInt(2, 0), pbInt(3, 0), pbStr(4, ''), pbInt(5, 0),
    ]);
    const dailyStages = [1, 2, 3, 4].map((id) => bgcDailyStage(id, String(id)));
    const charData = Buffer.concat([
      pbStr(1, '本地玩家'), pbInt(2, 1), pbInt(3, 1), pbInt(4, 1),
      ...dailyStages.map((s) => pbMsg(5, s)),
      pbStr(6, avatar), pbStr(7, ''),
    ]);
    const inner = Buffer.concat([
      pbInt(1, 1), pbMsg(2, userInfo), pbMsg(3, charData), pbInt(6, 1),
    ]);
    return bgcLogicAck(inner);
  }
  if (opCode === 30171) {
    // C2LS_GetDailyStageInfo -> LS2C_GetDailyStageInfo_Ack { ackCode=1, dailyStages: [StageData] }
    const dailyStages = [1, 2, 3, 4].map((id) => bgcDailyStage(id, String(id)));
    return bgcLogicAck(Buffer.concat([pbInt(1, 1), ...dailyStages.map((s) => pbMsg(2, s))]));
  }
  if (opCode === 30109) {
    // C2LS_Start_Game -> LS2C_Start_Game_Ack { ackCode=1, gameToken, dailyChallengeCount, matchSeed, stageMd5 }
    return bgcLogicAck(Buffer.concat([
      pbInt(1, 1), pbStr(2, 'fn_bg_game_local_token'), pbInt(4, 1), pbInt(5, 20261227),
      pbStr(6, '00000000000000000000000000000000'),
    ]));
  }
  if (opCode === 30110) {
    // C2LS_End_Game -> LS2C_End_Game_Ack { ackCode=1, dailyPassedCount, totalPassedCount, dailyChallengeCount, stageData }
    const st = Buffer.concat([bgcDailyStage(1, '1'), pbInt(6, 1)]); // isPassed=1
    return bgcLogicAck(Buffer.concat([
      pbInt(1, 1), pbInt(2, 1), pbInt(3, 1), pbInt(4, 1), pbMsg(5, st),
    ]));
  }
  if (opCode === 30181) {
    // C2LS_SyncClientEventFlag -> LS2C_SyncClientEventFlag_Ack { ackCode = 1 (Success) }
    return bgcLogicAck(pbInt(1, 1));
  }
  if (opCode === 30202) {
    // C2LS_GetFriendCard -> LS2C_GetFriendCard_Ack { ackCode = 1, card = FriendCard }
    const uid = '87654321';
    const card = Buffer.concat([
      pbStr(1, uid), pbStr(2, '本地玩家'),
      pbStr(3, 'https://cat-match-static.easygame2021.com/images/rank_icon_default.png'),
      pbInt(4, 0), pbStr(5, ''), pbStr(6, ''), pbInt(7, 0), pbInt(8, 0), pbInt(10, 0),
    ]);
    return bgcLogicAck(Buffer.concat([pbInt(1, 1), pbMsg(2, card)]));
  }
  if (opCode === 1001) {
    // account_proto.Login -> LoginAck
    const expSec = nowSec() + 7 * 86400;
    const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' + Buffer.from(JSON.stringify({ uid: '87654321', exp: expSec })).toString('base64url') + '.local';
    const inner = Buffer.concat([
      pbStr(1, '87654321'), pbStr(2, token), pbInt(3, expSec), pbInt(4, 1),
      pbStr(5, 'https://cat-match-static.easygame2021.com/images/rank_icon_default.png'), pbStr(6, '本地玩家'),
    ]);
    return bgcLogicAck(inner);
  }
  // Server2Client 各 *_Ack 的 field 1 普遍为 code/ackCode 枚举（Fail=0, Success=1）
  return bgcLogicAck(pbInt(1, 1));
}
const SHEEP_LOCAL_MAP_MD5 = 'fnlocalmap0001';
function sheepLocalMapInfo() {
  return {
    map_md5: [SHEEP_LOCAL_MAP_MD5],
    map_seed: [11111, 22222, 33333, 44444], map_seed_2: 'fn_seed_12345', map_seed_expire_time: nowSec() + 86400,
    need_seed: 0, need_wx_encrypt: false, is_device_changed: 0, user_item: 0,
    match_data: [], sheep_out: 0, difficulty: 1, level_id: 1,
  };
}
function sheepLocalMapBin() {
  const types = [];
  for (let i = 1; i <= 6; i++) types.push([String(i), 2]); // 每种 2 组（6 块）
  const nodes = [];
  for (let idx = 0; idx < 36; idx++) {
    const col = 1 + (idx % 6);
    const row = 1 + Math.floor(idx / 6);
    const type = (Math.floor(idx / 3) % 6) + 1;
    const nodeBuf = Buffer.concat([
      pbStr(1, 'fn' + idx), pbInt(2, type), pbInt(3, col * 8), pbInt(4, row * 8),
      pbInt(5, 1), pbInt(6, 0), pbInt(7, 0), pbInt(8, 0),
    ]);
    nodes.push(pbMsg(1, nodeBuf)); // NodeList.list 第 1 字段
  }
  const nodeList = Buffer.concat(nodes);
  const parts = [pbInt(1, 8), pbInt(2, 10), pbInt(3, 1)];
  for (const [k, v] of types) {
    parts.push(pbMsg(4, Buffer.concat([pbStr(1, k), pbInt(2, v)]))); // blockTypeData
  }
  parts.push(pbMsg(5, Buffer.concat([pbStr(1, '1'), pbMsg(2, nodeList)]))); // levelData["1"]
  parts.push(pbInt(8, 0));
  return Buffer.concat([Buffer.alloc(21, 0), ...parts]);
}

// 我爱打砖块：登录返回 data 里的 userInfo/maps/level_map/config 会被直接赋给 window，
// maps / level_map 元素需要 35x30 的 content 颜色矩阵，缺了会在点击开始时抛错（表现为“点击没反应”）
function bricksUser() {
  return {
    id: 880001,
    uid: 880001,
    openid: OPENID,
    nickname: '本地玩家',
    highest_score: 0,
    current_level: 1,
    create_time: 1700000000,
  };
}
function bricksMapMatrix(levelIdx) {
  const palette = [[235, 87, 87], [242, 153, 74], [242, 201, 76], [111, 207, 151], [86, 204, 242], [155, 81, 224]];
  const rows = [];
  for (let r = 0; r < 35; r++) {
    const row = [];
    for (let c = 0; c < 30; c++) {
      const filled = r >= 4 && r <= 18 && c >= 3 && c <= 26 && (r + c + levelIdx) % 7 !== 0;
      row.push(filled ? palette[(Math.floor(r / 3) + levelIdx) % palette.length] : 0);
    }
    rows.push(row);
  }
  return rows;
}
function bricksMapList() {
  const maps = [];
  for (let i = 0; i < 30; i++) maps.push({ id: i + 1, content: bricksMapMatrix(i) });
  return maps;
}
function bricksLevelMap() {
  const list = [];
  for (let lv = 1; lv <= 30; lv++) list.push({ level: lv, content: bricksMapMatrix(lv) });
  return list;
}
function bricksLoginData() {
  return {
    data: bricksUser(),
    maps: bricksMapList(),
    level_map: bricksLevelMap(),
    config: { is_check: 0 },
  };
}

const GAME_API_RULES = [
  // 快乐拼拼豆（seeg 网关）
  { re: /^https?:\/\/gamesapi2\.aslk2018\.com\/v2\//i, res: (u) => json({ code: 1, msg: 'ok', data: pdGameData('', u), timestamp: nowSec() }) },
  // 我爱打砖块：code===0，登录返回 data/userInfo + maps + level_map + config；cookie 从 Set-Cookie 读
  { re: /^https?:\/\/wxapp\.sp888\.net\/bricks\/accounts\/login\b/i, res: () => ({
      ...json({ code: 0, msg: 'ok', ...bricksLoginData(), is_regist: 0 }),
      headers: { 'Set-Cookie': 'fn_bricks_local=1; Path=/; HttpOnly', 'X-Set-Cookie': 'fn_bricks_local=1; Path=/; HttpOnly' },
    }) },
  { re: /^https?:\/\/wxapp\.sp888\.net\/bricks\/game\/get_maps\b/i, res: () => json({ code: 0, msg: 'ok', data: bricksMapList() }) },
  { re: /^https?:\/\/wxapp\.sp888\.net\/bricks\/game\/(unlock_level|gameresult)\b/i, res: () => json({ code: 0, msg: 'ok', data: bricksUser(), config: { is_check: 0 }, is_new_record: false }) },
  { re: /^https?:\/\/wxapp\.sp888\.net\/bricks\//i, res: () => json({ code: 0, msg: 'ok', data: {} }) },
  // 羊了个羊：星球：登录接口精确给登录结构；其余 /sheep/ 接口默认业务成功
  { re: /^https?:\/\/cat-match\.easygame2021\.com\/sheep\/v1\/user\/login_wx\b/i, res: () => json({ err_code: 0, err_msg: 'ok', data: sheepLoginData() }) },
  { re: /^https?:\/\/cat-match\.easygame2021\.com\/sheep\//i, res: (u) => {
      const m = u.match(/\/sheep\/[^\s?]+/i);
      const path = m ? m[0].toLowerCase() : '';
      //  protobuf 二进制接口：空 protobuf 消息解码即为全默认值（code/ackCode=0 成功），不能回 JSON 字符串
      if (/logic_server\/v1|friend_server\/v1|skin\/ids|skin\/info_new|planet\/status|user_daily_status|activity\/status|mail\/mail_state_list|planet\/open_status|block\/get_block_slots|spaceship\/king_rank/.test(path)) {
        return { status: 200, type: 'application/octet-stream', body: Buffer.alloc(0) };
      }
      if (/\/health$/.test(path)) return json({ err_code: 0, err_msg: 'ok', data: 'ok' });
      if (/\/config\/server\/status$/.test(path)) return json({ err_code: 0, err_msg: 'ok', data: { status: 0, content: '' } });
      // 10017 = 服务端无特殊域名配置：DomainManager 收到后直接沿用当前默认域名并结束重试（configuration_absent）
      if (/get_host$/.test(path)) return json({ err_code: 10017, err_msg: 'no domain override', data: null });
      if (/open_activity$/.test(path)) return json({ err_code: 0, err_msg: 'ok', data: [] });
      if (/map_info_ex|game_start|map_info$|\/maps\?/.test(path)) return json({ err_code: 0, err_msg: 'ok', data: sheepLocalMapInfo() });
      if (/server_time$/.test(path)) return json({ err_code: 0, err_msg: 'ok', data: { utc_ms: Date.now(), server_time: nowSec() } });
      if (/data_version$/.test(path)) return json({ err_code: 0, err_msg: 'ok', data: '1' });
      if (/get_user_setting$/.test(path)) return json({ err_code: 0, err_msg: 'ok', data: { setup: 0 } });
      if (/join_game$/.test(path)) {
        return json({ err_code: 0, err_msg: 'ok', data: { back_flow_type: 0, back_flow_time: 0, back_flow_skin: 0, last_login_time: nowSec(), offline_day: 0, is_new: 0 } });
      }
      if (/user\/info|user\/profile|user\/detail|user\/get_info/.test(path)) {
        return json({ err_code: 0, err_msg: 'ok', data: Object.assign(sheepLoginData(), { uid: 98765432 }) });
      }
      return json({ err_code: 0, err_msg: 'ok', data: {} });
    } },
  { re: /^https?:\/\/shu\.easygame2021\.com\//i, res: () => json({ code: 0, data: { server_timestamp: Date.now(), sync_interval: 60, sync_batch_size: 50 } }) },
  // 再玩亿关（dishudong）：信封 code="OK"、server_time>0、request_id 非空；token 为 JWT
  { re: /^https?:\/\/satisminigame\.dishudong\.cc\/v1\/auth\/(login|refresh|wechat-session)\b/i, res: (u) => {
      const exp = nowSec() + 7 * 86400;
      const token = makeZwygToken('10001', exp);
      return json(zwygEnvelope({ token, refresh_token: token, uid: '10001', platform: 'weixin', token_expires_at: exp, open_id: OPENID, state: zwygState() }));
    } },
  { re: /^https?:\/\/satisminigame\.dishudong\.cc\/v1\/micro\/state\b/i, res: () => json(zwygEnvelope({ state: zwygState(), state_version: 1 })) },
  { re: /^https?:\/\/satisminigame\.dishudong\.cc\/v1\//i, res: () => json(zwygEnvelope({})) },
  { re: /^https?:\/\/data\.satisminigame\.dishudong\.cc\/v1\/analytics\/cumulative\b/i, res: () => json(zwygEnvelope({
      cumulative: {
        play_time: 0, level_time: 0, coin_ad_count: 0, skip_ad_count: 0, game_share_count: 0, menu_share_count: 0,
        updated_at: new Date().toISOString(),
      },
    })) },
  { re: /^https?:\/\/data\.satisminigame\.dishudong\.cc\//i, res: () => json(zwygEnvelope({})) },
  // 抓大鹅：/api/ 接口本地假后端（SuccessCode='0'；Login 回调用 JsonData 显式 string 强转读 data.uid/userid/sdkid，Int32.Parse 读 data.timestamp）
  { re: /^https?:\/\/(?:prod|dev)-zhuadae\.lanfeitech\.com\/api\/user\/auth\b/i, res: () => {
      const ts = nowSec();
      const token = 'fn_zde_local_token';
      return {
        ...json({
          code: 0, msg: 'ok', token,
          data: {
            uid: '88000188000188000188000188000188', userid: '880001', sdkid: '880001', id: 880001, userId: 880001,
            token, openid: OPENID, session_key: SESSION_KEY,
            timestamp: ts, ban_status: 0, is_old: 1, open_time: ts, reg: 1,
            nickname: '本地玩家', nickName: '本地玩家', avatar: '', avatar_url: '',
          },
        }),
        headers: { code: '0', token, authorization: token },
      };
    } },
  // 抓大鹅存档接口：<GetServerArchive>b__0 校验 code==0 后取 data.archives[0]，ToObject<Dictionary<string,string>> 交给回调；
  // 回调对 playerSelfArchive / playerPublicArchive 缺键视为“存档空”继续 LoadSaveCount（空对象避免触发空存档反序列化报错）
  { re: /^https?:\/\/(?:prod|dev)-zhuadae\.lanfeitech\.com\/api\/archive\/get\b/i, res: () => json({
      code: 0, msg: 'ok',
      data: { archives: [{}] },
    }) },
  { re: /^https?:\/\/(?:prod|dev)-zhuadae\.lanfeitech\.com\/api\/user\/get_info\b/i, res: () => json({
      code: 0, msg: 'ok',
      data: {
        uid: '88000188000188000188000188000188', userid: '880001', sdkid: '880001',
        ver: 1, goose_list: [], user_goods: [],
        nickname: '本地玩家', avatar: '', avatar_url: '',
        coin: 10000, coins: 10000, gold: 10000, diamond: 1000, level: 1, score: 0,
      },
    }) },
  { re: /^https?:\/\/(?:prod|dev)-zhuadae\.lanfeitech\.com\/api\/rank\/load_all_rank_info\b/i, res: () => json({
      code: 0, msg: 'ok',
      data: { list: [], rank_list: [], rankList: [], total: 0, self_rank: 0, selfRank: 0 },
    }) },
  { re: /^https?:\/\/(?:prod|dev)-zhuadae\.lanfeitech\.com\/api\//i, res: () => json({
      code: 0, msg: 'ok',
      data: {
        uid: 880001, userid: 880001, id: 880001, userId: 880001, openid: OPENID,
        token: 'fn_zde_local_token', nickname: '本地玩家', avatar: '', avatar_url: '',
        coin: 10000, coins: 10000, gold: 10000, diamond: 1000, level: 1, score: 0, list: [], items: [],
      },
    }) },
  { re: /^https?:\/\/receiver-kta\.lanfeitech\.com\/sync/i, res: () => json({ code: 0, data: {} }) },
  // 羊了个羊本地生成关卡地图文件（21 字节头 + GameMap protobuf，见 decodeBinGameMap）
  { re: /^https?:\/\/[^/]+\/maps\/fnlocalmap[^/]*\.map(?:[?#]|$)/i, res: () => ({ status: 200, type: 'application/octet-stream', body: sheepLocalMapBin() }) },
  // 拔了个罐：登录 / 用户接口（反汇编 NetManager.TryBuildLoginAck 确认读取 data.token / data.expireMs / data.user.{uid,avatar,nickname}）
  { re: /^https?:\/\/(?:game-account|beta-game-account)\.easygame2021\.com\/user\/(login|refresh_login)\b/i, res: (u, meta) => {
      let plat = 1;
      try { const req = JSON.parse((meta && meta.body ? meta.body.toString('utf8') : '{}')); if (Number.isInteger(req.platform) && req.platform > 0) plat = req.platform; } catch (e) { /* ignore */ }
      const expSec = nowSec() + 7 * 86400;
      const expMs = expSec * 1000;
      const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' + Buffer.from(JSON.stringify({ uid: '87654321', exp: expSec })).toString('base64url') + '.local';
      const user = {
        uid: '87654321', Uid: '87654321',
        openId: OPENID, OpenId: OPENID, openid: OPENID,
        avatar: 'https://cat-match-static.easygame2021.com/images/rank_icon_default.png', Avatar: 'https://cat-match-static.easygame2021.com/images/rank_icon_default.png',
        nickname: '本地玩家', NickName: '本地玩家', nickName: '本地玩家',
        isRegister: false, platform: plat, Platform: plat,
      };
      const core = {
        token: token, Token: token,
        expireMs: expMs, time: expSec, Time: expSec,
        uid: '87654321', avatar: user.avatar, nickname: user.nickname,
        user: user, User: user,
        platform: plat, Platform: plat,
        isRegister: false, IsNew: false, is_new: false,
        sessionKey: SESSION_KEY, SessionKey: SESSION_KEY,
      };
      return {
        status: 200,
        ...json({ err_code: 0, err_msg: 'ok', code: 0, data: core, Data: core }),
        headers: { token: token, Token: token, authorization: token },
      };
    } },
  // 拔了个罐账号服其它接口（如 /user/promoter_invite_code/get_bind_status）：客户端按 JSON 字典读取 err_code 键
  { re: /^https?:\/\/(?:game-account|beta-game-account)\.easygame2021\.com\/user\/promoter_invite_code\/get_bind_status\b/i, res: () => json({
      err_code: 0, err_msg: 'ok', code: 0,
      data: { status: '0', shareCode: '', code: '', bind_status: 0, invite_code: '', inviteCode: '', promoter_uid: '' },
    }) },
  { re: /^https?:\/\/(?:game-account|beta-game-account)\.easygame2021\.com\//i, res: () => json({
      err_code: 0, err_msg: 'ok', code: 0, msg: 'ok', data: {},
    }) },
  // 拔了个罐游戏服 protobuf 接口（screw-puzzle）：空 protobuf 字节解码为默认成功消息；text 型 CPS 返回空串
  { re: /^https?:\/\/[a-z-]*screw-puzzle[a-z-]*\.easygame2021\.com\/cps\b/i, res: () => ({ status: 200, type: 'text/plain; charset=utf-8', body: '' }) },
  { re: /^https?:\/\/[a-z-]*screw-puzzle[a-z-]*\.easygame2021\.com\/sheep\/v1\/server_time\b/i, res: () => {
      const ms = Date.now(), sec = Math.floor(ms / 1000);
      return json({ err_code: 0, err_msg: 'ok', utc_ms: ms, utc: sec, time: sec, data: { utc_ms: ms, utc: sec, time: sec, server_time: sec } });
    } },
  // logic_server/v1 请求外层为 account_proto.LogicMsg{ bytes data = 1 }（AES-192-CBC 加密的 3字节头+protobuf）
  // 响应外层为 LogicMsg_Ack{ errorCode = 1 (Success=1), errorMsg = 2, data = 3 (内层响应 protobuf 原文) }
  { re: /^https?:\/\/[a-z-]*screw-puzzle[a-z-]*\.easygame2021\.com\/sheep\/v1\/game\/logic_server\/v1\b/i, res: (u, meta) => {
      const body = meta && meta.body ? Buffer.from(meta.body) : Buffer.alloc(0);
      const outerFields = pbReadFields(body);
      const dataField = outerFields.find((f) => f.num === 1 && f.wt === 2);
      let opCode = 0, plainBody = Buffer.alloc(0);
      if (dataField) {
        const plain = bgcDecryptRequest(dataField.val, meta);
        if (plain && plain.length >= 3) {
          opCode = (plain[1] << 8) | plain[2];
          plainBody = plain.subarray(3);
        }
      }
      return { status: 200, type: 'application/x-protobuf', body: bgcLogicResponse(opCode, plainBody, meta), headers: {} };
    } },
  { re: /^https?:\/\/[a-z-]*screw-puzzle[a-z-]*\.easygame2021\.com\/sheep\//i, res: () => ({ status: 200, type: 'application/octet-stream', body: Buffer.alloc(0) }) },
  { re: /^https?:\/\/[a-z.-]*easygame2021\.com\/cps\/list\b/i, res: () => ({ status: 200, type: 'text/plain; charset=utf-8', body: '' }) },
];

// 与 RULES 中的游戏接口部分一致的路径级拦截判断（供 shim.js 与 launcher 兜底使用）
const GAME_API_INTERCEPT_RES = [
  /^https?:\/\/gamesapi2\.aslk2018\.com\/v2\//i,
  /^https?:\/\/wxapp\.sp888\.net\/bricks\//i,
  /^https?:\/\/cat-match\.easygame2021\.com\/sheep\//i,
  /^https?:\/\/shu\.easygame2021\.com\//i,
  /^https?:\/\/satisminigame\.dishudong\.cc\/v1\//i,
  /^https?:\/\/data\.satisminigame\.dishudong\.cc\//i,
  /^https?:\/\/prod-zhuadae\.lanfeitech\.com\/api\//i,
  /^https?:\/\/receiver-kta\.lanfeitech\.com\/sync/i,
  /^https?:\/\/(?:beta-)?game-account\.easygame2021\.com\/user\//i,
  /^https?:\/\/[a-z-]*screw-puzzle[a-z-]*\.easygame2021\.com\/(?:sheep\/|cps\b)/i,
  /^https?:\/\/[^/]+\/maps\/fnlocalmap[^/]*\.map/i,
];

function shouldMockGameUrl(rawUrl) {
  const url = String(rawUrl || '');
  for (const re of GAME_API_INTERCEPT_RES) { if (re.test(url)) return true; }
  return false;
}

function mockFor(rawUrl, meta) {
  const url = String(rawUrl || '');
  for (const r of GAME_API_RULES) {
    let hit = false;
    try { hit = r.re.test(url); } catch { hit = false; }
    if (hit) {
      try {
        const res = r.res(url, meta || {});
        return { headers: {}, ...res };
      } catch { return FALLBACK; }
    }
  }
  for (const r of RULES) {
    let hit = false;
    try { hit = r.re.test(url); } catch { hit = false; }
    if (hit) {
      try { return r.res(url); } catch { return FALLBACK; }
    }
  }
  return FALLBACK;
}

module.exports = { mockFor, shouldMockGameUrl };
