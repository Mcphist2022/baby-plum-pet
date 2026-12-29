'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SKILLS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const { EventBus } = require('../src/core/event_bus.js');
const {
  Renderer,
  FLY_ORBITAL_DARK_FILTER,
  BLUE_SPIDER_TINT_FILTER,
  ISAAC_GAME_FONT_STACK,
  computeOverlayBadgeParchmentLayout,
} = require('../src/engine/renderer.js');
const { CompanionPool, COMPANION_META, COMPANION_POOL_DEFAULTS } = require('../src/pet/companion_pool.js');
const { BombPool, BOMB_DEFAULTS } = require('../src/engine/bomb_pool.js');
const { BulletPool } = require('../src/engine/bullet_pool.js');
const { CardPool } = require('../src/engine/card_pool.js');
const pillEffects = require('../src/core/pill_effects.js');
const cardEffects = require('../src/core/card_effects.js');
const economyCore = require('../src/core/economy.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { CHEST_LOOT_STAGGER_MS, scheduleChestLootSequence } = require('../src/app.js');
const manifest = require('../src/core/isaac_asset_manifest.js');
const buildDist = require('../scripts/build_dist.js');
const mainExports = require('../main.js');

function makeMockCanvas(width = 1280, height = 720) {
  const ops = [];
  const stateStack = [];
  const ctx = {
    imageSmoothingEnabled: false,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    filter: 'none',
    save() {
      stateStack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        globalAlpha: this.globalAlpha,
        font: this.font,
        filter: this.filter,
      });
      ops.push({ op: 'save' });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) {
        this.fillStyle = prev.fillStyle;
        this.strokeStyle = prev.strokeStyle;
        this.globalAlpha = prev.globalAlpha;
        this.font = prev.font;
        this.filter = prev.filter;
      }
      ops.push({ op: 'restore' });
    },
    setTransform() {},
    clearRect() {},
    translate(x, y) {
      ops.push({ op: 'translate', x, y });
    },
    rotate(rad) {
      ops.push({ op: 'rotate', rad });
    },
    scale(x, y) {
      ops.push({ op: 'scale', x, y });
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc(x, y, r) {
      ops.push({ op: 'arc', x, y, r });
    },
    ellipse() {},
    fill() {
      ops.push({ op: 'fill', fillStyle: this.fillStyle });
    },
    stroke() {
      ops.push({ op: 'stroke', strokeStyle: this.strokeStyle });
    },
    fillRect(x, y, w, h) {
      ops.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle });
    },
    strokeRect(x, y, w, h) {
      ops.push({ op: 'strokeRect', x, y, w, h, strokeStyle: this.strokeStyle });
    },
    fillText(text, x, y) {
      ops.push({ op: 'fillText', text, x, y, font: this.font, fillStyle: this.fillStyle });
    },
    drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
      ops.push({ op: 'drawImage', img, sx, sy, sw, sh, dx, dy, dw, dh, filter: this.filter });
    },
  };
  return {
    ops,
    ctx,
    canvas: {
      width,
      height,
      style: {},
      getContext() {
        return ctx;
      },
    },
  };
}

function makeSequenceRng(seq) {
  let idx = 0;
  return () => {
    const v = seq[idx % seq.length];
    idx += 1;
    return v;
  };
}

