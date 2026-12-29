'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const manifest = require('../src/core/isaac_asset_manifest.js');
const v102Drops = require('../src/core/v102_drops.js');
const economyCore = require('../src/core/economy.js');
const cardEffects = require('../src/core/card_effects.js');
const { EventBus } = require('../src/core/event_bus.js');
const { AudioManager, DEFAULT_SLOT_GAINS, DEFAULT_SLOT_VARIANTS, DEFAULT_SLOT_FALLBACKS } = require('../src/core/audio.js');
const { CompanionPool, COMPANION_KINDS, COMPANION_POOL_DEFAULTS } = require('../src/pet/companion_pool.js');
const { parseAnm2Xml } = require('../src/pet/sprite_loader.js');
const { Renderer } = require('../src/engine/renderer.js');
const { PassThroughController } = require('../src/app.js');
const mainExports = require('../main.js');

function makeMinimalWavBuffer(sampleBytes = 16) {
  const buf = Buffer.alloc(44 + sampleBytes);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + sampleBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(22050, 24);
  buf.writeUInt32LE(44100, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(sampleBytes, 40);
  return buf;
}

function makeMockCanvas(w = 800, h = 600) {
  const ops = [];
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    filter: 'none',
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    clearRect() {},
    setTransform() {},
    save() {
      ops.push({ op: 'save' });
    },
    restore() {
      ops.push({ op: 'restore' });
    },
    translate(x, y) {
      ops.push({ op: 'translate', x, y });
    },
    rotate() {},
    scale() {},
    beginPath() {
      ops.push({ op: 'beginPath' });
    },
    arc(x, y, r) {
      ops.push({ op: 'arc', x, y, r });
    },
    stroke() {
      ops.push({ op: 'stroke' });
    },
    fillRect(x, y, rw, rh) {
      ops.push({ op: 'fillRect', x, y, rw, rh, fillStyle: ctx.fillStyle });
    },
    strokeRect(x, y, rw, rh) {
      ops.push({ op: 'strokeRect', x, y, rw, rh });
    },
    fillText(text, x, y) {
      ops.push({ op: 'fillText', text, x, y });
    },
    drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
      ops.push({ op: 'drawImage', img, sx, sy, sw, sh, dx, dy, dw, dh, filter: ctx.filter });
    },
  };
  return {
    ops,
    ctx,
    canvas: {
      width: w,
      height: h,
      getContext() {
        return ctx;
      },
    },
  };
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(raw) });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
  });
}

