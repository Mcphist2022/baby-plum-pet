'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { EventBus } = require('../src/core/event_bus.js');
const { BulletPool, normalizeBulletPoolConfig } = require('../src/engine/bullet_pool.js');
const {
  SpriteLoader,
  parseAnm2Xml,
  sampleAnm2Animation,
  collectAnm2Triggers,
} = require('../src/pet/sprite_loader.js');
const { PetStateMachine, normalizeSkillsConfig } = require('../src/pet/state_machine.js');
const { InputRouter } = require('../src/pet/input_router.js');
const { PassThroughController } = require('../src/app.js');
const { DebugHud } = require('../src/engine/debug_hud.js');
const { Renderer } = require('../src/engine/renderer.js');

const ROOT = path.join(__dirname, '..');
const SKILLS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));
const BABY_PLUM_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', '908.000_baby plum.anm2'), 'utf8');
const POOF_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', 'tears', '1000.014_ripple poof blood.anm2'), 'utf8');
const CREEP_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', 'tears', '1000.022_creep (red).anm2'), 'utf8');
const PROJECTILE_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', 'tears', '009.000_projectile.anm2'), 'utf8');

const BABY_PLUM_ANM2 = parseAnm2Xml(BABY_PLUM_XML);

function createM3Harness(overrides = {}) {
  let nowMs = 1000;
  let anchor = overrides.anchor ? { ...overrides.anchor } : { x: 400, y: 300 };
  let mousePos = overrides.mousePos !== undefined ? overrides.mousePos : { x: 600, y: 300 };
  const viewport = overrides.viewport || { width: 800, height: 600, margin: 48 };
  const bus = new EventBus();
  const stateChanges = [];
  const spawnedBullets = [];

  bus.on('pet:state_change', (p) => stateChanges.push(p));
  bus.on('bullet:spawn', (p) => spawnedBullets.push(p));

  const pool = new BulletPool({
    eventBus: bus,
    config: overrides.bulletPoolConfig || SKILLS_FILE.bullet_pool,
    now: () => nowMs,
  });

  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: overrides.skillsConfig || SKILLS_FILE.skills,
    anm2Data: overrides.anm2Data !== undefined ? overrides.anm2Data : BABY_PLUM_ANM2,
    enableSkills: true,
    getAnchor: () => ({ x: anchor.x, y: anchor.y }),
    getMousePosition: () => mousePos,
    getGroundOffsetY: overrides.getGroundOffsetY || (() => 0),
    getViewportBounds: () => viewport,
    onPositionChange: (pos) => {
      anchor = { x: pos.x, y: pos.y };
    },
    onSpawnBullet: (spec) => pool.spawnBullet(spec),
    onSpawnStain: (spec) => pool.spawnStain(spec),
    now: () => nowMs,
    random: overrides.random || (() => 0.5),
  });

  const step = (dtMs) => {
    nowMs += dtMs;
    sm.update(dtMs, nowMs);
    pool.update(dtMs, viewport);
  };

  return {
    bus,
    pool,
    sm,
    stateChanges,
    spawnedBullets,
    step,
    getAnchor: () => anchor,
    setAnchor: (next) => {
      anchor = { ...next };
    },
    setMousePos: (next) => {
      mousePos = next;
    },
    getNow: () => nowMs,
  };
}

