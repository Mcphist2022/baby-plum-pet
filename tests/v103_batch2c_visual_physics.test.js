'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { EventBus } = require('../src/core/event_bus.js');
const manifest = require('../src/core/isaac_asset_manifest.js');
const v102Drops = require('../src/core/v102_drops.js');
const cardEffects = require('../src/core/card_effects.js');
const pillEffects = require('../src/core/pill_effects.js');
const rendererApi = require('../src/engine/renderer.js');
const { CoinPool } = require('../src/engine/coin_pool.js');
const { CardPool } = require('../src/engine/card_pool.js');
const { BombPool } = require('../src/engine/bomb_pool.js');
const { PillPool } = require('../src/pet/pill_pool.js');
const { SpecialDropPool } = require('../src/pet/special_drop_pool.js');
const { CompanionPool } = require('../src/pet/companion_pool.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');

const ROOT_DIR = path.resolve(__dirname, '..');

function createMockCanvasAndCtx() {
  const drawCalls = [];
  const ctx = {
    imageSmoothingEnabled: false,
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'top',
    filter: 'none',
    globalCompositeOperation: 'source-over',
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate(x, y) {
      drawCalls.push({ op: 'translate', x, y });
    },
    rotate() {},
    scale() {},
    beginPath() {},
    closePath() {},
    moveTo(x, y) {
      drawCalls.push({ op: 'moveTo', x, y });
    },
    lineTo(x, y) {
      drawCalls.push({ op: 'lineTo', x, y });
    },
    arc(x, y, r) {
      drawCalls.push({ op: 'arc', x, y, r });
    },
    ellipse(x, y, rx, ry) {
      drawCalls.push({ op: 'ellipse', x, y, rx, ry });
    },
    fill() {},
    stroke() {},
    fillRect(x, y, w, h) {
      drawCalls.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle });
    },
    strokeRect(x, y, w, h) {
      drawCalls.push({ op: 'strokeRect', x, y, w, h });
    },
    fillText(text, x, y) {
      drawCalls.push({ op: 'fillText', text, x, y });
    },
    measureText(text) {
      return { width: String(text || '').length * 8 };
    },
    drawImage(img, ...args) {
      drawCalls.push({ op: 'drawImage', img, args, filter: this.filter, alpha: this.globalAlpha });
    },
  };
  const canvas = {
    width: 1280,
    height: 720,
    style: {},
    getContext() {
      return ctx;
    },
  };
  return { canvas, ctx, drawCalls };
}

function createFakePixelCanvasFactory(pixelPainter) {
  return function createCanvas(w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    if (typeof pixelPainter === 'function') {
      pixelPainter(data, w, h);
    }
    const octx = {
      imageSmoothingEnabled: false,
      globalCompositeOperation: 'source-over',
      fillStyle: '#000',
      clearRect() {},
      drawImage() {},
      fillRect() {},
      getImageData() {
        return { width: w, height: h, data };
      },
      putImageData(imgData) {
        if (imgData && imgData.data && imgData.data !== data) {
          data.set(imgData.data);
        }
      },
    };
    return {
      width: w,
      height: h,
      _pixels: data,
      getContext() {
        return octx;
      },
    };
  };
}