test('Batch6A-1: 原版箱子与药丸资产清单核验（68 核心 + 77 扩展 = 145，含 10 伴随物贴图/骨架 + 3 箱子 + 9 音效，严禁 Rep+ 912）', () => {
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_DIRECT_ASSET_MAPPINGS.length, 41);
  assert.equal(manifest.V102_SFX_ASSET_MAPPINGS.length, 35);
  assert.equal(manifest.V102_REBUILT_ASSET_TARGETS.length, 1);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 77);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 145);

  const directByTarget = new Map(manifest.V102_DIRECT_ASSET_MAPPINGS.map((m) => [m.targetRel, m]));
  assert.deepEqual(directByTarget.get('v102/chests/005.050_chest.anm2').sources, ['resources/gfx/005.050_chest.anm2']);
  assert.deepEqual(directByTarget.get('v102/chests/005.060_locked chest.anm2').sources, [
    'resources/gfx/005.060_locked chest.anm2',
  ]);
  assert.deepEqual(directByTarget.get('v102/chests/pickup_005_chests.png').sources, [
    'resources/gfx/items/pick ups/pickup_005_chests.png',
  ]);

  const expectedPillGfx = [
    ['v102/bombs/004.000_bomb.anm2', 'resources/gfx/004.000_bomb.anm2'],
    ['v102/companions/003.033_fly orbital.anm2', 'resources/gfx/003.033_fly orbital.anm2'],
    ['v102/companions/familiar_orbitals_04_haloofflies.png', 'resources/gfx/familiar/familiar_orbitals_04_haloofflies.png'],
    ['v102/companions/grid_poop.anm2', 'resources/gfx/grid/grid_poop.anm2'],
    ['v102/companions/grid_poop_1.png', 'resources/gfx/grid/grid_poop_1.png'],
    ['v102/companions/effect_poopspawn.png', 'resources/gfx/effects/effect_poopspawn.png'],
    ['v102/companions/003.073_blue spider.anm2', 'resources/gfx/003.073_blue spider.anm2'],
    ['v102/companions/monster_080_spider.png', 'resources/gfx/monsters/classic/monster_080_spider.png'],
    ['v102/companions/003.043_attack fly.anm2', 'resources/gfx/003.043_attack fly.anm2'],
    ['v102/companions/familiar_other_06_attackflies.png', 'resources/gfx/familiar/familiar_other_06_attackflies.png'],
  ];
  for (const [targetRel, src] of expectedPillGfx) {
    assert.ok(directByTarget.has(targetRel), `missing direct asset: ${targetRel}`);
    assert.deepEqual(directByTarget.get(targetRel).sources, [src]);
  }

  const sfxBySlot = new Map(manifest.V102_SFX_ASSET_MAPPINGS.map((m) => [m.slot, m]));
  const coreSfxBySlot = new Map(manifest.SFX_ASSET_MAPPINGS.map((m) => [m.slot, m]));
  assert.deepEqual(coreSfxBySlot.get('unlock').sources, ['resources/sfx/feedback/unlock.wav']);
  assert.equal(sfxBySlot.has('unlock'), false, 'unlock must reuse core slot with zero duplicate file');

  const expectedNewSfx = [
    ['chest_drop', 'resources/sfx/feedback/chest drop 1.wav'],
    ['chest_open', 'resources/sfx/feedback/chest open 1.wav'],
    ['pill_derp_0', 'resources/sfx/player/derp 0.wav'],
    ['pill_derp_1', 'resources/sfx/player/derp 1.wav'],
    ['pill_teleport_1', 'resources/sfx/feedback/hell portal.wav'],
    ['pill_teleport_2', 'resources/sfx/feedback/hell portal 2.wav'],
    ['pill_battery_charge', 'resources/sfx/feedback/battery charge.wav'],
    ['pill_powerup_spewer', 'resources/sfx/feedback/power up spewer.wav'],
    ['pill_powerup_spewer_amp', 'resources/sfx/power up spewer amplified.wav'],
  ];
  for (const [slot, src] of expectedNewSfx) {
    assert.ok(sfxBySlot.has(slot), `missing sfx slot: ${slot}`);
    assert.deepEqual(sfxBySlot.get(slot).sources, [src]);
    assert.ok(mainExports.V102_SFX_SLOTS.includes(slot), `main.js V102_SFX_SLOTS missing ${slot}`);
    assert.ok(DEFAULT_SLOT_GAINS[slot] > 0, `audio.js DEFAULT_SLOT_GAINS missing ${slot}`);
    assert.ok(Array.isArray(DEFAULT_SLOT_FALLBACKS[slot]), `audio.js DEFAULT_SLOT_FALLBACKS missing ${slot}`);
  }
  assert.deepEqual(Array.from(DEFAULT_SLOT_VARIANTS.pill_derp), ['pill_derp_0', 'pill_derp_1']);
  assert.deepEqual(Array.from(DEFAULT_SLOT_VARIANTS.pill_teleport), ['pill_teleport_1', 'pill_teleport_2']);

  const serialized = JSON.stringify([
    manifest.DIRECT_ASSET_MAPPINGS,
    manifest.SFX_ASSET_MAPPINGS,
    manifest.V102_DIRECT_ASSET_MAPPINGS,
    manifest.V102_SFX_ASSET_MAPPINGS,
  ]);
  assert.equal(serialized.includes('undefined_teleport'), false, 'must NEVER include Rep+ undefined_teleport.wav');
});

