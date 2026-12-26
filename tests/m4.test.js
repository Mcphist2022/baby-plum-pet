'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { EventBus } = require('../src/core/event_bus.js');
const { Storage, createFileAdapter } = require('../src/core/storage.js');
const { AudioManager } = require('../src/core/audio.js');
const { BulletPool } = require('../src/engine/bullet_pool.js');
const { DebugHud } = require('../src/engine/debug_hud.js');
const { Renderer } = require('../src/engine/renderer.js');
const { parseAnm2Xml } = require('../src/pet/sprite_loader.js');
const { InputRouter } = require('../src/pet/input_router.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { FluteMode } = require('../src/features/flute_mode.js');
const { Pomodoro, formatRemainingTime } = require('../src/features/pomodoro.js');
const { ContextMenu } = require('../src/features/context_menu.js');
const { PassThroughController, clampAnchor, computeScaleMetrics } = require('../src/app.js');

const ROOT = path.join(__dirname, '..');
const SKILLS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));
const CONFIG_DEFAULT = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.default.json'), 'utf8'));
const BABY_PLUM_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', '908.000_baby plum.anm2'), 'utf8');
const BABY_PLUM_ANM2 = parseAnm2Xml(BABY_PLUM_XML);

function createFakeScheduler(startMs = 1000) {
  let nowMs = startMs;
  let nextId = 1;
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
  };
}

function createM4Harness(overrides = {}) {
  const scheduler = createFakeScheduler(1000);
  const bus = new EventBus();
  const viewport = overrides.viewport || { width: 1280, height: 720, margin: 70 };
  const workArea = overrides.workArea || { x: 0, y: 0, width: 1280, height: 680 };
  let anchor = overrides.anchor ? { ...overrides.anchor } : { x: 640, y: 360 };
  let quitReadyCount = 0;

  const audioCalls = [];
  const stateChanges = [];
  const hides = [];
  const revives = [];
  const pomodoroFinishes = [];

  bus.on('audio:play', (p) => audioCalls.push(p.name));
  bus.on('pet:state_change', (p) => stateChanges.push(p));
  bus.on('pet:hide', (p) => hides.push(p));
  bus.on('pet:revive', (p) => revives.push(p));
  bus.on('pomodoro:finish', (p) => pomodoroFinishes.push(p));

  const pool = new BulletPool({
    eventBus: bus,
    config: SKILLS_FILE.bullet_pool,
    now: scheduler.now,
  });

  const fluteMode = new FluteMode({
    eventBus: bus,
    config: SKILLS_FILE.flute,
    now: scheduler.now,
  });

  const pomodoro = new Pomodoro({
    eventBus: bus,
    config: SKILLS_FILE.pomodoro,
    now: scheduler.now,
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
  });

  const contextMenu = new ContextMenu({
    eventBus: bus,
    now: scheduler.now,
  });

  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_FILE.skills,
    eggConfig: SKILLS_FILE.egg,
    pomodoroConfig: SKILLS_FILE.pomodoro,
    fluteConfig: SKILLS_FILE.flute,
    anm2Data: BABY_PLUM_ANM2,
    enableSkills: true,
    getAnchor: () => ({ x: anchor.x, y: anchor.y }),
    getViewportBounds: () => viewport,
    onPositionChange: (pos) => {
      anchor = clampAnchor(pos, viewport.width, viewport.height, viewport.margin);
    },
    onSpawnBullet: (spec) => pool.spawnBullet(spec),
    onSpawnStain: (spec) => pool.spawnStain(spec),
    onSpawnSmoke: (spec) => pool.spawnSmokeBurst(spec),
    onQuitReady: () => {
      quitReadyCount += 1;
    },
    now: scheduler.now,
    random: () => 0.4,
  });

  const router = new InputRouter({
    eventBus: bus,
    gestureConfig: SKILLS_FILE.gesture,
    getAnchor: () => ({ x: anchor.x, y: anchor.y }),
    isInteractionAllowed: () => sm.isPetInteractive() && !fluteMode.isFluteVisible(),
    isHit: (x, y) => Math.hypot(x - anchor.x, y - anchor.y) <= 44,
    now: scheduler.now,
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
  });

  const step = (dtMs) => {
    scheduler.advance(dtMs);
    sm.update(dtMs, scheduler.now());
    pool.update(dtMs, viewport);
  };

  return {
    bus,
    scheduler,
    pool,
    fluteMode,
    pomodoro,
    contextMenu,
    sm,
    router,
    viewport,
    workArea,
    audioCalls,
    stateChanges,
    hides,
    revives,
    pomodoroFinishes,
    getAnchor: () => anchor,
    getQuitReadyCount: () => quitReadyCount,
    step,
  };
}

