'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mainExports = require('../main.js');
const {
  PassThroughController,
  PressFeedbackController,
  PRESS_SQUASH_SCALE_X,
  PRESS_SQUASH_SCALE_Y,
  createForceThroughHandler,
  createWatchdogCursorHandler,
  guardStalePressBeforePointerDown,
  STALE_LOCK_GRACE_MS,
} = require('../src/app.js');
const { EventBus } = require('../src/core/event_bus.js');
const { InputRouter, DEFAULT_GESTURE_CONFIG } = require('../src/pet/input_router.js');
const { Renderer } = require('../src/engine/renderer.js');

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

test('Hardening-5 终极紧凑面板 496x332 契约、8px 透明边距、左栏清爽双纸（档案便签内嵌横向硬币|钥匙无炸弹）、投喂提示内联不压底边与去白边', () => {
  assert.equal(mainExports.PANEL_WIDTH, 496);
  assert.equal(mainExports.PANEL_HEIGHT, 332);
  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');

  assert.match(panelCss, /body\s*\{[\s\S]*?padding:\s*8px;/);
  assert.match(panelCss, /border-radius:\s*15px;/);
  assert.match(panelCss, /border:\s*3px\s+solid\s+#2b2420;/);
  assert.match(panelCss, /grid-template-columns:\s*13[4-8]px\s+1fr;/);

  // 彻底删除冗余底部提示行 & 去掉 .settings-footer 的 margin-top: auto 消除右侧底栏死留白
  assert.equal(panelHtml.includes('sidebar-doodle-hint'), false, 'redundant sidebar hint must be removed');
  assert.equal(panelHtml.includes('bm-sidebar-hint'), false);
  const footerMatch = panelCss.match(/\.settings-footer\s*\{[\s\S]*?\}/);
  assert.ok(footerMatch, 'missing .settings-footer rule');
  assert.doesNotMatch(footerMatch[0], /margin-top:\s*auto/, '.settings-footer must not push to bottom with margin-top: auto');

  // 左栏清爽双纸结构：彻底删除中间 .pickup-note 小羊皮纸，顶部 .profile-note 底部内嵌横向「硬币 | 钥匙」两栏（无炸弹）
  assert.equal(panelHtml.includes('pickup-note'), false, '.pickup-note must be removed for two-paper sidebar');
  assert.equal(panelCss.includes('.pickup-note'), false, '.pickup-note CSS must be removed');
  const profileSection = panelHtml.match(/<div class="profile-note">[\s\S]*?<\/div>\s*\n\s*<!-- 底层/);
  assert.ok(profileSection, 'panel.html must contain .profile-note directly above .tab-nav');
  assert.ok(profileSection[0].includes('class="profile-pickups"'), '.profile-note must embed .profile-pickups');
  assert.ok(profileSection[0].includes('id="pickup-coin-canvas"'));
  assert.ok(profileSection[0].includes('id="bm-coin-value"'));
  assert.ok(profileSection[0].includes('id="pickup-key-canvas"'));
  assert.ok(profileSection[0].includes('id="bm-key-value"'));
  assert.doesNotMatch(profileSection[0], /bomb|炸弹/i, '.profile-pickups must NOT contain bomb');
  assert.match(panelCss, /\.profile-pickups\s*\{[\s\S]*?grid-template-columns:\s*1fr\s+1fr;/);
  assert.match(panelJs, /drawPickupKeyIcon/);
  assert.match(panelJs, /drawImage\(hudPickupsImg,\s*16,\s*0,\s*16,\s*16/);
  assert.match(panelJs, /formatPickupCount/);

  // 投喂提示 .care-notice 位于「签到与补给」.section-head 内联不撑高，确保底部按钮远离撕边纸底边
  assert.match(panelHtml, /data-bm-static="签到与补给"[\s\S]{0,420}id="care-notice"/);

  // 全部 4 块撕边纸外层背景必须全部为 transparent，杜绝 border-image 外圈发白矩形封边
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
      multi_click_window_ms: 240,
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
    if (entry.delay <= 240) entry.fn();
  }
  assert.equal(singleClicks.length, 1, 'first click after stale _pressing cleanup must fire pet:single_click');
});

test('Hardening-8 M5.1 终极收口：无 disableHardwareAcceleration + 240ms 窗口 + 按压微缩放反馈 + 糖梅笛自动关面板/禁右键/左键召回', () => {
  // 1. 无 disableHardwareAcceleration 契约 & multi_click_window_ms = 240
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.doesNotMatch(mainJs, /app\.disableHardwareAcceleration\s*\(/);
  assert.equal(DEFAULT_GESTURE_CONFIG.multi_click_window_ms, 240);

  // 2. PressFeedbackController 即时按压形变与平滑回弹 + Renderer 接入
  const pf = new PressFeedbackController();
  assert.deepEqual(pf.getScale(), { scaleX: 1, scaleY: 1, pressed: false });
  const down = pf.pressDown();
  assert.equal(down.scaleX, PRESS_SQUASH_SCALE_X);
  assert.equal(down.scaleY, PRESS_SQUASH_SCALE_Y);
  assert.equal(down.pressed, true);

  // 按住期间保持形变，松手后平滑回弹至 1.0
  pf.update(0.016);
  assert.equal(pf.getScale().scaleX, PRESS_SQUASH_SCALE_X);
  pf.release();
  const mid = pf.update(0.04);
  assert.ok(mid.scaleX > 1 && mid.scaleX < PRESS_SQUASH_SCALE_X);
  assert.ok(mid.scaleY < 1 && mid.scaleY > PRESS_SQUASH_SCALE_Y);
  for (let i = 0; i < 25; i += 1) pf.update(0.02);
  assert.deepEqual(pf.getScale(), { scaleX: 1, scaleY: 1, pressed: false });

  // 验证 Renderer._drawPet 正确乘入 pressScaleX / pressScaleY
  const scaleCalls = [];
  const mockCtx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    setTransform() {},
    clearRect() {},
    fillRect() {},
    beginPath() {},
    arc() {},
    ellipse() {},
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    drawImage() {},
    scale(sx, sy) {
      scaleCalls.push([sx, sy]);
    },
  };
  const renderer = new Renderer(
    { width: 0, height: 0, style: {}, getContext: () => mockCtx },
    { logicalWidth: 800, logicalHeight: 600, dpr: 1 }
  );
  renderer.render({
    pet: {
      x: 400,
      y: 300,
      groundX: 400,
      groundY: 356,
      scale: 2,
      pressScaleX: 1.06,
      pressScaleY: 0.92,
      visible: true,
      spriteImage: { tag: 'classic' },
      anm2Frame: {
        visible: true,
        xPosition: 0,
        yPosition: 0,
        xPivot: 32,
        yPivot: 64,
        xCrop: 0,
        yCrop: 0,
        width: 64,
        height: 64,
        xScale: 100,
        yScale: 100,
        rotation: 0,
        alphaTint: 255,
      },
    },
    fx: { bullets: [], stains: [], splashes: [], smokes: [] },
  });
  assert.ok(
    scaleCalls.some(([sx, sy]) => Math.abs(sx - 2 * 1.06) < 1e-6 && Math.abs(sy - 2 * 0.92) < 1e-6),
    `expected press squash scale in ${JSON.stringify(scaleCalls)}`
  );

  // 3. 面板点「放过它」(flute:collapse) 立即自动关闭面板（hidePanel('flute-collapse')）
  const calls = [];
  assert.equal(
    mainExports.handlePanelCommandPayload(
      { action: 'flute:collapse', value: null },
      {
        hidePanel: (reason) => calls.push(['hidePanel', reason]),
        sendContextAction: (action, val) => calls.push(['sendContextAction', action, val]),
      }
    ),
    true
  );
  assert.deepEqual(calls, [
    ['hidePanel', 'flute-collapse'],
    ['sendContextAction', 'flute:collapse', null],
  ]);

  // 4. 静态校验：糖梅笛态严格禁右键（getPrimaryPanelTarget 返回 null、onContextMenu 拦截、onPointerDown 仅左键召回）
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  assert.match(appJs, /function getPrimaryPanelTarget\(\)\s*\{[\s\S]*?if\s*\(fluteMode\.isFluteVisible\(\)\)\s*return null;/);
  assert.match(appJs, /function onContextMenu\(event\)\s*\{\s*event\.preventDefault\(\);[\s\S]*?if\s*\(fluteMode\.isFluteVisible\(\)\)\s*\{\s*return;\s*\}/);
  assert.match(appJs, /if\s*\(fluteMode\.isFluteVisible\(\)\)\s*\{\s*if\s*\(event\.button\s*!==\s*0\)\s*return;/);
  assert.match(appJs, /forceCursorResync:\s*true/);
  assert.match(panelJs, /if\s*\(collapsing\s*&&\s*typeof\s+bridge\.hidePanel\s*===\s*'function'\)\s*\{\s*bridge\.hidePanel\(\);/);
});

test('Hardening-9 原子解锁防反向漂移 + 双向漂移自愈 + 待定单击计时器防误杀 + 单屏 resync 补发', () => {
  // 1. 原子解锁（onStaleLockCleanup / resetLocksSilently）：主进程 THROUGH 态清理残留锁时绝不向主进程误发 ignore=false
  const ipcCalls = [];
  const passThrough = new PassThroughController({
    setIgnoreMouseEvents(ignore, opts) {
      ipcCalls.push({ ignore, opts });
    },
  });
  const bus = new EventBus();
  const singleClicks = [];
  bus.on('pet:single_click', (p) => singleClicks.push(p));

  let nowMs = 1000;
  const timers = new Map();
  let nextTimerId = 1;
  const petTarget = { x: 400, y: 300, hitRadius: 44, kind: 'pet' };
  const mouse = { x: 400, y: 300, inside: true };

  const router = new InputRouter({
    eventBus: bus,
    gestureConfig: DEFAULT_GESTURE_CONFIG,
    getAnchor: () => ({ x: 400, y: 300 }),
    isHit: (x, y) => Math.hypot(x - petTarget.x, y - petTarget.y) <= petTarget.hitRadius,
    onDragLockChange: (locked) => passThrough.setDragLock(locked),
    now: () => nowMs,
    setTimer: (fn, delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  });

  // 制造双锁残留（_dragLocked=true 且 _pressLocked=true），再模拟主进程处于 THROUGH 触发 watchdog 清理
  assert.equal(router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 }), true);
  passThrough.setPressLock(true);
  ipcCalls.length = 0;

  const onWatchdog = createWatchdogCursorHandler({
    passThrough,
    inputRouter: router,
    handlePointerCoordinates: (x, y) => {
      mouse.x = x;
      mouse.y = y;
      mouse.inside = true;
      passThrough.evaluate(mouse, [petTarget]);
    },
    getLastPointerActivityAt: () => 0,
    now: () => nowMs + 1000,
  });

  // 光标在宠物外，mainIgnoreMouse=true：清理期间与清理后总计 0 次 IPC（彻底消除先误发 ignore=false 引发的反向漂移）
  onWatchdog({ x: 700, y: 700, mainIgnoreMouse: true, physicalButtonsDown: false, resync: true });
  assert.equal(passThrough.isLocked(), false);
  assert.equal(passThrough.getMode(), 'THROUGH');
  assert.equal(ipcCalls.length, 0, 'atomic stale-lock cleanup when main is THROUGH must emit ZERO stray IPC');

  // 2. 反向漂移自愈：主进程 CAPTURE (mainIgnoreMouse=false)，但渲染层滞留 THROUGH (isIgnoring=true) 且光标在宠物外
  assert.equal(passThrough.isIgnoring(), true);
  ipcCalls.length = 0;
  onWatchdog({ x: 750, y: 750, mainIgnoreMouse: false, physicalButtonsDown: false, resync: false });
  assert.equal(passThrough.getMode(), 'THROUGH');
  assert.equal(ipcCalls.length, 1, 'reverse drift (main=CAPTURE, renderer=THROUGH) must force-sync THROUGH to main');
  assert.equal(ipcCalls[0].ignore, true);

  // 3. 保护已松手的待定单击计时器不被 onForceThrough(window-blur / watchdog-button-released / watchdog-capture-stale) 误杀
  const onForceThrough = createForceThroughHandler({
    passThrough,
    inputRouter: router,
    onResetMouse: () => {
      mouse.inside = false;
    },
  });

  for (const safeReason of ['window-blur', 'watchdog-button-released', 'watchdog-capture-stale']) {
    singleClicks.length = 0;
    timers.clear();
    assert.equal(router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 5 }), true);
    router.handlePointerUp({ x: 400, y: 300, button: 0, pointerId: 5 });
    assert.equal(router.hasPendingClickWindow(), true);

    onForceThrough({ reason: safeReason });
    assert.equal(router.hasPendingClickWindow(), true, `${safeReason} must NOT kill already-released click timer`);
    for (const [, entry] of [...timers.entries()]) entry.fn();
    assert.equal(singleClicks.length, 1, `single click must still fire after ${safeReason}`);
  }

  // 而打开面板 / 和平收起 / 退出必须清空待定单击，绝不残留误触
  for (const clearReason of ['panel-open', 'flute-collapse', 'app-quit']) {
    singleClicks.length = 0;
    timers.clear();
    assert.equal(router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 6 }), true);
    router.handlePointerUp({ x: 400, y: 300, button: 0, pointerId: 6 });
    assert.equal(router.hasPendingClickWindow(), true);

    onForceThrough({ reason: clearReason });
    assert.equal(router.hasPendingClickWindow(), false, `${clearReason} must clear pending click timer`);
    assert.equal(timers.size, 0);
  }

  // 4. 修复单屏 resync 死分支：光标未出单屏窗且未移动，但 forceNextSync=true（如 blur / resume / flute_hidden）或物理键释放边沿均补发并复核 ToolWindow
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  const pollState = {
    lastX: 500,
    lastY: 500,
    wasOutsideWindow: false,
    lastButtonsDown: false,
    forceNextSync: true,
  };
  let toolChecks = 0;
  const sent = [];
  const resForced = mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 500, y: 500 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => false,
    ensureToolWindow: () => {
      toolChecks += 1;
    },
    sendCursor: (p) => sent.push(p),
  });
  assert.equal(resForced.sent, true);
  assert.equal(resForced.forcedResync, true);
  assert.equal(resForced.resync, true);
  assert.equal(pollState.forceNextSync, false);
  assert.equal(toolChecks, 1);
  assert.equal(sent.length, 1);

  // 再次同坐标无变化 -> 恢复正常去重，零冗余 IPC
  const resDedup = mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 500, y: 500 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => false,
    ensureToolWindow: () => {
      toolChecks += 1;
    },
    sendCursor: (p) => sent.push(p),
  });
  assert.equal(resDedup.sent, false);
  assert.equal(resDedup.reason, 'deduped');
  assert.equal(toolChecks, 1);

  // 单屏内物理键按下 -> 释放边沿（光标静止不动）-> 同样触发 resync 与幂等 ToolWindow 复核
  mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 500, y: 500 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => true,
    ensureToolWindow: () => {
      toolChecks += 1;
    },
    sendCursor: (p) => sent.push(p),
  });
  const resRelease = mainExports.runThroughCursorPollTick(pollState, {
    getCursorScreenPoint: () => ({ x: 500, y: 500 }),
    getBounds: () => bounds,
    readPhysicalButtonsDown: () => false,
    ensureToolWindow: () => {
      toolChecks += 1;
    },
    sendCursor: (p) => sent.push(p),
  });
  assert.equal(resRelease.sent, true);
  assert.equal(resRelease.buttonReleasedEdge, true);
  assert.equal(resRelease.resync, true);
  assert.equal(toolChecks, 2);
});