// =========================================================================
// 模块 1：头顶/面部特效与羊皮纸横幅全量防穿模
// =========================================================================
test('Batch2C-1: computePetVisualBounds 完整纳入 y/lift/anm2/scale/scaleY/flipY，横幅与配额纸全量防穿模', () => {
  const {
    computePetVisualBounds,
    computeReminderHintRect,
    computeParchmentRect,
    Renderer,
  } = rendererApi;

  const baseFrame = {
    visible: true,
    width: 64,
    height: 64,
    xPosition: 0,
    yPosition: -28,
    xPivot: 32,
    yPivot: 32,
    xScale: 100,
    yScale: 100,
    spriteScale: 1,
    xCrop: 0,
    yCrop: 0,
    rotation: 0,
  };

  const normalPet = {
    x: 640,
    y: 420,
    groundX: 640,
    groundY: 476,
    scale: 2,
    hitRadius: 44,
    extraLiftPx: 0,
    tempScaleMultiplier: 1,
    tempScaleYMultiplier: 1,
    tempFlipY: false,
    anm2Frame: baseFrame,
  };

  const bNormal = computePetVisualBounds(normalPet);
  assert.ok(bNormal.visualTopY < bNormal.visualCenterY);
  assert.ok(bNormal.visualCenterY < bNormal.visualBottomY);

  // 1. extraLiftPx（大坐腾空/起跳）精确同步上移 visualTopY
  const bLifted = computePetVisualBounds(Object.assign({}, normalPet, { extraLiftPx: 90 }));
  assert.equal(Math.round(bNormal.visualTopY - bLifted.visualTopY), 90);

  // 2. anm2Frame.yPosition * scale 与 yPivot * effSy 精确生效
  const bHigherAnim = computePetVisualBounds(
    Object.assign({}, normalPet, {
      anm2Frame: Object.assign({}, baseFrame, { yPosition: -48, yPivot: 44 }),
    })
  );
  assert.ok(bHigherAnim.visualTopY < bNormal.visualTopY - 40);

  // 3. tempScaleMultiplier / tempScaleYMultiplier 放大后视觉顶边显著上抬
  const bGiant = computePetVisualBounds(
    Object.assign({}, normalPet, { tempScaleMultiplier: 1.65, tempScaleYMultiplier: 1.25 })
  );
  assert.ok(bGiant.visualTopY < bNormal.visualTopY - 30);
  assert.ok(bGiant.visualHalfH > bNormal.visualHalfH * 1.8);

  // 4. tempFlipY 垂直翻转（以 gy - 28 * scale 为轴翻转后保持 visualTopY < visualBottomY 且反映不对称 pivot）
  const asymFrame = Object.assign({}, baseFrame, { yPosition: -40, yPivot: 18 });
  const bAsymNormal = computePetVisualBounds(Object.assign({}, normalPet, { anm2Frame: asymFrame, tempFlipY: false }));
  const bAsymFlipped = computePetVisualBounds(Object.assign({}, normalPet, { anm2Frame: asymFrame, tempFlipY: true }));
  assert.ok(bAsymFlipped.visualTopY < bAsymFlipped.visualBottomY);
  assert.notEqual(Math.round(bAsymFlipped.visualTopY), Math.round(bAsymNormal.visualTopY));

  // 5. computeReminderHintRect 动态避让临时变大、腾空与头顶挂件高度，并严格夹紧在 workArea 顶边 >= 8px
  const viewport = { width: 1280, height: 720 };
  const workArea = { x: 0, y: 20, width: 1280, height: 680 };
  const rectNormal = computeReminderHintRect(normalPet, 220, 44, viewport, workArea);
  const rectGiant = computeReminderHintRect(
    Object.assign({}, normalPet, { tempScaleMultiplier: 1.6 }),
    220,
    44,
    viewport,
    workArea
  );
  const rectLifted = computeReminderHintRect(
    Object.assign({}, normalPet, { extraLiftPx: 80 }),
    220,
    44,
    viewport,
    workArea
  );
  const rectWithCloud = computeReminderHintRect(
    Object.assign({}, normalPet, { tempOverlayBadge: 'gray_cloud', tempOverlayScale: 1.2 }),
    220,
    44,
    viewport,
    workArea
  );
  const rectWithZzz = computeReminderHintRect(
    Object.assign({}, normalPet, { tempOverlayBadge: 'sleepy_zzz', tempOverlayScale: 1.0 }),
    220,
    44,
    viewport,
    workArea
  );
  const rectWithBlush = computeReminderHintRect(
    Object.assign({}, normalPet, { tempOverlayBadge: 'blush' }),
    220,
    44,
    viewport,
    workArea
  );

  assert.ok(rectGiant.y < rectNormal.y, 'tempScaleMultiplier 放大时横幅应上移防穿模');
  assert.ok(rectLifted.y < rectNormal.y, 'extraLiftPx 腾空时横幅应随之上移');
  assert.ok(rectWithCloud.y < rectNormal.y, '头顶乌云徽章应抬高横幅');
  assert.ok(rectWithZzz.y < rectNormal.y, '头顶 Zzz 铭牌应抬高横幅');
  assert.equal(rectWithBlush.y, rectNormal.y, '面部贴纸 blush 不额外抬高横幅');

  // 顶部安全夹紧 >= workArea.y + 8
  const topEdgePet = Object.assign({}, normalPet, {
    y: 40,
    groundY: 96,
    extraLiftPx: 120,
    tempScaleMultiplier: 1.8,
    tempOverlayBadge: 'amnesia_q',
  });
  const rectClamped = computeReminderHintRect(topEdgePet, 220, 44, viewport, workArea);
  assert.ok(rectClamped.y >= workArea.y + 8, `横幅 y=${rectClamped.y} 必须 >= workArea.y + 8 (${workArea.y + 8})`);

  // 6. computeParchmentRect 旁侧配额纸横向间距乘入 tempScaleMultiplier
  const parchNormal = computeParchmentRect(normalPet, 200, 120, viewport, workArea);
  const parchGiant = computeParchmentRect(
    Object.assign({}, normalPet, { tempScaleMultiplier: 1.7 }),
    200,
    120,
    viewport,
    workArea
  );
  assert.ok(parchGiant.x - normalPet.x > parchNormal.x - normalPet.x + 20, '临时变大时配额纸横向间距应随之拉大');

  // 7. _drawPetOverlayBadge 锚定 visualTopY，贴顶绘制在本体与前层伴随物之上
  const { canvas } = createMockCanvasAndCtx();
  const renderer = new Renderer(canvas, { logicalWidth: 1280, logicalHeight: 720, dpr: 1 });
  const stageOrder = [];
  const origCompanions = renderer._drawCompanions.bind(renderer);
  const origBombs = renderer._drawBombs.bind(renderer);
  const origPet = renderer._drawPet.bind(renderer);
  const origBadge = renderer._drawPetOverlayBadge.bind(renderer);
  const origReminder = renderer._drawReminderHint.bind(renderer);
  renderer._drawCompanions = (list, assets, opts) => {
    stageOrder.push(`companions:${opts && opts.layer}`);
    return origCompanions(list, assets, opts);
  };
  renderer._drawBombs = (bombs, assets) => {
    stageOrder.push('bombs');
    return origBombs(bombs, assets);
  };
  renderer._drawPet = (pet, assets, opts) => {
    stageOrder.push('pet');
    return origPet(pet, assets, opts);
  };
  renderer._drawPetOverlayBadge = (pet, assets) => {
    stageOrder.push('badge');
    return origBadge(pet, assets);
  };
  renderer._drawReminderHint = (hint, pet, vp, wa, assets, opts) => {
    stageOrder.push('reminder');
    return origReminder(hint, pet, vp, wa, assets, opts);
  };

  renderer.render({
    viewport,
    workArea,
    pet: Object.assign({}, normalPet, { visible: true, tempOverlayBadge: 'dizzy_stars' }),
    companions: [{ active: true, kind: 'fly_orbital', x: 640, y: 400, orbitAngle: 0.5, depthLayer: 'front', alpha: 1 }],
    fx: { bombs: [] },
    reminderHint: { active: true, text: '测试提示', alpha: 1 },
  });

  assert.deepEqual(stageOrder, ['companions:back', 'bombs', 'pet', 'companions:front', 'badge', 'reminder']);
});

// =========================================================================
// 模块 2：伴随物 2.5D 前后双层 + 动态半径
// =========================================================================
test('Batch2C-2: 苍蝇 2.5D 椭圆前后轮换与动态半径缩放、蓝蜘蛛脚底 Y 分层及 app.js 同步', () => {
  const { resolveCompanionRenderLayer } = rendererApi;
  const bus = new EventBus();
  const pool = new CompanionPool({ eventBus: bus, random: () => 0.5 });

  // 1. 苍蝇 sin(angle) < 0 -> back (depthScale < 1); sin(angle) >= 0 -> front (depthScale >= 1)
  const fly = pool.spawn({
    kind: 'fly_orbital',
    originX: 600,
    originY: 400,
    orbitAngle: -Math.PI / 2, // sin = -1 -> back
    orbitRadius: 54,
    orbitSpeed: 0,
    fromPill: true,
  });
  assert.ok(fly);
  assert.equal(fly.depthLayer, 'back');
  assert.ok(fly.depthScale < 0.95);
  assert.equal(resolveCompanionRenderLayer(fly, { y: 400, groundY: 456 }), 'back');

  // 推进半圈到前层（sin > 0）
  fly.orbitAngle = Math.PI / 2;
  pool.update(16, 1000, { x: 600, y: 400, scale: 2, tempScaleMultiplier: 1 }, { x: 0, y: 0, width: 1280, height: 720 });
  assert.equal(fly.depthLayer, 'front');
  assert.ok(fly.depthScale > 1.04);
  assert.equal(resolveCompanionRenderLayer(fly, { y: 400, groundY: 456 }), 'front');

  // 2. 轨道半径随 (pet.scale / 2) * tempScaleMultiplier 动态扩展，且椭圆 ry = rx * 0.50
  const rxBase = fly.effectiveOrbitRx;
  const ryBase = fly.effectiveOrbitRy;
  assert.ok(Math.abs(ryBase - rxBase * 0.5) < 0.01);

  pool.update(16, 1016, { x: 600, y: 400, scale: 3, tempScaleMultiplier: 1.5 }, { x: 0, y: 0, width: 1280, height: 720 });
  const expectedRatio = (3 / 2) * 1.5;
  assert.ok(Math.abs(fly.effectiveOrbitRx / rxBase - expectedRatio) < 0.02);
  assert.ok(Math.abs(fly.effectiveOrbitRy - fly.effectiveOrbitRx * 0.5) < 0.01);

  // attack_fly 同理支持前后轮换与动态半径
  const atkFly = pool.spawn({
    kind: 'attack_fly',
    originX: 600,
    originY: 400,
    orbitAngle: -1.2,
    orbitRadius: 66,
    orbitSpeed: 0,
    fromPill: true,
  });
  assert.equal(atkFly.depthLayer, 'back');
  pool.update(16, 1032, { x: 600, y: 400, scale: 2, tempScaleMultiplier: 1.8 }, { x: 0, y: 0, width: 1280, height: 720 });
  assert.ok(Math.abs(atkFly.effectiveOrbitRx - 66 * 1.8) < 0.02);

  // 3. 蓝蜘蛛按脚底 c.y < petGroundY 归 back、>= petGroundY 归 front
  const petRef = { x: 600, y: 400, groundY: 456, scale: 2 };
  assert.equal(resolveCompanionRenderLayer({ kind: 'blue_spider', y: 455 }, petRef), 'back');
  assert.equal(resolveCompanionRenderLayer({ kind: 'blue_spider', y: 456 }, petRef), 'front');
  assert.equal(resolveCompanionRenderLayer({ kind: 'blue_spider', y: 490 }, petRef), 'front');

  // 4. 核验 app.js 帧循环向 companionPool.update 传入同步后的 tempScaleMultiplier
  const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /currentPet\.tempScaleMultiplier\s*=\s*getCombinedTempScale\(\)/);
});