test('M4 配置持久化：首次冷启动默认取消静音（muted: false、sfx_volume: 3、coin_drop_enabled: true），已有静音存档重启保留不覆盖，坏配置回退默认且位置夹紧防丢屏', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-m4-cfg-'));
  try {
    const storage = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    });

    // 1. 首次冷启动无文件 → 默认配置（schema_version: 1, scale: 2, muted: false, sfx_volume: 3, coin_drop_enabled: true, position: null, skin: 'classic'）
    assert.deepEqual(storage.load(), CONFIG_DEFAULT);
    assert.equal(CONFIG_DEFAULT.muted, false);
    assert.equal(CONFIG_DEFAULT.sfx_volume, 3);
    assert.equal(CONFIG_DEFAULT.coin_drop_enabled, true);

    // 2. 用户手动设为 3x + 开启静音（muted: true）+ 越界位置 → 重启必须尊重 muted: true 不强行覆盖
    const saved = storage.update({ scale: 3, muted: true, position: { x: 3840, y: -200 } });
    assert.equal(saved.schema_version, 1);
    assert.equal(saved.scale, 3);
    assert.equal(saved.muted, true);

    const reloaded = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    }).load();
    assert.equal(reloaded.muted, true);
    assert.equal(reloaded.scale, 3);

    const metrics3x = computeScaleMetrics(reloaded.scale, true);
    const clampedPos = clampAnchor(reloaded.position, 1920, 1080, metrics3x.clampMargin);
    assert.ok(clampedPos.x <= 1920 - metrics3x.clampMargin && clampedPos.x >= metrics3x.clampMargin);
    assert.ok(clampedPos.y <= 1080 - metrics3x.clampMargin && clampedPos.y >= metrics3x.clampMargin);

    // 3. 手动破坏 config.json → 回退默认值（muted: false, sfx_volume: 3, coin_drop_enabled: true, skin: 'classic'）绝不抛错
    fs.writeFileSync(path.join(tmpDir, 'config.json'), '{broken json!!!', 'utf8');
    const recovered = storage.load();
    assert.deepEqual(recovered, CONFIG_DEFAULT);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M4 缩放倍率 1x/2x/3x 全链路同步：bodyRadius、hitRadius、groundOffsetY 与夹紧边距严格联动', () => {
  const m1 = computeScaleMetrics(1, true);
  const m2 = computeScaleMetrics(2, true);
  const m3 = computeScaleMetrics(3, true);

  assert.equal(m1.scale, 1);
  assert.equal(m2.scale, 2);
  assert.equal(m3.scale, 3);
  assert.ok(m1.bodyRadius < m2.bodyRadius && m2.bodyRadius < m3.bodyRadius);
  assert.ok(m1.hitRadius < m2.hitRadius && m2.hitRadius < m3.hitRadius);
  assert.ok(m1.groundOffsetY < m2.groundOffsetY && m2.groundOffsetY < m3.groundOffsetY);
  assert.ok(m1.clampMargin < m2.clampMargin && m2.clampMargin < m3.clampMargin);

  // 非法倍率回退默认 2x
  assert.equal(computeScaleMetrics(99, true).scale, 2);
});

