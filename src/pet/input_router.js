/**
 * 糖梅宝宝桌宠 · 输入路由器 / 防冲突鼠标手势识别（由 M0 契约占位升级为 M2 实现）
 *
 * 单一职责：
 *   - 接收原始指针事件，纯几何识别 5 种手势，并仅通过 event_bus 广播冻结事件：
 *       · 拖拽：左键按下位移 > drag_threshold_px（默认 5px）→ pet:drag_start / pet:drag_end；
 *         拖拽期间锚点平滑跟随指针并夹紧在可视区域内（仅改内存坐标，绝不移动系统窗口）。
 *       · 甩飞：松手前 flick_window_ms（默认 100ms）内瞬时速度 ≥ flick_speed_threshold_px_s
 *         → pet:flick（若已进入拖拽，严格在 pet:drag_end 之后广播）。
 *       · 长按：左键位移 ≤ drag_threshold_px 且持续满 long_press_ms（默认 500ms）
 *         → pet:long_press（单次按压仅触发一次，绝不误触单击或拖拽）。
 *       · 单击 vs 三连击：multi_click_window_ms（默认 240ms）连击窗口；
 *         累计满 3 次立即广播 pet:triple_click 并清空队列；窗口到期恰好 1 次广播 pet:single_click；
 *         窗口到期为 2 次时广播 pet:double_click（唤出/收起小羊皮纸）。
 *       · 右键隔离：非左键（button !== 0）一律忽略，不触发任何左键手势，为 M4 右键菜单预留。
 *   - 全部阈值均由外部注入的 data/skills.json gesture 段驱动，缺失字段按安全默认值兜底。
 *
 * 禁止：
 *   - 不直接触发招式、不操作 Canvas、不移动系统窗口、不调用 main.js、不读写配置。
 *   - 拖拽 / 长按 / 甩飞期间不得误发单击或三连击。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.InputRouter = api.InputRouter;
    root.BabyPlum.DEFAULT_GESTURE_CONFIG = api.DEFAULT_GESTURE_CONFIG;
    root.BabyPlum.normalizeGestureConfig = api.normalizeGestureConfig;
    root.BabyPlum.computeFlickVelocity = api.computeFlickVelocity;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_GESTURE_CONFIG = Object.freeze({
    drag_threshold_px: 5,
    long_press_ms: 500,
    multi_click_window_ms: 240,
    flick_window_ms: 100,
    flick_speed_threshold_px_s: 900,
  });

  const MIN_FLICK_DT_MS = 4;
  const STATIONARY_EPSILON_PX = 2;
  const STATIONARY_TAIL_MS = 50;

  function positiveOrFallback(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  }

  /**
   * 归一化手势阈值配置：所有字段优先取自 data/skills.json 的 gesture 段，缺失或非法时回退安全默认值。
   * @param {object|null|undefined} raw
   * @returns {{ drag_threshold_px: number, long_press_ms: number, multi_click_window_ms: number, flick_window_ms: number, flick_speed_threshold_px_s: number }}
   */
  function normalizeGestureConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return Object.freeze({
      drag_threshold_px: positiveOrFallback(src.drag_threshold_px, DEFAULT_GESTURE_CONFIG.drag_threshold_px),
      long_press_ms: positiveOrFallback(src.long_press_ms, DEFAULT_GESTURE_CONFIG.long_press_ms),
      multi_click_window_ms: positiveOrFallback(
        src.multi_click_window_ms,
        DEFAULT_GESTURE_CONFIG.multi_click_window_ms
      ),
      flick_window_ms: positiveOrFallback(src.flick_window_ms, DEFAULT_GESTURE_CONFIG.flick_window_ms),
      flick_speed_threshold_px_s: positiveOrFallback(
        src.flick_speed_threshold_px_s,
        DEFAULT_GESTURE_CONFIG.flick_speed_threshold_px_s
      ),
    });
  }

  /**
   * 基于最近 windowMs（默认 100ms）的光标采样队列计算松手瞬间速度向量与速率（px/s）。
   * 若松手前光标已停稳超过 50ms，视为停稳放手而非甩飞，速度归零。
   * @param {Array<{ x: number, y: number, t: number }>} samples
   * @param {number} upTime
   * @param {number} windowMs
   * @returns {{ vx: number, vy: number, speed: number }}
   */
  function computeFlickVelocity(samples, upTime, windowMs) {
    if (!Array.isArray(samples) || samples.length < 2 || !Number.isFinite(upTime)) {
      return { vx: 0, vy: 0, speed: 0 };
    }

    const cutoff = upTime - positiveOrFallback(windowMs, DEFAULT_GESTURE_CONFIG.flick_window_ms);
    const recent = [];
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.t)) continue;
      if (s.t >= cutoff && s.t <= upTime) {
        recent.push(s);
      }
    }

    if (recent.length < 2) {
      return { vx: 0, vy: 0, speed: 0 };
    }

    const oldest = recent[0];
    const newest = recent[recent.length - 1];
    const dtMs = newest.t - oldest.t;
    if (dtMs < MIN_FLICK_DT_MS) {
      return { vx: 0, vy: 0, speed: 0 };
    }

    // 检查松手前是否已经停稳（尾部连续样本几乎无位移且持续 >= 50ms）
    let tailStartTime = newest.t;
    for (let i = recent.length - 2; i >= 0; i -= 1) {
      const distToEnd = Math.hypot(recent[i].x - newest.x, recent[i].y - newest.y);
      if (distToEnd < STATIONARY_EPSILON_PX) {
        tailStartTime = recent[i].t;
      } else {
        break;
      }
    }
    const stationaryThreshold = Math.min(STATIONARY_TAIL_MS, windowMs * 0.5);
    if (newest.t - tailStartTime >= stationaryThreshold) {
      return { vx: 0, vy: 0, speed: 0 };
    }

    const dtSec = dtMs / 1000;
    const vx = (newest.x - oldest.x) / dtSec;
    const vy = (newest.y - oldest.y) / dtSec;
    const speed = Math.hypot(vx, vy);
    return { vx, vy, speed };
  }

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  class InputRouter {
    /**
     * @param {object} options
     * @param {{ emit: (event: string, payload?: any) => number }} options.eventBus
     * @param {object} [options.gestureConfig] data/skills.json 的 gesture 段
     * @param {() => { x: number, y: number }} [options.getAnchor] 获取当前宠物锚点逻辑坐标
     * @param {() => { x: number, y: number }} [options.getDragOrigin] 获取按下瞬间宠物当前视觉中心（避免从转圈切拖拽时 10px 跳变）
     * @param {() => { x: number, y: number }} [options.getPetCenter] 获取触发瞬间宠物当前中心逻辑坐标（默认回退 getDragOrigin / getAnchor）
     * @param {(x: number, y: number) => boolean} [options.isHit] 判断指针是否命中碰撞圈
     * @param {(pos: { x: number, y: number }) => { x: number, y: number }} [options.clampAnchor] 屏幕边界夹紧函数
     * @param {(pos: { x: number, y: number }) => void} [options.onDragMove] 拖拽过程更新内存锚点
     * @param {(locked: boolean) => void} [options.onDragLockChange] 拖拽态变更回调（通知穿透控制器锁/解锁 CAPTURE）
     * @param {() => number} [options.now] 单调毫秒时钟（便于单测注入）
     * @param {(fn: Function, delay: number) => any} [options.setTimer]
     * @param {(id: any) => void} [options.clearTimer]
     */
    constructor(options = {}) {
      const {
        eventBus,
        gestureConfig = null,
        getAnchor = () => ({ x: 0, y: 0 }),
        getDragOrigin = null,
        getPetCenter = null,
        isHit = () => true,
        isInteractionAllowed = () => true,
        clampAnchor = (pos) => ({ x: pos.x, y: pos.y }),
        onDragMove = null,
        onDragLockChange = null,
        now = defaultNow,
        setTimer = (fn, delay) => setTimeout(fn, delay),
        clearTimer = (id) => clearTimeout(id),
      } = options;

      if (!eventBus || typeof eventBus.emit !== 'function') {
        throw new TypeError('InputRouter requires an eventBus with emit(event, payload)');
      }

      this._eventBus = eventBus;
      this._config = normalizeGestureConfig(gestureConfig);
      this._getAnchor = typeof getAnchor === 'function' ? getAnchor : () => ({ x: 0, y: 0 });
      this._getDragOrigin = typeof getDragOrigin === 'function' ? getDragOrigin : this._getAnchor;
      this._getPetCenter = typeof getPetCenter === 'function' ? getPetCenter : this._getDragOrigin;
      this._isHit = typeof isHit === 'function' ? isHit : () => true;
      this._isInteractionAllowed =
        typeof isInteractionAllowed === 'function' ? isInteractionAllowed : () => true;
      this._clampAnchor = typeof clampAnchor === 'function' ? clampAnchor : (pos) => ({ x: pos.x, y: pos.y });
      this._onDragMove = typeof onDragMove === 'function' ? onDragMove : null;
      this._onDragLockChange = typeof onDragLockChange === 'function' ? onDragLockChange : null;
      this._now = typeof now === 'function' ? now : defaultNow;
      this._setTimer = setTimer;
      this._clearTimer = clearTimer;

      // 当前按压 / 拖拽会话状态
      this._pressing = false;
      this._dragging = false;
      this._longPressFired = false;
      this._activePointerId = null;
      this._downX = 0;
      this._downY = 0;
      this._downTime = 0;
      this._dragOffsetX = 0;
      this._dragOffsetY = 0;
      this._lastClampedPos = null;
      /** @type {Array<{ x: number, y: number, t: number }>} */
      this._samples = [];

      // 计时器与连击聚簇状态
      this._longPressTimer = null;
      this._multiClickTimer = null;
      this._clickCount = 0;
      this._lastClickPos = null;
    }

    getConfig() {
      return this._config;
    }

    isPressing() {
      return this._pressing;
    }

    isDragging() {
      return this._dragging;
    }

    getActivePointerId() {
      return this._activePointerId;
    }

    _clearLongPressTimer() {
      if (this._longPressTimer !== null) {
        this._clearTimer(this._longPressTimer);
        this._longPressTimer = null;
      }
    }

    _clearClickWindow() {
      if (this._multiClickTimer !== null) {
        this._clearTimer(this._multiClickTimer);
        this._multiClickTimer = null;
      }
      this._clickCount = 0;
      this._lastClickPos = null;
    }

    _setDragLock(locked) {
      if (this._onDragLockChange) {
        this._onDragLockChange(Boolean(locked));
      }
    }

    _recordSample(x, y, t) {
      this._samples.push({ x, y, t });
      const cutoff = t - this._config.flick_window_ms;
      while (this._samples.length > 2 && this._samples[0].t < cutoff) {
        this._samples.shift();
      }
    }

    _safeAnchor() {
      const raw = this._getAnchor();
      if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
        return { x: raw.x, y: raw.y };
      }
      return { x: 0, y: 0 };
    }

    _safePetCenter() {
      const raw = this._getPetCenter();
      if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
        return { x: raw.x, y: raw.y };
      }
      return this._safeAnchor();
    }

    /**
     * 处理 pointerdown。仅响应左键（button === 0）且命中碰撞圈的按压。
     * @param {{ x: number, y: number, button?: number, pointerId?: number, timestamp?: number }} event
     * @returns {boolean} 是否接管了本次左键按压
     */
    handlePointerDown(event) {
      if (!event || typeof event !== 'object') return false;
      // 右键（button === 2）及其他非左键完全隔离，为 M4 右键菜单预留
      const button = typeof event.button === 'number' ? event.button : 0;
      if (button !== 0) return false;
      if (!this._isInteractionAllowed()) return false;
      if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return false;
      if (this._pressing) return false;
      if (!this._isHit(event.x, event.y)) return false;

      const timestamp = Number.isFinite(event.timestamp) ? event.timestamp : this._now();
      const pointerId = Number.isFinite(event.pointerId) ? event.pointerId : 0;
      const originRaw = this._getDragOrigin();
      const origin =
        originRaw && Number.isFinite(originRaw.x) && Number.isFinite(originRaw.y)
          ? { x: originRaw.x, y: originRaw.y }
          : this._safeAnchor();

      this._pressing = true;
      this._dragging = false;
      this._longPressFired = false;
      this._activePointerId = pointerId;
      this._downX = event.x;
      this._downY = event.y;
      this._downTime = timestamp;
      this._dragOffsetX = origin.x - event.x;
      this._dragOffsetY = origin.y - event.y;
      this._lastClampedPos = { x: origin.x, y: origin.y };
      this._samples = [{ x: event.x, y: event.y, t: timestamp }];

      // 左键按下即锁定 CAPTURE，避免长按等待或快拖首帧期间意外穿透断触
      this._setDragLock(true);

      this._clearLongPressTimer();
      this._longPressTimer = this._setTimer(() => {
        this._longPressTimer = null;
        if (!this._pressing || this._dragging || this._longPressFired) return;

        this._longPressFired = true;
        // 长按触发时仅清空待定连击计数，严禁提前释放 dragLock（直到收到 pointerup / pointercancel 才解锁），
        // 避免手指尚未抬起时窗口恢复 THROUGH 导致 mouseup/click 穿透到底层视频播放器触发暂停。
        this._clearClickWindow();

        const ts = this._now();
        const pos = this._safeAnchor();
        this._eventBus.emit('pet:long_press', {
          x: pos.x,
          y: pos.y,
          durationMs: Math.max(this._config.long_press_ms, Math.round(ts - this._downTime)),
          timestamp: ts,
        });
      }, this._config.long_press_ms);

      return true;
    }

    /**
     * 处理 pointermove。位移超过 drag_threshold_px 时立即进入拖拽态并打断长按与连击计数。
     * @param {{ x: number, y: number, pointerId?: number, buttons?: number, timestamp?: number }} event
     */
    handlePointerMove(event) {
      if (!this._pressing || !event || typeof event !== 'object') return;
      if (
        this._activePointerId !== null &&
        Number.isFinite(event.pointerId) &&
        event.pointerId !== this._activePointerId
      ) {
        return;
      }

      // 兜底：若系统遗漏了 pointerup（此时 buttons 左键位已为 0），立即结束当前会话
      if (typeof event.buttons === 'number' && (event.buttons & 1) === 0) {
        this.handlePointerUp({
          x: Number.isFinite(event.x) ? event.x : this._downX,
          y: Number.isFinite(event.y) ? event.y : this._downY,
          button: 0,
          pointerId: this._activePointerId,
          timestamp: event.timestamp,
        });
        return;
      }

      if (this._longPressFired) return;
      if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return;

      const timestamp = Number.isFinite(event.timestamp) ? event.timestamp : this._now();
      this._recordSample(event.x, event.y, timestamp);

      if (!this._dragging) {
        const displacement = Math.hypot(event.x - this._downX, event.y - this._downY);
        if (displacement <= this._config.drag_threshold_px) return;

        // 进入拖拽态：立即打断长按计时与待定连击队列，锁定穿透 CAPTURE
        this._dragging = true;
        this._clearLongPressTimer();
        this._clearClickWindow();
        this._setDragLock(true);

        const clamped = this._clampAnchor({
          x: event.x + this._dragOffsetX,
          y: event.y + this._dragOffsetY,
        });
        this._lastClampedPos = clamped;
        if (this._onDragMove) this._onDragMove(clamped);

        this._eventBus.emit('pet:drag_start', {
          x: clamped.x,
          y: clamped.y,
          pointerId: this._activePointerId,
          timestamp,
        });
        return;
      }

      const clamped = this._clampAnchor({
        x: event.x + this._dragOffsetX,
        y: event.y + this._dragOffsetY,
      });
      this._lastClampedPos = clamped;
      if (this._onDragMove) this._onDragMove(clamped);
    }

    /**
     * 处理 pointerup。按“长按 > 拖拽/甩飞 > 单击/三连击”优先级互斥结算。
     * @param {{ x?: number, y?: number, button?: number, pointerId?: number, timestamp?: number }} event
     */
    handlePointerUp(event) {
      if (!event || typeof event !== 'object') return;
      if (typeof event.button === 'number' && event.button !== 0) return;
      if (!this._pressing) return;
      if (
        this._activePointerId !== null &&
        Number.isFinite(event.pointerId) &&
        event.pointerId !== this._activePointerId
      ) {
        return;
      }

      const timestamp = Number.isFinite(event.timestamp) ? event.timestamp : this._now();
      const x = Number.isFinite(event.x) ? event.x : this._downX;
      const y = Number.isFinite(event.y) ? event.y : this._downY;
      const pointerId = this._activePointerId;
      const wasDragging = this._dragging;
      const wasLongPress = this._longPressFired;
      const downX = this._downX;
      const downY = this._downY;
      const downTime = this._downTime;
      const dragOffsetX = this._dragOffsetX;
      const dragOffsetY = this._dragOffsetY;

      // 追加松手点采样以供 100ms 甩飞速度结算
      this._recordSample(x, y, timestamp);
      const samplesSnapshot = this._samples.slice();

      const finalPos = wasDragging
        ? this._clampAnchor({ x: x + dragOffsetX, y: y + dragOffsetY })
        : this._safeAnchor();

      // 彻底复位本次按压状态并释放 CAPTURE 锁
      this._clearLongPressTimer();
      this._pressing = false;
      this._dragging = false;
      this._longPressFired = false;
      this._activePointerId = null;
      this._samples = [];
      this._setDragLock(false);

      // 1. 已触发长按：松手直接结束，绝不误触单击
      if (wasLongPress) return;

      // 2. 已进入拖拽：先更新并广播 pet:drag_end，再视 100ms 瞬时速度决定是否追加 pet:flick
      if (wasDragging) {
        this._lastClampedPos = finalPos;
        if (this._onDragMove) this._onDragMove(finalPos);

        this._eventBus.emit('pet:drag_end', {
          x: finalPos.x,
          y: finalPos.y,
          pointerId,
          timestamp,
        });

        const vel = computeFlickVelocity(samplesSnapshot, timestamp, this._config.flick_window_ms);
        if (vel.speed >= this._config.flick_speed_threshold_px_s) {
          this._eventBus.emit('pet:flick', {
            x: finalPos.x,
            y: finalPos.y,
            vx: vel.vx,
            vy: vel.vy,
            speed: vel.speed,
            timestamp,
          });
        }
        return;
      }

      // 3. 极快单帧甩动（未触发中间 move 但位移已超阈值）：只结算甩飞，不误触单击
      const totalDisplacement = Math.hypot(x - downX, y - downY);
      if (totalDisplacement > this._config.drag_threshold_px) {
        this._clearClickWindow();
        const vel = computeFlickVelocity(samplesSnapshot, timestamp, this._config.flick_window_ms);
        if (vel.speed >= this._config.flick_speed_threshold_px_s) {
          this._eventBus.emit('pet:flick', {
            x: finalPos.x,
            y: finalPos.y,
            vx: vel.vx,
            vy: vel.vy,
            speed: vel.speed,
            timestamp,
          });
        }
        return;
      }

      // 4. 计时器抖动兜底：位移 ≤ 阈值且持续时间已满 long_press_ms
      const heldMs = timestamp - downTime;
      if (heldMs >= this._config.long_press_ms) {
        this._clearClickWindow();
        this._eventBus.emit('pet:long_press', {
          x: finalPos.x,
          y: finalPos.y,
          durationMs: Math.round(heldMs),
          timestamp,
        });
        return;
      }

      // 5. 有效短按：进入连击判定窗口（默认 240ms）
      this._clickCount += 1;
      this._lastClickPos = { x: finalPos.x, y: finalPos.y };

      if (this._clickCount >= 3) {
        // 达到 3 连击立即触发并清空队列，不额外等待连击窗口
        // 精确携带第 3 次点击的鼠标逻辑坐标 (x, y) 与触发瞬间宠物当前中心 (petX, petY)
        const petCenter = this._safePetCenter();
        this._clearClickWindow();
        this._eventBus.emit('pet:triple_click', {
          x,
          y,
          petX: petCenter.x,
          petY: petCenter.y,
          clickCount: 3,
          timestamp,
        });
        return;
      }

      if (this._multiClickTimer !== null) {
        this._clearTimer(this._multiClickTimer);
      }
      this._multiClickTimer = this._setTimer(() => {
        const count = this._clickCount;
        const pos = this._lastClickPos || this._safeAnchor();
        this._multiClickTimer = null;
        this._clickCount = 0;
        this._lastClickPos = null;

        // 窗口到期：1 次 → 单击大坐；2 次 → 双击小羊皮纸看板
        if (count === 1) {
          this._eventBus.emit('pet:single_click', {
            x: pos.x,
            y: pos.y,
            timestamp: this._now(),
          });
        } else if (count === 2) {
          this._eventBus.emit('pet:double_click', {
            x: pos.x,
            y: pos.y,
            clickCount: 2,
            timestamp: this._now(),
          });
        }
      }, this._config.multi_click_window_ms);
    }

    /**
     * 失焦 / pointercancel / 越界异常中断：安全结束拖拽、释放拖拽锁。
     * @param {{ preservePendingClicks?: boolean }} [options]
     *   preservePendingClicks=true 时仅中止未结束的按压/拖拽，保留已松手正在倒计时的合法单击/双击结算。
     */
    cancel(options = {}) {
      const preservePendingClicks = Boolean(options && options.preservePendingClicks);
      const wasPressing = this._pressing;
      const wasDragging = this._dragging;
      const pointerId = this._activePointerId;
      const lastPos = this._lastClampedPos || this._safeAnchor();

      this._clearLongPressTimer();
      if (!preservePendingClicks) {
        this._clearClickWindow();
      }
      this._pressing = false;
      this._dragging = false;
      this._longPressFired = false;
      this._activePointerId = null;
      this._samples = [];

      if (wasPressing || wasDragging) {
        this._setDragLock(false);
      }
      if (wasDragging) {
        this._eventBus.emit('pet:drag_end', {
          x: lastPos.x,
          y: lastPos.y,
          pointerId: pointerId !== null ? pointerId : 0,
          timestamp: this._now(),
        });
      }
    }

    /**
     * 仅中止进行中的按压/拖拽会话，严禁误杀正常松手后正在倒计时的合法单击/双击结算计时器。
     */
    cancelActivePress() {
      this.cancel({ preservePendingClicks: true });
    }

    hasPendingClickWindow() {
      return this._multiClickTimer !== null && this._clickCount > 0;
    }

    destroy() {
      this.cancel();
    }
  }

  return {
    InputRouter,
    DEFAULT_GESTURE_CONFIG,
    normalizeGestureConfig,
    computeFlickVelocity,
  };
});