test('Hardening-10 UIPI 致盲下降沿门禁：任务管理器前台 10 拍(1000ms)绝不断连 + 心跳续期 10s+ 不断 + 正常场景 2 拍(200ms)精准脱困', () => {
  // 1. UIPI 致盲场景：hasAsyncKeyState=true 但从按压起始起 GetAsyncKeyState 恒返回 0（anyPhysicalButtonDown=false）
  let sawDown = false;
  let upTicks = 0;
  let lastPressAt = 1000;
  for (let tick = 1; tick <= 10; tick += 1) {
    const res = mainExports.evaluateCaptureWatchdogTick({
      nowMs: 1000 + tick * 100,
      isDraggingActive: true,
      hasAsyncKeyState: true,
      anyPhysicalButtonDown: false,
      sawPhysicalButtonDownInPress: sawDown,
      watchdogButtonUpTicks: upTicks,
      lastPetPressAt: lastPressAt,
    });
    assert.equal(res.action, 'keep-drag', `UIPI blinded tick ${tick} must NOT trigger watchdog-button-released`);
    assert.equal(res.nextButtonUpTicks, 0);
    assert.equal(res.nextSawPhysicalButtonDownInPress, false);
    assert.equal(res.reportedPhysicalButtonsDown, null, 'UIPI blinded drag must report physicalButtonsDown=null');
    sawDown = res.nextSawPhysicalButtonDownInPress;
    upTicks = res.nextButtonUpTicks;
  }

  // 2. 心跳续期：在 UIPI 致盲下持续拖拽 12 秒（每秒刷新 lastPetPressAt），绝不触发 DRAG_FALLBACK_TIMEOUT_MS 误断
  for (let sec = 1; sec <= 12; sec += 1) {
    lastPressAt = 1000 + sec * 1000;
    const res = mainExports.evaluateCaptureWatchdogTick({
      nowMs: lastPressAt + 500,
      isDraggingActive: true,
      hasAsyncKeyState: true,
      anyPhysicalButtonDown: false,
      sawPhysicalButtonDownInPress: false,
      watchdogButtonUpTicks: 0,
      lastPetPressAt: lastPressAt,
    });
    assert.equal(res.action, 'keep-drag', `active heartbeat at ${sec}s must keep drag alive`);
    assert.equal(res.reportedPhysicalButtonsDown, null);
  }

  // 心跳停止并超过 DRAG_FALLBACK_TIMEOUT_MS 后，仍安全走超时兜底恢复 THROUGH
  const timedOut = mainExports.evaluateCaptureWatchdogTick({
    nowMs: lastPressAt + mainExports.DRAG_FALLBACK_TIMEOUT_MS,
    isDraggingActive: true,
    hasAsyncKeyState: true,
    anyPhysicalButtonDown: false,
    sawPhysicalButtonDownInPress: false,
    watchdogButtonUpTicks: 0,
    lastPetPressAt: lastPressAt,
  });
  assert.equal(timedOut.action, 'force-through');
  assert.equal(timedOut.reason, 'watchdog-drag-timeout');

  // 3. 正常场景（非管理员前台）：先观测到物理按键按下 (true)，再松手 (false) -> 精确 2 拍(200ms)触发 watchdog-button-released
  const seenDown = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 2000,
    isDraggingActive: true,
    hasAsyncKeyState: true,
    anyPhysicalButtonDown: true,
    sawPhysicalButtonDownInPress: false,
    watchdogButtonUpTicks: 0,
    lastPetPressAt: 2000,
  });
  assert.equal(seenDown.action, 'keep-drag');
  assert.equal(seenDown.nextSawPhysicalButtonDownInPress, true);
  assert.equal(seenDown.reportedPhysicalButtonsDown, true);

  const upTick1 = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 2100,
    isDraggingActive: true,
    hasAsyncKeyState: true,
    anyPhysicalButtonDown: false,
    sawPhysicalButtonDownInPress: seenDown.nextSawPhysicalButtonDownInPress,
    watchdogButtonUpTicks: seenDown.nextButtonUpTicks,
    lastPetPressAt: 2000,
  });
  assert.equal(upTick1.action, 'keep-drag');
  assert.equal(upTick1.nextButtonUpTicks, 1);
  assert.equal(upTick1.nextSawPhysicalButtonDownInPress, true);

  const upTick2 = mainExports.evaluateCaptureWatchdogTick({
    nowMs: 2200,
    isDraggingActive: true,
    hasAsyncKeyState: true,
    anyPhysicalButtonDown: false,
    sawPhysicalButtonDownInPress: upTick1.nextSawPhysicalButtonDownInPress,
    watchdogButtonUpTicks: upTick1.nextButtonUpTicks,
    lastPetPressAt: 2000,
  });
  assert.equal(upTick2.action, 'force-through');
  assert.equal(upTick2.reason, 'watchdog-button-released');
  assert.equal(upTick2.nextSawPhysicalButtonDownInPress, false);

  // 4. 渲染层 createWatchdogCursorHandler 收到 physicalButtonsDown: null 时，即使超过 220ms 宽限期也绝不误清锁态
  const ipcCalls = [];
  const passThrough = new PassThroughController({
    setIgnoreMouseEvents(ignore, opts) {
      ipcCalls.push({ ignore, opts });
    },
  });
  passThrough.setPressLock(true);
  ipcCalls.length = 0;

  // 心跳发送校验：锁定态发送 heartbeat: true，未锁态不发
  assert.equal(passThrough.sendDragHeartbeat(), true);
  assert.deepEqual(ipcCalls[0], {
    ignore: false,
    opts: { forward: true, dragging: true, heartbeat: true },
  });

  let staleCleaned = 0;
  const onWatchdog = createWatchdogCursorHandler({
    passThrough,
    handlePointerCoordinates: () => {},
    getLastPointerActivityAt: () => 1000,
    now: () => 1000 + STALE_LOCK_GRACE_MS + 500,
    onStaleLockCleanup: () => {
      staleCleaned += 1;
    },
  });
  onWatchdog({ x: 500, y: 500, mainIgnoreMouse: false, physicalButtonsDown: null, resync: false });
  assert.equal(staleCleaned, 0, 'physicalButtonsDown=null must NEVER clear active drag/press lock');
  assert.equal(passThrough.isLocked(), true);

  passThrough.forceThrough({ reason: 'done', notifyMain: false });
  assert.equal(passThrough.sendDragHeartbeat(), false);
});