test('M4 和平饶恕与糖梅溜溜笛：Leave(58帧) 挥手飞走 → 右下角单点穿透 → 点笛子吹响 Descend(37帧) 召回', () => {
  const h = createM4Harness();
  const passThrough = new PassThroughController({ setIgnoreMouseEvents() {} });

  // 右键菜单触发“放过它”
  assert.equal(h.contextMenu.dispatchAction('flute:collapse'), true);
  assert.equal(h.sm.getState(), 'spared');
  assert.equal(h.sm.getAnimationState().name, 'Leave');
  assert.equal(h.fluteMode.getPhase(), 'leaving');
  assert.ok(h.audioCalls.includes('bye'));

  // 飞走过程严禁响应宠物攻击点击
  assert.equal(h.router.handlePointerDown({ x: 640, y: 360, button: 0, pointerId: 1 }), false);

  // 推进 58 帧 Leave（约 1933ms）→ 进入溜溜笛收起态，宠物隐藏，溜溜笛显示在右下角工作区内（任务栏上方）
  for (let i = 0; i < 42; i += 1) h.step(50);
  assert.equal(h.sm.isPetVisible(), false);
  assert.equal(h.fluteMode.isFluteVisible(), true);
  assert.ok(h.hides.some((e) => e.reason === 'spared'));

  const flute = h.fluteMode.getFluteTarget(h.viewport, h.workArea);
  assert.equal(flute.visible, true);
  assert.ok(flute.y + flute.size / 2 <= h.workArea.height, 'flute must stay above Windows taskbar');

  // 穿透命中区严格切换为仅右下角溜溜笛：原宠物锚点区域必须保持 THROUGH，溜溜笛区域为 CAPTURE
  assert.equal(passThrough.evaluate({ x: 640, y: 360, inside: true }, flute), 'THROUGH');
  assert.equal(passThrough.evaluate({ x: flute.x, y: flute.y, inside: true }, flute), 'CAPTURE');

  // 点击右下角溜溜笛 → 吹响 flute 音效，笛子消失，播放 37 帧 Descend 降落回原位恢复 idle
  assert.equal(h.fluteMode.requestSummon('click'), true);
  assert.equal(h.fluteMode.isFluteVisible(), false);
  assert.equal(h.sm.isPetVisible(), true);
  assert.equal(h.sm.getAnimationState().name, 'Descend');
  assert.ok(h.audioCalls.includes('flute'));

  for (let i = 0; i < 28; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'idle');
  assert.equal(h.fluteMode.getPhase(), 'active');
});

test('M4 番茄钟：10秒测试倒计时、取消不触发 finish、待机态与溜溜笛收起态到期均自动召回并执行反弹+大坐连招', () => {
  const h = createM4Harness();

  // 1. 启动 10 秒测试并中途取消 → 绝不广播 pomodoro:finish
  assert.equal(h.contextMenu.dispatchAction('pomodoro:start', 'test'), true);
  assert.equal(h.pomodoro.isRunning(), true);
  assert.equal(h.pomodoro.getStatus().formatted, '00:10');
  h.scheduler.advance(4000);
  assert.equal(h.pomodoro.getStatus().formatted, '00:06');
  assert.equal(h.contextMenu.dispatchAction('pomodoro:cancel'), true);
  assert.equal(h.pomodoro.isRunning(), false);
  h.scheduler.advance(10000);
  assert.equal(h.pomodoroFinishes.length, 0);

  // 2. 先放过进入溜溜笛收起态，再启动 10 秒番茄钟测试跨模式自动召回 + 反弹(3s) + 衔接大坐
  h.contextMenu.dispatchAction('flute:collapse');
  for (let i = 0; i < 42; i += 1) h.step(50);
  assert.equal(h.fluteMode.isFluteVisible(), true);

  h.contextMenu.dispatchAction('pomodoro:start', 'test');
  h.scheduler.advance(10000);
  assert.equal(h.pomodoroFinishes.length, 1);
  assert.equal(h.pomodoroFinishes[0].mode, 'test');

  // 到期瞬间已自动吹响溜溜笛召回（仅播 1 次 flute，不重复）
  assert.equal(h.audioCalls.filter((n) => n === 'flute').length, 1);
  assert.equal(h.sm.getAnimationState().name, 'Descend');

  // 播完 37 帧 Descend 落地后自动切入短时台球反弹（3s）并带有 followUpSlam=true
  for (let i = 0; i < 28; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'bounce');
  assert.equal(h.sm.getBounceInfo().followUpSlam, true);

  // 跑完 3 秒台球反弹 + Attack3End → 自动无缝衔接 1 次大坐 SLAM
  let sawFollowUpSlam = false;
  for (let i = 0; i < 100; i += 1) {
    h.step(50);
    if (h.sm.getState() === 'slam') {
      sawFollowUpSlam = true;
      break;
    }
  }
  assert.equal(sawFollowUpSlam, true, 'pomodoro bounce alert must chain into a follow-up SLAM');

  // 跑完大坐回到 idle，期间确实生成血泊与满屏泪弹
  for (let i = 0; i < 32; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'idle');
  assert.ok(h.pool.getActiveStainCount() >= 1);
  assert.equal(formatRemainingTime(65001), '01:06');
});

