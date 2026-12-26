'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mainExports = require('../main.js');
const {
  PassThroughController,
  createWatchdogCursorHandler,
  guardStalePressBeforePointerDown,
  STALE_LOCK_GRACE_MS,
} = require('../src/app.js');
const { EventBus } = require('../src/core/event_bus.js');
const { InputRouter } = require('../src/pet/input_router.js');

const ROOT = path.join(__dirname, '..');

test('Hardening-1 严格单实例锁：userData 隔离设置严格早于 requestSingleInstanceLock，未拿锁秒退不建窗，Node 态安全跳过', () => {
  // 1. Node 环境无 app 时安全跳过
  assert.deepEqual(mainExports.bootstrapSingleInstance({ app: null }), {
    skipped: true,
    acquired: false,
  });

  // 2. 设置隔离 BABY_PLUM_DATA_DIR：setPath('userData') 必须严格先于 requestSingleInstanceLock()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-lock-unit-'));
  try {
    const callOrder = [];
    let primaryStarted = false;
    let quitCalled = false;

    const deniedApp = {
      setPath(name, value) {
        callOrder.push(['setPath', name, value]);
      },
      requestSingleInstanceLock() {
        callOrder.push(['requestSingleInstanceLock']);
        return false;
      },
      quit() {
        quitCalled = true;
        callOrder.push(['quit']);
      },
      on() {
        callOrder.push(['on']);
      },
    };

    const deniedRes = mainExports.bootstrapSingleInstance({
      app: deniedApp,
      env: { BABY_PLUM_DATA_DIR: tmpDir },
      onPrimary: () => {
        primaryStarted = true;
      },
    });
    assert.equal(deniedRes.acquired, false);
    assert.equal(quitCalled, true);
    assert.equal(primaryStarted, false, 'denied secondary instance must NOT start primary bootstrap');
    assert.equal(callOrder[0][0], 'setPath');
    assert.equal(callOrder[0][1], 'userData');
    assert.equal(callOrder[1][0], 'requestSingleInstanceLock');
    assert.equal(callOrder[2][0], 'quit');

    // 3. 拿到锁的主实例注册 second-instance 且触发 onSecondInstance
    const listeners = {};
    let secondTriggered = 0;
    const primaryApp = {
      setPath() {},
      requestSingleInstanceLock: () => true,
      quit() {
        throw new Error('primary should not quit');
      },
      on(ev, fn) {
        listeners[ev] = fn;
      },
    };
    const okRes = mainExports.bootstrapSingleInstance({
      app: primaryApp,
      env: { BABY_PLUM_DATA_DIR: tmpDir },
      onPrimary: () => {
        primaryStarted = true;
      },
      onSecondInstance: () => {
        secondTriggered += 1;
      },
    });
    assert.equal(okRes.acquired, true);
    assert.equal(primaryStarted, true);
    assert.equal(typeof listeners['second-instance'], 'function');
    listeners['second-instance']();
    assert.equal(secondTriggered, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Hardening-2 THROUGH 态无 DOM mousemove 仅凭 WATCHDOG_CURSOR 可靠唤醒 CAPTURE 并移出恢复 THROUGH', () => {
  const ipcCalls = [];
  const passThrough = new PassThroughController({
    setIgnoreMouseEvents(ignore, opts) {
      ipcCalls.push({ ignore, opts });
    },
  });
  // 初始化产生 1 次 THROUGH
  assert.equal(passThrough.getMode(), 'THROUGH');
  ipcCalls.length = 0;

  const viewport = { width: 1280, height: 720 };
  const petTarget = { x: 400, y: 300, hitRadius: 44, kind: 'pet' };
  const mouse = { x: Number.NaN, y: Number.NaN, inside: false };

  function handlePointerCoordinates(x, y) {
    const inBounds = x >= 0 && y >= 0 && x < viewport.width && y < viewport.height;
    mouse.x = x;
    mouse.y = y;
    mouse.inside = inBounds;
    if (!inBounds && !passThrough.isLocked()) {
      passThrough.forceThrough({ reason: 'coords-out-of-bounds' });
      return;
    }
    passThrough.evaluate(mouse, [petTarget]);
  }

  const onWatchdogCursor = createWatchdogCursorHandler({
    passThrough,
    handlePointerCoordinates,
  });

  // 1. THROUGH 态光标在热区外移动：绝不触发任何 setIgnoreMouseEvents IPC（严守防黑屏底线）
  onWatchdogCursor({ x: 100, y: 100 });
  onWatchdogCursor({ x: 200, y: 200 });
  assert.equal(passThrough.getMode(), 'THROUGH');
  assert.equal(ipcCalls.length, 0, 'outside THROUGH moves must produce zero native IPC calls');

  // 2. 无任何 DOM mousemove，仅靠主进程 WATCHDOG_CURSOR 移入宠物命中区 -> 立即唤醒 CAPTURE
  onWatchdogCursor({ x: 405, y: 305 });
  assert.equal(passThrough.getMode(), 'CAPTURE');
  assert.equal(ipcCalls.length, 1);
  assert.equal(ipcCalls[0].ignore, false);

  // 3. 移出宠物命中区 -> 立即恢复 THROUGH
  onWatchdogCursor({ x: 600, y: 500 });
  assert.equal(passThrough.getMode(), 'THROUGH');
  assert.equal(ipcCalls.length, 2);
  assert.equal(ipcCalls[1].ignore, true);
});

test('Hardening-3 P3 面板可见性对账 reconcilePanelOpenState 与全仓清除错误参数 force: true', () => {
  // 面板窗口已销毁或隐藏但 isPanelOpen 滞留为 true -> 自动复位为 false
  const s1 = { isPanelOpen: true, panelWindow: null };
  assert.equal(mainExports.reconcilePanelOpenState(s1), true);
  assert.equal(s1.isPanelOpen, false);

  const s2 = { isPanelOpen: true, panelWindow: { isDestroyed: () => true, isVisible: () => true } };
  assert.equal(mainExports.reconcilePanelOpenState(s2), true);
  assert.equal(s2.isPanelOpen, false);

  const s3 = { isPanelOpen: true, panelWindow: { isDestroyed: () => false, isVisible: () => false } };
  assert.equal(mainExports.reconcilePanelOpenState(s3), true);
  assert.equal(s3.isPanelOpen, false);

  // 面板确实存活且可见 -> 保持 true 不误清
  const s4 = { isPanelOpen: true, panelWindow: { isDestroyed: () => false, isVisible: () => true } };
  assert.equal(mainExports.reconcilePanelOpenState(s4), false);
  assert.equal(s4.isPanelOpen, true);

  // 全仓静态核查：main.js 严禁存在 applyIgnoreMouseEvents 的误写参数 force: true
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.doesNotMatch(mainJs, /applyIgnoreMouseEvents\([\s\S]{0,120}\bforce\s*:\s*true/, 'main.js must use forceNative: true, never force: true');
  assert.match(mainJs, /powerMonitor\.on\('unlock-screen'/);
  assert.match(mainJs, /powerMonitor\.on\('resume'/);
  assert.match(mainJs, /win\.on\('show'/);
  assert.match(mainJs, /win\.on\('restore'/);
});

test('Hardening-4 P1/P2 看门狗 koffi 缺失超时脱困、非拖拽失联 500ms 脱困与右键抛错复位', () => {
  // 1. koffi / GetAsyncKeyState 不可用时，isDraggingActive 超过安全超时强制恢复 THROUGH
  const beforeTimeout = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 5000,
    isDraggingActive: true,
    hasAsyncKeyState: false,
    lastPetPressAt: 1000,
  });
  assert.equal(beforeTimeout.action, 'keep-drag');

  const afterTimeout = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 1000 + mainExports.DRAG_FALLBACK_TIMEOUT_MS,
    isDraggingActive: true,
    hasAsyncKeyState: false,
    lastPetPressAt: 1000,
  });
  assert.equal(afterTimeout.action, 'force-through');
  assert.equal(afterTimeout.reason, 'watchdog-drag-timeout');

  // 2. 非拖拽 CAPTURE 态：光标在已知热区内持续停留绝不误踢；在热区外持续 >= 500ms 且渲染层无回包则强制 THROUGH
  const hotZones = [{ x: 400, y: 300, radius: 72 }];
  const insideRes = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 10000,
    isDraggingActive: false,
    outsideWindow: false,
    relX: 410,
    relY: 305,
    hotZones,
    captureOutsideSince: 9000,
    lastCaptureRendererIpcAt: 1000,
  });
  assert.equal(insideRes.action, 'forward-cursor');
  assert.equal(insideRes.nextOutsideSince, 0);

  const outsideStart = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 10000,
    isDraggingActive: false,
    outsideWindow: false,
    relX: 900,
    relY: 600,
    hotZones,
    captureOutsideSince: 0,
    lastCaptureRendererIpcAt: 9000,
  });
  assert.equal(outsideStart.action, 'forward-cursor');
  assert.equal(outsideStart.nextOutsideSince, 10000);

  const outsideExpired = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 10000 + mainExports.CAPTURE_STALE_OUTSIDE_MS,
    isDraggingActive: false,
    outsideWindow: false,
    relX: 900,
    relY: 600,
    hotZones,
    captureOutsideSince: 10000,
    lastCaptureRendererIpcAt: 9000,
  });
  assert.equal(outsideExpired.action, 'force-through');
  assert.equal(outsideExpired.reason, 'watchdog-capture-stale');

  // 3. 右键菜单重入保护与异常复位
  const stateBag = { isContextMenuOpen: false };
  const recovered = [];
  const fakeWin = { isDestroyed: () => false };

  // 抛错场景：isContextMenuOpen 必须复位为 false 且触发恢复回调
  const throwingMenu = {
    buildFromTemplate() {
      throw new Error('simulated menu failure');
    },
  };
  const okThrow = mainExports.popupNativeContextMenu(
    { scale: 2 },
    { Menu: throwingMenu, window: fakeWin, state: stateBag, onRecover: (r) => recovered.push(r) }
  );
  assert.equal(okThrow, false);
  assert.equal(stateBag.isContextMenuOpen, false);
  assert.deepEqual(recovered, ['context-menu-error']);

  // 重入保护：菜单已打开时再次弹出必须直接拦截
  let popupCount = 0;
  const normalMenu = {
    buildFromTemplate() {
      return {
        popup() {
          popupCount += 1;
        },
      };
    },
  };
  assert.equal(
    mainExports.popupNativeContextMenu({}, { Menu: normalMenu, window: fakeWin, state: stateBag }),
    true
  );
  assert.equal(stateBag.isContextMenuOpen, true);
  assert.equal(
    mainExports.popupNativeContextMenu({}, { Menu: normalMenu, window: fakeWin, state: stateBag }),
    false
  );
  assert.equal(popupCount, 1);
});

