'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { EventBus } = require('../src/core/event_bus.js');
const {
  InputRouter,
  DEFAULT_GESTURE_CONFIG,
  normalizeGestureConfig,
  computeFlickVelocity,
} = require('../src/pet/input_router.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { DebugHud } = require('../src/engine/debug_hud.js');
const { PassThroughController, clampAnchor } = require('../src/app.js');

const SKILLS_JSON = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'data', 'skills.json'), 'utf8')
);

/**
 * 确定性虚拟时钟与定时器，避免单测受真实时间抖动影响。
 */
function createFakeScheduler(startMs = 1000) {
  let nowMs = startMs;
  let nextId = 1;
  /** @type {Map<number, { fn: Function, runAt: number }>} */
  const timers = new Map();

  return {
    now: () => nowMs,
    setTimer(fn, delay) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { fn, runAt: nowMs + Math.max(0, delay) });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = nowMs + ms;
      while (true) {
        let earliestId = null;
        let earliest = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.runAt <= target && (!earliest || entry.runAt < earliest.runAt)) {
            earliest = entry;
            earliestId = id;
          }
        }
        if (!earliest) break;
        timers.delete(earliestId);
        nowMs = earliest.runAt;
        earliest.fn();
      }
      nowMs = target;
    },
    pendingCount: () => timers.size,
  };
}

function createHarness(overrides = {}) {
  const bus = new EventBus();
  const scheduler = createFakeScheduler(1000);
  const events = [];
  const ipcCalls = [];
  let anchor = { x: 400, y: 300 };

  const bridge = {
    setIgnoreMouseEvents(ignore, options) {
      ipcCalls.push({ ignore, options });
    },
  };
  const passThrough = new PassThroughController(bridge);
  const stateMachine = new PetStateMachine({ eventBus: bus, now: scheduler.now });
  const hud = new DebugHud({ eventBus: bus, initialVisible: true, maxLogs: 6 });

  const tracked = [
    'pet:drag_start',
    'pet:drag_end',
    'pet:flick',
    'pet:long_press',
    'pet:single_click',
    'pet:double_click',
    'pet:triple_click',
    'pet:state_change',
  ];
  for (const name of tracked) {
    bus.on(name, (payload) => events.push({ name, payload }));
  }

  const router = new InputRouter({
    eventBus: bus,
    gestureConfig: overrides.gestureConfig || SKILLS_JSON.gesture,
    getAnchor: () => ({ x: anchor.x, y: anchor.y }),
    isHit: overrides.isHit || ((x, y) => Math.hypot(x - anchor.x, y - anchor.y) <= 28),
    clampAnchor: (pos) => clampAnchor(pos, 800, 600, 38),
    onDragMove: (pos) => {
      anchor = { x: pos.x, y: pos.y };
    },
    onDragLockChange: (locked) => {
      passThrough.setDragLock(locked);
    },
    now: scheduler.now,
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
  });

  return {
    bus,
    scheduler,
    events,
    ipcCalls,
    passThrough,
    stateMachine,
    hud,
    router,
    getAnchor: () => anchor,
  };
}

test('normalizeGestureConfig 读取 data/skills.json 并在字段缺失或非法时安全兜底', () => {
  const fromFile = normalizeGestureConfig(SKILLS_JSON.gesture);
  assert.equal(fromFile.drag_threshold_px, 5);
  assert.equal(fromFile.long_press_ms, 500);
  assert.equal(fromFile.multi_click_window_ms, 350);
  assert.equal(fromFile.flick_window_ms, 100);
  assert.equal(fromFile.flick_speed_threshold_px_s, 900);

  const fallback = normalizeGestureConfig({ drag_threshold_px: -1, long_press_ms: 'bad', flick_window_ms: 0 });
  assert.deepEqual(fallback, DEFAULT_GESTURE_CONFIG);
});