test('.anm2 全量解析校验：11 动画 / 327 帧零越界，强制规避 Attack3(30帧)/Poof(12帧)/Creep(22帧) 根延迟瑕疵', () => {
  assert.equal(BABY_PLUM_ANM2.fps, 30);
  assert.equal(BABY_PLUM_ANM2.animationNames.length, 11);

  let totalFrames = 0;
  for (const name of BABY_PLUM_ANM2.animationNames) {
    const anim = BABY_PLUM_ANM2.animations[name];
    assert.equal(anim.durationTicks, anim.frameNum, `${name} durationTicks should equal FrameNum`);
    const layer = anim.layers[0];
    assert.equal(layer.totalTicks, anim.frameNum, `${name} layer delay sum should equal FrameNum`);

    for (const f of layer.frames) {
      totalFrames += 1;
      assert.equal(f.width, 64);
      assert.equal(f.height, 64);
      assert.ok(f.xCrop >= 0 && f.xCrop + f.width <= 512, `${name} XCrop out of 512`);
      assert.ok(f.yCrop >= 0 && f.yCrop + f.height <= 448, `${name} YCrop out of 448`);
      assert.ok(Number.isFinite(f.xPivot) && Number.isFinite(f.yPivot));
    }
  }
  assert.equal(totalFrames, 327);

  // 关键瑕疵规避验证：Attack3 Root Delay=40，但权威时长必须严格为 30 帧（1.0s）
  assert.equal(BABY_PLUM_ANM2.animations.Attack3.durationTicks, 30);
  assert.equal(BABY_PLUM_ANM2.animations.Attack3.durationMs, 1000);
  assert.deepEqual(
    collectAnm2Triggers(BABY_PLUM_ANM2, 'Attack3', 21, 22).map((t) => [t.eventId, t.atFrame]),
    [[1, 22]]
  );
  assert.deepEqual(
    collectAnm2Triggers(BABY_PLUM_ANM2, 'Attack2', 18, 19).map((t) => [t.eventId, t.atFrame]),
    [[1, 19]]
  );
  assert.deepEqual(
    collectAnm2Triggers(BABY_PLUM_ANM2, 'Attack1', 6, 7).map((t) => [t.eventId, t.atFrame]),
    [[1, 7]]
  );

  // 同类暗雷校验：Poof(Root=8 vs FrameNum=12) 与 Creep(Root=4 vs FrameNum=22) 同样取图层真实时长
  const poof = parseAnm2Xml(POOF_XML);
  assert.equal(poof.animations.Poof.durationTicks, 12);
  assert.equal(poof.animations.Poof_Small.durationTicks, 12);
  assert.equal(poof.animations.Poof_Tiny.durationTicks, 12);

  const creep = parseAnm2Xml(CREEP_XML);
  assert.equal(creep.animations.BigBlood01.durationTicks, 22);

  const proj = parseAnm2Xml(PROJECTILE_XML);
  assert.equal(proj.animations.RegularTear7.durationTicks, 6);
  const f7 = sampleAnm2Animation(proj, 'RegularTear7', 0);
  assert.equal(f7.width, 32);
  assert.equal(f7.xPivot, 16);
});

test('SpriteLoader 缺图安全降级不抛错，预加载完成后可采样帧', async () => {
  const emptyLoader = new SpriteLoader({ imageLoader: async () => null });
  await emptyLoader.loadFromBundle(null);
  assert.equal(emptyLoader.isReady(), true);
  assert.equal(emptyLoader.hasBabyPlumSprite(), false);
  assert.equal(emptyLoader.hasTearAtlas(), false);

  const fakeImg = { naturalWidth: 512, naturalHeight: 448 };
  const loader = new SpriteLoader({ imageLoader: async () => fakeImg });
  await loader.loadFromBundle({
    anm2: { babyplum: BABY_PLUM_XML, projectile: PROJECTILE_XML, poof: POOF_XML, creep: CREEP_XML },
    images: {
      babyplum: './assets/raw/babyplum.png',
      bulletAtlas: './assets/raw/tears/BulletAtlas.png',
      ripplePoofBlood: './assets/raw/tears/Effect_RipplePoofBlood.png',
      bloodPool: './assets/raw/tears/Effect_016_BloodPool.png',
      shadow: './assets/raw/tears/shadow.png',
    },
  });
  assert.equal(loader.hasBabyPlumSprite(), true);
  assert.equal(loader.hasTearAtlas(), true);
  assert.equal(loader.hasPoofSprite(), true);
  assert.equal(loader.hasCreepSprite(), true);
  assert.equal(loader.hasShadowSprite(), true);
  assert.ok(loader.sampleBabyPlumFrame('Attack2', 19));
});

test('招式 1 大坐（Attack2）：在 AtFrame=19 发射内圈 14 发慢速 + 外圈 8 发快速饱满红泪，并在脚下生成血泊', () => {
  const h = createM3Harness({ anchor: { x: 420, y: 310 } });

  h.bus.emit('pet:single_click', { x: 420, y: 310, timestamp: h.getNow() });
  assert.equal(h.sm.getState(), 'slam');
  assert.equal(h.sm.getAnimationState().name, 'Attack2');

  // 推进 18 帧（600ms，尚未到达 AtFrame=19）：不应提前发弹
  for (let i = 0; i < 12; i += 1) h.step(50);
  assert.equal(h.spawnedBullets.length, 0);
  assert.equal(h.pool.getActiveStainCount(), 0);

  // 再推进 50ms（累计 650ms = 19.5 tick ≥ 19）：瞬间发射内 14 + 外 8 = 22 发 + 1 滩血泊
  h.step(50);
  assert.equal(h.spawnedBullets.length, 14 + 8);
  assert.equal(h.pool.getActiveStainCount(), 1);

  const innerCount = h.spawnedBullets.filter((b) => Math.round(Math.hypot(b.vx, b.vy)) === 145).length;
  const outerCount = h.spawnedBullets.filter((b) => Math.round(Math.hypot(b.vx, b.vy)) === 285).length;
  assert.equal(innerCount, 14);
  assert.equal(outerCount, 8);

  // 尺寸饱满规整一致
  const radii = new Set(h.spawnedBullets.map((b) => b.radius));
  assert.equal(radii.size, 1);
  assert.equal([...radii][0], SKILLS_FILE.skills.slam.bullet_radius_px);

  // 播完 40 帧（共约 1333ms）回到 idle
  for (let i = 0; i < 15; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'idle');
});