test('Batch7-1: 药丸 ???/Zzz 原版游戏字体羊皮纸铭牌 + 漂亮苍蝇染黑对齐攻击苍蝇 + 大量滋生蓝苍蝇与亮蓝蜘蛛', () => {
  // 1. ??? 与 Zzz 布局与 BMFont / 羊皮纸渲染（彻底告别裸 monospace）
  const bmDrawCalls = [];
  const fakeBmFont = {
    measureText(text, opts) {
      const s = (opts && opts.scale) || 1;
      return { width: Math.ceil(String(text).length * 11 * s), height: Math.ceil(16 * s) };
    },
    drawText(_ctx, text, x, y, opts) {
      bmDrawCalls.push({ text, x, y, opts });
    },
  };
  const paperImg = { tag: 'ui_prompt_rebirth', width: 512, height: 512, naturalWidth: 512, naturalHeight: 512 };

  for (const [badge, expectedText] of [
    ['amnesia_q', '???'],
    ['sleepy_zzz', 'Zzz'],
  ]) {
    const layout = computeOverlayBadgeParchmentLayout(badge, fakeBmFont, 1);
    assert.equal(layout.text, expectedText);
    assert.equal(layout.fontStack, ISAAC_GAME_FONT_STACK);
    assert.ok(layout.boxW >= 38 && layout.boxH >= 24);

    // 有 BMFont + 羊皮纸贴图时走 drawTornPaperNineSlice + bmfont.drawText
    bmDrawCalls.length = 0;
    const mock = makeMockCanvas(800, 600);
    const renderer = new Renderer(mock.canvas);
    renderer.render({
      viewport: { width: 800, height: 600 },
      pet: { x: 400, y: 300, scale: 2, visible: true, tempOverlayBadge: badge },
      assets: { bmfont: fakeBmFont, uiPromptRebirthImage: paperImg },
    });
    assert.ok(
      mock.ops.some((o) => o.op === 'drawImage' && o.img === paperImg),
      `${badge} must draw torn-paper nine-slice parchment`
    );
    assert.ok(
      bmDrawCalls.some((c) => c.text === expectedText),
      `${badge} must render "${expectedText}" via Isaac BMFont`
    );
    assert.equal(
      mock.ops.some((o) => o.op === 'fillText' && /monospace/i.test(String(o.font))),
      false,
      `${badge} must NEVER fall back to bare monospace`
    );

    // 无 BMFont 时回退到已加载原版游戏字体栈（IsaacPixelCJK），依然不画 monospace
    const mockNoBm = makeMockCanvas(800, 600);
    const rendererNoBm = new Renderer(mockNoBm.canvas);
    rendererNoBm.render({
      viewport: { width: 800, height: 600 },
      pet: { x: 400, y: 300, scale: 2, visible: true, tempOverlayBadge: badge },
      assets: { uiPromptRebirthImage: paperImg },
    });
    const textOp = mockNoBm.ops.find((o) => o.op === 'fillText' && o.text === expectedText);
    assert.ok(textOp, `${badge} fallback must still draw "${expectedText}"`);
    assert.ok(textOp.font.includes('IsaacPixelCJK'), `${badge} fallback font must use IsaacPixelCJK`);
    assert.equal(/monospace/i.test(textOp.font), false);
  }

  // 切药丸 / reset() 100% 清除 overlayBadge
  const pillCtrl = new pillEffects.PillTempEffectController();
  pillCtrl.applyPatch({ overlayBadge: 'amnesia_q', overlayDurationMs: 6000 });
  assert.equal(pillCtrl.getState().overlayBadge, 'amnesia_q');
  pillCtrl.applyPatch({ overlayBadge: 'sleepy_zzz', overlayDurationMs: 8000 });
  assert.equal(pillCtrl.getState().overlayBadge, 'sleepy_zzz');
  pillCtrl.reset();
  assert.equal(pillCtrl.getState().overlayBadge, null);

  // 2. 漂亮苍蝇（fly_orbital）复用攻击苍蝇骨架/贴图并染深炭黑；#34 大量滋生复用蓝苍蝇（attack_fly）；蓝蜘蛛强化亮蓝染色
  assert.equal(COMPANION_META.fly_orbital.anm2Key, 'attack_fly');
  assert.equal(COMPANION_META.fly_orbital.spriteSheet, 'attackFlySheet');
  assert.equal(COMPANION_META.fly_orbital.tintDark, true);
  assert.equal(COMPANION_META.blue_spider.tintBlue, true);

  const spawned34 = [];
  const res34 = pillEffects.executePillEffect(34, {
    spawnCompanion: (kind, opts) => spawned34.push({ kind, opts }),
    spawnSmoke: () => {},
    spawnParticles: () => {},
    playSfx: () => {},
    schedule: (_ms, fn) => fn(),
  });
  assert.equal(res34.ok, true);
  assert.ok(spawned34.some((s) => s.kind === 'poop' && s.opts.fromPill === true));
  assert.equal(spawned34.filter((s) => s.kind === 'blue_spider' && s.opts.fromPill === true).length, 3);
  assert.equal(spawned34.filter((s) => s.kind === 'attack_fly').length, 0);

  const spawned35 = [];
  const res35 = pillEffects.executePillEffect(35, {
    spawnCompanion: (kind, opts) => spawned35.push({ kind, opts }),
    startLeap: () => {},
    spawnParticles: () => {},
    playSfx: () => {},
  });
  assert.equal(res35.ok, true);
  assert.equal(spawned35.length, 3);
  assert.ok(spawned35.every((s) => s.kind === 'blue_spider' && s.opts.fromPill === true));

  const pool = new CompanionPool({ random: () => 0.4 });
  const darkFly = pool.spawn({ kind: 'fly_orbital', originX: 400, originY: 300, fromPill: true });
  const blueFly = pool.spawn({ kind: 'attack_fly', originX: 400, originY: 300, fromPill: true });
  const blueSpider = pool.spawn({ kind: 'blue_spider', originX: 400, originY: 300, fromPill: true });
  assert.equal(darkFly.tintDark, true);
  assert.equal(blueFly.tintDark, false);
  assert.equal(blueSpider.tintBlue, true);

  // 推进一帧确认 fly_orbital 保持绕糖梅公转轨迹
  const startAngle = darkFly.orbitAngle;
  pool.update(50, 50, { x: 400, y: 300 });
  assert.ok(darkFly.orbitAngle > startAngle, 'fly_orbital must keep orbiting around pet');

  const attackSheet = { tag: 'attack_fly_sheet', width: 64, height: 32 };
  const spiderSheet = { tag: 'spider_sheet', width: 160, height: 16 };
  const mockComp = makeMockCanvas(800, 600);
  const compRenderer = new Renderer(mockComp.canvas);
  compRenderer.render({
    viewport: { width: 800, height: 600 },
    companions: pool.getSlots(),
    assets: { companionImages: { attackFlySheet: attackSheet, spiderSheet } },
  });

  const attackDraws = mockComp.ops.filter((o) => o.op === 'drawImage' && o.img === attackSheet);
  assert.equal(attackDraws.length, 2, 'both fly_orbital and attack_fly must render with attackFlySheet');
  assert.ok(
    attackDraws.some((d) => d.filter === FLY_ORBITAL_DARK_FILTER),
    'fly_orbital must apply dark charcoal filter'
  );
  assert.ok(
    attackDraws.some((d) => d.filter === 'none'),
    'attack_fly must render original bright blue without dark filter'
  );
  const spiderDraw = mockComp.ops.find((o) => o.op === 'drawImage' && o.img === spiderSheet);
  assert.ok(spiderDraw, 'blue_spider must render spiderSheet');
  assert.equal(spiderDraw.filter, BLUE_SPIDER_TINT_FILTER);
  assert.ok(/saturate\(7\.5\)/.test(BLUE_SPIDER_TINT_FILTER) && /brightness\(1\.38\)/.test(BLUE_SPIDER_TINT_FILTER));
});