test('Hardening-5 缩小面板 524x352 契约、8px 透明边距与三纸面去白边/左 4-Tab 撕边纸底托', () => {
  assert.equal(mainExports.PANEL_WIDTH, 524);
  assert.equal(mainExports.PANEL_HEIGHT, 352);
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');

  assert.match(panelCss, /body\s*\{[\s\S]*?padding:\s*8px;/);
  assert.match(panelCss, /border-radius:\s*15px;/);
  assert.match(panelCss, /border:\s*3px\s+solid\s+#2b2420;/);

  // 四块撕边纸外层背景必须全部为 transparent，杜绝 border-image 外圈发白矩形封边
  for (const selector of ['\\.profile-note', '\\.tab-nav', '\\.floating-timer-note', '\\.stage-sheet']) {
    const blockRe = new RegExp(`${selector}\\s*\\{[\\s\\S]*?\\}`);
    const match = panelCss.match(blockRe);
    assert.ok(match, `missing CSS rule for ${selector}`);
    assert.match(match[0], /background-color:\s*transparent;/, `${selector} must have transparent outer background`);
    assert.match(match[0], /border-image-source:\s*var\(--ui-paper-(card|blank)-url\);/, `${selector} must use torn-paper border-image`);
  }

  // challengemenucustom 裁切去掉底部 6 行透明空白并做透明边紧裁
  assert.match(panelJs, /const\s+bottomH\s*=\s*42;/);
  assert.match(panelJs, /trimTransparentCanvas/);
});

test('Hardening-6 startThroughCursorPoll 失败不吞去重坐标 + 划过管理员窗口/UIPI 断流重同步', () => {
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  const pollState = {
    lastX: Number.NaN,
    lastY: Number.NaN,
    wasOutsideWindow: false,
    lastButtonsDown: false,
  };

  // 1. sendCursor 首次抛错：绝对不能写入 lastX/lastY，下次同坐标必须自动重试并成功
  let shouldThrow = true;
  const sent = [];
  let toolWindowChecks = 0;

  assert.throws(() => {
    mainExports.runThroughCursorPollTick(pollState, {
      getCursorScreenPoint: () => ({ x: 420, y: 310 }),
      getBounds: () => bounds,
      readPhysicalButtonsDown: () => false,
      ensureToolWindow: () => {
        toolWindowChecks += 1;
      },
      sendCursor: (payload) => {
        if (shouldThrow) throw new Error('simulated ipc failure');
        sent.push(payload);
      },
    });
  }, /simulated ipc failure/);

  assert.ok(Number.isNaN(pollState.lastX), 'failed send must NOT mutate lastX');
  assert.ok(Number.isNaN(pollState.lastY), 'failed send must NOT mutate lastY');

  // 恢复正常后，完全相同坐标 (420, 310) 必须重发成功
  shouldThrow = false;
  const retryRes = mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 420, y: 310 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => false,
    ensureToolWindow: () => {
      toolWindowChecks += 1;
    },
    sendCursor: (payload) => sent.push(payload),
  });
  assert.equal(retryRes.sent, true);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    x: 420,
    y: 310,
    mainIgnoreMouse: true,
    physicalButtonsDown: false,
    resync: false,
  });
  assert.equal(pollState.lastX, 420);
  assert.equal(pollState.lastY, 310);

  // 2. 同坐标无按键边沿变化 -> 严格去重，零 IPC
  const dedupedRes = mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 420, y: 310 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => false,
    sendCursor: (payload) => sent.push(payload),
  });
  assert.equal(dedupedRes.sent, false);
  assert.equal(dedupedRes.reason, 'deduped');
  assert.equal(sent.length, 1);

  // 3. 光标离开主窗再回到同坐标 -> 触发 reenteredWindow resync 并做幂等 ToolWindow 守护
  const outRes = mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: -20, y: 310 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => false,
    sendCursor: (payload) => sent.push(payload),
  });
  assert.equal(outRes.sent, false);
  assert.equal(outRes.reason, 'outside-window');
  assert.equal(pollState.wasOutsideWindow, true);

  const backRes = mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 420, y: 310 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => false,
    ensureToolWindow: () => {
      toolWindowChecks += 1;
    },
    sendCursor: (payload) => sent.push(payload),
  });
  assert.equal(backRes.sent, true);
  assert.equal(backRes.reenteredWindow, true);
  assert.equal(backRes.resync, true);
  assert.equal(toolWindowChecks, 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].resync, true);

  // 4. 在管理员窗口上点击松手（物理键 true -> false 边沿，即使光标未移动也发单次 resync）
  mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 420, y: 310 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => true,
    sendCursor: (payload) => sent.push(payload),
  });
  const releaseEdgeRes = mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 420, y: 310 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => false,
    sendCursor: (payload) => sent.push(payload),
  });
  assert.equal(releaseEdgeRes.sent, true);
  assert.equal(releaseEdgeRes.buttonReleasedEdge, true);
  assert.equal(sent[sent.length - 1].resync, true);
  assert.equal(sent[sent.length - 1].physicalButtonsDown, false);

  // 5. CAPTURE 看门狗：渲染层在热区内长时间无 IPC 且物理键未按下 -> 返回 resync: true（绝不误踢 THROUGH 抖动）
  const hotZones = [{ x: 400, y: 300, radius: 72 }];
  const staleIdle = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 10000,
    isDraggingActive: false,
    hasAsyncKeyState: true,
    anyPhysicalButtonDown: false,
    outsideWindow: false,
    relX: 405,
    relY: 302,
    hotZones,
    captureOutsideSince: 0,
    lastCaptureRendererIpcAt: 10000 - mainExports.CAPTURE_IDLE_RESYNC_MS,
  });
  assert.equal(staleIdle.action, 'forward-cursor');
  assert.equal(staleIdle.resync, true);
});