test('招式 2 螺旋旋转（Attack1）：按点击部位归一化定向滑移（右/左/上/左下）、镜像转向联动与发力帧段 easeOutCubic', () => {
  const cases = [
    {
      label: '右侧',
      click: { x: 425, y: 300 },
      expectDirX: 1,
      expectDirY: 0,
      expectFlipX: false,
      expectSpinDir: 1,
    },
    {
      label: '左侧',
      click: { x: 375, y: 300 },
      expectDirX: -1,
      expectDirY: 0,
      expectFlipX: true,
      expectSpinDir: -1,
    },
    {
      label: '上方',
      click: { x: 400, y: 275 },
      expectDirX: 0,
      expectDirY: -1,
      expectFlipX: false,
      expectSpinDir: 1,
    },
    {
      label: '左下',
      click: { x: 380, y: 320 },
      expectDirX: -Math.SQRT1_2,
      expectDirY: Math.SQRT1_2,
      expectFlipX: true,
      expectSpinDir: -1,
    },
  ];

  const expectedDist = SKILLS_FILE.skills.spin.glide_distance_px;

  for (const c of cases) {
    const h = createM3Harness({
      anchor: { x: 400, y: 300 },
      viewport: { width: 1000, height: 800, margin: 48 },
    });

    h.bus.emit('pet:triple_click', {
      x: c.click.x,
      y: c.click.y,
      petX: 400,
      petY: 300,
      clickCount: 3,
      timestamp: h.getNow(),
    });

    assert.equal(h.sm.getState(), 'spin', `${c.label} should enter spin`);
    assert.equal(h.sm.getAnimationState().name, 'Attack1');
    assert.equal(h.sm.getAnimationState().flipX, c.expectFlipX, `${c.label} flipX mismatch`);
    const spinInfo = h.sm.getSpinInfo();
    assert.equal(spinInfo.spinDir, c.expectSpinDir, `${c.label} spinDir mismatch`);
    assert.equal(spinInfo.usedCenterFallback, false);
    assert.equal(spinInfo.wallDeflected, false);

    // 蓄力帧段（tick <= 4，约 133ms 内）：保持原地不动且尚未发射
    h.step(50); // 1.5 tick
    h.step(50); // 3.0 tick
    assert.deepEqual(h.getAnchor(), { x: 400, y: 300 }, `${c.label} should stay still during windup frames`);
    assert.equal(h.spawnedBullets.length, 0);

    // 推进至第 26 帧之后（900ms = 27 tick）：应已完成全部 140px 滑移并在收尾帧稳稳停住
    for (let i = 0; i < 16; i += 1) h.step(50);
    const settledPos = { ...h.getAnchor() };
    assert.ok(
      Math.abs(settledPos.x - (400 + c.expectDirX * expectedDist)) < 1,
      `${c.label} settled X expected ${400 + c.expectDirX * expectedDist}, got ${settledPos.x}`
    );
    assert.ok(
      Math.abs(settledPos.y - (300 + c.expectDirY * expectedDist)) < 1,
      `${c.label} settled Y expected ${300 + c.expectDirY * expectedDist}, got ${settledPos.y}`
    );

    // 推进至动作彻底结束（共 34 帧 = ~1133ms）：收尾帧不继续漂移，结束后锚点保留在新位置绝不跳回起点
    for (let i = 0; i < 8; i += 1) h.step(50);
    assert.equal(h.sm.getState(), 'idle');
    assert.deepEqual(h.getAnchor(), settledPos, `${c.label} anchor must stay at end position after idle`);

    // 发射数量 12~14 颗、纯直线（angularVelRad === 0）
    assert.ok(h.spawnedBullets.length >= 12 && h.spawnedBullets.length <= 14);
    for (const slot of h.pool.getBulletSlots()) {
      if (slot.active) {
        assert.equal(slot.angularVelRad, 0);
        assert.equal(slot.angularDecay, 0);
      }
    }
  }
});

