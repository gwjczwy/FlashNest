'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  decodeHtml,
  decodeEntities,
  cleanSiteTitle,
  extractTitle,
  extractCategory,
  extractCover,
  extractSwfCandidates,
  extractFrames,
  extractDimensions,
  resolveUrl,
} = require('../src/main/lib/parse/html');

test('decodeHtml 能正确解码 GBK / GB2312 字节', () => {
  // "森林冰火人" 的 GBK 编码
  const gbk = Buffer.from([0xc9, 0xad, 0xc1, 0xd6, 0xb1, 0xf9, 0xbb, 0xf0, 0xc8, 0xcb]);
  assert.equal(decodeHtml(gbk), '森林冰火人');
  const withMeta = Buffer.concat([Buffer.from('<meta charset="gb2312"><title>'), gbk, Buffer.from('</title>')]);
  assert.equal(decodeHtml(withMeta, 'text/html'), '<meta charset="gb2312"><title>森林冰火人</title>');
  assert.equal(decodeHtml(Buffer.from('<title>小游戏</title>', 'utf8')), '<title>小游戏</title>');
});

test('decodeEntities 处理命名与数字实体', () => {
  assert.equal(decodeEntities('a &amp; b &lt;c&gt; &#x4e2d;&#25991; &nbsp;'), 'a & b <c> 中文  ');
});

test('cleanSiteTitle 去掉站点后缀，只保留游戏名', () => {
  assert.equal(cleanSiteTitle('邪恶夜晚4小游戏,在线玩,4399小游戏'), '邪恶夜晚4');
  assert.equal(cleanSiteTitle('森林冰火人,森林冰火人游戏在线玩_7k7k冒险游戏_7k7k小游戏'), '森林冰火人');
  assert.equal(cleanSiteTitle('双刃战士无敌版 - 4399小游戏'), '双刃战士无敌版');
  assert.equal(cleanSiteTitle(''), '');
});

test('extractTitle 从 title 标签或 og:title 取标题', () => {
  const html = '<html><head><title>邪恶夜晚4小游戏,在线玩,4399小游戏</title><meta property="og:title" content="邪恶夜晚4"></head></html>';
  assert.equal(extractTitle(html), '邪恶夜晚4');
  const onlyOg = '<html><head><meta name="og:title" content="钢铁蜘蛛侠,钢铁蜘蛛侠小游戏"></head></html>';
  assert.equal(extractTitle(onlyOg), '钢铁蜘蛛侠');
});

test('extractCategory 根据 keywords 归类，认不出时返回其他', () => {
  assert.equal(extractCategory('<meta name="keywords" content="森林冰火人,冒险小游戏,双人小游戏">'), '冒险');
  assert.equal(extractCategory('<meta name="description" content="一款好玩的益智解谜游戏">'), '益智');
  assert.equal(extractCategory('<meta name="keywords" content="flash,在线玩">'), '其他');
});

test('extractSwfCandidates 从 embed / object / param / 内联脚本里找出 SWF 地址', () => {
  const html = `
    <embed src="/swf/game_a.swf" width="640" height="480">
    <object data="https://cdn.example.com/games/b.swf"><param name="movie" value="c.swf"></object>
    <script>var _strGamePath = "/upload/play.swf"; var abs = "https://s8.4399.com/4399swf/upload/true_game.swf";</script>
    <embed src="https://cdn.example.com/games/a.swf#frag">`;
  const list = extractSwfCandidates(html, 'https://www.example.com/play/123.htm');
  assert.ok(list.includes('https://www.example.com/swf/game_a.swf'));
  assert.ok(list.includes('https://cdn.example.com/games/b.swf'));
  assert.ok(list.includes('https://www.example.com/play/c.swf'));
  assert.ok(list.includes('https://s8.4399.com/4399swf/upload/true_game.swf'));
  assert.equal(new Set(list).size, list.length, '候选列表应去重');
  assert.ok(!list.some((u) => u.includes('game_a.swf#')), '锚点片段不应影响去重');
});