test('单击：位移 <= 5px 且 350ms 窗口内恰好 1 次点击触发 pet:single_click', () => {
  const h = createHarness();

  assert.equal(h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 }), true);
  h.scheduler.advance(60);
  h.router.handlePointerMove({ x: 403, y: 304, pointerId: 1, buttons: 1 }); // 位移 5px <= 5px
  h.router.handlePointerUp({ x: 403, y: 304, button: 0, pointerId: 1 });

  // 窗口未满不提前触发
  h.scheduler.advance(340);
  assert.equal(h.events.length, 0);

  h.scheduler.advance(15);
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].name, 'pet:single_click');
  assert.deepEqual({ x: h.events[0].payload.x, y: h.events[0].payload.y }, { x: 400, y: 300 });
  assert.equal(h.scheduler.pendingCount(), 0);
});

test('三连击：350ms 窗口内第 3 次点击立即广播 pet:triple_click 且吞掉单击；2 次点击到期触发 pet:double_click', () => {
  const h = createHarness();

  for (let i = 0; i < 3; i += 1) {
    h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
    h.scheduler.advance(40);
    h.router.handlePointerUp({ x: 400, y: 300, button: 0, pointerId: 1 });
    if (i < 2) h.scheduler.advance(100);
  }

  // 第 3 次松手瞬间立刻触发，无需再等 350ms
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].name, 'pet:triple_click');
  assert.equal(h.events[0].payload.clickCount, 3);

  // 继续推进时间，确认无多余 single_click / double_click
  h.scheduler.advance(500);
  assert.equal(h.events.length, 1);

  // 仅点击 2 次后等待窗口到期：触发 pet:double_click（用于唤出/收起小羊皮纸，不触发单击或三连击）
  for (let i = 0; i < 2; i += 1) {
    h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
    h.scheduler.advance(30);
    h.router.handlePointerUp({ x: 400, y: 300, button: 0, pointerId: 1 });
    if (i === 0) h.scheduler.advance(100);
  }
  h.scheduler.advance(400);
  assert.equal(h.events.length, 2);
  assert.equal(h.events[1].name, 'pet:double_click');
  assert.equal(h.events[1].payload.clickCount, 2);
});

test('长按：位移 <= 5px 按满 500ms 广播 pet:long_press，松手绝不误触单击或拖拽', () => {
  const h = createHarness();

  h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
  h.scheduler.advance(250);
  h.router.handlePointerMove({ x: 402, y: 302, pointerId: 1, buttons: 1 });
  h.scheduler.advance(250);

  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].name, 'pet:long_press');
  assert.ok(h.events[0].payload.durationMs >= 500);
  // 长按触发瞬间手指尚未抬起，必须保持 CAPTURE 锁直到 pointerup，严禁提前恢复 THROUGH 漏点击到底层窗口
  assert.equal(h.passThrough.isDragLocked(), true);
  assert.equal(
    h.passThrough.evaluate({ x: 100, y: 100, inside: true }, { x: 400, y: 300, hitRadius: 28 }),
    'CAPTURE'
  );

  // 触发长按后继续移动再松手，不得转成拖拽或误触单击，且松手后立刻释放穿透锁
  h.router.handlePointerMove({ x: 460, y: 300, pointerId: 1, buttons: 1 });
  h.router.handlePointerUp({ x: 460, y: 300, button: 0, pointerId: 1 });
  h.scheduler.advance(500);

  assert.equal(h.events.length, 1);
  assert.equal(h.stateMachine.getState(), 'idle');
  assert.equal(h.passThrough.isDragLocked(), false);
  assert.equal(
    h.passThrough.evaluate({ x: 100, y: 100, inside: true }, { x: 400, y: 300, hitRadius: 28 }),
    'THROUGH'
  );
});