test('招式 2 螺旋旋转（M3.1）：InputRouter 三连击精确携带第 3 次点击坐标与宠物视觉中心，且泪弹出生点随滑移递增变化', () => {
  const bus = new EventBus();
  let nowMs = 1000;
  let anchor = { x: 400, y: 300 };
  // 模拟待机转圈时宠物当前视觉中心相对 anchor 偏移 +10px
  const currentPet = { x: 410, y: 300 };
  const viewport = { width: 1000, height: 800, margin: 48 };
  const triplePayloads = [];
  const spawnedBullets = [];

  bus.on('pet:triple_click', (p) => triplePayloads.push(p));
  bus.on('bullet:spawn', (p) => spawnedBullets.push(p));

  const pool = new BulletPool({ eventBus: bus, config: SKILLS_FILE.bullet_pool, now: () => nowMs });
  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_FILE.skills,
    anm2Data: BABY_PLUM_ANM2,
    enableSkills: true,
    getAnchor: () => ({ x: anchor.x, y: anchor.y }),
    getPetCenter: () => ({ x: currentPet.x, y: currentPet.y }),
    getViewportBounds: () => viewport,
    onPositionChange: (pos) => {
      anchor = { x: pos.x, y: pos.y };
      currentPet.x = pos.x;
      currentPet.y = pos.y;
    },
    onSpawnBullet: (spec) => pool.spawnBullet(spec),
    now: () => nowMs,
  });

  const router = new InputRouter({
    eventBus: bus,
    gestureConfig: SKILLS_FILE.gesture,
    getAnchor: () => ({ x: anchor.x, y: anchor.y }),
    getDragOrigin: () => ({ x: currentPet.x, y: currentPet.y }),
    getPetCenter: () => ({ x: currentPet.x, y: currentPet.y }),
    isHit: (x, y) => Math.hypot(x - currentPet.x, y - currentPet.y) <= 44,
    now: () => nowMs,
    setTimer: () => 1,
    clearTimer: () => {},
  });

  // 连续 3 次点击糖梅宝宝右侧边缘 (435, 300)（相对视觉中心 410 偏右 +25px）
  for (let i = 0; i < 3; i += 1) {
    router.handlePointerDown({ x: 435, y: 300, button: 0, pointerId: 1, timestamp: nowMs });
    nowMs += 30;
    router.handlePointerUp({ x: 435, y: 300, button: 0, pointerId: 1, timestamp: nowMs });
    nowMs += 60;
  }

  assert.equal(triplePayloads.length, 1);
  assert.equal(triplePayloads[0].x, 435);
  assert.equal(triplePayloads[0].y, 300);
  assert.equal(triplePayloads[0].petX, 410);
  assert.equal(triplePayloads[0].petY, 300);

  // 启动瞬间锚点无缝对齐到触发瞬间的视觉中心 (410, 300)，零跳变
  assert.deepEqual(anchor, { x: 410, y: 300 });
  assert.equal(sm.getState(), 'spin');

  for (let i = 0; i < 24; i += 1) {
    nowMs += 50;
    sm.update(50, nowMs);
    pool.update(50, viewport);
  }

  assert.equal(sm.getState(), 'idle');
  assert.ok(spawnedBullets.length >= 12);

  // 验证多颗螺旋泪弹的出生点 X 坐标随宠物向右滑移严格递增（非僵死在同一出生点）
  const firstSpawnX = spawnedBullets[0].x;
  const lastSpawnX = spawnedBullets[spawnedBullets.length - 1].x;
  assert.ok(
    lastSpawnX - firstSpawnX > 50,
    `expected dynamic spawn origin glide > 50px, got first=${firstSpawnX}, last=${lastSpawnX}`
  );
  for (let i = 1; i < spawnedBullets.length; i += 1) {
    assert.ok(
      spawnedBullets[i].x >= spawnedBullets[i - 1].x - 1e-6,
      `bullet ${i} spawn X regressed: ${spawnedBullets[i].x} < ${spawnedBullets[i - 1].x}`
    );
  }

  // 最终停靠在 410 + 140 = 550，绝不跳回起点
  assert.ok(Math.abs(anchor.x - (410 + SKILLS_FILE.skills.spin.glide_distance_px)) < 1);
});

