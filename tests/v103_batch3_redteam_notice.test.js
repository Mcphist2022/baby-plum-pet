/**
 * v1.0.3 Batch 3 红队 P0/P1/P2 修复 + 极简原版羊皮纸更新公告专项验收测试：
 *   1. P0-2：连续两张 #65 倒隐者满 36 槽淘汰仍完整入账且 _vacuumBatches 零泄漏，重入结清无双记/漏记
 *   2. P1-1 + P2-4：关闭 coin_drop_enabled 或进入退出态时取消 #65 定时器并守卫全部异步补刷回调
 *   3. P1-2：拖拽糖梅期间被红笑脸炸弹命中自动解除拖拽与锁，后续 onPointerMove 不再与 bounce 抢坐标
 *   4. P1-3：切换 panel_size 乐观改写 state 后仍触发 BMFont 缓存失效重绘，并经延迟复检覆盖 setZoomFactor 窗口
 *   5. P2-3：金箱子 openingLock 等待钥匙 IPC 往返期间暂停 ageMs 推进，避免 25s 边缘白扣钥匙
 *   6. P0-1 + v1.0.3 公告：版本号 1.0.3、老存档(1.0.2)延迟 300ms 自动弹出、menu_note_appear/menu_note_hide 双音效、
 *      左上角「本次改动」极简三段文案与 100% BMFont 校验、163 项资产红线守卫
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { EventBus } = require('../src/core/event_bus.js');
const { Storage, createFileAdapter } = require('../src/core/storage.js');
const { IsaacBMFont } = require('../src/core/isaac_bmfont.js');
const { CoinPool, POOL_STORAGE_CAPACITY } = require('../src/engine/coin_pool.js');
const { BombPool } = require('../src/engine/bomb_pool.js');
const { CompanionPool } = require('../src/pet/companion_pool.js');
const { InputRouter } = require('../src/pet/input_router.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const remindersCore = require('../src/core/reminders.js');
const rendererModule = require('../src/engine/renderer.js');
const appModule = require('../src/app.js');
const panelModule = require('../src/panel/panel.js');
const manifest = require('../src/core/isaac_asset_manifest.js');
const mainExports = require('../main.js');

const TEST_WORK_AREA = { x: 0, y: 0, width: 1280, height: 720 };
const TEST_VIEWPORT = { width: 1280, height: 720 };

// ======================== 1. P0-2：连续两张 #65 倒隐者满 36 槽淘汰与重入结清 ========================

test('P0-2a: 连续两张 #65 倒隐者满 36 槽淘汰仍完整入账且 _vacuumBatches 零泄漏', () => {
  let now = 1000;
  const bus = new EventBus();
  const pool = new CoinPool({
    eventBus: bus,
    now: () => now,
    random: () => 0.5,
  });
  assert.equal(POOL_STORAGE_CAPACITY, 36);

  const completed = [];
  const batch1 = pool.nextVacuumBatchId();
  for (let i = 0; i < 26; i += 1) {
    const slot = pool.spawnCoin({
      kind: 'penny',
      originX: 400,
      originY: 300,
      targetX: 200 + (i % 10) * 60,
      targetY: 200 + Math.floor(i / 10) * 60,
      autoVacuum: true,
      vacuumBatchId: batch1,
      workArea: TEST_WORK_AREA,
      viewport: TEST_VIEWPORT,
      timestamp: now,
    });
    assert.ok(slot);
  }

  const start1 = pool.startVacuum({
    batchId: batch1,
    targetX: 400,
    targetY: 300,
    staggerMs: 20,
    durationMs: 200,
    onComplete: (summary) => completed.push(summary),
  });
  assert.equal(start1.started, true);
  assert.equal(start1.count, 26);
  assert.equal(pool.getActiveVacuumBatchCount(), 1);

  // 第二张 #65 立即再抛 26 枚，迫使满 36 槽淘汰 batch1 的 16 枚活跃硬币
  const batch2 = pool.nextVacuumBatchId();
  for (let i = 0; i < 26; i += 1) {
    const slot = pool.spawnCoin({
      kind: 'penny',
      originX: 400,
      originY: 300,
      targetX: 240 + (i % 10) * 55,
      targetY: 240 + Math.floor(i / 10) * 55,
      autoVacuum: true,
      vacuumBatchId: batch2,
      workArea: TEST_WORK_AREA,
      viewport: TEST_VIEWPORT,
      timestamp: now,
    });
    assert.ok(slot);
  }

  const start2 = pool.startVacuum({
    batchId: batch2,
    targetX: 400,
    targetY: 300,
    staggerMs: 20,
    durationMs: 200,
    onComplete: (summary) => completed.push(summary),
  });
  assert.equal(start2.started, true);
  assert.equal(start2.count, 26);

  // 推进帧直到全部硬币吸回完成
  for (let step = 0; step < 120; step += 1) {
    now += 25;
    pool.update(25, { x: 400, y: 300 });
  }

  assert.equal(completed.length, 2, 'both batches must complete and fire onComplete');
  const sum1 = completed.find((s) => s.batchId === batch1);
  const sum2 = completed.find((s) => s.batchId === batch2);
  assert.ok(sum1 && sum2);
  assert.equal(sum1.totalCoins, 26, 'batch1 must credit all 26 coins despite 16 slot evictions');
  assert.equal(sum2.totalCoins, 26, 'batch2 must credit all 26 coins');
  assert.equal(pool.getActiveVacuumBatchCount(), 0, '_vacuumBatches must have zero leak');
  assert.equal(pool._vacuumBatches.size, 0);
});

test('P0-2b: 极端 36 槽全淘汰与 flushVacuumBatch 重入结清均保证全额入账与零泄漏', () => {
  let now = 2000;
  const pool = new CoinPool({ now: () => now, random: () => 0.5 });

  // 场景 1：batch1 的 30 枚在单次 update 前就被 batch2 的 36 枚全部挤掉
  let b1Summary = null;
  const b1 = pool.nextVacuumBatchId();
  for (let i = 0; i < 30; i += 1) {
    pool.spawnCoin({
      kind: 'penny',
      originX: 300,
      originY: 300,
      targetX: 300 + i * 10,
      targetY: 300,
      autoVacuum: true,
      vacuumBatchId: b1,
      workArea: TEST_WORK_AREA,
      viewport: TEST_VIEWPORT,
      timestamp: now,
    });
  }
  pool.startVacuum({
    batchId: b1,
    targetX: 300,
    targetY: 300,
    onComplete: (s) => {
      b1Summary = s;
    },
  });

  const b2 = pool.nextVacuumBatchId();
  for (let i = 0; i < 36; i += 1) {
    pool.spawnCoin({
      kind: 'penny',
      originX: 300,
      originY: 300,
      targetX: 200 + (i % 12) * 30,
      targetY: 200 + Math.floor(i / 12) * 40,
      autoVacuum: true,
      vacuumBatchId: b2,
      workArea: TEST_WORK_AREA,
      viewport: TEST_VIEWPORT,
      timestamp: now,
    });
  }
  assert.ok(b1Summary, 'batch1 must fire onComplete immediately when its 30th slot is evicted');
  assert.equal(b1Summary.totalCoins, 30);
  assert.equal(pool.getActiveVacuumBatchCount(), 0);

  // 场景 2：batch2 尚处于未吸回态（appear/idle），调用 flushVacuumBatch 结清并释放全部 36 槽
  const flushed = pool.flushVacuumBatch(b2, { now });
  assert.equal(flushed.flushed, true);
  assert.equal(flushed.unstartedCoins, 36);
  assert.equal(pool.getAutoVacuumCoinCount(), 0);
  assert.equal(pool.getActiveVacuumBatchCount(), 0);

  // 源码接线核验：app.js 重入 executeReverseHermitFlow 必须先 flushPendingReverseHermitBatches
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /function executeReverseHermitFlow[\s\S]*?flushPendingReverseHermitBatches\(\{\s*creditCoins:\s*true\s*\}\);/);
});

// ======================== 2. P1-1 + P2-4：关闭桌面掉落与退出态守卫 ========================

test('P1-1 + P2-4: 热切关闭 coin_drop_enabled 与退出态取消 #65 定时器并守卫全部异步回调', () => {
  // 1. PetStateMachine 退出态可准确查询 isQuitting()
  const bus = new EventBus();
  const sm = new PetStateMachine({ eventBus: bus, enableSkills: true });
  assert.equal(sm.isQuitting(), false);
  bus.emit('app:quit_request', { timestamp: 1000 });
  assert.equal(sm.isQuitting(), true);
  assert.equal(sm._quitting, true);

  // 2. app.js 接线核验：热切关闭 coin_drop_enabled 自增 coinDropEpoch 并清 activeCardTimers 与 pendingReverseHermitBatches；
  //    但绝不把 !coinDropEnabled 写死在 scheduleCardTimeout / executeReverseHermitFlow 入口，避免关闭桌面掉落时误杀调试台手动卡牌测试
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.match(
    appSrc,
    /if\s*\(prevCoinDrop\s*&&\s*!coinDropEnabled\)\s*\{[\s\S]*?coinDropEpoch\s*\+=\s*1;[\s\S]*?clearActiveCardTimers\(\);[\s\S]*?clearPendingReverseHermitBatches\(\);/
  );
  // isAppQuitting() + coinDropEpoch 纪元号守卫覆盖 scheduleCardTimeout、executeReverseHermitFlow、runCoinBurst、异步 IPC 回调与 startVacuum.onComplete
  assert.match(appSrc, /function isAppQuitting\(\)[\s\S]*?stateMachine\._quitting === true/);
  assert.match(
    appSrc,
    /function scheduleCardTimeout\(delayMs, fn\)\s*\{[\s\S]*?if\s*\(isAppQuitting\(\)\s*\|\|\s*fluteMode\.isSpared\(\)\)\s*return;/
  );
  const scheduleFnMatch = appSrc.match(/function scheduleCardTimeout\(delayMs, fn\)\s*\{[\s\S]*?\n    \}/);
  assert.ok(scheduleFnMatch, 'scheduleCardTimeout must exist in src/app.js');
  assert.equal(
    scheduleFnMatch[0].includes('coinDropEnabled'),
    false,
    'scheduleCardTimeout must not silently kill card timers when coin_drop_enabled is false'
  );
  assert.match(
    appSrc,
    /function executeReverseHermitFlow\(spec = null\)\s*\{[\s\S]*?const flowEpoch = coinDropEpoch;[\s\S]*?const isFlowCancelled = \(\) => isAppQuitting\(\) \|\| fluteMode\.isSpared\(\) \|\| flowEpoch !== coinDropEpoch;/
  );
  assert.match(appSrc, /const runCoinBurst = \(removedItems\) => \{\s*if\s*\(isFlowCancelled\(\)\)\s*return;/);
  assert.match(appSrc, /removeRandomItems\([\s\S]*?\.then\(\(res\) => \{\s*if\s*\(isFlowCancelled\(\)\)\s*return;/);
  assert.match(
    appSrc,
    /startVacuum\(\{[\s\S]*?onComplete:\s*\(summary\) => \{[\s\S]*?if\s*\(isFlowCancelled\(\)\s*\|\|\s*!summary/
  );
});

// ======================== 3. P1-2：拖拽糖梅期间被红笑脸炸弹炸飞解除拖拽 ========================

test('P1-2: 拖拽期间被炸弹命中自动取消拖拽与锁，后续 pointermove 不再触发 onDragMove 与 bounce 抢坐标', () => {
  let now = 500;
  let anchor = { x: 400, y: 300 };
  let dragLock = false;
  let dragMoveCount = 0;
  let clearedPointerPresses = 0;

  const bus = new EventBus();
  const sm = new PetStateMachine({
    eventBus: bus,
    enableSkills: true,
    now: () => now,
    getPetCenter: () => ({ x: anchor.x, y: anchor.y }),
  });
  const router = new InputRouter({
    eventBus: bus,
    now: () => now,
    getAnchor: () => ({ x: anchor.x, y: anchor.y }),
    getDragOrigin: () => ({ x: anchor.x, y: anchor.y }),
    getPetCenter: () => ({ x: anchor.x, y: anchor.y }),
    isInteractionAllowed: () => sm.isPetInteractive(),
    isHit: (x, y) => Math.hypot(x - anchor.x, y - anchor.y) <= 80,
    clampAnchor: (p) => p,
    onDragMove: (pos) => {
      dragMoveCount += 1;
      anchor = { x: pos.x, y: pos.y };
    },
    onDragLockChange: (locked) => {
      dragLock = locked;
    },
  });

  // 1. 按下并拖动糖梅进入 dragging 态
  router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1, timestamp: now });
  now += 20;
  router.handlePointerMove({ x: 430, y: 315, pointerId: 1, timestamp: now });
  assert.equal(router.isDragging(), true);
  assert.equal(dragLock, true);
  assert.equal(sm.getState(), 'dragging');
  const dragMovesBeforeHit = dragMoveCount;
  assert.ok(dragMovesBeforeHit >= 1);

  // 2. 拖拽中被红笑脸炸弹命中：先取消拖拽再切入 bounce
  now += 16;
  const hitRes = appModule.cancelDragBeforeBombKnockback({
    inputRouter: router,
    stateMachine: sm,
    clearAllPointerPresses: () => {
      clearedPointerPresses += 1;
    },
    hitInfo: { bombX: 460, bombY: 315, timestamp: now },
  });
  assert.equal(hitRes.cancelledDrag, true);
  assert.equal(hitRes.knocked, true);
  assert.equal(router.isDragging(), false);
  assert.equal(router.isPressing(), false);
  assert.equal(dragLock, false);
  assert.equal(clearedPointerPresses, 1);
  assert.equal(sm.getState(), 'bounce');

  // 3. 炸飞后鼠标继续移动：严禁再触发 onDragMove 抢写坐标
  now += 16;
  router.handlePointerMove({ x: 520, y: 380, pointerId: 1, timestamp: now });
  now += 16;
  router.handlePointerMove({ x: 600, y: 420, pointerId: 1, timestamp: now });
  assert.equal(dragMoveCount, dragMovesBeforeHit, 'onDragMove must not fire after bomb knockback cancelled drag');
  assert.equal(sm.getState(), 'bounce');
});

// ======================== 4. P1-3：切 panel_size 高 DPI BMFont 缓存失效重绘 ========================

test('P1-3: 点击切换 panel_size 乐观改写 state 后，onStateUpdate 与 60ms 延迟复检均能触发 BMFont 失效重绘', () => {
  let mockDpr = 1.25;
  const invalidatedDprs = [];
  let renderOnlyCount = 0;
  const rafQueue = [];
  const timerQueue = [];
  let nextTimerId = 1;

  const coord = panelModule.createPanelSizeRepaintCoordinator({
    initialSize: 'small',
    getDpr: () => mockDpr,
    onInvalidate: (dpr) => invalidatedDprs.push(dpr),
    onRenderOnly: () => {
      renderOnlyCount += 1;
    },
    scheduleRaf: (fn) => {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    setTimer: (fn, ms) => {
      const id = nextTimerId++;
      timerQueue.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimer: (id) => {
      const entry = timerQueue.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    },
    recheckDelayMs: 60,
  });

  // 1. 用户点击「中」并乐观改写 state.panelSize = 'medium'
  assert.equal(coord.onUserSelectSize('medium'), true);

  // 2. 主进程确认回调到达：即便 prevStateSize 已被渲染层抢先写成 'medium'，也必须无条件触发一次 invalidateBmCacheAndRepaint
  const step = coord.onStateUpdate('medium', 'medium');
  assert.equal(step.repainted, true);
  assert.equal(step.sizeChanged, true);
  assert.equal(invalidatedDprs.length, 1);
  assert.equal(invalidatedDprs[0], 1.25);

  // 3. 模拟 setZoomFactor 在 40ms 后使 window.devicePixelRatio 变为 1.25 * 1.25 = 1.5625
  mockDpr = 1.5625;
  const activeTimers = timerQueue.filter((t) => !t.cleared);
  assert.equal(activeTimers.length, 1);
  assert.equal(activeTimers[0].ms, 60);
  activeTimers[0].fn();

  assert.equal(invalidatedDprs.length, 2, 'delayed 60ms recheck must repaint with settled high-DPI DPR');
  assert.equal(invalidatedDprs[1], 1.5625);

  // 4. 普通无尺寸、无 DPR 变化的状态推送仅走常规 renderState，不反复清缓存
  const steadyStep = coord.onStateUpdate('medium', 'medium');
  assert.equal(steadyStep.repainted, false);
  assert.equal(renderOnlyCount, 1);
  coord.dispose();
});

// ======================== 5. P2-3：金箱子 openingLock 期间暂停 ageMs ========================

test('P2-3: 金箱子 openingLock 等待 spendBasementKey IPC 往返期间暂停 ageMs，绝不在 25s 边缘过期', async () => {
  let now = 1000;
  const pool = new CompanionPool({ now: () => now, random: () => 0.5 });

  const slot = pool.spawn({
    kind: 'chest_golden',
    originX: 420,
    originY: 320,
    targetX: 420,
    targetY: 320,
    skipSideClearance: true,
    workArea: TEST_WORK_AREA,
    viewport: TEST_VIEWPORT,
    timestamp: now,
  });
  assert.ok(slot);

  // 推进至 appear 结束后接近 25s 寿命边缘（剩余 100ms）
  for (let i = 0; i < 40; i += 1) {
    pool.update(33, { x: 200, y: 200 }, { workArea: TEST_WORK_AREA, viewport: TEST_VIEWPORT });
  }
  assert.equal(slot.phase, 'idle');
  slot.ageMs = slot.lifetimeMs - 100;
  const frozenAge = slot.ageMs;

  let resolveKeyIpc = null;
  const keyPromise = new Promise((resolve) => {
    resolveKeyIpc = resolve;
  });

  // 点击金箱子发起异步扣钥匙 IPC
  const interactPromise = pool.interactChestAt(slot.x, slot.y, {
    consumeKey: () => keyPromise,
  });
  assert.equal(slot.openingLock, true);

  // 模拟 IPC 往返耗时 500ms（按单帧 50ms 推进 10 帧，已远超剩余 100ms 寿命）
  for (let i = 0; i < 10; i += 1) {
    pool.update(50, { x: 200, y: 200 }, { workArea: TEST_WORK_AREA, viewport: TEST_VIEWPORT });
  }

  assert.equal(slot.active, true, 'locked golden chest must not expire during key IPC round-trip');
  assert.equal(slot.ageMs, frozenAge, 'ageMs must remain paused while openingLock is true');

  // IPC 成功返回：金箱子正常开启而非白扣钥匙返回 expired
  resolveKeyIpc({ ok: true, keys: 0 });
  const result = await interactPromise;
  assert.equal(slot.openingLock, false);
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'chest_golden');
  assert.equal(result.remainingKeys, 0);
});

// ======================== 6. P0-1 + v1.0.3 极简原版羊皮纸更新公告 ========================

test('P0-1 + v1.0.3 公告: 版本号 1.0.3、老用户(1.0.2)延迟 300ms 触发、双音效、100% BMFont 极简三段文案与 163 项红线', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.3');
  assert.equal(mainExports.RELEASE_NOTICE_VERSION, '1.0.3');
  assert.equal(panelModule.RELEASE_NOTICE_VERSION, '1.0.3');
  assert.equal(panelModule.RELEASE_NOTICE_AUTO_SHOW_DELAY_MS, 300);

  // 1. 163 项资产红线零新增 + menu_note_appear / menu_note_hide 均在现役 manifest 与主进程 UI_SFX_SLOTS 中
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 95);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);
  const manifestSlots = new Set(manifest.SFX_ASSET_MAPPINGS.map((f) => f.slot));
  assert.ok(manifestSlots.has('menu_note_appear'));
  assert.ok(manifestSlots.has('menu_note_hide'));
  assert.ok(manifest.ALL_ACTIVE_FILES.includes('ui_theme/main_menu/sfx/menu_note_appear.wav'));
  assert.ok(manifest.ALL_ACTIVE_FILES.includes('ui_theme/main_menu/sfx/menu_note_hide.wav'));
  // moms_random_pill 继续闲置（仅保留在现役 163 manifest 中，不被运行时触发）
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.equal(appSrc.includes('moms_random_pill'), false);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(mainSrc, /UI_SFX_SLOTS[\s\S]*?'menu_note_appear'[\s\S]*?'menu_note_hide'/);

  // 2. 老用户 v1.0.2 升级至 v1.0.3 的独立临时目录端到端判定与落盘
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-v103-notice-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'config.json'),
      JSON.stringify({ schema_version: 1, lastSeenReleaseNoticeVersion: '1.0.2', panel_size: 'medium' }, null, 2),
      'utf8'
    );
    const storage = new Storage({ adapter: createFileAdapter(fs, path, tmpDir) });
    const cfg = mainExports.sanitizeBusinessConfig(storage.load());
    assert.equal(cfg.lastSeenReleaseNoticeVersion, '1.0.2');

    const ctrl = panelModule.createReleaseNoticeController({ targetVersion: '1.0.3' });
    const hiddenSnap = mainExports.buildReleaseNoticeSnapshot(cfg, { appVersion: '1.0.3', panelOpened: false });
    assert.equal(ctrl.shouldScheduleAutoShow(hiddenSnap), false);

    const openSnap = mainExports.buildReleaseNoticeSnapshot(cfg, { appVersion: '1.0.3', panelOpened: true });
    assert.equal(openSnap.shouldAutoShow, true);
    assert.equal(ctrl.shouldScheduleAutoShow(openSnap), true);

    const opened = ctrl.syncFromState(openSnap);
    assert.equal(opened.visible, true);
    assert.equal(opened.justOpened, true);

    const dismissed = ctrl.dismiss();
    assert.equal(dismissed.shouldPersist, true);
    assert.equal(dismissed.version, '1.0.3');

    const persisted = mainExports.handleMarkReleaseNoticeSeenInMain(
      { version: dismissed.version },
      { configDir: tmpDir, appVersion: '1.0.3', panelOpened: true }
    );
    assert.equal(persisted.ok, true);
    assert.equal(persisted.lastSeenReleaseNoticeVersion, '1.0.3');
    assert.equal(persisted.releaseNotice.shouldAutoShow, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. 极简三段文案 + 100% BMFont 校验（零现代字体文本节点、零旧版居中标语）
  const html = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');

  const overlayMatch = html.match(/<section[\s\S]*?id="release-notice-overlay"[\s\S]*?<\/section>/);
  assert.ok(overlayMatch);
  const overlayHtml = overlayMatch[0];

  // 移除全部 HTML 标签后不得残留任何非空白纯文本节点（确保 100% 文本经由 BMFont canvas 绘制）
  const rawTextOutsideTags = overlayHtml.replace(/<[^>]+>/g, '').trim();
  assert.equal(rawTextOutsideTags, '', 'release notice must render 100% text via IsaacBMFont canvases');
  assert.equal(overlayHtml.includes('已出现在桌面'), false, 'old v1.0.2 hero copy must be completely removed');

  const expectedLines = [
    '糖梅宝宝v1.0.3公告',
    '点击任意处关闭',
    '本次改动',
    '1、更改了一些卡牌和药丸的特效。',
    '如倒隐者重做、恶魔/皇后特效、分色光柱、受伤血迹',
    '2、修复了一些已知的bug。',
    '如音频首声丢失、横幅穿模、苍蝇遮挡、音效双播',
    '3、根据收到的反馈做了一些调整。',
    '如面板缩放、挂机必掉稀有、箱子物理、身旁防遮挡',
    '老用户请在设置点「补全素材」更新18项原版素材',
  ];
  let lastPos = -1;
  for (const line of expectedLines) {
    const pos = overlayHtml.indexOf(`data-bm-static="${line}"`);
    assert.ok(pos > lastPos, `missing or out-of-order BMFont line: ${line}`);
    lastPos = pos;
  }

  // 3b. 标题左上角 + 副标题「本次改动」分割线下方居中布局校验
  const ruleIdx = overlayHtml.indexOf('class="pencil-rule release-notice-rule"');
  const subtitleIdx = overlayHtml.indexOf('class="release-notice-subtitle"');
  assert.ok(ruleIdx > 0 && subtitleIdx > ruleIdx, '居中副标题「本次改动」必须位于顶部分割线下方');
  assert.match(css, /\.release-notice-subtitle\s*\{[\s\S]*?justify-content:\s*center;/);

  // 4. BMFont 像素宽度守卫：所有行在 392px 羊皮纸内框（<= 360px）均不溢出，且顶行标题 + 关闭提示不重叠
  const bm = new IsaacBMFont();
  const titleMetrics = bm.measureText('糖梅宝宝v1.0.3公告', { scale: 0.88, jitter: 'handwritten' });
  const closeHintMetrics = bm.measureText('点击任意处关闭', { scale: 0.42, jitter: 'subtle' });
  assert.ok(
    titleMetrics.width + closeHintMetrics.width + 8 <= 360,
    `notice header title (${titleMetrics.width}) + close hint (${closeHintMetrics.width}) must fit side-by-side within 360px`
  );
  const scaleMap = [
    ['糖梅宝宝v1.0.3公告', 0.88],
    ['点击任意处关闭', 0.42],
    ['本次改动', 0.72],
    ['1、更改了一些卡牌和药丸的特效。', 0.6],
    ['如倒隐者重做、恶魔/皇后特效、分色光柱、受伤血迹', 0.46],
    ['2、修复了一些已知的bug。', 0.6],
    ['如音频首声丢失、横幅穿模、苍蝇遮挡、音效双播', 0.46],
    ['3、根据收到的反馈做了一些调整。', 0.6],
    ['如面板缩放、挂机必掉稀有、箱子物理、身旁防遮挡', 0.46],
    ['老用户请在设置点「补全素材」更新18项原版素材', 0.44],
  ];
  for (const [text, scale] of scaleMap) {
    const metrics = bm.measureText(text, { scale, jitter: 'subtle' });
    assert.ok(metrics.width <= 360, `BMFont line "${text}" at scale ${scale} overflowed 360px: ${metrics.width}`);
  }

  // 5. 延迟 300ms 弹出 + 双音效 + 展卷/收起过渡 CSS 校验
  assert.match(panelJs, /RELEASE_NOTICE_AUTO_SHOW_DELAY_MS\s*=\s*300/);
  assert.match(panelJs, /playUiSfx\('menu_note_appear'\)/);
  assert.match(panelJs, /playUiSfx\('menu_note_hide'\)/);
  assert.match(
    panelJs,
    /function syncReleaseNoticeFromState\([\s\S]*?window\.setTimeout\([\s\S]*?applyReleaseNoticeVisibility\(true\);[\s\S]*?playReleaseNoticeAppearSfx\(\);[\s\S]*?RELEASE_NOTICE_AUTO_SHOW_DELAY_MS/
  );
  assert.match(css, /\.release-notice-overlay\.is-visible\s*\{[\s\S]*?opacity:\s*1;/);
  assert.match(css, /\.release-notice-overlay\.is-leaving\s*\{[\s\S]*?opacity:\s*0;/);
  assert.match(css, /\.release-notice-sheet\s*\{[\s\S]*?width:\s*392px;[\s\S]*?transition:/);
});

// ======================== 7. Batch 3-补：设置页合并单开关 + 面板尺寸原位循环切换 + 去橙框 + 防挤裁 ========================

test('Batch 3-补 改动2: 开机自启动与启动溜溜笛合并联动（含老配置兼容与开发态零写注册表）、面板尺寸单格循环切换与去橙框防挤裁', () => {
  // 1. 合并开关：setAutoStartInMain 同步更新 autoStart 与 startupFluteEnabled，通知渲染进程，且开发态零写注册表
  const savedPatches = [];
  const contextActions = [];
  let devLoginCalls = 0;
  const fakeDevApp = {
    isPackaged: false,
    setLoginItemSettings() {
      devLoginCalls += 1;
      throw new Error('dev mode must never touch Windows login item registry');
    },
  };

  const offRes = mainExports.setAutoStartInMain(false, {
    app: fakeDevApp,
    platform: 'win32',
    saveConfigPatch: (p) => savedPatches.push(p),
    rebuildTray: () => {},
    pushPanel: () => {},
    sendContextAction: (action, val) => contextActions.push({ action, val }),
  });
  assert.equal(offRes.appliedToOs, false);
  assert.equal(offRes.reason, 'dev_mode');
  assert.equal(devLoginCalls, 0);
  assert.deepEqual(savedPatches[0], { autoStart: false, startupFluteEnabled: false });
  assert.deepEqual(contextActions[0], { action: 'reminder:startupFluteEnabled', val: false });

  const onRes = mainExports.setAutoStartInMain(true, {
    app: fakeDevApp,
    platform: 'win32',
    saveConfigPatch: (p) => savedPatches.push(p),
    rebuildTray: () => {},
    pushPanel: () => {},
    sendContextAction: (action, val) => contextActions.push({ action, val }),
  });
  assert.equal(onRes.appliedToOs, false);
  assert.equal(devLoginCalls, 0);
  assert.deepEqual(savedPatches[1], { autoStart: true, startupFluteEnabled: true });
  assert.deepEqual(contextActions[1], { action: 'reminder:startupFluteEnabled', val: true });

  // 2. 老 config.json 向后兼容：无论旧配置字段错位或缺省均安全对齐零报错
  const legacyMismatchOff = mainExports.sanitizeBusinessConfig({ autoStart: false, startupFluteEnabled: true });
  assert.equal(legacyMismatchOff.autoStart, false);
  assert.equal(legacyMismatchOff.startupFluteEnabled, false);
  const legacyMismatchOn = mainExports.sanitizeBusinessConfig({ autoStart: true, startupFluteEnabled: false });
  assert.equal(legacyMismatchOn.autoStart, true);
  assert.equal(legacyMismatchOn.startupFluteEnabled, true);
  const legacyMissingBoth = mainExports.sanitizeBusinessConfig({ muted: false });
  assert.equal(legacyMissingBoth.autoStart, true);
  assert.equal(legacyMissingBoth.startupFluteEnabled, true);

  // 3. shouldPlayStartupFlute 支持合并后的 autoStart 字段并严守静音/饶恕/环境变量跳过规则
  assert.equal(remindersCore.shouldPlayStartupFlute({ autoStart: true, muted: false, isSpared: false }), true);
  assert.equal(remindersCore.shouldPlayStartupFlute({ autoStart: false, muted: false, isSpared: false }), false);
  assert.equal(remindersCore.shouldPlayStartupFlute({ autoStart: true, muted: true, isSpared: false }), false);
  assert.equal(remindersCore.shouldPlayStartupFlute({ autoStart: true, muted: false, isSpared: true }), false);
  assert.equal(remindersCore.shouldPlayStartupFlute({ autoStart: true, disableStartupSfx: true }), false);

  // 4. 面板尺寸循环切换：小 → 中 → 大 → 小
  assert.equal(panelModule.cyclePanelSize('small'), 'medium');
  assert.equal(panelModule.cyclePanelSize('medium'), 'large');
  assert.equal(panelModule.cyclePanelSize('large'), 'small');
  assert.equal(panelModule.cyclePanelSize('invalid'), 'medium');

  // 5. 设置页 DOM 结构、双列 4 行严格排布、零独立面板尺寸行、零独立启动溜溜笛开关、防挤裁底栏与零橙色焦点框
  const html = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const settingsPane = html.match(/<section id="tab-settings"[\s\S]*?<\/section>/)[0];

  assert.equal(settingsPane.includes('setting-panel-size-row'), false);
  assert.equal(settingsPane.includes('panel-size-segment'), false);
  assert.equal(settingsPane.includes('toggle-startup-flute'), false);
  assert.equal(settingsPane.includes('启动溜溜笛'), false);

  const orderedGridIds = [
    'toggle-mute',
    'toggle-autostart',
    'toggle-tears',
    'toggle-coin-drop',
    'btn-panel-size-cycle',
    'toggle-hourly-chime',
    'toggle-sedentary-reminder',
    'toggle-hud',
  ];
  let prevIdx = -1;
  for (const id of orderedGridIds) {
    const idx = settingsPane.indexOf(`id="${id}"`);
    assert.ok(idx > prevIdx, `settings grid item #${id} missing or out of order`);
    prevIdx = idx;
  }
  assert.ok(settingsPane.includes('id="debug-unlock-hint"'));
  assert.ok(settingsPane.includes('data-bm-static="F9 调试 · Esc 关闭"'));

  // 彻底去除橙色焦点框：开关按钮、面板尺寸循环按钮、裸纸按钮、版本号彩蛋按钮、更新公告入口按钮均禁止 focus 边框
  assert.match(
    css,
    /\.bare-toggle:focus,\s*\.bare-toggle:focus-visible,\s*\.panel-size-cycle-btn:focus,\s*\.panel-size-cycle-btn:focus-visible\s*\{[\s\S]*?outline:\s*none;[\s\S]*?box-shadow:\s*none;/
  );
  assert.match(css, /\.paper-action:focus,\s*\.paper-action:focus-visible\s*\{[\s\S]*?outline:\s*none;[\s\S]*?box-shadow:\s*none;/);
  assert.match(css, /\.version-easter-btn:focus,\s*\.version-easter-btn:focus-visible\s*\{[\s\S]*?outline:\s*none;[\s\S]*?box-shadow:\s*none;/);
  assert.match(
    css,
    /\.release-notice-entry-btn:focus,\s*\.release-notice-entry-btn:focus-visible\s*\{[\s\S]*?outline:\s*none;[\s\S]*?box-shadow:\s*none;/
  );
});

// ======================== 8. Batch 3-补：隐藏调试台测试环境修复 ========================

test('Batch 3-补 改动3: 静音与关闭桌面掉落环境下调试台手动刷炸弹/卡牌不被误杀，且渲染拦截状态可靠回推', () => {
  // 1. 调试台手动刷出的红笑脸炸弹（ignoreMuteGuard: true）在静音态（guardBlocked: true, hardGuardBlocked: false）次帧不被销毁；
  //    自然掉落炸弹（ignoreMuteGuard: false）仍遵守静音立即静默销毁；硬守卫（全屏/饶恕/隐藏）仍销毁全部炸弹
  let now = 1000;
  const pool = new BombPool({ now: () => now, random: () => 0.5 });

  const devBomb = pool.spawnBomb({
    originX: 400,
    originY: 300,
    workArea: TEST_WORK_AREA,
    viewport: TEST_VIEWPORT,
    guardBlocked: false,
    ignoreMuteGuard: true,
    assetsAvailable: true,
    timestamp: now,
  });
  assert.ok(devBomb);
  assert.equal(pool.getActiveBombCount(), 1);

  // 静音态推进帧（guardBlocked: true, hardGuardBlocked: false）：调试炸弹保持存活并继续推进引信
  now += 50;
  pool.update(
    50,
    {
      cursorPos: { x: 450, y: 300 },
      workArea: TEST_WORK_AREA,
      viewport: TEST_VIEWPORT,
      guardBlocked: true,
      hardGuardBlocked: false,
    },
    now
  );
  assert.equal(pool.getActiveBombCount(), 1, 'debug bomb must survive muted frame update');
  assert.ok(devBomb.elapsedMs > 0);

  // 全屏/饶恕等硬守卫（hardGuardBlocked: true）：无条件销毁全部炸弹
  now += 50;
  pool.update(
    50,
    {
      cursorPos: { x: 450, y: 300 },
      workArea: TEST_WORK_AREA,
      viewport: TEST_VIEWPORT,
      guardBlocked: true,
      hardGuardBlocked: true,
    },
    now
  );
  assert.equal(pool.getActiveBombCount(), 0, 'hard guard must cancel even debug bombs');

  // 自然掉落炸弹在静音态（guardBlocked: true, hardGuardBlocked: false）立即销毁
  const naturalBomb = pool.spawnBomb({
    originX: 400,
    originY: 300,
    workArea: TEST_WORK_AREA,
    viewport: TEST_VIEWPORT,
    guardBlocked: false,
    ignoreMuteGuard: false,
    assetsAvailable: true,
    timestamp: now,
  });
  assert.ok(naturalBomb);
  now += 50;
  pool.update(
    50,
    {
      cursorPos: { x: 450, y: 300 },
      workArea: TEST_WORK_AREA,
      viewport: TEST_VIEWPORT,
      guardBlocked: true,
      hardGuardBlocked: false,
    },
    now
  );
  assert.equal(pool.getActiveBombCount(), 0, 'natural bomb must still be cancelled when muted');

  // 2. 渲染进程拦截回推至调试台状态栏（reason: 'dev_blocked'）
  const sent = [];
  const fakePanelWin = {
    isDestroyed: () => false,
    webContents: {
      send: (ch, payload) => sent.push({ ch, payload }),
    },
  };
  const outcome = mainExports.notifyDebugConsoleDevOutcome(
    { ok: false, accelerator: 'debug_console', reason: 'fullscreen_paused' },
    { panelWindow: fakePanelWin }
  );
  assert.ok(outcome);
  assert.equal(outcome.reason, 'dev_blocked');
  assert.match(outcome.progressText, /全屏暂停/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ch, mainExports.CHANNELS.DEBUG_CONSOLE_STATUS);
});

// ======================== 9. Batch 3-补：22 张逆位塔罗解锁羊皮纸动态宽高清框 ========================

test('Batch 3-补 改动4: 「正位图鉴集齐！逆位塔罗已解锁」羊皮纸背景动态撑宽/合理换行，严格包裹像素文字不溢出', () => {
  const unlockText = '正位图鉴集齐！逆位塔罗已解锁';
  const bm = new IsaacBMFont();

  // 1. 常规桌面宽度（1280×720）+ 默认 IsaacBMFont：背景宽度突破旧 180px 硬顶并严格大于 文字宽 + 左右内边距
  const layoutDefault = rendererModule.computeReminderHintTextLayout(unlockText, bm, {
    viewport: TEST_VIEWPORT,
    workArea: TEST_WORK_AREA,
  });
  assert.equal(layoutDefault.lines.length, 1);
  assert.ok(
    layoutDefault.boxW > 180,
    `unlock parchment boxW (${layoutDefault.boxW}) must expand beyond legacy 180px cap`
  );
  assert.ok(
    layoutDefault.boxW >= layoutDefault.maxLineW + layoutDefault.padX * 2,
    `boxW (${layoutDefault.boxW}) must enclose text width (${layoutDefault.maxLineW}) + 2*padX (${layoutDefault.padX * 2})`
  );
  assert.ok(
    layoutDefault.boxH >= layoutDefault.totalTextH + layoutDefault.padY * 2,
    `boxH (${layoutDefault.boxH}) must enclose text height (${layoutDefault.totalTextH}) + 2*padY (${layoutDefault.padY * 2})`
  );

  // 2. 模拟原版 .fnt 宽字形（每汉字 22px @ scale=1 -> 14 字 @ 0.78 ≈ 241px）：动态撑开至 269px 绝不超框
  const wideBmMock = {
    measureText(str, opts = {}) {
      const s = opts.scale || 1;
      const chars = Array.from(String(str));
      const w = chars.reduce((acc, ch) => acc + (ch.codePointAt(0) < 128 ? 12 * s : 22 * s), 0);
      const h = 24 * s;
      return { width: w, height: h, lineHeight: h, minX: 0, maxX: w, minY: 0, maxY: h };
    },
  };
  const layoutWide = rendererModule.computeReminderHintTextLayout(unlockText, wideBmMock, {
    viewport: TEST_VIEWPORT,
    workArea: TEST_WORK_AREA,
  });
  assert.equal(layoutWide.lines.length, 1);
  assert.ok(layoutWide.boxW >= layoutWide.maxLineW + layoutWide.padX * 2);
  assert.ok(layoutWide.boxW >= 268, `wide CJK glyph boxW (${layoutWide.boxW}) must fully enclose ~241px text + 28px padding`);
  assert.ok(layoutWide.boxH >= layoutWide.totalTextH + layoutWide.padY * 2);

  // 3. 窄屏安全宽（workArea.width = 210）：自动在「！」处优雅拆成 2 行并同步加高，每行与总高均严格不溢出
  const narrowWorkArea = { x: 0, y: 0, width: 210, height: 480 };
  const layoutNarrow = rendererModule.computeReminderHintTextLayout(unlockText, wideBmMock, {
    viewport: { width: 210, height: 480 },
    workArea: narrowWorkArea,
  });
  assert.equal(layoutNarrow.lines.length, 2);
  assert.deepEqual(layoutNarrow.lines, ['正位图鉴集齐！', '逆位塔罗已解锁']);
  assert.ok(layoutNarrow.boxW <= narrowWorkArea.width - 16);
  assert.ok(layoutNarrow.boxW >= layoutNarrow.maxLineW + layoutNarrow.padX * 2);
  assert.ok(layoutNarrow.boxH > layoutWide.boxH, 'wrapped 2-line parchment must grow taller');
  assert.ok(layoutNarrow.boxH >= layoutNarrow.totalTextH + layoutNarrow.padY * 2);

  // 4. 配合 computeReminderHintRect 保留 workArea 四边夹紧与顶边不足自动翻底避让
  const clampedTop = rendererModule.computeReminderHintRect(
    { x: 30, y: 40, hitRadius: 40, scale: 2 },
    layoutWide.boxW,
    layoutWide.boxH,
    TEST_VIEWPORT,
    TEST_WORK_AREA
  );
  assert.equal(clampedTop.placement, 'bottom', 'when top space is insufficient, parchment must flip below pet');
  assert.ok(clampedTop.x >= 8 && clampedTop.x + clampedTop.width <= TEST_WORK_AREA.width - 8);
  assert.ok(clampedTop.y >= 8 && clampedTop.y + clampedTop.height <= TEST_WORK_AREA.height - 8);
});
