'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { renderGuideHtml } = require('../src/main/lib/guide');

test('renderGuideHtml 渲染操作指南区块并转义内容', () => {
  const html = renderGuideHtml({
    title: '邪恶夜晚<script>alert(1)</script>',
    category: '射击',
    source: { siteName: '4399小游戏' },
    guide: {
      sections: [
        { title: '操作指南', rows: [{ keys: ['W A S D'], text: '人物方向' }, { keys: ['鼠标左键'], text: '射击' }] },
        { title: '游戏目标', rows: [{ keys: [], text: '消灭所有<怪兽>' }] },
      ],
    },
  });
  assert.ok(html.includes('<kbd>W A S D</kbd>'));
  assert.ok(html.includes('人物方向'));
  assert.ok(html.includes('4399小游戏'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('消灭所有&lt;怪兽&gt;'));
  assert.ok(html.includes("window.close()"));
});

test('renderGuideHtml 没有说明时展示空状态', () => {
  const html = renderGuideHtml({ title: '本地游戏', category: '其他', source: {} });
  assert.ok(html.includes('这个游戏没有附带文字说明'));
  assert.ok(!html.includes('<section class="card">\n    <h2>undefined'));
});