test('招式 2 螺旋旋转（M3.1）：正圆心死区不除零不 NaN 仍有效滑移，贴墙点击贴墙侧自动反向不卡死不出屏，托盘重置立即中止', () => {
  const expectedDist = SKILLS_FILE.skills.spin.glide_distance_px;

  // 1. 正圆心死区（位移 0px 与 3px < 6px）不除零、不 NaN，仍完整滑移 140px
  for (const offset of [
    { dx: 0, dy: 0 },
    { dx: 3, dy: 2 },
  ]) {
    const h = createM3Harness({
      anchor: { x: 400, y: 300 },
      viewport: { width: 1000, height: 800, margin: 48 },
      random: () => 0.375, // 135° → 左下（ux < 0 → flipX = true）
    });
    h.bus.emit('pet:triple_click', {
      x: 400 + offset.dx,
      y: 300 + offset.dy,
      petX: 400,
      petY: 300,
      clickCount: 3,
      timestamp: h.getNow(),
    });
    const info = h.sm.getSpinInfo();
    assert.equal(info.usedCenterFallback, true);
    assert.ok(Number.isFinite(info.dirX) && Number.isFinite(info.dirY));
    assert.ok(Math.abs(Math.hypot(info.dirX, info.dirY) - 1) < 1e-6);
    assert.equal(info.facingFlipX, true);

    for (let i = 0; i < 24; i += 1) h.step(50);
    const endPos = h.getAnchor();
    assert.ok(Number.isFinite(endPos.x) && Number.isFinite(endPos.y));
    const moved = Math.hypot(endPos.x - 400, endPos.y - 300);
    assert.ok(Math.abs(moved - expectedDist) < 1, `deadzone glide expected ${expectedDist}, got ${moved}`);
  }

  // 2. 紧贴右墙点右侧：自动反向向左滑移完整距离且同步翻转 facingFlipX=true
  const rightWall = createM3Harness({
    anchor: { x: 750, y: 300 },
    viewport: { width: 800, height: 600, margin: 48 }, // maxX = 752，右侧仅剩 2px < 35px
  });
  rightWall.bus.emit('pet:triple_click', {
    x: 775,
    y: 300,
    petX: 750,
    petY: 300,
    clickCount: 3,
    timestamp: rightWall.getNow(),
  });
  const rwInfo = rightWall.sm.getSpinInfo();
  assert.equal(rwInfo.wallDeflected, true);
  assert.equal(rwInfo.facingFlipX, true);
  assert.equal(rwInfo.spinDir, -1);
  for (let i = 0; i < 24; i += 1) {
    rightWall.step(50);
    const p = rightWall.getAnchor();
    assert.ok(p.x >= 48 && p.x <= 752 && p.y >= 48 && p.y <= 552, `out of bounds: ${p.x}, ${p.y}`);
  }
  assert.ok(
    Math.abs(rightWall.getAnchor().x - (750 - expectedDist)) < 1,
    `expected bounce-back left to ${750 - expectedDist}, got ${rightWall.getAnchor().x}`
  );

  // 3. 紧贴左上角点左上：双轴自动反向朝右下空旷区滑移且全程不出屏
  const topLeftWall = createM3Harness({
    anchor: { x: 52, y: 52 },
    viewport: { width: 800, height: 600, margin: 48 },
  });
  topLeftWall.bus.emit('pet:triple_click', {
    x: 30,
    y: 30,
    petX: 52,
    petY: 52,
    clickCount: 3,
    timestamp: topLeftWall.getNow(),
  });
  const tlInfo = topLeftWall.sm.getSpinInfo();
  assert.equal(tlInfo.wallDeflected, true);
  assert.ok(tlInfo.dirX > 0 && tlInfo.dirY > 0);
  for (let i = 0; i < 24; i += 1) {
    topLeftWall.step(50);
    const p = topLeftWall.getAnchor();
    assert.ok(p.x >= 48 && p.x <= 752 && p.y >= 48 && p.y <= 552);
  }
  const tlMoved = Math.hypot(topLeftWall.getAnchor().x - 52, topLeftWall.getAnchor().y - 52);
  assert.ok(Math.abs(tlMoved - expectedDist) < 1, `corner glide expected ${expectedDist}, got ${tlMoved}`);

  // 4. 滑移中途托盘重置立即中止，后续推进无残留位移或孤儿发射
  const intr = createM3Harness({ anchor: { x: 400, y: 300 } });
  intr.bus.emit('pet:triple_click', {
    x: 425,
    y: 300,
    petX: 400,
    petY: 300,
    clickCount: 3,
    timestamp: intr.getNow(),
  });
  for (let i = 0; i < 6; i += 1) intr.step(50);
  intr.sm.interrupt('tray-reset', intr.getNow());
  intr.setAnchor({ x: 400, y: 300 });
  const bulletsAtInterrupt = intr.spawnedBullets.length;
  for (let i = 0; i < 15; i += 1) intr.step(50);
  assert.equal(intr.sm.getState(), 'idle');
  assert.deepEqual(intr.getAnchor(), { x: 400, y: 300 });
  assert.equal(intr.spawnedBullets.length, bulletsAtInterrupt);
});