test('Batch6A-2: 互斥掉落轮盘 Batch 6B 调优（金/幸运/炸弹不变，卡牌/药丸/普通箱/金箱 10%，全从兜底扣）及喂食 50:50 与防套娃', () => {
  // 1. 招式轮盘（slam/spin/bounce）：3%+5%+10%+10%+10%+10%+10%=58%，兜底 42%，总和严格 100%
  const skillDist = v102Drops.computeWheelDistribution('slam', 0);
  assert.equal(skillDist.totalRate, 1);
  const byKind = new Map(skillDist.slots.map((s) => [s.kind, s.rate]));
  assert.ok(Math.abs(byKind.get('golden_penny') - 0.03) < 1e-9);
  assert.ok(Math.abs(byKind.get('lucky_penny') - 0.05) < 1e-9);
  assert.ok(Math.abs(byKind.get('card') - 0.1) < 1e-9);
  assert.ok(Math.abs(byKind.get('pill') - 0.1) < 1e-9);
  assert.ok(Math.abs(byKind.get('mega_troll_bomb') - 0.1) < 1e-9);
  assert.ok(Math.abs(byKind.get('chest_normal') - 0.1) < 1e-9);
  assert.ok(Math.abs(byKind.get('chest_golden') - 0.1) < 1e-9);
  assert.ok(Math.abs(skillDist.noneRate - 0.42) < 1e-9, 'skill fallback must be 42%');

  // 2. 待机轮盘（idle_action）：v1.0.3 升级为 6 项 100% 稀有池（22/22/22/15/11/8，0% 轮空，不含炸弹）
  const idleDist = v102Drops.computeWheelDistribution('idle_action', 0);
  assert.equal(idleDist.totalRate, 1);
  const idleByKind = new Map(idleDist.slots.map((s) => [s.kind, s.rate]));
  assert.equal(idleByKind.has('mega_troll_bomb'), false);
  assert.ok(Math.abs(idleByKind.get('card') - 0.22) < 1e-9);
  assert.ok(Math.abs(idleByKind.get('pill') - 0.22) < 1e-9);
  assert.ok(Math.abs(idleByKind.get('chest_normal') - 0.22) < 1e-9);
  assert.ok(Math.abs(idleByKind.get('chest_golden') - 0.15) < 1e-9);
  assert.ok(Math.abs(idleByKind.get('lucky_penny') - 0.11) < 1e-9);
  assert.ok(Math.abs(idleByKind.get('golden_penny') - 0.08) < 1e-9);
  assert.equal(idleDist.noneRate, 0);

  // 3. 喂食轮盘（happy）：无兜底区间，严格保持原卡牌 50% / 药丸 50% 不变
  const happyDist = v102Drops.computeWheelDistribution('happy', 10);
  assert.equal(happyDist.totalRate, 1);
  assert.equal(happyDist.noneRate, 0);
  const happyByKind = new Map(happyDist.slots.map((s) => [s.kind, s.rate]));
  assert.ok(Math.abs(happyByKind.get('card') - 0.5) < 1e-9);
  assert.ok(Math.abs(happyByKind.get('pill') - 0.5) < 1e-9);
  assert.equal(happyByKind.has('chest_normal'), false);
  assert.equal(happyByKind.has('chest_golden'), false);

  // 4. 区间精准命中箱子（[0.38, 0.48) 普通箱子、[0.48, 0.58) 金箱子）与 fromChest 防套娃
  const fullAssets = {
    golden_penny: true,
    lucky_penny: true,
    card: true,
    pill: true,
    mega_troll_bomb: true,
    chest_normal: true,
    chest_golden: true,
  };
  const rNormal = new v102Drops.V102DropEngine({ random: () => 0.42 }).rollSingleDrop('slam', {
    dailyLuck: 0,
    availableAssets: fullAssets,
  });
  assert.equal(rNormal.drop, 'chest_normal');
  assert.equal(rNormal.suppressNormalCoin, true);

  const rGolden = new v102Drops.V102DropEngine({ random: () => 0.52 }).rollSingleDrop('slam', {
    dailyLuck: 0,
    availableAssets: fullAssets,
  });
  assert.equal(rGolden.drop, 'chest_golden');
  assert.equal(rGolden.suppressNormalCoin, true);

  const rBlockedChest = new v102Drops.V102DropEngine({ random: () => 0.01 }).rollSingleDrop('slam', {
    fromChest: true,
    availableAssets: fullAssets,
  });
  assert.equal(rBlockedChest.drop, null);
  assert.equal(rBlockedChest.blockedReason, 'excluded_action');
  assert.equal(rBlockedChest.suppressNormalCoin, true);
});

