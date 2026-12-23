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

test('guideDrawerAssets 渲染游戏窗口右侧伸缩框，无说明时返回空', () => {
  const { guideDrawerAssets } = require('../src/main/lib/guide');
  const html = guideDrawerAssets({
    title: '邪恶夜晚4',
    guide: { sections: [{ title: '操作指南', rows: [{ keys: ['W A S D'], text: '移动' }, { keys: [], text: '躲开<怪物>' }] }] },
  });
  assert.ok(html.includes('id="fn-guide-tab"'));
  assert.ok(html.includes('id="fn-guide-panel"'));
  assert.ok(html.includes('<kbd>W A S D</kbd>'));
  assert.ok(html.includes('躲开&lt;怪物&gt;'));
  assert.ok(html.includes('fn-guide-open'));
  assert.ok(html.includes('pointerdown'), '指南标签应支持拖动');
  assert.ok(html.includes('localStorage'), '拖动后的位置应记住');
  assert.ok(html.includes('on-left'), '拖到左边应自动吸附');
  assert.equal(guideDrawerAssets({ title: '无说明' }), '');
  assert.equal(guideDrawerAssets({ guide: { sections: [{ title: '操作指南', rows: [] }] } }), '');
});