test('招式 3 台球反弹（Attack3 → Loop/BackLoop → Attack3End）：大小不匀串珠、正背面自动切换、四边不抽搐、0ms 刹停不误触大坐', () => {
  let rngIdx = 0;
  const rngSeq = [0.05, 0.55, 0.92, 0.25, 0.78, 0.45, 0.95, 0.12, 0.62, 0.35, 0.88, 0.18];
  const deterministicRng = () => {
    const v = rngSeq[rngIdx % rngSeq.length];
    rngIdx += 1;
    return v;
  };

  const h = createM3Harness({
    anchor: { x: 400, y: 300 },
    viewport: { width: 800, height: 600, margin: 50 },
    random: deterministicRng,
  });

  // 1. 甩飞向下右起飞：快进至第 18 帧起手，很快过 AtFrame=22 爆发，向下飞播 Attack3Loop
  h.bus.emit('pet:flick', { x: 400, y: 300, vx: 600, vy: 500, speed: 781, timestamp: h.getNow() });
  assert.equal(h.sm.getState(), 'bounce');
  assert.equal(h.sm.getAnimationState().name, 'Attack3');

  // 推进 10 步（500ms）进入 flight 阶段，确认向下飞播 Attack3Loop
  for (let i = 0; i < 10; i += 1) h.step(50);
  const downInfo = h.sm.getBounceInfo();
  assert.equal(downInfo.subPhase, 'flight');
  assert.equal(downInfo.animName, 'Attack3Loop');

  // 持续推进直到撞到底墙反弹向上（vy < 0），确认自动切换为 Attack3BackLoop
  let sawBackLoop = false;
  for (let i = 0; i < 25; i += 1) {
    h.step(50);
    const p = h.getAnchor();
    assert.ok(p.x >= 50 && p.x <= 750 && p.y >= 50 && p.y <= 550);
    const info = h.sm.getBounceInfo();
    if (info && info.vy < 0 && info.animName === 'Attack3BackLoop') {
      sawBackLoop = true;
      break;
    }
  }
  assert.equal(sawBackLoop, true, 'upward bounce flight must switch to Attack3BackLoop');

  // 继续飞行一小段收集足够串珠泪弹样本
  for (let i = 0; i < 10; i += 1) h.step(50);

  // 校验高频喷射串珠存在小/中/大不同尺寸与初速波动
  const bounceBullets = h.spawnedBullets.filter((b) => b.source === 'bounce');
  assert.ok(bounceBullets.length >= 12);
  const distinctRadii = new Set(bounceBullets.map((b) => b.radius));
  const distinctSpeeds = new Set(bounceBullets.map((b) => Math.round(Math.hypot(b.vx, b.vy))));
  assert.ok(distinctRadii.size >= 2, `expected multi-tier radii, got ${[...distinctRadii]}`);
  assert.ok(distinctSpeeds.size >= 3, `expected speed jitter, got ${[...distinctSpeeds]}`);

  // 2. 飞行中左键命中 0ms 立即刹停 → 速度归零、切 Attack3End、绝不误触大坐、18 帧后回 idle
  const bulletsBeforeBrake = h.spawnedBullets.length;
  assert.equal(h.sm.brakeBounce(h.getNow()), true);
  const endingInfo = h.sm.getBounceInfo();
  assert.equal(endingInfo.subPhase, 'ending');
  assert.equal(endingInfo.vx, 0);
  assert.equal(endingInfo.vy, 0);
  assert.equal(endingInfo.animName, 'Attack3End');

  // 播完 18 帧 Attack3End（600ms）回到 idle，期间绝不发射新泪弹或大坐水迹
  for (let i = 0; i < 14; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'idle');
  assert.equal(h.spawnedBullets.length, bulletsBeforeBrake);
  assert.equal(h.pool.getActiveStainCount(), 0);
});