test('慢速拖拽：位移 > 5px 立即打断长按与待定单击，夹紧四边且松手不误触单击/甩飞', () => {
  const h = createHarness();

  // 先制造一次待定单击，再立刻开始拖拽：拖拽必须吞掉前序待定单击
  h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
  h.scheduler.advance(30);
  h.router.handlePointerUp({ x: 400, y: 300, button: 0, pointerId: 1 });
  h.scheduler.advance(80);

  h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 2 });
  h.scheduler.advance(50);
  h.router.handlePointerMove({ x: 410, y: 300, pointerId: 2, buttons: 1 }); // 位移 10px > 5px

  assert.equal(h.router.isDragging(), true);
  assert.equal(h.stateMachine.getState(), 'dragging');
  assert.equal(h.passThrough.isDragLocked(), true);
  assert.equal(h.passThrough.getMode(), 'CAPTURE');

  // 拖拽中即使光标单帧甩出碰撞圈，穿透控制器仍锁定 CAPTURE 防止断拖
  assert.equal(h.passThrough.evaluate({ x: 750, y: 550, inside: true }, { x: 410, y: 300, hitRadius: 28 }), 'CAPTURE');

  // 拖向屏幕右下角外侧：锚点必须被夹紧在 [38, 762] x [38, 562]
  h.scheduler.advance(300);
  h.router.handlePointerMove({ x: 999, y: 999, pointerId: 2, buttons: 1 });
  assert.deepEqual(h.getAnchor(), { x: 762, y: 562 });

  // 停稳 80ms 后松手（慢放，不触发甩飞、不触发长按、不触发单击）
  h.scheduler.advance(80);
  h.router.handlePointerUp({ x: 999, y: 999, button: 0, pointerId: 2 });
  h.scheduler.advance(600);

  const gestureNames = h.events.filter((e) => e.name !== 'pet:state_change').map((e) => e.name);
  const transitions = h.events
    .filter((e) => e.name === 'pet:state_change')
    .map((e) => `${e.payload.from}->${e.payload.to}`);
  assert.deepEqual(gestureNames, ['pet:drag_start', 'pet:drag_end']);
  assert.deepEqual(transitions, ['idle->dragging', 'dragging->idle']);
  assert.equal(h.stateMachine.getState(), 'idle');
  assert.equal(h.passThrough.isDragLocked(), false);
});

test('快速甩飞：100ms 窗口速率超过阈值，严格按 pet:drag_end → pet:flick 顺序广播且携带速度向量', () => {
  const h = createHarness();

  h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
  h.scheduler.advance(20);
  h.router.handlePointerMove({ x: 420, y: 300, pointerId: 1, buttons: 1 });
  h.scheduler.advance(20);
  h.router.handlePointerMove({ x: 470, y: 280, pointerId: 1, buttons: 1 });
  h.scheduler.advance(20);
  h.router.handlePointerMove({ x: 540, y: 250, pointerId: 1, buttons: 1 });
  h.scheduler.advance(20);
  h.router.handlePointerUp({ x: 600, y: 220, button: 0, pointerId: 1 });
  h.scheduler.advance(400);

  const gestureEvents = h.events.filter((e) => e.name !== 'pet:state_change');
  assert.deepEqual(
    gestureEvents.map((e) => e.name),
    ['pet:drag_start', 'pet:drag_end', 'pet:flick']
  );

  const flick = gestureEvents[2].payload;
  assert.ok(flick.speed >= SKILLS_JSON.gesture.flick_speed_threshold_px_s);
  assert.ok(flick.vx > 0);
  assert.ok(flick.vy < 0);
  assert.equal(Math.round(Math.hypot(flick.vx, flick.vy)), Math.round(flick.speed));
});