// =========================================================================
// 模块 3：箱子物理碰撞、炸弹击飞、大坐震开与严格绝不误触开箱红线
// =========================================================================
test('Batch2C-3: 箱子滑行阻尼反弹、炸弹径向击飞、糖梅碰撞/大坐震开与绝不误触开箱红线', () => {
  const bus = new EventBus();
  const audioLog = [];
  let chestOpenCount = 0;
  bus.on('audio:play', (p) => audioLog.push(p));
  bus.on('chest:open', () => {
    chestOpenCount += 1;
  });

  const workArea = { x: 0, y: 0, width: 800, height: 600 };
  const viewport = { width: 800, height: 600 };
  const pool = new CompanionPool({
    eventBus: bus,
    random: () => 0.5,
    onChestOpen: () => {
      chestOpenCount += 1;
    },
  });

  // 生成两个普通箱子并推进到 idle
  const c1 = pool.spawn({
    kind: 'chest_normal',
    originX: 400,
    originY: 300,
    targetX: 400,
    targetY: 300,
    skipSideClearance: true,
    workArea,
    viewport,
  });
  const c2 = pool.spawn({
    kind: 'chest_normal',
    originX: 520,
    originY: 300,
    targetX: 520,
    targetY: 300,
    skipSideClearance: true,
    workArea,
    viewport,
  });
  // 推进 appear 至 idle（22 ticks ≈ 734ms）
  for (let i = 0; i < 20; i += 1) {
    pool.update(45, 1000 + i * 45, { x: 200, y: 200 }, workArea, viewport);
  }
  assert.equal(c1.phase, 'idle');
  assert.equal(c2.phase, 'idle');
  audioLog.length = 0;

  // 1. BombPool 爆炸事件携带 blastRadius，并驱动箱子径向击飞 + 碰撞音效低音量与 250ms 防抖
  const bombEvents = [];
  bus.on('bomb:explode', (p) => {
    bombEvents.push(p);
    pool.applyBlastImpulse(p.x, p.y, p.blastRadius, { nowMs: p.timestamp });
  });
  const bombPool = new BombPool({ eventBus: bus, random: () => 0.5 });
  const bomb = bombPool.spawnBomb({
    originX: 350,
    originY: 276,
    x: 350,
    y: 276,
    workArea,
    viewport,
    assetsAvailable: true,
    timestamp: 5000,
  });
  assert.ok(bomb);
  // 推进至爆炸（默认约 2000ms）
  for (let i = 0; i < 65; i += 1) {
    bombPool.update(40, { workArea, viewport, petPos: { x: 100, y: 100 }, petScale: 2, petInteractive: true }, 5000 + i * 40);
  }
  assert.equal(bombEvents.length, 1);
  assert.ok(Number.isFinite(bombEvents[0].blastRadius) && bombEvents[0].blastRadius > 0);
  assert.ok(c1.vx > 100, '炸弹在箱子左侧爆炸，箱子应获得向右的径向击飞速度');
  assert.equal(c1.phase, 'idle', '炸弹击飞绝不误触开箱');
  assert.equal(chestOpenCount, 0);

  const bumpSfxAfterBlast = audioLog.filter((a) => a.name === 'chest_drop');
  assert.equal(bumpSfxAfterBlast.length, 1);
  assert.ok(bumpSfxAfterBlast[0].volumeScale < 0.6, '碰撞音效必须为低音量 chest_drop');

  // 250ms 内再次撞击严格防抖不重复发声；超过 250ms 允许再次发声
  const blastTs = bombEvents[0].timestamp;
  pool.applyBlastImpulse(350, 276, 220, { nowMs: blastTs + 100 });
  assert.equal(audioLog.filter((a) => a.name === 'chest_drop').length, 1, '250ms 防抖期内不得重复播音');
  pool.applyBlastImpulse(350, 276, 220, { nowMs: blastTs + 300 });
  assert.equal(audioLog.filter((a) => a.name === 'chest_drop').length, 2, '超过 250ms 后允许播音');

  // 2. 滑行积分、命中圆实时同步、指数阻尼减速至停与 workArea 四边弹性反弹
  const startX = c1.x;
  c1.vx = 700;
  c1.vy = 0;
  pool.update(30, 8000, { x: 100, y: 100 }, workArea, viewport);
  assert.ok(c1.x > startX);
  const targetsMidSlide = pool.getHitTargets();
  const c1Target = targetsMidSlide.find((t) => t.id === c1.id);
  assert.ok(c1Target);
  assert.ok(Math.abs(c1Target.x - c1.x) < 0.01 && Math.abs(c1Target.y - (c1.y - 24)) < 0.01, '滑行中命中圆必须实时同步');

  // 贴右边高速撞墙反弹（vx 反向且衰减）
  c1.x = workArea.width - 60;
  c1.vx = 600;
  c1.vy = 0;
  pool.update(30, 8100, { x: 100, y: 100 }, workArea, viewport);
  assert.ok(c1.vx < 0, '撞击右边墙体后 vx 应弹性反向');

  // 长时间推进后摩擦阻尼归零停稳
  for (let i = 0; i < 60; i += 1) {
    pool.update(45, 8200 + i * 45, { x: 100, y: 100 }, workArea, viewport);
  }
  assert.equal(c1.vx, 0);
  assert.equal(c1.vy, 0);

  // 3. 箱-箱重叠弹性分离
  c1.x = 300;
  c1.y = 300;
  c2.x = 305;
  c2.y = 300;
  c1.vx = 100;
  c2.vx = -100;
  pool.update(20, 12000, { x: 100, y: 100 }, workArea, viewport);
  assert.ok(Math.abs(c2.x - c1.x) > 10, '重叠箱子应产生弹性分离');

  // 4. 糖梅 bounce / spin / dragging 推开箱子，idle 严格不误推，且绝不误触开箱
  c2.x = 700;
  c2.y = 500;
  c2.vx = 0;
  c2.vy = 0;
  c1.x = 400;
  c1.y = 324;
  c1.vx = 0;
  c1.vy = 0;
  const idleHits = pool.resolvePetChestCollisions({
    state: 'idle',
    x: 390,
    y: 300,
    vx: 200,
    vy: 0,
    radius: 40,
    workArea,
    viewport,
    nowMs: 13000,
  });
  assert.equal(idleHits, 0);
  assert.equal(c1.vx, 0, 'idle 态严格不误推箱子');

  for (const state of ['dragging', 'spin', 'bounce']) {
    c1.x = 400;
    c1.y = 324;
    c1.vx = 0;
    c1.vy = 0;
    const hits = pool.resolvePetChestCollisions({
      state,
      x: 375,
      y: 300,
      vx: 300,
      vy: 0,
      radius: 44,
      workArea,
      viewport,
      nowMs: 14000,
    });
    assert.equal(hits, 1, `${state} 态靠近箱子应触发碰撞推开`);
    assert.ok(c1.vx > 0, `${state} 态应沿推离方向赋予速度`);
    assert.equal(c1.phase, 'idle');
  }
  assert.equal(chestOpenCount, 0, '物理撞击绝不误触开箱');

  // 5. 大坐触地事件 pet:slam_impact 震开近身箱子
  c1.x = 440;
  c1.y = 324;
  c1.vx = 0;
  c1.vy = 0;
  const slamImpacts = [];
  bus.on('pet:slam_impact', (p) => {
    slamImpacts.push(p);
    pool.applySlamShockwave(p.x, p.y, 160, { nowMs: p.timestamp });
  });
  const sm = new PetStateMachine({
    eventBus: bus,
    getAnchor: () => ({ x: 400, y: 270 }),
    getPetCenter: () => ({ x: 400, y: 270 }),
    getGroundOffsetY: () => 30,
  });
  sm._startSlam(15000);
  for (let i = 0; i < 40; i += 1) {
    sm.update(30, 15000 + i * 30);
  }
  assert.ok(slamImpacts.length >= 1, 'PetStateMachine 大坐触地必须触发 pet:slam_impact');
  assert.ok(c1.vx > 0, '大坐触地应震开近身箱子');
  assert.equal(chestOpenCount, 0);

  // 6. opening / opened 冻结位移，彻底免疫爆炸与碰撞
  const opened = pool.interactChestAt(c1.x, c1.y - 24);
  assert.ok(opened);
  assert.equal(c1.phase, 'opening');
  assert.equal(chestOpenCount, 2); // onChestOpen + chest:open
  c1.vx = 400;
  c1.vy = 200;
  pool.update(30, 16000, { x: 100, y: 100 }, workArea, viewport);
  assert.equal(c1.vx, 0);
  assert.equal(c1.vy, 0);
  const blastOnOpening = pool.applyBlastImpulse(c1.x - 10, c1.y - 24, 200, { nowMs: 16500 });
  assert.equal(blastOnOpening, 0, 'opening 态箱子必须冻结位移、免疫炸弹击飞');

  // 7. 核验 app.js 已完整挂载 bomb:explode / pet:slam_impact / resolvePetChestCollisions
  const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /eventBus\.on\('bomb:explode'/);
  assert.match(appSrc, /eventBus\.on\('pet:slam_impact'/);
  assert.match(appSrc, /companionPool\.resolvePetChestCollisions\(/);
});

// =========================================================================
// 模块 4：全量可拾取掉落物身旁避让防遮挡（5 大池 + app.js 命中优先级）
// =========================================================================
test('Batch2C-4: 5 大掉落池严格避开糖梅水平遮挡区、贴边选宽侧、扇形错开与拾取命中优先', () => {
  const bus = new EventBus();
  const workArea = { x: 0, y: 0, width: 1280, height: 720 };
  const viewport = { width: 1280, height: 720 };
  const petX = 640;
  const petY = 360;
  const petHitRadius = 44;
  const petTempScale = 1.5;

  const coinPool = new CoinPool({ eventBus: bus, random: () => 0.5 });
  const cardPool = new CardPool({ eventBus: bus, random: () => 0.5 });
  const pillPool = new PillPool({ eventBus: bus, random: () => 0.5 });
  const specialPool = new SpecialDropPool({ eventBus: bus, random: () => 0.5 });
  const companionPool = new CompanionPool({ eventBus: bus, random: () => 0.5 });

  // 1. 5 大池单件掉落均严格满足 |landX - petX| >= petClearHalfW
  const coin = coinPool.spawnCoin({
    kind: 'penny',
    originX: petX,
    originY: petY,
    petX,
    petY,
    petHitRadius,
    petTempScale,
    workArea,
    viewport,
  });
  const coinMinClear = v102Drops.computePetClearHalfW({ petHitRadius, petTempScale, dropRadius: coin.hitRadius });
  assert.ok(Math.abs(coin.targetX - petX) >= coinMinClear, `Coin targetX=${coin.targetX} 未避开糖梅禁区`);

  const card = cardPool.spawnCard({
    card: { id: 1, order: 1, reversed: false, name_zh: '0 - 愚者', name_en: 'The Fool' },
    originX: petX,
    originY: petY,
    petX,
    petY,
    petHitRadius,
    petTempScale,
    workArea,
    viewport,
    assetsAvailable: true,
  });
  const cardMinClear = v102Drops.computePetClearHalfW({ petHitRadius, petTempScale, dropRadius: card.hitRadius });
  assert.ok(Math.abs(card.targetX - petX) >= cardMinClear, `Card targetX=${card.targetX} 未避开糖梅禁区`);

  const pill = pillPool.spawnPill({
    colorId: 1,
    originX: petX,
    originY: petY,
    petX,
    petY,
    petHitRadius,
    petTempScale,
    workArea,
    viewport,
    assetsAvailable: true,
  });
  const pillMinClear = v102Drops.computePetClearHalfW({ petHitRadius, petTempScale, dropRadius: pill.hitRadius });
  assert.ok(Math.abs(pill.targetX - petX) >= pillMinClear, `Pill targetX=${pill.targetX} 未避开糖梅禁区`);

  const heart = specialPool.spawnDrop({
    kind: 'heart_red',
    originX: petX,
    originY: petY,
    petX,
    petY,
    petHitRadius,
    petTempScale,
    workArea,
    viewport,
  });
  const heartMinClear = v102Drops.computePetClearHalfW({ petHitRadius, petTempScale, dropRadius: heart.hitRadius });
  assert.ok(Math.abs(heart.targetX - petX) >= heartMinClear, `SpecialDrop targetX=${heart.targetX} 未避开糖梅禁区`);

  const chest = companionPool.spawn({
    kind: 'chest_normal',
    originX: petX,
    originY: petY,
    petX,
    petY,
    petHitRadius,
    petTempScale,
    workArea,
    viewport,
  });
  const chestMinClear = v102Drops.computePetClearHalfW({ petHitRadius, petTempScale, dropRadius: chest.hitRadius });
  assert.ok(Math.abs(chest.x - petX) >= chestMinClear, `Chest x=${chest.x} 未避开糖梅禁区`);

  // 2. 贴屏边自动选宽侧不越界
  const leftEdgeLanding = v102Drops.computeSideClearLanding({
    petX: 70,
    petY: 360,
    petHitRadius: 44,
    dropRadius: 24,
    workArea,
    viewport,
    random: () => 0.1,
  });
  assert.equal(leftEdgeLanding.side, 1, '贴左屏边应强制向右侧宽边抛出');
  assert.ok(leftEdgeLanding.x - 70 >= leftEdgeLanding.clearHalfW);

  const rightEdgeLanding = v102Drops.computeSideClearLanding({
    petX: 1210,
    petY: 360,
    petHitRadius: 44,
    dropRadius: 24,
    workArea,
    viewport,
    random: () => 0.9,
  });
  assert.equal(rightEdgeLanding.side, -1, '贴右屏边应强制向左侧宽边抛出');
  assert.ok(1210 - rightEdgeLanding.x >= rightEdgeLanding.clearHalfW);

  // 3. 多件连掉（spawnChestRing）左右错开扇形散落、不越界且全员避开糖梅中心
  companionPool.clear();
  const ring = companionPool.spawnChestRing('chest_golden', 4, {
    originX: petX,
    originY: petY,
    petX,
    petY,
    petHitRadius,
    petTempScale: 1,
    workArea,
    viewport,
  });
  assert.equal(ring.length, 4);
  const leftCount = ring.filter((s) => s.x < petX).length;
  const rightCount = ring.filter((s) => s.x > petX).length;
  assert.equal(leftCount, 2);
  assert.equal(rightCount, 2);
  for (const s of ring) {
    assert.ok(Math.abs(s.x - petX) >= v102Drops.computePetClearHalfW({ petHitRadius, petTempScale: 1, dropRadius: s.hitRadius }));
    assert.ok(s.x >= 58 && s.x <= workArea.width - 58);
  }

  // 4. getActiveHitTargets() 中可拾取掉落物（coin/card/pill/special/chest）命中优先级严格高于宠物本体
  const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app.js'), 'utf8');
  const fnMatch = appSrc.match(/function getActiveHitTargets\(\) \{[\s\S]*?return targets;\s*\}/);
  assert.ok(fnMatch, '应能在 app.js 中定位 getActiveHitTargets()');
  const fnBody = fnMatch[0];
  const idxCoin = fnBody.indexOf('coinPool.getHitTargets()');
  const idxCard = fnBody.indexOf('cardPool.getHitTargets()');
  const idxPill = fnBody.indexOf('pillPool.getHitTargets()');
  const idxSpecial = fnBody.indexOf('specialDropPool.getHitTargets()');
  const idxChest = fnBody.indexOf('companionPool.getHitTargets()');
  const idxPet = fnBody.indexOf("kind: 'pet'");
  assert.ok(idxCoin > 0 && idxCard > 0 && idxPill > 0 && idxSpecial > 0 && idxChest > 0 && idxPet > 0);
  assert.ok(idxCoin < idxPet && idxCard < idxPet && idxPill < idxPet && idxSpecial < idxPet && idxChest < idxPet);
});

// =========================================================================
// 模块 5：Batch 2B 视觉精修（女皇双层、8 类窄光柱、血泊异色水渍 + 资产红线）
// =========================================================================
test('Batch2C-5: 女皇上下双层居中叠绘、8 类缩窄传送光柱、异色 BloodPool 水渍与 163 项资产红线', () => {
  const {
    Renderer,
    resolveGiantbookDualLayerCrops,
    GIANTBOOK_DUAL_LAYER_DEFAULT_CROPS,
    TELEPORT_BEAM_THEMES,
    TELEPORT_BEAM_METRICS,
    PILL_PUDDLE_TINT_SPECS,
    bakeTintedBloodPoolTile,
  } = rendererApi;

  // 1. 女皇 (#4 what_a_night) 与倒女皇 (#59 morning_sun) 双层裁切与居中叠绘；book_of_beast 保持整图
  assert.deepEqual(GIANTBOOK_DUAL_LAYER_DEFAULT_CROPS.what_a_night.frame, { sx: 0, sy: 0, sw: 256, sh: 128 });
  assert.deepEqual(GIANTBOOK_DUAL_LAYER_DEFAULT_CROPS.what_a_night.text, { sx: 0, sy: 128, sw: 256, sh: 128 });
  assert.deepEqual(GIANTBOOK_DUAL_LAYER_DEFAULT_CROPS.morning_sun.frame, { sx: 0, sy: 0, sw: 256, sh: 128 });
  assert.deepEqual(GIANTBOOK_DUAL_LAYER_DEFAULT_CROPS.morning_sun.text, { sx: 0, sy: 128, sw: 256, sh: 128 });
  assert.equal(resolveGiantbookDualLayerCrops('book_of_beast', { width: 256, height: 256 }), null);

  // 离屏像素紧致外接框扫描（模拟上半区黑蓝边框 [24..231, 16..111] + 下半区白字 [48..207, 152..219]）
  const fakeGiantbookFactory = createFakePixelCanvasFactory((data, w) => {
    const paintRect = (x0, y0, x1, y1) => {
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const off = (y * w + x) * 4;
          data[off] = 255;
          data[off + 1] = 255;
          data[off + 2] = 255;
          data[off + 3] = 255;
        }
      }
    };
    paintRect(24, 16, 231, 111);
    paintRect(48, 152, 207, 219);
  });
  const tightCrops = resolveGiantbookDualLayerCrops('what_a_night', { naturalWidth: 256, naturalHeight: 256 }, fakeGiantbookFactory);
  assert.equal(tightCrops.tightDetected, true);
  assert.deepEqual(tightCrops.frame, { sx: 24, sy: 16, sw: 208, sh: 96 });
  assert.deepEqual(tightCrops.text, { sx: 48, sy: 152, sw: 160, sh: 68 });

  const { canvas, drawCalls } = createMockCanvasAndCtx();
  const renderer = new Renderer(canvas, {
    logicalWidth: 1280,
    logicalHeight: 720,
    dpr: 1,
    createOffscreenCanvas: fakeGiantbookFactory,
  });
  const fakeImg = { naturalWidth: 256, naturalHeight: 256, complete: true };
  renderer._drawGiantbookOverlay(
    { active: true, key: 'what_a_night', elapsedMs: 400, durationMs: 1200 },
    { width: 1280, height: 720 },
    { x: 0, y: 0, width: 1280, height: 720 },
    { giantbookImages: { what_a_night: fakeImg } }
  );
  const dualDraws = drawCalls.filter((c) => c.op === 'drawImage' && c.img === fakeImg);
  assert.equal(dualDraws.length, 2, '女皇 Giantbook 必须分上下两遍同位叠绘');
  const [, , , , fdx, fdy, fdw, fdh] = dualDraws[0].args;
  const [, , , , tdx, tdy, tdw, tdh] = dualDraws[1].args;
  assert.ok(tdx >= fdx && tdx + tdw <= fdx + fdw, '白色字幕水平方向必须完整落在黑蓝边框内');
  assert.ok(tdy >= fdy && tdy + tdh <= fdy + fdh, '白色字幕垂直方向必须完整落在黑蓝边框内');
  assert.ok(Math.abs(fdx + fdw / 2 - (tdx + tdw / 2)) <= 1, '双层水平中心必须严格对齐');
  assert.ok(Math.abs(fdy + fdh / 2 - (tdy + tdh / 2)) <= 1, '双层垂直中心必须严格对齐');

  // book_of_beast 保持单遍整图绘制
  drawCalls.length = 0;
  renderer._drawGiantbookOverlay(
    { active: true, key: 'book_of_beast', elapsedMs: 400, durationMs: 1200 },
    { width: 1280, height: 720 },
    { x: 0, y: 0, width: 1280, height: 720 },
    { giantbookImages: { book_of_beast: fakeImg } }
  );
  const beastDraws = drawCalls.filter((c) => c.op === 'drawImage' && c.img === fakeImg);
  assert.equal(beastDraws.length, 1, '恶魔 book_of_beast 必须保持单遍整图绘制');

  // 2. 传送光柱尺寸缩窄 + 8 类房间语义分色主题完整独立
  assert.ok(TELEPORT_BEAM_METRICS.fullWidthPx <= 50 && TELEPORT_BEAM_METRICS.shortWidthPx < TELEPORT_BEAM_METRICS.fullWidthPx);
  const eightThemes = [
    'holy_white',
    'treasure_gold',
    'shop_amber',
    'moon_blue',
    'red_secret',
    'boss_crimson',
    'glitch_violet',
    'ice_blue',
  ];
  const distinctOuterColors = new Set();
  for (const key of eightThemes) {
    assert.ok(TELEPORT_BEAM_THEMES[key], `缺少光柱主题 ${key}`);
    distinctOuterColors.add(TELEPORT_BEAM_THEMES[key].outer);
  }
  assert.equal(distinctOuterColors.size, 8, '8 类房间语义光柱必须具备各自独立配色');

  // 3. 水渍药丸 (#26 lemon / #39 brown_slip / #40 black_tar) 离屏染色 Effect_016_BloodPool.png + 大药丸进一步放大
  const fakeBloodFactory = createFakePixelCanvasFactory((data, w, h) => {
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const off = (y * w + x) * 4;
        if (x >= 10 && x < w - 10 && y >= 10 && y < h - 10) {
          data[off] = 190;
          data[off + 1] = 20;
          data[off + 2] = 20;
          data[off + 3] = 255;
        }
      }
    }
  });
  const bloodSheet = { naturalWidth: 448, naturalHeight: 192, complete: true };
  for (const kind of ['lemon', 'brown_slip', 'black_tar']) {
    const spec = PILL_PUDDLE_TINT_SPECS[kind];
    const baked = bakeTintedBloodPoolTile(bloodSheet, spec.defaultCrop, spec, fakeBloodFactory);
    assert.ok(baked && baked._pixels);
    // 角落透明像素保持 alpha=0
    assert.equal(baked._pixels[3], 0);
    // 中心不透明像素完成异色重染（不再是原版纯血红）
    const centerOff = (48 * 96 + 48) * 4;
    assert.equal(baked._pixels[centerOff + 3], 255);
    if (kind === 'lemon') {
      assert.ok(baked._pixels[centerOff] > 200 && baked._pixels[centerOff + 1] > 170, '柠檬派对必须呈鲜柠檬黄');
    } else if (kind === 'brown_slip') {
      assert.ok(baked._pixels[centerOff] > 80 && baked._pixels[centerOff] < 165 && baked._pixels[centerOff + 2] < 50, '泻药必须呈深褐');
    } else if (kind === 'black_tar') {
      assert.ok(baked._pixels[centerOff] < 60 && baked._pixels[centerOff + 1] < 65, '哪里不对必须呈墨黑');
    }
  }

  // _drawPillPuddles 有原版血泊贴图时走 drawImage（淘汰纯色 ellipse），且大药丸绘制宽度更大
  const puddleRenderer = new Renderer(canvas, {
    logicalWidth: 1280,
    logicalHeight: 720,
    dpr: 1,
    createOffscreenCanvas: fakeBloodFactory,
  });
  drawCalls.length = 0;
  puddleRenderer._drawPillPuddles(
    [
      { active: true, kind: 'lemon', x: 300, y: 400, radius: 78, isHorse: false, alpha: 1, variant: 0 },
      { active: true, kind: 'lemon', x: 600, y: 400, radius: 112, isHorse: true, alpha: 1, variant: 0 },
    ],
    { creepImage: bloodSheet }
  );
  const puddleDraws = drawCalls.filter((c) => c.op === 'drawImage');
  const ellipseDraws = drawCalls.filter((c) => c.op === 'ellipse');
  assert.equal(puddleDraws.length, 2, '有原版 Effect_016_BloodPool.png 时必须经离屏染色 drawImage 绘制');
  assert.equal(ellipseDraws.length, 0, '有血泊贴图时严禁回退纯色椭圆画法');
  const normalDrawW = puddleDraws[0].args[6];
  const horseDrawW = puddleDraws[1].args[6];
  assert.ok(horseDrawW > normalDrawW * 1.4, '大药丸水渍范围必须显著大于普通药丸');

  // 确认 pill_effects 与 app.js 传递 isHorse
  const p26Normal = [];
  const p26Horse = [];
  pillEffects.executePillEffect(
    { id: 26, isHorse: false },
    { spawnPuddle: (s) => p26Normal.push(s), applyTempEffect: () => {}, triggerExpression: () => {}, spawnParticles: () => {} }
  );
  pillEffects.executePillEffect(
    { id: 26, isHorse: true },
    { spawnPuddle: (s) => p26Horse.push(s), applyTempEffect: () => {}, triggerExpression: () => {}, spawnParticles: () => {} }
  );
  assert.equal(p26Normal[0].isHorse, false);
  assert.equal(p26Horse[0].isHorse, true);
  assert.ok(p26Horse[0].radius > p26Normal[0].radius);

  const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /isHorse:\s*Boolean\(s\.isHorse\)/);

  // 4. 严格红线：资产清单保持 163 项不变且 moms_random_pill 保持闲置
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);
  const randomPillEntry = manifest.V102_SFX_ASSET_MAPPINGS.find((e) => e.slot === 'moms_random_pill');
  assert.ok(randomPillEntry, 'moms_random_pill 清单项应保留在 manifest 中');
  const pillEffectsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'core', 'pill_effects.js'), 'utf8');
  assert.equal(pillEffectsSrc.includes('moms_random_pill'), false, 'moms_random_pill 必须保持闲置不被调用');
});