test('Batch7-2: 箱子战利品 80ms 错峰、金箱子 unlock/chest_open 70ms 错峰与 VIII-正义 3 掉落 0/95/190ms 错峰', () => {
  // 1. 箱子战利品 80ms 阶梯错峰（含妈妈的钥匙翻倍 6 件场景）
  assert.equal(CHEST_LOOT_STAGGER_MS, 80);
  const scheduledDrops = [];
  const emittedOrder = [];
  const fakeDrops = [
    { category: 'coin', kind: 'penny', fromChest: true },
    { category: 'key', kind: 'key', fromChest: true },
    { category: 'heart', kind: 'heart_red', fromChest: true },
    { category: 'pill', kind: 'pill', fromChest: true },
    { category: 'coin', kind: 'nickel', fromChest: true },
    { category: 'heart', kind: 'heart_soul', fromChest: true },
  ];
  const delays = scheduleChestLootSequence(
    fakeDrops,
    (drop, idx, delayMs) => emittedOrder.push({ idx, delayMs, category: drop.category }),
    (delayMs, fn) => scheduledDrops.push({ delayMs, fn }),
    CHEST_LOOT_STAGGER_MS
  );
  assert.deepEqual(delays, [0, 80, 160, 240, 320, 400]);
  assert.equal(emittedOrder.length, 1, 'only drop 0 emits synchronously at 0ms');
  assert.deepEqual(
    scheduledDrops.map((s) => s.delayMs),
    [80, 160, 240, 320, 400]
  );
  for (const s of scheduledDrops) s.fn();
  assert.equal(emittedOrder.length, 6);

  // 2. 金箱子点击开锁：先播 unlock，延迟 70ms 后再播 chest_open；普通箱子直接播 chest_open
  assert.equal(COMPANION_POOL_DEFAULTS.goldenChestOpenSfxDelayMs, 70);
  const bus = new EventBus();
  const sfxEvents = [];
  bus.on('audio:play', (p) => sfxEvents.push(p.name));

  const pool = new CompanionPool({ eventBus: bus, random: () => 0.5 });
  const goldChest = pool.spawn({ kind: 'chest_golden', targetX: 400, targetY: 300, timestamp: 0 });
  const normChest = pool.spawn({ kind: 'chest_normal', targetX: 550, targetY: 300, timestamp: 0 });
  for (let i = 0; i < 25; i += 1) pool.update(33, (i + 1) * 33);
  sfxEvents.length = 0;

  const goldRes = pool.interactChestAt(400, 276, { consumeKey: () => ({ ok: true }) });
  assert.equal(goldRes.ok, true);
  assert.deepEqual(sfxEvents, ['unlock'], 'golden chest must play unlock first without immediate chest_open');
  pool.update(40, 1040);
  assert.deepEqual(sfxEvents, ['unlock'], 'chest_open must not fire at 40ms (< 70ms)');
  pool.update(35, 1075);
  assert.deepEqual(sfxEvents, ['unlock', 'chest_open'], 'chest_open must fire once 70ms elapses');

  sfxEvents.length = 0;
  const normRes = pool.interactChestAt(550, 276, {});
  assert.equal(normRes.ok, true);
  assert.deepEqual(sfxEvents, ['chest_open'], 'normal chest plays chest_open immediately');

  // 3. VIII - 正义（cardId=9）按 0ms / 95ms / 190ms 错峰弹出 3 件掉落物，全带 fromCard: true
  assert.deepEqual([...cardEffects.JUSTICE_DROP_STAGGER_MS], [0, 95, 190]);
  const justiceEvents = [];
  const justiceScheduled = [];
  const justiceRes = cardEffects.executeCardEffect(9, {
    rng: () => 0.7,
    spawnSpecialDrop: (kind, opts) => {
      assert.equal(opts.fromCard, true);
      justiceEvents.push({ at: justiceScheduled._curDelay || 0, kind });
    },
    spawnCoin: (kind, opts) => {
      assert.equal(opts.fromCard, true);
      justiceEvents.push({ at: justiceScheduled._curDelay || 0, kind: `coin:${kind}` });
    },
    schedule: (delayMs, fn) => justiceScheduled.push({ delayMs, fn }),
  });
  assert.equal(justiceRes.ok, true);
  assert.equal(justiceEvents.length, 1);
  assert.equal(justiceEvents[0].kind, 'key');
  assert.deepEqual(
    justiceScheduled.map((s) => s.delayMs),
    [95, 190]
  );
  for (const step of justiceScheduled) {
    justiceScheduled._curDelay = step.delayMs;
    step.fn();
  }
  assert.deepEqual(
    justiceEvents.map((e) => e.at),
    [0, 95, 190]
  );
  assert.equal(justiceEvents[1].kind, 'coin:random');
  assert.equal(justiceEvents[2].kind, 'heart_soul');

  // 校验 app.js 中箱子错峰定时器已接入退出清场
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /clearActiveChestLootTimers\(\)/);
  assert.match(appSrc, /scheduleChestLootSequence\(drops,\s*emitOneChestDrop,\s*scheduleChestLootTimeout,\s*CHEST_LOOT_STAGGER_MS\)/);
});

