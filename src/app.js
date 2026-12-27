/**
 * 糖梅宝宝桌宠 · 渲染进程组合根与防锁死几何穿透控制器（M1 + M2 + M3 + M4 完整闭环版）
 *
 * 职责：
 *   - 装配 core(event_bus/audio)、engine(renderer/bullet_pool/debug_hud)、pet(sprite_loader/input_router/state_machine)
 *     与 features(flute_mode/pomodoro/context_menu)。
 *   - 启动期一次性读取主进程缓存的 config.json、data/skills.json 与 .anm2/图像/音频资源包（运行期零读盘）。
 *   - 缩放倍率（1x/2x/3x）全链路同步（绘制倍率、bodyRadius、hitRadius、groundOffsetY、clampMargin、HUD 碰撞圈）。
 *   - 全状态穿透命中区切换：正常态命中宠物本体、溜溜笛收起态仅命中右下角溜溜笛、不可交互隐藏/过渡态全屏 THROUGH；
 *     窗口失焦与原生右键菜单关闭均立即强制恢复 THROUGH 防锁死，且失焦绝不打断自主招式与演出。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.PassThroughController = api.PassThroughController;
    root.BabyPlum.PressFeedbackController = api.PressFeedbackController;
    root.BabyPlum.createSafeFrameRunner = api.createSafeFrameRunner;
    root.BabyPlum.computeOrbitPosition = api.computeOrbitPosition;
    root.BabyPlum.computeScaleMetrics = api.computeScaleMetrics;
    root.BabyPlum.isPointInCircle = api.isPointInCircle;
    root.BabyPlum.clampAnchor = api.clampAnchor;
    root.BabyPlum.startM1App = api.startApp;
    root.BabyPlum.startApp = api.startApp;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SCALE = 2;
  const VALID_SCALES = Object.freeze([1, 1.5, 2, 3]);
  const DEFAULT_SKIN = 'classic';
  const VALID_SKINS = Object.freeze(['classic', 'delirium', 'fruity', 'delirium_fruity']);
  const PLACEHOLDER_GRID_WIDTH = 20;
  const SPRITE_BODY_RADIUS_1X = 18;
  const SPRITE_GROUND_OFFSET_1X = 28;
  const HIT_BUFFER_PX = 8;
  const IDLE_ORBIT_RADIUS_PX = 10;
  const IDLE_ORBIT_RAD_PER_SEC = 2.2;
  const ORBIT_RESUME_DURATION_SEC = 0.18;
  const MAX_FRAME_DT_MS = 50;
  const RENDERER_WATCHDOG_MS = 200;
  const STALE_LOCK_GRACE_MS = 220;
  const RENDERER_LOCK_STALE_TIMEOUT_MS = 6000;
  const DRAG_HEARTBEAT_INTERVAL_MS = 1000;
  const FPS_SAMPLE_WINDOW_MS = 500;
  const CONFIG_SAVE_DEBOUNCE_MS = 250;
  const PRESS_SQUASH_SCALE_X = 1.06;
  const PRESS_SQUASH_SCALE_Y = 0.92;
  const PRESS_REBOUND_RATE = 20;
  const CLEAR_PENDING_CLICK_FORCE_THROUGH_REASONS = Object.freeze(
    new Set(['panel-open', 'panel-guard', 'context-menu-guard', 'flute-collapse', 'app-quit', 'panel-quit'])
  );

  function normalizeIntegerIdList(rawIds) {
    if (!Array.isArray(rawIds) || rawIds.length === 0) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < rawIds.length; i += 1) {
      const id = typeof rawIds[i] === 'number' ? rawIds[i] : Number(rawIds[i]);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  /**
   * 计算当前主宠物窗激活的 5 件核心泪弹修饰集（id ∈ collected && id ∉ disabled）。
   */
  function computeActiveTearMods(collectedItemIds, disabledInteractiveIds) {
    const collected = new Set(normalizeIntegerIdList(collectedItemIds));
    const disabled = new Set(normalizeIntegerIdList(disabledInteractiveIds));
    const has = (id) => collected.has(id) && !disabled.has(id);
    return {
      spoonBender: has(3),
      rubberCement: has(221),
      parasite: has(104),
      fruitCake: has(418),
      soyMilk: has(330),
    };
  }

  /**
   * 左键按下命中糖梅宝宝的即时微压反馈控制器：
   *   - pressDown(): 立即提供轻微弹性压扁形变（scaleX=1.06, scaleY=0.92），消除按下到出招的视觉空窗；
   *   - release(): 松手 / 取消 / 开始拖拽时启动平滑指数回弹，自然归位至 (1.0, 1.0)。
   */
  class PressFeedbackController {
    constructor(options = {}) {
      this._squashX =
        Number.isFinite(options.squashX) && options.squashX > 0 ? options.squashX : PRESS_SQUASH_SCALE_X;
      this._squashY =
        Number.isFinite(options.squashY) && options.squashY > 0 ? options.squashY : PRESS_SQUASH_SCALE_Y;
      this._reboundRate =
        Number.isFinite(options.reboundRate) && options.reboundRate > 0
          ? options.reboundRate
          : PRESS_REBOUND_RATE;
      this._pressed = false;
      this._scaleX = 1;
      this._scaleY = 1;
    }

    pressDown() {
      this._pressed = true;
      this._scaleX = this._squashX;
      this._scaleY = this._squashY;
      return this.getScale();
    }

    release() {
      this._pressed = false;
      return this.getScale();
    }

    resetImmediate() {
      this._pressed = false;
      this._scaleX = 1;
      this._scaleY = 1;
    }

    isPressed() {
      return this._pressed;
    }

    update(dtSec) {
      if (this._pressed) {
        this._scaleX = this._squashX;
        this._scaleY = this._squashY;
        return this.getScale();
      }
      if (this._scaleX === 1 && this._scaleY === 1) {
        return this.getScale();
      }
      const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
      const alpha = 1 - Math.exp(-safeDt * this._reboundRate);
      this._scaleX += (1 - this._scaleX) * alpha;
      this._scaleY += (1 - this._scaleY) * alpha;
      if (Math.abs(this._scaleX - 1) < 0.001) this._scaleX = 1;
      if (Math.abs(this._scaleY - 1) < 0.001) this._scaleY = 1;
      return this.getScale();
    }

    getScale() {
      return {
        scaleX: this._scaleX,
        scaleY: this._scaleY,
        pressed: this._pressed,
      };
    }
  }

  function normalizeScale(scale) {
    return VALID_SCALES.includes(scale) ? scale : DEFAULT_SCALE;
  }

  function normalizeSkin(skin) {
    return typeof skin === 'string' && VALID_SKINS.includes(skin) ? skin : DEFAULT_SKIN;
  }

  /**
   * 统一计算缩放倍率对应的全链路几何指标（绘制尺寸、碰撞半径、地面投影偏移与四边夹紧边距）。
   * @param {number} scale 1 | 2 | 3
   * @param {boolean} [hasSprite=true]
   */
  function computeScaleMetrics(scale, hasSprite = true) {
    const safeScale = normalizeScale(scale);
    const bodyRadius = hasSprite ? SPRITE_BODY_RADIUS_1X * safeScale : (PLACEHOLDER_GRID_WIDTH * safeScale) / 2;
    const hitRadius = bodyRadius + HIT_BUFFER_PX;
    const groundOffsetY = hasSprite ? SPRITE_GROUND_OFFSET_1X * safeScale : 0;
    const clampMargin = Math.max(hitRadius + IDLE_ORBIT_RADIUS_PX, groundOffsetY + 14);
    return {
      scale: safeScale,
      bodyRadius,
      hitRadius,
      groundOffsetY,
      clampMargin,
    };
  }

  function isPointInCircle(px, py, cx, cy, radius) {
    if (
      !Number.isFinite(px) ||
      !Number.isFinite(py) ||
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(radius) ||
      radius <= 0
    ) {
      return false;
    }
    return Math.hypot(px - cx, py - cy) <= radius;
  }

  function computeOrbitPosition(anchor, angleRad, orbitRadius = IDLE_ORBIT_RADIUS_PX) {
    const ax = anchor && Number.isFinite(anchor.x) ? anchor.x : 0;
    const ay = anchor && Number.isFinite(anchor.y) ? anchor.y : 0;
    const angle = Number.isFinite(angleRad) ? angleRad : 0;
    const r = Number.isFinite(orbitRadius) && orbitRadius >= 0 ? orbitRadius : IDLE_ORBIT_RADIUS_PX;

    return {
      x: ax + Math.cos(angle) * r,
      y: ay + Math.sin(angle) * r,
      facingX: -Math.sin(angle),
      facingY: Math.cos(angle),
    };
  }

  function clampAnchor(anchor, width, height, margin) {
    const safeW = Math.max(1, Number.isFinite(width) ? width : 1);
    const safeH = Math.max(1, Number.isFinite(height) ? height : 1);
    const safeMargin = Math.max(0, Number.isFinite(margin) ? margin : 0);

    const minX = Math.min(safeW / 2, safeMargin);
    const maxX = Math.max(safeW / 2, safeW - safeMargin);
    const minY = Math.min(safeH / 2, safeMargin);
    const maxY = Math.max(safeH / 2, safeH - safeMargin);

    const x = anchor && Number.isFinite(anchor.x) ? anchor.x : safeW / 2;
    const y = anchor && Number.isFinite(anchor.y) ? anchor.y : safeH / 2;

    return {
      x: Math.min(maxX, Math.max(minX, x)),
      y: Math.min(maxY, Math.max(minY, y)),
    };
  }

  /**
   * 隔离单帧渲染异常的 rAF 安全执行器：单帧抛错只记日志，绝不终止后续 requestAnimationFrame 循环。
   * @param {(now: number) => void} stepFn
   * @param {(error: unknown) => void} [onError]
   */
  function createSafeFrameRunner(stepFn, onError = null) {
    return function runSafeFrame(now) {
      try {
        stepFn(now);
        return true;
      } catch (error) {
        if (typeof onError === 'function') {
          onError(error);
        } else if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[app] 主循环单帧异常（已隔离恢复）:', error);
        }
        return false;
      }
    };
  }

  /**
   * pointerdown 异常锁态 / 残留 _pressing 守卫：
   * 非拖拽场景下收到新的左键按下时，若仍残留 _pressing 或异常按下锁（如划过管理员窗口导致 pointerup 丢失），
   * 立即清理陈旧状态，确保首击正常出招绝不被永久吞掉。
   */
  function guardStalePressBeforePointerDown({
    event,
    inputRouter = null,
    passThrough = null,
    clearAllPointerPresses = null,
  }) {
    if (!event || event.button !== 0) return false;
    const isDragging = Boolean(inputRouter && typeof inputRouter.isDragging === 'function' && inputRouter.isDragging());
    const isPressing = Boolean(inputRouter && typeof inputRouter.isPressing === 'function' && inputRouter.isPressing());
    const isMousePointer = !event.pointerType || event.pointerType === 'mouse';
    const rightButtonDown = typeof event.buttons === 'number' && (event.buttons & 2) !== 0;

    let cleaned = false;
    if (isPressing && !isDragging) {
      if (typeof inputRouter.cancel === 'function') {
        inputRouter.cancel();
      }
      cleaned = true;
    } else if (isDragging && isMousePointer && !rightButtonDown) {
      if (typeof inputRouter.cancel === 'function') {
        inputRouter.cancel();
      }
      cleaned = true;
    }

    if (
      !rightButtonDown &&
      (cleaned || (passThrough && typeof passThrough.isLocked === 'function' && passThrough.isLocked()))
    ) {
      if (typeof clearAllPointerPresses === 'function') {
        clearAllPointerPresses();
      } else if (passThrough && typeof passThrough.setPressLock === 'function') {
        passThrough.setPressLock(false);
        if (typeof passThrough.setDragLock === 'function') {
          passThrough.setDragLock(false);
        }
      }
      cleaned = true;
    }

    return cleaned;
  }

  /**
   * 统一处理主进程 FORCE_THROUGH 推送：
   *   - 原子清锁，避免在清理期间向主进程误发反向 IPC；
   *   - 区分“中止进行中的按压/拖拽”与“清空已松手的连击结算计时器”：
   *     对 window-blur / watchdog-button-released / watchdog-capture-stale 等瞬态恢复仅调用 cancelActivePress()，
   *     绝不误杀正常松手后正在倒计时的合法单击/双击结算；仅打开面板、和平收起、退出等明确中断才全量清空。
   */
  function createForceThroughHandler({
    passThrough,
    inputRouter = null,
    onClearPointerPresses = null,
    onResetMouse = null,
  }) {
    return function onForceThroughPayload(payload) {
      if (!passThrough) return;
      const rawReason = payload && typeof payload.reason === 'string' ? payload.reason : 'force-through';
      const shouldClearPendingClicks = CLEAR_PENDING_CLICK_FORCE_THROUGH_REASONS.has(rawReason);

      // 先原子清空本地锁态，再通知 router / pointer 清理，严禁在清理中途回发 setIgnoreMouseEvents(false)
      passThrough.resetLocksSilently(`main:${rawReason}`);
      if (typeof onClearPointerPresses === 'function') {
        onClearPointerPresses();
      }
      if (inputRouter) {
        if (shouldClearPendingClicks) {
          if (typeof inputRouter.cancel === 'function') inputRouter.cancel();
        } else if (typeof inputRouter.cancelActivePress === 'function') {
          inputRouter.cancelActivePress();
        } else if (typeof inputRouter.cancel === 'function') {
          inputRouter.cancel({ preservePendingClicks: true });
        }
      }
      if (typeof onResetMouse === 'function') {
        onResetMouse();
      }
      passThrough.forceThrough({ reason: `main:${rawReason}`, notifyMain: false });
    };
  }

  /**
   * 统一处理主进程 WATCHDOG_CURSOR 坐标推送与 UIPI / 管理员窗口划过锁态自愈：
   *   - 当物理按键明确未按下（physicalButtonsDown === false）且非宽限期内合法按压时，
   *     原子清理残留锁态与未结束的 press/drag（不误杀已松手的待定单击/双击计时器），防止首击或命中评估被永久阻塞；
   *   - 双向状态漂移自愈：
   *     1) 正向漂移：主进程 THROUGH 而渲染层滞留 CAPTURE → 静默对齐至 THROUGH（notifyMain: false）再评估；
   *     2) 反向漂移：主进程 CAPTURE 而渲染层滞留 THROUGH → 按当前坐标重新 evaluate 并向主进程强制同步真实状态（forceSend: true），
   *        彻底杜绝「主进程 CAPTURE ↔ 渲染层 THROUGH」死锁。
   */
  const NULL_RESYNC_CLEANUP_COUNT = 2;
  const NULL_RESYNC_CLEANUP_MS = 500;

  function createWatchdogCursorHandler({
    passThrough,
    handlePointerCoordinates,
    inputRouter = null,
    onStaleLockCleanup = null,
    onInvalid = null,
    getLastPointerActivityAt = null,
    now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()),
    staleGraceMs = STALE_LOCK_GRACE_MS,
  }) {
    let sawPhysicalDownSinceLock = false;
    let nullResyncCount = 0;
    let nullResyncSince = 0;

    function triggerCleanup(reason, mainIgnoreMouse) {
      sawPhysicalDownSinceLock = false;
      nullResyncCount = 0;
      nullResyncSince = 0;
      if (typeof onStaleLockCleanup === 'function') {
        onStaleLockCleanup(reason, { mainIgnoreMouse });
      } else {
        if (typeof passThrough.resetLocksSilently === 'function') {
          passThrough.resetLocksSilently(reason, {
            preserveSentDragging: mainIgnoreMouse !== true,
          });
        }
        if (inputRouter) {
          if (typeof inputRouter.cancelActivePress === 'function') {
            inputRouter.cancelActivePress();
          } else if (typeof inputRouter.cancel === 'function') {
            inputRouter.cancel({ preservePendingClicks: true });
          }
        }
        if (mainIgnoreMouse === true) {
          passThrough.forceThrough({ reason, notifyMain: false });
        }
      }
    }

    return function onWatchdogCursorPayload(payload) {
      if (!passThrough) return;

      const physicalButtonsDown =
        payload && typeof payload.physicalButtonsDown === 'boolean' ? payload.physicalButtonsDown : null;
      const mainIgnoreMouse =
        payload && typeof payload.mainIgnoreMouse === 'boolean' ? payload.mainIgnoreMouse : null;
      const resync = Boolean(payload && payload.resync);

      const currentNow = now();
      const lastActivity = typeof getLastPointerActivityAt === 'function' ? getLastPointerActivityAt() : 0;
      const elapsedSinceActivity = Number.isFinite(lastActivity) ? currentNow - lastActivity : Infinity;
      const pastGrace = !Number.isFinite(lastActivity) || lastActivity <= 0 || elapsedSinceActivity >= staleGraceMs;

      const routerPressing = Boolean(
        inputRouter && typeof inputRouter.isPressing === 'function' && inputRouter.isPressing()
      );
      const routerDragging = Boolean(
        inputRouter && typeof inputRouter.isDragging === 'function' && inputRouter.isDragging()
      );
      const hasAnyLock = passThrough.isLocked() || routerPressing || routerDragging;

      if (!hasAnyLock) {
        sawPhysicalDownSinceLock = false;
        nullResyncCount = 0;
        nullResyncSince = 0;
      } else if (physicalButtonsDown === true) {
        sawPhysicalDownSinceLock = true;
        nullResyncCount = 0;
        nullResyncSince = 0;
      } else if (physicalButtonsDown === false) {
        // 路径 3 根治：仅在观测到按下→释放边沿（true -> false）或超时兜底（pastGrace）时清锁，
        // 避免单次原始 false（含首包 resync）误杀合法按压/拖拽。
        const observedReleaseEdge = sawPhysicalDownSinceLock;
        if (observedReleaseEdge || pastGrace) {
          triggerCleanup(resync ? 'watchdog-resync-unlock' : 'watchdog-physical-up', mainIgnoreMouse);
        }
      } else if (mainIgnoreMouse === true) {
        // 路径 2 根治：mainIgnoreMouse === true && hasAnyLock && resync 连续 2 次（或超过 500ms）
        // 且 physicalButtonsDown === null 时主动清锁脱困，打破 UIPI/无 koffi 下的永久死锁。
        if (resync) {
          if (nullResyncSince <= 0) {
            nullResyncSince = currentNow;
          }
          nullResyncCount += 1;
          const nullElapsed = currentNow - nullResyncSince;
          const activityStaleForNull =
            Number.isFinite(lastActivity) && lastActivity > 0 && elapsedSinceActivity >= NULL_RESYNC_CLEANUP_MS;
          if (
            nullResyncCount >= NULL_RESYNC_CLEANUP_COUNT ||
            nullElapsed >= NULL_RESYNC_CLEANUP_MS ||
            activityStaleForNull
          ) {
            triggerCleanup('watchdog-null-timeout', mainIgnoreMouse);
          }
        } else if (nullResyncSince > 0 && currentNow - nullResyncSince >= NULL_RESYNC_CLEANUP_MS) {
          triggerCleanup('watchdog-null-timeout', mainIgnoreMouse);
        }
      } else {
        nullResyncCount = 0;
        nullResyncSince = 0;
      }

      const stillHasAnyLock =
        passThrough.isLocked() ||
        Boolean(inputRouter && typeof inputRouter.isPressing === 'function' && inputRouter.isPressing()) ||
        Boolean(inputRouter && typeof inputRouter.isDragging === 'function' && inputRouter.isDragging());

      if (
        !stillHasAnyLock &&
        mainIgnoreMouse === true &&
        !passThrough.isIgnoring() &&
        !passThrough.isLocked() &&
        (pastGrace || resync)
      ) {
        passThrough.forceThrough({ reason: 'watchdog-main-desync', notifyMain: false });
      }

      if (passThrough.isLocked()) return;

      const reverseDesync = mainIgnoreMouse === false && passThrough.isIgnoring();
      if (!payload || !Number.isFinite(payload.x) || !Number.isFinite(payload.y)) {
        if (typeof onInvalid === 'function') {
          onInvalid();
        } else if (reverseDesync) {
          passThrough.forceThrough({ reason: 'watchdog-reverse-desync', notifyMain: true, forceSend: true });
        }
        return;
      }

      handlePointerCoordinates(payload.x, payload.y);

      // 反向漂移自愈：主进程处于 CAPTURE 但渲染层评估后仍为 THROUGH（常规 evaluate 会因本端状态未变而去重不发 IPC），
      // 此处强制向主进程同步真实 THROUGH 状态，打破主/渲死锁。
      if (reverseDesync && !passThrough.isLocked() && passThrough.isIgnoring()) {
        passThrough.forceThrough({ reason: 'watchdog-reverse-desync', notifyMain: true, forceSend: true });
      }
    };
  }

  /**
   * 路径 2 根治：渲染层 200ms 看门狗单步逻辑（纯依赖注入，便于单元测试）。
   * 对 passThrough.isIgnoring() && passThrough.isLocked() 同样按 STALE_LOCK_GRACE_MS 超时原子释放。
   */
  function runRendererWatchdogTick({
    passThrough,
    inputRouter,
    mouse,
    documentHidden = false,
    getActiveHitTargets = () => [],
    getLastPointerActivityAt = () => 0,
    getLockStartedAt = () => 0,
    clearPointerPressesSilently = null,
    clearAllPointerPresses = null,
    now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()),
    staleGraceMs = STALE_LOCK_GRACE_MS,
    lockStaleTimeoutMs = RENDERER_LOCK_STALE_TIMEOUT_MS,
  }) {
    if (!passThrough || !inputRouter) return 'noop';

    if (passThrough.isIgnoring()) {
      const elapsed = now() - getLastPointerActivityAt();
      if (elapsed >= staleGraceMs) {
        if (passThrough.isLocked()) {
          if (typeof clearPointerPressesSilently === 'function') {
            clearPointerPressesSilently();
          }
          if (typeof passThrough.resetLocksSilently === 'function') {
            passThrough.resetLocksSilently('renderer-watchdog-stale-lock', {
              preserveSentDragging: false,
            });
          }
          if (typeof inputRouter.cancelActivePress === 'function') {
            inputRouter.cancelActivePress();
          } else if (typeof inputRouter.cancel === 'function') {
            inputRouter.cancel({ preservePendingClicks: true });
          }
          passThrough.forceThrough({ reason: 'renderer-watchdog-stale-lock', notifyMain: false });
          return 'unlocked-stale-ignore-lock';
        }
        if (inputRouter.isPressing() && !inputRouter.isDragging()) {
          inputRouter.cancel();
          if (typeof clearAllPointerPresses === 'function') {
            clearAllPointerPresses();
          }
          return 'cancelled-stale-pressing';
        }
      }
      return 'ignoring';
    }

    if (documentHidden) {
      inputRouter.cancel();
      if (typeof clearAllPointerPresses === 'function') {
        clearAllPointerPresses();
      }
      if (mouse) mouse.inside = false;
      passThrough.forceThrough({ reason: 'renderer-watchdog-hidden', notifyMain: true, forceSend: true });
      return 'hidden-force-through';
    }
    if (passThrough.isLocked()) {
      const nowMs = now();
      const rawLockStart = typeof getLockStartedAt === 'function' ? getLockStartedAt() : 0;
      const rawLastAct = typeof getLastPointerActivityAt === 'function' ? getLastPointerActivityAt() : 0;
      const anchorTs = Math.max(
        Number.isFinite(rawLockStart) ? rawLockStart : 0,
        Number.isFinite(rawLastAct) ? rawLastAct : 0
      );
      if (nowMs - anchorTs >= lockStaleTimeoutMs) {
        if (typeof clearAllPointerPresses === 'function') {
          clearAllPointerPresses();
        } else if (typeof clearPointerPressesSilently === 'function') {
          clearPointerPressesSilently();
        }
        if (typeof inputRouter.cancel === 'function') {
          inputRouter.cancel();
        }
        if (typeof passThrough.resetLocksSilently === 'function') {
          passThrough.resetLocksSilently('renderer-watchdog-lock-timeout', {
            preserveSentDragging: true,
          });
        } else {
          if (typeof passThrough.setPressLock === 'function') passThrough.setPressLock(false);
          if (typeof passThrough.setDragLock === 'function') passThrough.setDragLock(false);
        }
        passThrough.evaluate(mouse, getActiveHitTargets());
        return 'unlocked-stale-capture-lock';
      }
      return 'locked';
    }
    if (!mouse || !mouse.inside) {
      passThrough.forceThrough({ reason: 'renderer-watchdog', notifyMain: true, forceSend: true });
      return 'outside-force-through';
    }
    passThrough.evaluate(mouse, getActiveHitTargets());
    return 'evaluated';
  }

  class PassThroughController {
    constructor(bridge = null) {
      this._bridge = bridge;
      this._ignore = true;
      this._dragLocked = false;
      this._pressLocked = false;
      this._lastSentDragging = false;
      this._lastReason = 'init';
      this._send(true, { force: true, dragging: false });
    }

    isIgnoring() {
      return this._ignore;
    }

    isDragLocked() {
      return this._dragLocked;
    }

    isPressLocked() {
      return this._pressLocked;
    }

    isLocked() {
      return this._dragLocked || this._pressLocked;
    }

    getMode() {
      return this._ignore ? 'THROUGH' : 'CAPTURE';
    }

    getLastReason() {
      return this._lastReason;
    }

    _send(ignore, options = {}) {
      const { force = false, notifyMain = true, dragging = this.isLocked() } = options;
      const nextIgnore = Boolean(ignore);
      const nextDragging = nextIgnore ? false : Boolean(dragging);
      const stateChanged = nextIgnore !== this._ignore || nextDragging !== this._lastSentDragging;

      this._ignore = nextIgnore;
      this._lastSentDragging = nextDragging;

      if (!notifyMain) return stateChanged;
      if (!force && !stateChanged) return false;

      if (this._bridge && typeof this._bridge.setIgnoreMouseEvents === 'function') {
        const ipcOptions = nextDragging ? { forward: true, dragging: true } : { forward: true };
        this._bridge.setIgnoreMouseEvents(nextIgnore, ipcOptions);
      }
      return true;
    }

    setPressLock(locked, mouse = null, target = null) {
      const nextLocked = Boolean(locked);
      if (nextLocked === this._pressLocked) {
        return this.getMode();
      }

      this._pressLocked = nextLocked;
      if (nextLocked) {
        this._lastReason = 'press-lock';
        this._send(false, { dragging: true });
        return 'CAPTURE';
      }

      if (this._dragLocked) {
        this._send(false, { dragging: true });
        return 'CAPTURE';
      }

      this._lastReason = 'press-unlock';
      if (mouse !== null || target !== null) {
        return this.evaluate(mouse, target);
      }
      this._send(this._ignore, { dragging: false });
      return this.getMode();
    }

    setDragLock(locked, mouse = null, target = null) {
      const nextLocked = Boolean(locked);
      if (nextLocked === this._dragLocked) {
        return this.getMode();
      }

      this._dragLocked = nextLocked;
      if (nextLocked) {
        this._lastReason = 'drag-lock';
        this._send(false, { dragging: true });
        return 'CAPTURE';
      }

      if (this._pressLocked) {
        this._send(false, { dragging: true });
        return 'CAPTURE';
      }

      this._lastReason = 'drag-unlock';
      if (mouse !== null || target !== null) {
        return this.evaluate(mouse, target);
      }
      this._send(this._ignore, { dragging: false });
      return this.getMode();
    }

    evaluate(mouse, targetOrTargets) {
      if (this.isLocked()) {
        this._send(false, { dragging: true });
        return 'CAPTURE';
      }

      let hit = false;
      if (mouse && mouse.inside && targetOrTargets) {
        if (Array.isArray(targetOrTargets)) {
          for (let i = 0; i < targetOrTargets.length; i += 1) {
            const t = targetOrTargets[i];
            if (t && isPointInCircle(mouse.x, mouse.y, t.x, t.y, t.hitRadius)) {
              hit = true;
              break;
            }
          }
        } else {
          hit = isPointInCircle(mouse.x, mouse.y, targetOrTargets.x, targetOrTargets.y, targetOrTargets.hitRadius);
        }
      }

      const nextIgnore = !hit;
      if (nextIgnore !== this._ignore || this._lastSentDragging) {
        this._lastReason = hit ? 'hit-enter' : 'hit-leave';
        this._send(nextIgnore, { dragging: false });
      }
      return this.getMode();
    }

    forceThrough(options = {}) {
      const { reason = 'forced-through', notifyMain = true, forceSend = false } = options;
      this._dragLocked = false;
      this._pressLocked = false;
      this._lastReason = reason;
      this._send(true, { notifyMain, force: forceSend, dragging: false });
      return 'THROUGH';
    }

    /**
     * 持续拖拽/按压期间的轻量活跃心跳：向主进程刷新 lastPetPressAt，
     * 确保在 UIPI 致盲场景（如前台为任务管理器）下持续拖拽超过 10 秒绝不触发 DRAG_FALLBACK_TIMEOUT_MS 误断。
     */
    sendDragHeartbeat() {
      if (!this.isLocked() || this._ignore) return false;
      if (this._bridge && typeof this._bridge.setIgnoreMouseEvents === 'function') {
        this._bridge.setIgnoreMouseEvents(false, { forward: true, dragging: true, heartbeat: true });
        return true;
      }
      return false;
    }

    /**
     * 原子静默清除全部按压/拖拽锁，不向主进程发任何中间 IPC（根治 onStaleLockCleanup 反向漂移）。
     */
    resetLocksSilently(reason = 'silent-unlock', options = {}) {
      const preserveSentDragging = Boolean(options && options.preserveSentDragging);
      this._dragLocked = false;
      this._pressLocked = false;
      if (!preserveSentDragging) {
        this._lastSentDragging = false;
      }
      this._lastReason = reason;
    }
  }

  async function startApp() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return null;

    const canvas = document.getElementById('pet-canvas');
    const ns = window.BabyPlum || {};
    const bridge = window.babyPlum || null;

    if (
      !canvas ||
      !ns.Renderer ||
      !ns.BulletPool ||
      !ns.DebugHud ||
      !ns.SpriteLoader ||
      !ns.InputRouter ||
      !ns.PetStateMachine ||
      !ns.FluteMode ||
      !ns.Pomodoro ||
      !ns.ContextMenu ||
      !ns.AudioManager ||
      !ns.eventBus
    ) {
      console.error('[app] 初始化失败：缺少 Canvas 或核心/引擎/宠物/功能模块。');
      return null;
    }

    // 启动期一次性并行加载主进程缓存的 config.json、skills.json、.anm2/图片/音频资源包与官中 BMFont（运行期零读盘）
    const bmfont = ns.IsaacBMFont
      ? new ns.IsaacBMFont({
          readBytes:
            bridge && typeof bridge.getBmFontBytes === 'function' ? () => bridge.getBmFontBytes() : null,
        })
      : null;

    const [userConfig, skillsFile, assetBundle] = await Promise.all([
      bridge && typeof bridge.getConfig === 'function'
        ? bridge.getConfig().catch(() => null)
        : Promise.resolve(null),
      bridge && typeof bridge.getSkillsConfig === 'function'
        ? bridge.getSkillsConfig().catch(() => null)
        : Promise.resolve(null),
      bridge && typeof bridge.getAssetBundle === 'function'
        ? bridge.getAssetBundle().catch(() => null)
        : Promise.resolve(null),
      bmfont ? bmfont.load() : Promise.resolve(null),
    ]);

    if (bmfont) {
      ns.bmfont = bmfont;
    }

    const spriteLoader = new ns.SpriteLoader();
    await spriteLoader.loadFromBundle(assetBundle);

    const gestureConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.gesture : null;
    const bulletPoolConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.bullet_pool : null;
    const skillsConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.skills : null;
    const pomodoroConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.pomodoro : null;
    const eggConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.egg : null;
    const fluteConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.flute : null;
    const coinsConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.coins : null;
    const economyConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.economy : null;
    const idleActionsConfig = skillsFile && typeof skillsFile === 'object' ? skillsFile.idle_actions : null;

    const eventBus = ns.eventBus;
    const hasSprite =
      typeof spriteLoader.hasAnyPetSprite === 'function'
        ? spriteLoader.hasAnyPetSprite()
        : spriteLoader.hasBabyPlumSprite();

    // 预加载像素中文字体（供桌面小羊皮纸使用，失败静默回退）
    if (document.fonts && typeof document.fonts.load === 'function') {
      document.fonts.load('12px "IsaacPixelCJK"').catch(() => {});
    }

    // 初始化音频模块并预解码已存在的原版音效槽位（纯初始默认取消静音 + 3 档柔和降音，已有配置尊重用户选择）
    const normalizeSfxVolume =
      typeof ns.normalizeSfxVolume === 'function'
        ? ns.normalizeSfxVolume
        : (val, fallback = 3) =>
            typeof val === 'number' && Number.isFinite(val)
              ? Math.min(10, Math.max(0, Math.round(val)))
              : fallback;
    const initialMuted =
      userConfig && typeof userConfig.muted === 'boolean' ? userConfig.muted : false;
    const initialSfxVolume = normalizeSfxVolume(userConfig && userConfig.sfx_volume, 3);
    const audioManager = new ns.AudioManager({ muted: initialMuted, sfxVolume: initialSfxVolume });
    if (assetBundle && assetBundle.sfx) {
      await audioManager.preloadFromBundle(assetBundle.sfx);
    }

    let metrics = computeScaleMetrics(
      userConfig && Number.isFinite(userConfig.scale) ? userConfig.scale : DEFAULT_SCALE,
      hasSprite
    );
    let muted = initialMuted;
    let sfxVolume = initialSfxVolume;
    let tearsEnabled =
      userConfig && typeof userConfig.tears_enabled === 'boolean' ? userConfig.tears_enabled : true;
    let coinDropEnabled =
      userConfig && typeof userConfig.coin_drop_enabled === 'boolean' ? userConfig.coin_drop_enabled : true;
    let startupFluteEnabled =
      userConfig && typeof userConfig.startupFluteEnabled === 'boolean' ? userConfig.startupFluteEnabled : true;
    let hourlyChimeEnabled =
      userConfig && typeof userConfig.hourlyChimeEnabled === 'boolean' ? userConfig.hourlyChimeEnabled : true;
    let sedentaryReminderEnabled =
      userConfig && typeof userConfig.sedentaryReminderEnabled === 'boolean'
        ? userConfig.sedentaryReminderEnabled
        : true;
    let configuredSkin = normalizeSkin(userConfig && userConfig.skin);
    let activeSkin =
      typeof spriteLoader.resolveSkinId === 'function'
        ? spriteLoader.resolveSkinId(configuredSkin)
        : configuredSkin;

    // 双击小羊皮纸 3-Agent 动态活跃看板（100% 鼠标穿透，绝不加入命中集合）
    const parchmentState = {
      visible: false,
      loading: false,
      agents: [],
      updatedAt: 0,
    };
    let parchmentRefreshTimer = null;
    let parchmentRefreshSeq = 0;
    let lastSyncedParchment = {
      visible: false,
      x: Number.NaN,
      y: Number.NaN,
      hitRadius: Number.NaN,
    };

    function syncParchmentToMain(force = false) {
      if (!bridge || typeof bridge.syncParchmentState !== 'function') return;
      const visible = Boolean(parchmentState.visible);
      const px = Math.round(currentPet.x);
      const py = Math.round(currentPet.y);
      const hr = Math.round(currentPet.hitRadius);

      if (!force) {
        if (visible !== lastSyncedParchment.visible) {
          // 显隐变化必须同步
        } else if (!visible) {
          return;
        } else if (
          Math.hypot(px - lastSyncedParchment.x, py - lastSyncedParchment.y) < 2 &&
          hr === lastSyncedParchment.hitRadius
        ) {
          return;
        }
      }

      lastSyncedParchment = { visible, x: px, y: py, hitRadius: hr };
      bridge.syncParchmentState({
        visible,
        pet: { x: px, y: py, hitRadius: hr },
      });
    }

    async function refreshAgentParchment(force = false) {
      if (!bridge || typeof bridge.getAgentQuota !== 'function') {
        parchmentState.loading = false;
        return;
      }
      const seq = parchmentRefreshSeq;
      try {
        const res = await bridge.getAgentQuota({ force });
        if (seq !== parchmentRefreshSeq || !parchmentState.visible) return;
        if (res && typeof res === 'object') {
          parchmentState.agents = Array.isArray(res.agents) ? res.agents : [];
          parchmentState.updatedAt = Number.isFinite(res.updatedAt) ? res.updatedAt : Date.now();
        }
      } catch (_err) {
        /* 隔离降级，不弹窗不报错 */
      } finally {
        if (seq === parchmentRefreshSeq) {
          parchmentState.loading = false;
        }
      }
    }

    function closeAgentParchment(playSfx = false) {
      parchmentRefreshSeq += 1;
      if (parchmentRefreshTimer !== null) {
        window.clearInterval(parchmentRefreshTimer);
        parchmentRefreshTimer = null;
      }
      const wasVisible = parchmentState.visible;
      parchmentState.visible = false;
      parchmentState.loading = false;
      syncParchmentToMain(true);
      if (playSfx && wasVisible) {
        if (!audioManager.play('menu_note_hide')) {
          audioManager.play('paper_out');
        }
      }
    }

    function toggleAgentParchment() {
      if (parchmentState.visible) {
        closeAgentParchment(true);
        return;
      }
      parchmentRefreshSeq += 1;
      parchmentState.visible = true;
      parchmentState.loading = parchmentState.agents.length === 0;
      if (!audioManager.play('menu_note_appear')) {
        audioManager.play('paper_in');
      }
      syncParchmentToMain(true);
      refreshAgentParchment(true);
      if (parchmentRefreshTimer !== null) {
        window.clearInterval(parchmentRefreshTimer);
      }
      parchmentRefreshTimer = window.setInterval(() => {
        if (parchmentState.visible) {
          refreshAgentParchment(false);
        }
      }, 15000);
    }

    const readViewport = () => ({
      width: Math.max(1, Math.round(window.innerWidth || 1)),
      height: Math.max(1, Math.round(window.innerHeight || 1)),
      dpr: Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1,
    });

    let viewport = readViewport();
    let workArea =
      assetBundle && assetBundle.workArea && typeof assetBundle.workArea === 'object'
        ? assetBundle.workArea
        : { x: 0, y: 0, width: viewport.width, height: viewport.height };

    const renderer = new ns.Renderer(canvas, {
      logicalWidth: viewport.width,
      logicalHeight: viewport.height,
      dpr: viewport.dpr,
    });

    const bulletPool = new ns.BulletPool({
      eventBus,
      config: bulletPoolConfig,
    });

    const coinPool = ns.CoinPool
      ? new ns.CoinPool({
          eventBus,
          config: coinsConfig,
        })
      : null;

    let economySnapshot =
      userConfig && userConfig.economy && typeof userConfig.economy === 'object'
        ? Object.assign({}, userConfig.economy)
        : { coins: 0, keys: 0, has_deep_pockets: false, xp: 0, level: 1, vitality: 80, fullness: 80, mood: 80, luck: 0 };

    let collectedItemIds = normalizeIntegerIdList(
      userConfig && userConfig.basement && userConfig.basement.collected_item_ids
    );
    let disabledInteractiveIds = normalizeIntegerIdList(
      userConfig && userConfig.disabled_interactive_ids
    );
    let activeTearMods = computeActiveTearMods(collectedItemIds, disabledInteractiveIds);
    if (typeof bulletPool.setTearMods === 'function') {
      bulletPool.setTearMods(activeTearMods);
    }

    function getEffectiveLuck() {
      if (ns.economy && typeof ns.economy.computeEffectiveLuck === 'function') {
        return ns.economy.computeEffectiveLuck(economySnapshot);
      }
      return Number.isFinite(economySnapshot.luck) ? Math.max(0, economySnapshot.luck) : 0;
    }

    function getActiveTearTheme() {
      if (typeof spriteLoader.getSkinTearTheme === 'function') {
        return spriteLoader.getSkinTearTheme(activeSkin);
      }
      return 'red';
    }

    const debugHud = new ns.DebugHud({ eventBus, initialVisible: false, maxLogs: 6 });
    const passThrough = new PassThroughController(bridge);
    const pressFeedback = new PressFeedbackController();
    const fluteMode = new ns.FluteMode({ eventBus, config: fluteConfig });
    const pomodoro = new ns.Pomodoro({ eventBus, config: pomodoroConfig });
    const contextMenu = new ns.ContextMenu({ eventBus });

    // v1.0.1-A：启动溜溜笛一次性状态 + 头顶 4000ms 轻提醒提示 + 拖拽叫声防抖器
    const remindersApi = ns.reminders || null;
    const dragSoundController =
      remindersApi && typeof remindersApi.DragSoundController === 'function'
        ? new remindersApi.DragSoundController({
            cooldownMs: remindersApi.DRAG_SFX_COOLDOWN_MS,
            volumeScale: remindersApi.DRAG_SFX_VOLUME_SCALE,
            sfxName: 'flute',
          })
        : null;
    let startupFluteAttempted = false;
    let startupFlutePlayedCount = 0;
    let startupDisableEnv = false;
    const reminderHint = {
      active: false,
      type: '',
      text: '',
      startedAt: 0,
      durationMs: remindersApi ? remindersApi.REMINDER_HINT_DURATION_MS : 4000,
      alpha: 0,
    };

    async function tryPlayStartupFluteOnce() {
      if (startupFluteAttempted) return { played: false, reason: 'already_attempted' };
      const canPlay =
        remindersApi && typeof remindersApi.shouldPlayStartupFlute === 'function'
          ? remindersApi.shouldPlayStartupFlute({
              startupFluteEnabled,
              muted,
              isSpared: fluteMode.isSpared(),
              isPetVisible: stateMachine.isPetVisible(),
              alreadyPlayed: startupFluteAttempted,
              disableStartupSfx: startupDisableEnv,
            })
          : Boolean(startupFluteEnabled && !muted && !fluteMode.isSpared() && !startupDisableEnv);
      startupFluteAttempted = true;
      if (!canPlay) {
        return { played: false, reason: 'skipped' };
      }

      if (bridge && typeof bridge.consumeStartupFlute === 'function') {
        try {
          const res = await bridge.consumeStartupFlute();
          if (!res || !res.allowed) {
            return { played: false, reason: (res && res.reason) || 'denied' };
          }
        } catch (_err) {
          return { played: false, reason: 'ipc_error' };
        }
      }

      if (muted || fluteMode.isSpared()) {
        return { played: false, reason: 'state_changed' };
      }
      audioManager.unlock();
      const ok = audioManager.play('flute');
      if (ok) {
        startupFlutePlayedCount += 1;
      }
      return { played: ok, reason: ok ? 'played' : 'audio_unavailable' };
    }

    function handleReminderNotification(type, payload = null, nowMs = performance.now()) {
      const skip =
        remindersApi && typeof remindersApi.shouldSkipReminderPresentation === 'function'
          ? remindersApi.shouldSkipReminderPresentation({
              muted,
              isSpared: fluteMode.isSpared(),
              isPetInteractive: stateMachine.isPetInteractive(),
              isPetVisible: stateMachine.isPetVisible(),
              fullscreenPaused: Boolean(payload && payload.fullscreenPaused),
              documentHidden: typeof document !== 'undefined' ? Boolean(document.hidden) : false,
            })
          : Boolean(muted || fluteMode.isSpared() || !stateMachine.isPetInteractive() || document.hidden);
      if (skip) {
        return { skipped: true, type };
      }

      audioManager.unlock();
      audioManager.play('flute');
      if (typeof stateMachine.triggerReminderAction === 'function') {
        stateMachine.triggerReminderAction();
      }
      const fallbackLabel =
        type === 'hourly'
          ? remindersApi && typeof remindersApi.formatHourLabel === 'function'
            ? remindersApi.formatHourLabel(Date.now())
            : '00:00'
          : '动一动~';
      const label =
        payload && typeof payload.label === 'string' && payload.label.trim().length > 0
          ? payload.label.trim()
          : fallbackLabel;

      reminderHint.active = true;
      reminderHint.type = type;
      reminderHint.text = label;
      reminderHint.startedAt = nowMs;
      reminderHint.durationMs = remindersApi ? remindersApi.REMINDER_HINT_DURATION_MS : 4000;
      reminderHint.alpha = 0.05;
      return { skipped: false, type, text: label };
    }

    // 启动恢复保存的位置（按当前显示器可视区域夹紧，严防换分辨率/拆副屏丢屏）
    const initialRawPos =
      userConfig &&
      userConfig.position &&
      Number.isFinite(userConfig.position.x) &&
      Number.isFinite(userConfig.position.y)
        ? { x: userConfig.position.x, y: userConfig.position.y }
        : { x: Math.round(viewport.width / 2), y: Math.round(viewport.height / 2) };

    let anchor = clampAnchor(initialRawPos, viewport.width, viewport.height, metrics.clampMargin);
    let orbitAngle = 0;
    let orbitBlend = 1;
    let capturedPointerId = null;
    let lastPointerActivityAt = 0;
    let lockStartedAt = 0;
    let lastDragHeartbeatAt = 0;
    const activePressedPointers = new Set();

    const mouse = {
      x: Number.NaN,
      y: Number.NaN,
      inside: false,
    };

    const currentPet = {
      x: anchor.x + IDLE_ORBIT_RADIUS_PX,
      y: anchor.y,
      scale: metrics.scale,
      bodyRadius: metrics.bodyRadius,
      hitRadius: metrics.hitRadius,
      facingX: 0,
      facingY: 1,
    };

    const renderAssets = spriteLoader.getRenderAssets();
    renderAssets.uiOptionsMenuImage =
      spriteLoader.images && spriteLoader.images.uiOptionsMenu ? spriteLoader.images.uiOptionsMenu : null;
    renderAssets.adjustor1Frames =
      typeof ns.parseAdjustor1FramesFromAnm2 === 'function'
        ? ns.parseAdjustor1FramesFromAnm2(assetBundle && assetBundle.anm2 ? assetBundle.anm2.optionsMenu : '')
        : ns.DEFAULT_ADJUSTOR1_FRAMES || null;
    renderAssets.bmfont = bmfont;

    // ======================== 防抖配置持久化 ========================
    let pendingConfigPatch = null;
    let configSaveTimer = null;

    function flushConfigSave() {
      if (configSaveTimer !== null) {
        window.clearTimeout(configSaveTimer);
        configSaveTimer = null;
      }
      if (!pendingConfigPatch) return;
      const patch = pendingConfigPatch;
      pendingConfigPatch = null;
      if (bridge && typeof bridge.saveConfig === 'function') {
        bridge.saveConfig(patch).catch(() => {});
      }
    }

    function scheduleConfigSave(patch, immediate = false) {
      if (!patch || typeof patch !== 'object') return;
      pendingConfigPatch = Object.assign(pendingConfigPatch || {}, patch);
      if (immediate) {
        flushConfigSave();
        return;
      }
      if (configSaveTimer !== null) {
        window.clearTimeout(configSaveTimer);
      }
      configSaveTimer = window.setTimeout(() => {
        configSaveTimer = null;
        flushConfigSave();
      }, CONFIG_SAVE_DEBOUNCE_MS);
    }

    const stateMachine = new ns.PetStateMachine({
      eventBus,
      skillsConfig,
      eggConfig,
      pomodoroConfig,
      fluteConfig,
      idleActionsConfig,
      anm2Data: spriteLoader.babyPlumAnm2,
      enableSkills: true,
      getAnchor: () => ({ x: anchor.x, y: anchor.y }),
      getPetCenter: () => ({ x: currentPet.x, y: currentPet.y }),
      getMousePosition: () =>
        mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y)
          ? { x: mouse.x, y: mouse.y }
          : null,
      getGroundOffsetY: () => metrics.groundOffsetY,
      getViewportBounds: () => ({
        width: viewport.width,
        height: viewport.height,
        margin: metrics.clampMargin,
      }),
      getTearTheme: () => getActiveTearTheme(),
      tearMods: activeTearMods,
      onPositionChange: (pos) => {
        if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
        anchor = clampAnchor(pos, viewport.width, viewport.height, metrics.clampMargin);
        orbitBlend = 0;
        currentPet.x = anchor.x;
        currentPet.y = anchor.y;
      },
      onSpawnBullet: (spec) => {
        if (!tearsEnabled) return;
        bulletPool.spawnBullet(spec);
      },
      onSpawnStain: (spec) => {
        if (!tearsEnabled) return;
        bulletPool.spawnStain(spec);
      },
      onSpawnSmoke: (spec) => {
        bulletPool.spawnSmokeBurst(spec);
      },
      onSpawnCoin: (spec) => {
        if (!spec || fluteMode.isSpared()) return;
        if (!coinDropEnabled) {
          const resolved = coinPool
            ? coinPool.resolveCoinSpec(Object.assign({}, spec, { luck: getEffectiveLuck() }))
            : { kind: spec.kind === 'dime' || spec.kind === 'nickel' ? spec.kind : 'penny', value: 1 };
          if (bridge && typeof bridge.earnCoins === 'function') {
            bridge.earnCoins({
              source: 'auto',
              kind: resolved.kind,
            });
          }
          return;
        }
        if (!coinPool) return;
        coinPool.spawnCoin(
          Object.assign({}, spec, {
            workArea,
            viewport,
            luck: getEffectiveLuck(),
          })
        );
      },
      onQuitReady: () => {
        flushConfigSave();
        if (bridge && typeof bridge.requestQuit === 'function') {
          bridge.requestQuit({ immediate: true });
        }
      },
    });

    // 首次启动播放一次原版 Descend 降落登场
    stateMachine.playIntroDescend();

    function syncActiveTearMods() {
      activeTearMods = computeActiveTearMods(collectedItemIds, disabledInteractiveIds);
      if (typeof stateMachine.setTearMods === 'function') {
        stateMachine.setTearMods(activeTearMods);
      }
      if (typeof bulletPool.setTearMods === 'function') {
        bulletPool.setTearMods(activeTearMods);
      }
    }
    syncActiveTearMods();

    function getActiveFluteTarget() {
      return fluteMode.getFluteTarget(viewport, workArea);
    }

    /**
     * 获取当前状态下所有有效的鼠标捕获命中圆（有限集合 <= 13：宠物/溜溜笛 + 活跃硬币池）：
     *   - 溜溜笛收起态：仅右下角溜溜笛图标区域（硬币已清场）；
     *   - 正常活动态：存活可拾取硬币 + 宠物本体（若可交互）；
     *   - 不可交互态且无存活硬币：空数组（全屏 THROUGH）。
     */
    function getActiveHitTargets() {
      if (fluteMode.isFluteVisible()) {
        const flute = getActiveFluteTarget();
        return [{ x: flute.x, y: flute.y, hitRadius: flute.hitRadius, kind: 'flute' }];
      }
      const targets = [];
      if (coinPool) {
        const coinTargets = coinPool.getHitTargets();
        for (let i = 0; i < coinTargets.length; i += 1) {
          targets.push(coinTargets[i]);
        }
      }
      if (stateMachine.isPetInteractive()) {
        targets.push({ x: currentPet.x, y: currentPet.y, hitRadius: currentPet.hitRadius, kind: 'pet' });
      }
      return targets;
    }

    function getPrimaryPanelTarget() {
      // 溜溜笛态严格禁用右键开面板，仅保留左键直接召回
      if (fluteMode.isFluteVisible()) return null;
      if (!stateMachine.isPetInteractive()) return null;
      return { x: currentPet.x, y: currentPet.y, hitRadius: currentPet.hitRadius, kind: 'pet' };
    }

    function updatePetTransform() {
      const petState = stateMachine.getState();

      if (petState !== 'idle') {
        currentPet.x = anchor.x;
        currentPet.y = anchor.y;
        currentPet.facingX = 0;
        currentPet.facingY = 0;
        return;
      }

      const effectiveRadius = IDLE_ORBIT_RADIUS_PX * orbitBlend;
      const pos = computeOrbitPosition(anchor, orbitAngle, effectiveRadius);
      currentPet.x = pos.x;
      currentPet.y = pos.y;
      currentPet.facingX = pos.facingX;
      currentPet.facingY = pos.facingY;
    }

    function applyScale(nextScale) {
      metrics = computeScaleMetrics(nextScale, hasSprite);
      currentPet.scale = metrics.scale;
      currentPet.bodyRadius = metrics.bodyRadius;
      currentPet.hitRadius = metrics.hitRadius;
      anchor = clampAnchor(anchor, viewport.width, viewport.height, metrics.clampMargin);
      updatePetTransform();
      passThrough.evaluate(mouse, getActiveHitTargets());
    }

    function applySkin(nextSkin) {
      configuredSkin = normalizeSkin(nextSkin);
      activeSkin =
        typeof spriteLoader.resolveSkinId === 'function'
          ? spriteLoader.resolveSkinId(configuredSkin)
          : configuredSkin;
    }

    function syncTrayStateNow() {
      if (bridge && typeof bridge.syncTrayState === 'function') {
        bridge.syncTrayState({
          isSpared: fluteMode.isSpared(),
          muted,
          skin: configuredSkin,
        });
      }
    }

    function buildPanelStateSnapshot(nowMs = performance.now()) {
      return {
        skin: configuredSkin,
        effectiveSkin: activeSkin,
        scale: metrics.scale,
        muted,
        sfxVolume,
        tearsEnabled,
        coinDropEnabled,
        hudVisible: debugHud.isVisible(),
        petState: stateMachine.getState(),
        stateLabel: stateMachine.getStateLabel(),
        isSpared: fluteMode.isSpared(),
        fluteVisible: fluteMode.isFluteVisible(),
        petInteractive: stateMachine.isPetInteractive(),
        anchor: { x: Math.round(anchor.x), y: Math.round(anchor.y) },
        pomodoro: pomodoro.getStatus(nowMs),
      };
    }

    function syncPanelStateNow(nowMs = performance.now(), extra = null) {
      if (bridge && typeof bridge.syncPanelState === 'function') {
        const snap = buildPanelStateSnapshot(nowMs);
        if (extra && typeof extra === 'object') {
          Object.assign(snap, extra);
        }
        bridge.syncPanelState(snap);
      }
    }

    function releaseCapturedPointer() {
      if (capturedPointerId === null) return;
      const pid = capturedPointerId;
      capturedPointerId = null;
      try {
        if (typeof canvas.hasPointerCapture === 'function' && canvas.hasPointerCapture(pid)) {
          canvas.releasePointerCapture(pid);
        }
      } catch (_error) {
        /* 指针已释放时静默忽略 */
      }
    }

    /**
     * 全局按下态保护：左键/右键自 pointerdown 起严格锁住 CAPTURE 并捕获指针，
     * 在收到对应 pointerup / pointercancel 前绝不提前恢复 THROUGH。
     */
    function beginPointerPress(event) {
      if (!event || (event.button !== 0 && event.button !== 2)) return;
      const nowPerf = performance.now();
      lastPointerActivityAt = nowPerf;
      if (!passThrough.isLocked() || lockStartedAt <= 0) {
        lockStartedAt = nowPerf;
      }
      lastDragHeartbeatAt = nowPerf;
      const pid = Number.isFinite(event.pointerId) ? event.pointerId : 0;
      activePressedPointers.add(pid);
      passThrough.setPressLock(true, mouse, getActiveHitTargets());
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(pid);
          capturedPointerId = pid;
        } catch (_error) {
          /* 部分环境忽略捕获失败 */
        }
      }
    }

    function endPointerPress(pointerId) {
      if (Number.isFinite(pointerId)) {
        activePressedPointers.delete(pointerId);
      } else {
        activePressedPointers.clear();
      }
      if (activePressedPointers.size === 0) {
        releaseCapturedPointer();
        pressFeedback.release();
        if (!passThrough.isDragLocked()) {
          lockStartedAt = 0;
        }
        passThrough.setPressLock(false, mouse, getActiveHitTargets());
      }
    }

    function clearAllPointerPresses() {
      activePressedPointers.clear();
      releaseCapturedPointer();
      pressFeedback.release();
      lockStartedAt = 0;
      passThrough.setPressLock(false);
    }

    function clearPointerPressesSilently() {
      activePressedPointers.clear();
      releaseCapturedPointer();
      pressFeedback.release();
      lockStartedAt = 0;
    }

    const inputRouter = new ns.InputRouter({
      eventBus,
      gestureConfig,
      getAnchor: () => ({ x: anchor.x, y: anchor.y }),
      getDragOrigin: () => ({ x: currentPet.x, y: currentPet.y }),
      getPetCenter: () => ({ x: currentPet.x, y: currentPet.y }),
      isInteractionAllowed: () => stateMachine.isPetInteractive() && !fluteMode.isFluteVisible(),
      isHit: (x, y) => isPointInCircle(x, y, currentPet.x, currentPet.y, currentPet.hitRadius),
      clampAnchor: (pos) => clampAnchor(pos, viewport.width, viewport.height, metrics.clampMargin),
      onDragMove: (clampedPos) => {
        anchor = { x: clampedPos.x, y: clampedPos.y };
        orbitBlend = 0;
        updatePetTransform();
      },
      onDragLockChange: (locked) => {
        if (locked) {
          if (!passThrough.isLocked() || lockStartedAt <= 0) {
            lockStartedAt = performance.now();
          }
        } else if (!passThrough.isPressLocked()) {
          lockStartedAt = 0;
        }
        passThrough.setDragLock(locked, mouse, getActiveHitTargets());
      },
    });

    function syncViewportIfNeeded() {
      const next = readViewport();
      if (
        next.width !== viewport.width ||
        next.height !== viewport.height ||
        next.dpr !== viewport.dpr
      ) {
        viewport = next;
        renderer.resize(viewport.width, viewport.height, viewport.dpr);
        anchor = clampAnchor(anchor, viewport.width, viewport.height, metrics.clampMargin);
        updatePetTransform();
        passThrough.evaluate(mouse, getActiveHitTargets());
      }
    }

    function resetAnchorToCenter() {
      stateMachine.interrupt('tray-reset');
      inputRouter.cancel();
      clearAllPointerPresses();
      syncViewportIfNeeded();
      anchor = {
        x: Math.round(viewport.width / 2),
        y: Math.round(viewport.height / 2),
      };
      orbitBlend = 1;
      updatePetTransform();
      passThrough.evaluate(mouse, getActiveHitTargets());
      syncTrayStateNow();
      syncPanelStateNow();
      scheduleConfigSave({ position: { x: anchor.x, y: anchor.y } }, true);
    }

    function handlePointerCoordinates(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        if (!passThrough.isLocked()) {
          mouse.inside = false;
          passThrough.forceThrough({ reason: 'invalid-coords' });
        }
        return;
      }

      const inBounds = x >= 0 && y >= 0 && x < viewport.width && y < viewport.height;
      mouse.x = x;
      mouse.y = y;
      mouse.inside = inBounds;

      if (!inBounds && !passThrough.isLocked()) {
        passThrough.forceThrough({ reason: 'coords-out-of-bounds' });
        return;
      }

      passThrough.evaluate(mouse, getActiveHitTargets());
    }

    function onPointerDown(event) {
      lastPointerActivityAt = performance.now();
      audioManager.unlock();
      guardStalePressBeforePointerDown({
        event,
        inputRouter,
        passThrough,
        clearAllPointerPresses,
      });
      handlePointerCoordinates(event.clientX, event.clientY);

      // 溜溜笛收起态：仅处理左键点击右下角笛子直接召回，严格忽略右键
      if (fluteMode.isFluteVisible()) {
        if (event.button !== 0) return;
        const flute = getActiveFluteTarget();
        if (isPointInCircle(event.clientX, event.clientY, flute.x, flute.y, flute.hitRadius)) {
          beginPointerPress(event);
          inputRouter.cancel();
          fluteMode.requestSummon('click', performance.now());
        }
        return;
      }

      // M5.1 硬币拾取优先级严格高于宠物手势：命中硬币立刻拾取并锁住按下态直到 pointerup，绝不漏点击到底层视频
      if (event.button === 0 && coinPool) {
        const picked = coinPool.collectCoinAt(event.clientX, event.clientY, performance.now());
        if (picked) {
          beginPointerPress(event);
          inputRouter.cancel();
          if (bridge && typeof bridge.earnCoins === 'function') {
            bridge.earnCoins({
              source: 'pickup',
              kind: picked.kind,
              amount: picked.value,
            });
          }
          return;
        }
      }

      if (!stateMachine.isPetInteractive()) return;

      // 右键命中宠物：开启全局按下态保护至 pointerup，避免右键抬起漏进底层窗口
      if (
        event.button === 2 &&
        isPointInCircle(event.clientX, event.clientY, currentPet.x, currentPet.y, currentPet.hitRadius)
      ) {
        beginPointerPress(event);
        return;
      }

      // 台球反弹飞行中左键命中宠物：0ms 立刻刹停进入 Attack3End 收尾（保持按下态保护至 pointerup）
      if (
        event.button === 0 &&
        stateMachine.getState() === 'bounce' &&
        isPointInCircle(event.clientX, event.clientY, currentPet.x, currentPet.y, currentPet.hitRadius)
      ) {
        beginPointerPress(event);
        pressFeedback.pressDown();
        inputRouter.cancel();
        stateMachine.brakeBounce(performance.now());
        orbitBlend = 0;
        updatePetTransform();
        return;
      }

      const accepted = inputRouter.handlePointerDown({
        x: event.clientX,
        y: event.clientY,
        button: event.button,
        pointerId: event.pointerId,
        timestamp: performance.now(),
      });
      if (accepted) {
        pressFeedback.pressDown();
        beginPointerPress(event);
      }
    }

    function onMouseMove(event) {
      handlePointerCoordinates(event.clientX, event.clientY);
    }

    function onPointerMove(event) {
      const nowPerf = performance.now();
      const buttonsActive = typeof event.buttons === 'number' && (event.buttons & 3) !== 0;
      if (buttonsActive) {
        lastPointerActivityAt = nowPerf;
        if (passThrough.isLocked() && nowPerf - lastDragHeartbeatAt >= DRAG_HEARTBEAT_INTERVAL_MS) {
          lastDragHeartbeatAt = nowPerf;
          passThrough.sendDragHeartbeat();
        }
      }
      handlePointerCoordinates(event.clientX, event.clientY);
      inputRouter.handlePointerMove({
        x: event.clientX,
        y: event.clientY,
        pointerId: event.pointerId,
        buttons: event.buttons,
        timestamp: nowPerf,
      });
      // 若鼠标左右键物理上均已松开（buttons 低两位为 0），说明系统遗漏了 pointerup，立即兜底释放按下与拖拽锁
      if (
        typeof event.buttons === 'number' &&
        (event.buttons & 3) === 0 &&
        (activePressedPointers.size > 0 ||
          inputRouter.isDragging() ||
          inputRouter.isPressing() ||
          passThrough.isLocked())
      ) {
        if (inputRouter.isDragging() || inputRouter.isPressing()) {
          inputRouter.cancel();
        }
        clearAllPointerPresses();
        passThrough.evaluate(mouse, getActiveHitTargets());
      }
    }

    function onPointerUp(event) {
      lastPointerActivityAt = performance.now();
      if (!event || event.button === 0) {
        pressFeedback.release();
      }
      inputRouter.handlePointerUp({
        x: event.clientX,
        y: event.clientY,
        button: event.button,
        pointerId: event.pointerId,
        timestamp: performance.now(),
      });

      endPointerPress(event.pointerId);
      handlePointerCoordinates(event.clientX, event.clientY);
    }

    function onPointerCancel() {
      lastPointerActivityAt = performance.now();
      inputRouter.cancel();
      clearAllPointerPresses();
      passThrough.evaluate(mouse, getActiveHitTargets());
    }

    function onLostPointerCapture(event) {
      const pid = event && Number.isFinite(event.pointerId) ? event.pointerId : null;
      if (pid === null || capturedPointerId === pid) {
        capturedPointerId = null;
      }
      const hasActivePress =
        (pid !== null && activePressedPointers.has(pid)) ||
        activePressedPointers.size > 0 ||
        inputRouter.isDragging() ||
        inputRouter.isPressing() ||
        passThrough.isLocked();
      if (!hasActivePress) return;

      // 系统抢焦/浏览器语音浮层导致失捕获时，无论底层是否上报陈旧 event.buttons，均直接清理按压锁并取消活跃按压
      if (pid !== null) {
        activePressedPointers.delete(pid);
      }
      if (typeof inputRouter.cancelActivePress === 'function') {
        inputRouter.cancelActivePress();
      } else {
        inputRouter.cancel();
      }
      clearAllPointerPresses();
      passThrough.evaluate(mouse, getActiveHitTargets());
    }

    function onWindowMouseUp(event) {
      lastPointerActivityAt = performance.now();
      const hasStuckPress =
        activePressedPointers.size > 0 ||
        passThrough.isLocked() ||
        inputRouter.isDragging() ||
        inputRouter.isPressing();
      if (!hasStuckPress) return;

      if (typeof inputRouter.cancelActivePress === 'function') {
        inputRouter.cancelActivePress();
      } else {
        inputRouter.cancel();
      }
      clearAllPointerPresses();
      if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        handlePointerCoordinates(event.clientX, event.clientY);
      } else {
        passThrough.evaluate(mouse, getActiveHitTargets());
      }
    }

    function onContextMenu(event) {
      event.preventDefault();
      // 糖梅笛态严格禁用右键（严禁弹出控制面板或原生右键菜单）
      if (fluteMode.isFluteVisible()) {
        return;
      }
      audioManager.unlock();
      handlePointerCoordinates(event.clientX, event.clientY);

      const target = getPrimaryPanelTarget();
      if (!target || !isPointInCircle(event.clientX, event.clientY, target.x, target.y, target.hitRadius)) {
        return;
      }

      inputRouter.cancel();
      clearAllPointerPresses();
      syncPanelStateNow(performance.now());

      if (bridge && typeof bridge.openPanel === 'function') {
        passThrough.forceThrough({ reason: 'panel-open', notifyMain: true, forceSend: true });
        bridge.openPanel({ x: Math.round(target.x), y: Math.round(target.y) });
      } else if (bridge && typeof bridge.showContextMenu === 'function') {
        const descriptor = contextMenu.buildMenuDescriptor({
          scale: metrics.scale,
          skin: configuredSkin,
          muted,
          isSpared: fluteMode.isSpared(),
          pomodoroStatus: pomodoro.getStatus(performance.now()),
        });
        bridge.showContextMenu(descriptor);
      }
    }

    function onWindowBlur() {
      // 失焦只结束拖拽与待定指针计时器、恢复 THROUGH；严禁打断自主招式与演出
      inputRouter.cancel();
      clearAllPointerPresses();
      mouse.inside = false;
      passThrough.forceThrough({ reason: 'window-blur', notifyMain: true, forceSend: true });
    }

    function onDocumentMouseLeave() {
      if (passThrough.isLocked()) return;
      mouse.inside = false;
      passThrough.forceThrough({ reason: 'document-mouseleave', notifyMain: true });
    }

    function onWindowMouseOut(event) {
      if (passThrough.isLocked()) return;
      if (!event.relatedTarget) {
        mouse.inside = false;
        passThrough.forceThrough({ reason: 'window-mouseout', notifyMain: true });
      }
    }

    function onVisibilityChange() {
      if (document.hidden) {
        inputRouter.cancel();
        clearAllPointerPresses();
        mouse.inside = false;
        passThrough.forceThrough({ reason: 'document-hidden', notifyMain: true, forceSend: true });
      }
    }

    function onWindowResize() {
      syncViewportIfNeeded();
    }

    function onKeyDown(event) {
      if (event && event.key === 'Escape' && parchmentState.visible) {
        closeAgentParchment(true);
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('lostpointercapture', onLostPointerCapture);
    window.addEventListener('mousemove', onMouseMove, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('mouseup', onWindowMouseUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('mouseout', onWindowMouseOut);
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mouseleave', onDocumentMouseLeave);
    document.addEventListener('visibilitychange', onVisibilityChange);

    // ======================== 总线订阅（M4 事件闭环） ========================
    const unsubscribers = [];

    unsubscribers.push(
      eventBus.on('audio:play', (payload) => {
        if (payload && typeof payload.name === 'string') {
          audioManager.play(payload.name);
        }
      }),

      eventBus.on('scale:change', (payload) => {
        if (payload && VALID_SCALES.includes(payload.scale)) {
          applyScale(payload.scale);
          syncPanelStateNow();
        }
      }),

      eventBus.on('skin:change', (payload) => {
        if (payload && VALID_SKINS.includes(payload.skin)) {
          applySkin(payload.skin);
          syncTrayStateNow();
          syncPanelStateNow();
        }
      }),

      eventBus.on('hud:toggle', () => {
        syncPanelStateNow();
      }),

      eventBus.on('pomodoro:start', () => {
        syncPanelStateNow();
      }),

      eventBus.on('pomodoro:cancel', () => {
        syncPanelStateNow();
      }),

      eventBus.on('pomodoro:finish', (payload) => {
        if (bridge && typeof bridge.earnCoins === 'function' && payload && typeof payload.mode === 'string') {
          bridge.earnCoins({
            source: 'timer',
            mode: payload.mode,
            minutes: Number.isFinite(payload.minutes) ? payload.minutes : null,
          });
        }
        syncPanelStateNow();
      }),

      eventBus.on('pet:double_click', () => {
        if (!stateMachine.isPetInteractive() || fluteMode.isFluteVisible()) return;
        toggleAgentParchment();
      }),

      eventBus.on('config:change_request', (payload) => {
        if (!payload || !payload.patch || typeof payload.patch !== 'object') return;
        const patch = payload.patch;
        if (typeof patch.muted === 'boolean') {
          muted = patch.muted;
          audioManager.setMuted(muted);
        }
        if (typeof patch.sfx_volume === 'number' && Number.isFinite(patch.sfx_volume)) {
          sfxVolume = normalizeSfxVolume(patch.sfx_volume, sfxVolume);
          audioManager.setVolume(sfxVolume);
        }
        if (typeof patch.tears_enabled === 'boolean') {
          tearsEnabled = patch.tears_enabled;
          if (!tearsEnabled) {
            bulletPool.clearTears();
          }
        }
        if (typeof patch.coin_drop_enabled === 'boolean') {
          const prevCoinDrop = coinDropEnabled;
          coinDropEnabled = patch.coin_drop_enabled;
          if (prevCoinDrop && !coinDropEnabled && coinPool) {
            const drained = coinPool.drainUncollectedCoins();
            passThrough.evaluate(mouse, getActiveHitTargets());
            if (drained.count > 0 && bridge && typeof bridge.earnCoins === 'function') {
              bridge.earnCoins({
                source: 'flush',
                penny: drained.byKind.penny,
                nickel: drained.byKind.nickel,
                dime: drained.byKind.dime,
              });
            }
          }
        }
        if (VALID_SCALES.includes(patch.scale) && patch.scale !== metrics.scale) {
          applyScale(patch.scale);
        }
        if (VALID_SKINS.includes(patch.skin) && patch.skin !== configuredSkin) {
          applySkin(patch.skin);
        }
        scheduleConfigSave(patch, Boolean(payload.immediate));
        syncTrayStateNow();
        syncPanelStateNow();
        eventBus.emit('config:changed', {
          config: {
            scale: metrics.scale,
            muted,
            sfx_volume: sfxVolume,
            tears_enabled: tearsEnabled,
            coin_drop_enabled: coinDropEnabled,
            skin: configuredSkin,
            position: { x: Math.round(anchor.x), y: Math.round(anchor.y) },
          },
          timestamp: performance.now(),
        });
      }),

      eventBus.on('tray:reset_position', () => {
        resetAnchorToCenter();
      }),

      eventBus.on('egg:defeat', () => {
        inputRouter.cancel();
        clearAllPointerPresses();
        passThrough.forceThrough({ reason: 'egg-defeat', notifyMain: true });
        syncPanelStateNow();
      }),

      eventBus.on('flute:collapse', () => {
        inputRouter.cancel();
        clearAllPointerPresses();
        closeAgentParchment(false);
        if (coinPool) coinPool.clear();
        passThrough.forceThrough({ reason: 'flute-collapse', notifyMain: true });
        syncTrayStateNow();
        syncPanelStateNow();
      }),

      eventBus.on('flute:summon', () => {
        inputRouter.cancel();
        // 若由鼠标点击溜溜笛触发，保持全局按下态保护至 pointerup 再恢复 THROUGH
        if (activePressedPointers.size === 0) {
          releaseCapturedPointer();
          passThrough.forceThrough({ reason: 'flute-summon', notifyMain: true });
        }
        syncTrayStateNow();
        syncPanelStateNow();
      }),

      eventBus.on('pet:drag_start', () => {
        pressFeedback.release();
        if (dragSoundController) {
          dragSoundController.tryPlay({
            muted,
            nowMs: performance.now(),
            playSfx: (name, opts) => {
              audioManager.unlock();
              return audioManager.play(name, opts);
            },
          });
        }
      }),

      eventBus.on('reminder:config_sync', (payload) => {
        if (!payload || typeof payload !== 'object') return;
        if (payload.key === 'startupFluteEnabled') startupFluteEnabled = Boolean(payload.value);
        else if (payload.key === 'hourlyChimeEnabled') hourlyChimeEnabled = Boolean(payload.value);
        else if (payload.key === 'sedentaryReminderEnabled') sedentaryReminderEnabled = Boolean(payload.value);
      }),

      eventBus.on('pet:hide', (payload) => {
        const isSpared = Boolean(payload && payload.reason === 'spared');
        if (isSpared) {
          if (coinPool) coinPool.clear();
          passThrough.evaluate(mouse, getActiveHitTargets());
        }
        syncTrayStateNow();
        syncPanelStateNow(performance.now(), isSpared ? { forceCursorResync: true } : null);
      }),

      eventBus.on('pet:revive', () => {
        syncPanelStateNow();
      }),

      eventBus.on('pet:drag_end', () => {
        scheduleConfigSave({ position: { x: Math.round(anchor.x), y: Math.round(anchor.y) } }, false);
        syncPanelStateNow();
      }),

      eventBus.on('pet:state_change', (payload) => {
        if (!payload || typeof payload !== 'object') return;
        if (
          payload.to === 'idle' &&
          (payload.from === 'spin' || payload.from === 'bounce' || payload.from === 'slam' || payload.from === 'dragging')
        ) {
          scheduleConfigSave({ position: { x: Math.round(anchor.x), y: Math.round(anchor.y) } }, false);
        }
        if (payload.to === 'idle') {
          syncTrayStateNow();
        }
        syncPanelStateNow();
      }),

      eventBus.on('app:quit_request', () => {
        inputRouter.cancel();
        clearAllPointerPresses();
        closeAgentParchment(false);
        if (coinPool) coinPool.clear();
        passThrough.forceThrough({ reason: 'app-quit', notifyMain: true });
        scheduleConfigSave(
          {
            scale: metrics.scale,
            muted,
            sfx_volume: sfxVolume,
            tears_enabled: tearsEnabled,
            coin_drop_enabled: coinDropEnabled,
            skin: configuredSkin,
            disabled_interactive_ids: disabledInteractiveIds.slice(),
            position: { x: Math.round(anchor.x), y: Math.round(anchor.y) },
          },
          true
        );
        if (bridge && typeof bridge.requestQuit === 'function') {
          const timeoutMs = fluteMode.getConfig().quit_timeout_ms;
          const immediate = fluteMode.isFluteVisible() || !stateMachine.isPetVisible();
          bridge.requestQuit({ immediate, timeoutMs });
        }
      })
    );

    if (bridge) {
      if (typeof bridge.onResetPosition === 'function') {
        unsubscribers.push(
          bridge.onResetPosition(() => {
            resetAnchorToCenter();
          })
        );
      }

      if (typeof bridge.onToggleHud === 'function') {
        unsubscribers.push(
          bridge.onToggleHud(() => {
            const nextVisible = !debugHud.isVisible();
            eventBus.emit('hud:toggle', {
              visible: nextVisible,
              timestamp: performance.now(),
            });
          })
        );
      }

      if (typeof bridge.onContextMenuAction === 'function') {
        unsubscribers.push(
          bridge.onContextMenuAction((payload) => {
            if (!payload || typeof payload.action !== 'string') return;
            contextMenu.dispatchAction(payload.action, payload.value, performance.now());
          })
        );
      }

      if (typeof bridge.onDisplayWorkArea === 'function') {
        unsubscribers.push(
          bridge.onDisplayWorkArea((nextWorkArea) => {
            if (nextWorkArea && typeof nextWorkArea === 'object') {
              workArea = nextWorkArea;
            }
          })
        );
      }

      if (typeof bridge.onForceThrough === 'function') {
        const handleForceThrough = createForceThroughHandler({
          passThrough,
          inputRouter,
          onClearPointerPresses: clearPointerPressesSilently,
          onResetMouse: () => {
            mouse.inside = false;
          },
        });
        unsubscribers.push(bridge.onForceThrough(handleForceThrough));
      }

      if (typeof bridge.onParchmentClose === 'function') {
        unsubscribers.push(
          bridge.onParchmentClose(() => {
            closeAgentParchment(true);
          })
        );
      }

      if (typeof bridge.onPlayUiSfx === 'function') {
        unsubscribers.push(
          bridge.onPlayUiSfx((payload) => {
            if (payload && typeof payload.name === 'string') {
              audioManager.play(payload.name);
            }
          })
        );
      }

      if (typeof bridge.onEconomyUpdated === 'function') {
        unsubscribers.push(
          bridge.onEconomyUpdated((payload) => {
            if (!payload || typeof payload !== 'object') return;
            if (payload.economy && typeof payload.economy === 'object') {
              economySnapshot = Object.assign({}, payload.economy);
            }
            let modsDirty = false;
            if (payload.basement && typeof payload.basement === 'object' && Array.isArray(payload.basement.collected_item_ids)) {
              collectedItemIds = normalizeIntegerIdList(payload.basement.collected_item_ids);
              modsDirty = true;
            }
            if (Array.isArray(payload.disabled_interactive_ids)) {
              disabledInteractiveIds = normalizeIntegerIdList(payload.disabled_interactive_ids);
              modsDirty = true;
            }
            if (modsDirty) {
              syncActiveTearMods();
            }
            eventBus.emit('economy:updated', {
              economy: economySnapshot,
              basement: payload.basement && typeof payload.basement === 'object' ? payload.basement : null,
              disabled_interactive_ids: disabledInteractiveIds.slice(),
              activeTearMods: Object.assign({}, activeTearMods),
              reason: payload.reason || '',
              deltaCoins: payload.deltaCoins || 0,
              message: payload.message || '',
              timestamp: performance.now(),
            });
          })
        );
      }

      if (typeof bridge.onFeedHappy === 'function') {
        unsubscribers.push(
          bridge.onFeedHappy((payload) => {
            eventBus.emit('pet:feed_happy', {
              supplyId: payload && typeof payload.supplyId === 'string' ? payload.supplyId : '',
              supplyName: payload && typeof payload.supplyName === 'string' ? payload.supplyName : '',
              spentCoins: payload && Number.isFinite(payload.spentCoins) ? payload.spentCoins : 0,
              timestamp: performance.now(),
            });
          })
        );
      }

      if (typeof bridge.onMainWindowShown === 'function') {
        unsubscribers.push(
          bridge.onMainWindowShown(() => {
            tryPlayStartupFluteOnce();
          })
        );
      }

      if (typeof bridge.onReminderHourly === 'function') {
        unsubscribers.push(
          bridge.onReminderHourly((payload) => {
            if (!hourlyChimeEnabled) return;
            handleReminderNotification('hourly', payload, performance.now());
          })
        );
      }

      if (typeof bridge.onReminderSedentary === 'function') {
        unsubscribers.push(
          bridge.onReminderSedentary((payload) => {
            if (!sedentaryReminderEnabled) return;
            handleReminderNotification('sedentary', payload, performance.now());
          })
        );
      }

      if (typeof bridge.onWatchdogCursor === 'function') {
        const handleWatchdogCursor = createWatchdogCursorHandler({
          passThrough,
          handlePointerCoordinates,
          inputRouter,
          getLastPointerActivityAt: () => lastPointerActivityAt,
          onStaleLockCleanup: (reason, meta = {}) => {
            // 严格原子解锁：先静默清空锁态与指针计数，再中止未结束的 press/drag（不误杀已松手的待定单击），
            // 杜绝清理途中向主进程误发 ignore=false 后再静默 forceThrough 引发的主/渲反向漂移。
            clearPointerPressesSilently();
            passThrough.resetLocksSilently(reason, {
              preserveSentDragging: meta.mainIgnoreMouse !== true,
            });
            inputRouter.cancelActivePress();
            if (meta.mainIgnoreMouse === true) {
              passThrough.forceThrough({ reason, notifyMain: false });
            }
          },
          onInvalid: () => {
            mouse.inside = false;
            passThrough.forceThrough({ reason: 'watchdog-invalid-cursor', notifyMain: true, forceSend: true });
          },
        });
        unsubscribers.push(bridge.onWatchdogCursor(handleWatchdogCursor));
        // 路径 4 根治：完成 WATCHDOG_CURSOR 订阅后通知主进程重置 THROUGH 去重并立即补发同步
        if (typeof bridge.notifyWatchdogReady === 'function') {
          bridge.notifyWatchdogReady();
        }
      }
    }

    const watchdogInterval = window.setInterval(() => {
      runRendererWatchdogTick({
        passThrough,
        inputRouter,
        mouse,
        documentHidden: document.hidden,
        getActiveHitTargets,
        getLastPointerActivityAt: () => lastPointerActivityAt,
        getLockStartedAt: () => lockStartedAt,
        clearPointerPressesSilently,
        clearAllPointerPresses,
      });
    }, RENDERER_WATCHDOG_MS);

    let rafId = null;
    let isDestroyed = false;
    let lastFrameTime = performance.now();
    let fpsWindowStart = lastFrameTime;
    let fpsFrameCount = 0;
    let currentFps = 60;

    const runFrameSafely = createSafeFrameRunner((now) => {
      const rawDtMs = now - lastFrameTime;
      lastFrameTime = now;
      const safeDtMs = Math.min(MAX_FRAME_DT_MS, Math.max(0, rawDtMs));
      const dtSec = safeDtMs / 1000;

      fpsFrameCount += 1;
      const fpsElapsed = now - fpsWindowStart;
      if (fpsElapsed >= FPS_SAMPLE_WINDOW_MS) {
        currentFps = (fpsFrameCount * 1000) / fpsElapsed;
        fpsFrameCount = 0;
        fpsWindowStart = now;
      }

      syncViewportIfNeeded();

      // 1. 推进 .anm2 时间轴、招式与 M4 演出（饶恕/溜溜笛/击破复活/番茄钟连招）以及按压微缩放回弹
      stateMachine.update(safeDtMs, now);
      const pressScale = pressFeedback.update(dtSec);

      // 2. 推进固定对象池泪弹、水花、烟雾、3 秒血泊淡出与桌面硬币池（CAPTURE / THROUGH 态均传入最新有限光标坐标供弯勺追踪）
      const cursorPos =
        Number.isFinite(mouse.x) && Number.isFinite(mouse.y) ? { x: mouse.x, y: mouse.y } : null;
      bulletPool.update(safeDtMs, viewport, cursorPos);
      if (coinPool) {
        coinPool.update(safeDtMs, now);
      }

      // 3. 待机原地小半径转圈
      const petState = stateMachine.getState();
      if (petState === 'idle' && !inputRouter.isPressing()) {
        orbitAngle = (orbitAngle + dtSec * IDLE_ORBIT_RAD_PER_SEC) % (Math.PI * 2);
        if (orbitBlend < 1) {
          orbitBlend = Math.min(1, orbitBlend + dtSec / ORBIT_RESUME_DURATION_SEC);
        }
      } else if (petState !== 'idle') {
        orbitBlend = 0;
      }
      updatePetTransform();

      // 3.5 小羊皮纸展开期间同步宠物最新命中圆，确保主进程外部点击检测实时精准
      if (parchmentState.visible) {
        syncParchmentToMain(false);
      }

      // 3.6 推进头顶 4000ms 羊皮纸轻提醒提示平滑淡出
      if (reminderHint.active) {
        const hintElapsed = now - reminderHint.startedAt;
        if (hintElapsed >= reminderHint.durationMs) {
          reminderHint.active = false;
          reminderHint.alpha = 0;
        } else {
          reminderHint.alpha =
            remindersApi && typeof remindersApi.computeReminderHintAlpha === 'function'
              ? remindersApi.computeReminderHintAlpha(hintElapsed, reminderHint.durationMs)
              : Math.max(0, 1 - hintElapsed / reminderHint.durationMs);
        }
      }

      // 4. 穿透命中复核（仅宠物/溜溜笛 + 存活硬币参与有限多目标捕获，弹幕/水花/烟雾/血泊/羊皮纸完全穿透）
      const activeTargets = getActiveHitTargets();
      if (mouse.inside || !passThrough.isIgnoring()) {
        passThrough.evaluate(mouse, activeTargets);
      }

      const animState = stateMachine.getAnimationState();
      const effectiveSkin =
        typeof spriteLoader.resolveSkinId === 'function'
          ? spriteLoader.resolveSkinId(activeSkin)
          : activeSkin;
      const anm2Frame =
        typeof spriteLoader.sampleSkinFrame === 'function'
          ? spriteLoader.sampleSkinFrame(effectiveSkin, animState.name, animState.tick, {
              movingUp: animState.movingUp,
              microExpression: animState.microExpression,
            })
          : spriteLoader.sampleBabyPlumFrame(animState.name, animState.tick);
      const spriteImage =
        typeof spriteLoader.getSkinImage === 'function'
          ? spriteLoader.getSkinImage(effectiveSkin)
          : renderAssets.babyplumImage;
      const stateLabel = stateMachine.getStateLabel();
      const fluteTarget = getActiveFluteTarget();
      const fluteHovered =
        fluteTarget.visible &&
        mouse.inside &&
        isPointInCircle(mouse.x, mouse.y, fluteTarget.x, fluteTarget.y, fluteTarget.hitRadius);

      const frame = {
        state: stateLabel,
        animName: animState.name,
        skin: effectiveSkin,
        passThroughMode: passThrough.getMode(),
        fps: currentFps,
        dpr: viewport.dpr,
        muted,
        sfxVolume,
        tearsEnabled,
        coinDropEnabled,
        pomodoro: pomodoro.getStatus(now),
        viewport: { width: viewport.width, height: viewport.height },
        workArea,
        assets: renderAssets,
        anchor: {
          x: anchor.x,
          y: anchor.y,
          orbitRadius: petState === 'idle' ? IDLE_ORBIT_RADIUS_PX : 0,
        },
        pet: {
          x: currentPet.x,
          y: currentPet.y,
          groundX: currentPet.x,
          groundY: currentPet.y + metrics.groundOffsetY,
          scale: currentPet.scale,
          pressScaleX: pressScale.scaleX,
          pressScaleY: pressScale.scaleY,
          bodyRadius: currentPet.bodyRadius,
          hitRadius: currentPet.hitRadius,
          facingX: currentPet.facingX,
          facingY: currentPet.facingY,
          facingFlipX: animState.flipX,
          visible: animState.visible,
          extraLiftPx: animState.extraLiftPx,
          state: stateLabel,
          anm2Frame,
          spriteImage,
          feedback: stateMachine.getActiveFeedback(now),
        },
        flute: {
          x: fluteTarget.x,
          y: fluteTarget.y,
          size: fluteTarget.size,
          hitRadius: fluteTarget.hitRadius,
          visible: fluteTarget.visible,
          hovered: fluteHovered,
        },
        coins: coinPool ? coinPool.getCoinSlots() : [],
        coinTargets: coinPool ? coinPool.getHitTargets() : [],
        walletCoins: Number.isFinite(economySnapshot.coins) ? economySnapshot.coins : 0,
        reminderHint: reminderHint.active
          ? {
              active: true,
              type: reminderHint.type,
              text: reminderHint.text,
              alpha: reminderHint.alpha,
            }
          : null,
        parchment: parchmentState.visible
          ? {
              visible: true,
              loading: parchmentState.loading,
              agents: parchmentState.agents,
              updatedAt: parchmentState.updatedAt,
            }
          : null,
        fx: {
          bullets: bulletPool.getBulletSlots(),
          stains: bulletPool.getStainSlots(),
          splashes: bulletPool.getSplashSlots(),
          smokes: bulletPool.getSmokeSlots(),
          activeBullets: bulletPool.getActiveBulletCount(),
          maxBullets: bulletPool.getMaxBullets(),
          activeStains: bulletPool.getActiveStainCount(),
          activeSplashes: bulletPool.getActiveSplashCount(),
        },
        mouse: {
          x: mouse.x,
          y: mouse.y,
          inside: mouse.inside,
        },
      };

      renderer.render(frame, debugHud);
    });

    function tick(now) {
      if (isDestroyed) return;
      // 始终先预约下一帧再执行本帧逻辑，配合单帧异常隔离，彻底杜绝单帧错误杀掉 rAF 主循环
      rafId = window.requestAnimationFrame(tick);
      runFrameSafely(now);
    }

    updatePetTransform();
    syncTrayStateNow();
    syncPanelStateNow();
    rafId = window.requestAnimationFrame(tick);

    // 首次启动溜溜笛：若主窗口已现身则立即按规则触发 1 次；若处于 --autostart 2500ms 错峰延迟中，则等待 MAIN_WINDOW_SHOWN 通知
    if (bridge && typeof bridge.getStartupState === 'function') {
      bridge
        .getStartupState()
        .then((startupState) => {
          if (!startupState || typeof startupState !== 'object') return;
          startupDisableEnv = Boolean(startupState.disableStartupSfx);
          if (startupState.consumed) {
            startupFluteAttempted = true;
            return;
          }
          if (startupState.shown) {
            tryPlayStartupFluteOnce();
          }
        })
        .catch(() => {});
    } else {
      tryPlayStartupFluteOnce();
    }

    function destroy() {
      isDestroyed = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      closeAgentParchment(false);
      flushConfigSave();
      window.clearInterval(watchdogInterval);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('lostpointercapture', onLostPointerCapture);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('mouseup', onWindowMouseUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('mouseout', onWindowMouseOut);
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mouseleave', onDocumentMouseLeave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      for (const unsub of unsubscribers) {
        try {
          unsub();
        } catch (_error) {
          /* 忽略清理异常 */
        }
      }
      fluteMode.destroy();
      pomodoro.destroy();
      stateMachine.destroy();
      inputRouter.destroy();
      audioManager.stopAll();
      clearAllPointerPresses();
      bulletPool.clear();
      if (coinPool) coinPool.clear();
      debugHud.destroy();
      passThrough.forceThrough({ reason: 'unload', notifyMain: true, forceSend: true });
    }

    window.addEventListener('beforeunload', destroy);

    // 暴露轻量只读状态查询（便于端到端核验静置计时、喂食随机展示、拖拽表情与 5 件泪弹联动闭环）
    ns.petInspect = {
      getState: () => stateMachine.getState(),
      getStateLabel: () => stateMachine.getStateLabel(),
      getHappyInfo: () => stateMachine.getHappyInfo(),
      getLastFeedHappyActionId: () => stateMachine.getLastFeedHappyActionId(),
      getDragExpression: () => stateMachine.getDragExpression(),
      getLastDragActionId: () => stateMachine.getLastDragActionId(),
      getAnimationState: () => stateMachine.getAnimationState(),
      getIdleActionCooldownMs: () => stateMachine.getIdleActionCooldownMs(),
      getIdleActionsConfig: () => stateMachine.getIdleActionsConfig(),
      getBmFontStatus: () => (bmfont ? bmfont.getStatus() : null),
      getLoadedAssetsSummary: () => ({
        images: Object.keys(spriteLoader.images || {}).reduce((acc, k) => {
          acc[k] = Boolean(spriteLoader.images[k]);
          return acc;
        }, {}),
        skins: VALID_SKINS.reduce((acc, s) => {
          acc[s] = Boolean(typeof spriteLoader.getSkinImage === 'function' && spriteLoader.getSkinImage(s));
          return acc;
        }, {}),
        sfxLoadedCount: assetBundle && assetBundle.sfx
          ? Object.values(assetBundle.sfx).filter(Boolean).length
          : 0,
        sfxLoadedSlots: assetBundle && assetBundle.sfx
          ? Object.keys(assetBundle.sfx).filter((k) => Boolean(assetBundle.sfx[k]))
          : [],
        anm2LoadedCount: assetBundle && assetBundle.anm2
          ? Object.values(assetBundle.anm2).filter(Boolean).length
          : 0,
        anm2MissingSlots: assetBundle && assetBundle.anm2
          ? Object.keys(assetBundle.anm2).filter((k) => !assetBundle.anm2[k])
          : [],
        imageMissingSlots: assetBundle && assetBundle.images
          ? Object.keys(assetBundle.images).filter((k) => !assetBundle.images[k])
          : [],
      }),
      getCollectedItemIds: () => collectedItemIds.slice(),
      getDisabledInteractiveIds: () => disabledInteractiveIds.slice(),
      getActiveTearMods: () => Object.assign({}, activeTearMods),
      getBulletStats: () => ({
        activeBullets: bulletPool.getActiveBulletCount(),
        maxBullets: bulletPool.getMaxBullets(),
        recycledBullets: bulletPool.getRecycledBulletCount(),
        activeSplashes: bulletPool.getActiveSplashCount(),
      }),
      getPetTarget: () => ({
        x: currentPet.x,
        y: currentPet.y,
        hitRadius: currentPet.hitRadius,
      }),
      getPassThroughState: () => ({
        mode: passThrough.getMode(),
        locked: passThrough.isLocked(),
        pressLocked: passThrough.isPressLocked(),
        dragLocked: passThrough.isDragLocked(),
        pressing: inputRouter.isPressing(),
        dragging: inputRouter.isDragging(),
      }),
      getStartupFluteStatus: () => ({
        attempted: startupFluteAttempted,
        playedCount: startupFlutePlayedCount,
        startupFluteEnabled,
        disableStartupSfx: startupDisableEnv,
      }),
      getDragSoundStatus: () =>
        dragSoundController ? dragSoundController.getStatus() : { playedCount: 0, lastPlayedAt: null },
      getReminderHint: () => Object.assign({}, reminderHint),
      simulateReminder: (type, payload = null) => handleReminderNotification(type, payload, performance.now()),
    };

    return {
      destroy,
      resetAnchorToCenter,
      applyScale,
      applySkin,
      passThrough,
      debugHud,
      renderer,
      bmfont,
      spriteLoader,
      bulletPool,
      coinPool,
      inputRouter,
      stateMachine,
      fluteMode,
      pomodoro,
      contextMenu,
      audioManager,
    };
  }

  return {
    DEFAULT_SCALE,
    VALID_SCALES,
    DEFAULT_SKIN,
    VALID_SKINS,
    HIT_BUFFER_PX,
    IDLE_ORBIT_RADIUS_PX,
    STALE_LOCK_GRACE_MS,
    RENDERER_LOCK_STALE_TIMEOUT_MS,
    DRAG_HEARTBEAT_INTERVAL_MS,
    computeScaleMetrics,
    isPointInCircle,
    computeOrbitPosition,
    clampAnchor,
    computeActiveTearMods,
    PassThroughController,
    PressFeedbackController,
    PRESS_SQUASH_SCALE_X,
    PRESS_SQUASH_SCALE_Y,
    createSafeFrameRunner,
    guardStalePressBeforePointerDown,
    createForceThroughHandler,
    createWatchdogCursorHandler,
    runRendererWatchdogTick,
    NULL_RESYNC_CLEANUP_COUNT,
    NULL_RESYNC_CLEANUP_MS,
    startM1App: startApp,
    startApp,
  };
});