// =========================================================================
// Batch 2C-补 修复 1：顶部空间不足时羊皮纸横幅自动翻转至糖梅下方 + 双横幅向下叠放
// =========================================================================
test('Batch2C-6: 贴顶或变大时羊皮纸横幅自动翻转至糖梅下方且不压脸，双横幅向下叠放', () => {
  const { computePetVisualBounds, computeReminderHintRect } = rendererApi;
  const viewport = { width: 1280, height: 720 };
  const workArea = { x: 0, y: 20, width: 1280, height: 680 };
  const baseFrame = {
    visible: true,
    width: 64,
    height: 64,
    xPosition: 0,
    yPosition: -28,
    xPivot: 32,
    yPivot: 32,
    xScale: 100,
    yScale: 100,
    spriteScale: 1,
  };

  // 1. 屏幕中部空间充足时保持原头顶显示
  const midPet = {
    x: 640,
    y: 400,
    groundX: 640,
    groundY: 456,
    scale: 2,
    hitRadius: 44,
    tempScaleMultiplier: 1,
    anm2Frame: baseFrame,
  };
  const midBounds = computePetVisualBounds(midPet);
  const midRect = computeReminderHintRect(midPet, 220, 44, viewport, workArea);
  assert.equal(midRect.placement, 'top');
  assert.ok(midRect.y + midRect.height <= midBounds.visualTopY - 11, '顶部空间充足时应位于视觉顶边之上');

  // 2. 贴顶或临时变大（如 #12 力量 / #32 变大胶囊 / #43 咕噜！）导致顶部放不下时，自动翻转至糖梅下方
  const topGiantPet = {
    x: 640,
    y: 95,
    groundX: 640,
    groundY: 151,
    scale: 2,
    hitRadius: 44,
    tempScaleMultiplier: 1.65,
    anm2Frame: baseFrame,
  };
  const topGiantBounds = computePetVisualBounds(topGiantPet);
  const flippedPrimary = computeReminderHintRect(topGiantPet, 220, 44, viewport, workArea);
  const expectedAnchorBottom = Math.max(topGiantBounds.visualBottomY, topGiantBounds.groundY) + 12;
  assert.equal(flippedPrimary.placement, 'bottom', '顶部空间不足时必须自动翻转至底部展示');
  assert.ok(flippedPrimary.y >= Math.round(expectedAnchorBottom), '底部横幅必须位于视觉底边与脚底线下方，严禁压住脸部');
  assert.ok(flippedPrimary.y > topGiantBounds.visualBottomY, '翻转后的横幅不得与糖梅视觉框重叠');

  // 3. 双横幅同显（主横幅 extraLiftY=0 + 道具解锁副横幅 extraLiftY=58）翻转后必须向下叠加
  const flippedSecondary = computeReminderHintRect(topGiantPet, 180, 32, viewport, workArea, { extraLiftY: 58 });
  assert.equal(flippedSecondary.placement, 'bottom');
  assert.equal(flippedSecondary.y, flippedPrimary.y + 58, '底部模式下双横幅 extraLiftY 必须向下叠加');
  assert.ok(flippedSecondary.y >= flippedPrimary.y + flippedPrimary.height, '副横幅不得回顶压住主横幅或糖梅脸部');

  // 4. 底部安全夹紧（严禁超出 workArea.bottom - 8）
  const extremePet = {
    x: 640,
    y: 650,
    groundX: 640,
    groundY: 706,
    scale: 2,
    hitRadius: 44,
    extraLiftPx: 620,
    tempScaleMultiplier: 1.5,
    anm2Frame: baseFrame,
  };
  const bottomClamped = computeReminderHintRect(extremePet, 200, 44, viewport, workArea, { extraLiftY: 58 });
  assert.equal(bottomClamped.placement, 'bottom');
  assert.ok(bottomClamped.y <= workArea.y + workArea.height - 8 - 44, '底部模式必须做底部安全夹紧');
  assert.ok(bottomClamped.y >= workArea.y + 8);
});