test('失焦不中断自主招式（SLAM/SPIN/BOUNCE），但拖拽失焦仍立刻解拖并恢复 THROUGH；托盘重置立即中止招式', () => {
  const h = createM3Harness({ anchor: { x: 400, y: 300 } });
  const passThrough = new PassThroughController({ setIgnoreMouseEvents() {} });
  const router = new InputRouter({
    eventBus: h.bus,
    gestureConfig: SKILLS_FILE.gesture,
    getAnchor: h.getAnchor,
    isHit: () => true,
    onDragLockChange: (locked) => passThrough.setDragLock(locked),
  });

  const simulateWindowBlur = () => {
    router.cancel();
    passThrough.forceThrough({ reason: 'window-blur', notifyMain: true, forceSend: true });
  };

  // SLAM 中途失焦不中断
  h.bus.emit('pet:single_click', { x: 400, y: 300, timestamp: h.getNow() });
  assert.equal(h.sm.getState(), 'slam');
  simulateWindowBlur();
  assert.equal(h.sm.getState(), 'slam');
  assert.equal(passThrough.getMode(), 'THROUGH');
  for (let i = 0; i < 30; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'idle');
  assert.equal(h.spawnedBullets.length, 22);

  // SPIN 滑移中途失焦不中断，继续完成完整滑移与螺旋发射
  h.bus.emit('pet:triple_click', { x: 425, y: 300, petX: 400, petY: 300, clickCount: 3, timestamp: h.getNow() });
  assert.equal(h.sm.getState(), 'spin');
  for (let i = 0; i < 6; i += 1) h.step(50);
  simulateWindowBlur();
  assert.equal(h.sm.getState(), 'spin');
  assert.equal(passThrough.getMode(), 'THROUGH');
  for (let i = 0; i < 20; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'idle');
  assert.ok(Math.abs(h.getAnchor().x - (400 + SKILLS_FILE.skills.spin.glide_distance_px)) < 1);
  h.setAnchor({ x: 400, y: 300 });

  // BOUNCE 中途失焦不中断，但托盘重置（interrupt）立刻中止
  h.bus.emit('pet:long_press', { x: 400, y: 300, durationMs: 500, timestamp: h.getNow() });
  assert.equal(h.sm.getState(), 'bounce');
  simulateWindowBlur();
  assert.equal(h.sm.getState(), 'bounce');
  h.sm.interrupt('tray-reset', h.getNow());
  assert.equal(h.sm.getState(), 'idle');

  // DRAGGING 中途失焦必须立刻解拖回 idle 且恢复 THROUGH
  router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
  router.handlePointerMove({ x: 430, y: 300, pointerId: 1, buttons: 1 });
  assert.equal(h.sm.getState(), 'dragging');
  simulateWindowBlur();
  assert.equal(h.sm.getState(), 'idle');
  assert.equal(passThrough.getMode(), 'THROUGH');
});

test('BulletPool 硬上限 180 颗 oldest 复用彻底清零全部新增字段（radius/z/vz/gravity/angularVelRad/tearAnim）与落地/撞边水花', () => {
  const pool = new BulletPool({ config: SKILLS_FILE.bullet_pool });
  const initialRefs = pool.getBulletSlots().slice();

  // 用带特殊字段的 180 颗填满池
  for (let i = 0; i < 180; i += 1) {
    pool.spawnBullet({
      x: 200,
      y: 200,
      vx: 50,
      vy: 0,
      z: 99,
      vz: 120,
      gravity: 500,
      angularVelRad: 3.14,
      angularDecay: 0.7,
      radius: 17,
      tearAnim: 'RegularTear13',
      source: 'dirty',
    });
  }

  // 复用最老槽位写入默认标准弹，确认全部旧字段彻底清零无脏污染
  const reused = pool.spawnBullet({ x: 300, y: 300, vx: 100, vy: 0, source: 'clean' });
  assert.equal(pool.getActiveBulletCount(), 180);
  assert.equal(pool.getRecycledBulletCount(), 1);
  assert.strictEqual(reused, initialRefs[0]);
  assert.equal(reused.angularVelRad, 0);
  assert.equal(reused.angularDecay, 0);
  assert.equal(reused.vz, 0);
  assert.equal(reused.z, SKILLS_FILE.bullet_pool.default_height_px);
  assert.equal(reused.gravity, SKILLS_FILE.bullet_pool.default_gravity_px_s2);
  assert.equal(reused.radius, SKILLS_FILE.bullet_pool.bullet_radius_px);
  assert.equal(reused.tearAnim, '');

  // 验证落地 (z <= 0) 与撞屏边均触发有界水花池（上限 48）
  pool.clear();
  pool.spawnBullet({ x: 200, y: 200, vx: 10, vy: 0, z: 4, vz: 0, gravity: 500, radius: 12.5, source: 'land' });
  pool.spawnBullet({ x: 395, y: 200, vx: 400, vy: 0, z: 30, vz: 0, gravity: 0, radius: 12.5, source: 'wall' });
  for (let i = 0; i < 4; i += 1) pool.update(50, { width: 400, height: 300 });
  assert.equal(pool.getActiveBulletCount(), 0);
  assert.equal(pool.getActiveSplashCount(), 2);

  // 验证水花池硬上限 48
  for (let i = 0; i < 60; i += 1) pool.spawnSplash({ x: 100, y: 100, radius: 12 });
  assert.equal(pool.getActiveSplashCount(), 48);

  // 验证默认配置兜底
  assert.equal(normalizeBulletPoolConfig(null).max_bullets, 180);
  assert.equal(normalizeSkillsConfig({}).slam.rings[0].count, 14);
  assert.equal(normalizeSkillsConfig({}).slam.rings[1].count, 8);
});

