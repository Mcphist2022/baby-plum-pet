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
  const GOLDEN_PENNY_STREAK_SFX_SLOT = 'flute';
  const GOLDEN_PENNY_STREAK_EXPRESSION_ID = 'happy_giggle';
  const GOLDEN_PENNY_STREAK_EXPRESSION_DURATION_MS = 1800;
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
    onSystemResume = null,
    audioManager = null,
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

      if (rawReason === 'system-resume') {
        if (typeof onSystemResume === 'function') {
          onSystemResume(payload);
        } else if (audioManager && typeof audioManager.unlock === 'function') {
          audioManager.unlock({ forceWarmup: true });
        }
      }
    };
  }

  /**
   * 金硬币连弹 >10 次彩蛋反应（糖梅叫一声 + 衍生微表情）：
   *   - 严格复用 145 项锁定清单中的原版核心糖梅叫声槽位（flute）；
   *   - 仅在糖梅可见、未收起且处于 idle 态时走衍生微表情通道（happy_giggle），
   *     严禁发射 pet:idle_action、严禁触发任何额外掉落、严禁打断拖拽或正在执行的技能动作。
   */
  function triggerGoldenPennyStreakReaction({
    audioManager = null,
    stateMachine = null,
    fluteMode = null,
  } = {}) {
    const isSpared = Boolean(fluteMode && typeof fluteMode.isSpared === 'function' && fluteMode.isSpared());
    const isPetVisible = Boolean(
      stateMachine && typeof stateMachine.isPetVisible === 'function' ? stateMachine.isPetVisible() : true
    );
    if (isSpared || !isPetVisible) {
      return {
        reacted: false,
        playedSfx: false,
        triggeredExpression: false,
        sfxSlot: GOLDEN_PENNY_STREAK_SFX_SLOT,
        expressionId: GOLDEN_PENNY_STREAK_EXPRESSION_ID,
      };
    }

    let playedSfx = false;
    if (audioManager && typeof audioManager.play === 'function') {
      if (typeof audioManager.unlock === 'function') {
        audioManager.unlock();
      }
      playedSfx = Boolean(audioManager.play(GOLDEN_PENNY_STREAK_SFX_SLOT));
    }

    let triggeredExpression = false;
    if (
      stateMachine &&
      typeof stateMachine.getState === 'function' &&
      stateMachine.getState() === 'idle'
    ) {
      if (typeof stateMachine.triggerDerivedExpression === 'function') {
        triggeredExpression = Boolean(
          stateMachine.triggerDerivedExpression(
            GOLDEN_PENNY_STREAK_EXPRESSION_ID,
            GOLDEN_PENNY_STREAK_EXPRESSION_DURATION_MS
          )
        );
      } else if (typeof stateMachine.triggerCardExpression === 'function') {
        triggeredExpression = Boolean(
          stateMachine.triggerCardExpression(
            GOLDEN_PENNY_STREAK_EXPRESSION_ID,
            GOLDEN_PENNY_STREAK_EXPRESSION_DURATION_MS
          )
        );
      }
    }

    return {
      reacted: playedSfx || triggeredExpression,
      playedSfx,
      triggeredExpression,
      sfxSlot: GOLDEN_PENNY_STREAK_SFX_SLOT,
      expressionId: GOLDEN_PENNY_STREAK_EXPRESSION_ID,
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
  const CHEST_LOOT_STAGGER_MS = 80;

  /**
   * 错峰派发箱子战利品掉落（每件间隔 staggerMs，默认 80ms），彻底避免同帧落地吞音。
   */
  function scheduleChestLootSequence(drops, spawnAtIndex, scheduleFn, staggerMs = CHEST_LOOT_STAGGER_MS) {
    if (!Array.isArray(drops) || drops.length === 0 || typeof spawnAtIndex !== 'function') return [];
    const safeStagger = Number.isFinite(staggerMs) && staggerMs >= 0 ? Math.round(staggerMs) : CHEST_LOOT_STAGGER_MS;
    const delays = [];
    for (let i = 0; i < drops.length; i += 1) {
      const drop = drops[i];
      if (!drop) continue;
      const delayMs = i * safeStagger;
      delays.push(delayMs);
      if (delayMs === 0 || typeof scheduleFn !== 'function') {
        spawnAtIndex(drop, i, delayMs);
      } else {
        scheduleFn(delayMs, () => {
          spawnAtIndex(drop, i, delayMs);
        });
      }
    }
    return delays;
  }

  /**
   * P1-2：红笑脸炸弹命中糖梅前，若正处于拖拽或按压态，先干净解除拖拽并释放拖拽锁，
   * 杜绝后续 pointermove 触发 onDragMove 与 bounce 弹飞帧级抢写坐标。
   */
  function cancelDragBeforeBombKnockback({
    inputRouter = null,
    stateMachine = null,
    clearAllPointerPresses = null,
    hitInfo = null,
  } = {}) {
    let cancelledDrag = false;
    const isDragging = Boolean(inputRouter && typeof inputRouter.isDragging === 'function' && inputRouter.isDragging());
    const isPressing = Boolean(inputRouter && typeof inputRouter.isPressing === 'function' && inputRouter.isPressing());
    if (isDragging || isPressing) {
      cancelledDrag = true;
      if (typeof inputRouter.cancel === 'function') {
        inputRouter.cancel();
      }
      if (typeof clearAllPointerPresses === 'function') {
        clearAllPointerPresses();
      }
    }
    const knocked =
      stateMachine && typeof stateMachine.triggerBombKnockback === 'function'
        ? Boolean(stateMachine.triggerBombKnockback(hitInfo || {}, hitInfo && hitInfo.timestamp))
        : false;
    return { cancelledDrag, knocked };
  }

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

    const [userConfig, skillsFile, initialAssetBundle, initialPocketCatalog] = await Promise.all([
      bridge && typeof bridge.getConfig === 'function'
        ? bridge.getConfig().catch(() => null)
        : Promise.resolve(null),
      bridge && typeof bridge.getSkillsConfig === 'function'
        ? bridge.getSkillsConfig().catch(() => null)
        : Promise.resolve(null),
      bridge && typeof bridge.getAssetBundle === 'function'
        ? bridge.getAssetBundle().catch(() => null)
        : Promise.resolve(null),
      bridge && typeof bridge.getPocketCatalog === 'function'
        ? bridge.getPocketCatalog().catch(() => null)
        : Promise.resolve(null),
      bmfont ? bmfont.load() : Promise.resolve(null),
    ]);
    let assetBundle = initialAssetBundle;
    let pocketCatalog =
      initialPocketCatalog && initialPocketCatalog.ready ? initialPocketCatalog : null;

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
    let hasSprite =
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
    let autoStartEnabled =
      userConfig && typeof userConfig.autoStart === 'boolean' ? userConfig.autoStart : true;
    // 「开机自启动」与「启动溜溜笛」合并为单开关：优先读取 autoStart，老配置仅有 startupFluteEnabled 时向后兼容回退
    let startupFluteEnabled =
      userConfig && typeof userConfig.autoStart === 'boolean'
        ? userConfig.autoStart
        : userConfig && typeof userConfig.startupFluteEnabled === 'boolean'
          ? userConfig.startupFluteEnabled
          : true;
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

    const v102DropsApi = ns.v102Drops || null;
    const v102DropEngine =
      v102DropsApi && typeof v102DropsApi.V102DropEngine === 'function'
        ? new v102DropsApi.V102DropEngine()
        : null;

    const cardEffectsApi = ns.cardEffects || null;
    const petTempEffects =
      cardEffectsApi && typeof cardEffectsApi.PetTempEffectController === 'function'
        ? new cardEffectsApi.PetTempEffectController()
        : null;

    const pillEffectsApi = ns.pillEffects || null;
    const pillTempEffects =
      pillEffectsApi && typeof pillEffectsApi.PillTempEffectController === 'function'
        ? new pillEffectsApi.PillTempEffectController()
        : null;

    const cardPool = ns.CardPool
      ? new ns.CardPool({
          eventBus,
        })
      : null;

    const pillPool = ns.PillPool
      ? new ns.PillPool({
          eventBus,
          pillEffects: pillEffectsApi,
        })
      : null;

    const specialDropPool = ns.SpecialDropPool
      ? new ns.SpecialDropPool({
          eventBus,
        })
      : null;

    function getCombinedTempScale() {
      const cs = petTempEffects ? petTempEffects.getState() : null;
      const ps = pillTempEffects ? pillTempEffects.getState() : null;
      const cardMult = cs && Number.isFinite(cs.scaleMultiplier) && cs.scaleMultiplier > 0 ? cs.scaleMultiplier : 1;
      const pillMult = ps && Number.isFinite(ps.scaleMultiplier) && ps.scaleMultiplier > 0 ? ps.scaleMultiplier : 1;
      return Math.min(2.0, Math.max(0.3, cardMult * pillMult));
    }

    function getPetDropAvoidanceMeta() {
      return {
        petX: currentPet.x,
        petY: currentPet.y,
        petHitRadius: currentPet.hitRadius,
        petTempScale: getCombinedTempScale(),
      };
    }

    function spawnChestLootDrops(chestResult) {
      if (!chestResult || !chestResult.loot || !Array.isArray(chestResult.loot.drops)) return;
      const originX = Number.isFinite(chestResult.x) ? chestResult.x : currentPet.x;
      const originY = Number.isFinite(chestResult.y) ? chestResult.y : currentPet.y;
      const drops = chestResult.loot.drops;
      const assetsAvail = getAvailableV102Assets();
      const total = drops.length;
      const baseAngle = -Math.PI * 0.85 + Math.random() * 0.35;

      const emitOneChestDrop = (d, i) => {
        if (!d || isDestroyed || fluteMode.isSpared()) return;
        const nowTs = performance.now();
        const petAvoid = getPetDropAvoidanceMeta();
        // 环形/扇形散落分布 + 身旁防遮挡校验，确保多件开箱战利品不重叠且不落进糖梅背后
        const angle = total === 1 ? baseAngle + Math.PI * 0.35 : baseAngle + (i * Math.PI * 2) / total;
        const radius = 64 + (i % 2) * 20;
        const targetX = Math.round(originX + Math.cos(angle) * radius);
        const targetY = Math.round(originY + Math.sin(angle) * radius * 0.72);

        if (d.category === 'coin' && coinPool) {
          coinPool.spawnCoin(
            Object.assign(
              {
                kind: d.kind || 'penny',
                originX,
                originY,
                targetX,
                targetY,
                enforceSideClearance: true,
                fanIndex: i,
                fanTotal: total,
                source: 'chest',
                fromChest: true,
                workArea,
                viewport,
                timestamp: nowTs,
              },
              petAvoid
            )
          );
        } else if (d.category === 'key' && specialDropPool) {
          specialDropPool.spawnDrop(
            Object.assign(
              {
                kind: 'key',
                originX,
                originY,
                targetX,
                targetY,
                enforceSideClearance: true,
                fanIndex: i,
                fanTotal: total,
                source: 'chest',
                fromCard: false,
                fromPill: false,
                fromChest: true,
                workArea,
                viewport,
                timestamp: nowTs,
              },
              petAvoid
            )
          );
        } else if (d.category === 'heart' && specialDropPool) {
          specialDropPool.spawnDrop(
            Object.assign(
              {
                kind: d.kind === 'heart_soul' ? 'heart_soul' : 'heart_red',
                originX,
                originY,
                targetX,
                targetY,
                enforceSideClearance: true,
                fanIndex: i,
                fanTotal: total,
                source: 'chest',
                fromCard: false,
                fromPill: false,
                fromChest: true,
                workArea,
                viewport,
                timestamp: nowTs,
              },
              petAvoid
            )
          );
        } else if (d.category === 'pill' && pillPool && assetsAvail.pill && pocketCatalog && pocketCatalog.ready) {
          const drawn =
            pillEffectsApi && typeof pillEffectsApi.drawPillAppearance === 'function'
              ? pillEffectsApi.drawPillAppearance(Math.random)
              : null;
          pillPool.spawnPill(
            Object.assign(
              {
                colorId: drawn ? drawn.colorId : 1 + Math.floor(Math.random() * 13),
                catalog: pocketCatalog,
                originX,
                originY,
                targetX,
                targetY,
                enforceSideClearance: true,
                fanIndex: i,
                fanTotal: total,
                source: 'chest',
                fromChest: true,
                workArea,
                viewport,
                assetsAvailable: true,
                timestamp: nowTs,
              },
              petAvoid
            )
          );
        } else if (d.category === 'card' && cardPool && assetsAvail.card && pocketCatalog && pocketCatalog.ready) {
          cardPool.spawnCard(
            Object.assign(
              {
                catalog: pocketCatalog,
                collectedTarotIds: pocketCodex.collected_tarot_ids,
                originX,
                originY,
                targetX,
                targetY,
                enforceSideClearance: true,
                fanIndex: i,
                fanTotal: total,
                source: 'chest',
                fromChest: true,
                workArea,
                viewport,
                assetsAvailable: true,
                timestamp: nowTs,
              },
              petAvoid
            )
          );
        }
      };

      scheduleChestLootSequence(drops, emitOneChestDrop, scheduleChestLootTimeout, CHEST_LOOT_STAGGER_MS);
    }

    const companionPool = ns.CompanionPool
      ? new ns.CompanionPool({
          eventBus,
          chestAnm2: spriteLoader && spriteLoader.companionAnm2 ? spriteLoader.companionAnm2 : null,
          calcChestLoot:
            v102DropsApi && typeof v102DropsApi.calcChestLoot === 'function'
              ? v102DropsApi.calcChestLoot
              : null,
          onMorphToKey: (payload) => {
            if (bulletPool && typeof bulletPool.spawnSmokeBurst === 'function') {
              bulletPool.spawnSmokeBurst({ x: payload.x, y: payload.y, count: 10, durationMs: 520 });
            }
            if (specialDropPool) {
              specialDropPool.spawnDrop(
                Object.assign(
                  {
                    kind: 'key',
                    originX: payload.x,
                    originY: payload.y,
                    targetX: payload.x,
                    targetY: payload.y,
                    enforceSideClearance: true,
                    source: payload.source || 'pill',
                    fromPill: Boolean(payload.fromPill),
                    fromCard: Boolean(payload.fromCard),
                    fromChest: Boolean(payload.fromChest),
                    workArea,
                    viewport,
                    timestamp: performance.now(),
                  },
                  getPetDropAvoidanceMeta()
                )
              );
            }
          },
          onChestOpen: (chestResult) => {
            if (cardPool && typeof cardPool.spawnParticles === 'function') {
              cardPool.spawnParticles(
                chestResult.chestKind === 'chest_golden' ? 'star_shower' : 'stars',
                chestResult.x,
                chestResult.y - 16,
                14
              );
            }
            spawnChestLootDrops(chestResult);
          },
          onChestLocked: () => {
            showPetToast('钥匙不足（需 1 把钥匙）', 2000, performance.now());
          },
        })
      : null;

    const pillBurstRunner =
      pillEffectsApi && typeof pillEffectsApi.PillBurstRunner === 'function'
        ? new pillEffectsApi.PillBurstRunner({
            setTimeoutFn: (fn, ms) => window.setTimeout(fn, ms),
            clearTimeoutFn: (id) => window.clearTimeout(id),
            defaultIntervalMs: pillEffectsApi.GOLD_PILL_BURST_INTERVAL_MS || 850,
          })
        : null;
    let pillSfxDelayTimer = null;

    function cancelPillBurstSequence() {
      if (pillSfxDelayTimer !== null) {
        window.clearTimeout(pillSfxDelayTimer);
        pillSfxDelayTimer = null;
      }
      if (pillBurstRunner && typeof pillBurstRunner.cancel === 'function') {
        pillBurstRunner.cancel();
      }
    }

    // Alt+F7 开发态定向循环刷药丸索引（0: 常规 1..13 → 1: 金药丸 #14 → 2: 大药丸 #15）
    let devPillCycleIndex = 0;

    const pocketCatalogHelper = ns.pocketCatalog || null;
    let pocketCodex =
      pocketCatalogHelper && typeof pocketCatalogHelper.sanitizePocketCodex === 'function'
        ? pocketCatalogHelper.sanitizePocketCodex(userConfig && userConfig.pocket_codex)
        : {
            collected_tarot_ids: [],
            collected_reverse_tarot_ids: [],
            collected_pill_color_ids: [],
            collected_pill_effect_ids: [],
          };

    // 单动作互斥守卫：当某次招式已命中特殊掉落时，抑制该次招式原有的普通硬币掉落
    let suppressNormalCoinForCurrentAction = false;

    let economySnapshot =
      userConfig && userConfig.economy && typeof userConfig.economy === 'object'
        ? Object.assign({}, userConfig.economy)
        : {
            coins: 0,
            keys: 0,
            has_deep_pockets: false,
            xp: 0,
            level: 1,
            vitality: 80,
            fullness: 80,
            mood: 80,
            luck: 0,
            daily_luck: 0,
            daily_luck_date: '',
          };

    function getEffectiveDailyLuck() {
      if (ns.economy && typeof ns.economy.getEffectiveDailyLuck === 'function') {
        return ns.economy.getEffectiveDailyLuck(economySnapshot, Date.now());
      }
      return Number.isFinite(economySnapshot.daily_luck)
        ? Math.min(10, Math.max(0, Math.floor(economySnapshot.daily_luck)))
        : 0;
    }

    function getEffectiveWheelLuck() {
      if (ns.economy && typeof ns.economy.getEffectiveWheelLuck === 'function') {
        return ns.economy.getEffectiveWheelLuck(economySnapshot, Date.now());
      }
      const daily = getEffectiveDailyLuck();
      const moodBonus = Number.isFinite(economySnapshot.mood) && economySnapshot.mood >= 80 ? 1 : 0;
      return Math.min(11, Math.max(0, daily + moodBonus));
    }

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
      itemIcon: null,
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
      reminderHint.itemIcon = null;
      reminderHint.startedAt = nowMs;
      reminderHint.durationMs = remindersApi ? remindersApi.REMINDER_HINT_DURATION_MS : 4000;
      reminderHint.alpha = 0.05;
      return { skipped: false, type, text: label };
    }

    function showPetToast(text, durationMs = 2600, nowMs = performance.now()) {
      if (typeof text !== 'string' || text.trim().length === 0) return;
      reminderHint.active = true;
      reminderHint.type = 'v102_toast';
      reminderHint.text = text.trim();
      reminderHint.itemIcon = null;
      reminderHint.startedAt = nowMs;
      reminderHint.durationMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 2600;
      reminderHint.alpha = 0.05;
    }

    /**
     * 复用「幸运+1」同款桌面羊皮纸横幅样式，直接展示「+ / - [道具图标] [道具官中]」（供 XVII-星星与 IX-隐者？等调用）。
     */
    function showItemUnlockBanner(item, options = null) {
      if (!item || typeof item !== 'object') return null;
      const nameZh =
        (typeof item.nameZh === 'string' && item.nameZh.trim()) ||
        (typeof item.name_zh === 'string' && item.name_zh.trim()) ||
        (typeof item.nameEn === 'string' && item.nameEn.trim()) ||
        (Number.isSafeInteger(Number(item.id)) ? `#${item.id}` : '');
      if (!nameZh) return null;
      const opts = options && typeof options === 'object' ? options : {};
      const prefix = opts.prefix === '-' ? '-' : '+';
      const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : performance.now();
      const durationMs = Number.isFinite(opts.durationMs) && opts.durationMs > 0 ? opts.durationMs : 3200;
      const atlasX = Number.isFinite(item.atlasX)
        ? item.atlasX
        : Number.isFinite(item.atlas_x)
          ? item.atlas_x
          : null;
      const atlasY = Number.isFinite(item.atlasY)
        ? item.atlasY
        : Number.isFinite(item.atlas_y)
          ? item.atlas_y
          : null;
      const width = Number.isFinite(item.width) && item.width > 0 ? item.width : 32;
      const height = Number.isFinite(item.height) && item.height > 0 ? item.height : 32;
      const iconPath =
        typeof item.iconPath === 'string' && item.iconPath
          ? item.iconPath
          : typeof item.local_path === 'string' && item.local_path
            ? item.local_path
            : null;

      reminderHint.active = true;
      reminderHint.type = 'item_unlock';
      reminderHint.text = `${prefix} ${nameZh}`;
      reminderHint.itemIcon = {
        id: Number.isSafeInteger(Number(item.id)) ? Number(item.id) : 0,
        nameZh,
        prefix,
        iconPath,
        atlasX,
        atlasY,
        width,
        height,
      };
      reminderHint.startedAt = nowMs;
      reminderHint.durationMs = durationMs;
      reminderHint.alpha = 0.05;
      return Object.assign({}, reminderHint);
    }

    // v1.0.2 全屏防打扰状态缓存（1000ms TTL 同步主进程 isFullscreenAppActive，支持 force 即时刷新避免状态粘滞）
    let cachedFullscreenPaused = false;
    let cachedQunsState = null;
    let cachedFgDiag = null;
    let lastFullscreenCheckAt = 0;
    let fullscreenQueryInFlight = null;

    function refreshFullscreenStatusAsync(force = false) {
      const now = Date.now();
      if (!force && lastFullscreenCheckAt > 0 && now - lastFullscreenCheckAt < 1000) {
        return Promise.resolve({
          fullscreenPaused: cachedFullscreenPaused,
          qunsState: cachedQunsState,
          fgDiag: cachedFgDiag,
        });
      }
      if (!bridge || typeof bridge.getFullscreenStatus !== 'function') {
        return Promise.resolve({
          fullscreenPaused: cachedFullscreenPaused,
          qunsState: cachedQunsState,
          fgDiag: cachedFgDiag,
        });
      }
      if (!force && fullscreenQueryInFlight) return fullscreenQueryInFlight;
      const promise = bridge
        .getFullscreenStatus({ force: Boolean(force) })
        .then((res) => {
          cachedFullscreenPaused = Boolean(res && res.fullscreenPaused);
          cachedQunsState =
            res && typeof res.qunsState === 'number' && Number.isFinite(res.qunsState) ? res.qunsState : null;
          cachedFgDiag = res && res.fgDiag && typeof res.fgDiag === 'object' ? res.fgDiag : null;
          lastFullscreenCheckAt = Date.now();
          return {
            fullscreenPaused: cachedFullscreenPaused,
            qunsState: cachedQunsState,
            fgDiag: cachedFgDiag,
          };
        })
        .catch(() => ({
          fullscreenPaused: cachedFullscreenPaused,
          qunsState: cachedQunsState,
          fgDiag: cachedFgDiag,
        }))
        .finally(() => {
          if (fullscreenQueryInFlight === promise) {
            fullscreenQueryInFlight = null;
          }
        });
      fullscreenQueryInFlight = promise;
      return promise;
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
    function syncRenderAssetsFromLoader(bundleObj) {
      Object.assign(renderAssets, spriteLoader.getRenderAssets());
      renderAssets.uiOptionsMenuImage =
        spriteLoader.images && spriteLoader.images.uiOptionsMenu ? spriteLoader.images.uiOptionsMenu : null;
      renderAssets.adjustor1Frames =
        typeof ns.parseAdjustor1FramesFromAnm2 === 'function'
          ? ns.parseAdjustor1FramesFromAnm2(bundleObj && bundleObj.anm2 ? bundleObj.anm2.optionsMenu : '')
          : ns.DEFAULT_ADJUSTOR1_FRAMES || null;
      renderAssets.bmfont = bmfont;
    }
    syncRenderAssetsFromLoader(assetBundle);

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
        if (suppressNormalCoinForCurrentAction) return;
        // 方案 B：关闭「桌面掉落」后彻底不掉桌面、也不自动入账
        if (!coinDropEnabled) return;
        if (!coinPool) return;
        coinPool.spawnCoin(
          Object.assign(
            {},
            spec,
            {
              workArea,
              viewport,
              luck: getEffectiveLuck(),
            },
            getPetDropAvoidanceMeta()
          )
        );
      },
      onQuitReady: () => {
        flushConfigSave();
        if (bridge && typeof bridge.requestQuit === 'function') {
          bridge.requestQuit({ immediate: true });
        }
      },
    });

    // 首次启动同步三维养成状态（驱动活力待机冷却倍率与低值微表情）并播放一次原版 Descend 降落登场
    if (typeof stateMachine.setCareStatus === 'function') {
      stateMachine.setCareStatus(economySnapshot);
    }
    stateMachine.playIntroDescend();

    const bombPool = ns.BombPool
      ? new ns.BombPool({
          eventBus,
          onHitPet: (hitInfo) => {
            const { knocked } = cancelDragBeforeBombKnockback({
              inputRouter,
              stateMachine,
              clearAllPointerPresses,
              hitInfo,
            });
            if (knocked) {
              triggerHurtFeedback({
                intensity: 'heavy',
                durationMs: 5500,
                playSfx: true,
                includeImpact: true,
                spawnStain: true,
                expressionMs: 1800,
              });
            }
            if (knocked && bridge && typeof bridge.consumePetStatus === 'function') {
              const moodCost =
                ns.economy &&
                ns.economy.BOMB_KNOCKBACK_STATUS_COST &&
                Number.isFinite(ns.economy.BOMB_KNOCKBACK_STATUS_COST.mood)
                  ? ns.economy.BOMB_KNOCKBACK_STATUS_COST.mood
                  : 5;
              Promise.resolve(
                bridge.consumePetStatus({
                  vitality: 0,
                  fullness: 0,
                  mood: moodCost,
                  reason: 'bomb_knockback',
                })
              ).catch(() => {});
            }
          },
        })
      : null;

    function getLocalNonFullscreenBombGuardReason() {
      if (muted) return 'muted';
      if (fluteMode.isSpared()) return 'spared';
      if (!stateMachine.isPetVisible()) return 'pet_hidden';
      if (!stateMachine.isPetInteractive()) return 'pet_not_interactive';
      if (typeof document !== 'undefined' && document.hidden) return 'document_hidden';
      return '';
    }

    /**
     * Batch 3-补：隐藏调试台/热键手动点测红笑脸炸弹专用守卫。
     * 显式手动测试不受「静音模式」拦截（自然掉落仍遵守静音免打扰），但仍严守饶恕/隐藏/退出/全屏安全线。
     */
    function getDevBombGuardReason(fullscreenOverride = undefined) {
      if (isAppQuitting()) return 'quitting';
      if (fluteMode.isSpared()) return 'spared';
      if (!stateMachine.isPetVisible()) return 'pet_hidden';
      if (!stateMachine.isPetInteractive()) return 'pet_not_interactive';
      if (typeof document !== 'undefined' && document.hidden) return 'document_hidden';
      const fsPaused =
        typeof fullscreenOverride === 'boolean' ? fullscreenOverride : cachedFullscreenPaused;
      if (fsPaused) return 'fullscreen_paused';
      return '';
    }

    function getBombGuardBlockReason(fullscreenOverride = undefined) {
      const localReason = getLocalNonFullscreenBombGuardReason();
      if (localReason) return localReason;
      const fsPaused =
        typeof fullscreenOverride === 'boolean' ? fullscreenOverride : cachedFullscreenPaused;
      if (fsPaused) return 'fullscreen_paused';
      return '';
    }

    function isBombGuardBlocked(fullscreenOverride = undefined) {
      const fsPaused =
        typeof fullscreenOverride === 'boolean' ? fullscreenOverride : cachedFullscreenPaused;
      if (remindersApi && typeof remindersApi.shouldSkipReminderPresentation === 'function') {
        return remindersApi.shouldSkipReminderPresentation({
          muted,
          isSpared: fluteMode.isSpared(),
          isPetInteractive: stateMachine.isPetInteractive(),
          isPetVisible: stateMachine.isPetVisible(),
          fullscreenPaused: fsPaused,
          documentHidden: typeof document !== 'undefined' ? Boolean(document.hidden) : false,
        });
      }
      return Boolean(getBombGuardBlockReason(fsPaused));
    }

    function buildBombDiagnosticPayload(reason, fsInfoOverride = null) {
      const fsPaused =
        fsInfoOverride && typeof fsInfoOverride.fullscreenPaused === 'boolean'
          ? fsInfoOverride.fullscreenPaused
          : cachedFullscreenPaused;
      const qunsState =
        fsInfoOverride && typeof fsInfoOverride.qunsState === 'number' && Number.isFinite(fsInfoOverride.qunsState)
          ? fsInfoOverride.qunsState
          : cachedQunsState;
      const fg =
        fsInfoOverride && fsInfoOverride.fgDiag && typeof fsInfoOverride.fgDiag === 'object'
          ? fsInfoOverride.fgDiag
          : cachedFgDiag;
      return {
        reason: reason || '',
        qunsState,
        fullscreenPaused: Boolean(fsPaused),
        fgPid: fg && typeof fg.fgPid === 'number' ? fg.fgPid : null,
        fgClassName: fg && typeof fg.fgClassName === 'string' ? fg.fgClassName : '',
        isVisible: fg && typeof fg.isVisible === 'boolean' ? fg.isVisible : null,
        isIconic: fg && typeof fg.isIconic === 'boolean' ? fg.isIconic : null,
        fgRect: fg && fg.fgRect ? fg.fgRect : null,
        monitorRect: fg && fg.monitorRect ? fg.monitorRect : null,
        activeBombs: bombPool ? bombPool.getActiveBombCount() : 0,
      };
    }

    async function reloadAssetsFromBundle(nextBundle) {
      if (!nextBundle || typeof nextBundle !== 'object') return { ok: false, reason: 'empty_bundle' };
      assetBundle = nextBundle;
      await spriteLoader.loadFromBundle(nextBundle);
      if (bmfont && typeof bmfont.getStatus === 'function') {
        const bmStatus = bmfont.getStatus();
        if (!bmStatus || !bmStatus.ready) {
          await bmfont.load().catch(() => null);
        }
      }
      hasSprite =
        typeof spriteLoader.hasAnyPetSprite === 'function'
          ? spriteLoader.hasAnyPetSprite()
          : spriteLoader.hasBabyPlumSprite();
      if (typeof stateMachine.setAnm2Data === 'function' && spriteLoader.babyPlumAnm2) {
        stateMachine.setAnm2Data(spriteLoader.babyPlumAnm2);
      }
      if (companionPool && typeof companionPool.setChestAnm2 === 'function' && spriteLoader.companionAnm2) {
        companionPool.setChestAnm2(spriteLoader.companionAnm2);
      }
      syncRenderAssetsFromLoader(nextBundle);
      applyScale(metrics.scale);
      applySkin(configuredSkin);
      let decodedSfx = [];
      if (nextBundle.sfx) {
        decodedSfx = await audioManager.preloadFromBundle(nextBundle.sfx);
      }
      if (bridge && typeof bridge.getPocketCatalog === 'function') {
        try {
          const refreshedPocket = await bridge.getPocketCatalog();
          pocketCatalog = refreshedPocket && refreshedPocket.ready ? refreshedPocket : null;
        } catch (_err) {
          /* 保持当前状态 */
        }
      }
      syncTrayStateNow();
      syncPanelStateNow();
      return {
        ok: true,
        decodedSfxCount: decodedSfx.length,
        availableV102Assets: getAvailableV102Assets(),
      };
    }

    function reportDevOutcome(result) {
      if (!result || typeof result !== 'object') return;
      if (result.ok) {
        console.log('[dev-trigger] spawned:', result);
      } else {
        console.warn('[dev-trigger] blocked:', result);
      }
      if (bridge && typeof bridge.reportDevTriggerResult === 'function') {
        bridge.reportDevTriggerResult(result);
      }
    }

    function getAvailableV102Assets() {
      return {
        golden_penny:
          typeof spriteLoader.hasGoldenPennyAssets === 'function' ? spriteLoader.hasGoldenPennyAssets() : false,
        lucky_penny:
          typeof spriteLoader.hasLuckyPennyAssets === 'function' ? spriteLoader.hasLuckyPennyAssets() : false,
        mega_troll_bomb:
          typeof spriteLoader.hasMegaTrollBombAssets === 'function' ? spriteLoader.hasMegaTrollBombAssets() : false,
        card: Boolean(
          typeof spriteLoader.hasTarotCardAssets === 'function' &&
            spriteLoader.hasTarotCardAssets() &&
            pocketCatalog &&
            pocketCatalog.ready
        ),
        pill: Boolean(
          typeof spriteLoader.hasPillAssets === 'function' &&
            spriteLoader.hasPillAssets() &&
            pocketCatalog &&
            pocketCatalog.ready
        ),
        chest_normal:
          typeof spriteLoader.hasChestAssets === 'function' ? spriteLoader.hasChestAssets() : false,
        chest_golden:
          typeof spriteLoader.hasChestAssets === 'function' ? spriteLoader.hasChestAssets() : false,
      };
    }

    function pickSafeWorkAreaPoint(mode = 'random') {
      const margin = Math.max(metrics.clampMargin, 64);
      const ax = workArea && Number.isFinite(workArea.x) ? workArea.x : 0;
      const ay = workArea && Number.isFinite(workArea.y) ? workArea.y : 0;
      const aw = workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : viewport.width;
      const ah = workArea && Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : viewport.height;
      const minX = ax + margin;
      const maxX = Math.max(minX, ax + aw - margin);
      const minY = ay + margin;
      const maxY = Math.max(minY, ay + ah - margin);

      if (mode === 'center') {
        return { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) };
      }
      if (mode === 'top_center') {
        return {
          x: Math.round((minX + maxX) / 2),
          y: Math.min(maxY, Math.round(ay + Math.max(165, ah * 0.2))),
        };
      }
      if (mode === 'top_left') {
        return {
          x: Math.min(maxX, Math.round(ax + Math.max(130, aw * 0.14))),
          y: Math.min(maxY, Math.round(ay + Math.max(165, ah * 0.22))),
        };
      }
      if (mode === 'bottom_right') {
        return {
          x: Math.max(minX, Math.round(maxX - 36)),
          y: Math.max(minY, Math.round(maxY - 36)),
        };
      }
      const corners = [
        { x: Math.round(minX + 24), y: Math.round(minY + 24) },
        { x: Math.round(maxX - 24), y: Math.round(minY + 24) },
        { x: Math.round(minX + 24), y: Math.round(maxY - 24) },
        { x: Math.round(maxX - 24), y: Math.round(maxY - 24) },
      ];
      if (mode === 'farthest_corner') {
        let best = corners[0];
        let bestDist = -1;
        for (let i = 0; i < corners.length; i += 1) {
          const d = Math.hypot(corners[i].x - anchor.x, corners[i].y - anchor.y);
          if (d > bestDist) {
            bestDist = d;
            best = corners[i];
          }
        }
        return best;
      }
      if (mode === 'opposite_half_random') {
        if (cardEffectsApi && typeof cardEffectsApi.pickOppositeHalfSafePoint === 'function') {
          return cardEffectsApi.pickOppositeHalfSafePoint(anchor, workArea, viewport, margin, Math.random);
        }
        const midX = (minX + maxX) / 2;
        const halfPad = Math.min(48, Math.floor((maxX - minX) * 0.08));
        const xStart = anchor.x <= midX ? Math.min(maxX, midX + halfPad) : minX;
        const xEnd = anchor.x <= midX ? maxX : Math.max(minX, midX - halfPad);
        return {
          x: Math.round(xStart + Math.random() * Math.max(0, xEnd - xStart)),
          y: Math.round(minY + Math.random() * Math.max(0, maxY - minY)),
        };
      }
      if (mode === 'opposite_corner') {
        const midX = (minX + maxX) / 2;
        const midY = (minY + maxY) / 2;
        const oppX = anchor.x <= midX ? Math.round(maxX - 28) : Math.round(minX + 28);
        const oppY = anchor.y <= midY ? Math.round(maxY - 28) : Math.round(minY + 28);
        return { x: oppX, y: oppY };
      }
      if (mode === 'corner' || mode === 'edge_corner') {
        return corners[Math.floor(Math.random() * corners.length)];
      }
      return {
        x: Math.round(minX + Math.random() * Math.max(1, maxX - minX)),
        y: Math.round(minY + Math.random() * Math.max(1, maxY - minY)),
      };
    }

    // Batch 5B/6B/7：集中管理卡牌、药丸与箱子战利品错峰定时器、位移弧线、冲击波、水渍与尾迹，确保原子清场零残留
    const activeCardTimers = new Set();
    const activePillTimers = new Set();
    const activeChestLootTimers = new Set();
    const pendingReverseHermitBatches = new Map();
    // Batch 3-补：「桌面掉落」热关闭纪元号。仅在开→关的瞬间自增，用于取消当时正在执行的 #65 残余补刷；
    // 绝不把 coinDropEnabled 当作卡牌效果/调试台指令的绝对闸门（关闭掉落时手动发动 #65 仍完整执行并入账）。
    let coinDropEpoch = 0;

    function isAppQuitting() {
      return Boolean(
        isDestroyed ||
          (stateMachine &&
            (stateMachine._quitting === true ||
              (typeof stateMachine.isQuitting === 'function' && stateMachine.isQuitting())))
      );
    }
    let cardPerimeterFlight = null;
    let cardLeapMotion = null;
    let pillSlipMotion = null;
    const cardShockwaves = [];
    const pillPuddles = [];
    const teleportBeams = [];
    const giantbookOverlay = {
      active: false,
      key: null,
      elapsedMs: 0,
      durationMs: 1200,
    };
    const petHurtState = {
      flashRemainingMs: 0,
      flashDurationMs: 260,
      stainRemainingMs: 0,
      stainDurationMs: 5200,
      stainVariant: 0,
    };
    let cardTrailCarryMs = 0;
    let pillTrailCarryMs = 0;
    let pubertyEatCount = 0;
    let lastCanvasCursor = '';

    function showGiantbookOverlay(key, opts = null) {
      if (typeof key !== 'string' || key.length === 0) return false;
      const o = opts && typeof opts === 'object' ? opts : {};
      const dur = Number.isFinite(o.durationMs) && o.durationMs >= 600 ? Math.min(2000, o.durationMs) : 1200;
      giantbookOverlay.active = true;
      giantbookOverlay.key = key;
      giantbookOverlay.elapsedMs = 0;
      giantbookOverlay.durationMs = dur;
      return true;
    }

    function spawnTeleportBeam(opts = null) {
      const o = opts && typeof opts === 'object' ? opts : {};
      const gx = Number.isFinite(o.x) ? o.x : currentPet.x;
      const gy = Number.isFinite(o.y) ? o.y : currentPet.y + metrics.groundOffsetY;
      const theme = typeof o.theme === 'string' && o.theme ? o.theme : 'holy_white';
      const phase = o.phase === 'depart' ? 'depart' : 'arrive';
      const shortBeam = Boolean(o.shortBeam);
      const durationMs =
        Number.isFinite(o.durationMs) && o.durationMs >= 160
          ? o.durationMs
          : phase === 'depart'
            ? 380
            : 440;
      if (teleportBeams.length >= 12) {
        teleportBeams.shift();
      }
      teleportBeams.push({
        groundX: gx,
        groundY: gy,
        theme,
        phase,
        shortBeam,
        ageMs: 0,
        durationMs,
      });
      if (o.playTeleportSfx === true) {
        audioManager.unlock();
        audioManager.play('pill_teleport', { volumeScale: 0.9 });
      }
      return true;
    }

    /**
     * 统一受伤反馈封装：受击闪红 + 抖动 + 飞溅血滴粒子 + 身上跟随血迹 + baby_hurt 轮播音（重击叠 meat_impact）+ hurt_cry 痛哭脸。
     */
    function triggerHurtFeedback(opts = null) {
      const o = opts && typeof opts === 'object' ? opts : {};
      const intensity = o.intensity === 'heavy' ? 'heavy' : o.intensity === 'light' ? 'light' : 'normal';
      const playSfx = o.playSfx !== false;
      const includeImpact = Boolean(o.includeImpact);
      const spawnStain = o.spawnStain !== false;
      const stainDurMs =
        Number.isFinite(o.durationMs) && o.durationMs >= 1000
          ? Math.min(6000, Math.max(4500, Math.round(o.durationMs)))
          : 5200;
      const expressionMs =
        Number.isFinite(o.expressionMs) && o.expressionMs > 0 ? Math.round(o.expressionMs) : 1800;

      // 1. 受击红闪
      const flashMs = intensity === 'heavy' ? 320 : intensity === 'light' ? 190 : 260;
      petHurtState.flashDurationMs = flashMs;
      petHurtState.flashRemainingMs = flashMs;

      // 2. 身上跟随血迹（重复受伤刷新计时，持续 4.5–6s 后平滑淡出）
      if (spawnStain) {
        petHurtState.stainDurationMs = stainDurMs;
        petHurtState.stainRemainingMs = stainDurMs;
        petHurtState.stainVariant = (petHurtState.stainVariant + 1) % 16;
      }

      // 3. 抖动 + 飞溅血滴粒子
      const shakeIntensity = intensity === 'heavy' ? 7.5 : intensity === 'light' ? 2.8 : 5.0;
      const shakeMs = intensity === 'heavy' ? 460 : intensity === 'light' ? 260 : 380;
      if (petTempEffects && typeof petTempEffects.applyPatch === 'function') {
        petTempEffects.applyPatch({ shakeIntensity, shakeDurationMs: shakeMs });
      }
      if (bulletPool) {
        const dropCount = intensity === 'heavy' ? 14 : intensity === 'light' ? 5 : 9;
        bulletPool.spawnSmokeBurst({
          x: currentPet.x,
          y: currentPet.y,
          count: dropCount,
          durationMs: 420,
          colors: ['#dc2626', '#ef4444', '#991b1b', '#b91c1c'],
        });
      }

      // 4. 痛哭微表情 / 帧级覆写
      if (typeof stateMachine.triggerHurtExpression === 'function') {
        stateMachine.triggerHurtExpression(expressionMs);
      }

      // 5. 受伤原版音效（baby_hurt 轮播 + 重击叠 meat_impact）
      if (playSfx) {
        audioManager.unlock();
        audioManager.play('baby_hurt', { volumeScale: intensity === 'light' ? 0.78 : 0.95 });
        if (includeImpact) {
          audioManager.play('meat_impact', { volumeScale: 0.92 });
        }
      }
      return true;
    }

    /**
     * #65 倒隐者完整演出流：
     *   1. 调白名单 IPC 随机删 1–2 件已收集道具（保护 #416 深口袋）；
     *   2. 删道具时弹出 "-" 羊皮纸（2 件错峰 1800ms）；0 道具跳过 "-" 羊皮纸直接进硬币兜底；
     *   3. 抛洒 15–30 枚（0 道具兜底 8–10 枚）autoVacuum 普通硬币到全屏；
     *   4. 落稳停顿 ~450ms 后切 shy_pout 嘟嘴吸回，按 45–60ms 节拍密集触发 penny_pickup，完成后真实入账。
     */
    function creditReverseHermitCoins(count, flowEpoch = coinDropEpoch) {
      if (isAppQuitting() || fluteMode.isSpared() || flowEpoch !== coinDropEpoch) return;
      const safeCount = Number.isFinite(count) ? Math.floor(count) : 0;
      if (safeCount <= 0) return;
      if (bridge && typeof bridge.earnCoins === 'function') {
        bridge.earnCoins({
          source: 'hermit_burst',
          count: safeCount,
        });
      }
      if (coinPool && typeof coinPool.spawnFloatingText === 'function') {
        coinPool.spawnFloatingText({
          x: currentPet.x,
          y: currentPet.y - 26 * currentPet.scale,
          text: `+${safeCount}¢`,
          color: '#fde047',
          large: true,
        });
      }
    }

    function clearPendingReverseHermitBatches() {
      for (const entry of pendingReverseHermitBatches.values()) {
        if (entry && entry.timerId !== null) {
          window.clearTimeout(entry.timerId);
          activeCardTimers.delete(entry.timerId);
          entry.timerId = null;
        }
        if (entry) entry.settled = true;
      }
      pendingReverseHermitBatches.clear();
    }

    function flushPendingReverseHermitBatches(options = null) {
      const creditCoins = !options || options.creditCoins !== false;
      if (pendingReverseHermitBatches.size === 0) return;
      const entries = Array.from(pendingReverseHermitBatches.values());
      pendingReverseHermitBatches.clear();
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (!entry) continue;
        if (entry.timerId !== null) {
          window.clearTimeout(entry.timerId);
          activeCardTimers.delete(entry.timerId);
          entry.timerId = null;
        }
        if (coinPool && typeof coinPool.flushVacuumBatch === 'function') {
          const flushed = coinPool.flushVacuumBatch(entry.batchId, { now: performance.now() });
          if (creditCoins && !entry.settled && flushed && flushed.unstartedCoins > 0) {
            entry.settled = true;
            creditReverseHermitCoins(flushed.unstartedCoins, entry.epoch);
          } else {
            entry.settled = true;
          }
        } else {
          entry.settled = true;
        }
      }
    }

    function executeReverseHermitFlow(spec = null) {
      if (isAppQuitting() || fluteMode.isSpared()) {
        return { started: false, reason: 'inactive' };
      }
      // 仅捕获启动时的掉落纪元：流程中途热关闭「桌面掉落」才取消；启动时已关闭不影响卡牌本身的效果
      const flowEpoch = coinDropEpoch;
      const isFlowCancelled = () => isAppQuitting() || fluteMode.isSpared() || flowEpoch !== coinDropEpoch;
      const s = spec && typeof spec === 'object' ? spec : {};
      const minRemove = Number.isSafeInteger(s.minRemove) ? s.minRemove : 1;
      const maxRemove = Number.isSafeInteger(s.maxRemove) ? s.maxRemove : 2;
      const excludeIds = Array.isArray(s.excludeIds) ? s.excludeIds : [416];
      const minCoins = Number.isSafeInteger(s.minCoins) ? s.minCoins : 15;
      const maxCoins = Number.isSafeInteger(s.maxCoins) ? s.maxCoins : 30;
      const fallbackMinCoins = Number.isSafeInteger(s.fallbackMinCoins) ? s.fallbackMinCoins : 8;
      const fallbackMaxCoins = Number.isSafeInteger(s.fallbackMaxCoins) ? s.fallbackMaxCoins : 10;

      // P0-2 重入安全：若上一批 #65 仍在执行或等待吸回，先同步结清并释放槽位
      flushPendingReverseHermitBatches({ creditCoins: true });

      const runCoinBurst = (removedItems) => {
        if (isFlowCancelled()) return;
        const removed = Array.isArray(removedItems) ? removedItems : [];

        // 二次防御：处理两个异步 removeRandomItems 并发返回的重入
        flushPendingReverseHermitBatches({ creditCoins: true });

        // 1. "-" 号道具羊皮纸（删 2 件时错峰 1800ms）
        if (removed.length > 0) {
          showItemUnlockBanner(removed[0], {
            prefix: '-',
            nowMs: performance.now(),
            durationMs: removed.length > 1 ? 1700 : 2800,
          });
          if (removed.length >= 2) {
            scheduleCardTimeout(1800, () => {
              if (isFlowCancelled()) return;
              showItemUnlockBanner(removed[1], {
                prefix: '-',
                nowMs: performance.now(),
                durationMs: 2800,
              });
            });
          }
        }

        // 2. 计算爆发硬币数量（常规删道具 15–30 枚，0 道具兜底 8–10 枚）
        const lo = removed.length > 0 ? minCoins : fallbackMinCoins;
        const hi = removed.length > 0 ? maxCoins : fallbackMaxCoins;
        const coinCount = lo + Math.floor(Math.random() * (hi - lo + 1));

        if (!coinPool) return;
        const batchId =
          typeof coinPool.nextVacuumBatchId === 'function' ? coinPool.nextVacuumBatchId() : 1;
        const spreadPts =
          cardEffectsApi && typeof cardEffectsApi.pickSpreadWorkAreaPoints === 'function'
            ? cardEffectsApi.pickSpreadWorkAreaPoints(coinCount, workArea, viewport, Math.random, {
                margin: 64,
                minDist: 44,
              })
            : [];

        const spawnedCount = [];
        for (let i = 0; i < coinCount; i += 1) {
          const pt = spreadPts[i] || pickSafeWorkAreaPoint('random');
          const slot = coinPool.spawnCoin({
            kind: 'penny',
            originX: currentPet.x,
            originY: currentPet.y,
            targetX: pt.x,
            targetY: pt.y,
            source: 'card_hermit_rev',
            fromCard: true,
            autoVacuum: true,
            vacuumBatchId: batchId,
            muteDropSfx: i % 4 !== 0,
            workArea,
            viewport,
            timestamp: performance.now(),
          });
          if (slot) spawnedCount.push(slot);
        }

        const batchEntry = { batchId, timerId: null, settled: false, epoch: flowEpoch };
        pendingReverseHermitBatches.set(batchId, batchEntry);

        // 3. 等待硬币落地（33 ticks @ 30fps ≈ 1100ms）+ 短暂停顿 450ms -> 切 shy_pout 嘟嘴全部吸回
        const settleAndPauseMs = 1550;
        batchEntry.timerId = scheduleCardTimeout(settleAndPauseMs, () => {
          batchEntry.timerId = null;
          if (batchEntry.settled || isFlowCancelled() || !coinPool) {
            pendingReverseHermitBatches.delete(batchId);
            return;
          }
          const mouthX = currentPet.x;
          const mouthY = currentPet.y - 4 * currentPet.scale;
          const vacRes =
            typeof coinPool.startVacuum === 'function'
              ? coinPool.startVacuum({
                  batchId,
                  targetX: mouthX,
                  targetY: mouthY,
                  staggerMs: 52,
                  durationMs: 380,
                  onComplete: (summary) => {
                    if (batchEntry.settled) return;
                    batchEntry.settled = true;
                    pendingReverseHermitBatches.delete(batchId);
                    if (isFlowCancelled() || !summary || summary.totalCoins <= 0) {
                      return;
                    }
                    creditReverseHermitCoins(summary.totalCoins, flowEpoch);
                  },
                })
              : null;
          if (vacRes && vacRes.started) {
            if (typeof stateMachine.triggerCardExpression === 'function') {
              stateMachine.triggerCardExpression('shy_pout', vacRes.totalDurationMs + 260);
            }
          } else {
            pendingReverseHermitBatches.delete(batchId);
          }
        });
      };

      if (bridge && typeof bridge.removeRandomItems === 'function') {
        Promise.resolve(bridge.removeRandomItems({ minCount: minRemove, maxCount: maxRemove, excludeIds }))
          .then((res) => {
            if (isFlowCancelled()) return;
            const removedItems = res && res.ok && Array.isArray(res.removedItems) ? res.removedItems : [];
            runCoinBurst(removedItems);
          })
          .catch(() => {
            if (isFlowCancelled()) return;
            runCoinBurst([]);
          });
      } else {
        runCoinBurst([]);
      }
      return { started: true };
    }

    function clearActiveCardTimers() {
      for (const timerId of activeCardTimers) {
        window.clearTimeout(timerId);
      }
      activeCardTimers.clear();
    }

    function clearActiveChestLootTimers() {
      for (const timerId of activeChestLootTimers) {
        window.clearTimeout(timerId);
      }
      activeChestLootTimers.clear();
    }

    function scheduleChestLootTimeout(delayMs, fn) {
      if (typeof fn !== 'function') return null;
      const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? Math.round(delayMs) : 0;
      const id = window.setTimeout(() => {
        activeChestLootTimers.delete(id);
        if (isDestroyed || fluteMode.isSpared()) return;
        fn();
      }, safeDelay);
      activeChestLootTimers.add(id);
      return id;
    }

    function clearActivePillTimers() {
      for (const timerId of activePillTimers) {
        window.clearTimeout(timerId);
      }
      activePillTimers.clear();
      if (pillSfxDelayTimer !== null) {
        window.clearTimeout(pillSfxDelayTimer);
        pillSfxDelayTimer = null;
      }
    }

    function schedulePillTimeout(delayMs, fn) {
      if (typeof fn !== 'function') return null;
      const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? Math.round(delayMs) : 0;
      const id = window.setTimeout(() => {
        activePillTimers.delete(id);
        if (isDestroyed || fluteMode.isSpared()) return;
        fn();
      }, safeDelay);
      activePillTimers.add(id);
      return id;
    }

    function spawnPillPuddle(spec = null) {
      const s = spec && typeof spec === 'object' ? spec : {};
      if (pillPuddles.length >= 6) {
        pillPuddles.shift();
      }
      pillPuddles.push({
        active: true,
        kind: typeof s.kind === 'string' && s.kind ? s.kind : 'lemon',
        x: Number.isFinite(s.x) ? s.x : currentPet.x,
        y: Number.isFinite(s.y) ? s.y : currentPet.y + metrics.groundOffsetY,
        radius: Number.isFinite(s.radius) && s.radius > 0 ? s.radius : 48,
        isHorse: Boolean(s.isHorse),
        variant: Number.isSafeInteger(s.variant) ? s.variant : Math.floor(Math.random() * 6),
        ageMs: 0,
        durationMs: Number.isFinite(s.durationMs) && s.durationMs > 0 ? s.durationMs : 8000,
        alpha: 1,
        slowZone: Boolean(s.slowZone),
        slowMultiplier: Number.isFinite(s.slowMultiplier) && s.slowMultiplier > 0 ? s.slowMultiplier : 0.45,
        fromPill: true,
      });
    }

    function startPillSlipSlide(spec = null) {
      const s = spec && typeof spec === 'object' ? spec : {};
      const distance = Number.isFinite(s.distance) && s.distance > 0 ? s.distance : 140;
      const durationMs = Number.isFinite(s.durationMs) && s.durationMs > 60 ? s.durationMs : 680;
      const hasCursor = mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y);
      const ang = Number.isFinite(s.angle)
        ? s.angle
        : hasCursor
          ? Math.atan2(mouse.y - currentPet.y, mouse.x - currentPet.x)
          : Math.random() * Math.PI * 2;
      const clampedTarget = clampAnchor(
        { x: anchor.x + Math.cos(ang) * distance, y: anchor.y + Math.sin(ang) * distance },
        viewport.width,
        viewport.height,
        metrics.clampMargin
      );
      pillSlipMotion = {
        elapsedMs: 0,
        durationMs,
        startX: anchor.x,
        startY: anchor.y,
        targetX: clampedTarget.x,
        targetY: clampedTarget.y,
        liftPx: Number.isFinite(s.liftPx) && s.liftPx > 0 ? s.liftPx : 0,
      };
    }

    function resetTransientPillEffects(options = null) {
      const opts = options && typeof options === 'object' ? options : {};
      clearActivePillTimers();
      cancelPillBurstSequence();
      pillSlipMotion = null;
      pillPuddles.length = 0;
      pillTrailCarryMs = 0;
      if (opts.resetSessionCounters) {
        pubertyEatCount = 0;
      }
      if (pillTempEffects && typeof pillTempEffects.reset === 'function') {
        pillTempEffects.reset();
      }
      if (opts.clearCompanions !== false && companionPool && typeof companionPool.clearFromPill === 'function') {
        companionPool.clearFromPill();
      }
      if (opts.clearSpecialDrops && specialDropPool && typeof specialDropPool.clearFromPill === 'function') {
        specialDropPool.clearFromPill();
      }
      if (opts.clearSpawnedPills && pillPool && typeof pillPool.clearFromPill === 'function') {
        pillPool.clearFromPill();
      }
      if (opts.cancelBombs && bombPool && typeof bombPool.cancelActiveBombs === 'function') {
        bombPool.cancelActiveBombs();
      }
      if (stateMachine && typeof stateMachine.resetCardTransientState === 'function') {
        stateMachine.resetCardTransientState(performance.now());
      }
      if (opts.clearBanners && pillPool && typeof pillPool.hideBanner === 'function') {
        pillPool.hideBanner();
      }
      updatePetTransform();
      return { ok: true };
    }

    function spawnCardShockwave(spec = null) {
      const s = spec && typeof spec === 'object' ? spec : {};
      const size = s.size === 'large' ? 'large' : s.size === 'small' ? 'small' : 'medium';
      const durationMs =
        Number.isFinite(s.durationMs) && s.durationMs > 80
          ? s.durationMs
          : size === 'large'
            ? 480
            : size === 'medium'
              ? 400
              : 340;
      if (cardShockwaves.length >= 8) {
        cardShockwaves.shift();
      }
      cardShockwaves.push({
        x: currentPet.x,
        y: currentPet.y + metrics.groundOffsetY,
        size,
        maxRadius: Number.isFinite(s.maxRadius) && s.maxRadius > 10 ? s.maxRadius : null,
        fillColor: typeof s.fillColor === 'string' && s.fillColor ? s.fillColor : null,
        color: typeof s.color === 'string' && s.color ? s.color : '#dc2626',
        ageMs: 0,
        durationMs,
      });
    }

    function startCardLeap(spec = null) {
      const s = spec && typeof spec === 'object' ? spec : {};
      const durationMs = Number.isFinite(s.durationMs) && s.durationMs > 40 ? s.durationMs : 380;
      const startPt = { x: anchor.x, y: anchor.y };
      let rawTarget;
      if (s.targetMode === 'center_or_mouse') {
        const centerPt = pickSafeWorkAreaPoint('center');
        if (mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y)) {
          // 朝鼠标侧落点靠拢（在中心与鼠标之间取安全落点，既追人又不飞出屏幕）
          rawTarget = {
            x: Math.round(mouse.x * 0.65 + centerPt.x * 0.35),
            y: Math.round(mouse.y * 0.65 + centerPt.y * 0.35),
          };
        } else {
          rawTarget = centerPt;
        }
      } else {
        const dx = Number.isFinite(s.dx) ? s.dx : 0;
        const dy = Number.isFinite(s.dy) ? s.dy : 0;
        rawTarget = { x: startPt.x + dx, y: startPt.y + dy };
      }
      const clampedTarget = clampAnchor(rawTarget, viewport.width, viewport.height, metrics.clampMargin);
      cardLeapMotion = {
        elapsedMs: 0,
        durationMs,
        startX: startPt.x,
        startY: startPt.y,
        targetX: clampedTarget.x,
        targetY: clampedTarget.y,
      };
    }

    function scheduleCardTimeout(delayMs, fn) {
      if (typeof fn !== 'function') return null;
      const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? Math.round(delayMs) : 0;
      const id = window.setTimeout(() => {
        activeCardTimers.delete(id);
        if (isAppQuitting() || fluteMode.isSpared()) return;
        fn();
      }, safeDelay);
      activeCardTimers.add(id);
      return id;
    }

    function startCardPerimeterFlight(durationMs = 3200) {
      const margin = Math.max(metrics.clampMargin, 72);
      const ax = workArea && Number.isFinite(workArea.x) ? workArea.x : 0;
      const ay = workArea && Number.isFinite(workArea.y) ? workArea.y : 0;
      const aw = workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : viewport.width;
      const ah = workArea && Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : viewport.height;
      const leftX = Math.round(ax + margin);
      const rightX = Math.max(leftX + 10, Math.round(ax + aw - margin));
      const topY = Math.round(ay + Math.max(margin, 84));
      const bottomY = Math.max(topY + 10, Math.round(ay + ah - margin));
      const origin = { x: anchor.x, y: anchor.y };
      cardPerimeterFlight = {
        elapsedMs: 0,
        durationMs: Number.isFinite(durationMs) && durationMs > 400 ? durationMs : 3200,
        origin,
        waypoints: [
          origin,
          { x: origin.x, y: topY },
          { x: rightX, y: topY },
          { x: rightX, y: bottomY },
          { x: leftX, y: bottomY },
          { x: leftX, y: topY },
          origin,
        ],
      };
    }

    function resetTransientCardEffects(options = null) {
      const opts = options && typeof options === 'object' ? options : {};
      clearActiveCardTimers();
      clearPendingReverseHermitBatches();
      if (cardPerimeterFlight) {
        if (opts.restoreFlightOrigin !== false && cardPerimeterFlight.origin) {
          anchor = clampAnchor(cardPerimeterFlight.origin, viewport.width, viewport.height, metrics.clampMargin);
        }
        cardPerimeterFlight = null;
      }
      cardLeapMotion = null;
      cardShockwaves.length = 0;
      teleportBeams.length = 0;
      giantbookOverlay.active = false;
      giantbookOverlay.key = null;
      giantbookOverlay.elapsedMs = 0;
      petHurtState.flashRemainingMs = 0;
      petHurtState.stainRemainingMs = 0;
      cardTrailCarryMs = 0;
      cancelPillBurstSequence();
      if (petTempEffects) petTempEffects.reset();
      if (pillTempEffects) pillTempEffects.reset();
      if (opts.cancelBombs && bombPool && typeof bombPool.cancelActiveBombs === 'function') {
        bombPool.cancelActiveBombs();
      }
      if (stateMachine && typeof stateMachine.resetCardTransientState === 'function') {
        stateMachine.resetCardTransientState(performance.now());
      }
      if (opts.clearBanners) {
        if (cardPool && typeof cardPool.hideBanner === 'function') cardPool.hideBanner();
        if (pillPool && typeof pillPool.hideBanner === 'function') pillPool.hideBanner();
        if (reminderHint.active && reminderHint.type === 'item_unlock') {
          reminderHint.active = false;
          reminderHint.alpha = 0;
        }
      }
      updatePetTransform();
      return { ok: true };
    }

    function emitCardTears(spec) {
      if (!tearsEnabled || !spec || typeof spec !== 'object' || !bulletPool) return;
      const ox = currentPet.x;
      const oy = currentPet.y;
      const hasCursor = Number.isFinite(mouse.x) && Number.isFinite(mouse.y);
      const aimAngle = hasCursor ? Math.atan2(mouse.y - oy, mouse.x - ox) : 0;
      const pattern = spec.pattern || 'ring_red';

      if (pattern === 'aim_homing_purple') {
        const speed = Number.isFinite(spec.speed) ? spec.speed : 250;
        const spread = (Math.random() - 0.5) * 0.22;
        const ang = aimAngle + spread;
        bulletPool.spawnBullet({
          x: ox,
          y: oy,
          vx: Math.cos(ang) * speed,
          vy: Math.sin(ang) * speed,
          z: 22,
          vz: 24,
          gravity: 110,
          radius: spec.radius || 11,
          colorTheme: 'purple',
          homing: true,
          fromCard: true,
        });
      } else if (pattern === 'ring_red') {
        const count = Number.isSafeInteger(spec.count) && spec.count > 0 ? spec.count : 10;
        const speed = Number.isFinite(spec.speed) ? spec.speed : 185;
        for (let i = 0; i < count; i += 1) {
          const ang = (Math.PI * 2 * i) / count;
          bulletPool.spawnBullet({
            x: ox,
            y: oy,
            vx: Math.cos(ang) * speed,
            vy: Math.sin(ang) * speed,
            z: 20,
            vz: 40,
            gravity: 190,
            radius: spec.radius || 10,
            colorTheme: 'red',
            fromCard: true,
          });
        }
      } else if (pattern === 'soy_stream') {
        const speed = Number.isFinite(spec.speed) ? spec.speed : 310;
        const jitter = (Math.random() - 0.5) * 0.24;
        const ang = aimAngle + jitter;
        bulletPool.spawnBullet({
          x: ox,
          y: oy,
          vx: Math.cos(ang) * speed,
          vy: Math.sin(ang) * speed,
          z: 20,
          vz: 18,
          gravity: 120,
          radius: spec.radius || 6.5,
          colorTheme: 'red',
          fromCard: true,
        });
      } else if (pattern === 'slow_bubbles') {
        const count = Number.isSafeInteger(spec.count) && spec.count > 0 ? spec.count : 3;
        const speed = Number.isFinite(spec.speed) ? spec.speed : 75;
        for (let i = 0; i < count; i += 1) {
          const ang = Math.random() * Math.PI * 2;
          bulletPool.spawnBullet({
            x: ox + (Math.random() - 0.5) * 16,
            y: oy + (Math.random() - 0.5) * 12,
            vx: Math.cos(ang) * speed,
            vy: Math.sin(ang) * speed - 18,
            z: 24,
            vz: 26,
            gravity: 60,
            radius: spec.radius || 7,
            colorTheme: 'red',
            fromCard: true,
          });
        }
      } else if (pattern === 'fan_triple') {
        const speed = Number.isFinite(spec.speed) ? spec.speed : 250;
        const offsets = [-0.28, 0, 0.28];
        for (let i = 0; i < offsets.length; i += 1) {
          const ang = aimAngle + offsets[i];
          bulletPool.spawnBullet({
            x: ox,
            y: oy,
            vx: Math.cos(ang) * speed,
            vy: Math.sin(ang) * speed,
            z: 20,
            vz: 25,
            gravity: 135,
            radius: spec.radius || 10,
            colorTheme: 'red',
            fromCard: !spec.fromPill,
            fromPill: Boolean(spec.fromPill),
          });
        }
      } else if (pattern === 'pill_range_down') {
        const count = Number.isSafeInteger(spec.count) && spec.count > 0 ? spec.count : 3;
        for (let i = 0; i < count; i += 1) {
          const ang = aimAngle + (i - (count - 1) / 2) * 0.22;
          bulletPool.spawnBullet({
            x: ox,
            y: oy,
            vx: Math.cos(ang) * 58,
            vy: Math.sin(ang) * 58,
            z: 20,
            vz: 16,
            gravity: 540,
            radius: 10,
            colorTheme: 'red',
            fromPill: true,
          });
        }
      } else if (pattern === 'pill_range_up') {
        const speed = 380;
        bulletPool.spawnBullet({
          x: ox,
          y: oy,
          vx: Math.cos(aimAngle) * speed,
          vy: Math.sin(aimAngle) * speed,
          z: 24,
          vz: 14,
          gravity: 26,
          radius: 10,
          maxLifetimeMs: 3600,
          colorTheme: 'red',
          fromPill: true,
        });
      } else if (pattern === 'pill_tears_down_heavy') {
        const speed = 105;
        bulletPool.spawnBullet({
          x: ox,
          y: oy,
          vx: Math.cos(aimAngle) * speed,
          vy: Math.sin(aimAngle) * speed,
          z: 26,
          vz: 38,
          gravity: 155,
          radius: Number.isFinite(spec.radius) ? spec.radius : 20,
          visualScale: 1.45,
          colorTheme: 'red',
          fromPill: true,
        });
      } else if (pattern === 'pill_wizard_cross') {
        const angles = spec.doubleShot
          ? [aimAngle - Math.PI / 4, aimAngle + Math.PI / 4, aimAngle - (Math.PI * 3) / 4, aimAngle + (Math.PI * 3) / 4]
          : [aimAngle - Math.PI / 4, aimAngle + Math.PI / 4];
        for (let i = 0; i < angles.length; i += 1) {
          const ang = angles[i];
          bulletPool.spawnBullet({
            x: ox,
            y: oy,
            vx: Math.cos(ang) * 240,
            vy: Math.sin(ang) * 240,
            z: 20,
            vz: 22,
            gravity: 130,
            radius: 9.5,
            colorTheme: 'red',
            fromPill: true,
          });
        }
      } else if (pattern === 'pill_horf_ipecac') {
        const count = Number.isSafeInteger(spec.count) && spec.count > 0 ? spec.count : 1;
        for (let i = 0; i < count; i += 1) {
          const ang = aimAngle + (i - (count - 1) / 2) * 0.28;
          bulletPool.spawnBullet({
            x: ox,
            y: oy,
            vx: Math.cos(ang) * 255,
            vy: Math.sin(ang) * 255,
            z: 24,
            vz: 145,
            gravity: 270,
            radius: 14,
            color: '#4ade80',
            tintColor: '#22c55e',
            smokeBurstColor: '#4ade80',
            colorTheme: 'red',
            fromPill: true,
          });
        }
      } else if (pattern === 'pill_shot_speed_down_bubbles') {
        const count = Number.isSafeInteger(spec.count) && spec.count > 0 ? spec.count : 5;
        const lifetimeMs = Number.isFinite(spec.lifetimeMs) && spec.lifetimeMs > 0 ? spec.lifetimeMs : 4000;
        for (let i = 0; i < count; i += 1) {
          const ang = aimAngle + (i - (count - 1) / 2) * 0.24;
          bulletPool.spawnBullet({
            x: ox + Math.cos(ang) * 14,
            y: oy + Math.sin(ang) * 14,
            vx: Math.cos(ang) * 44,
            vy: Math.sin(ang) * 44,
            z: 26,
            vz: 12,
            gravity: 12,
            radius: 11,
            maxLifetimeMs: lifetimeMs,
            colorTheme: 'red',
            fromPill: true,
          });
        }
      } else if (pattern === 'pill_shot_speed_up_sniper') {
        const speed = 640;
        bulletPool.spawnBullet({
          x: ox,
          y: oy,
          vx: Math.cos(aimAngle) * speed,
          vy: Math.sin(aimAngle) * speed,
          z: 22,
          vz: 6,
          gravity: 18,
          radius: 9.5,
          maxLifetimeMs: 2600,
          colorTheme: 'red',
          fromPill: true,
        });
      }
    }

    function buildCardExecutionContext(pickedCard, nowMs) {
      let lastUnlockAllCollected = false;
      return {
        rng: Math.random,
        workArea,
        viewport,
        pickSpreadPoints(count, opts = null) {
          if (cardEffectsApi && typeof cardEffectsApi.pickSpreadWorkAreaPoints === 'function') {
            return cardEffectsApi.pickSpreadWorkAreaPoints(count, workArea, viewport, Math.random, opts);
          }
          const out = [];
          for (let i = 0; i < (count || 1); i += 1) {
            out.push(pickSafeWorkAreaPoint('random'));
          }
          return out;
        },
        teleport(mode, opts = null) {
          const o = opts && typeof opts === 'object' ? opts : {};
          const useBeam = o.beam !== false && mode !== 'opposite_half_random';
          const oldGx = currentPet.x;
          const oldGy = currentPet.y + metrics.groundOffsetY;
          const pt = pickSafeWorkAreaPoint(mode || 'random');
          anchor = clampAnchor(pt, viewport.width, viewport.height, metrics.clampMargin);
          orbitBlend = 0;
          updatePetTransform();
          const newGx = currentPet.x;
          const newGy = currentPet.y + metrics.groundOffsetY;
          if (useBeam) {
            const theme = typeof o.beamTheme === 'string' && o.beamTheme ? o.beamTheme : 'holy_white';
            const shortBeam = Boolean(o.shortBeam);
            if (!o.skipDepartBeam) {
              spawnTeleportBeam({ x: oldGx, y: oldGy, theme, phase: 'depart', shortBeam });
            }
            if (!o.skipArriveBeam) {
              spawnTeleportBeam({ x: newGx, y: newGy, theme, phase: 'arrive', shortBeam });
            }
            if (o.playTeleportSfx !== false) {
              audioManager.unlock();
              audioManager.play('pill_teleport', { volumeScale: 0.9 });
            }
          }
        },
        spawnTeleportBeam(opts = null) {
          spawnTeleportBeam(opts);
        },
        showGiantbook(key, opts = null) {
          showGiantbookOverlay(key, opts);
        },
        triggerHurtFeedback(opts = null) {
          triggerHurtFeedback(opts);
        },
        executeReverseHermit(spec = null) {
          return executeReverseHermitFlow(spec);
        },
        playSfx(name, opts) {
          if (!name) return;
          audioManager.unlock();
          audioManager.play(name, opts);
        },
        spawnParticles(preset, count = 14, offset = null) {
          if (!cardPool || !preset) return;
          const ox =
            offset && Number.isFinite(offset.x)
              ? offset.x
              : currentPet.x + (offset && Number.isFinite(offset.offsetX) ? offset.offsetX : 0);
          const oy =
            offset && Number.isFinite(offset.y)
              ? offset.y
              : currentPet.y + (offset && Number.isFinite(offset.offsetY) ? offset.offsetY : 0);
          cardPool.spawnParticles(preset, ox, oy, count);
        },
        spawnSmoke(count = 10, offset = null) {
          if (!bulletPool) return;
          const ox =
            offset && Number.isFinite(offset.x)
              ? offset.x
              : currentPet.x + (offset && Number.isFinite(offset.offsetX) ? offset.offsetX : 0);
          const oy =
            offset && Number.isFinite(offset.y)
              ? offset.y
              : currentPet.y + (offset && Number.isFinite(offset.offsetY) ? offset.offsetY : 0);
          bulletPool.spawnSmokeBurst({
            x: ox,
            y: oy,
            count,
            durationMs: offset && Number.isFinite(offset.durationMs) ? offset.durationMs : 650,
            color: offset && typeof offset.color === 'string' ? offset.color : undefined,
            colors: offset && Array.isArray(offset.colors) ? offset.colors : undefined,
          });
        },
        spawnSmokeAt(x, y, opts = null) {
          if (!bulletPool || !Number.isFinite(x) || !Number.isFinite(y)) return;
          const o = opts && typeof opts === 'object' ? opts : {};
          bulletPool.spawnSmokeBurst({
            x,
            y,
            count: Number.isFinite(o.count) ? o.count : 12,
            durationMs: Number.isFinite(o.durationMs) ? o.durationMs : 720,
            color: typeof o.color === 'string' ? o.color : undefined,
            colors: Array.isArray(o.colors) ? o.colors : undefined,
          });
        },
        spawnRockCrackAt(x, y, opts = null) {
          if (!bulletPool || !Number.isFinite(x) || !Number.isFinite(y)) return;
          const o = opts && typeof opts === 'object' ? opts : {};
          bulletPool.spawnStain({
            x,
            y,
            radius: Number.isFinite(o.radius) ? o.radius : 22,
            fadeMs: Number.isFinite(o.fadeMs) ? o.fadeMs : 2600,
            color: typeof o.color === 'string' && o.color ? o.color : '#44403c',
          });
        },
        spawnBloodStain(offset = null) {
          if (!tearsEnabled || !bulletPool) return;
          const ox =
            offset && Number.isFinite(offset.x)
              ? offset.x
              : currentPet.x + (offset && Number.isFinite(offset.offsetX) ? offset.offsetX : 0);
          const oy =
            offset && Number.isFinite(offset.y)
              ? offset.y
              : currentPet.y + metrics.groundOffsetY + (offset && Number.isFinite(offset.offsetY) ? offset.offsetY : 0);
          bulletPool.spawnStain({
            x: ox,
            y: oy,
            radius: offset && Number.isFinite(offset.radius) ? offset.radius : 18,
            fadeMs: offset && Number.isFinite(offset.fadeMs) ? offset.fadeMs : 3000,
            color: offset && typeof offset.color === 'string' ? offset.color : undefined,
          });
        },
        triggerExpression(expressionId, durationMs = 2000) {
          if (typeof stateMachine.triggerCardExpression === 'function') {
            stateMachine.triggerCardExpression(expressionId, durationMs);
          }
        },
        playIntroDescend() {
          if (typeof stateMachine.playIntroDescend === 'function') {
            stateMachine.playIntroDescend();
          }
        },
        triggerSkill(skill, opts = null) {
          if (typeof stateMachine.triggerCardSkill === 'function') {
            stateMachine.triggerCardSkill(
              skill,
              Object.assign({}, opts && typeof opts === 'object' ? opts : null, { fromCard: true }),
              performance.now()
            );
          }
        },
        triggerDeath() {
          if (typeof stateMachine.triggerCardDeath === 'function') {
            stateMachine.triggerCardDeath(nowMs);
          }
        },
        spawnBomb(opts = null) {
          const o = opts && typeof opts === 'object' ? opts : {};
          const maxActive =
            Number.isSafeInteger(o.maxActive) && o.maxActive >= 1 ? Math.min(3, o.maxActive) : 1;
          const bx = Number.isFinite(o.x) ? o.x : undefined;
          const by = Number.isFinite(o.y) ? o.y : undefined;
          const assetsAvail = getAvailableV102Assets();
          if (assetsAvail.mega_troll_bomb && bombPool && bombPool.getActiveBombCount() < maxActive && !getLocalNonFullscreenBombGuardReason()) {
            refreshFullscreenStatusAsync(false).then((fsInfo) => {
              const fsPaused = Boolean(fsInfo && fsInfo.fullscreenPaused);
              if (!fsPaused && !isBombGuardBlocked(fsPaused) && bombPool && bombPool.getActiveBombCount() < maxActive) {
                bombPool.spawnBomb({
                  originX: Number.isFinite(bx) ? bx : currentPet.x,
                  originY: Number.isFinite(by) ? by : currentPet.y,
                  x: bx,
                  y: by,
                  maxActive,
                  workArea,
                  viewport,
                  guardBlocked: false,
                  assetsAvailable: true,
                  fromCard: true,
                  timestamp: performance.now(),
                });
              } else {
                bulletPool.spawnSmokeBurst({
                  x: Number.isFinite(bx) ? bx : currentPet.x,
                  y: Number.isFinite(by) ? by : currentPet.y,
                  count: 10,
                  durationMs: 600,
                });
              }
            });
          } else {
            bulletPool.spawnSmokeBurst({
              x: Number.isFinite(bx) ? bx : currentPet.x,
              y: Number.isFinite(by) ? by : currentPet.y,
              count: 10,
              durationMs: 600,
            });
          }
        },
        spawnSpecialDrop(kind, opts = null) {
          if (!specialDropPool) return false;
          if (specialDropPool.getActiveDropCount() >= specialDropPool.getMaxDrops()) return false;
          const o = opts && typeof opts === 'object' ? opts : {};
          const ox = Number.isFinite(o.originX) ? o.originX : Number.isFinite(o.x) ? o.x : currentPet.x;
          const oy = Number.isFinite(o.originY) ? o.originY : Number.isFinite(o.y) ? o.y : currentPet.y;
          const spawned = specialDropPool.spawnDrop(
            Object.assign(
              {
                kind,
                originX: ox,
                originY: oy,
                targetX: Number.isFinite(o.targetX) ? o.targetX : Number.isFinite(o.x) ? o.x : undefined,
                targetY: Number.isFinite(o.targetY) ? o.targetY : Number.isFinite(o.y) ? o.y : undefined,
                enforceSideClearance: true,
                source: typeof o.source === 'string' && o.source ? o.source : 'card',
                fromCard: true,
                workArea,
                viewport,
                timestamp: performance.now(),
              },
              getPetDropAvoidanceMeta()
            )
          );
          return Boolean(spawned);
        },
        spawnCoin(kind = 'penny', opts = null) {
          if (!coinPool) return false;
          const o = opts && typeof opts === 'object' ? opts : {};
          let resolvedKind = kind;
          if (kind === 'random') {
            const r = Math.random();
            resolvedKind = r < 0.12 ? 'dime' : r < 0.36 ? 'nickel' : 'penny';
          }
          const src = typeof o.source === 'string' && o.source ? o.source : 'card';
          const ox = Number.isFinite(o.originX) ? o.originX : Number.isFinite(o.x) ? o.x : currentPet.x;
          const oy = Number.isFinite(o.originY) ? o.originY : Number.isFinite(o.y) ? o.y : currentPet.y;
          const spawned = coinPool.spawnCoin(
            Object.assign(
              {
                kind: resolvedKind,
                originX: ox,
                originY: oy,
                targetX: Number.isFinite(o.targetX) ? o.targetX : Number.isFinite(o.x) ? o.x : undefined,
                targetY: Number.isFinite(o.targetY) ? o.targetY : Number.isFinite(o.y) ? o.y : undefined,
                enforceSideClearance: true,
                source: src,
                fromCard: true,
                workArea,
                viewport,
                timestamp: performance.now(),
              },
              getPetDropAvoidanceMeta()
            )
          );
          return Boolean(spawned);
        },
        collectAllDesktopCoins() {
          if (!coinPool || typeof coinPool.collectAllActiveCoins !== 'function') return 0;
          const collected = coinPool.collectAllActiveCoins(performance.now());
          if (Array.isArray(collected) && collected.length > 0 && bridge && typeof bridge.earnCoins === 'function') {
            for (let i = 0; i < collected.length; i += 1) {
              const item = collected[i];
              bridge.earnCoins({
                source: 'pickup',
                kind: item.kind,
                amount: item.value,
              });
            }
          }
          return Array.isArray(collected) ? collected.length : 0;
        },
        fireTears(spec) {
          emitCardTears(spec);
        },
        applyTempEffect(patch) {
          if (petTempEffects && typeof petTempEffects.applyPatch === 'function') {
            petTempEffects.applyPatch(patch);
          }
        },
        schedule(delayMs, fn) {
          return scheduleCardTimeout(delayMs, fn);
        },
        startPerimeterFlight(durationMs) {
          startCardPerimeterFlight(durationMs);
        },
        getSkyExitHeightPx() {
          const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;
          return Math.max(480, Math.round(currentPet.y + 180), Math.round(vh * 0.78));
        },
        startCardLeap(spec) {
          startCardLeap(spec);
        },
        spawnShockwave(spec) {
          spawnCardShockwave(spec);
        },
        triggerPillBurst(count = 3, intervalMs = 900) {
          if (!pillEffectsApi || typeof pillEffectsApi.buildGoldPillBurstQueue !== 'function') return;
          const built = pillEffectsApi.buildGoldPillBurstQueue({
            count,
            intervalMs,
            fromCard: true,
          });
          if (built && built.ok && Array.isArray(built.queue) && built.queue.length > 0) {
            triggerPillBurstSequence(built.queue, { intervalMs });
          }
        },
        spawnChests(kind = 'chest_golden', count = 2, opts = null) {
          if (!companionPool) return [];
          const o = opts && typeof opts === 'object' ? opts : {};
          const ox = currentPet.x + (Number.isFinite(o.offsetX) ? o.offsetX : 0);
          const oy = currentPet.y + (Number.isFinite(o.offsetY) ? o.offsetY : 0);
          const petAvoid = getPetDropAvoidanceMeta();
          if (count === 1 && (Number.isFinite(o.offsetX) || Number.isFinite(o.offsetY))) {
            const one = companionPool.spawn(
              Object.assign(
                {
                  kind,
                  originX: currentPet.x,
                  originY: currentPet.y,
                  targetX: ox,
                  targetY: oy,
                  enforceSideClearance: true,
                  source: (typeof o.source === 'string' && o.source) || 'card',
                  fromCard: true,
                  fromPill: Boolean(o.fromPill),
                  fromChest: Boolean(o.fromChest),
                  workArea,
                  viewport,
                  timestamp: performance.now(),
                },
                petAvoid
              )
            );
            return one ? [one] : [];
          }
          return companionPool.spawnChestRing(
            kind,
            count,
            Object.assign(
              {
                originX: ox,
                originY: oy,
                source: (typeof o.source === 'string' && o.source) || 'card',
                fromCard: true,
                fromPill: Boolean(o.fromPill),
                fromChest: Boolean(o.fromChest),
                workArea,
                viewport,
                timestamp: performance.now(),
              },
              petAvoid
            )
          );
        },
        isAllItemsCollected() {
          return lastUnlockAllCollected;
        },
        consumePetStatus(cost = null) {
          if (!bridge || typeof bridge.consumePetStatus !== 'function') return;
          Promise.resolve(
            bridge.consumePetStatus(
              Object.assign({ vitality: 15, fullness: 15, mood: 10, reason: 'card_lovers_rev' }, cost || null)
            )
          ).catch(() => {});
        },
        unlockRandomItem(opts = null) {
          if (!bridge || typeof bridge.unlockRandomItem !== 'function') return;
          const o = opts && typeof opts === 'object' ? opts : {};
          Promise.resolve(bridge.unlockRandomItem())
            .then((res) => {
              if (isDestroyed || fluteMode.isSpared()) return;
              lastUnlockAllCollected = Boolean(res && res.ok && res.allCollected);
              if (res && res.ok && res.unlocked && res.item) {
                showItemUnlockBanner(res.item, { nowMs: performance.now(), durationMs: 3600 });
                if (cardPool) {
                  cardPool.spawnParticles('star_shower', currentPet.x, currentPet.y - 24, 18);
                }
              } else if (res && res.ok && res.allCollected) {
                if (cardPool) {
                  cardPool.spawnParticles('star_shower', currentPet.x, currentPet.y - 24, 20);
                }
                // 仅逆位 XVII - 星星？（onAllCollected: 'lucky_rain'）在全图鉴时补落幸运硬币；正位 XVII - 星星保持零兜底
                if (o.onAllCollected === 'lucky_rain' && coinPool) {
                  coinPool.spawnCoin(
                    Object.assign(
                      {
                        kind: 'lucky',
                        originX: currentPet.x + (Number.isFinite(o.offsetX) ? o.offsetX : 0),
                        originY: currentPet.y + (Number.isFinite(o.offsetY) ? o.offsetY : 0),
                        source: 'card_stars_rev_all_collected',
                        fromCard: true,
                        workArea,
                        viewport,
                        timestamp: performance.now(),
                      },
                      getPetDropAvoidanceMeta()
                    )
                  );
                }
              }
            })
            .catch(() => {});
        },
        grantBonusLuck(amount = 1) {
          if (bridge && typeof bridge.collectPocketCard === 'function') {
            bridge
              .collectPocketCard({
                cardId: pickedCard.cardId,
                reversed: Boolean(pickedCard.reversed),
                reward: { dailyLuck: amount },
              })
              .catch(() => {});
          }
          showPetToast(`幸运 +${amount}`, 2400, performance.now());
        },
        grantFallbackKey(amount = 1) {
          if (bridge && typeof bridge.collectPocketCard === 'function') {
            bridge
              .collectPocketCard({
                cardId: pickedCard.cardId,
                reversed: Boolean(pickedCard.reversed),
                reward: { keys: amount },
              })
              .catch(() => {});
          }
        },
      };
    }

    function executeCardPetEffect(effect, pickedCard, nowMs) {
      if (!effect || typeof effect !== 'object') return;

      // 1. 核真翻牌音效 + 卡牌专属特效音（取消逆位空 sfx 误兜底 devil_card，避免 #56/#63/#65 误播）
      audioManager.unlock();
      audioManager.play(effect.flipSfx || (pickedCard.reversed ? 'card_flip_dark' : 'card_flip_light'));
      if (effect.sfx && effect.sfx !== effect.flipSfx) {
        audioManager.play(effect.sfx, { volumeScale: 0.85 });
      }

      // 2. 初始粒子演出（零交互，自动过期）
      if (cardPool && effect.particlePreset) {
        cardPool.spawnParticles(effect.particlePreset, currentPet.x, currentPet.y, 16);
      }

      // 3. 1 对 1 专属卡牌处理器执行（全部衍生掉落/动作强制 fromCard: true）
      if (cardEffectsApi && typeof cardEffectsApi.executeCardEffect === 'function') {
        const ctx = buildCardExecutionContext(pickedCard, nowMs);
        cardEffectsApi.executeCardEffect(effect.id, ctx);
      }
    }

    function handleDesktopCardCollected(pickedCard, clickNow = performance.now(), extraOpts = null) {
      if (!pickedCard || !Number.isSafeInteger(pickedCard.cardId)) return null;
      const opts = extraOpts && typeof extraOpts === 'object' ? extraOpts : {};
      const effect =
        cardEffectsApi && typeof cardEffectsApi.getCardEffect === 'function'
          ? cardEffectsApi.getCardEffect(pickedCard.cardId)
          : null;

      executeCardPetEffect(effect, pickedCard, clickNow);

      const isReversed = Boolean(pickedCard.reversed);
      const localCollectedList = isReversed
        ? pocketCodex && Array.isArray(pocketCodex.collected_reverse_tarot_ids)
          ? pocketCodex.collected_reverse_tarot_ids
          : []
        : pocketCodex && Array.isArray(pocketCodex.collected_tarot_ids)
        ? pocketCodex.collected_tarot_ids
        : [];
      const preCheckedIsNew = !localCollectedList.includes(Number(pickedCard.cardId));

      const progressLabel =
        typeof opts.progressLabel === 'string' && opts.progressLabel.trim().length > 0
          ? opts.progressLabel.trim()
          : '';
      const displayNameZh =
        pickedCard.nameZh ||
        (effect && effect.displayName) ||
        (cardEffectsApi && typeof cardEffectsApi.getCardDisplayName === 'function'
          ? cardEffectsApi.getCardDisplayName(pickedCard.cardId)
          : '');

      const bannerPayload = {
        cardId: pickedCard.cardId,
        reversed: isReversed,
        nameZh: displayNameZh,
        progressLabel,
        crop: pickedCard.crop || null,
        isNew: preCheckedIsNew,
      };
      if (pillPool && typeof pillPool.hideBanner === 'function') {
        pillPool.hideBanner();
      }
      if (cardPool) {
        cardPool.showBanner(bannerPayload);
      }

      if (bridge && typeof bridge.collectPocketCard === 'function') {
        bridge
          .collectPocketCard({
            cardId: pickedCard.cardId,
            reversed: isReversed,
            reward: effect && effect.reward ? effect.reward : null,
          })
          .then((res) => {
            if (!res || !res.ok) return;
            if (res.pocket_codex && typeof res.pocket_codex === 'object') {
              pocketCodex = Object.assign({}, res.pocket_codex);
            }
            if (Boolean(res.isNew) !== preCheckedIsNew && cardPool) {
              const cur = cardPool.getBannerState();
              if (cur && cur.cardId === pickedCard.cardId) {
                cardPool.showBanner(Object.assign({}, bannerPayload, { isNew: Boolean(res.isNew) }));
              }
            }
            if (res.justUnlockedReverse) {
              window.setTimeout(() => {
                showPetToast('正位图鉴集齐！逆位塔罗已解锁', 3400, performance.now());
              }, 3300);
            }
          })
          .catch(() => {});
      }
      return { pickedCard, effect, progressLabel };
    }

    function buildPillExecutionContext(resolved, nowMs) {
      return {
        rng: Math.random,
        getMood() {
          return Number.isFinite(economySnapshot.mood) ? economySnapshot.mood : 100;
        },
        playSfx(name, opts) {
          if (!name) return;
          audioManager.unlock();
          audioManager.play(name, opts);
        },
        spawnParticles(preset, count = 14, offset = null) {
          if (!pillPool || !preset) return;
          const ox = currentPet.x + (offset && Number.isFinite(offset.offsetX) ? offset.offsetX : 0);
          const oy = currentPet.y + (offset && Number.isFinite(offset.offsetY) ? offset.offsetY : 0);
          pillPool.spawnParticles(preset, ox, oy, count);
        },
        spawnSmoke(count = 10, opts = null) {
          if (!bulletPool) return;
          const o = opts && typeof opts === 'object' ? opts : {};
          const ox = currentPet.x + (Number.isFinite(o.offsetX) ? o.offsetX : 0);
          const oy = currentPet.y + (Number.isFinite(o.offsetY) ? o.offsetY : 0);
          bulletPool.spawnSmokeBurst({
            x: ox,
            y: oy,
            count,
            color: typeof o.color === 'string' && o.color ? o.color : '#e2e8f0',
            durationMs: 700,
          });
        },
        spawnBloodStain(opts = null) {
          if (!tearsEnabled || !bulletPool) return;
          const o = opts && typeof opts === 'object' ? opts : {};
          const ox = currentPet.x + (Number.isFinite(o.offsetX) ? o.offsetX : 0);
          const oy = currentPet.y + metrics.groundOffsetY + (Number.isFinite(o.offsetY) ? o.offsetY : 0);
          bulletPool.spawnStain({
            x: ox,
            y: oy,
            radius: Number.isFinite(o.radius) ? o.radius : 18,
            durationMs: 3000,
          });
        },
        spawnShockwave(spec) {
          spawnCardShockwave(spec);
        },
        spawnPuddle(spec) {
          spawnPillPuddle(spec);
        },
        startLeap(spec) {
          const s = spec && typeof spec === 'object' ? spec : {};
          startPillSlipSlide({
            distance: 0,
            durationMs: Number.isFinite(s.durationMs) ? s.durationMs : 460,
            liftPx: Number.isFinite(s.liftPx) ? s.liftPx : 48,
          });
        },
        startSlipSlide(spec) {
          startPillSlipSlide(spec);
        },
        teleport(mode, opts = null) {
          const o = opts && typeof opts === 'object' ? opts : {};
          const useBeam = o.beam !== false;
          const oldGx = currentPet.x;
          const oldGy = currentPet.y + metrics.groundOffsetY;
          let pt;
          if (mode === 'short_random') {
            const ang = Math.random() * Math.PI * 2;
            const dist = 70 + Math.random() * 90;
            pt = { x: anchor.x + Math.cos(ang) * dist, y: anchor.y + Math.sin(ang) * dist };
          } else {
            pt = pickSafeWorkAreaPoint('random');
          }
          anchor = clampAnchor(pt, viewport.width, viewport.height, metrics.clampMargin);
          orbitBlend = 0;
          updatePetTransform();
          const newGx = currentPet.x;
          const newGy = currentPet.y + metrics.groundOffsetY;
          if (useBeam) {
            const theme = typeof o.beamTheme === 'string' && o.beamTheme ? o.beamTheme : 'ice_blue';
            const shortBeam = Boolean(o.shortBeam || mode === 'short_random');
            if (!o.skipDepartBeam) {
              spawnTeleportBeam({ x: oldGx, y: oldGy, theme, phase: 'depart', shortBeam });
            }
            if (!o.skipArriveBeam) {
              spawnTeleportBeam({ x: newGx, y: newGy, theme, phase: 'arrive', shortBeam });
            }
            if (o.playTeleportSfx === true) {
              audioManager.unlock();
              audioManager.play('pill_teleport', { volumeScale: 0.9 });
            }
          }
        },
        triggerHurtFeedback(opts = null) {
          triggerHurtFeedback(opts);
        },
        triggerExpression(expressionId, durationMs = 2200) {
          if (typeof stateMachine.triggerPillExpression === 'function') {
            stateMachine.triggerPillExpression(expressionId, durationMs);
          } else if (typeof stateMachine.triggerCardExpression === 'function') {
            stateMachine.triggerCardExpression(expressionId, durationMs);
          }
        },
        triggerSkill(skill, opts = null) {
          if (typeof stateMachine.triggerPillSkill === 'function') {
            stateMachine.triggerPillSkill(
              skill || 'bounce',
              Object.assign({}, opts && typeof opts === 'object' ? opts : null, { fromPill: true }),
              performance.now()
            );
          }
        },
        fireTears(spec) {
          emitCardTears(Object.assign({}, spec, { fromPill: true }));
        },
        spawnCompanion(kind, opts = null) {
          if (!companionPool) return null;
          const o = opts && typeof opts === 'object' ? opts : {};
          return companionPool.spawn(
            Object.assign(
              {},
              o,
              {
                kind,
                originX: currentPet.x + (Number.isFinite(o.offsetX) ? o.offsetX : 0),
                originY: currentPet.y + (Number.isFinite(o.offsetY) ? o.offsetY : 0),
                orbitScale: (currentPet.scale / 2) * getCombinedTempScale(),
                source: 'pill',
                fromPill: true,
                workArea,
                viewport,
                timestamp: performance.now(),
              },
              getPetDropAvoidanceMeta()
            )
          );
        },
        spawnSpecialDrop(kind, opts = null) {
          if (!specialDropPool) return false;
          if (specialDropPool.getActiveDropCount() >= specialDropPool.getMaxDrops()) return false;
          const spawned = specialDropPool.spawnDrop(
            Object.assign(
              {
                kind,
                originX: currentPet.x,
                originY: currentPet.y,
                source: 'pill',
                fromCard: false,
                fromPill: true,
                workArea,
                viewport,
                timestamp: performance.now(),
              },
              getPetDropAvoidanceMeta()
            )
          );
          return Boolean(spawned);
        },
        spawnBomb(opts = null) {
          const assetsAvail = getAvailableV102Assets();
          if (
            assetsAvail.mega_troll_bomb &&
            bombPool &&
            bombPool.getActiveBombCount() < 1 &&
            !getLocalNonFullscreenBombGuardReason()
          ) {
            refreshFullscreenStatusAsync(false).then((fsInfo) => {
              const fsPaused = Boolean(fsInfo && fsInfo.fullscreenPaused);
              if (!fsPaused && !isBombGuardBlocked(fsPaused) && bombPool && bombPool.getActiveBombCount() < 1) {
                bombPool.spawnBomb({
                  originX: currentPet.x,
                  originY: currentPet.y,
                  workArea,
                  viewport,
                  guardBlocked: false,
                  assetsAvailable: true,
                  fromPill: true,
                  timestamp: performance.now(),
                });
              } else if (bulletPool) {
                bulletPool.spawnSmokeBurst({ x: currentPet.x, y: currentPet.y, count: 10, durationMs: 600 });
              }
            });
          } else if (bulletPool) {
            bulletPool.spawnSmokeBurst({ x: currentPet.x, y: currentPet.y, count: 10, durationMs: 600 });
          }
        },
        spawnCoin(kind = 'random', opts = null) {
          if (!coinPool) return false;
          let resolvedKind = kind;
          if (kind === 'random') {
            const r = Math.random();
            resolvedKind = r < 0.12 ? 'dime' : r < 0.36 ? 'nickel' : 'penny';
          }
          const src = opts && typeof opts.source === 'string' ? opts.source : 'pill';
          const spawned = coinPool.spawnCoin(
            Object.assign(
              {
                kind: resolvedKind,
                originX: currentPet.x,
                originY: currentPet.y,
                source: src,
                fromPill: true,
                workArea,
                viewport,
                timestamp: performance.now(),
              },
              getPetDropAvoidanceMeta()
            )
          );
          return Boolean(spawned);
        },
        collectAllDesktopCoins() {
          if (!coinPool || typeof coinPool.collectAllActiveCoins !== 'function') return 0;
          const collected = coinPool.collectAllActiveCoins(performance.now());
          if (Array.isArray(collected) && collected.length > 0 && bridge && typeof bridge.earnCoins === 'function') {
            for (let i = 0; i < collected.length; i += 1) {
              const item = collected[i];
              bridge.earnCoins({
                source: 'pickup',
                kind: item.kind,
                amount: item.value,
              });
            }
          }
          return Array.isArray(collected) ? collected.length : 0;
        },
        spawnPill(opts = null) {
          if (!pillPool) return false;
          const assetsAvail = getAvailableV102Assets();
          if (!assetsAvail.pill) return false;
          const o = opts && typeof opts === 'object' ? opts : {};
          const spawned = pillPool.spawnPill(
            Object.assign(
              {
                colorId: Number.isSafeInteger(Number(o.colorId)) ? Number(o.colorId) : null,
                excludeEffectIds: Array.isArray(o.excludeEffectIds) ? o.excludeEffectIds : [46],
                catalog: pocketCatalog,
                originX: currentPet.x,
                originY: currentPet.y,
                source: typeof o.source === 'string' ? o.source : 'pill_vurp',
                fromPill: true,
                workArea,
                viewport,
                assetsAvailable: true,
                timestamp: performance.now(),
              },
              getPetDropAvoidanceMeta()
            )
          );
          return Boolean(spawned);
        },
        applyTempEffect(patch) {
          if (pillTempEffects && typeof pillTempEffects.applyPatch === 'function') {
            pillTempEffects.applyPatch(patch);
          }
        },
        schedule(delayMs, fn) {
          return schedulePillTimeout(delayMs, fn);
        },
        incrementPubertyCount(step = 1) {
          pubertyEatCount += Number.isFinite(step) ? Math.max(1, Math.round(step)) : 1;
          return pubertyEatCount;
        },
        resetPubertyCount() {
          pubertyEatCount = 0;
        },
        adjustDailyLuck(delta) {
          if (!Number.isFinite(delta) || delta === 0) return;
          if (bridge && typeof bridge.collectPocketPill === 'function') {
            bridge
              .collectPocketPill({
                colorId: Number(resolved.collectColorId) || 1,
                effectId: Number(resolved.collectEffectId) || 17,
                reward: { dailyLuckDelta: Math.round(delta) },
              })
              .catch(() => {});
          }
        },
        grantSafeReward(reward) {
          if (!reward || typeof reward !== 'object') return;
          if (bridge && typeof bridge.collectPocketPill === 'function') {
            bridge
              .collectPocketPill({
                colorId: Number(resolved.collectColorId) || 1,
                effectId: Number(resolved.collectEffectId) || 0,
                reward,
              })
              .catch(() => {});
          }
        },
        showToast(text, durationMs = 2200) {
          if (typeof text === 'string' && text.trim()) {
            showPetToast(text.trim(), durationMs, performance.now());
          }
        },
      };
    }

    function executePillPetEffect(resolved, nowMs) {
      if (!resolved || typeof resolved !== 'object') return;
      audioManager.unlock();
      if (pillEffectsApi && typeof pillEffectsApi.executePillEffect === 'function') {
        const ctx = buildPillExecutionContext(resolved, nowMs);
        pillEffectsApi.executePillEffect(resolved, ctx);
        return;
      }
      // 极简兜底
      audioManager.play('pill_gulp');
      if (pillTempEffects && typeof pillTempEffects.applyFromResolvedPill === 'function') {
        pillTempEffects.applyFromResolvedPill(resolved);
      }
    }

    function applySinglePillEffectStep(resolved, meta = null) {
      if (!resolved || typeof resolved !== 'object') return null;
      const opts = meta && typeof meta === 'object' ? meta : {};
      const nowMs = Number.isFinite(opts.timestamp) ? opts.timestamp : performance.now();

      executePillPetEffect(resolved, nowMs);

      const colorId = Number(resolved.collectColorId);
      const effectId = Number(resolved.collectEffectId);
      const localColors =
        pocketCodex && Array.isArray(pocketCodex.collected_pill_color_ids)
          ? pocketCodex.collected_pill_color_ids
          : [];
      const localEffects =
        pocketCodex && Array.isArray(pocketCodex.collected_pill_effect_ids)
          ? pocketCodex.collected_pill_effect_ids
          : [];
      const preCheckedIsNew = !localColors.includes(colorId) || !localEffects.includes(effectId);

      // 乐观更新本地缓存，确保连发后续步骤不会对同一已点亮外形重复误标「新！」
      if (pocketCodex && typeof pocketCodex === 'object') {
        if (!localColors.includes(colorId) && Number.isSafeInteger(colorId) && colorId >= 1 && colorId <= 15) {
          pocketCodex = Object.assign({}, pocketCodex, {
            collected_pill_color_ids: localColors.concat(colorId).sort((a, b) => a - b),
          });
        }
        const curEffects = Array.isArray(pocketCodex.collected_pill_effect_ids)
          ? pocketCodex.collected_pill_effect_ids
          : [];
        if (!curEffects.includes(effectId) && Number.isSafeInteger(effectId) && effectId >= 0 && effectId <= 49) {
          pocketCodex = Object.assign({}, pocketCodex, {
            collected_pill_effect_ids: curEffects.concat(effectId).sort((a, b) => a - b),
          });
        }
      }

      // 查找 pocket_catalog 官中药丸效果名（兜底 pill_effects.js 官中名）
      let catalogEffectNameZh = resolved.name_zh || '';
      if (pocketCatalog && Array.isArray(pocketCatalog.pill_effects)) {
        const catEff = pocketCatalog.pill_effects.find((e) => e && Number(e.id) === effectId);
        if (catEff && catEff.name_zh) {
          catalogEffectNameZh = catEff.name_zh;
        }
      }

      const progressLabel =
        typeof opts.progressLabel === 'string'
          ? opts.progressLabel
          : typeof resolved.progressLabel === 'string'
          ? resolved.progressLabel
          : '';

      const bannerPayload = {
        colorId,
        effectId,
        nameZh: catalogEffectNameZh,
        progressLabel,
        polarity: resolved.polarity,
        isGold: Boolean(resolved.isGold),
        isHorse: Boolean(resolved.isHorse),
        hudCrop: opts.hudCrop || null,
        pickupCrop: opts.pickupCrop || null,
        isNew: preCheckedIsNew,
      };
      if (cardPool && typeof cardPool.hideBanner === 'function') {
        cardPool.hideBanner();
      }
      if (pillPool) {
        pillPool.showBanner(bannerPayload);
      }

      if (bridge && typeof bridge.collectPocketPill === 'function') {
        bridge
          .collectPocketPill({
            colorId,
            effectId,
            reward: resolved.reward || null,
          })
          .then((res) => {
            if (!res || !res.ok) return;
            const nextCodex = res.pocket_codex || res.pocketCodex;
            if (nextCodex && typeof nextCodex === 'object') {
              pocketCodex = Object.assign({}, nextCodex);
            }
            const realIsNew = Boolean(res.isNewColor || res.isNewEffect);
            const curBanner = pillPool ? pillPool.getBannerState() : null;
            if (
              realIsNew !== preCheckedIsNew &&
              pillPool &&
              curBanner &&
              curBanner.effectId === effectId &&
              curBanner.progressLabel === progressLabel
            ) {
              pillPool.showBanner(Object.assign({}, bannerPayload, { isNew: realIsNew }));
            }
          })
          .catch(() => {});
      }

      return { resolved, bannerPayload };
    }

    /**
     * 处理桌面特殊掉落物（红心软糖 / 魂心冰饮 / 地下室钥匙）被点击拾取：
     *   - 强制透传 fromCard / fromPill 标记，绝不二次触发自然掉落套娃；
     *   - heart_red / heart_soul：立刻触发糖梅喂食开心演出 + 免费状态回复（满值照常允许）；
     *   - key：直接调用主进程 IPC 奖励 +1 地下室钥匙并实时同步面板。
     */
    function handleDesktopSpecialDropCollected(collected, nowMs = performance.now()) {
      if (!collected || typeof collected !== 'object') return null;
      const fromCard = Boolean(collected.fromCard);
      const fromPill = Boolean(collected.fromPill);
      const fromChest = Boolean(collected.fromChest);
      const particlePool = cardPool || pillPool;
      if (particlePool && typeof particlePool.spawnParticles === 'function') {
        particlePool.spawnParticles(collected.particlePreset || 'stars', collected.x, collected.y, 12);
      }

      if (collected.action === 'feed') {
        audioManager.unlock();
        if (!collected.pickupSfxEmitted) {
          const pickupSfx =
            collected.pickupSfx || (collected.kind === 'heart_soul' ? 'heart_soul_pickup' : 'heart_red_pickup');
          audioManager.play(pickupSfx);
        }
        eventBus.emit('pet:feed_happy', {
          supplyId: collected.supplyId || '',
          supplyName: collected.labelZh || '',
          spentCoins: 0,
          fromCard,
          fromPill,
          fromChest,
          fromSpecialDrop: true,
          suppressSfx: true,
          timestamp: nowMs,
        });
        showPetToast(collected.labelZh || '投喂成功', 2200, nowMs);
        if (bridge && typeof bridge.feedSpecialDrop === 'function') {
          bridge
            .feedSpecialDrop({
              kind: collected.kind,
              supplyId: collected.supplyId,
              fromCard,
              fromPill,
              fromChest,
            })
            .catch(() => {});
        }
        return {
          ok: true,
          kind: collected.kind,
          action: 'feed',
          supplyId: collected.supplyId,
          fromCard,
          fromPill,
          fromChest,
        };
      }

      if (collected.action === 'grant_key') {
        audioManager.unlock();
        if (!collected.pickupSfxEmitted) {
          audioManager.play(collected.pickupSfx || 'key_pickup');
        }
        if (bridge && typeof bridge.grantBasementKey === 'function') {
          bridge
            .grantBasementKey({ amount: 1 })
            .then((res) => {
              if (!res || !res.ok) return;
              showPetToast(res.maxed ? '钥匙已满' : '+1 钥匙', 2200, performance.now());
            })
            .catch(() => {});
        } else {
          showPetToast('+1 钥匙', 2200, nowMs);
        }
        return {
          ok: true,
          kind: collected.kind,
          action: 'grant_key',
          amount: 1,
          fromCard,
          fromPill,
        };
      }

      return null;
    }

    /**
     * 可复用的批量药丸自动连发调度入口（供金药丸 #14 与后续 Batch 5 XIV-节制？共用）：
     *   - 立即清理旧连发队列防重叠/泄漏；
     *   - 第 1 个效果立刻执行，后续每隔 ~850ms 依次触发音效、安全演出（fromPill:true）、进度横幅与图鉴入库。
     */
    function triggerPillBurstSequence(queueOrOptions, options = null) {
      const opts = options && typeof options === 'object' ? options : {};
      let queue = null;
      let intervalMs = Number.isFinite(opts.intervalMs)
        ? opts.intervalMs
        : (pillEffectsApi && pillEffectsApi.GOLD_PILL_BURST_INTERVAL_MS) || 850;

      if (Array.isArray(queueOrOptions)) {
        queue = queueOrOptions;
      } else if (pillEffectsApi && typeof pillEffectsApi.buildGoldPillBurstQueue === 'function') {
        const built = pillEffectsApi.buildGoldPillBurstQueue(
          queueOrOptions && typeof queueOrOptions === 'object' ? queueOrOptions : {}
        );
        if (built && built.ok) {
          queue = built.queue;
          if (!Number.isFinite(opts.intervalMs) && Number.isFinite(built.intervalMs)) {
            intervalMs = built.intervalMs;
          }
        }
      }

      if (!Array.isArray(queue) || queue.length === 0) {
        return { started: false, count: 0 };
      }

      let hudCrop = opts.hudCrop || null;
      let pickupCrop = opts.pickupCrop || null;
      if (!hudCrop && !pickupCrop && pocketCatalog && Array.isArray(pocketCatalog.pill_colors)) {
        const cid = Number(queue[0].colorId) || 14;
        const colorEntry = pocketCatalog.pill_colors.find((c) => c && Number(c.color_id) === cid) || null;
        if (colorEntry) {
          hudCrop = colorEntry.hud_crop || null;
          pickupCrop = colorEntry.pickup_crop || null;
        }
      }

      cancelPillBurstSequence();

      const runStep = (step) => {
        if (isDestroyed || fluteMode.isSpared() || !stateMachine.isPetVisible()) {
          cancelPillBurstSequence();
          return;
        }
        applySinglePillEffectStep(step, {
          hudCrop,
          pickupCrop,
          progressLabel: step && step.progressLabel ? step.progressLabel : '',
          timestamp: performance.now(),
        });
      };

      if (pillBurstRunner && typeof pillBurstRunner.start === 'function') {
        return pillBurstRunner.start(queue, runStep, { intervalMs });
      }
      runStep(queue[0]);
      return { started: true, count: 1, intervalMs };
    }

    function handleDesktopPillSwallowed(swallowed, clickNow = performance.now()) {
      if (!swallowed || !swallowed.ok || !swallowed.resolved) return null;
      const resolved = swallowed.resolved;

      // 金药丸（#14）：点击 1 次即吞服消失，自动连发 3–5 个不重复随机药丸效果（~850ms 间隔）
      if (swallowed.isGold && Array.isArray(swallowed.burstQueue) && swallowed.burstQueue.length > 0) {
        const burstResult = triggerPillBurstSequence(swallowed.burstQueue, {
          hudCrop: swallowed.hudCrop || null,
          pickupCrop: swallowed.pickupCrop || null,
          intervalMs: swallowed.burstIntervalMs,
        });
        return { swallowed, resolved, burstResult };
      }

      applySinglePillEffectStep(resolved, {
        hudCrop: swallowed.hudCrop || null,
        pickupCrop: swallowed.pickupCrop || null,
        progressLabel: '',
        timestamp: clickNow,
      });

      return { swallowed, resolved };
    }

    function spawnV102Drop(kind, source = 'action', timestamp = performance.now(), devMeta = null) {
      const isDev = source === 'dev_trigger';
      const accelerator = devMeta && typeof devMeta.accelerator === 'string' ? devMeta.accelerator : '';
      const emitDev = (res) => {
        if (isDev) {
          reportDevOutcome(Object.assign({ kind, accelerator, qunsState: cachedQunsState }, res));
        }
      };

      if (fluteMode.isSpared() || !stateMachine.isPetVisible()) {
        emitDev({ ok: false, reason: fluteMode.isSpared() ? 'spared' : 'pet_hidden' });
        return false;
      }
      // 方案 B：关闭「桌面掉落」时，所有自然掉落（硬币/炸弹/塔罗/药丸/箱子/特殊掉落）彻底停止且零自动入账
      if (!isDev && !coinDropEnabled) {
        return false;
      }
      const assetsAvail = getAvailableV102Assets();

      if (kind === 'golden_penny') {
        if (!assetsAvail.golden_penny) {
          emitDev({ ok: false, reason: 'missing_golden_penny_assets' });
          return false;
        }
        if (!coinPool || coinPool.getActiveCountByKind('golden') >= 1) {
          emitDev({ ok: false, reason: !coinPool ? 'no_coin_pool' : 'golden_penny_already_active' });
          return false;
        }
        const spawned = coinPool.spawnCoin(
          Object.assign(
            {
              kind: 'golden',
              originX: currentPet.x,
              originY: currentPet.y,
              source,
              workArea,
              viewport,
              timestamp,
            },
            getPetDropAvoidanceMeta()
          )
        );
        if (!spawned) {
          emitDev({ ok: false, reason: 'spawn_coin_failed' });
          return false;
        }
        emitDev({ ok: true, x: spawned.targetX, y: spawned.targetY });
        return true;
      }

      if (kind === 'lucky_penny') {
        if (!assetsAvail.lucky_penny) {
          emitDev({ ok: false, reason: 'missing_lucky_penny_assets' });
          return false;
        }
        if (!coinPool) {
          emitDev({ ok: false, reason: 'no_coin_pool' });
          return false;
        }
        const spawned = coinPool.spawnCoin(
          Object.assign(
            {
              kind: 'lucky',
              originX: currentPet.x,
              originY: currentPet.y,
              source,
              workArea,
              viewport,
              timestamp,
            },
            getPetDropAvoidanceMeta()
          )
        );
        if (!spawned) {
          emitDev({ ok: false, reason: 'spawn_coin_failed' });
          return false;
        }
        emitDev({ ok: true, x: spawned.targetX, y: spawned.targetY });
        return true;
      }

      if (kind === 'mega_troll_bomb') {
        if (!assetsAvail.mega_troll_bomb || !bombPool) {
          emitDev(
            Object.assign(
              { ok: false },
              buildBombDiagnosticPayload(!bombPool ? 'no_bomb_pool' : 'missing_mega_troll_bomb_assets')
            )
          );
          return false;
        }
        if (bombPool.getActiveBombCount() >= 1) {
          emitDev(Object.assign({ ok: false }, buildBombDiagnosticPayload('bomb_already_active')));
          return false;
        }
        // 仅在查询全屏前拦本地确定状态（静音/饶恕/隐藏等），绝不用过期的 cachedFullscreenPaused 短路跳过刷新
        // 调试台/热键手动点测走 getDevBombGuardReason（不受静音模式误杀）
        const localReason = isDev
          ? getDevBombGuardReason(false)
          : getLocalNonFullscreenBombGuardReason();
        if (localReason) {
          emitDev(Object.assign({ ok: false }, buildBombDiagnosticPayload(localReason)));
          return false;
        }
        refreshFullscreenStatusAsync(isDev).then((fsInfo) => {
          const fsPaused = Boolean(fsInfo && fsInfo.fullscreenPaused);
          const blockReason = isDev
            ? getDevBombGuardReason(fsPaused)
            : fsPaused || isBombGuardBlocked(fsPaused)
              ? getBombGuardBlockReason(fsPaused) || 'fullscreen_paused'
              : '';
          if (blockReason) {
            if (!isDev) suppressNormalCoinForCurrentAction = false;
            emitDev(Object.assign({ ok: false }, buildBombDiagnosticPayload(blockReason, fsInfo)));
            return;
          }
          if (!bombPool || bombPool.getActiveBombCount() >= 1) {
            if (!isDev) suppressNormalCoinForCurrentAction = false;
            emitDev(Object.assign({ ok: false }, buildBombDiagnosticPayload('bomb_already_active', fsInfo)));
            return;
          }
          const spawnedBomb = bombPool.spawnBomb({
            originX: currentPet.x,
            originY: currentPet.y,
            workArea,
            viewport,
            guardBlocked: false,
            ignoreMuteGuard: isDev,
            assetsAvailable: true,
            timestamp: performance.now(),
          });
          if (!spawnedBomb) {
            if (!isDev) suppressNormalCoinForCurrentAction = false;
            emitDev(Object.assign({ ok: false }, buildBombDiagnosticPayload('spawn_bomb_failed', fsInfo)));
            return;
          }
          emitDev(
            Object.assign(
              { ok: true, x: spawnedBomb.x, y: spawnedBomb.y },
              buildBombDiagnosticPayload('', fsInfo)
            )
          );
        });
        return true;
      }

      if (
        kind === 'card' ||
        kind === 'tarot_card_upright' ||
        kind === 'tarot_card_reverse' ||
        kind === 'tarot_card_specific'
      ) {
        if (!assetsAvail.card || !cardPool || !pocketCatalog || !pocketCatalog.ready) {
          emitDev({ ok: false, reason: 'missing_tarot_card_assets' });
          return false;
        }
        if (cardPool.getActiveCardCount() >= cardPool.getMaxCards()) {
          emitDev({ ok: false, reason: 'card_cap_reached' });
          return false;
        }
        let picked = null;
        const explicitCardId =
          devMeta && Number.isSafeInteger(Number(devMeta.cardId)) ? Number(devMeta.cardId) : null;
        if (kind === 'tarot_card_specific' || explicitCardId !== null) {
          const allCards = [
            ...(Array.isArray(pocketCatalog.tarot_cards) ? pocketCatalog.tarot_cards : []),
            ...(Array.isArray(pocketCatalog.reverse_tarot_cards) ? pocketCatalog.reverse_tarot_cards : []),
          ];
          picked = allCards.find((c) => c && Number(c.id) === explicitCardId) || null;
          if (!picked) {
            emitDev({ ok: false, reason: `card_not_found:${explicitCardId}` });
            return false;
          }
        } else {
          const forceReversed =
            kind === 'tarot_card_reverse' ? true : kind === 'tarot_card_upright' ? false : undefined;
          picked =
            typeof ns.pickRandomTarotCard === 'function'
              ? ns.pickRandomTarotCard(
                  pocketCatalog,
                  pocketCodex.collected_tarot_ids,
                  Math.random,
                  forceReversed !== undefined ? { forceReversed } : null
                )
              : null;
        }
        if (!picked) {
          emitDev({ ok: false, reason: 'no_tarot_card_available' });
          return false;
        }
        const spawnedCard = cardPool.spawnCard(
          Object.assign(
            {
              card: picked,
              originX: currentPet.x,
              originY: currentPet.y,
              source,
              workArea,
              viewport,
              assetsAvailable: true,
              timestamp,
            },
            getPetDropAvoidanceMeta()
          )
        );
        if (!spawnedCard) {
          emitDev({ ok: false, reason: 'spawn_card_failed' });
          return false;
        }
        emitDev({
          ok: true,
          x: spawnedCard.targetX,
          y: spawnedCard.targetY,
          reason: `card#${spawnedCard.cardId}:${spawnedCard.reversed ? 'reverse' : 'upright'}:${spawnedCard.nameZh}`,
        });
        return true;
      }

      if (kind === 'special_drop') {
        if (!specialDropPool) {
          emitDev({ ok: false, reason: 'no_special_drop_pool' });
          return false;
        }
        const dropKind =
          devMeta && typeof devMeta.dropKind === 'string' && devMeta.dropKind
            ? devMeta.dropKind
            : devMeta && typeof devMeta.specialDropKind === 'string'
              ? devMeta.specialDropKind
              : '';
        if (typeof ns.isValidSpecialDropKind === 'function' && !ns.isValidSpecialDropKind(dropKind)) {
          emitDev({ ok: false, reason: `invalid_special_drop_kind:${dropKind}` });
          return false;
        }
        if (specialDropPool.getActiveDropCount() >= specialDropPool.getMaxDrops()) {
          emitDev({ ok: false, reason: 'special_drop_cap_reached' });
          return false;
        }
        const spawnedDrop = specialDropPool.spawnDrop(
          Object.assign(
            {
              kind: dropKind,
              originX: currentPet.x,
              originY: currentPet.y,
              source,
              fromCard: devMeta && 'fromCard' in devMeta ? Boolean(devMeta.fromCard) : true,
              fromPill: Boolean(devMeta && devMeta.fromPill),
              workArea,
              viewport,
              timestamp,
            },
            getPetDropAvoidanceMeta()
          )
        );
        if (!spawnedDrop) {
          emitDev({ ok: false, reason: 'spawn_special_drop_failed' });
          return false;
        }
        emitDev({
          ok: true,
          x: spawnedDrop.targetX,
          y: spawnedDrop.targetY,
          reason: `special_drop:${spawnedDrop.kind}:${spawnedDrop.labelZh}`,
        });
        return true;
      }

      if (kind === 'pill' || kind === 'pill_random' || kind === 'pill_cycle' || kind === 'pill_specific') {
        if (!assetsAvail.pill || !pillPool || !pocketCatalog || !pocketCatalog.ready) {
          emitDev({ ok: false, reason: 'missing_pill_assets' });
          return false;
        }
        if (pillPool.getActivePillCount() >= pillPool.getMaxPills()) {
          emitDev({ ok: false, reason: 'pill_cap_reached' });
          return false;
        }
        let targetColorId = null;
        let explicitEffectId = null;
        if (kind === 'pill_specific') {
          const parsedPillId =
            devMeta && devMeta.pillId !== undefined && devMeta.pillId !== null ? Number(devMeta.pillId) : NaN;
          if (!Number.isSafeInteger(parsedPillId) || parsedPillId < 0 || parsedPillId > 49) {
            emitDev({ ok: false, reason: 'invalid_pill_id' });
            return false;
          }
          explicitEffectId = parsedPillId;
          const isHorsePill = Boolean(devMeta && (devMeta.isHorse || devMeta.horse));
          targetColorId = isHorsePill
            ? (pillEffectsApi && pillEffectsApi.HORSE_PILL_COLOR_ID) || 15
            : Number.isSafeInteger(Number(devMeta && devMeta.colorId)) &&
                Number(devMeta.colorId) >= 1 &&
                Number(devMeta.colorId) <= 13
              ? Number(devMeta.colorId)
              : (parsedPillId % 13) + 1;
        } else if (kind === 'pill_cycle') {
          const cycleSlot = devPillCycleIndex % 3;
          devPillCycleIndex = (devPillCycleIndex + 1) % 3;
          if (cycleSlot === 0) {
            targetColorId = 1 + Math.floor(Math.random() * 13);
          } else if (cycleSlot === 1) {
            targetColorId = 14;
          } else {
            targetColorId = 15;
          }
        } else if (pillEffectsApi && typeof pillEffectsApi.drawPillAppearance === 'function') {
          const drawn = pillEffectsApi.drawPillAppearance(Math.random);
          targetColorId = drawn ? drawn.colorId : 1;
        } else {
          targetColorId = 1 + Math.floor(Math.random() * 13);
        }

        const spawnedPill = pillPool.spawnPill(
          Object.assign(
            {
              colorId: targetColorId,
              effectId: explicitEffectId,
              catalog: pocketCatalog,
              originX: currentPet.x,
              originY: currentPet.y,
              source,
              workArea,
              viewport,
              assetsAvailable: true,
              timestamp,
            },
            getPetDropAvoidanceMeta()
          )
        );
        if (!spawnedPill) {
          emitDev({ ok: false, reason: 'spawn_pill_failed' });
          return false;
        }
        emitDev({
          ok: true,
          x: spawnedPill.targetX,
          y: spawnedPill.targetY,
          reason: `pill#${spawnedPill.colorId}:${spawnedPill.isGold ? 'gold' : spawnedPill.isHorse ? 'horse' : 'regular'}:${spawnedPill.nameZh}`,
        });
        return true;
      }

      if (kind === 'chest_normal' || kind === 'chest_golden') {
        if (!companionPool) {
          emitDev({ ok: false, reason: 'no_companion_pool' });
          return false;
        }
        const spawnedChest = companionPool.spawn(
          Object.assign(
            {
              kind,
              originX: currentPet.x,
              originY: currentPet.y,
              source,
              fromCard: Boolean(devMeta && devMeta.fromCard),
              fromPill: Boolean(devMeta && devMeta.fromPill),
              fromChest: Boolean(devMeta && devMeta.fromChest),
              bypassKindCap: Boolean(devMeta && devMeta.bypassKindCap),
              workArea,
              viewport,
              timestamp,
            },
            getPetDropAvoidanceMeta()
          )
        );
        if (!spawnedChest) {
          emitDev({ ok: false, reason: 'chest_cap_reached' });
          return false;
        }
        emitDev({
          ok: true,
          x: spawnedChest.x,
          y: spawnedChest.y,
          reason: `chest:${spawnedChest.kind}`,
        });
        return true;
      }

      emitDev({ ok: false, reason: `unknown_kind:${kind}` });
      return false;
    }

    function triggerV102ActionRoll(action, options = {}) {
      if (!coinDropEnabled || !v102DropEngine || fluteMode.isSpared() || !stateMachine.isPetVisible()) {
        return { drop: null, suppressNormalCoin: false };
      }
      const nowMs =
        options && Number.isFinite(options.timestamp) ? options.timestamp : performance.now();
      const outcome = v102DropEngine.rollSingleDrop(action, {
        dailyLuck: getEffectiveWheelLuck(),
        isBombKnockback: Boolean(options && options.isBombKnockback),
        fromCard: Boolean(options && options.fromCard),
        fromPill: Boolean(options && options.fromPill),
        fromChest: Boolean(options && options.fromChest),
        isReminder: Boolean(options && options.isReminder),
        activeCounts: {
          golden_penny: coinPool ? coinPool.getActiveCountByKind('golden') : 0,
          mega_troll_bomb: bombPool ? bombPool.getActiveBombCount() : 0,
          card: cardPool ? cardPool.getActiveCardCount() : 0,
          pill: pillPool ? pillPool.getActivePillCount() : 0,
          chest_normal: companionPool ? companionPool.getActiveCountByKind('chest_normal') : 0,
          chest_golden: companionPool ? companionPool.getActiveCountByKind('chest_golden') : 0,
        },
        availableAssets: getAvailableV102Assets(),
        bombAllowed: !getLocalNonFullscreenBombGuardReason(),
      });
      if (outcome && outcome.drop) {
        const spawned = spawnV102Drop(outcome.drop, action, nowMs);
        return {
          drop: spawned ? outcome.drop : null,
          suppressNormalCoin: Boolean(spawned && outcome.suppressNormalCoin),
        };
      }
      return {
        drop: null,
        suppressNormalCoin: Boolean(outcome && outcome.suppressNormalCoin),
      };
    }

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
      if (cardPool) {
        const cardTargets = cardPool.getHitTargets();
        for (let i = 0; i < cardTargets.length; i += 1) {
          targets.push(cardTargets[i]);
        }
      }
      if (pillPool) {
        const pillTargets = pillPool.getHitTargets();
        for (let i = 0; i < pillTargets.length; i += 1) {
          targets.push(pillTargets[i]);
        }
      }
      if (specialDropPool) {
        const specialTargets = specialDropPool.getHitTargets();
        for (let i = 0; i < specialTargets.length; i += 1) {
          targets.push(specialTargets[i]);
        }
      }
      if (companionPool) {
        const chestTargets = companionPool.getHitTargets();
        for (let i = 0; i < chestTargets.length; i += 1) {
          targets.push(chestTargets[i]);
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

      // M5.1 / v1.0.2 硬币拾取优先级严格高于宠物手势：命中硬币立刻拾取并锁住按下态直到 pointerup，绝不漏点击到底层视频
      if (event.button === 0 && coinPool) {
        audioManager.unlock();
        const clickNow = performance.now();
        const picked = coinPool.collectCoinAt(event.clientX, event.clientY, clickNow, { workArea, viewport });
        if (picked) {
          beginPointerPress(event);
          inputRouter.cancel();
          if (picked.kind === 'lucky') {
            const curDailyLuck = getEffectiveDailyLuck();
            showPetToast(curDailyLuck >= 10 ? '幸运已满' : '幸运 +1', 2600, clickNow);
          } else if (picked.kind === 'golden' && picked.streakTriggered) {
            triggerGoldenPennyStreakReaction({ audioManager, stateMachine, fluteMode });
          }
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

      // v1.0.2 Batch 3 桌面塔罗牌拾取优先级高于宠物手势（命中卡牌立刻翻牌并消费事件，绝不漏给 input_router）
      if (event.button === 0 && cardPool) {
        audioManager.unlock();
        const clickNow = performance.now();
        const pickedCard = cardPool.collectCardAt(event.clientX, event.clientY, clickNow);
        if (pickedCard) {
          beginPointerPress(event);
          inputRouter.cancel();
          handleDesktopCardCollected(pickedCard, clickNow);
          return;
        }
      }

      // v1.0.2 Batch 4B 桌面药丸吞服优先级高于宠物手势（命中药丸立刻吞服并消费事件，绝不漏给 input_router）
      if (event.button === 0 && pillPool) {
        audioManager.unlock();
        const clickNow = performance.now();
        const swallowedPill = pillPool.swallowPillAt(event.clientX, event.clientY, clickNow);
        if (swallowedPill) {
          beginPointerPress(event);
          inputRouter.cancel();
          handleDesktopPillSwallowed(swallowedPill, clickNow);
          return;
        }
      }

      // v1.0.2 Batch 5A 桌面特殊掉落物（红心软糖 / 魂心冰饮 / 地下室钥匙）点击拾取优先级高于宠物手势
      if (event.button === 0 && specialDropPool) {
        audioManager.unlock();
        const clickNow = performance.now();
        const pickedDrop = specialDropPool.collectDropAt(event.clientX, event.clientY, clickNow);
        if (pickedDrop) {
          beginPointerPress(event);
          inputRouter.cancel();
          handleDesktopSpecialDropCollected(pickedDrop, clickNow);
          return;
        }
      }

      // v1.0.2 Batch 6A 桌面普通箱子 / 金箱子点击开启（金箱子消耗 1 把钥匙，不足抖动提示）
      if (event.button === 0 && companionPool) {
        audioManager.unlock();
        const hasMomsKey = Boolean(Array.isArray(collectedItemIds) && collectedItemIds.includes(199));
        const chestHit = companionPool.interactChestAt(event.clientX, event.clientY, {
          hasMomsKey,
          availableKeys: Number.isFinite(economySnapshot.keys) ? economySnapshot.keys : 0,
          consumeKey:
            bridge && typeof bridge.spendBasementKey === 'function'
              ? () =>
                  Promise.resolve(bridge.spendBasementKey({ amount: 1, reason: 'chest_golden' })).then((res) => {
                    if (res && res.economy && typeof res.economy === 'object') {
                      economySnapshot = Object.assign({}, res.economy);
                    } else if (res && res.ok && Number.isFinite(res.keys)) {
                      economySnapshot = Object.assign({}, economySnapshot, { keys: res.keys });
                    }
                    return res;
                  })
              : null,
        });
        if (chestHit) {
          beginPointerPress(event);
          inputRouter.cancel();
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

      // #29 成瘾！：焦虑打颤期间点击宠物会被吓一跳弹开
      if (
        event.button === 0 &&
        pillTempEffects &&
        pillTempEffects.getState().skittishOnClick &&
        isPointInCircle(event.clientX, event.clientY, currentPet.x, currentPet.y, currentPet.hitRadius)
      ) {
        const recoilAng = Math.atan2(currentPet.y - event.clientY, currentPet.x - event.clientX) || Math.random() * Math.PI * 2;
        startPillSlipSlide({ angle: recoilAng, distance: 120, durationMs: 360, liftPx: 32 });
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
          audioManager.unlock();
          if (Number.isFinite(payload.volumeScale)) {
            audioManager.play(payload.name, { volumeScale: payload.volumeScale });
          } else {
            audioManager.play(payload.name);
          }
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
          if (muted && bombPool) {
            bombPool.cancelActiveBombs();
          }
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
          // 方案 B：热切关闭「桌面掉落」时直接清场全部桌面拾取物与炸弹（零自动入账），并取消 #65 错峰与吸币定时器
          if (prevCoinDrop && !coinDropEnabled) {
            coinDropEpoch += 1;
            clearActiveCardTimers();
            clearPendingReverseHermitBatches();
            if (coinPool) coinPool.clear();
            if (cardPool) cardPool.clear();
            if (pillPool) pillPool.clear();
            if (specialDropPool) specialDropPool.clear();
            if (companionPool) companionPool.clear();
            if (bombPool) bombPool.clear();
            clearActiveChestLootTimers();
            passThrough.evaluate(mouse, getActiveHitTargets());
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
        clearActiveChestLootTimers();
        resetTransientCardEffects({ cancelBombs: true, clearBanners: true, restoreFlightOrigin: false });
        resetTransientPillEffects({
          cancelBombs: true,
          clearBanners: true,
          clearCompanions: true,
          clearSpecialDrops: false,
          clearSpawnedPills: false,
        });
        passThrough.forceThrough({ reason: 'egg-defeat', notifyMain: true });
        syncPanelStateNow();
      }),

      eventBus.on('flute:collapse', () => {
        inputRouter.cancel();
        clearAllPointerPresses();
        closeAgentParchment(false);
        if (coinPool) coinPool.clear();
        if (cardPool) cardPool.clear();
        if (pillPool) pillPool.clear();
        if (specialDropPool) specialDropPool.clear();
        if (companionPool) companionPool.clear();
        if (bombPool) bombPool.clear();
        clearActiveChestLootTimers();
        resetTransientCardEffects({ cancelBombs: true, clearBanners: true, restoreFlightOrigin: false });
        resetTransientPillEffects({ cancelBombs: true, clearBanners: true, clearCompanions: true, clearSpecialDrops: true, clearSpawnedPills: true });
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

      eventBus.on('pet:drag_start', (payload) => {
        pressFeedback.release();
        const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : performance.now();
        if (dragSoundController) {
          dragSoundController.tryPlay({
            muted,
            nowMs: ts,
            playSfx: (name, opts) => {
              audioManager.unlock();
              return audioManager.play(name, opts);
            },
          });
        }
        // Batch 3 铁律：拖拽彻底移除掉落触发权，仅保留溜溜笛与表情互动
      }),

      eventBus.on('pet:idle_action', (payload) => {
        const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : performance.now();
        triggerV102ActionRoll('idle_action', { timestamp: ts });
      }),

      eventBus.on('reminder:config_sync', (payload) => {
        if (!payload || typeof payload !== 'object') return;
        if (payload.key === 'startupFluteEnabled' || payload.key === 'autoStart') {
          const mergedVal = Boolean(payload.value);
          autoStartEnabled = mergedVal;
          startupFluteEnabled = mergedVal;
        } else if (payload.key === 'hourlyChimeEnabled') hourlyChimeEnabled = Boolean(payload.value);
        else if (payload.key === 'sedentaryReminderEnabled') sedentaryReminderEnabled = Boolean(payload.value);
      }),

      eventBus.on('pet:hide', (payload) => {
        const isSpared = Boolean(payload && payload.reason === 'spared');
        if (isSpared) {
          if (coinPool) coinPool.clear();
          if (cardPool) cardPool.clear();
          if (pillPool) pillPool.clear();
          if (specialDropPool) specialDropPool.clear();
          if (companionPool) companionPool.clear();
          if (bombPool) bombPool.clear();
          resetTransientCardEffects({ cancelBombs: true, clearBanners: true, restoreFlightOrigin: false });
          resetTransientPillEffects({ cancelBombs: true, clearBanners: true, clearCompanions: true, clearSpecialDrops: true, clearSpawnedPills: true });
          passThrough.evaluate(mouse, getActiveHitTargets());
        } else if (bombPool) {
          bombPool.cancelActiveBombs();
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

      eventBus.on('bomb:explode', (payload) => {
        if (
          companionPool &&
          typeof companionPool.applyBlastImpulse === 'function' &&
          payload &&
          Number.isFinite(payload.x) &&
          Number.isFinite(payload.y)
        ) {
          companionPool.applyBlastImpulse(payload.x, payload.y, payload.blastRadius, {
            nowMs: payload.timestamp,
          });
        }
      }),

      eventBus.on('pet:slam_impact', (payload) => {
        if (
          companionPool &&
          typeof companionPool.applySlamShockwave === 'function' &&
          payload &&
          Number.isFinite(payload.x) &&
          Number.isFinite(payload.y)
        ) {
          const shockRadius = 160 * (currentPet.scale / 2) * getCombinedTempScale();
          companionPool.applySlamShockwave(payload.x, payload.y, shockRadius, {
            nowMs: payload.timestamp,
          });
        }
      }),

      eventBus.on('pet:state_change', (payload) => {
        if (!payload || typeof payload !== 'object') return;
        const ts = Number.isFinite(payload.timestamp) ? payload.timestamp : performance.now();
        if (payload.to === 'slam' || payload.to === 'spin' || payload.to === 'bounce') {
          suppressNormalCoinForCurrentAction = false;
          if (payload.isBombKnockback || payload.fromCard || payload.fromPill || payload.fromChest || payload.isReminder) {
            suppressNormalCoinForCurrentAction = true;
          } else {
            // 仅正常/手动触发的 slam / spin / bounce 在起招结算时扣除饱腹 -3、活力 -3（衍生招式严格零消耗）
            if (bridge && typeof bridge.consumePetStatus === 'function') {
              const skillCost =
                ns.economy && typeof ns.economy.computeSkillStatusCost === 'function'
                  ? ns.economy.computeSkillStatusCost(payload.to, payload)
                  : { fullness: 3, vitality: 3, mood: 0 };
              if (skillCost.fullness > 0 || skillCost.vitality > 0 || skillCost.mood > 0) {
                Promise.resolve(
                  bridge.consumePetStatus({
                    fullness: skillCost.fullness,
                    vitality: skillCost.vitality,
                    mood: skillCost.mood,
                    reason: `skill_${payload.to}`,
                  })
                ).catch(() => {});
              }
            }
            const rollRes = triggerV102ActionRoll(payload.to, {
              timestamp: ts,
              isBombKnockback: Boolean(payload.isBombKnockback),
              fromCard: Boolean(payload.fromCard),
              fromPill: Boolean(payload.fromPill),
              fromChest: Boolean(payload.fromChest),
              isReminder: Boolean(payload.isReminder),
            });
            suppressNormalCoinForCurrentAction = Boolean(rollRes && rollRes.suppressNormalCoin);
          }
        } else if (payload.to === 'happy') {
          suppressNormalCoinForCurrentAction = true;
          if (!payload.fromCard && !payload.fromPill && !payload.fromChest) {
            triggerV102ActionRoll('happy', { timestamp: ts });
          }
        } else if (payload.to === 'idle') {
          suppressNormalCoinForCurrentAction = false;
        }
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
        if (cardPool) cardPool.clear();
        if (pillPool) pillPool.clear();
        if (specialDropPool) specialDropPool.clear();
        if (companionPool) companionPool.clear();
        if (bombPool) bombPool.clear();
        clearActiveChestLootTimers();
        resetTransientCardEffects({ cancelBombs: true, clearBanners: true, restoreFlightOrigin: false });
        resetTransientPillEffects({ cancelBombs: true, clearBanners: true, clearCompanions: true, clearSpecialDrops: true, clearSpawnedPills: true });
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
          onSystemResume: () => {
            audioManager.unlock({ forceWarmup: true });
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
              audioManager.unlock();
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
              if (typeof stateMachine.setCareStatus === 'function') {
                stateMachine.setCareStatus(economySnapshot);
              }
            }
            if (payload.pocket_codex && typeof payload.pocket_codex === 'object') {
              pocketCodex =
                pocketCatalogHelper && typeof pocketCatalogHelper.sanitizePocketCodex === 'function'
                  ? pocketCatalogHelper.sanitizePocketCodex(payload.pocket_codex)
                  : Object.assign({}, payload.pocket_codex);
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
            const wasAlreadyHappy = stateMachine.getState() === 'happy';
            const nowTs = performance.now();
            eventBus.emit('pet:feed_happy', {
              supplyId: payload && typeof payload.supplyId === 'string' ? payload.supplyId : '',
              supplyName: payload && typeof payload.supplyName === 'string' ? payload.supplyName : '',
              spentCoins: payload && Number.isFinite(payload.spentCoins) ? payload.spentCoins : 0,
              timestamp: nowTs,
            });
            // 连续喂食刷新 happy 态时（state_change 不重复发射）同样执行一次喂食专属 50:50 轮盘
            if (wasAlreadyHappy && stateMachine.getState() === 'happy') {
              triggerV102ActionRoll('happy', { timestamp: nowTs });
            }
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

      if (typeof bridge.onDevTrigger === 'function') {
        unsubscribers.push(
          bridge.onDevTrigger((payload) => {
            if (!payload || typeof payload.kind !== 'string') return;
            if (
              payload.kind === 'showcase_stop' ||
              payload.kind === 'card_showcase_stop' ||
              payload.kind === 'pill_showcase_stop'
            ) {
              resetTransientCardEffects({ cancelBombs: true, clearBanners: true });
              resetTransientPillEffects({
                cancelBombs: true,
                clearBanners: true,
                clearCompanions: true,
                clearSpecialDrops: true,
                clearSpawnedPills: true,
              });
              return;
            }
            if (payload.kind === 'pill_direct' || payload.kind === 'pill_showcase_step') {
              if (isDestroyed || fluteMode.isSpared()) return;
              const pillId = Number(payload.pillId);
              if (!Number.isSafeInteger(pillId) || pillId < 0 || pillId > 49) return;
              const isHorse = Boolean(payload.isHorse || payload.horse);
              if (payload.kind === 'pill_showcase_step') {
                resetTransientCardEffects({ cancelBombs: true, clearBanners: false });
                resetTransientPillEffects({
                  cancelBombs: true,
                  clearBanners: false,
                  clearCompanions: true,
                  clearSpecialDrops: true,
                  clearSpawnedPills: true,
                });
              } else {
                cancelPillBurstSequence();
              }
              const colorId = isHorse
                ? (pillEffectsApi && pillEffectsApi.HORSE_PILL_COLOR_ID) || 15
                : Number.isSafeInteger(Number(payload.colorId)) && Number(payload.colorId) >= 1 && Number(payload.colorId) <= 13
                  ? Number(payload.colorId)
                  : (pillId % 13) + 1;
              const resolved =
                pillEffectsApi && typeof pillEffectsApi.resolvePillConsumption === 'function'
                  ? pillEffectsApi.resolvePillConsumption({ colorId, effectId: pillId })
                  : null;
              if (!resolved) return;

              let hudCrop = null;
              let pickupCrop = null;
              if (pocketCatalog && Array.isArray(pocketCatalog.pill_colors)) {
                const colorEntry = pocketCatalog.pill_colors.find((c) => c && Number(c.color_id) === colorId) || null;
                if (colorEntry) {
                  hudCrop = colorEntry.hud_crop || null;
                  pickupCrop = colorEntry.pickup_crop || null;
                }
              }

              const progressLabel =
                typeof payload.progressLabel === 'string' ? payload.progressLabel.trim() : '';
              if (payload.kind === 'pill_showcase_step') {
                const labelName =
                  (typeof payload.displayName === 'string' && payload.displayName) || resolved.name_zh || `pill#${pillId}`;
                console.log(`[dev-pill-showcase] ${progressLabel} ${labelName}`);
              }
              applySinglePillEffectStep(resolved, {
                hudCrop,
                pickupCrop,
                progressLabel,
                timestamp: performance.now(),
              });
              return;
            }
            if (payload.kind === 'card_direct' || payload.kind === 'card_showcase_step') {
              if (isDestroyed || fluteMode.isSpared()) return;
              const cardId = Number(payload.cardId);
              if (!Number.isSafeInteger(cardId)) return;
              const isShowcaseStep = payload.kind === 'card_showcase_step';
              if (isShowcaseStep) {
                resetTransientCardEffects({ cancelBombs: true, clearBanners: false });
                resetTransientPillEffects({
                  cancelBombs: true,
                  clearBanners: false,
                  clearCompanions: true,
                  clearSpecialDrops: true,
                  clearSpawnedPills: true,
                });
              }
              const allCards = pocketCatalog && pocketCatalog.ready
                ? [
                    ...(Array.isArray(pocketCatalog.tarot_cards) ? pocketCatalog.tarot_cards : []),
                    ...(Array.isArray(pocketCatalog.reverse_tarot_cards) ? pocketCatalog.reverse_tarot_cards : []),
                  ]
                : [];
              const catEntry = allCards.find((c) => c && Number(c.id) === cardId) || null;
              const fallbackName =
                (typeof payload.displayName === 'string' && payload.displayName) ||
                (cardEffectsApi && typeof cardEffectsApi.getCardDisplayName === 'function'
                  ? cardEffectsApi.getCardDisplayName(cardId)
                  : `card#${cardId}`);
              const pickedCard = {
                cardId,
                reversed: Boolean(payload.reversed || cardId >= 56),
                nameZh: (catEntry && (catEntry.name_zh || catEntry.nameZh)) || fallbackName,
                crop: catEntry && catEntry.crop ? Object.assign({}, catEntry.crop) : null,
                x: currentPet.x,
                y: currentPet.y,
              };
              const progressLabel =
                typeof payload.progressLabel === 'string' ? payload.progressLabel.trim() : '';
              if (isShowcaseStep) {
                console.log(`[dev-showcase] ${progressLabel} cardId=${cardId} ${pickedCard.nameZh}`);
              }
              handleDesktopCardCollected(pickedCard, performance.now(), {
                progressLabel,
                fromShowcase: isShowcaseStep,
              });
              return;
            }
            spawnV102Drop(payload.kind, 'dev_trigger', performance.now(), {
              accelerator: typeof payload.accelerator === 'string' ? payload.accelerator : '',
              cardId: payload.cardId,
              reversed: payload.reversed,
              pillId: payload.pillId,
              colorId: payload.colorId,
              isHorse: payload.isHorse,
              horse: payload.horse,
              dropKind: payload.dropKind,
              fromCard: payload.fromCard,
              fromPill: payload.fromPill,
              bypassKindCap: Boolean(payload.bypassKindCap),
            });
          })
        );
      }

      if (typeof bridge.onAssetsReloaded === 'function') {
        unsubscribers.push(
          bridge.onAssetsReloaded(() => {
            if (typeof bridge.getAssetBundle !== 'function') return;
            bridge
              .getAssetBundle()
              .then((nextBundle) => reloadAssetsFromBundle(nextBundle))
              .catch(() => {});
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
    let lastCollisionPetX = currentPet.x;
    let lastCollisionPetY = currentPet.y;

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

      // 1. 推进 .anm2 时间轴、招式与 M4 演出（受 #41 好困 0.5× / #42 好兴奋 1.8× 时间流速调制）以及按压微缩放回弹
      const pillTempPre = pillTempEffects ? pillTempEffects.getState() : null;
      const pillTimeScale =
        pillTempPre && Number.isFinite(pillTempPre.timeScale) && pillTempPre.timeScale > 0
          ? pillTempPre.timeScale
          : 1;
      const scaledActionDtMs = Math.min(90, Math.max(0, safeDtMs * pillTimeScale));

      stateMachine.update(scaledActionDtMs, now);
      const pressScale = pressFeedback.update(dtSec);

      // 2. 推进固定对象池泪弹、水花、烟雾、3 秒血泊淡出与桌面硬币池（CAPTURE / THROUGH 态均传入最新有限光标坐标供弯勺追踪）
      const cursorPos =
        Number.isFinite(mouse.x) && Number.isFinite(mouse.y) ? { x: mouse.x, y: mouse.y } : null;
      bulletPool.update(scaledActionDtMs, viewport, cursorPos);
      if (coinPool) {
        coinPool.update(safeDtMs, now, {
          vacuumTarget: { x: currentPet.x, y: currentPet.y - 4 * currentPet.scale },
        });
        if (typeof coinPool.updateHover === 'function') {
          coinPool.updateHover(mouse);
        }
      }
      if (cardPool) {
        cardPool.update(safeDtMs, now);
        cardPool.updateHover(mouse);
      }
      if (pillPool) {
        pillPool.update(safeDtMs, now);
        pillPool.updateHover(mouse);
      }
      if (specialDropPool) {
        specialDropPool.update(safeDtMs, now);
        specialDropPool.updateHover(mouse);
      }
      if (companionPool) {
        const companionCursor =
          cursorPos &&
          cursorPos.x >= 0 &&
          cursorPos.y >= 0 &&
          cursorPos.x <= viewport.width &&
          cursorPos.y <= viewport.height
            ? cursorPos
            : null;
        currentPet.tempScaleMultiplier = getCombinedTempScale();
        companionPool.update(safeDtMs, now, currentPet, workArea, viewport, companionCursor);
        companionPool.updateHover(mouse);
      }
      if (petTempEffects) {
        petTempEffects.update(safeDtMs);
      }
      if (pillTempEffects) {
        pillTempEffects.update(safeDtMs);
      }
      if (bombPool) {
        const fsNowMs = Date.now();
        if (
          (bombPool.getActiveBombCount() > 0 && fsNowMs - lastFullscreenCheckAt >= 1000) ||
          (cachedFullscreenPaused && fsNowMs - lastFullscreenCheckAt >= 1500)
        ) {
          refreshFullscreenStatusAsync(false);
        }
        bombPool.update(
          safeDtMs,
          {
            cursorPos,
            workArea,
            viewport,
            petPos: { x: currentPet.x, y: currentPet.y },
            petScale: currentPet.scale,
            petInteractive: stateMachine.isPetInteractive(),
            guardBlocked: isBombGuardBlocked(),
            hardGuardBlocked: Boolean(getDevBombGuardReason()),
          },
          now
        );
      }

      // 3. 待机原地小半径转圈 + 卡牌/药丸专属运动与地面水渍推进
      const petState = stateMachine.getState();
      const cardTempNow = petTempEffects ? petTempEffects.getState() : null;
      const pillTempNow = pillTempEffects ? pillTempEffects.getState() : null;

      let tarSlowFactor = 1;
      if (pillPuddles.length > 0) {
        const petGroundY = currentPet.y + metrics.groundOffsetY;
        for (let i = pillPuddles.length - 1; i >= 0; i -= 1) {
          const pd = pillPuddles[i];
          pd.ageMs += safeDtMs;
          if (pd.ageMs >= pd.durationMs) {
            pillPuddles.splice(i, 1);
            continue;
          }
          const remain = pd.durationMs - pd.ageMs;
          pd.alpha = remain < 1200 ? Math.max(0, remain / 1200) : 1;
          if (pd.slowZone) {
            const dist = Math.hypot(currentPet.x - pd.x, petGroundY - pd.y);
            if (dist <= pd.radius * 1.1) {
              tarSlowFactor = Math.min(tarSlowFactor, pd.slowMultiplier || 0.45);
            }
          }
        }
      }

      const idleSpeedMult =
        (cardTempNow && Number.isFinite(cardTempNow.speedMultiplier) ? cardTempNow.speedMultiplier : 1) *
        (pillTempNow && Number.isFinite(pillTempNow.speedMultiplier) ? pillTempNow.speedMultiplier : 1) *
        tarSlowFactor;
      const idleFrozen = Boolean((cardTempNow && cardTempNow.frozen) || (pillTempNow && pillTempNow.frozen));

      if (cardShockwaves.length > 0) {
        for (let i = cardShockwaves.length - 1; i >= 0; i -= 1) {
          cardShockwaves[i].ageMs += safeDtMs;
          if (cardShockwaves[i].ageMs >= cardShockwaves[i].durationMs) {
            cardShockwaves.splice(i, 1);
          }
        }
      }
      if (teleportBeams.length > 0) {
        for (let i = teleportBeams.length - 1; i >= 0; i -= 1) {
          teleportBeams[i].ageMs += safeDtMs;
          if (teleportBeams[i].ageMs >= teleportBeams[i].durationMs) {
            teleportBeams.splice(i, 1);
          }
        }
      }
      if (giantbookOverlay.active) {
        giantbookOverlay.elapsedMs += safeDtMs;
        if (giantbookOverlay.elapsedMs >= giantbookOverlay.durationMs) {
          giantbookOverlay.active = false;
          giantbookOverlay.key = null;
          giantbookOverlay.elapsedMs = 0;
        }
      }
      if (petHurtState.flashRemainingMs > 0) {
        petHurtState.flashRemainingMs = Math.max(0, petHurtState.flashRemainingMs - safeDtMs);
      }
      if (petHurtState.stainRemainingMs > 0) {
        petHurtState.stainRemainingMs = Math.max(0, petHurtState.stainRemainingMs - safeDtMs);
      }

      if (cardPerimeterFlight) {
        cardPerimeterFlight.elapsedMs += safeDtMs;
        const t = Math.min(1, cardPerimeterFlight.elapsedMs / cardPerimeterFlight.durationMs);
        const wps = cardPerimeterFlight.waypoints;
        const segCount = wps.length - 1;
        const scaled = t * segCount;
        const segIdx = Math.min(segCount - 1, Math.floor(scaled));
        const localT = scaled - segIdx;
        const p0 = wps[segIdx];
        const p1 = wps[segIdx + 1];
        anchor = clampAnchor(
          {
            x: p0.x + (p1.x - p0.x) * localT,
            y: p0.y + (p1.y - p0.y) * localT,
          },
          viewport.width,
          viewport.height,
          metrics.clampMargin
        );
        orbitBlend = 0;
        if (t >= 1) {
          anchor = clampAnchor(cardPerimeterFlight.origin, viewport.width, viewport.height, metrics.clampMargin);
          cardPerimeterFlight = null;
        }
      } else if (cardLeapMotion) {
        cardLeapMotion.elapsedMs += safeDtMs;
        const t = Math.min(1, cardLeapMotion.elapsedMs / Math.max(1, cardLeapMotion.durationMs));
        anchor = clampAnchor(
          {
            x: cardLeapMotion.startX + (cardLeapMotion.targetX - cardLeapMotion.startX) * t,
            y: cardLeapMotion.startY + (cardLeapMotion.targetY - cardLeapMotion.startY) * t,
          },
          viewport.width,
          viewport.height,
          metrics.clampMargin
        );
        orbitBlend = 0;
        if (t >= 1) {
          cardLeapMotion = null;
        }
      } else if (pillSlipMotion) {
        pillSlipMotion.elapsedMs += safeDtMs;
        const t = Math.min(1, pillSlipMotion.elapsedMs / Math.max(1, pillSlipMotion.durationMs));
        const easeOut = 1 - (1 - t) * (1 - t);
        anchor = clampAnchor(
          {
            x: pillSlipMotion.startX + (pillSlipMotion.targetX - pillSlipMotion.startX) * easeOut,
            y: pillSlipMotion.startY + (pillSlipMotion.targetY - pillSlipMotion.startY) * easeOut,
          },
          viewport.width,
          viewport.height,
          metrics.clampMargin
        );
        orbitBlend = 0;
        if (t >= 1) {
          pillSlipMotion = null;
        }
      } else if (petState === 'idle' && !inputRouter.isPressing() && !idleFrozen) {
        const orbitSpeedMult = pillTempNow && pillTempNow.dizzyOrbit ? Math.max(3.6, idleSpeedMult * 2.5) : idleSpeedMult;
        orbitAngle = (orbitAngle + dtSec * IDLE_ORBIT_RAD_PER_SEC * orbitSpeedMult) % (Math.PI * 2);
        if (orbitBlend < 1) {
          orbitBlend = Math.min(1, orbitBlend + dtSec / ORBIT_RESUME_DURATION_SEC);
        }
        // I - 魔术师？：鼠标靠近时磁极排斥弹开
        if (cardTempNow && cardTempNow.repelMouse && mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y)) {
          const rdx = currentPet.x - mouse.x;
          const rdy = currentPet.y - mouse.y;
          const dist = Math.hypot(rdx, rdy);
          if (dist < 140) {
            const ang = dist > 1 ? Math.atan2(rdy, rdx) : Math.random() * Math.PI * 2;
            const push = Math.min(280, (140 - dist) * 6.5) * dtSec;
            anchor = clampAnchor(
              { x: anchor.x + Math.cos(ang) * push, y: anchor.y + Math.sin(ang) * push },
              viewport.width,
              viewport.height,
              metrics.clampMargin
            );
          }
        }
        // #24 费洛蒙：鼠标靠近时主动粘人贴贴
        if (pillTempNow && pillTempNow.attractMouse && mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y)) {
          const adx = mouse.x - currentPet.x;
          const ady = mouse.y - currentPet.y;
          const dist = Math.hypot(adx, ady);
          if (dist > 36 && dist < 240) {
            const ang = Math.atan2(ady, adx);
            const pull = Math.min(165, dist * 1.45) * dtSec;
            anchor = clampAnchor(
              { x: anchor.x + Math.cos(ang) * pull, y: anchor.y + Math.sin(ang) * pull },
              viewport.width,
              viewport.height,
              metrics.clampMargin
            );
          }
        }
      } else if (petState !== 'idle') {
        orbitBlend = 0;
      }

      if (cardTempNow && cardTempNow.trailPreset === 'red_smoke' && !fluteMode.isSpared()) {
        cardTrailCarryMs += safeDtMs;
        if (cardTrailCarryMs >= 180) {
          cardTrailCarryMs = 0;
          bulletPool.spawnSmokeBurst({ x: currentPet.x, y: currentPet.y + 8, count: 2, durationMs: 360 });
        }
      } else {
        cardTrailCarryMs = 0;
      }

      if (pillTempNow && pillTempNow.trailPreset && !fluteMode.isSpared()) {
        pillTrailCarryMs += safeDtMs;
        if (pillTrailCarryMs >= 160) {
          pillTrailCarryMs = 0;
          if (pillTempNow.trailPreset === 'wind_afterimage' && pillPool) {
            pillPool.spawnParticles('stars', currentPet.x, currentPet.y, 2);
          } else if (pillTempNow.trailPreset === 'rainbow_sparkle' && pillPool) {
            pillPool.spawnParticles('confetti', currentPet.x, currentPet.y - 8, 3);
          } else if (pillTempNow.trailPreset === 'green_gas' && bulletPool) {
            bulletPool.spawnSmokeBurst({ x: currentPet.x, y: currentPet.y + 10, count: 2, color: '#4ade80', durationMs: 420 });
          }
        }
      } else {
        pillTrailCarryMs = 0;
      }
      updatePetTransform();

      // 3.4 糖梅运动态（bounce / spin / dragging）与桌面箱子物理碰撞推开（idle 不误推，绝不误触开箱）
      const petMoveVx = dtSec > 0 ? (currentPet.x - lastCollisionPetX) / dtSec : 0;
      const petMoveVy = dtSec > 0 ? (currentPet.y - lastCollisionPetY) / dtSec : 0;
      lastCollisionPetX = currentPet.x;
      lastCollisionPetY = currentPet.y;
      if (companionPool && typeof companionPool.resolvePetChestCollisions === 'function') {
        companionPool.resolvePetChestCollisions({
          state: petState,
          x: currentPet.x,
          y: currentPet.y,
          vx: petMoveVx,
          vy: petMoveVy,
          radius: currentPet.hitRadius * getCombinedTempScale(),
          workArea,
          viewport,
          nowMs: now,
        });
      }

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
              faceOverride: animState.faceOverride || null,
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

      // 桌面 6 类可点击拾取物（硬币/卡牌/药丸/红心/魂心/钥匙）与溜溜笛悬停时切换为小手指针 pointer
      const coinSlots = coinPool ? coinPool.getCoinSlots() : [];
      const cardSlots = cardPool ? cardPool.getCardSlots() : [];
      const pillSlots = pillPool ? pillPool.getPillSlots() : [];
      const specialDropSlots = specialDropPool ? specialDropPool.getDropSlots() : [];
      const companionSlots = companionPool ? companionPool.getSlots() : [];
      const anyPickupHovered =
        fluteHovered ||
        coinSlots.some((s) => s && s.active && s.hovered && s.phase !== 'collect') ||
        cardSlots.some((s) => s && s.active && s.hovered && s.phase !== 'collect') ||
        pillSlots.some((s) => s && s.active && s.hovered && s.phase !== 'collect') ||
        specialDropSlots.some((s) => s && s.active && s.hovered && s.phase !== 'collect') ||
        companionSlots.some((s) => s && s.active && s.interactive && s.hovered);
      const desiredCursor = anyPickupHovered && !inputRouter.isDragging() ? 'pointer' : '';
      if (canvas && canvas.style && desiredCursor !== lastCanvasCursor) {
        canvas.style.cursor = desiredCursor;
        lastCanvasCursor = desiredCursor;
      }

      const cardTempState = petTempEffects
        ? petTempEffects.getState()
        : {
            scaleMultiplier: 1,
            scaleXMultiplier: 1,
            aura: null,
            filter: null,
            alpha: 1,
            flipY: false,
            frozen: false,
            hidden: false,
            groundShadowWarning: false,
            hoverLiftPx: 0,
            shakeIntensity: 0,
            spinRotationRad: 0,
          };
      const pillTempState = pillTempEffects
        ? pillTempEffects.getState()
        : {
            scaleMultiplier: 1,
            scaleXMultiplier: 1,
            scaleYMultiplier: 1,
            speedMultiplier: 1,
            timeScale: 1,
            filter: null,
            pixelateLevel: 0,
            aura: null,
            auraIntensity: 1,
            overlayBadge: null,
            overlayScale: 1,
            frozen: false,
            wobble: false,
            flipY: false,
            flipX: false,
            shakeIntensity: 0,
            hoverLiftPx: 0,
          };
      const combinedTempScale = Math.min(
        2.0,
        Math.max(0.3, (cardTempState.scaleMultiplier || 1) * (pillTempState.scaleMultiplier || 1))
      );
      const combinedTempAura = cardTempState.aura || pillTempState.aura || null;
      const pillSlipLiftPx =
        pillSlipMotion && pillSlipMotion.liftPx > 0
          ? Math.round(Math.sin(Math.min(1, pillSlipMotion.elapsedMs / Math.max(1, pillSlipMotion.durationMs)) * Math.PI) * pillSlipMotion.liftPx)
          : 0;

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
          tempScaleMultiplier: combinedTempScale,
          tempScaleXMultiplier: (cardTempState.scaleXMultiplier || 1) * (pillTempState.scaleXMultiplier || 1),
          tempScaleYMultiplier: (cardTempState.scaleYMultiplier || 1) * (pillTempState.scaleYMultiplier || 1),
          cardAura: cardTempState.aura || null,
          pillAura: pillTempState.aura || null,
          tempAura: combinedTempAura,
          tempFilter: cardTempState.filter || pillTempState.filter || null,
          tempPixelateLevel: pillTempState.pixelateLevel || 0,
          tempOverlayBadge: pillTempState.overlayBadge || null,
          tempOverlayScale: pillTempState.overlayScale || 1,
          tempAlpha: Number.isFinite(cardTempState.alpha) ? cardTempState.alpha : 1,
          tempFlipY: Boolean(cardTempState.flipY || pillTempState.flipY),
          tempFlipX: Boolean(pillTempState.flipX),
          tempSpinRotationRad: cardTempState.spinRotationRad || 0,
          tempShakeIntensity: Math.max(cardTempState.shakeIntensity || 0, pillTempState.shakeIntensity || 0),
          tempGroundShadowWarning: Boolean(cardTempState.groundShadowWarning),
          tempGroundShadowPulseScale: cardTempState.groundShadowPulseScale || 1,
          tempFrozen: Boolean(cardTempState.frozen || pillTempState.frozen),
          tempWobble: Boolean(pillTempState.wobble),
          pressScaleX: pressScale.scaleX,
          pressScaleY: pressScale.scaleY,
          bodyRadius: currentPet.bodyRadius,
          hitRadius: currentPet.hitRadius,
          facingX: currentPet.facingX,
          facingY: currentPet.facingY,
          facingFlipX: animState.flipX,
          visible: animState.visible && !cardTempState.hidden,
          extraLiftPx:
            animState.extraLiftPx +
            (cardTempState.hoverLiftPx || 0) +
            (pillTempState.hoverLiftPx || 0) +
            pillSlipLiftPx,
          state: stateLabel,
          anm2Frame,
          spriteImage,
          hurtFlashAlpha:
            petHurtState.flashRemainingMs > 0
              ? Math.min(1, petHurtState.flashRemainingMs / Math.max(1, petHurtState.flashDurationMs))
              : 0,
          hurtStainAlpha:
            petHurtState.stainRemainingMs > 0
              ? petHurtState.stainRemainingMs < 1200
                ? Math.max(0, petHurtState.stainRemainingMs / 1200)
                : 1
              : 0,
          hurtStainVariant: petHurtState.stainVariant,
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
        coins: coinSlots,
        coinTargets: coinPool ? coinPool.getHitTargets() : [],
        cards: cardSlots,
        cardBanner: cardPool ? cardPool.getBannerState() : null,
        pills: pillSlots,
        pillBanner: pillPool ? pillPool.getBannerState() : null,
        specialDrops: specialDropSlots,
        companions: companionSlots,
        walletCoins: Number.isFinite(economySnapshot.coins) ? economySnapshot.coins : 0,
        reminderHint: reminderHint.active
          ? {
              active: true,
              type: reminderHint.type,
              text: reminderHint.text,
              itemIcon: reminderHint.itemIcon ? Object.assign({}, reminderHint.itemIcon) : null,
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
          coinFx: coinPool ? coinPool.getCoinFxSlots() : [],
          cardParticles: cardPool ? cardPool.getParticleSlots() : [],
          cardShockwaves: cardShockwaves.slice(),
          teleportBeams: teleportBeams.slice(),
          giantbook: giantbookOverlay.active ? Object.assign({}, giantbookOverlay) : null,
          pillPuddles: pillPuddles.slice(),
          pillParticles: pillPool ? pillPool.getParticleSlots() : [],
          bombs: bombPool ? bombPool.getBombSlots() : [],
          bombExplosions: bombPool ? bombPool.getExplosionSlots() : [],
          bombCraters: bombPool ? bombPool.getCraterSlots() : [],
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
        debugHudVisible: Boolean(debugHud && typeof debugHud.isVisible === 'function' && debugHud.isVisible()),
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
      if (cardPool) cardPool.clear();
      if (pillPool) pillPool.clear();
      if (specialDropPool) specialDropPool.clear();
      if (companionPool) companionPool.clear();
      if (bombPool) bombPool.clear();
      clearActiveChestLootTimers();
      resetTransientCardEffects({ cancelBombs: true, clearBanners: true, restoreFlightOrigin: false });
      resetTransientPillEffects({ cancelBombs: true, clearBanners: true, clearCompanions: true, clearSpecialDrops: true, clearSpawnedPills: true, resetSessionCounters: true });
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
        autoStart: autoStartEnabled,
        startupFluteEnabled,
        disableStartupSfx: startupDisableEnv,
      }),
      getDragSoundStatus: () =>
        dragSoundController ? dragSoundController.getStatus() : { playedCount: 0, lastPlayedAt: null },
      getReminderHint: () => Object.assign({}, reminderHint),
      simulateReminder: (type, payload = null) => handleReminderNotification(type, payload, performance.now()),
      getAudioSlotStats: (slots = null) => audioManager.getDecodedSlotStats(slots),
      getAvailableV102Assets: () => getAvailableV102Assets(),
      getFullscreenState: () => ({
        cachedFullscreenPaused,
        cachedQunsState,
        cachedFgDiag,
        lastFullscreenCheckAt,
      }),
      getBombStatus: () => ({
        activeBombs: bombPool ? bombPool.getActiveBombCount() : 0,
        activeExplosions: bombPool ? bombPool.getActiveExplosionCount() : 0,
        activeCraters: bombPool ? bombPool.getActiveCraterCount() : 0,
      }),
      getCardStatus: () => ({
        activeCards: cardPool ? cardPool.getActiveCardCount() : 0,
        slots: cardPool
          ? cardPool
              .getCardSlots()
              .filter((c) => c.active)
              .map((c) => ({
                cardId: c.cardId,
                reversed: c.reversed,
                nameZh: c.nameZh,
                phase: c.phase,
                x: Math.round(c.x),
                y: Math.round(c.y),
              }))
          : [],
        banner: cardPool ? cardPool.getBannerState() : null,
      }),
      getPillStatus: () => ({
        activePills: pillPool ? pillPool.getActivePillCount() : 0,
        burst: pillBurstRunner ? pillBurstRunner.getState() : { active: false, totalSteps: 0, completedSteps: 0, pendingTimers: 0 },
        slots: pillPool
          ? pillPool
              .getPillSlots()
              .filter((p) => p.active)
              .map((p) => ({
                colorId: p.colorId,
                isGold: p.isGold,
                isHorse: p.isHorse,
                visualScale: p.visualScale,
                hitRadius: p.hitRadius,
                nameZh: p.nameZh,
                phase: p.phase,
                x: Math.round(p.x),
                y: Math.round(p.y),
              }))
          : [],
        banner: pillPool ? pillPool.getBannerState() : null,
      }),
      triggerPillBurstSequence: (queueOrOptions, options = null) =>
        triggerPillBurstSequence(queueOrOptions, options),
      getPocketCodex: () => Object.assign({}, pocketCodex),
      getTempEffects: () => ({
        card: petTempEffects ? petTempEffects.getState() : { scaleMultiplier: 1, aura: null },
        pill: pillTempEffects ? pillTempEffects.getState() : null,
        scaleMultiplier:
          (petTempEffects ? petTempEffects.getState().scaleMultiplier : 1) *
          (pillTempEffects ? pillTempEffects.getState().scaleMultiplier : 1),
        aura:
          (pillTempEffects && pillTempEffects.getState().aura) ||
          (petTempEffects && petTempEffects.getState().aura) ||
          null,
      }),
      swallowActivePillForTest: (index = 0, options = null) => {
        if (!pillPool) return null;
        const active = pillPool.getPillSlots().filter((p) => p.active && !p.collected);
        const target = active[index] || null;
        if (!target) return null;
        if (target.phase === 'appear' && target.phaseElapsedMs < 200) {
          target.phaseElapsedMs = 200;
        }
        const swallowed = pillPool.swallowPillAt(target.x, target.y, performance.now(), options);
        if (!swallowed) return null;
        return handleDesktopPillSwallowed(swallowed, performance.now());
      },
      collectActiveCardForTest: (index = 0) => {
        if (!cardPool) return null;
        const active = cardPool.getCardSlots().filter((c) => c.active && !c.collected);
        const target = active[index] || null;
        if (!target) return null;
        // 确保测试可立即拾取
        if (target.phase === 'appear' && target.animTick < 10) {
          target.animTick = 10;
        }
        const picked = cardPool.collectCardAt(target.x, target.y, performance.now());
        if (!picked) return null;
        return handleDesktopCardCollected(picked, performance.now());
      },
      spawnV102Drop: (kind, source = 'dev_trigger', devMeta = null) =>
        spawnV102Drop(kind, source, performance.now(), devMeta),
      spawnSpecialDrop: (dropKind, options = null) =>
        spawnV102Drop(
          'special_drop',
          options && typeof options.source === 'string' ? options.source : 'card',
          performance.now(),
          Object.assign({ dropKind, fromCard: true }, options && typeof options === 'object' ? options : null)
        ),
      getSpecialDropStatus: () => ({
        activeDrops: specialDropPool ? specialDropPool.getActiveDropCount() : 0,
        slots: specialDropPool
          ? specialDropPool
              .getDropSlots()
              .filter((d) => d.active)
              .map((d) => ({
                kind: d.kind,
                labelZh: d.labelZh,
                action: d.action,
                supplyId: d.supplyId,
                fromCard: d.fromCard,
                fromPill: d.fromPill,
                phase: d.phase,
                x: Math.round(d.x),
                y: Math.round(d.y),
              }))
          : [],
      }),
      showItemUnlockBanner: (item, options = null) => showItemUnlockBanner(item, options),
      resetTransientCardEffects: (options = null) => resetTransientCardEffects(options),
      reloadAssetsNow: () =>
        bridge && typeof bridge.getAssetBundle === 'function'
          ? bridge.getAssetBundle().then((nextBundle) => reloadAssetsFromBundle(nextBundle))
          : Promise.resolve({ ok: false }),
    };

    return {
      destroy,
      resetAnchorToCenter,
      resetTransientCardEffects,
      applyScale,
      applySkin,
      passThrough,
      debugHud,
      renderer,
      bmfont,
      spriteLoader,
      bulletPool,
      coinPool,
      bombPool,
      cardPool,
      pillPool,
      specialDropPool,
      companionPool,
      showItemUnlockBanner,
      pillTempEffects,
      pillBurstRunner,
      triggerPillBurstSequence,
      resetTransientCardEffects,
      resetTransientPillEffects,
      v102DropEngine,
      audioManager,
      spawnV102Drop,
      reloadAssetsFromBundle,
      inputRouter,
      stateMachine,
      fluteMode,
      pomodoro,
      contextMenu,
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
    GOLDEN_PENNY_STREAK_SFX_SLOT,
    GOLDEN_PENNY_STREAK_EXPRESSION_ID,
    GOLDEN_PENNY_STREAK_EXPRESSION_DURATION_MS,
    triggerGoldenPennyStreakReaction,
    createWatchdogCursorHandler,
    runRendererWatchdogTick,
    NULL_RESYNC_CLEANUP_COUNT,
    NULL_RESYNC_CLEANUP_MS,
    CHEST_LOOT_STAGGER_MS,
    scheduleChestLootSequence,
    cancelDragBeforeBombKnockback,
    startM1App: startApp,
    startApp,
  };
});
