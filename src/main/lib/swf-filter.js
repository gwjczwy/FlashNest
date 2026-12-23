'use strict';

/**
 * 4399 等站点用来检测 Flash 插件 / 防盗链的占位 SWF（如 /jss/objtest.swf），
 * 以及体积明显不可能是可玩小游戏的填充文件，嗅探、保存和自动打开时都要忽略。
 */
function isNoiseSwfUrl(url) {
  let p = '';
  try {
    p = new URL(String(url || '')).pathname.toLowerCase();
  } catch {
    return false;
  }
  if (/(?:^|\/)jss\//.test(p)) return true;
  if (/(?:^|\/)(?:objtest|detect|flashcheck|checkflash|playercheck)\w*\.swf$/.test(p)) return true;
  // 4399 页面用来做点击统计 / 画幅辅助的极小 SWF（如 /flash/cell.swf，550x12），不是游戏本体
  if (/(?:^|\/)cell\.swf$/.test(p)) return true;
  // 4399 评论区/页面组件用的小图标 SWF（如 /comment/img/up.swf），随评论 iframe 一起出现，不是游戏本体
  if (/(?:^|\/)comment\//.test(p)) return true;
  return false;
}

function isNoiseSwf(url, size) {
  if (isNoiseSwfUrl(url)) return true;
  const n = Number(size) || 0;
  return n > 0 && n < 900;
}

function isNoiseSavedGame(game) {
  if (!game) return false;
  const urls = [game.swfUrl, game.source && game.source.swfUrl, game.source && game.source.finalSwfUrl];
  if (urls.some((u) => u && isNoiseSwfUrl(u))) return true;
  const size = Number(game.size) || 0;
  if (size > 0 && size < 900) return true;
  const w = Number(game.width) || 0;
  const h = Number(game.height) || 0;
  if (w > 0 && w < 60) return true;
  if (h > 0 && h < 60) return true;
  return false;
}

module.exports = { isNoiseSwfUrl, isNoiseSwf, isNoiseSavedGame };