test('Renderer 双轨渲染图层顺序（血泊 → 地面阴影 → 泪弹与水花 → 糖梅宝宝本体 → HUD）', () => {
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
    clearRect() {
      ops.push('clear');
    },
    fillRect() {
      ops.push(`rect:${this.fillStyle}`);
    },
    strokeRect() {},
    fillText(text) {
      ops.push(`text:${text}`);
    },
    beginPath() {},
    arc() {},
    ellipse() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {
      ops.push(`fill:${this.fillStyle}`);
    },
    drawImage(img) {
      ops.push(`img:${img.tag}`);
    },
    setLineDash() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
  };
  const canvas = { width: 0, height: 0, style: {}, getContext: () => ctx };
  const renderer = new Renderer(canvas, { logicalWidth: 800, height: 600, logicalHeight: 600, dpr: 1.5 });
  const hud = new DebugHud({ initialVisible: true });

  const projAnm2 = parseAnm2Xml(PROJECTILE_XML);
  const poofAnm2 = parseAnm2Xml(POOF_XML);
  const creepAnm2 = parseAnm2Xml(CREEP_XML);

  renderer.render(
    {
      state: 'SLAM',
      animName: 'Attack2',
      passThroughMode: 'THROUGH',
      fps: 60,
      dpr: 1.5,
      assets: {
        babyplumImage: { tag: 'babyplum' },
        bulletAtlasImage: { tag: 'tears' },
        poofImage: { tag: 'poof' },
        creepImage: { tag: 'creep' },
        shadowImage: { tag: 'shadow' },
        projectileAnm2: projAnm2,
        poofAnm2,
        creepAnm2,
      },
      anchor: { x: 400, y: 300, orbitRadius: 0 },
      pet: {
        x: 400,
        y: 300,
        groundX: 400,
        groundY: 356,
        scale: 2,
        bodyRadius: 36,
        hitRadius: 44,
        facingFlipX: false,
        state: 'SLAM',
        anm2Frame: sampleAnm2Animation(BABY_PLUM_ANM2, 'Attack2', 19),
      },
      fx: {
        stains: [{ active: true, x: 400, y: 356, animName: 'BigBlood01', alpha: 0.9, ageMs: 100 }],
        bullets: [{ active: true, x: 420, y: 356, z: 24, radius: 12.5, tearAnim: 'RegularTear7' }],
        splashes: [{ active: true, x: 450, y: 356, radius: 12.5, poofAnim: 'Poof_Small', progress: 0.3 }],
        activeBullets: 22,
        maxBullets: 180,
        activeStains: 1,
      },
      mouse: { x: 100, y: 100, inside: true },
    },
    hud
  );

  const creepIdx = ops.indexOf('img:creep');
  const shadowIdx = ops.indexOf('img:shadow');
  const tearIdx = ops.indexOf('img:tears');
  const poofIdx = ops.indexOf('img:poof');
  const petIdx = ops.indexOf('img:babyplum');
  const hudIdx = ops.findIndex((o) => o.startsWith('text:'));

  assert.ok(
    creepIdx > 0 &&
      shadowIdx > creepIdx &&
      tearIdx > shadowIdx &&
      poofIdx > tearIdx &&
      petIdx > poofIdx &&
      hudIdx > petIdx,
    `unexpected render order: ${ops.join(', ')}`
  );
  assert.ok(ops.some((o) => o.includes('STATE   : SLAM [Attack2]')));
});