test('Batch6A-3: calcChestLoot 原版件数分布（普通 1-3 / 金 2-4）、单件权重严格 100%、hasMomsKey 翻倍上限与 fromChest:true', () => {
  // 1. 权重表严格总和 100% 且与设计值逐项一致
  const normTable = v102Drops.CHEST_LOOT_TABLES.chest_normal;
  const goldTable = v102Drops.CHEST_LOOT_TABLES.chest_golden;
  const sumW = (tbl) => Math.round(tbl.reduce((acc, e) => acc + e.weight, 0) * 1e6) / 1e6;
  assert.equal(sumW(normTable), 1);
  assert.equal(sumW(goldTable), 1);

  const toMap = (tbl) => new Map(tbl.map((e) => [e.kind, e.weight]));
  const nm = toMap(normTable);
  assert.equal(nm.get('coin'), 0.35);
  assert.equal(nm.get('heart_red'), 0.22);
  assert.equal(nm.get('key'), 0.15);
  assert.equal(nm.get('card'), 0.1);
  assert.equal(nm.get('pill'), 0.1);
  assert.equal(nm.get('heart_soul'), 0.08);

  const gm = toMap(goldTable);
  assert.equal(gm.get('coin'), 0.25);
  assert.equal(gm.get('card'), 0.2);
  assert.equal(gm.get('pill'), 0.2);
  assert.equal(gm.get('key'), 0.15);
  assert.equal(gm.get('heart_red'), 0.1);
  assert.equal(gm.get('heart_soul'), 0.1);

  const seq = (vals) => {
    let i = 0;
    return () => vals[i++ % vals.length];
  };

  // 2. 普通箱子件数分布：25%->1, 50%->2, 25%->3；hasMomsKey 翻倍且上限 6
  assert.equal(v102Drops.calcChestLoot('chest_normal', { random: seq([0.1, 0.4]) }).drops.length, 1);
  assert.equal(v102Drops.calcChestLoot('chest_normal', { random: seq([0.5, 0.4]) }).drops.length, 2);
  assert.equal(v102Drops.calcChestLoot('chest_normal', { random: seq([0.85, 0.4]) }).drops.length, 3);
  const normMomsMax = v102Drops.calcChestLoot('chest_normal', { hasMomsKey: true, random: seq([0.85, 0.6]) });
  assert.equal(normMomsMax.baseCount, 3);
  assert.equal(normMomsMax.drops.length, 6);
  assert.equal(normMomsMax.lootMultiplier, 2);
  assert.ok(normMomsMax.drops.every((d) => d.fromChest === true));
  assert.ok(normMomsMax.drops.some((d) => d.category === 'key' && d.kind === 'key'));

  // 3. 金箱子件数分布：25%->2, 50%->3, 25%->4；hasMomsKey ×2（4..8）
  assert.equal(v102Drops.calcChestLoot('chest_golden', { random: seq([0.1, 0.7]) }).drops.length, 2);
  assert.equal(v102Drops.calcChestLoot('chest_golden', { random: seq([0.5, 0.7]) }).drops.length, 3);
  assert.equal(v102Drops.calcChestLoot('chest_golden', { random: seq([0.85, 0.7]) }).drops.length, 4);
  const goldMomsMax = v102Drops.calcChestLoot('chest_golden', { hasMomsKey: true, random: seq([0.85, 0.3, 0.5, 0.7, 0.85, 0.95]) });
  assert.equal(goldMomsMax.baseCount, 4);
  assert.equal(goldMomsMax.drops.length, 8);
  assert.equal(goldMomsMax.lootMultiplier, 2);
  assert.ok(goldMomsMax.drops.every((d) => d.fromChest === true));
});