test('Batch7-3: 4 张塔罗牌精修（XVI-塔全屏3炸弹、XVI-塔？三段塌方震宝、XVII-星星？双星降临纯演出、XXI-世界？对侧半屏随机）', () => {
  const workArea = { x: 0, y: 0, width: 1280, height: 720 };
  const viewport = { width: 1280, height: 720 };

  // 1. XVI - 塔（cardId=17）：全屏 workArea 随机 3 颗炸弹、安全边距、最小间距、0/90/180ms 错峰 + 真实 BombPool 同屏 3 颗
  const towerBombs = [];
  const towerSched = [];
  const bombPool = new BombPool({ random: () => 0.4 });
  const towerRes = cardEffects.executeCardEffect(17, {
    rng: makeSequenceRng([0.12, 0.25, 0.84, 0.28, 0.48, 0.82, 0.65, 0.55]),
    workArea,
    viewport,
    spawnBomb: (opts) => {
      assert.equal(opts.fromCard, true);
      towerBombs.push(opts);
      const spawned = bombPool.spawnBomb({
        originX: opts.x,
        originY: opts.y,
        x: opts.x,
        y: opts.y,
        fromCard: true,
        maxActive: opts.maxActive,
        workArea,
        viewport,
        guardBlocked: false,
        assetsAvailable: true,
      });
      assert.ok(spawned, 'BombPool must allow up to 3 simultaneous fromCard bombs');
    },
    schedule: (delayMs, fn) => towerSched.push({ delayMs, fn }),
  });
  assert.equal(towerRes.ok, true);
  assert.equal(towerBombs.length, 1, 'bomb 0 spawns immediately at 0ms');
  assert.deepEqual(
    towerSched.map((s) => s.delayMs),
    [90, 180]
  );
  for (const s of towerSched) s.fn();
  assert.equal(towerBombs.length, 3);
  assert.equal(bombPool.getActiveBombCount(), 3);
  assert.equal(BOMB_DEFAULTS.maxBombs, 1, 'natural bomb cap stays 1');
  assert.equal(BOMB_DEFAULTS.maxCardBombs, 3);

  for (let i = 0; i < 3; i += 1) {
    const p = towerBombs[i];
    assert.ok(p.x >= 84 && p.x <= 1280 - 84, `bomb ${i} x=${p.x} must stay inside safe margin`);
    assert.ok(p.y >= 84 && p.y <= 720 - 84, `bomb ${i} y=${p.y} must stay inside safe margin`);
    for (let j = i + 1; j < 3; j += 1) {
      const d = Math.hypot(p.x - towerBombs[j].x, p.y - towerBombs[j].y);
      assert.ok(d >= 160, `bombs ${i} and ${j} must maintain min spacing >= 160px, got ${d}`);
    }
  }
  // 自然炸弹仍受限 <= 1
  const naturalPool = new BombPool({ random: () => 0.4 });
  assert.ok(naturalPool.spawnBomb({ originX: 400, originY: 300, workArea, viewport }));
  assert.equal(naturalPool.spawnBomb({ originX: 500, originY: 300, workArea, viewport }), null);

  // 2. XVI - 塔？（cardId=72）：三段式「塌方震宝」（slam + 5 处 110ms 错峰岩土烟雾/裂痕 + 1 魂心 2 硬币高概率金硬币）
  const tRevLog = { skills: [], smokes: [], cracks: [], drops: [], coins: [], sfx: [], shockwaves: [] };
  const tRevSched = [];
  const bulletPool = new BulletPool();
  const tRevRes = cardEffects.executeCardEffect(72, {
    rng: makeSequenceRng([0.1, 0.2, 0.85, 0.22, 0.5, 0.5, 0.15, 0.8, 0.82, 0.8, 0.2, 0.2]),
    workArea,
    viewport,
    triggerSkill: (skill, opts) => {
      assert.equal(opts.fromCard, true);
      tRevLog.skills.push(skill);
    },
    applyTempEffect: () => {},
    playSfx: (name) => tRevLog.sfx.push(name),
    spawnShockwave: (spec) => {
      assert.equal(spec.fromCard, true);
      tRevLog.shockwaves.push(spec);
    },
    spawnSmokeAt: (x, y, opts) => {
      tRevLog.smokes.push({ x, y, opts });
      assert.ok(bulletPool.spawnSmokeBurst({ x, y, count: opts.count, durationMs: opts.durationMs, colors: opts.colors }) > 0);
    },
    spawnRockCrackAt: (x, y, opts) => {
      tRevLog.cracks.push({ x, y, opts });
      assert.ok(bulletPool.spawnStain({ x, y, radius: opts.radius, fadeMs: opts.fadeMs, color: opts.color }));
    },
    spawnSpecialDrop: (kind, opts) => {
      assert.equal(opts.fromCard, true);
      tRevLog.drops.push({ kind, opts });
    },
    spawnCoin: (kind, opts) => {
      assert.equal(opts.fromCard, true);
      tRevLog.coins.push({ kind, opts });
    },
    spawnParticles: () => {},
    triggerExpression: () => {},
    schedule: (delayMs, fn) => tRevSched.push({ delayMs, fn }),
  });
  assert.equal(tRevRes.ok, true);
  assert.deepEqual(tRevLog.skills, ['slam']);
  assert.equal(tRevLog.shockwaves.length, 1);
  assert.deepEqual(
    tRevSched.slice(0, 5).map((s) => s.delayMs),
    [280, 390, 500, 610, 720],
    '5 rockfall smoke spots must stagger at 110ms starting 280ms'
  );
  for (const s of tRevSched) s.fn();
  assert.equal(tRevLog.smokes.length, 5);
  assert.equal(tRevLog.cracks.length, 5);
  assert.equal(tRevLog.drops.length, 1);
  assert.equal(tRevLog.drops[0].kind, 'heart_soul');
  assert.equal(tRevLog.coins.length, 2);
  assert.ok(tRevLog.coins.some((c) => c.kind === 'golden'), 'Tower? should drop golden coin with high probability');

  // 3. XVII - 星星？（cardId=73）：二段式「双星降临」纯演出不扣状态（常规态：道具+金箱子；全图鉴态：星光雨+幸运硬币雨）
  const cardPool = new CardPool({ random: () => 0.4 });
  const runStarsRev = (allCollected) => {
    const log = { statusConsumed: 0, particles: [], unlocks: [], chests: [], coins: [], sfx: [], patches: [] };
    const sched = [];
    const res = cardEffects.executeCardEffect(73, {
      applyTempEffect: (p) => log.patches.push(p),
      playSfx: (name) => log.sfx.push(name),
      spawnParticles: (preset, count, offset) => {
        log.particles.push({ preset, count, offset });
        cardPool.spawnParticles(preset, 400 + ((offset && offset.offsetX) || 0), 300 + ((offset && offset.offsetY) || 0), count);
      },
      unlockRandomItem: (opts) => log.unlocks.push(opts),
      isAllItemsCollected: () => allCollected,
      spawnChests: (kind, count, opts) => {
        assert.equal(opts.fromCard, true);
        log.chests.push({ kind, count, opts });
      },
      spawnCoin: (kind, opts) => {
        assert.equal(opts.fromCard, true);
        log.coins.push({ kind, opts });
      },
      consumePetStatus: () => {
        log.statusConsumed += 1;
      },
      triggerExpression: () => {},
      schedule: (delayMs, fn) => sched.push({ delayMs, fn }),
    });
    // 执行所有定时步骤（包括嵌套 schedule）
    for (let idx = 0; idx < sched.length; idx += 1) {
      sched[idx].fn();
    }
    return { res, log, sched };
  };

  const starsNormal = runStarsRev(false);
  assert.equal(starsNormal.res.ok, true);
  assert.equal(starsNormal.res.pureSpectacle, true);
  assert.equal(starsNormal.log.statusConsumed, 0, 'XVII-Stars? MUST NOT consume any pet status');
  assert.equal(cardEffects.getCardEffect(73).sfx, 'card_superholy');
  assert.equal(starsNormal.log.sfx.includes('card_holy'), false, '#73 handler must NOT double-play card_holy');
  assert.ok(starsNormal.log.patches.some((p) => p.hoverLiftPx > 0));
  const ringDelays = starsNormal.sched.filter((s) => s.delayMs === 650 || s.delayMs === 1000).map((s) => s.delayMs);
  assert.deepEqual(ringDelays, [650, 1000], 'left/right stardust rings must stagger by 350ms (650ms & 1000ms)');
  assert.equal(starsNormal.log.particles.filter((p) => p.preset === 'stardust_ring').length, 2);
  assert.equal(starsNormal.log.unlocks.length, 1);
  assert.equal(starsNormal.log.unlocks[0].onAllCollected, 'lucky_rain');
  assert.equal(starsNormal.log.chests.length, 1);
  assert.equal(starsNormal.log.chests[0].kind, 'chest_golden');
  assert.equal(starsNormal.log.chests[0].count, 1);

  const starsAllCollected = runStarsRev(true);
  assert.equal(starsAllCollected.log.statusConsumed, 0);
  assert.equal(starsAllCollected.log.chests.length, 0, 'all-collected mode spawns lucky coin rain instead of chest');
  assert.equal(starsAllCollected.log.coins.length, 2);
  assert.ok(starsAllCollected.log.coins.every((c) => c.kind === 'lucky' && c.opts.fromCard === true));

  // 4. XXI - 世界？（cardId=77）：保持 2 秒消失 -> 钻出吐 1 硬币节奏，坐标改为对侧半屏任意随机安全位置（不贴死四角）
  const worldSched = [];
  const worldTeleports = [];
  const worldCoins = [];
  const worldRes = cardEffects.executeCardEffect(77, {
    applyTempEffect: () => {},
    spawnSmoke: () => {},
    teleport: (mode) => worldTeleports.push(mode),
    spawnCoin: (kind, opts) => {
      assert.equal(opts.fromCard, true);
      worldCoins.push(kind);
    },
    schedule: (delayMs, fn) => worldSched.push({ delayMs, fn }),
  });
  assert.equal(worldRes.ok, true);
  assert.deepEqual(
    worldSched.map((s) => s.delayMs),
    [260, 2000]
  );
  for (const s of worldSched) s.fn();
  assert.deepEqual(worldTeleports, ['opposite_half_random']);
  assert.deepEqual(worldCoins, ['penny']);

  // 验证 pickOppositeHalfSafePoint：左侧出发必落右半屏安全区内、右侧出发必落左半屏安全区内，且随随机数分布而非锁死四角
  const leftAnchor = { x: 200, y: 360 };
  const rightPts = [
    cardEffects.pickOppositeHalfSafePoint(leftAnchor, workArea, viewport, 72, makeSequenceRng([0.1, 0.5])),
    cardEffects.pickOppositeHalfSafePoint(leftAnchor, workArea, viewport, 72, makeSequenceRng([0.5, 0.5])),
    cardEffects.pickOppositeHalfSafePoint(leftAnchor, workArea, viewport, 72, makeSequenceRng([0.85, 0.25])),
  ];
  for (const pt of rightPts) {
    assert.ok(pt.x > 640 && pt.x <= 1280 - 72, `expected right half safe X, got ${pt.x}`);
    assert.ok(pt.y >= 72 && pt.y <= 720 - 72, `expected safe Y, got ${pt.y}`);
  }
  assert.ok(new Set(rightPts.map((p) => p.x)).size === 3, 'emerge points must vary freely rather than locking to corners');
  assert.ok(rightPts.some((p) => p.y > 200 && p.y < 520), 'must allow non-corner middle vertical positions');

  const rightAnchor = { x: 1050, y: 360 };
  const leftPt = cardEffects.pickOppositeHalfSafePoint(rightAnchor, workArea, viewport, 72, makeSequenceRng([0.4, 0.5]));
  assert.ok(leftPt.x >= 72 && leftPt.x < 640, `expected left half safe X, got ${leftPt.x}`);
});