// =========================================================================
// Batch 2C-补 修复 2：全传送光柱高饱和高对比度重调（#5/#60 皇帝纯血红、#19 月亮纯蓝）
// =========================================================================
test('Batch2C-7: 8 类传送光柱高饱和纯正色值与离屏像素着色校验（绝不洗白泛粉）', () => {
  const { TELEPORT_BEAM_THEMES, bakeTintedBeamTile, Renderer } = rendererApi;

  // 1. 核验 #5 / #60 皇帝均走 boss_crimson，#19 月亮走 moon_blue
  const checkCardTheme = (cardId) => {
    let seen = null;
    cardEffects.executeCardEffect(cardId, {
      teleport: (_mode, opts) => {
        seen = opts && opts.beamTheme;
      },
      spawnTeleportBeam: () => {},
      triggerSkill: () => {},
      playIntroDescend: () => {},
      applyTempEffect: () => {},
      spawnParticles: () => {},
      schedule: (_ms, fn) => fn(),
    });
    return seen;
  };
  assert.equal(checkCardTheme(5), 'boss_crimson');
  assert.equal(checkCardTheme(60), 'boss_crimson');
  assert.equal(checkCardTheme(19), 'moon_blue');

  // 2. 锁定 8 类纯正高对比主色与外晕
  assert.equal(TELEPORT_BEAM_THEMES.boss_crimson.main, '#DC0018');
  assert.equal(TELEPORT_BEAM_THEMES.boss_crimson.halo, '#8F0010');
  assert.equal(TELEPORT_BEAM_THEMES.red_secret.main, '#FF1428');
  assert.equal(TELEPORT_BEAM_THEMES.moon_blue.main, '#0055FF');
  assert.equal(TELEPORT_BEAM_THEMES.moon_blue.halo, '#0033CC');
  assert.equal(TELEPORT_BEAM_THEMES.treasure_gold.main, '#FFD800');
  assert.equal(TELEPORT_BEAM_THEMES.treasure_gold.halo, '#D9A300');
  assert.equal(TELEPORT_BEAM_THEMES.shop_amber.main, '#E67E00');
  assert.equal(TELEPORT_BEAM_THEMES.shop_amber.halo, '#B85C00');
  assert.equal(TELEPORT_BEAM_THEMES.holy_white.main, '#FFFFFF');
  assert.equal(TELEPORT_BEAM_THEMES.holy_white.halo, '#C8DCFF');
  assert.equal(TELEPORT_BEAM_THEMES.glitch_violet.main, '#9D1CFF');
  assert.equal(TELEPORT_BEAM_THEMES.ice_blue.main, '#00C8FF');

  // 3. 离屏对近白原版 crackthesky.png 像素着色：皇帝必须输出纯正血红、月亮必须输出极纯正蓝，绝不洗白
  const whiteBeamFactory = createFakePixelCanvasFactory((data, w, h) => {
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const off = (y * w + x) * 4;
        if (x >= 6 && x < w - 6) {
          // 模拟原版高白光柱（主体亮度 0.80，外缘 0.35）
          const v = x >= 10 && x < w - 10 ? 205 : 90;
          data[off] = v;
          data[off + 1] = v;
          data[off + 2] = v;
          data[off + 3] = 220;
        }
      }
    }
  });
  const fakeBeamImg = { naturalWidth: 256, naturalHeight: 256, complete: true };

  const crimsonTile = bakeTintedBeamTile(fakeBeamImg, 0, 0, 32, 32, TELEPORT_BEAM_THEMES.boss_crimson, whiteBeamFactory);
  assert.ok(crimsonTile && crimsonTile._pixels);
  assert.equal(crimsonTile._pixels[3], 0, '透明边必须保持 alpha=0');
  const midOff = (16 * 32 + 16) * 4;
  assert.ok(
    crimsonTile._pixels[midOff] >= 200 && crimsonTile._pixels[midOff + 1] <= 30 && crimsonTile._pixels[midOff + 2] <= 40,
    `皇帝光柱主像素必须为纯正血红，实际 rgb(${crimsonTile._pixels[midOff]},${crimsonTile._pixels[midOff + 1]},${crimsonTile._pixels[midOff + 2]})`
  );

  const moonTile = bakeTintedBeamTile(fakeBeamImg, 0, 0, 32, 32, TELEPORT_BEAM_THEMES.moon_blue, whiteBeamFactory);
  assert.ok(moonTile && moonTile._pixels);
  assert.ok(
    moonTile._pixels[midOff] <= 30 && moonTile._pixels[midOff + 1] <= 110 && moonTile._pixels[midOff + 2] >= 230,
    `月亮光柱主像素必须为极纯正蓝，实际 rgb(${moonTile._pixels[midOff]},${moonTile._pixels[midOff + 1]},${moonTile._pixels[midOff + 2]})`
  );

  // 4. _drawTeleportBeams 使用 source-over 绘制离屏染色图块与外光晕，杜绝 lighter 洗白
  const { canvas, ctx, drawCalls } = createMockCanvasAndCtx();
  const compositeModesUsed = [];
  let currentComposite = 'source-over';
  Object.defineProperty(ctx, 'globalCompositeOperation', {
    get() {
      return currentComposite;
    },
    set(v) {
      currentComposite = v;
      compositeModesUsed.push(v);
    },
  });
  const renderer = new Renderer(canvas, {
    logicalWidth: 1280,
    logicalHeight: 720,
    dpr: 1,
    createOffscreenCanvas: whiteBeamFactory,
  });
  renderer._drawTeleportBeams(
    [{ groundX: 400, groundY: 360, theme: 'boss_crimson', phase: 'arrive', ageMs: 140, durationMs: 420 }],
    { width: 1280, height: 720 },
    { crackTheSkyImage: fakeBeamImg }
  );
  assert.equal(compositeModesUsed.includes('lighter'), false, '传送光柱严禁使用会洗白主色的 lighter 叠加');
  const haloRect = drawCalls.find((c) => c.op === 'fillRect' && c.fillStyle === '#8F0010');
  assert.ok(haloRect, '应绘制克制的血红外光晕以保证浅色壁纸对比度');
  const beamDraw = drawCalls.find((c) => c.op === 'drawImage' && c.img && c.img._pixels);
  assert.ok(beamDraw, '有离屏能力时必须绘制高饱和染色后的离屏图块');
});