test('computeFlickVelocity 仅取 100ms 窗口且在松手前停稳 >= 50ms 时速度归零', () => {
  const fast = computeFlickVelocity(
    [
      { x: 0, y: 0, t: 0 },
      { x: 50, y: 0, t: 900 }, // 窗口外，应被忽略
      { x: 100, y: 100, t: 1020 },
      { x: 220, y: 100, t: 1100 },
    ],
    1100,
    100
  );
  assert.ok(Math.abs(fast.vx - 1500) < 1e-6);
  assert.equal(fast.vy, 0);
  assert.ok(Math.abs(fast.speed - 1500) < 1e-6);

  const stoppedBeforeRelease = computeFlickVelocity(
    [
      { x: 100, y: 100, t: 1000 },
      { x: 260, y: 100, t: 1030 },
      { x: 260, y: 100, t: 1060 },
      { x: 260, y: 100, t: 1090 },
    ],
    1090,
    100
  );
  assert.equal(stoppedBeforeRelease.speed, 0);
});

test('右键隔离：右键按下 / 抬起完全不触发任何左键手势，也不干扰进行中的拖拽', () => {
  const h = createHarness();

  assert.equal(h.router.handlePointerDown({ x: 400, y: 300, button: 2, pointerId: 9 }), false);
  h.scheduler.advance(600);
  h.router.handlePointerUp({ x: 400, y: 300, button: 2, pointerId: 9 });
  h.scheduler.advance(400);
  assert.equal(h.events.length, 0);

  // 拖拽中途收到右键抬起不会提前中断拖拽
  h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
  h.router.handlePointerMove({ x: 430, y: 300, pointerId: 1, buttons: 1 });
  h.router.handlePointerUp({ x: 430, y: 300, button: 2, pointerId: 2 });
  assert.equal(h.router.isDragging(), true);
});

test('拖拽中失焦 / cancel / 漏 pointerup 时立刻清理计时器、结束拖拽并恢复 THROUGH 防锁死', () => {
  const h = createHarness();

  h.router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
  h.router.handlePointerMove({ x: 430, y: 300, pointerId: 1, buttons: 1 });
  assert.equal(h.router.isDragging(), true);
  assert.equal(h.passThrough.getMode(), 'CAPTURE');

  // 模拟窗口 Alt+Tab 失焦中断
  h.router.cancel();
  h.passThrough.forceThrough({ reason: 'window-blur', notifyMain: true, forceSend: true });

  assert.equal(h.router.isDragging(), false);
  assert.equal(h.router.isPressing(), false);
  assert.equal(h.stateMachine.getState(), 'idle');
  assert.equal(h.passThrough.isDragLocked(), false);
  assert.equal(h.passThrough.getMode(), 'THROUGH');
  assert.equal(h.scheduler.pendingCount(), 0);
  assert.ok(h.events.some((e) => e.name === 'pet:drag_end'));

  // 模拟系统丢失 pointerup，下次 pointermove 时 buttons=0 自动结算
  h.router.handlePointerDown({ x: 430, y: 300, button: 0, pointerId: 3 });
  h.router.handlePointerMove({ x: 450, y: 300, pointerId: 3, buttons: 1 });
  assert.equal(h.router.isDragging(), true);
  h.router.handlePointerMove({ x: 455, y: 300, pointerId: 3, buttons: 0 });
  assert.equal(h.router.isDragging(), false);
  assert.equal(h.passThrough.isDragLocked(), false);
});

test('DebugHud 实时滚动记录最近 6 条手势事件及关键参数', () => {
  const h = createHarness();

  for (let i = 1; i <= 7; i += 1) {
    h.bus.emit('pet:single_click', { x: 100 + i, y: 200, timestamp: i * 1000 });
  }
  h.bus.emit('pet:flick', { x: 300, y: 200, vx: 1200, vy: -400, speed: 1265, timestamp: 8500 });

  const logs = h.hud.getLogs();
  assert.equal(logs.length, 6);
  assert.match(logs[logs.length - 1], /FLICK speed=1265px\/s \(1200, -400\)/);
  assert.equal(logs.some((line) => line.includes('(101, 200)')), false, '最旧日志应被滚出');
});