test('extractCover / resolveUrl 解析相对与协议相对地址', () => {
  const html = '<meta property="og:image" content="//img.example.com/cover.jpg"><meta name="keywords" content="冒险">';
  assert.equal(extractCover(html, 'https://www.example.com/flash/1.htm'), 'https://img.example.com/cover.jpg');
  assert.equal(resolveUrl('game.swf', 'https://www.example.com/a/b.htm'), 'https://www.example.com/a/game.swf');
  assert.equal(resolveUrl('javascript:void(0)', 'https://www.example.com/'), '');
  assert.equal(resolveUrl('//cdn.example.com/x.swf', 'https://www.example.com/'), 'https://cdn.example.com/x.swf');
});

test('extractFrames 与 extractDimensions 读取 iframe 和页面宽高变量', () => {
  const html = '<iframe src="/iframe/play.htm"></iframe><iframe src="https://other.example.com/frame.html"></iframe>';
  assert.deepEqual(extractFrames(html, 'https://www.example.com/game/1.htm'), [
    'https://www.example.com/iframe/play.htm',
    'https://other.example.com/frame.html',
  ]);
  assert.deepEqual(extractDimensions('var _w = 640; var _h = 480;'), { width: 640, height: 480 });
  assert.deepEqual(extractDimensions('var _w = "960"; var _h = "540";'), { width: 960, height: 540 });
  assert.deepEqual(extractDimensions('nothing here'), { width: 0, height: 0 });
});

test('extractGuide 解析 4399 游戏页的操作指南、如何开始、游戏目标', () => {
  const { extractGuide } = require('../src/main/lib/parse/html');
  const html = `
    <b class="guide">操作指南 (本游戏合适16岁以上用户)</b>
    <div class="cf" id="GameKey">
      <ul><li><SPAN class=ico_c_mouseleft></SPAN>射击</li><li><SPAN class=ico_c_wasd></SPAN>人物方向</li></ul>
    </div>
    <div class="content">键盘W A S D控制人物移动，鼠标射击。</div>
    <b class="guide">如何开始</b>
    <div class="content">游戏加载完成后，点击 NEW GAME 即可开始。</div>
    <b class="guide">游戏目标</b>
    <div class="content">消灭所有怪兽。</div>`;
  const guide = extractGuide(html);
  assert.ok(guide && guide.sections.length === 3);
  assert.equal(guide.sections[0].title, '操作指南');
  assert.deepEqual(guide.sections[0].rows[0], { keys: ['鼠标左键'], text: '射击' });
  assert.deepEqual(guide.sections[0].rows[1], { keys: ['W A S D'], text: '人物方向' });
  assert.equal(guide.sections[1].title, '如何开始');
  assert.equal(guide.sections[1].rows[0].text, '游戏加载完成后，点击 NEW GAME 即可开始。');
  assert.equal(guide.sections[2].title, '游戏目标');
});

test('extractGuide 解析 7k7k 游戏页的玩法说明与按键组合', () => {
  const { extractGuide } = require('../src/main/lib/parse/html');
  const html = `
    <div class="play_wanfa_c">
      <p class="game_wanfa_p1">1.操作说明</p>
      <p class="game_wanfa_p2"><span class='flash_icon_box'><i data-text="p1" class="flash_icon1 fil_key_p1"></i></span>
      <span class='flash_icon_box'><i data-text="wasd" class="flash_icon1 fil_key_wasd"></i></span>水女孩移动</p>
      <p class="game_wanfa_p1">2.如何开始</p>
      <p class="game_wanfa_p2">点击 play 即可开始。</p>
    </div>`;
  const guide = extractGuide(html);
  assert.ok(guide && guide.sections.length === 2);
  assert.equal(guide.sections[0].title, '操作说明');
  assert.deepEqual(guide.sections[0].rows[0], { keys: ['P1', 'W A S D'], text: '水女孩移动' });
  assert.equal(guide.sections[1].title, '如何开始');
  assert.equal(guide.sections[1].rows[0].text, '点击 play 即可开始。');
  assert.equal(extractGuide('<html><body><h1>没有说明</h1></body></html>'), null);
});
