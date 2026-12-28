/**
 * v1.0.2 Batch 4B 单元测试：
 *   1. pill_pool.js 生成（1..13 常规 / #14 金药丸 / #15 大药丸 1.35× 缩放标记）、抛物线落地弹跳与 pill_drop 音效、
 *      点击吞服、25s 超时（末 3s 闪烁淡出）回收、同屏上限与动态鼠标穿透命中目标清理；
 *   2. 金药丸（#14）连吃留场（80% 留场原地小跳并刷新 25s 超时）与上限 10 次 / 未命中消失；
 *   3. 桌面药丸单行羊皮纸横幅（[HUD 图标] [官中药丸效果名] + 首次纯红 #FF0000 新！）与桌面渲染回归；
 *   4. v102_drops.js 药丸自然掉落开启（招式/待机/喂食），严格拦截 fromPill:true / fromCard:true，
 *      且状态机 triggerPillSkill 携带 fromPill:true、零普通硬币掉落；
 *   5. Shift+F7 / Alt+F7 双保险开发热键门控（正式包零注册、绝不占 F9/F11、开发态正常派发 pill_random / pill_cycle）；
 *   6. 面板药丸图鉴（15 外形 + 50 效果极性标注、pocket_codex 实时同步、68 核心态安全降级零报错）。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { PillPool, PILL_POOL_DEFAULTS } = require('../src/pet/pill_pool.js');
const pillEffects = require('../src/core/pill_effects.js');
const v102Drops = require('../src/core/v102_drops.js');
const pocketCatalogCore = require('../src/core/pocket_catalog.js');
const { EventBus } = require('../src/core/event_bus.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { Renderer, computePillBannerLayout, computePillRenderMetrics } = require('../src/engine/renderer.js');
const basementUi = require('../src/panel/basement_ui.js');
const mainExports = require('../main.js');

const SKILLS_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));

function makeFull15PillCatalog() {
  const pill_colors = [];
  for (let c = 1; c <= 15; c += 1) {
    pill_colors.push({
      color_id: c,
      key: c === 14 ? 'gold-gold' : c === 15 ? 'horse-pill' : `color_${c}`,
      name_zh: c === 14 ? '金药丸' : c === 15 ? '大药丸' : `常规配色#${c}`,
      is_gold: c === 14,
      is_horse: c === 15,
      pickup_crop: { x: ((c - 1) % 4) * 32, y: Math.floor((c - 1) / 4) * 32, w: 32, h: 32 },
      hud_crop: { x: ((c - 1) % 4) * 16, y: Math.floor((c - 1) / 4) * 16, w: 16, h: 16 },
    });
  }
  const pill_effects = [];
  for (let e = 0; e < 50; e += 1) {
    const effMeta = pillEffects.getPillEffect(e);
    pill_effects.push({
      id: e,
      order: e + 1,
      name_en: effMeta.name_en,
      name_zh: effMeta.name_zh,
      description_en: '',
      description_zh: '',
      effect_class: '1+',
      polarity: effMeta.polarity,
    });
  }
  return pocketCatalogCore.buildPocketCatalogFromData({
    meta: { version: 2 },
    tarot_cards: [{ id: 1, order: 1, name_en: 'The Fool', name_zh: '0-愚者', crop: { x: 0, y: 0, w: 16, h: 24 } }],
    reverse_tarot_cards: [],
    pill_colors,
    pill_effects,
  });
}

function makeMockCanvas(w, h) {
  const ops = [];
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    filter: 'none',
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    arc(x, y, r) {
      ops.push({ type: 'arc', x, y, r });
    },
    fill() {},
    stroke() {},
    fillRect(x, y, rw, rh) {
      ops.push({ type: 'fillRect', x, y, rw, rh });
    },
    strokeRect() {},
    drawImage(_img, sx, sy, sw, sh, dx, dy, dw, dh) {
      ops.push({ type: 'drawImage', sx, sy, sw, sh, dx, dy, dw, dh });
    },
  };
  return {
    ops,
    canvas: {
      width: w,
      height: h,
      style: {},
      getContext: () => ctx,
    },
  };
}

test('Batch4B-1: PillPool 生成/落地弹跳/大药丸 1.35× 标记/点击吞服/25s 末 3s 闪烁回收/穿透清理', () => {
  const bus = new EventBus();
  const audioPlayed = [];
  const swallowedEvents = [];
  bus.on('audio:play', (p) => audioPlayed.push(p));
  bus.on('pill:swallow', (p) => swallowedEvents.push(p));

  const catalog = makeFull15PillCatalog();
  const pool = new PillPool({ eventBus: bus, pillEffects, random: () => 0.4 });
  const viewport = { width: 1280, height: 720 };
  const workArea = { x: 0, y: 0, width: 1280, height: 680 };

  // 1. 生成常规药丸 (#3)、金药丸 (#14)、大药丸 (#15)
  const regSlot = pool.spawnPill({
    colorId: 3,
    effectId: 7,
    catalog,
    originX: 400,
    originY: 300,
    targetX: 460,
    targetY: 320,
    workArea,
    viewport,
    assetsAvailable: true,
  });
  const goldSlot = pool.spawnPill({
    colorId: 14,
    catalog,
    originX: 400,
    originY: 300,
    targetX: 540,
    targetY: 320,
    workArea,
    viewport,
    assetsAvailable: true,
  });
  const horseSlot = pool.spawnPill({
    colorId: 15,
    effectId: 0,
    catalog,
    originX: 400,
    originY: 300,
    targetX: 620,
    targetY: 320,
    workArea,
    viewport,
    assetsAvailable: true,
  });

  assert.ok(regSlot && goldSlot && horseSlot);
  assert.equal(pool.getActivePillCount(), 3);
  assert.equal(regSlot.visualScale, 1.0);
  assert.equal(regSlot.hitRadius, 32);
  assert.equal(goldSlot.isGold, true);
  assert.equal(goldSlot.visualScale, 1.0);
  assert.equal(goldSlot.hitRadius, 32);
  assert.equal(horseSlot.isHorse, true);
  assert.equal(horseSlot.visualScale, PILL_POOL_DEFAULTS.horseVisualScale);
  assert.equal(horseSlot.visualScale, 1.35);
  assert.equal(horseSlot.hitRadius, 42);
  assert.ok(horseSlot.hitRadius > regSlot.hitRadius, 'horse pill should have larger hit radius');

  // 校验放大后常规/金/大药丸绘制像素尺寸（常规/金 64×64、大药丸 86×86）
  const regMetrics = computePillRenderMetrics(regSlot);
  const goldMetrics = computePillRenderMetrics(goldSlot);
  const horseMetrics = computePillRenderMetrics(horseSlot);
  assert.equal(regMetrics.drawW, 64);
  assert.equal(regMetrics.drawH, 64);
  assert.equal(goldMetrics.drawW, 64);
  assert.equal(goldMetrics.drawH, 64);
  assert.equal(horseMetrics.drawW, 86);
  assert.equal(horseMetrics.drawH, 86);

  // 第 4 颗被同屏上限 3 拦截
  assert.equal(
    pool.spawnPill({ colorId: 1, catalog, originX: 400, originY: 300, workArea, viewport, assetsAvailable: true }),
    null
  );

  // 2. 推进落地抛物线（600ms）：触地播放 pill_drop 并进入 idle，同时支持悬停命中
  for (let i = 0; i < 15; i += 1) {
    pool.update(40, i * 40);
  }
  assert.ok(audioPlayed.some((a) => a.name === 'pill_drop'), 'landing must emit pill_drop sfx');
  assert.equal(regSlot.phase, 'idle');
  assert.equal(pool.getHitTargets().length, 3);

  pool.updateHover({ inside: true, x: horseSlot.x, y: horseSlot.y - 10 });
  assert.equal(horseSlot.hovered, true);
  assert.equal(regSlot.hovered, false);

  // 3. 点击吞服大药丸 (#15, effect #0 剧毒臭屁)：带 fromPill:true、2x 奖励、fart_mega 音效，立刻移出命中池
  const horseRes = pool.swallowPillAt(horseSlot.x, horseSlot.y - 10, 1000);
  assert.ok(horseRes && horseRes.ok);
  assert.equal(horseRes.isHorse, true);
  assert.equal(horseRes.fromPill, true);
  assert.equal(horseRes.consumed, true);
  assert.equal(horseRes.resolved.sfx, 'fart_mega');
  assert.equal(horseRes.resolved.reward.vitality, pillEffects.getPillEffect(0).reward.vitality * 2);
  assert.equal(swallowedEvents.length, 1);
  assert.equal(pool.getActivePillCount(), 2);
  assert.equal(pool.getHitTargets().length, 2);

  // 4. 推进常规药丸至 23s（末 3s 闪烁淡出），再推进过 25s 彻底回收不残留穿透目标
  for (let i = 0; i < 575; i += 1) {
    pool.update(40, 2000 + i * 40);
  }
  assert.equal(regSlot.active, true);
  assert.ok(regSlot.alpha < 1, 'pill must fade during final 3 seconds');

  for (let i = 0; i < 80; i += 1) {
    pool.update(40, 30000 + i * 40);
  }
  assert.equal(pool.getActivePillCount(), 0);
  assert.equal(pool.getHitTargets().length, 0, 'expired pills must not leave stale mouse-passthrough targets');
});

test('Batch4B-2: 金药丸（#14）一键吞服即消失 + 3–5 效果不重复连发队列（850ms 间隔）+ 定时器清理防泄漏', () => {
  const catalog = makeFull15PillCatalog();
  let stepSeed = 0;
  const seqRandom = () => {
    stepSeed += 1;
    // 第 1 次决定数量（0.5 -> 4 个），后续抽互不重复效果 ID
    return stepSeed === 1 ? 0.5 : ((stepSeed * 0.137) % 0.99);
  };
  const pool = new PillPool({ pillEffects, random: seqRandom });
  const viewport = { width: 1280, height: 720 };
  const workArea = { x: 0, y: 0, width: 1280, height: 680 };

  const gold = pool.spawnPill({
    colorId: 14,
    catalog,
    originX: 400,
    originY: 300,
    targetX: 450,
    targetY: 300,
    workArea,
    viewport,
    assetsAvailable: true,
  });
  for (let i = 0; i < 15; i += 1) pool.update(40, i * 40);
  assert.equal(gold.phase, 'idle');
  assert.equal(pool.getActivePillCount(), 1);

  // 1. 点击金药丸 1 次立刻吞服并从桌面与命中池消失，返回 3–5 个不重复效果队列
  const swallowed = pool.swallowPillAt(gold.x, gold.y - 10, 2000);
  assert.ok(swallowed && swallowed.ok);
  assert.equal(swallowed.isGold, true);
  assert.equal(swallowed.consumed, true);
  assert.equal(swallowed.survived, false);
  assert.equal(pool.getActivePillCount(), 0, 'gold pill must immediately leave desktop after 1 click');
  assert.equal(pool.getHitTargets().length, 0);
  assert.ok(Array.isArray(swallowed.burstQueue));
  assert.ok(swallowed.burstQueue.length >= 3 && swallowed.burstQueue.length <= 5);
  assert.equal(swallowed.burstIntervalMs, 850);
  assert.equal(
    new Set(swallowed.burstQueue.map((q) => q.effectId)).size,
    swallowed.burstQueue.length,
    'burst queue must not duplicate effects within a single round'
  );

  // 2. 验证 PillBurstRunner：第 1 个立即触发，其余按 850ms 依次触发并点亮全部图鉴
  const scheduled = [];
  let nextTimerId = 1;
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId;
    nextTimerId += 1;
    scheduled.push({ id, fn, ms, cleared: false });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const found = scheduled.find((t) => t.id === id);
    if (found) found.cleared = true;
  };

  const runner = new pillEffects.PillBurstRunner({
    setTimeoutFn: fakeSetTimeout,
    clearTimeoutFn: fakeClearTimeout,
    defaultIntervalMs: 850,
  });

  const firedSteps = [];
  let cfg = mainExports.sanitizeBusinessConfig({});
  runner.start(swallowed.burstQueue, (step) => {
    firedSteps.push(step);
    const colRes = mainExports.handleCollectPocketPillInMain(
      { colorId: step.collectColorId, effectId: step.collectEffectId },
      { dryRun: true, config: cfg }
    );
    assert.equal(colRes.ok, true);
    cfg = Object.assign({}, cfg, { pocket_codex: colRes.pocket_codex });
    pool.showBanner({
      colorId: step.collectColorId,
      effectId: step.collectEffectId,
      nameZh: step.name_zh,
      progressLabel: step.progressLabel,
      polarity: step.polarity,
      isGold: true,
      hudCrop: swallowed.hudCrop,
      isNew: colRes.isNewColor || colRes.isNewEffect,
    });
  });

  // 第 1 个立即同步触发，其余 N-1 个按 850ms / 1700ms / ... 排程
  assert.equal(firedSteps.length, 1);
  assert.equal(pool.getBannerState().progressLabel, `(1/${swallowed.burstQueue.length})`);
  assert.equal(scheduled.length, swallowed.burstQueue.length - 1);
  for (let i = 0; i < scheduled.length; i += 1) {
    assert.equal(scheduled[i].ms, (i + 1) * 850);
    scheduled[i].fn();
  }
  assert.equal(firedSteps.length, swallowed.burstQueue.length);
  assert.equal(runner.isActive(), false);
  assert.deepEqual(cfg.pocket_codex.collected_pill_color_ids, [14]);
  assert.equal(cfg.pocket_codex.collected_pill_effect_ids.length, swallowed.burstQueue.length);

  // 3. 中途触发新金药丸或调用 destroy()/cancel()：必须立刻清理全部旧定时器防泄漏
  const q1 = pillEffects.buildGoldPillBurstQueue({ count: 5, effectIds: [0, 1, 2, 3, 4] }).queue;
  const q2 = pillEffects.buildGoldPillBurstQueue({ count: 3, effectIds: [10, 11, 12] }).queue;
  const runLog = [];
  const startTimerCount = scheduled.length;
  runner.start(q1, (s) => runLog.push(`q1:${s.effectId}`));
  assert.equal(runLog.length, 1);
  assert.equal(runner.getPendingCount(), 4);

  // 未等 q1 跑完，立即启动 q2 -> q1 的 4 个待触发定时器必须全部被 clearTimeout
  runner.start(q2, (s) => runLog.push(`q2:${s.effectId}`));
  const q1Timers = scheduled.slice(startTimerCount, startTimerCount + 4);
  assert.equal(q1Timers.every((t) => t.cleared === true), true, 'starting a new burst must cancel all prior timers');
  assert.equal(runner.getPendingCount(), 2);

  // 模拟窗口销毁清理 -> q2 剩余定时器必须全部清零且不再执行回调
  const cancelled = runner.destroy();
  assert.equal(cancelled, 2);
  assert.equal(runner.isActive(), false);
  assert.equal(runner.getPendingCount(), 0);
  const countBeforeStaleFire = runLog.length;
  for (let i = startTimerCount; i < scheduled.length; i += 1) {
    if (!scheduled[i].cleared) scheduled[i].fn();
  }
  assert.equal(runLog.length, countBeforeStaleFire);
});

test('Batch4B-3: 桌面药丸单行羊皮纸横幅（[HUD 图标] [官中药丸效果名] + 纯红 #FF0000 新！）与实体绘制', () => {
  const drawnTexts = [];
  const drawnImages = [];
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    filter: 'none',
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    arc() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
      drawnImages.push({ img, sx, sy, sw, sh, dx, dy, dw, dh });
    },
  };
  const canvas = { width: 800, height: 600, style: {}, getContext: () => ctx };
  const renderer = new Renderer(canvas);
  const bmfont = {
    hasGlyph: (ch) => ch === '新' || ch === '！',
    measureText: (str) => ({ width: str.length * 10, height: 14, lineHeight: 14 }),
    drawText(_c, text, tx, ty, opts) {
      drawnTexts.push({ text, tx, ty, color: opts && opts.color });
    },
  };
  const hudImg = { id: 'uiCardspills', complete: true, naturalWidth: 256, naturalHeight: 256 };
  const pickupImg = { id: 'pillPickup', complete: true, naturalWidth: 256, naturalHeight: 256 };

  const layoutNew = computePillBannerLayout(
    { effectId: 0, nameZh: '剧毒臭屁', progressLabel: '(1/4)', isNew: true },
    bmfont,
    true
  );
  const layoutDup = computePillBannerLayout({ effectId: 0, nameZh: '剧毒臭屁', isNew: false }, bmfont, true);
  assert.equal(layoutNew.boxH, 52);
  assert.equal(layoutNew.titleStr, '剧毒臭屁 (1/4)');
  assert.equal(layoutNew.badgeColor, '#FF0000');
  assert.equal(layoutNew.badgeStr, '新！');
  assert.equal(layoutDup.badgeStr, '');

  renderer.render(
    {
      viewport: { width: 800, height: 600 },
      workArea: { x: 0, y: 0, width: 800, height: 600 },
      pet: { x: 400, y: 300, scale: 2, visible: false },
      pills: [
        {
          active: true,
          colorId: 1,
          isGold: false,
          isHorse: false,
          visualScale: 1.0,
          scale: 2,
          x: 340,
          y: 320,
          zOffset: 0,
          alpha: 1,
          blinkHidden: false,
          phase: 'idle',
          pickupCrop: { x: 0, y: 0, w: 32, h: 32 },
        },
        {
          active: true,
          colorId: 15,
          isGold: false,
          isHorse: true,
          visualScale: 1.35,
          scale: 2,
          x: 420,
          y: 320,
          zOffset: 0,
          alpha: 1,
          blinkHidden: false,
          phase: 'idle',
          pickupCrop: { x: 128, y: 0, w: 32, h: 32 },
        },
      ],
      pillBanner: {
        active: true,
        colorId: 14,
        effectId: 0,
        nameZh: '剧毒臭屁',
        progressLabel: '(1/4)',
        polarity: 'positive',
        isGold: true,
        isHorse: false,
        hudCrop: { x: 0, y: 160, w: 16, h: 16 },
        pickupCrop: { x: 128, y: 0, w: 32, h: 32 },
        isNew: true,
        alpha: 1,
      },
      assets: {
        bmfont,
        pillImages: { pickup: pickupImg, uiCardspills: hudImg },
      },
    },
    { isVisible: () => false, render() {} }
  );

  // 横幅使用 uiCardspills 的 hud_crop 绘制；常规药丸 64×64、大药丸 86×86（32×2×1.35）
  assert.ok(drawnImages.some((d) => d.img === hudImg && d.sx === 0 && d.sy === 160));
  const regDraw = drawnImages.find((d) => d.img === pickupImg && d.sx === 0);
  assert.ok(regDraw && regDraw.dw === 64 && regDraw.dh === 64, 'regular pill must render at 64x64');
  const horseDraw = drawnImages.find((d) => d.img === pickupImg && d.sx === 128);
  assert.ok(horseDraw && horseDraw.dw === 86 && horseDraw.dh === 86, 'horse pill must render at 86x86 (1.35x regular)');
  assert.equal(drawnTexts.length, 2);
  assert.equal(drawnTexts[0].text, '剧毒臭屁 (1/4)');
  assert.equal(drawnTexts[1].text, '新！');
  assert.equal(drawnTexts[1].color, '#FF0000');
});

test('Batch4B-4: v102_drops 药丸自然掉落开启 + 拦截 fromPill/fromCard + 状态机 triggerPillSkill 防套娃', () => {
  assert.equal(v102Drops.DEFAULT_DROP_TABLE.pill.enabled, true);
  assert.equal(v102Drops.DEFAULT_DROP_TABLE.pill.baseRate, 0.1);
  assert.equal(v102Drops.DEFAULT_DROP_TABLE.pill.maxActive, 3);

  const fullAssets = { golden_penny: true, lucky_penny: true, card: true, pill: true, mega_troll_bomb: true };

  // 招式/待机/喂食自然命中 pill 区间（[0.18, 0.28)）均正常掉落且抑制普通币
  const skillPill = new v102Drops.V102DropEngine({ random: () => 0.22 }).rollSingleDrop('slam', {
    dailyLuck: 0,
    availableAssets: fullAssets,
  });
  assert.equal(skillPill.drop, 'pill');
  assert.equal(skillPill.suppressNormalCoin, true);

  const idlePill = new v102Drops.V102DropEngine({ random: () => 0.22 }).rollSingleDrop('idle_action', {
    dailyLuck: 0,
    availableAssets: fullAssets,
  });
  assert.equal(idlePill.drop, 'pill');

  const happyPill = new v102Drops.V102DropEngine({ random: () => 0.75 }).rollSingleDrop('happy', {
    dailyLuck: 0,
    availableAssets: fullAssets,
  });
  assert.equal(happyPill.drop, 'pill');

  // 严格拦截 fromPill:true 与 fromCard:true 防套娃
  const zeroEngine = new v102Drops.V102DropEngine({ random: () => 0.22 });
  for (const act of ['slam', 'spin', 'bounce', 'happy', 'idle_action']) {
    for (const flag of [{ fromPill: true }, { fromCard: true }]) {
      const blocked = zeroEngine.rollSingleDrop(act, Object.assign({ availableAssets: fullAssets }, flag));
      assert.equal(blocked.drop, null);
      assert.equal(blocked.blockedReason, 'excluded_action');
      assert.equal(blocked.suppressNormalCoin, true);
    }
  }

  // PetStateMachine.triggerPillSkill 携带 fromPill:true 且绝不产普通硬币
  const bus = new EventBus();
  const stateChanges = [];
  let spawnedCoins = 0;
  bus.on('pet:state_change', (e) => stateChanges.push(e));
  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_CONFIG,
    onSpawnCoin: () => {
      spawnedCoins += 1;
    },
  });
  assert.equal(sm.triggerPillSkill('slam', null, 1000), true);
  const slamEvt = stateChanges.find((e) => e.to === 'slam');
  assert.ok(slamEvt && slamEvt.fromPill === true);
  for (let i = 0; i < 60; i += 1) sm.update(33, 1000 + i * 33);
  assert.equal(spawnedCoins, 0, 'pill-triggered skill must NEVER spawn normal coins');
});

test('Batch4B-5: Shift+F7 / Alt+F7 双保险热键门控（正式包零注册、绝不占 F9/F11、开发态正常派发）', () => {
  const byAcc = new Map(mainExports.DEV_TRIGGER_BINDINGS.map((b) => [b.accelerator, b.kind]));
  assert.equal(byAcc.get('Shift+F7'), 'pill_random');
  assert.equal(byAcc.get('Alt+F7'), 'pill_cycle');
  assert.equal(byAcc.has('F9'), false);
  assert.equal(byAcc.has('F11'), false);

  // 正式打包态（isPackaged: true）：即便注入 BABY_PLUM_ENABLE_DEV_TRIGGERS=1 也绝对零注册
  const prodRegistered = [];
  const prodRes = mainExports.registerGlobalHotkeys({
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    globalShortcut: {
      register(acc) {
        prodRegistered.push(acc);
        return true;
      },
    },
    log: () => {},
    warn: () => {},
  });
  assert.equal(prodRes.devEnabled, false);
  assert.deepEqual(prodRegistered, ['F9']);

  // 开发态（!isPackaged && BABY_PLUM_ENABLE_DEV_TRIGGERS=1）：注册 Shift+F7 与 Alt+F7 并正确派发 IPC
  const handlers = new Map();
  const sent = [];
  const fakeWin = {
    isDestroyed: () => false,
    webContents: { send: (ch, payload) => sent.push({ ch, payload }) },
  };
  const devRes = mainExports.registerGlobalHotkeys({
    isPackaged: false,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    globalShortcut: {
      register(acc, fn) {
        handlers.set(acc, fn);
        return true;
      },
    },
    getMainWindow: () => fakeWin,
    log: () => {},
    warn: () => {},
  });
  assert.equal(devRes.devEnabled, true);
  assert.equal(typeof handlers.get('Shift+F7'), 'function');
  assert.equal(typeof handlers.get('Alt+F7'), 'function');

  handlers.get('Shift+F7')();
  handlers.get('Alt+F7')();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].ch, mainExports.CHANNELS.DEV_TRIGGER);
  assert.equal(sent[0].payload.kind, 'pill_random');
  assert.equal(sent[1].ch, mainExports.CHANNELS.DEV_TRIGGER);
  assert.equal(sent[1].payload.kind, 'pill_cycle');
});

test('Batch4B-6: 面板药丸图鉴渲染（15 外形 + 50 效果极性标注）、pocket_codex 实时同步与 68 核心降级', () => {
  const catalog = makeFull15PillCatalog();

  // 1. 15 种外形槽位包含真实 #14 金药丸与 #15 大药丸裁切框
  const slots = basementUi.buildPillAppearanceSlots(catalog.pill_colors);
  assert.equal(slots.length, 15);
  assert.equal(slots[13].color_id, 14);
  assert.equal(slots[13].reserved, false);
  assert.ok(slots[13].hud_crop && slots[13].pickup_crop);
  assert.equal(slots[14].color_id, 15);
  assert.equal(slots[14].reserved, false);
  assert.ok(slots[14].hud_crop && slots[14].pickup_crop);

  // 2. 初始状态 -> 模拟吞服经由 handleCollectPocketPillInMain 同步 pocket_codex
  const initialVm = basementUi.buildPillCodexViewModel(catalog, {}, pillEffects);
  assert.equal(initialVm.ready, true);
  assert.equal(initialVm.appearanceHeader, '已收集 0 / 15');
  assert.equal(initialVm.effectHeader, '已收集 0 / 50');
  assert.equal(initialVm.appearances[13].displayTitle, '#14 ???');
  assert.equal(initialVm.effects[0].displayName, '???');
  assert.equal(initialVm.effects[0].polarityLabel, '中');
  assert.equal(initialVm.effects[2].polarityLabel, '正');

  const baseCfg = mainExports.sanitizeBusinessConfig({});
  const afterGold = mainExports.handleCollectPocketPillInMain(
    { colorId: 14, effectId: 0 },
    { dryRun: true, config: baseCfg }
  );
  const afterHorse = mainExports.handleCollectPocketPillInMain(
    { colorId: 15, effectId: 1 },
    { dryRun: true, config: Object.assign({}, baseCfg, { pocket_codex: afterGold.pocket_codex }) }
  );

  const syncedVm = basementUi.buildPillCodexViewModel(catalog, afterHorse.pocket_codex, pillEffects);
  assert.equal(syncedVm.appearanceHeader, '已收集 2 / 15');
  assert.equal(syncedVm.effectHeader, '已收集 2 / 50');
  assert.equal(syncedVm.appearances[13].collected, true);
  assert.equal(syncedVm.appearances[13].displayTitle, '#14 金药丸');
  assert.equal(syncedVm.appearances[14].collected, true);
  assert.equal(syncedVm.appearances[14].displayTitle, '#15 大药丸');
  assert.equal(syncedVm.effects[0].collected, true);
  assert.equal(syncedVm.effects[0].displayName, '剧毒臭屁');
  assert.ok(syncedVm.effects[0].displayDesc.length > 0);
  assert.equal(syncedVm.effects[1].collected, true);
  assert.equal(syncedVm.effects[1].polarityLabel, '负');
  assert.equal(syncedVm.effects[2].collected, false);
  assert.equal(syncedVm.effects[2].displayName, '???');

  // 3. Canvas 渲染验证：外形 15 格使用 uiCardspills (hud_crop)，效果 50 格按极性渲染两页
  const fakeHud = { complete: true, naturalWidth: 256, naturalHeight: 256 };
  const fakePickup = { complete: true, naturalWidth: 256, naturalHeight: 256 };
  const appCanvas = makeMockCanvas(288, 150);
  const appDraw = basementUi.drawPillAppearanceGrid(appCanvas.canvas, {
    slots,
    collectedColorIds: afterHorse.pocket_codex.collected_pill_color_ids,
    images: { uiCardspills: fakeHud, pillPickup: fakePickup },
  });
  assert.equal(appDraw.rendered, 15);
  assert.equal(appDraw.usedHudAtlas, true);

  const effPage1 = basementUi.paginateCodexItems(catalog.pill_effects, 1);
  const effPage2 = basementUi.paginateCodexItems(catalog.pill_effects, 2);
  const effCanvas1 = makeMockCanvas(288, 160);
  const effDraw1 = basementUi.drawPillEffectsGridPage(effCanvas1.canvas, {
    effects: effPage1.items,
    pillColors: catalog.pill_colors,
    collectedEffectIds: afterHorse.pocket_codex.collected_pill_effect_ids,
    images: { pillPickup: fakePickup },
  });
  assert.equal(effDraw1.rendered, 45);
  assert.ok(effDraw1.polarityCounts.positive > 0);
  assert.ok(effDraw1.polarityCounts.negative > 0);
  assert.ok(effDraw1.polarityCounts.neutral > 0);
  const effCanvas2 = makeMockCanvas(288, 160);
  const effDraw2 = basementUi.drawPillEffectsGridPage(effCanvas2.canvas, {
    effects: effPage2.items,
    pillColors: catalog.pill_colors,
    collectedEffectIds: afterHorse.pocket_codex.collected_pill_effect_ids,
    images: { pillPickup: fakePickup },
  });
  assert.equal(effDraw2.rendered, 5);

  // 4. 68 核心态安全降级：无 pocket_catalog、无图片时零报错且给出补全素材提示
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b4b-core68-'));
  try {
    const missingCat = pocketCatalogCore.loadPocketCatalog({ userDataDir: tmpDir });
    assert.equal(missingCat, null);
    const degradedVm = basementUi.buildPillCodexViewModel(missingCat, {}, pillEffects);
    assert.equal(degradedVm.ready, false);
    assert.ok(degradedVm.degradedHint.includes('补全扩展素材'));
    const degradedCanvas = makeMockCanvas(288, 150);
    const degradedDraw = basementUi.drawPillAppearanceGrid(degradedCanvas.canvas, {
      slots: basementUi.buildPillAppearanceSlots([]),
      collectedColorIds: [],
      images: {},
    });
    assert.equal(degradedDraw.rendered, 15);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