test('Hardening-7 渲染层 WATCHDOG_CURSOR 状态漂移/异常锁态自愈与 onPointerDown 残留 _pressing 守卫', () => {
  const ipcCalls = [];
  const passThrough = new PassThroughController({
    setIgnoreMouseEvents(ignore, opts) {
      ipcCalls.push({ ignore, opts });
    },
  });
  ipcCalls.length = 0;

  const bus = new EventBus();
  const singleClicks = [];
  bus.on('pet:single_click', (p) => singleClicks.push(p));

  let nowMs = 1000;
  let lastActivityAt = 1000;
  const scheduledTimers = new Map();
  let nextTimerId = 1;
  const petTarget = { x: 400, y: 300, hitRadius: 44, kind: 'pet' };
  const mouse = { x: 400, y: 300, inside: true };

  const router = new InputRouter({
    eventBus: bus,
    gestureConfig: {
      drag_threshold_px: 5,
      long_press_ms: 500,
      multi_click_window_ms: 350,
      flick_window_ms: 100,
      flick_speed_threshold_px_s: 900,
    },
    getAnchor: () => ({ x: 400, y: 300 }),
    isHit: (x, y) => Math.hypot(x - petTarget.x, y - petTarget.y) <= petTarget.hitRadius,
    onDragLockChange: (locked) => passThrough.setDragLock(locked),
    now: () => nowMs,
    setTimer: (fn, delay) => {
      const id = nextTimerId++;
      scheduledTimers.set(id, { fn, delay });
      return id;
    },
    clearTimer: (id) => {
      scheduledTimers.delete(id);
    },
  });

  function handlePointerCoordinates(x, y) {
    mouse.x = x;
    mouse.y = y;
    mouse.inside = true;
    passThrough.evaluate(mouse, [petTarget]);
  }

  let cleanupCount = 0;
  const onWatchdogCursor = createWatchdogCursorHandler({
    passThrough,
    handlePointerCoordinates,
    inputRouter: router,
    getLastPointerActivityAt: () => lastActivityAt,
    now: () => nowMs,
    onStaleLockCleanup: (_reason, meta = {}) => {
      cleanupCount += 1;
      router.cancel();
      passThrough.setPressLock(false);
      if (meta.mainIgnoreMouse === true) {
        passThrough.forceThrough({ reason: 'test-resync', notifyMain: false });
      } else {
        passThrough.setDragLock(false);
      }
    },
  });

  // 1. 模拟划过任务管理器导致 pointerup 丢失：router._pressing = true 且 passThrough 被 pressLock 锁死
  assert.equal(router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 10 }), true);
  passThrough.setPressLock(true);
  lastActivityAt = nowMs;
  assert.equal(router.isPressing(), true);
  assert.equal(passThrough.isLocked(), true);

  // 宽限期内（未超过 STALE_LOCK_GRACE_MS 且非 resync）绝不误清正常按压（严守全局按下态防穿透）
  nowMs += 50;
  onWatchdogCursor({ x: 600, y: 600, mainIgnoreMouse: false, physicalButtonsDown: false, resync: false });
  assert.equal(cleanupCount, 0);
  assert.equal(passThrough.isLocked(), true);
  assert.equal(router.isPressing(), true);

  // 超过宽限期且物理键明确未按下：自动清理残留锁态与 _pressing，并按当前坐标恢复 THROUGH
  nowMs += STALE_LOCK_GRACE_MS;
  onWatchdogCursor({ x: 600, y: 600, mainIgnoreMouse: false, physicalButtonsDown: false, resync: false });
  assert.equal(cleanupCount, 1);
  assert.equal(passThrough.isLocked(), false);
  assert.equal(router.isPressing(), false);
  assert.equal(passThrough.getMode(), 'THROUGH');

  // 2. 模拟主进程在 THROUGH 但渲染层状态漂移卡在 CAPTURE：静默对账后再命中宠物可可靠唤醒 CAPTURE（无额外抖动）
  passThrough.evaluate({ x: 400, y: 300, inside: true }, [petTarget]);
  assert.equal(passThrough.getMode(), 'CAPTURE');
  ipcCalls.length = 0;

  // 光标在宠物外且 mainIgnoreMouse: true -> 静默对齐为 THROUGH，零原生 IPC
  onWatchdogCursor({ x: 700, y: 700, mainIgnoreMouse: true, physicalButtonsDown: false, resync: true });
  assert.equal(passThrough.getMode(), 'THROUGH');
  assert.equal(ipcCalls.length, 0, 'resync to THROUGH when main is already THROUGH must produce zero native IPC');

  // 再次漂移后光标正好落在宠物上 -> 静默对齐后立刻发 1 次 CAPTURE 唤醒
  passThrough.evaluate({ x: 400, y: 300, inside: true }, [petTarget]);
  ipcCalls.length = 0;
  onWatchdogCursor({ x: 402, y: 301, mainIgnoreMouse: true, physicalButtonsDown: false, resync: true });
  assert.equal(passThrough.getMode(), 'CAPTURE');
  assert.equal(ipcCalls.length, 1);
  assert.equal(ipcCalls[0].ignore, false);

  // 3. onPointerDown 残留 _pressing 守卫：非拖拽残留 _pressing 时，新左键首击绝不被吞，立刻可触发单击大坐
  assert.equal(router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 21 }), true);
  assert.equal(router.isPressing(), true);
  assert.equal(router.isDragging(), false);

  // 模拟未收到 pointerId=21 的 pointerup，用户直接发起新左键首击 (pointerId=22)
  const cleaned = guardStalePressBeforePointerDown({
    event: { button: 0, buttons: 1, pointerId: 22, pointerType: 'mouse' },
    inputRouter: router,
    passThrough,
    clearAllPointerPresses: () => passThrough.setPressLock(false),
  });
  assert.equal(cleaned, true);
  assert.equal(router.isPressing(), false);

  // 首击立即被 InputRouter 接纳并触发 pet:single_click，不吞招式
  assert.equal(router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 22 }), true);
  router.handlePointerUp({ x: 400, y: 300, button: 0, pointerId: 22 });
  assert.equal(router.isPressing(), false);
  for (const [, entry] of [...scheduledTimers.entries()]) {
    if (entry.delay <= 350) entry.fn();
  }
  assert.equal(singleClicks.length, 1, 'first click after stale _pressing cleanup must fire pet:single_click');
});
