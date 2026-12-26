'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mainExports = require('../main.js');
const {
  PassThroughController,
  runRendererWatchdogTick,
  RENDERER_LOCK_STALE_TIMEOUT_MS,
} = require('../src/app.js');

const ROOT = path.join(__dirname, '..');

test('IdleFreeze-1 main.js 防遮挡与防后台节流开关、panelWindow 配置及全生命周期钩子契约', () => {
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

  // 1. 顶层 4 个防遮挡/防节流开关必须位于 app.whenReady() 之前且带 app.commandLine 守卫
  const whenReadyIdx = mainJs.indexOf('app.whenReady()');
  assert.ok(whenReadyIdx > 0, 'main.js must call app.whenReady()');
  const topSection = mainJs.slice(0, whenReadyIdx);

  const requiredSwitches = [
    "app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')",
    "app.commandLine.appendSwitch('disable-renderer-backgrounding')",
    "app.commandLine.appendSwitch('disable-background-timer-throttling')",
    "app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')",
  ];
  for (const sw of requiredSwitches) {
    assert.ok(topSection.includes(sw), `missing top-level switch before whenReady: ${sw}`);
  }
  assert.match(topSection, /app\s*&&\s*app\.commandLine/);

  // 2. panelWindow 补齐 backgroundThrottling: false
  const createPanelBlock = mainJs.match(/function createPanelWindow\(\)[\s\S]*?panelWindow = win;/);
  assert.ok(createPanelBlock, 'missing createPanelWindow');
  assert.match(createPanelBlock[0], /backgroundThrottling:\s*false/);

  // 3. powerMonitor 完整绑定/解绑 suspend / lock-screen / unlock-screen / resume
  for (const ev of ['suspend', 'lock-screen', 'unlock-screen', 'resume']) {
    assert.ok(mainJs.includes(`powerMonitor.on('${ev}'`), `missing powerMonitor.on('${ev}')`);
    assert.ok(mainJs.includes(`powerMonitor.removeListener('${ev}'`), `missing powerMonitor.removeListener('${ev}')`);
  }

  // 4. screen 完整绑定/解绑 display-added / display-removed / display-metrics-changed
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) {
    assert.ok(mainJs.includes(`screen.on('${ev}'`), `missing screen.on('${ev}')`);
    assert.ok(mainJs.includes(`screen.removeListener('${ev}'`), `missing screen.removeListener('${ev}')`);
  }

  // 5. mainWindow.webContents 监听 render-process-gone 与 unresponsive（且仅在 createMainWindow 内，不污染 createPanelWindow）
  const createMainBlock = mainJs.match(/function createMainWindow\(\)[\s\S]*?mainWindow = win;/);
  assert.ok(createMainBlock, 'missing createMainWindow');
  assert.ok(createMainBlock[0].includes("win.webContents.on('render-process-gone'"));
  assert.ok(createMainBlock[0].includes("win.webContents.on('unresponsive'"));
  assert.equal(createPanelBlock[0].includes('render-process-gone'), false);

  // 6. 严格守住 m5_1.test.js 防回归红线：ready-to-show 与 second-instance 块内严禁出现 setAlwaysOnTop
  const readyBlock = mainJs.match(/win\.once\('ready-to-show',[\s\S]*?\}\);/);
  assert.ok(readyBlock);
  assert.doesNotMatch(readyBlock[0], /setAlwaysOnTop/);
  const secondInstBlock = mainJs.match(/app\.on\('second-instance',[\s\S]*?\}\);/);
  assert.ok(secondInstBlock);
  assert.doesNotMatch(secondInstBlock[0], /setAlwaysOnTop/);

  // 7. startCaptureWatchdog 触发 force-through 必须携带 forcePollResync: true
  const watchdogBlock = mainJs.match(/function startCaptureWatchdog\(\)[\s\S]*?WATCHDOG_INTERVAL_MS\);/);
  assert.ok(watchdogBlock);
  assert.match(
    watchdogBlock[0],
    /if\s*\(decision\.action\s*===\s*'force-through'\)\s*\{\s*applyIgnoreMouseEvents\(true,\s*true,\s*\{[\s\S]*?forcePollResync:\s*true/
  );
});

test('IdleFreeze-2 reassertMainWindowTopmostIfNeeded 按需恢复 Z 序、render-process-gone 节流重载与最小化面板自愈', () => {
  // 1. 已是 topmost 时零调用（零 DWM 开销）
  let setTopCalls = 0;
  let ensureStyleCalls = 0;
  const alreadyTopWin = {
    isDestroyed: () => false,
    isAlwaysOnTop: () => true,
    setAlwaysOnTop: () => {
      setTopCalls += 1;
    },
  };
  assert.equal(
    mainExports.reassertMainWindowTopmostIfNeeded(alreadyTopWin, {
      ensureToolWindowStyle: () => {
        ensureStyleCalls += 1;
      },
    }),
    false
  );
  assert.equal(setTopCalls, 0);
  assert.equal(ensureStyleCalls, 0);

  // 2. 丢失 alwaysOnTop 时仅触发一次 screen-saver 置顶并复核 WS_EX_TOOLWINDOW
  const setTopArgs = [];
  const droppedTopWin = {
    isDestroyed: () => false,
    isAlwaysOnTop: () => false,
    setAlwaysOnTop: (flag, level) => {
      setTopArgs.push([flag, level]);
    },
  };
  assert.equal(
    mainExports.reassertMainWindowTopmostIfNeeded(droppedTopWin, {
      ensureToolWindowStyle: () => {
        ensureStyleCalls += 1;
      },
    }),
    true
  );
  assert.deepEqual(setTopArgs, [[true, 'screen-saver']]);
  assert.equal(ensureStyleCalls, 1);

  // 已销毁窗口安全返回 false
  assert.equal(
    mainExports.reassertMainWindowTopmostIfNeeded({
      isDestroyed: () => true,
      isAlwaysOnTop: () => false,
      setAlwaysOnTop: () => {
        throw new Error('must not call on destroyed window');
      },
    }),
    false
  );

  // 3. render-process-gone 60s 内最多自动重载 2 次防死循环，跨 60s 窗口后恢复允许
  let ts = [];
  const r1 = mainExports.shouldReloadAfterRendererGone(ts, 10000);
  assert.equal(r1.allowed, true);
  ts = r1.nextTimestamps;

  const r2 = mainExports.shouldReloadAfterRendererGone(ts, 20000);
  assert.equal(r2.allowed, true);
  ts = r2.nextTimestamps;

  const r3 = mainExports.shouldReloadAfterRendererGone(ts, 30000);
  assert.equal(r3.allowed, false);
  ts = r3.nextTimestamps;

  const r4 = mainExports.shouldReloadAfterRendererGone(ts, 10000 + mainExports.RENDERER_RECOVERY_WINDOW_MS + 1);
  assert.equal(r4.allowed, true);

  // 4. reconcilePanelOpenState：面板被系统最小化（Win+D）时立即复位 isPanelOpen = false 并触发隐藏
  const hideReasons = [];
  const minimizedState = {
    isPanelOpen: true,
    panelWindow: {
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => true,
      isFocused: () => false,
    },
    hidePanel: (reason) => hideReasons.push(reason),
  };
  assert.equal(mainExports.reconcilePanelOpenState(minimizedState), true);
  assert.equal(minimizedState.isPanelOpen, false);
  assert.deepEqual(hideReasons, ['panel-minimized']);
});

test('IdleFreeze-3 runRendererWatchdogTick 6000ms 孤儿锁自动脱困、活跃拖拽不误断与 lostpointercapture/mouseup 兜底', () => {
  assert.equal(RENDERER_LOCK_STALE_TIMEOUT_MS, 6000);

  const ipcCalls = [];
  const passThrough = new PassThroughController({
    setIgnoreMouseEvents(ignore, opts) {
      ipcCalls.push({ ignore, opts });
    },
  });
  const petTarget = { x: 400, y: 300, hitRadius: 44, kind: 'pet' };
  const mouse = { x: 800, y: 600, inside: true };
  let cancelCount = 0;
  let clearCount = 0;
  const dummyRouter = {
    isPressing: () => true,
    isDragging: () => false,
    cancel: () => {
      cancelCount += 1;
    },
  };

  // 进入 CAPTURE 锁定态（模拟焦点被浏览器语音浮层抢走且漏发 pointerup）
  passThrough.setPressLock(true, mouse, [petTarget]);
  assert.equal(passThrough.getMode(), 'CAPTURE');
  assert.equal(passThrough.isLocked(), true);
  ipcCalls.length = 0;

  // 1. 6000ms 之内不误打断正常按压/长按
  let nowMs = 10000;
  let lockStartedAt = 10000;
  let lastPointerActivityAt = 10000;

  nowMs = 15900; // 5900ms < 6000ms
  assert.equal(
    runRendererWatchdogTick({
      passThrough,
      inputRouter: dummyRouter,
      mouse,
      getActiveHitTargets: () => [petTarget],
      getLastPointerActivityAt: () => lastPointerActivityAt,
      getLockStartedAt: () => lockStartedAt,
      clearAllPointerPresses: () => {
        clearCount += 1;
        passThrough.setPressLock(false);
      },
      now: () => nowMs,
    }),
    'locked'
  );
  assert.equal(passThrough.isLocked(), true);
  assert.equal(cancelCount, 0);
  assert.equal(clearCount, 0);

  // 2. 持续拖动不断刷新 lastPointerActivityAt（即便距离 lockStartedAt 已超过 10s）也绝不误打断
  lastPointerActivityAt = 21000;
  nowMs = 23000; // 距 lockStartedAt=13s，但距 lastPointerActivityAt 仅 2s
  assert.equal(
    runRendererWatchdogTick({
      passThrough,
      inputRouter: dummyRouter,
      mouse,
      getActiveHitTargets: () => [petTarget],
      getLastPointerActivityAt: () => lastPointerActivityAt,
      getLockStartedAt: () => lockStartedAt,
      clearAllPointerPresses: () => {
        clearCount += 1;
        passThrough.setPressLock(false);
      },
      now: () => nowMs,
    }),
    'locked'
  );
  assert.equal(passThrough.isLocked(), true);
  assert.equal(cancelCount, 0);

  // 3. 静默超过 6000ms -> 自动解开孤儿锁、取消 router 并 evaluate 恢复 THROUGH
  nowMs = lastPointerActivityAt + RENDERER_LOCK_STALE_TIMEOUT_MS;
  assert.equal(
    runRendererWatchdogTick({
      passThrough,
      inputRouter: dummyRouter,
      mouse,
      getActiveHitTargets: () => [petTarget],
      getLastPointerActivityAt: () => lastPointerActivityAt,
      getLockStartedAt: () => lockStartedAt,
      clearAllPointerPresses: () => {
        clearCount += 1;
        passThrough.setPressLock(false);
      },
      now: () => nowMs,
    }),
    'unlocked-stale-capture-lock'
  );
  assert.equal(passThrough.isLocked(), false);
  assert.equal(passThrough.getMode(), 'THROUGH');
  assert.equal(cancelCount, 1);
  assert.equal(clearCount, 1);
  assert.ok(ipcCalls.some((c) => c.ignore === true), 'must notify main process to restore THROUGH');

  // 4. 静态验证 src/app.js 已加固 onLostPointerCapture（不因陈旧 buttons !== 0 拒清）并绑定/卸载 window mouseup 兜底
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const lostCaptureBlock = appJs.match(/function onLostPointerCapture\(event\)[\s\S]*?\n    \}/);
  assert.ok(lostCaptureBlock, 'missing onLostPointerCapture');
  assert.doesNotMatch(
    lostCaptureBlock[0],
    /\(buttons\s*&\s*3\)\s*===\s*0/,
    'onLostPointerCapture must not refuse cleanup on stale event.buttons'
  );
  assert.ok(appJs.includes("window.addEventListener('mouseup', onWindowMouseUp)"));
  assert.ok(appJs.includes("window.removeEventListener('mouseup', onWindowMouseUp)"));
});