test('Hardening-11 左键卡死 5 条路径全量根治（220ms 失焦复查 / null 死锁 / UIPI 门禁与边沿清锁 / 启动补发 / 羊皮纸重试）', () => {
  const {
    runRendererWatchdogTick,
    NULL_RESYNC_CLEANUP_COUNT,
    NULL_RESYNC_CLEANUP_MS,
  } = require('../src/app.js');

  // === 路径 1：panelWindow 220ms 守卫期内失焦改为剩余时间复查 + reconcilePanelOpenState 守卫期后未聚焦兜底 ===
  let scheduledDelay = 0;
  let scheduledCb = null;
  const hiddenReasons = [];
  let panelFocused = false;
  let devToolsFocused = false;
  let panelVisible = true;
  const mockPanelWin = {
    isDestroyed: () => false,
    isVisible: () => panelVisible,
    isFocused: () => panelFocused,
    webContents: { isDevToolsFocused: () => devToolsFocused },
  };

  // 1a. 展示后 50ms 内失焦 -> 不得静默丢弃，必须按 220 - 50 = 170ms 安排复查
  const blurOutcome = mainExports.handlePanelBlurEvent({
    isQuitting: false,
    isPanelOpen: true,
    panelShownAt: 1000,
    now: () => 1050,
    getPanelWindow: () => mockPanelWin,
    getIsPanelOpen: () => true,
    getIsQuitting: () => false,
    hidePanel: (reason) => hiddenReasons.push(reason),
    schedule: (delay, cb) => {
      scheduledDelay = delay;
      scheduledCb = cb;
    },
  });
  assert.equal(blurOutcome, 'scheduled');
  assert.equal(scheduledDelay, mainExports.PANEL_BLUR_GUARD_MS - 50);
  assert.equal(hiddenReasons.length, 0);

  // 到期复查时若 DevTools 聚焦 -> 保持打开
  devToolsFocused = true;
  scheduledCb();
  assert.equal(hiddenReasons.length, 0);

  // 到期复查时面板与 DevTools 均未聚焦且仍可见 -> 立即 hidePanelWindow('panel-blur')
  devToolsFocused = false;
  panelFocused = false;
  scheduledCb();
  assert.deepEqual(hiddenReasons, ['panel-blur']);

  // 1b. reconcilePanelOpenState：守卫期内不误关；守卫期后可见但未聚焦且 DevTools 未聚焦 -> 兜底 panel-reconcile
  const recReasons = [];
  const stateInGuard = {
    isPanelOpen: true,
    panelShownAt: 2000,
    nowMs: 2100,
    panelWindow: mockPanelWin,
    hidePanel: (r) => recReasons.push(r),
  };
  assert.equal(mainExports.reconcilePanelOpenState(stateInGuard), false);
  assert.equal(stateInGuard.isPanelOpen, true);

  const stateAfterGuard = {
    isPanelOpen: true,
    panelShownAt: 2000,
    nowMs: 2000 + mainExports.PANEL_BLUR_GUARD_MS + 10,
    panelWindow: mockPanelWin,
    hidePanel: (r) => recReasons.push(r),
  };
  assert.equal(mainExports.reconcilePanelOpenState(stateAfterGuard), true);
  assert.equal(stateAfterGuard.isPanelOpen, false);
  assert.deepEqual(recReasons, ['panel-reconcile']);

  // === 路径 2：physicalButtonsDown=null + mainIgnoreMouse=true + hasAnyLock + resync 连续 2 次或 >500ms 主动脱困 + 200ms 渲染看门狗 ===
  const passThrough2 = new PassThroughController({ setIgnoreMouseEvents() {} });
  passThrough2.setPressLock(true);
  let now2 = 5000;
  const nullCleanups = [];
  const onWatchdog2 = createWatchdogCursorHandler({
    passThrough: passThrough2,
    handlePointerCoordinates: () => {},
    getLastPointerActivityAt: () => 5000,
    now: () => now2,
    onStaleLockCleanup: (reason, meta) => {
      nullCleanups.push({ reason, meta });
      passThrough2.resetLocksSilently(reason, { preserveSentDragging: false });
      passThrough2.forceThrough({ reason, notifyMain: false });
    },
  });

  // 第 1 次 null resync（< 500ms）暂不清锁
  now2 = 5090;
  onWatchdog2({ x: 200, y: 200, mainIgnoreMouse: true, physicalButtonsDown: null, resync: true });
  assert.equal(nullCleanups.length, 0);
  assert.equal(passThrough2.isLocked(), true);

  // 第 2 次连续 null resync -> 立即触发 watchdog-null-timeout 脱困
  now2 = 5180;
  onWatchdog2({ x: 200, y: 200, mainIgnoreMouse: true, physicalButtonsDown: null, resync: true });
  assert.equal(NULL_RESYNC_CLEANUP_COUNT, 2);
  assert.equal(NULL_RESYNC_CLEANUP_MS, 500);
  assert.equal(nullCleanups.length, 1);
  assert.equal(nullCleanups[0].reason, 'watchdog-null-timeout');
  assert.equal(passThrough2.isLocked(), false);

  // renderer 侧 200ms watchdogInterval：isIgnoring() && isLocked() 超过 STALE_LOCK_GRACE_MS 超时释放
  const ptIgnoreLock = new PassThroughController({ setIgnoreMouseEvents() {} });
  ptIgnoreLock.setPressLock(true);
  ptIgnoreLock.forceThrough({ reason: 'desync', notifyMain: false }); // 强制进入 isIgnoring()=true
  ptIgnoreLock._pressLocked = true; // 模拟极端并发下 isIgnoring() && isLocked()
  assert.equal(ptIgnoreLock.isIgnoring(), true);
  assert.equal(ptIgnoreLock.isLocked(), true);
  const dummyRouter = { isPressing: () => false, isDragging: () => false, cancelActivePress: () => {}, cancel: () => {} };
  assert.equal(
    runRendererWatchdogTick({
      passThrough: ptIgnoreLock,
      inputRouter: dummyRouter,
      mouse: { x: 0, y: 0, inside: false },
      getLastPointerActivityAt: () => 1000,
      now: () => 1000 + STALE_LOCK_GRACE_MS - 10,
    }),
    'ignoring'
  );
  assert.equal(ptIgnoreLock.isLocked(), true);
  assert.equal(
    runRendererWatchdogTick({
      passThrough: ptIgnoreLock,
      inputRouter: dummyRouter,
      mouse: { x: 0, y: 0, inside: false },
      getLastPointerActivityAt: () => 1000,
      now: () => 1000 + STALE_LOCK_GRACE_MS + 10,
    }),
    'unlocked-stale-ignore-lock'
  );
  assert.equal(ptIgnoreLock.isLocked(), false);

  // === 路径 3：UIPI 门禁复用 + renderer 仅在 true->false 边沿或超时兜底清锁，单次原始 false 不误杀合法按压 ===
  assert.equal(
    mainExports.resolveWatchdogPhysicalButtonsDown({
      hasAsyncKeyState: true,
      uipiBlinded: true,
      isDraggingActive: false,
      sawPhysicalButtonDownInPress: false,
      anyPhysicalButtonDown: false,
    }),
    null
  );
  assert.equal(
    mainExports.isForegroundWindowUipiProtected({
      platform: 'win32',
      selfPid: 100,
      uipiApi: {
        getForegroundWindow: () => 1234,
        getWindowThreadProcessId: (_hwnd, pidOut) => {
          pidOut[0] = 999;
          return 1;
        },
        openProcess: () => 0,
        closeHandle: () => true,
        getLastError: () => 5,
      },
    }),
    true
  );

  const ptEdge = new PassThroughController({ setIgnoreMouseEvents() {} });
  ptEdge.setPressLock(true);
  let now3 = 2000;
  let edgeCleanups = 0;
  const onWatchdog3 = createWatchdogCursorHandler({
    passThrough: ptEdge,
    handlePointerCoordinates: () => {},
    getLastPointerActivityAt: () => 2000,
    now: () => now3,
    onStaleLockCleanup: () => {
      edgeCleanups += 1;
      ptEdge.resetLocksSilently('edge', { preserveSentDragging: false });
    },
  });

  // 合法新按压刚发生 20ms，收到单次原始 false（即便 resync: true）也不得误杀
  now3 = 2020;
  onWatchdog3({ x: 400, y: 300, mainIgnoreMouse: true, physicalButtonsDown: false, resync: true });
  assert.equal(edgeCleanups, 0, 'single raw false without observed down->up edge must NOT kill fresh press');
  assert.equal(ptEdge.isLocked(), true);

  // 观测到 true -> false 边沿后立即清理
  now3 = 2040;
  onWatchdog3({ x: 400, y: 300, mainIgnoreMouse: false, physicalButtonsDown: true, resync: false });
  now3 = 2060;
  onWatchdog3({ x: 400, y: 300, mainIgnoreMouse: false, physicalButtonsDown: false, resync: false });
  assert.equal(edgeCleanups, 1, 'observed true->false edge must immediately release lock');

  // === 路径 4：启动期 onWatchdogCursor 订阅完成后通知主进程 WATCHDOG_READY 重置去重 ===
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const preloadJs = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.ok(mainJs.includes('baby-plum:watchdog-ready'));
  assert.ok(preloadJs.includes('notifyWatchdogReady'));
  assert.match(appJs, /bridge\.notifyWatchdogReady\s*\(\s*\)/);

  // === 路径 5：羊皮纸外点监控首次获取 Win32 接口失败允许周期重试 + notifyParchmentClose 重置 THROUGH 轮询 ===
  let apiReadyOnAttempt = 0;
  const monitorState = { keyApiReady: false, prevLeftDown: false, prevRightDown: false, prevEscDown: false };
  const closeReasons = [];
  const monitorDeps = {
    isActive: () => true,
    stop: () => {},
    getKeyApi: () => {
      apiReadyOnAttempt += 1;
      return apiReadyOnAttempt >= 2 ? () => 0 : null;
    },
    readKeyState: (vk) => (vk === 0x01 && apiReadyOnAttempt >= 3 ? 0x8000 : 0),
    isPetPressActive: () => false,
    getRelativeCursor: () => ({ x: 900, y: 900 }),
    isPointInsidePet: () => false,
    notifyClose: (r) => closeReasons.push(r),
  };

  assert.equal(mainExports.runParchmentMonitorTick(monitorState, monitorDeps), 'retry-pending');
  assert.equal(monitorState.keyApiReady, false);
  assert.equal(mainExports.runParchmentMonitorTick(monitorState, monitorDeps), 'initialized');
  assert.equal(monitorState.keyApiReady, true);
  apiReadyOnAttempt = 3;
  assert.equal(mainExports.runParchmentMonitorTick(monitorState, monitorDeps), 'closed-outside');
  assert.deepEqual(closeReasons, ['outside-click']);

  const resetCalls = [];
  mainExports.notifyParchmentClose('outside-click', {
    resetThroughPoll: (opts) => resetCalls.push(opts),
    sendClose: () => {},
  });
  assert.deepEqual(resetCalls, [{ forceNextSync: true }]);
});