// =========================================================================
// Batch 2C-补 修复 3：传送底端 starFlash 按 4×3 图集单帧 32×32 裁切并同步染色
// =========================================================================
test('Batch2C-8: effect_023_starflash.png（128×96 = 4×3）严格按单帧 32×32 裁切并同步主题染色', () => {
  const { computeStarFlashFrameCrop, Renderer } = rendererApi;
  const realStarSheet = { naturalWidth: 128, naturalHeight: 96, complete: true };

  // 1. 精确校验 4×3 精灵表各进度单帧坐标
  const c0 = computeStarFlashFrameCrop(realStarSheet, 0.0);
  assert.deepEqual({ sx: c0.sx, sy: c0.sy, sw: c0.sw, sh: c0.sh, frameIdx: c0.frameIdx }, { sx: 0, sy: 0, sw: 32, sh: 32, frameIdx: 0 });
  const c3 = computeStarFlashFrameCrop(realStarSheet, 0.26);
  assert.deepEqual({ sx: c3.sx, sy: c3.sy, sw: c3.sw, sh: c3.sh, frameIdx: c3.frameIdx }, { sx: 96, sy: 0, sw: 32, sh: 32, frameIdx: 3 });
  const c6 = computeStarFlashFrameCrop(realStarSheet, 0.5);
  assert.deepEqual({ sx: c6.sx, sy: c6.sy, sw: c6.sw, sh: c6.sh, frameIdx: c6.frameIdx }, { sx: 64, sy: 32, sw: 32, sh: 32, frameIdx: 6 });
  const c11 = computeStarFlashFrameCrop(realStarSheet, 0.99);
  assert.deepEqual({ sx: c11.sx, sy: c11.sy, sw: c11.sw, sh: c11.sh, frameIdx: c11.frameIdx }, { sx: 96, sy: 64, sw: 32, sh: 32, frameIdx: 11 });

  // 2. 直接回退路径（无离屏 canvas）下 drawImage 必须传 (sx, sy, 32, 32) 而非 (0, 0, 128, 96)
  const { canvas: cFallback, drawCalls: fallbackCalls } = createMockCanvasAndCtx();
  const rFallback = new Renderer(cFallback, { logicalWidth: 1280, logicalHeight: 720, dpr: 1 });
  rFallback._drawTeleportBeams(
    [{ groundX: 400, groundY: 360, theme: 'moon_blue', phase: 'arrive', ageMs: 210, durationMs: 420 }],
    { width: 1280, height: 720 },
    { starFlashImage: realStarSheet }
  );
  const starFallbackDraw = fallbackCalls.find((c) => c.op === 'drawImage' && c.img === realStarSheet);
  assert.ok(starFallbackDraw, 'starFlash 必须参与绘制');
  assert.equal(starFallbackDraw.args[0], 64, '进度 0.5 对应第 6 帧 sx=64');
  assert.equal(starFallbackDraw.args[1], 32, '进度 0.5 对应第 6 帧 sy=32');
  assert.equal(starFallbackDraw.args[2], 32, '严禁将整张 128×96 图集直接绘制，sw 必须为 32');
  assert.equal(starFallbackDraw.args[3], 32, '严禁将整张 128×96 图集直接绘制，sh 必须为 32');

  // 3. 离屏高饱和染色路径下：裁切尺寸严格为 32×32，且像素同步染成当前光柱主题色（皇帝血红）
  const starPixelFactory = createFakePixelCanvasFactory((data, w, h) => {
    for (let i = 0; i < w * h; i += 1) {
      data[i * 4] = 220;
      data[i * 4 + 1] = 220;
      data[i * 4 + 2] = 220;
      data[i * 4 + 3] = 255;
    }
  });
  const { canvas: cTinted, drawCalls: tintedCalls } = createMockCanvasAndCtx();
  const rTinted = new Renderer(cTinted, {
    logicalWidth: 1280,
    logicalHeight: 720,
    dpr: 1,
    createOffscreenCanvas: starPixelFactory,
  });
  rTinted._drawTeleportBeams(
    [{ groundX: 500, groundY: 420, theme: 'boss_crimson', phase: 'arrive', ageMs: 210, durationMs: 420 }],
    { width: 1280, height: 720 },
    { starFlashImage: realStarSheet }
  );
  const starTintedDraw = tintedCalls.find((c) => c.op === 'drawImage' && c.img && c.img._pixels);
  assert.ok(starTintedDraw, '底端星闪应走离屏同主题高饱和染色');
  assert.equal(starTintedDraw.img.width, 32);
  assert.equal(starTintedDraw.img.height, 32);
  assert.equal(starTintedDraw.args[2], 32);
  assert.equal(starTintedDraw.args[3], 32);
  assert.ok(
    starTintedDraw.img._pixels[0] >= 200 && starTintedDraw.img._pixels[1] <= 40 && starTintedDraw.img._pixels[2] <= 45,
    '皇帝光柱底端星闪必须同步染成纯正血红'
  );
});