test('M4.1 移除 5 秒 20 连击触发：5 秒内狂点 25 次不触发 egg:defeat 或 hidden/DEFEATED，单击大坐与三连击滑移正常', () => {
  const h = createM4Harness();
  let defeatEvents = 0;
  let tripleClickEvents = 0;
  let singleClickEvents = 0;
  h.bus.on('egg:defeat', () => {
    defeatEvents += 1;
  });
  h.bus.on('pet:triple_click', () => {
    tripleClickEvents += 1;
  });
  h.bus.on('pet:single_click', () => {
    singleClickEvents += 1;
  });

  // 5 秒内高速狂点 25 次（含多轮三连击）→ 绝不触发击破彩蛋或隐藏态
  for (let i = 0; i < 25; i += 1) {
    const pos = h.getAnchor();
    h.router.handlePointerDown({ x: pos.x + 15, y: pos.y, button: 0, pointerId: 1 });
    h.scheduler.advance(20);
    h.router.handlePointerUp({ x: pos.x + 15, y: pos.y, button: 0, pointerId: 1 });
    h.scheduler.advance(60);
    h.sm.update(50, h.scheduler.now());
  }

  assert.equal(defeatEvents, 0, 'rapid clicking must never emit egg:defeat');
  assert.notEqual(h.sm.getState(), 'hidden');
  assert.notEqual(h.sm.getStateLabel(), 'DEFEATED');
  assert.ok(tripleClickEvents >= 8, `expected triple clicks to work freely, got ${tripleClickEvents}`);

  // 等当前招式与第 25 次点击的 350ms 窗口触发的大坐完全播完回到 idle 后，再测一次独立单击大坐
  for (let i = 0; i < 40; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'idle');
  const beforeSingle = singleClickEvents;
  const settled = h.getAnchor();
  h.router.handlePointerDown({ x: settled.x, y: settled.y, button: 0, pointerId: 2 });
  h.scheduler.advance(30);
  h.router.handlePointerUp({ x: settled.x, y: settled.y, button: 0, pointerId: 2 });
  h.scheduler.advance(400);
  assert.equal(singleClickEvents, beforeSingle + 1);
  assert.equal(h.sm.getState(), 'slam');
});

test('M4 音频兜底：6 个槽位全部缺失（空目录）与静音状态下零报错、零 unhandledRejection，Web Audio 并发叠音正常', async () => {
  const rejections = [];
  const onRejection = (err) => rejections.push(err);
  process.on('unhandledRejection', onRejection);

  try {
    // 1. 全部 6 槽缺失（空目录映射全为 null）
    const emptyAudio = new AudioManager();
    const readyEmpty = await emptyAudio.preloadFromBundle({
      slam: null,
      spin: null,
      bounce: null,
      flute: null,
      bye: null,
      defeat: null,
    });
    assert.deepEqual(readyEmpty, []);
    for (const slot of ['slam', 'spin', 'bounce', 'flute', 'bye', 'defeat']) {
      assert.equal(emptyAudio.play(slot), false);
    }

    // 2. 模拟 Web Audio 并发叠音、柔和增益曲线与一键静音截停
    let startedSources = 0;
    let stoppedSources = 0;
    let gainNode = null;
    const mockCtx = {
      state: 'suspended',
      destination: {},
      resume() {
        this.state = 'running';
        return Promise.resolve();
      },
      createGain() {
        gainNode = { gain: { value: 1 }, connect() {} };
        return gainNode;
      },
      decodeAudioData(_ab) {
        return Promise.resolve({ duration: 0.2 });
      },
      createBufferSource() {
        return {
          buffer: null,
          onended: null,
          connect() {},
          start() {
            startedSources += 1;
          },
          stop() {
            stoppedSources += 1;
          },
        };
      },
    };

    const webAudio = new AudioManager({ audioContextFactory: () => mockCtx });
    assert.equal(webAudio.isMuted(), false, 'AudioManager defaults to unmuted');
    assert.equal(webAudio.getVolume(), 3);
    assert.equal(webAudio.getGain(), 0.211);
    const ready = await webAudio.preloadFromBundle({
      slam: { url: './assets/raw/sfx/slam.wav', dataBase64: Buffer.from('RIFFtest').toString('base64') },
      spin: null,
    });
    assert.deepEqual(ready, ['slam']);
    assert.equal(gainNode.gain.value, 0.211);

    // 默认开箱即可在 3 档柔和音量下并发叠音播放
    assert.equal(webAudio.play('slam'), true);
    assert.equal(webAudio.play('slam'), true); // 并发叠音两次
    assert.equal(startedSources, 2);
    assert.equal(webAudio.play('spin'), false); // 缺失槽静默跳过

    // 调整音量实时更新 masterGain
    webAudio.setVolume(10);
    assert.equal(gainNode.gain.value, 0.95);

    // 开启静音立即停止活跃节点、置 masterGain=0 且保留 sfx_volume=10
    webAudio.setMuted(true);
    assert.equal(stoppedSources, 2);
    assert.equal(gainNode.gain.value, 0);
    assert.equal(webAudio.getVolume(), 10);
    assert.equal(webAudio.play('slam'), false);

    await new Promise((r) => setImmediate(r));
    assert.equal(rejections.length, 0);
  } finally {
    process.removeListener('unhandledRejection', onRejection);
  }
});