test('Batch6A-4: 真实地下室钥匙加减持久化闭环（零 Mock 伪造）、箱子命中区与绘制/穿透完全咬合及重复点击开箱', () => {
  // 使用真实主进程持久化链路在独立隔离目录读写 config.json（绝不伪造返回值）
  const prevDataDir = process.env.BABY_PLUM_DATA_DIR;
  const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b6a-realkeys-'));
  process.env.BABY_PLUM_DATA_DIR = isoDir;
  try {
    const bus = new EventBus();
    const sfxPlayed = [];
    const openedEvents = [];
    const lockedEvents = [];
    bus.on('audio:play', (p) => sfxPlayed.push(p.name));

    const pool = new CompanionPool({
      eventBus: bus,
      random: () => 0.5,
      onChestOpen: (ev) => openedEvents.push(ev),
      onChestLocked: (ev) => lockedEvents.push(ev),
    });

    // 1. 生成金箱子并推进至 Idle，校验 getHitTargets 暴露 hitRadius 且与 renderer 绘制中心 (x, y - 24) 精确对齐
    const chest = pool.spawn({
      kind: 'chest_golden',
      targetX: 500,
      targetY: 320,
      fromCard: true,
      timestamp: 1000,
    });
    assert.ok(chest);
    for (let i = 0; i < 25; i += 1) pool.update(33, 1000 + i * 33);
    assert.equal(chest.phase, 'idle');

    const targets = pool.getHitTargets();
    assert.equal(targets.length, 1);
    assert.equal(targets[0].x, 500);
    assert.equal(targets[0].y, 320 - COMPANION_POOL_DEFAULTS.chestHitCenterOffsetY);
    assert.equal(targets[0].y, 296, 'hit center Y must match rendered 64x64 chest box [-56, +8] center y-24');
    assert.equal(targets[0].hitRadius, 34, 'getHitTargets MUST export hitRadius for PassThroughController');

    // 2. 用真实 PassThroughController 验证鼠标移入箱子顶部/中部取消穿透(CAPTURE)，移出恢复穿透(THROUGH)
    const ignoreCalls = [];
    const passThrough = new PassThroughController({
      setIgnoreMouseEvents(ignore) {
        ignoreCalls.push(ignore);
      },
    });
    assert.equal(passThrough.evaluate({ x: 500, y: 270, inside: true }, targets), 'CAPTURE');
    assert.equal(passThrough.evaluate({ x: 100, y: 100, inside: true }, targets), 'THROUGH');

    // 3. 悬停抬升 -2px + 1.06x 缩放且渲染零圆环（无 ctx.arc 调用）
    pool.updateHover({ x: 500, y: 296, inside: true });
    assert.equal(chest.hovered, true);
    assert.equal(chest.hoverOffsetY, -2);
    assert.equal(chest.hoverScale, 1.06);

    const mock = makeMockCanvas(800, 600);
    const renderer = new Renderer(mock.canvas);
    renderer.render({
      viewport: { width: 800, height: 600 },
      companions: pool.getSlots(),
      assets: { companionImages: { pickupChests: { tag: 'chests', width: 256, height: 256 } } },
    });
    assert.equal(mock.ops.some((o) => o.op === 'arc'), false, 'chest hover must NEVER draw a circle ring');
    const chestDraw = mock.ops.find((o) => o.op === 'drawImage' && o.img && o.img.tag === 'chests');
    assert.ok(chestDraw, 'chest spritesheet must draw');
    assert.equal(chestDraw.sx, 0);
    assert.equal(chestDraw.sy, 80);

    // 移出窗口立刻解除悬停
    pool.updateHover({ x: 500, y: 296, inside: false });
    assert.equal(chest.hovered, false);
    assert.equal(chest.hoverScale, 1);

    // 4. 真实主进程钥匙=0时点击金箱子：不扣钥匙、水平抖动、保持 idle 可再次点击
    const zeroCfg = { economy: { keys: 0, coins: 0 } };
    const lockedRes = pool.interactChestAt(500, 296, {
      consumeKey: () => mainExports.handleSpendBasementKeyInMain({ amount: 1 }, { config: zeroCfg, dryRun: true }),
      hasMomsKey: false,
    });
    assert.equal(lockedRes.ok, false);
    assert.equal(lockedRes.reason, 'insufficient_keys');
    assert.equal(chest.phase, 'idle');
    assert.ok(chest.shakeRemainingMs > 0);
    assert.equal(lockedEvents.length, 1);

    // 5. 捡起 1 把地下室钥匙（真实 handleGrantBasementKeyInMain 落盘 config.json）后再点同一金箱子（真实 handleSpendBasementKeyInMain 扣减落盘）：零 Mock！
    const grantPersisted = mainExports.handleGrantBasementKeyInMain({ amount: 1 });
    assert.equal(grantPersisted.ok, true);
    assert.ok(grantPersisted.keys >= 1);
    const keysBeforeOpen = grantPersisted.keys;

    // 校验 config.json 已真实落盘最新钥匙数
    const cfgPath = path.join(isoDir, 'config.json');
    assert.equal(fs.existsSync(cfgPath), true, 'config.json must be persisted in isolated BABY_PLUM_DATA_DIR');
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).economy.keys, keysBeforeOpen);

    const openRes = pool.interactChestAt(500, 296, {
      consumeKey: () => mainExports.handleSpendBasementKeyInMain({ amount: 1 }),
      hasMomsKey: false,
    });
    assert.ok(openRes && openRes.ok === true);
    assert.equal(openRes.keySpent, 1);
    assert.equal(chest.phase, 'opening');
    assert.ok(sfxPlayed.includes('unlock'));
    assert.equal(sfxPlayed.includes('chest_open'), false, 'golden chest chest_open must be delayed 70ms after unlock');
    pool.update(40, 2940);
    assert.equal(sfxPlayed.includes('chest_open'), false, 'chest_open must not play before 70ms');
    pool.update(40, 2980);
    assert.ok(sfxPlayed.includes('chest_open'), 'chest_open must fire after 70ms stagger');
    assert.ok(openRes.loot.drops.every((d) => d.fromChest === true));

    // 确认落盘余额精确减少 1 把
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).economy.keys, keysBeforeOpen - 1);

    // 校验 preload.js 通道名与方法名逐字咬合
    const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    assert.equal(mainExports.CHANNELS.BASEMENT_SPEND_KEY, 'baby-plum:basement-spend-key');
    assert.match(preloadSrc, /baby-plum:basement-spend-key/);
    assert.match(preloadSrc, /spendBasementKey\s*\(/);

    // 推进 Open -> Opened -> 淡出 100% 回收
    for (let i = 0; i < 120; i += 1) pool.update(50, 3000 + i * 50);
    assert.equal(pool.getActiveCount(), 0);
  } finally {
    if (prevDataDir === undefined) delete process.env.BABY_PLUM_DATA_DIR;
    else process.env.BABY_PLUM_DATA_DIR = prevDataDir;
    fs.rmSync(isoDir, { recursive: true, force: true });
  }
});

