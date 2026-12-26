/*
 * 方向键 / WASD 虚拟摇杆核心（无 DOM 依赖，浏览器与 Node 测试共用）
 *
 * 设计原则（大道至简，避免“抢键 / 错乱”）：
 *   1. 方向键一旦用于摇杆，就把键盘事件吞掉（preventDefault + stopImmediatePropagation），
 *      不再同时透传给游戏自带的键盘监听 —— 否则单方向时两套方向一致看不出来，一按斜向
 *      键盘方向和触摸方向各走各的，就会互相抢键、方向错乱。
 *   2. 每一次方向变化（含进入斜向、斜向退单方向）都「抬起旧触点 -> 在屏幕中心重新落指 ->
 *      沿目标方向直线拖动到终点」，绝不把手指从上一个方向点硬拽到下一个方向点，
 *      避免按位移增量计算移动的游戏收到横向/反向的瞬时大跳变。
 *   3. 斜向严格按 1/√2 归一化，使斜向模长与直向一致；对向键同时按住时视为停止并抬手。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeyJoy = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KEY_BITS = {
    ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8,
    w: 1, s: 2, a: 4, d: 8,
    W: 1, S: 2, A: 4, D: 8,
  };

  function directionVector(mask) {
    let dx = (mask & 8 ? 1 : 0) - (mask & 4 ? 1 : 0);
    let dy = (mask & 2 ? 1 : 0) - (mask & 1 ? 1 : 0);
    if (dx && dy) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
    return { dx, dy };
  }

  /** 由掩码算出屏幕中心锚点与目标触点；对向键相消时 dx=dy=0。 */
  function computePoint(mask, width, height) {
    const w = Math.max(1, Math.round(Number(width) || 0));
    const h = Math.max(1, Math.round(Number(height) || 0));
    const radius = Math.max(36, Math.round(Math.min(w, h) * 0.14));
    const { dx, dy } = directionVector(mask);
    const ox = Math.round(w * 0.5);
    const oy = Math.round(h * 0.5);
    return {
      ox, oy,
      tx: Math.round(ox + dx * radius),
      ty: Math.round(oy + dy * radius),
      zero: dx === 0 && dy === 0,
    };
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
  }

  /**
   * 创建一个摇杆状态机。
   * options.emit(phase, x, y)：phase 为 'start' | 'move' | 'end'。
   * options.getSize() 返回 { w, h }。
   */
  function createJoystick(options) {
    const opts = options || {};
    const emit = typeof opts.emit === 'function' ? opts.emit : () => {};
    const getSize = typeof opts.getSize === 'function'
      ? opts.getSize
      : () => ({ w: (opts.target && opts.target.innerWidth) || 800, h: (opts.target && opts.target.innerHeight) || 600 });

    let mask = 0;
    let active = false;
    let lastX = 0;
    let lastY = 0;

    function lift() {
      if (active) {
        active = false;
        emit('end', lastX, lastY);
      }
    }

    function apply(nextMask) {
      if (nextMask === mask) return;
      mask = nextMask;
      if (!mask) {
        lift();
        return;
      }
      const size = getSize() || {};
      const p = computePoint(mask, size.w, size.h);
      if (p.zero) { lift(); return; } // 上下或左右同时按住：原地停住并抬手，避免把触点拉回中心产生误点
      // 方向切换：完整重开一次干净手势，保证 touchStart 锚点永远是中心点
      lift();
      emit('start', p.ox, p.oy);
      emit('move', Math.round(p.ox + (p.tx - p.ox) * 0.5), Math.round(p.oy + (p.ty - p.oy) * 0.5));
      emit('move', p.tx, p.ty);
      lastX = p.tx;
      lastY = p.ty;
      active = true;
    }

    function keyDown(e) {
      if (!e || e.ctrlKey || e.metaKey || e.altKey) return false;
      if (isEditableTarget(e.target)) return false;
      const bit = KEY_BITS[e.key] || 0;
      if (!bit) return false;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      else if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (e.repeat || (mask & bit)) return true;
      apply(mask | bit);
      return true;
    }

    function keyUp(e) {
      if (!e || e.ctrlKey || e.metaKey || e.altKey) return false;
      const bit = KEY_BITS[e.key] || 0;
      if (!bit) return false;
      if (isEditableTarget(e.target)) return false;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      else if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (!(mask & bit)) return true;
      apply(mask & ~bit);
      return true;
    }

    function reset() {
      apply(0);
    }

    function bind(target) {
      const w = target || opts.target;
      if (!w || typeof w.addEventListener !== 'function') return () => {};
      const kd = (e) => keyDown(e);
      const ku = (e) => keyUp(e);
      const onBlur = () => reset();
      const onVis = () => { if (w.document && w.document.hidden) reset(); };
      w.addEventListener('keydown', kd, true);
      w.addEventListener('keyup', ku, true);
      w.addEventListener('blur', onBlur);
      if (w.document) w.document.addEventListener('visibilitychange', onVis);
      return () => {
        w.removeEventListener('keydown', kd, true);
        w.removeEventListener('keyup', ku, true);
        w.removeEventListener('blur', onBlur);
        if (w.document) w.document.removeEventListener('visibilitychange', onVis);
      };
    }

    return {
      keyDown,
      keyUp,
      reset,
      bind,
      getMask: () => mask,
      isActive: () => active,
    };
  }

  return { KEY_BITS, directionVector, computePoint, createJoystick };
});