test('M4 模块边界与渲染器/HUD 兼容：features/* 严禁触碰 Canvas/Electron/fs，退出挥手可触发 onQuitReady', () => {
  for (const rel of [
    'src/features/flute_mode.js',
    'src/features/pomodoro.js',
    'src/features/context_menu.js',
  ]) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(content, /require\(['"](node:)?fs['"]\)/, `${rel} must not require fs`);
    assert.doesNotMatch(content, /require\(['"]electron['"]\)/, `${rel} must not require electron`);
    assert.doesNotMatch(content, /getContext\(/, `${rel} must not touch Canvas`);
  }

  // 退出时可见态播 Leave 后回调 onQuitReady
  const h = createM4Harness();
  assert.equal(h.contextMenu.dispatchAction('quit'), true);
  assert.equal(h.sm.getAnimationState().name, 'Leave');
  for (let i = 0; i < 42; i += 1) h.step(50);
  assert.equal(h.getQuitReadyCount(), 1);

  // Renderer + DebugHud 在溜溜笛收起态与烟雾特效下可无报错渲染
  const ops = [];
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: '',
    setTransform() {},
    clearRect() {},
    fillRect() {
      ops.push('fillRect');
    },
    strokeRect() {},
    fillText(t) {
      ops.push(`text:${t}`);
    },
    beginPath() {},
    arc() {},
    ellipse() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    drawImage() {
      ops.push('drawImage');
    },
    setLineDash() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
  };
  const renderer = new Renderer({ width: 0, height: 0, style: {}, getContext: () => ctx }, { logicalWidth: 800, logicalHeight: 600, dpr: 1 });
  const hud = new DebugHud({ initialVisible: true });
  renderer.render(
    {
      state: 'SPARED',
      passThroughMode: 'CAPTURE',
      fps: 60,
      dpr: 1,
      muted: true,
      pomodoro: { running: true, mode: 'test', formatted: '00:08' },
      pet: { x: 400, y: 300, scale: 2, visible: false, bodyRadius: 36, hitRadius: 44 },
      flute: { x: 750, y: 550, size: 48, hitRadius: 32, visible: true, hovered: true },
      fx: {
        bullets: [],
        stains: [],
        splashes: [],
        smokes: [{ active: true, x: 400, y: 300, size: 12, color: '#e2e8f0', alpha: 0.7 }],
        activeBullets: 0,
        maxBullets: 180,
        activeStains: 0,
      },
      mouse: { x: 750, y: 550, inside: true },
    },
    hud
  );
  assert.ok(ops.some((o) => o.includes('TIMER   : 00:08')));
  assert.equal(
    ops.some((o) => o.includes('POMODORO') || o.includes('番茄钟')),
    false,
    'HUD must not contain user-facing POMODORO/番茄钟 labels'
  );
  assert.ok(ops.some((o) => o.includes('MUTE: ON')));

  // 静态核查：main.js 原生菜单已更名为“定时”且无“番茄钟”文案，同时具备 16x16 / 32x32 原版像素托盘图标与缺图兜底
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.doesNotMatch(mainJs, /番茄钟/, 'main.js UI menu must not contain 番茄钟');
  assert.match(mainJs, /定时/);
  assert.match(mainJs, /addRepresentation/);
  assert.match(mainJs, /scaleFactor:\s*1/);
  assert.match(mainJs, /scaleFactor:\s*2/);
  assert.match(mainJs, /createFallbackTrayIcon/);
});