test('Batch6A-5: chest_drop 触发帧（含 .anm2 Trigger 与无事件关键帧回退）与全部 9 个 Batch 6A 新音效热重载全链路', async () => {
  // 1. 解析含 DropSound <Trigger AtFrame="11"/> 的 .anm2，验证精确在帧 11 播一次且仅一次 chest_drop
  const chestAnm2WithTrigger = parseAnm2Xml(`
<AnimatedActor>
  <Info Fps="30"/>
  <Content>
    <Spritesheets><Spritesheet Path="Pickup_005_Chests.png" Id="0"/></Spritesheets>
    <Layers><Layer Name="body" Id="0" SpritesheetId="0"/></Layers>
    <Events><Event Name="DropSound" Id="0"/></Events>
  </Content>
  <Animations DefaultAnimation="Idle">
    <Animation Name="Appear" FrameNum="22" Loop="false">
      <LayerAnimations><LayerAnimation LayerId="0" Visible="true">
        <Frame XCrop="0" YCrop="80" Width="32" Height="32" Delay="22" Visible="true"/>
      </LayerAnimation></LayerAnimations>
      <Triggers><Trigger EventId="0" AtFrame="11"/></Triggers>
    </Animation>
    <Animation Name="Open" FrameNum="20" Loop="false">
      <LayerAnimations><LayerAnimation LayerId="0" Visible="true">
        <Frame XCrop="32" YCrop="80" Width="32" Height="32" Delay="20" Visible="true"/>
      </LayerAnimation></LayerAnimations>
      <Triggers/>
    </Animation>
  </Animations>
</AnimatedActor>`);

  const bus = new EventBus();
  const sfxLog = [];
  bus.on('audio:play', (p) => sfxLog.push(p.name));
  const pool = new CompanionPool({
    eventBus: bus,
    chestAnm2: { chest_golden: chestAnm2WithTrigger },
  });
  assert.equal(pool.getChestTiming('chest_golden').dropSoundTick, 11);
  assert.equal(pool.getChestTiming('chest_golden').dropSoundSource, 'anm2_trigger');
  assert.equal(pool.getChestTiming('chest_normal').dropSoundSource, 'fallback_keyframe');

  // 生成 1 普通箱子 + 1 金箱子，推进 Appear，二者均必须各播且仅播 1 次 chest_drop
  pool.spawn({ kind: 'chest_normal', targetX: 250, targetY: 300 });
  pool.spawn({ kind: 'chest_golden', targetX: 450, targetY: 300 });
  for (let i = 0; i < 25; i += 1) pool.update(33, i * 33);
  assert.equal(sfxLog.filter((n) => n === 'chest_drop').length, 2, 'both normal and golden chests must emit chest_drop once each');

  // 2. 横向扫查全部 9 个 Batch 6A 新音效：隔离目录写入合法 WAV -> scanSfxBundleOnce -> AudioManager 热重载失效旧缓存 -> 真实播放命中
  const nineSlots = [
    'chest_drop',
    'chest_open',
    'pill_derp_0',
    'pill_derp_1',
    'pill_teleport_1',
    'pill_teleport_2',
    'pill_battery_charge',
    'pill_powerup_spewer',
    'pill_powerup_spewer_amp',
  ];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b6a-9sfx-'));
  try {
    const sfxDir = path.join(tmpDir, 'assets', 'raw', 'v102', 'sfx');
    fs.mkdirSync(sfxDir, { recursive: true });

    // 先在空目录态加载 AudioManager（模拟老用户升级前缺 9 个新音效）
    const playedSources = [];
    const fakeAudioCtx = {
      state: 'running',
      destination: {},
      createGain() {
        return { gain: { value: 1 }, connect() {} };
      },
      decodeAudioData(ab, ok) {
        ok({ byteLength: ab.byteLength, duration: 0.25 });
      },
      createBufferSource() {
        return {
          buffer: null,
          connect() {},
          start() {
            playedSources.push(this.buffer ? this.buffer.byteLength : 0);
          },
        };
      },
    };
    const audio = new AudioManager({
      muted: false,
      sfxVolume: 5,
      audioContextFactory: () => fakeAudioCtx,
    });
    const beforeScan = mainExports.scanSfxBundleOnce(null, { userDataDir: tmpDir, resourcesPath: null, appRootDir: tmpDir });
    await audio.preloadFromBundle(beforeScan);
    for (const slot of nineSlots) {
      assert.equal(audio.getDecodedSlotInfo(slot).decoded, false, `${slot} should be undecoded before import`);
    }

    // 模拟点击「补全素材」落盘 9 个合法 RIFF/WAVE，再次扫描并热重载
    const wavV1 = makeMinimalWavBuffer(16);
    for (const slot of nineSlots) {
      fs.writeFileSync(path.join(sfxDir, `${slot}.wav`), wavV1);
    }
    const afterScan = mainExports.scanSfxBundleOnce(null, { userDataDir: tmpDir, resourcesPath: null, appRootDir: tmpDir });
    await audio.preloadFromBundle(afterScan);
    for (const slot of nineSlots) {
      assert.ok(afterScan[slot] && afterScan[slot].dataBase64, `scanSfxBundleOnce must find ${slot}`);
      assert.equal(audio.getDecodedSlotInfo(slot).decoded, true, `${slot} must decode after hot-reload`);
      assert.equal(audio.play(slot), true, `${slot} must play cleanly`);
      assert.equal(audio.getLastPlayedSlot(), slot, `${slot} must play real slot, not fallback`);
    }

    // 覆盖同名文件（字节长度变化）再次 preloadFromBundle，验证旧 _decodedBuffers 被强制失效并更新
    const wavV2 = makeMinimalWavBuffer(64);
    fs.writeFileSync(path.join(sfxDir, 'chest_drop.wav'), wavV2);
    const afterOverwrite = mainExports.scanSfxBundleOnce(null, { userDataDir: tmpDir, resourcesPath: null, appRootDir: tmpDir });
    await audio.preloadFromBundle(afterOverwrite);
    playedSources.length = 0;
    assert.equal(audio.play('chest_drop'), true);
    assert.equal(playedSources[0], wavV2.length, 'hot-reload overwrite must invalidate stale decoded buffer');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Batch6A-6: 可复用伴随物池（苍蝇/蓝蜘蛛/便便/炸弹变钥匙/箱子）来源标记、染蓝渲染与到期 100% 回收', () => {
  const morphed = [];
  const pool = new CompanionPool({
    random: () => 0.4,
    onMorphToKey: (p) => morphed.push(p),
  });

  const fly = pool.spawn({ kind: 'fly_orbital', originX: 400, originY: 300, fromPill: true, durationMs: 600 });
  const attackFly = pool.spawn({ kind: 'attack_fly', originX: 400, originY: 300, fromPill: true, durationMs: 600 });
  const spider = pool.spawn({ kind: 'blue_spider', originX: 400, originY: 300, fromPill: true, durationMs: 500 });
  const poop = pool.spawn({ kind: 'poop', originX: 400, originY: 300, fromPill: true, durationMs: 700 });
  const bombKey = pool.spawn({ kind: 'bomb_to_key', originX: 400, originY: 300, fromPill: true, durationMs: 300 });
  const chest = pool.spawn({ kind: 'chest_normal', targetX: 460, targetY: 320, fromCard: true, durationMs: 800 });

  assert.equal(COMPANION_KINDS.length, 7);
  assert.equal(pool.getActiveCount(), 6);
  assert.equal(fly.fromPill, true);
  assert.equal(attackFly.fromPill, true);
  assert.equal(spider.fromPill, true);
  assert.equal(spider.tintBlue, true);
  assert.equal(poop.fromPill, true);
  assert.equal(bombKey.fromPill, true);
  assert.equal(chest.fromCard, true);

  for (let i = 0; i < 6; i += 1) pool.update(50, i * 50, { x: 400, y: 300 });
  const hitTargets = pool.getHitTargets();
  assert.equal(hitTargets.length, 1);
  assert.equal(hitTargets[0].chestKind, 'chest_normal');
  assert.equal(hitTargets[0].hitRadius, 34);

  const mock = makeMockCanvas(800, 600);
  const renderer = new Renderer(mock.canvas);
  renderer.render({
    viewport: { width: 800, height: 600 },
    companions: pool.getSlots(),
    assets: {
      companionImages: {
        spiderSheet: { tag: 'spider', width: 320, height: 192 },
        pickupChests: { tag: 'chests', width: 256, height: 256 },
      },
    },
  });
  const spiderDraw = mock.ops.find((o) => o.op === 'drawImage' && o.img && o.img.tag === 'spider');
  assert.ok(spiderDraw && spiderDraw.filter.includes('hue-rotate'), 'blue spider must apply real-time blue tint');

  for (let i = 0; i < 40; i += 1) pool.update(50, 300 + i * 50, { x: 400, y: 300 });
  assert.equal(morphed.length, 1);
  assert.equal(morphed[0].fromPill, true);
  assert.equal(pool.getActiveCount(), 0);
});

test('Batch6A-7: 卡牌收口（VIII-正义？ 2–4 金箱子错峰落地音、VI-恋人？ 消耗状态给道具）与 type=chest 双保险调试口', async () => {
  // 1. VIII - 正义？(#64)：2–4 个金箱子 + 错峰落地各自触发 chest_drop
  const bus = new EventBus();
  const chestDropSounds = [];
  bus.on('audio:play', (p) => {
    if (p && p.name === 'chest_drop') chestDropSounds.push(p);
  });
  const pool = new CompanionPool({ eventBus: bus, random: () => 0.5 });

  for (const [r, expectedCount] of [
    [0.0, 2],
    [0.5, 3],
    [0.99, 4],
  ]) {
    pool.clear();
    chestDropSounds.length = 0;
    const res = cardEffects.executeCardEffect(64, {
      random: () => r,
      applyTempEffect() {},
      spawnParticles() {},
      spawnChests(kind, count, opts) {
        return pool.spawnChestRing(kind, count, Object.assign({ originX: 400, originY: 300 }, opts));
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.chestKind, 'chest_golden');
    assert.equal(res.chestCount, expectedCount);
    assert.equal(pool.getActiveCountByKind('chest_golden'), expectedCount);
    for (let i = 0; i < 40; i += 1) pool.update(33, i * 33);
    assert.equal(chestDropSounds.length, expectedCount, 'every spawned golden chest must play chest_drop once');
  }

  // 2. VI - 恋人？(#62)：消耗糖梅状态 + 调用 unlockRandomItem
  const consumedCosts = [];
  let unlockCalls = 0;
  const scheduled = [];
  const loversRes = cardEffects.executeCardEffect(62, {
    triggerExpression() {},
    spawnBloodStain() {},
    spawnParticles() {},
    consumePetStatus(cost) {
      consumedCosts.push(cost);
    },
    unlockRandomItem() {
      unlockCalls += 1;
    },
    schedule(delay, fn) {
      scheduled.push({ delay, fn });
    },
  });
  assert.equal(loversRes.ok, true);
  assert.equal(loversRes.unlocksItem, true);
  assert.equal(consumedCosts.length, 1);
  for (const s of scheduled) s.fn();
  assert.equal(unlockCalls, 1);

  const costRes = mainExports.handleConsumePetStatusInMain(
    { vitality: 15, fullness: 15, mood: 10, reason: 'card_lovers_rev' },
    { config: { economy: { vitality: 80, fullness: 10, mood: 5 } }, dryRun: true }
  );
  assert.equal(costRes.ok, true);
  assert.equal(costRes.economy.vitality, 65);
  assert.equal(costRes.economy.fullness, 0);
  assert.equal(costRes.economy.mood, 0);

  // 3. 开发态 HTTP 调试口：GET /dev/trigger?type=chest&kind=normal|golden + 正式包严格零放行
  const sentPayloads = [];
  const fakeWin = {
    isDestroyed: () => false,
    webContents: {
      send(ch, payload) {
        sentPayloads.push({ ch, payload });
      },
    },
  };

  // 正式打包态（isPackaged: true）即使带环境变量也 403 零放行
  const prodServer = mainExports.createDevTriggerHttpServer({
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: fakeWin,
    log: () => {},
  });
  await new Promise((resolve) => prodServer.listen(0, '127.0.0.1', resolve));
  try {
    const port = prodServer.address().port;
    const blocked = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=chest&kind=golden`);
    assert.equal(blocked.statusCode, 403);
    assert.equal(blocked.body.blocked, true);
    assert.equal(blocked.body.reason, 'dev_triggers_disabled');
    assert.equal(sentPayloads.length, 0);
  } finally {
    await new Promise((resolve) => prodServer.close(resolve));
  }

  // 开发态放行 normal & golden，拦截非法 kind=400
  const devServer = mainExports.createDevTriggerHttpServer({
    isPackaged: false,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: fakeWin,
    isQuitting: false,
    spared: false,
    log: () => {},
  });
  await new Promise((resolve) => devServer.listen(0, '127.0.0.1', resolve));
  try {
    const port = devServer.address().port;
    const resNormal = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=chest&kind=normal`);
    assert.equal(resNormal.statusCode, 200);
    assert.equal(resNormal.body.ok, true);
    assert.equal(resNormal.body.kind, 'chest_normal');

    const resGolden = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=chest&kind=golden`);
    assert.equal(resGolden.statusCode, 200);
    assert.equal(resGolden.body.ok, true);
    assert.equal(resGolden.body.kind, 'chest_golden');

    const resBad = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=chest&kind=unknown`);
    assert.equal(resBad.statusCode, 400);
    assert.equal(resBad.body.ok, false);
    assert.equal(resBad.body.reason, 'invalid_chest_kind');

    assert.equal(sentPayloads.length, 2);
    assert.equal(sentPayloads[0].payload.kind, 'chest_normal');
    assert.equal(sentPayloads[0].payload.bypassKindCap, true);
    assert.equal(sentPayloads[1].payload.kind, 'chest_golden');
    assert.equal(sentPayloads[1].payload.bypassKindCap, true);
  } finally {
    await new Promise((resolve) => devServer.close(resolve));
  }
});