test('Batch7-4: 状态系统紧凑档（在线 -12/-10/-8、离线 -6/-5/-4 保底 15、招式扣 3、衍生 0 耗、炸弹心情 -5、80/30 三维阶梯）', () => {
  const ecoCfg = SKILLS_FILE.economy;
  const baseTs = new Date(2026, 11, 28, 12, 0, 0).getTime();

  // 1. 在线衰减：每小时 饱腹 -12 / 活力 -10 / 心情 -8；12 次 5 分钟主进程定时结算精确累计 -12/-10/-8，最低至 0 不死不扣币
  let eco = economyCore.sanitizeEconomyState({
    coins: 50,
    fullness: 80,
    vitality: 80,
    mood: 80,
    last_care_ts: baseTs,
  });
  const carry = { fullness: 0, vitality: 0, mood: 0 };
  for (let tick = 1; tick <= 12; tick += 1) {
    const tickRes = mainExports.runOnlineCareDecayTickInMain({
      config: { economy: eco },
      nowMs: baseTs + tick * 300000,
      elapsedMs: 300000,
      carry,
      dryRun: true,
    });
    assert.equal(tickRes.ok, true);
    eco = tickRes.economy;
  }
  assert.equal(eco.fullness, 68, '1h online fullness must drop by 12 (80 -> 68)');
  assert.equal(eco.vitality, 70, '1h online vitality must drop by 10 (80 -> 70)');
  assert.equal(eco.mood, 72, '1h online mood must drop by 8 (80 -> 72)');
  assert.equal(eco.coins, 50, 'online decay must never deduct coins');

  // 超长时间在线最低可降至 0（不死不扣币）
  const drainedOnline = economyCore.applyOnlineDecay(
    { coins: 42, fullness: 20, vitality: 20, mood: 20, last_care_ts: baseTs },
    baseTs + 10 * 3600000,
    ecoCfg
  );
  assert.equal(drainedOnline.fullness, 0);
  assert.equal(drainedOnline.vitality, 0);
  assert.equal(drainedOnline.mood, 0);
  assert.equal(drainedOnline.coins, 42);

  // 2. 离线休眠衰减：每小时 饱腹 -6 / 活力 -5 / 心情 -4，保底 15；低于 15 时保持原值不抬升
  const off2h = economyCore.applyOfflineDecay(
    { coins: 30, fullness: 80, vitality: 80, mood: 80, last_care_ts: baseTs },
    baseTs + 2 * 3600000,
    ecoCfg
  );
  assert.equal(off2h.fullness, 68, '2h offline fullness -12');
  assert.equal(off2h.vitality, 70, '2h offline vitality -10');
  assert.equal(off2h.mood, 72, '2h offline mood -8');

  const offLong = economyCore.applyOfflineDecay(
    { coins: 30, fullness: 80, vitality: 80, mood: 80, last_care_ts: baseTs },
    baseTs + 48 * 3600000,
    ecoCfg
  );
  assert.equal(offLong.fullness, 15);
  assert.equal(offLong.vitality, 15);
  assert.equal(offLong.mood, 15);
  assert.equal(offLong.coins, 30);

  const offAlreadyLow = economyCore.applyOfflineDecay(
    { coins: 30, fullness: 6, vitality: 10, mood: 0, last_care_ts: baseTs },
    baseTs + 5 * 3600000,
    ecoCfg
  );
  assert.equal(offAlreadyLow.fullness, 6);
  assert.equal(offAlreadyLow.vitality, 10);
  assert.equal(offAlreadyLow.mood, 0);

  // 3. 正常招式扣饱腹 -3 / 活力 -3（安全夹紧 >= 0）；衍生招式零消耗；红笑脸炸弹炸飞扣心情 -5
  for (const skill of ['slam', 'spin', 'bounce']) {
    const normalRes = economyCore.applySkillStatusCost(
      { fullness: 50, vitality: 2, mood: 60 },
      skill,
      {},
      baseTs,
      ecoCfg
    );
    assert.equal(normalRes.economy.fullness, 47);
    assert.equal(normalRes.economy.vitality, 0, 'vitality must clamp >= 0');
    assert.equal(normalRes.economy.mood, 60);

    for (const flag of ['fromCard', 'fromPill', 'fromChest', 'isReminder', 'isBombKnockback']) {
      const derivedRes = economyCore.applySkillStatusCost(
        { fullness: 50, vitality: 50, mood: 60 },
        skill,
        { [flag]: true },
        baseTs,
        ecoCfg
      );
      assert.equal(derivedRes.skipped, true, `${skill} with ${flag}:true must skip status cost`);
      assert.equal(derivedRes.economy.fullness, 50);
      assert.equal(derivedRes.economy.vitality, 50);
    }
  }

  const bombMoodRes = economyCore.applyBombKnockbackMoodCost({ fullness: 50, vitality: 50, mood: 3 }, baseTs, ecoCfg);
  assert.equal(bombMoodRes.economy.mood, 0, 'bomb knockback mood -5 clamped >= 0');
  const bombMoodRes2 = economyCore.applyBombKnockbackMoodCost({ fullness: 50, vitality: 50, mood: 40 }, baseTs, ecoCfg);
  assert.equal(bombMoodRes2.economy.mood, 35, 'bomb knockback mood -5 (40 -> 35)');

  // 4. 三维状态阶梯效果（饱满态 >= 80 / 预警态 < 30）
  // 4a. 饱腹 >= 80：喂食与互动获取经验 +20%
  const fedNormal = economyCore.applyCareSupply(
    { coins: 50, xp: 0, fullness: 50, vitality: 50, mood: 50, last_care_ts: baseTs },
    'heart_candy',
    baseTs,
    ecoCfg
  );
  const fedFull = economyCore.applyCareSupply(
    { coins: 50, xp: 0, fullness: 80, vitality: 50, mood: 50, last_care_ts: baseTs },
    'heart_candy',
    baseTs,
    ecoCfg
  );
  assert.equal(fedNormal.economy.xp, 12);
  assert.equal(fedFull.economy.xp, 14, 'fullness >= 80 grants +20% feeding XP (12 -> 14)');

  const coinXpNormal = economyCore.addCoins({ xp: 0, fullness: 50 }, 5, { xpGain: 10, nowMs: baseTs, config: ecoCfg });
  const coinXpFull = economyCore.addCoins({ xp: 0, fullness: 85 }, 5, { xpGain: 10, nowMs: baseTs, config: ecoCfg });
  assert.equal(coinXpNormal.economy.xp, 10);
  assert.equal(coinXpFull.economy.xp, 12, 'fullness >= 80 grants +20% interaction XP (10 -> 12)');

  // 4b. 心情 >= 80：有效幸运 +1
  assert.equal(economyCore.computeEffectiveLuck({ luck: 0, level: 1, mood: 79 }, baseTs), 0);
  assert.equal(economyCore.computeEffectiveLuck({ luck: 0, level: 1, mood: 80 }, baseTs), 1);

  // 4c. 活力 >= 80 冷却缩短 15%（0.85×），活力 < 30 间隔拉长 25%（1.25×）并偶发犯困，饱腹 < 30 偶发馋嘴/委屈
  const sm = new PetStateMachine({
    eventBus: new EventBus(),
    skillsConfig: SKILLS_FILE,
    random: () => 0.2,
  });
  sm.setCareStatus({ vitality: 50, fullness: 50, mood: 50 });
  assert.equal(sm.getIdleCooldownMultiplier(), 1.0);
  const baseCd = sm._resetIdleActionCooldown();

  sm.setCareStatus({ vitality: 85, fullness: 50, mood: 50 });
  assert.equal(sm.getIdleCooldownMultiplier(), 0.85);
  const highVitCd = sm._resetIdleActionCooldown();
  assert.equal(highVitCd, Math.round(baseCd * 0.85), 'vitality >= 80 must shorten cooldown by 15%');

  sm.setCareStatus({ vitality: 20, fullness: 50, mood: 50 });
  assert.equal(sm.getIdleCooldownMultiplier(), 1.25);
  const lowVitCd = sm._resetIdleActionCooldown();
  assert.equal(lowVitCd, Math.round(baseCd * 1.25), 'vitality < 30 must lengthen cooldown by 25%');
  assert.equal(sm._pickIdleActionId(null, { applyStatusBias: true }), 'sleepy_chill');

  sm.setCareStatus({ vitality: 50, fullness: 20, mood: 50 });
  assert.equal(sm._pickIdleActionId(null, { applyStatusBias: true }), 'shy_pout');

  // 4d. 预警态（< 30）视图标记 + 控制面板橙红预警高亮接线核查
  const warnView = economyCore.buildEconomyView({ vitality: 29, fullness: 30, mood: 15 }, baseTs, ecoCfg);
  assert.equal(warnView.statusTiers.warnings.vitality, true);
  assert.equal(warnView.statusTiers.warnings.fullness, false);
  assert.equal(warnView.statusTiers.warnings.mood, true);

  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  assert.match(panelJs, /STAT_LOW_WARNING_THRESHOLD\s*=\s*30/);
  assert.match(panelJs, /stat-warn/);
  assert.match(panelCss, /\.heart-col\.stat-warn/);
});

test('Batch7-5: 台球收尾 !runtime.fromChest 守卫 + package.json/build_dist 打包洁净规则 + 资产清单 145 项零改动', () => {
  // 1. state_machine.js 台球收尾兜底判断必须包含 !runtime.fromChest，且实机调用 fromChest:true 台球反弹绝不产币
  const smSrc = fs.readFileSync(path.join(ROOT, 'src', 'pet', 'state_machine.js'), 'utf8');
  assert.match(
    smSrc,
    /_enterBounceEnding[\s\S]*?!runtime\.isBombKnockback\s*&&\s*!runtime\.fromCard\s*&&\s*!runtime\.fromPill\s*&&\s*!runtime\.fromChest\s*&&\s*!runtime\.isReminder/
  );

  const spawnedCoins = [];
  const sm = new PetStateMachine({
    eventBus: new EventBus(),
    skillsConfig: SKILLS_FILE,
    onSpawnCoin: (spec) => spawnedCoins.push(spec),
    random: () => 0.4,
  });
  sm._startBounce({ vx: 260, vy: 220 }, 1000, { fromChest: true, durationMs: 300, fastStart: true });
  assert.equal(sm._skillRuntime.fromChest, true);
  sm._skillRuntime.launched = true;
  sm._enterBounceEnding(sm._skillRuntime, 1400);
  assert.equal(spawnedCoins.length, 0, 'bounce_end with fromChest: true must NEVER spawn coins');

  // 2. package.json build.files 与 scripts/build_dist.js dist:clean 打包清单洁净校验
  assert.ok(PKG_JSON.build && Array.isArray(PKG_JSON.build.files), 'package.json must declare build.files');
  const cleanCfg = buildDist.buildElectronBuilderConfig('clean');
  const requiredExclusions = [
    '!assets/raw/**',
    '!promo_out/**',
    '!docs/**',
    '!tests/**',
    '!dist/**',
    '!scripts/**',
    '!tmp/**',
    '!**/*.tmp',
    '!**/*.test.js',
    '!**/*.psd',
    '!**/*.aseprite',
    '!**/*.kra',
  ];
  for (const rule of requiredExclusions) {
    assert.ok(PKG_JSON.build.files.includes(rule), `package.json build.files must include ${rule}`);
    assert.ok(cleanCfg.files.includes(rule), `dist:clean files must include ${rule}`);
  }

  // 3. 资产清单精确校验（v1.0.3 Batch 2B：68 核心 + 95 扩展 = 163 项）
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 95);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);
});
