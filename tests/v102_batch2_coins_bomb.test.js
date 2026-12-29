'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { EventBus } = require('../src/core/event_bus.js');
const storageMod = require('../src/core/storage.js');
const economy = require('../src/core/economy.js');
const v102Drops = require('../src/core/v102_drops.js');
const reminders = require('../src/core/reminders.js');
const {
  CoinPool,
  GOLDEN_LIFETIME_MS,
  GOLDEN_TELEPORT_MARGIN_PX,
  GOLDEN_TELEPORT_MIN_DIST_PX,
  GOLDEN_COLLECT_FX_MS,
  GOLDEN_APPEAR_FLASH_MS,
  GOLDEN_TELEPORT_DROP_SOUND_DELAY_MS,
} = require('../src/engine/coin_pool.js');
const { BombPool, BOMB_DEFAULTS, BOMB_EXPLOSION_SFX_SLOTS } = require('../src/engine/bomb_pool.js');
const { Renderer } = require('../src/engine/renderer.js');
const { SpriteLoader } = require('../src/pet/sprite_loader.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { AudioManager, DEFAULT_SLOT_GAINS, DEFAULT_SLOT_FALLBACKS } = require('../src/core/audio.js');
const isaacManifest = require('../src/core/isaac_asset_manifest.js');
const mainExports = require('../main.js');

const ROOT_DIR = path.resolve(__dirname, '..');

test('Batch2-1: 存档三处同步（config.default.json / storage.js / main.js）与 daily_luck 跨零点持久化', () => {
  const defaultJson = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'data', 'config.default.json'), 'utf8')
  );
  assert.equal(defaultJson.economy.daily_luck, 0);
  assert.equal(defaultJson.economy.daily_luck_date, '');
  assert.equal(storageMod.DEFAULT_CONFIG.economy.daily_luck, 0);
  assert.equal(storageMod.DEFAULT_CONFIG.economy.daily_luck_date, '');

  const sanitized = mainExports.sanitizeBusinessConfig({
    economy: {
      coins: 42,
      daily_luck: 7,
      daily_luck_date: '2026-12-28',
    },
  });
  assert.equal(sanitized.economy.daily_luck, 7);
  assert.equal(sanitized.economy.daily_luck_date, '2026-12-28');

  // 文件适配器真实写入与重载不丢失 daily_luck / daily_luck_date
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b2-storage-'));
  try {
    const adapter = storageMod.createFileAdapter(fs, path, tmpDir);
    const store1 = new storageMod.Storage({ adapter, defaults: defaultJson });
    store1.update({
      economy: {
        coins: 15,
        daily_luck: 6,
        daily_luck_date: '2026-12-28',
      },
    });

    const store2 = new storageMod.Storage({ adapter, defaults: defaultJson });
    const reloaded = mainExports.sanitizeBusinessConfig(store2.load());
    assert.equal(reloaded.economy.coins, 15);
    assert.equal(reloaded.economy.daily_luck, 6);
    assert.equal(reloaded.economy.daily_luck_date, '2026-12-28');

    // 模拟跨自然日：2026-12-29 零点后自动归零并更新 daily_luck_date
    const nextDayMs = new Date(2026, 11, 29, 0, 5, 0).getTime();
    const viewNextDay = economy.buildEconomyView(reloaded.economy, nextDayMs);
    assert.equal(viewNextDay.daily_luck, 0);
    assert.equal(viewNextDay.daily_luck_date, '2026-12-29');

    const decayedNextDay = economy.applyOfflineDecay(reloaded.economy, nextDayMs);
    assert.equal(decayedNextDay.daily_luck, 0);
    assert.equal(decayedNextDay.daily_luck_date, '2026-12-29');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Batch2-2: 幸运硬币 +1¢、daily_luck 上限 +10、满币上限仍涨幸运值并并入 effectiveLuck', () => {
  const day1Ms = new Date(2026, 11, 28, 10, 0, 0).getTime();
  let eco = economy.sanitizeEconomyState({ coins: 99, has_deep_pockets: false, luck: 2, mood: 80, level: 1 });

  // 满 99 上限时拾取幸运硬币：余额不溢出，但 daily_luck 照常 +1
  const r1 = economy.addLuckyPennyReward(eco, { nowMs: day1Ms });
  assert.equal(r1.ok, true);
  assert.equal(r1.economy.coins, 99);
  assert.equal(r1.pocketAdded, 0);
  assert.equal(r1.dailyLuckBefore, 0);
  assert.equal(r1.dailyLuckAfter, 1);
  assert.equal(r1.dailyLuckMaxed, false);
  assert.equal(r1.economy.daily_luck_date, '2026-12-28');

  // effectiveLuck 正确并入 daily_luck（基础 2 + 心情>=80 加 1 + 当日幸运 1 = 4）
  assert.equal(economy.computeEffectiveLuck(r1.economy, day1Ms), 4);

  // 连续拾取至上限 +10 后不再超限
  eco = r1.economy;
  for (let i = 0; i < 12; i += 1) {
    eco = economy.addLuckyPennyReward(eco, { nowMs: day1Ms }).economy;
  }
  assert.equal(eco.daily_luck, 10);
  const rMaxed = economy.addLuckyPennyReward(eco, { nowMs: day1Ms });
  assert.equal(rMaxed.dailyLuckMaxed, true);
  assert.equal(rMaxed.dailyLuckAfter, 10);
  assert.equal(economy.computeEffectiveLuck(rMaxed.economy, day1Ms), 13); // 2 + 1 + 10

  // 跨日后 effectiveLuck 自动扣除过期的当日幸运
  const day2Ms = new Date(2026, 11, 29, 0, 1, 0).getTime();
  assert.equal(economy.computeEffectiveLuck(rMaxed.economy, day2Ms), 3); // 2 + 1 + 0
});

test('Batch2-3: 金硬币 8% 消失 / 92% 闪现工作区安全内框、12s 超时、30 枚离线折算上限与热切清场', () => {
  const bus = new EventBus();
  const sfxPlayed = [];
  const collected = [];
  bus.on('audio:play', (p) => sfxPlayed.push(p.name));
  bus.on('coin:collect', (p) => collected.push(p));

  // 确定性 RNG：前几次返回 0.5 (>=0.08 存活闪现)，最后一次返回 0.02 (<0.08 消失)
  const rolls = [0.1, 0.2, 0.5, 0.9, 0.1, 0.02];
  let idx = 0;
  const rng = () => rolls[Math.min(rolls.length - 1, idx++)];

  const pool = new CoinPool({ eventBus: bus, random: rng });
  const workArea = { x: 0, y: 0, width: 1280, height: 680 };
  const viewport = { width: 1280, height: 720 };

  const slot = pool.spawnCoin({
    kind: 'golden',
    originX: 600,
    originY: 300,
    source: 'slam',
    workArea,
    viewport,
  });
  assert.ok(slot);
  assert.equal(pool.getActiveCountByKind('golden'), 1);

  // 同屏活跃金硬币 <= 1
  const dup = pool.spawnCoin({
    kind: 'golden',
    originX: 620,
    originY: 320,
    source: 'spin',
    workArea,
    viewport,
  });
  assert.equal(dup, null);

  // 推进到可点击态
  for (let i = 0; i < 20; i += 1) pool.update(34, i * 34);
  const prevX = slot.x;
  const prevY = slot.y;

  // 第 1 次点击：roll = 0.5 >= 0.08 -> 闪现重生，且严格在 workArea 48px 安全边距内、距上次 >= 120px
  const hit1 = pool.collectCoinAt(prevX, prevY, 1000, { workArea, viewport });
  assert.ok(hit1);
  assert.equal(hit1.kind, 'golden');
  assert.equal(hit1.disappeared, false);
  assert.ok(hit1.teleportedTo);
  assert.ok(hit1.teleportedTo.x >= workArea.x + GOLDEN_TELEPORT_MARGIN_PX);
  assert.ok(hit1.teleportedTo.x <= workArea.x + workArea.width - GOLDEN_TELEPORT_MARGIN_PX);
  assert.ok(hit1.teleportedTo.y >= workArea.y + GOLDEN_TELEPORT_MARGIN_PX);
  assert.ok(hit1.teleportedTo.y <= workArea.y + workArea.height - GOLDEN_TELEPORT_MARGIN_PX);
  assert.ok(Math.hypot(hit1.teleportedTo.x - prevX, hit1.teleportedTo.y - prevY) >= GOLDEN_TELEPORT_MIN_DIST_PX);
  assert.equal(sfxPlayed.includes('penny_pickup'), true);

  // 第 2 次点击：roll = 0.02 < 0.08 -> 彻底消失
  const hit2 = pool.collectCoinAt(slot.x, slot.y, 1200, { workArea, viewport });
  assert.ok(hit2);
  assert.equal(hit2.disappeared, true);
  assert.equal(pool.getActiveCountByKind('golden'), 0);

  // 推进 collect 结束
  for (let i = 0; i < 20; i += 1) pool.update(34, 1200 + i * 34);
  assert.equal(pool.getActiveCoinCount(), 0);

  // 12s 闲置超时淡出与清理
  const poolTimeout = new CoinPool({ eventBus: bus, random: () => 0.5 });
  const slot2 = poolTimeout.spawnCoin({ kind: 'golden', originX: 400, originY: 300, workArea, viewport });
  assert.ok(slot2);
  // 完成 appear (33 ticks = 1100ms)
  for (let i = 0; i < 30; i += 1) poolTimeout.update(40, i * 40);
  assert.equal(slot2.phase, 'idle');
  // 推进到 11000ms（进入最后 2s 闪烁淡出）
  for (let i = 0; i < 275; i += 1) poolTimeout.update(40, 2000 + i * 40);
  assert.equal(slot2.active, true);
  assert.ok(slot2.alpha < 1);
  // 再推进 1500ms 超过 12000ms -> 彻底清理
  for (let i = 0; i < 40; i += 1) poolTimeout.update(40, 14000 + i * 40);
  assert.equal(poolTimeout.getActiveCoinCount(), 0);
  assert.equal(GOLDEN_LIFETIME_MS, 12000);

  // 离线折算模拟：永不 < 0.08 时严格卡在 30 枚硬上限
  const capped = v102Drops.simulateGoldenPennyBurst(() => 0.99);
  assert.equal(capped.coins, 30);
  assert.equal(capped.capped, true);
  assert.equal(capped.disappeared, false);

  // 第 4 次掷出 0.05 < 0.08 -> 精确 4 枚
  let k = 0;
  const burstSeq = [0.5, 0.5, 0.5, 0.05];
  const exact4 = v102Drops.simulateGoldenPennyBurst(() => burstSeq[k++]);
  assert.equal(exact4.coins, 4);
  assert.equal(exact4.disappeared, true);

  // 热切关闭桌面掉币：drainUncollectedCoins 对活跃金硬币与幸运硬币全部折算不吞币
  const poolDrain = new CoinPool({ eventBus: bus, random: () => 0.99 });
  poolDrain.spawnCoin({ kind: 'golden', originX: 400, originY: 300, workArea, viewport });
  poolDrain.spawnCoin({ kind: 'lucky', originX: 450, originY: 300, workArea, viewport });
  const drained = poolDrain.drainUncollectedCoins();
  assert.equal(drained.goldenCount, 1);
  assert.equal(drained.luckyCount, 1);
  assert.equal(drained.goldenBurstCoins, 30);
  assert.equal(poolDrain.getActiveCoinCount(), 0);
});

test('Batch2-4: 统一掉落判定引擎（Batch 3 升级为全局单掉落互斥轮盘：拖拽移除、喂食 50:50、幸运倍率不加成炸弹、系统态跳过）', () => {
  // 倍率公式核验（v1.0.3 轮盘有效幸运上限 11 -> 1.55x）
  assert.equal(v102Drops.computeLuckMultiplier(0), 1);
  assert.equal(v102Drops.computeLuckMultiplier(10), 1.5);
  assert.equal(v102Drops.computeLuckMultiplier(11), 1.55);
  assert.equal(v102Drops.computeLuckMultiplier(99), 1.55);

  // 金硬币 3%、幸运硬币 5% 受幸运加成保持原值；Batch 6B 卡牌/药丸/普通箱子/金箱子均调至 10%，红笑脸炸弹固定 10%
  assert.ok(Math.abs(v102Drops.computeDropRate('golden_penny', 0) - 0.03) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('golden_penny', 10) - 0.045) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('lucky_penny', 0) - 0.05) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('lucky_penny', 10) - 0.075) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('card', 0) - 0.10) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('card', 10) - 0.15) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('mega_troll_bomb', 0) - 0.10) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('mega_troll_bomb', 10) - 0.10) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('chest_normal', 0) - 0.10) < 1e-9);
  assert.ok(Math.abs(v102Drops.computeDropRate('chest_golden', 0) - 0.10) < 1e-9);

  // Batch 3 卡牌开启、Batch 4B 药丸正式开启
  assert.equal(v102Drops.DEFAULT_DROP_TABLE.card.enabled, true);
  assert.equal(v102Drops.DEFAULT_DROP_TABLE.pill.enabled, true);

  const fullAssets = { golden_penny: true, lucky_penny: true, mega_troll_bomb: true, card: true };

  // 单动作最多只掉 1 件东西：RNG=0.001 落入金硬币区间，仅产出 golden_penny
  const engineGold = new v102Drops.V102DropEngine({ random: () => 0.001 });
  assert.deepEqual(engineGold.rollForAction('slam', { dailyLuck: 5, availableAssets: fullAssets }), ['golden_penny']);

  // 拖拽已彻底移除掉落触发权
  assert.deepEqual(engineGold.rollForAction('dragging', { availableAssets: fullAssets }), []);

  // 喂食开心（happy）100% 进 50:50 卡牌/药丸专属池（绝不掉硬币/炸弹）
  assert.deepEqual(engineGold.rollForAction('happy', { availableAssets: fullAssets }), ['card']);

  // 待机自主动作（idle_action）v1.0.3 升级为 6 项 100% 稀有池（不含炸弹、首段为 card）
  assert.deepEqual(engineGold.rollForAction('idle_action', { availableAssets: fullAssets }), ['card']);

  // 系统态与被炸弹飞绝不掉落
  for (const sysAction of ['intro', 'spare', 'spared', 'summon', 'defeated', 'hidden']) {
    assert.deepEqual(engineGold.rollForAction(sysAction, { availableAssets: fullAssets }), []);
  }
  assert.deepEqual(
    engineGold.rollForAction('bounce', { isBombKnockback: true, availableAssets: fullAssets }),
    []
  );

  // 并发上限拦截不顺延：落入金硬币区间但上限已满 -> 直接返回空数组
  const cappedDrops = engineGold.rollForAction('spin', {
    availableAssets: fullAssets,
    activeCounts: { golden_penny: 1 },
  });
  assert.deepEqual(cappedDrops, []);
});

test('Batch2-5: 超级即爆炸弹（全屏/静音/饶恕守卫、不抢点击、追光标、3s 焦痕淡出、炸飞糖梅不套娃）', () => {
  const bus = new EventBus();
  const sfx = [];
  const exploded = [];
  const stateChanges = [];
  bus.on('audio:play', (p) => sfx.push(p));
  bus.on('bomb:explode', (p) => exploded.push(p));
  bus.on('pet:state_change', (p) => stateChanges.push(p));

  const sm = new PetStateMachine({
    eventBus: bus,
    enableSkills: true,
    getAnchor: () => ({ x: 500, y: 300 }),
    getPetCenter: () => ({ x: 500, y: 300 }),
  });

  const hitEvents = [];
  const bombPool = new BombPool({
    eventBus: bus,
    onHitPet: (info) => {
      hitEvents.push(info);
      sm.triggerBombKnockback(info, info.timestamp);
    },
  });

  // 绝不暴露任何鼠标命中目标方法（100% 鼠标穿透）
  assert.equal(typeof bombPool.getHitTargets, 'undefined');

  // 1. 全屏/静音/饶恕守卫：guardBlocked=true 严格阻止生成
  assert.equal(
    reminders.shouldSkipReminderPresentation({
      muted: false,
      isSpared: false,
      isPetInteractive: true,
      isPetVisible: true,
      fullscreenPaused: true,
    }),
    true
  );
  const blocked = bombPool.spawnBomb({ originX: 500, originY: 300, guardBlocked: true });
  assert.equal(blocked, null);

  // 2. 倒计时中途切入全屏/静音/饶恕：立刻静默销毁，绝不炸响、不留焦痕
  const midBomb = bombPool.spawnBomb({ originX: 500, originY: 300, x: 500, y: 300, guardBlocked: false });
  assert.ok(midBomb);
  assert.equal(bombPool.getActiveBombCount(), 1);
  bombPool.update(50, { guardBlocked: true });
  assert.equal(bombPool.getActiveBombCount(), 0);
  assert.equal(exploded.length, 0);
  assert.equal(bombPool.getActiveCraterCount(), 0);

  // 3. 正常生成 -> 追光标移动 -> 2600ms 引爆 -> 产生焦痕 -> 命中糖梅宝宝触发弹飞（带 isBombKnockback=true 防套娃）
  const liveBomb = bombPool.spawnBomb({
    originX: 480,
    originY: 300,
    x: 480,
    y: 300,
    guardBlocked: false,
    workArea: { x: 0, y: 0, width: 1280, height: 680 },
    viewport: { width: 1280, height: 720 },
  });
  assert.ok(liveBomb);
  // 同屏上限 <= 1
  assert.equal(bombPool.spawnBomb({ originX: 400, originY: 300 }), null);

  // 推进 200ms 追向 (600, 300)，确认正向靠近光标
  for (let i = 0; i < 5; i += 1) {
    bombPool.update(40, {
      cursorPos: { x: 600, y: 300 },
      petPos: { x: 500, y: 300 },
      petScale: 2,
      petInteractive: true,
      guardBlocked: false,
    });
  }
  assert.ok(liveBomb.x > 480);

  // 推进至引爆（剩余 2400ms+）
  for (let i = 0; i < 65; i += 1) {
    bombPool.update(40, {
      cursorPos: { x: 505, y: 300 },
      petPos: { x: 500, y: 300 },
      petScale: 2,
      petInteractive: true,
      guardBlocked: false,
    });
  }
  assert.equal(bombPool.getActiveBombCount(), 0);
  assert.equal(exploded.length, 1);
  assert.equal(exploded[0].hitPet, true);
  assert.equal(hitEvents.length, 1);
  assert.equal(sm.getState(), 'bounce');
  assert.equal(stateChanges[stateChanges.length - 1].isBombKnockback, true);

  // 爆炸音效为经 sounds.xml 核实的原版 SOUND_BOSS1_EXPLOSIONS（bomb_explosion_0/1），音量温和（<= 0.75 不爆麦）
  const boomSfx = sfx.find((s) => BOMB_EXPLOSION_SFX_SLOTS.includes(s.name));
  assert.ok(boomSfx);
  assert.ok(boomSfx.volumeScale > 0 && boomSfx.volumeScale <= 0.75);

  // 地面焦痕存在并在 3000ms 内线性淡出并彻底清理
  assert.equal(bombPool.getActiveCraterCount(), 1);
  const crater = bombPool.getCraterSlots().find((c) => c.active);
  assert.ok(crater);
  const initialAlpha = crater.alpha;
  for (let i = 0; i < 30; i += 1) bombPool.update(50, { guardBlocked: false }); // +1500ms
  assert.ok(crater.alpha < initialAlpha && crater.alpha > 0);
  for (let i = 0; i < 40; i += 1) bombPool.update(50, { guardBlocked: false }); // +2000ms (>3000ms)
  assert.equal(bombPool.getActiveCraterCount(), 0);

  // 主进程全屏缓存 1000ms TTL 核验
  let callCount = 0;
  const fakeDeps = {
    platform: 'win32',
    queryFn: (out) => {
      callCount += 1;
      out[0] = 3; // QUNS_RUNNING_D3D_FULL_SCREEN
      return 0;
    },
  };
  const fs1 = mainExports.getFullscreenStatusCached({ nowMs: 100000, force: true, deps: fakeDeps });
  const fs2 = mainExports.getFullscreenStatusCached({ nowMs: 100500, deps: fakeDeps });
  const fs3 = mainExports.getFullscreenStatusCached({ nowMs: 101100, deps: fakeDeps });
  assert.equal(fs1.fullscreenPaused, true);
  assert.equal(fs2.fullscreenPaused, true);
  assert.equal(fs3.fullscreenPaused, true);
  assert.equal(callCount, 2);
});

test('Batch2-6: 老用户 68 项核心态缺 v102 扩展素材时三类新实体全部静默跳过零抛错零白块', async () => {
  // 模拟 68 核心态（全部 v102 扩展字段为 null）
  const loader = new SpriteLoader({ imageLoader: async () => null });
  await loader.loadFromBundle({
    anm2: {
      coinGolden: null,
      coinLucky: null,
      megaTrollBomb: null,
      bombExplosion: null,
      bombCrater: null,
    },
    images: {
      coinGolden: null,
      coinLucky: null,
      bombPickup: null,
      bombSpark: null,
      bombExplosion: null,
      bombCrater: null,
    },
  });

  assert.equal(loader.hasGoldenPennyAssets(), false);
  assert.equal(loader.hasLuckyPennyAssets(), false);
  assert.equal(loader.hasMegaTrollBombAssets(), false);

  const engine = new v102Drops.V102DropEngine({ random: () => 0.0001 });
  const drops = engine.rollForAction('slam', {
    dailyLuck: 10,
    nowMs: 1000,
    availableAssets: {
      golden_penny: loader.hasGoldenPennyAssets(),
      lucky_penny: loader.hasLuckyPennyAssets(),
      mega_troll_bomb: loader.hasMegaTrollBombAssets(),
    },
  });
  assert.deepEqual(drops, []);

  const bombPool = new BombPool();
  assert.equal(bombPool.spawnBomb({ originX: 200, originY: 200, assetsAvailable: false }), null);

  // 即使渲染层收到缺失素材的槽位，也不抛错且不绘制任何白块/兜底方块
  let drawCalls = 0;
  const fakeCtx = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    arc() {},
    ellipse() {},
    fill() { drawCalls += 1; },
    fillRect() { drawCalls += 1; },
    drawImage() { drawCalls += 1; },
    imageSmoothingEnabled: false,
    globalAlpha: 1,
  };
  const fakeCanvas = { width: 800, height: 600, getContext: () => fakeCtx };
  const renderer = new Renderer(fakeCanvas);
  renderer.render({
    assets: loader.getRenderAssets(),
    coins: [
      { active: true, kind: 'golden', x: 100, y: 100, phase: 'idle', alpha: 1, blinkHidden: false, scale: 2 },
      { active: true, kind: 'lucky', x: 150, y: 100, phase: 'idle', alpha: 1, blinkHidden: false, scale: 2 },
    ],
    fx: {
      bombs: [{ active: true, x: 200, y: 200, scale: 2, animTick: 0, flashRatio: 0.5, pulseScale: 1.1 }],
      bombExplosions: [{ active: true, x: 200, y: 200, scale: 2, animTick: 2 }],
      bombCraters: [{ active: true, x: 200, y: 200, scale: 2, alpha: 0.8 }],
    },
  });
  assert.equal(drawCalls, 0);
});

test('Batch2.5-1: 金硬币旧位瞬态收集特效 + 新位 Appear 弹跳与星芒闪光 + 错开 penny_drop + 硬币首 7 帧隐身不漏绘兜底', () => {
  const bus = new EventBus();
  const sfxLog = [];
  bus.on('audio:play', (p) => sfxLog.push({ name: p.name, ts: p.timestamp }));

  // 第一次点击返回 0.5 (>=0.08 存活闪现)，第二次点击返回 0.02 (<0.08 彻底消失)
  const rolls = [0.2, 0.3, 0.5, 0.85, 0.15, 0.02];
  let idx = 0;
  const rng = () => rolls[Math.min(rolls.length - 1, idx++)];

  const pool = new CoinPool({ eventBus: bus, random: rng });
  const workArea = { x: 0, y: 0, width: 1280, height: 680 };
  const viewport = { width: 1280, height: 720 };

  const slot = pool.spawnCoin({
    kind: 'golden',
    originX: 600,
    originY: 300,
    source: 'dev_trigger',
    workArea,
    viewport,
  });
  assert.ok(slot);
  // 推进到可点击态
  for (let i = 0; i < 20; i += 1) pool.update(34, i * 34);
  const oldX = slot.x;
  const oldY = slot.y;
  sfxLog.length = 0;

  // 1. 命中 92% 存活闪现：旧位 collect_burst + 新位 appear_flash + slot 重置为 appear 态（严禁直接 idle）
  const hit1 = pool.collectCoinAt(oldX, oldY, 1000, { workArea, viewport });
  assert.ok(hit1);
  assert.equal(hit1.disappeared, false);
  assert.ok(hit1.teleportedTo);
  assert.equal(slot.phase, 'appear');
  assert.equal(slot.x, hit1.teleportedTo.x);
  assert.equal(slot.y, hit1.teleportedTo.y);

  const activeFx = pool.getCoinFxSlots().filter((f) => f.active);
  assert.equal(activeFx.length, 2);
  const oldCollectFx = activeFx.find((f) => f.type === 'collect_burst');
  const newAppearFx = activeFx.find((f) => f.type === 'appear_flash');
  assert.ok(oldCollectFx);
  assert.ok(newAppearFx);
  assert.equal(oldCollectFx.x, oldX);
  assert.equal(oldCollectFx.y, oldY);
  assert.equal(newAppearFx.x, hit1.teleportedTo.x);
  assert.equal(newAppearFx.y, hit1.teleportedTo.y);

  // 瞬态特效严格非交互（不增加 hitTargets）
  assert.equal(pool.getHitTargets().length, 1);

  // 点击瞬间只播 penny_pickup，尚未播 penny_drop
  assert.equal(sfxLog.filter((s) => s.name === 'penny_pickup').length, 1);
  assert.equal(sfxLog.filter((s) => s.name === 'penny_drop').length, 0);

  // 推进 100ms（>= GOLDEN_TELEPORT_DROP_SOUND_DELAY_MS）：错开触发 penny_drop
  pool.update(50, 1050);
  pool.update(50, 1100);
  assert.equal(sfxLog.filter((s) => s.name === 'penny_drop').length, 1);

  // 推进 450ms（> GOLDEN_COLLECT_FX_MS & GOLDEN_APPEAR_FLASH_MS）：瞬态特效全部自动销毁
  for (let i = 0; i < 10; i += 1) pool.update(45, 1100 + (i + 1) * 45);
  assert.equal(pool.getActiveCoinFxCount(), 0);
  assert.ok(GOLDEN_COLLECT_FX_MS >= 300 && GOLDEN_COLLECT_FX_MS <= 400);
  assert.ok(GOLDEN_APPEAR_FLASH_MS >= 300 && GOLDEN_APPEAR_FLASH_MS <= 400);
  assert.ok(GOLDEN_TELEPORT_DROP_SOUND_DELAY_MS >= 80 && GOLDEN_TELEPORT_DROP_SOUND_DELAY_MS <= 120);

  // 推进完成 Appear -> 切入 Idle
  for (let i = 0; i < 20; i += 1) pool.update(40, 2000 + i * 40);
  assert.equal(slot.phase, 'idle');

  // 2. 命中 8% 消失：旧位播放 Collect + 星芒粒子，不再生成新币
  const hit2 = pool.collectCoinAt(slot.x, slot.y, 3000, { workArea, viewport });
  assert.ok(hit2);
  assert.equal(hit2.disappeared, true);
  assert.equal(slot.phase, 'collect');
  assert.equal(pool.getActiveCoinFxCount(), 1);
  assert.equal(pool.getActiveCountByKind('golden'), 0);

  // 3. 横向核查：硬币 Appear 首 7 帧 Visible=false 时绝不漏绘阴影或兜底椭圆
  let leakDraws = 0;
  const spyCtx = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    arc() {},
    ellipse() {},
    fill() { leakDraws += 1; },
    fillRect() { leakDraws += 1; },
    drawImage() { leakDraws += 1; },
    imageSmoothingEnabled: false,
    globalAlpha: 1,
  };
  const fakeCanvas = { width: 800, height: 600, getContext: () => spyCtx };
  const renderer = new Renderer(fakeCanvas);
  const hiddenFirstFrameAnm2 = {
    animations: {
      Appear: {
        durationTicks: 33,
        loop: false,
        layers: [
          {
            frames: [
              {
                startTick: 0,
                endTick: 7,
                visible: false,
                xPosition: 0,
                yPosition: -4,
                xPivot: 16,
                yPivot: 8,
                xCrop: 0,
                yCrop: 0,
                width: 32,
                height: 16,
                xScale: 100,
                yScale: 100,
                rotation: 0,
                alphaTint: 255,
              },
            ],
          },
        ],
      },
    },
  };
  renderer.render({
    assets: {
      coinImages: { penny: { complete: true, naturalWidth: 64, naturalHeight: 64 } },
      coinAnm2: { penny: hiddenFirstFrameAnm2 },
    },
    coins: [{ active: true, kind: 'penny', x: 100, y: 100, phase: 'appear', animTick: 2, alpha: 1, blinkHidden: false, scale: 2 }],
  });
  assert.equal(leakDraws, 0);
});

test('Batch2.5-2: 全部 15 个 v102/sfx 槽位（含原版炸弹爆炸音 0/1 与 Batch 3 塔罗牌核真音效）全链路 100% 贯通', async () => {
  const expected15 = [
    'pickup_lucky',
    'bomb_fuse_fizzle',
    'bomb_explosion_0',
    'bomb_explosion_1',
    'devil_card',
    'thumbs_up',
    'thumbs_down',
    'fart',
    'pill_gulp',
    'pill_vomit',
    'moms_random_pill',
    'card_flip_light',
    'card_flip_dark',
    'card_holy',
    'card_unholy',
    'pill_drop',
    'thumbs_up_amplified',
    'thumbs_down_amplified',
    'fart_mega',
    'defeat_splat',
    'defeat_0',
    'defeat_2',
    'heart_drop',
    'heart_red_pickup',
    'key_drop',
    'key_pickup',
    'chest_drop',
    'chest_open',
    'pill_derp_0',
    'pill_derp_1',
    'pill_teleport_1',
    'pill_teleport_2',
    'pill_battery_charge',
    'pill_powerup_spewer',
    'pill_powerup_spewer_amp',
    'baby_hurt_1',
    'baby_hurt_2',
    'meat_impact',
    'blood_bank_touched',
    'card_superholy',
    'card_choir',
    'card_death_mix',
    'black_heart_burst',
    'mom_evil_laugh',
    'red_lightning_burst',
    'rock_crumble',
    'bone_snap',
    'eden_glitch',
  ];

  // 1. 清单 + 主进程 V102_SFX_SLOTS + 默认增益表全部 35 项零遗漏
  const manifestSlots = isaacManifest.V102_SFX_ASSET_MAPPINGS.map((m) => m.slot);
  assert.deepEqual(manifestSlots, expected15);
  assert.deepEqual(Array.from(mainExports.V102_SFX_SLOTS), expected15);
  for (const slot of expected15) {
    assert.ok(
      typeof DEFAULT_SLOT_GAINS[slot] === 'number' && DEFAULT_SLOT_GAINS[slot] > 0,
      `missing default slot gain for ${slot}`
    );
  }
  assert.ok(DEFAULT_SLOT_GAINS.pickup_lucky >= 1.2, 'pickup_lucky should have loudness balance boost');

  // 2. 隔离临时目录写入 15 个最小合法 RIFF/WAV，验证 scanSfxBundleOnce 全量扫描命中
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b25-sfx-'));
  try {
    const sfxDir = path.join(tmpDir, 'assets', 'raw', 'v102', 'sfx');
    fs.mkdirSync(sfxDir, { recursive: true });
    // 最小 44+4 字节合法 PCM WAV
    const wavBuf = Buffer.alloc(48);
    wavBuf.write('RIFF', 0);
    wavBuf.writeUInt32LE(40, 4);
    wavBuf.write('WAVE', 8);
    wavBuf.write('fmt ', 12);
    wavBuf.writeUInt32LE(16, 16);
    wavBuf.writeUInt16LE(1, 20);
    wavBuf.writeUInt16LE(1, 22);
    wavBuf.writeUInt32LE(22050, 24);
    wavBuf.writeUInt32LE(44100, 28);
    wavBuf.writeUInt16LE(2, 32);
    wavBuf.writeUInt16LE(16, 34);
    wavBuf.write('data', 36);
    wavBuf.writeUInt32LE(4, 40);

    for (const slot of expected15) {
      fs.writeFileSync(path.join(sfxDir, `${slot}.wav`), wavBuf);
    }

    const scanned = mainExports.scanSfxBundleOnce(null, {
      userDataDir: tmpDir,
      resourcesPath: null,
      appRootDir: null,
    });
    for (const slot of expected15) {
      assert.ok(scanned[slot] && scanned[slot].dataBase64, `scanSfxBundleOnce missed ${slot}`);
    }

    // 3. 验证 AudioManager.preloadFromBundle 解码全部 15 个槽位并支持 play() 与增益调节
    const createdLocalGains = [];
    const fakeCtx = {
      state: 'running',
      destination: {},
      createGain() {
        const node = { gain: { value: 1 }, connect() {} };
        createdLocalGains.push(node);
        return node;
      },
      createBufferSource() {
        return { buffer: null, connect() {}, start() {}, stop() {}, onended: null };
      },
      decodeAudioData(_ab, ok) {
        ok({ duration: 0.42 });
      },
    };
    const mgr = new AudioManager({ audioContextFactory: () => fakeCtx, muted: false, sfxVolume: 5 });
    const ready = await mgr.preloadFromBundle(scanned);
    for (const slot of expected15) {
      assert.ok(ready.includes(slot), `AudioManager failed to decode ${slot}`);
      assert.equal(mgr.play(slot), true, `AudioManager.play(${slot}) returned false`);
      assert.equal(mgr.getPlayCount(slot), 1);
    }
    const stats = mgr.getDecodedSlotStats(expected15);
    for (const slot of expected15) {
      assert.equal(stats[slot].decoded, true);
      assert.ok(stats[slot].durationSec > 0);
    }
    // pickup_lucky 增益应走 localGain = 1.25
    assert.ok(createdLocalGains.some((g) => Math.abs(g.gain.value - DEFAULT_SLOT_GAINS.pickup_lucky) < 1e-6));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Batch2.5-3: F6/F7/F8 + Shift+F6/F7/F8 + Alt+F8 隔离调试热键绑定、通道定义与超级即爆炸弹全生命周期回归', () => {
  assert.deepEqual(
    mainExports.DEV_TRIGGER_BINDINGS.map((b) => ({ accelerator: b.accelerator, kind: b.kind })),
    [
      { accelerator: 'F6', kind: 'golden_penny' },
      { accelerator: 'F7', kind: 'lucky_penny' },
      { accelerator: 'F8', kind: 'mega_troll_bomb' },
      { accelerator: 'Shift+F6', kind: 'tarot_card_upright' },
      { accelerator: 'Alt+F6', kind: 'tarot_card_reverse' },
      { accelerator: 'Shift+F7', kind: 'pill_random' },
      { accelerator: 'Alt+F7', kind: 'pill_cycle' },
      { accelerator: 'Shift+F8', kind: 'reminder_hourly' },
      { accelerator: 'Alt+F8', kind: 'reminder_sedentary' },
    ]
  );
  assert.equal(mainExports.CHANNELS.DEV_TRIGGER, 'baby-plum:dev-trigger');
  assert.equal(mainExports.CHANNELS.DEV_TRIGGER_RESULT, 'baby-plum:dev-trigger-result');

  // getFullscreenStatusCached 正常桌面 QUNS_ACCEPTS_NOTIFICATIONS=5 时不误判全屏
  const normalDesktop = mainExports.getFullscreenStatusCached({
    nowMs: 200000,
    force: true,
    deps: {
      platform: 'win32',
      queryFn: (out) => {
        out[0] = 5;
        return 0;
      },
    },
  });
  assert.equal(normalDesktop.fullscreenPaused, false);
  assert.equal(normalDesktop.qunsState, 5);

  // QUNS_BUSY=2 时结合前台窗口全屏复核：自身全屏透明画布触发的假阳性放行，真实外部全屏视频（如 B 站全屏）拦截
  const busyFalsePositive = mainExports.getFullscreenStatusCached({
    nowMs: 202000,
    force: true,
    deps: {
      platform: 'win32',
      queryFn: (out) => {
        out[0] = 2;
        return 0;
      },
      isForegroundFullscreenFn: () => false,
    },
  });
  assert.equal(busyFalsePositive.qunsState, 2);
  assert.equal(busyFalsePositive.fullscreenPaused, false);

  const busyRealFullscreen = mainExports.getFullscreenStatusCached({
    nowMs: 204000,
    force: true,
    deps: {
      platform: 'win32',
      queryFn: (out) => {
        out[0] = 2;
        return 0;
      },
      isForegroundFullscreenFn: () => true,
    },
  });
  assert.equal(busyRealFullscreen.qunsState, 2);
  assert.equal(busyRealFullscreen.fullscreenPaused, true);
});

test('Batch2.6-1: Win32 前台窗口全屏判定排雷（最大化/最小化/隐藏/壳窗口不误判，退出全屏后立刻恢复）', () => {
  const selfPid = 12345;
  const mon = { left: 0, top: 0, right: 2880, bottom: 1800 };

  // 1. 真实全屏视频（Chrome/Edge 清除 WS_CAPTION & WS_THICKFRAME 并覆盖整屏）-> true
  const trueFs = mainExports.evaluateForegroundWindowFullscreen(
    {
      hwnd: 1001,
      fgPid: 8888,
      fgClassName: 'Chrome_WidgetWin_1',
      isVisible: true,
      isIconic: false,
      isZoomed: false,
      style: 0x16000000,
      fgRect: { left: 0, top: 0, right: 2880, bottom: 1800 },
      monitorRect: mon,
    },
    selfPid
  );
  assert.equal(trueFs.isFullscreen, true);
  assert.equal(trueFs.reason, 'ok_fullscreen');

  // 2. 最大化带标题栏/边框浏览器窗口（即使任务栏自动隐藏导致 rect 覆盖整屏）-> false（绝不误判）
  const maximizedBrowser = mainExports.evaluateForegroundWindowFullscreen(
    {
      hwnd: 1002,
      fgPid: 8888,
      fgClassName: 'Chrome_WidgetWin_1',
      isVisible: true,
      isIconic: false,
      isZoomed: true,
      style: 0x17cf0000, // 含 WS_CAPTION (0x00C00000) | WS_THICKFRAME (0x00040000)
      fgRect: { left: -8, top: -8, right: 2888, bottom: 1808 },
      monitorRect: mon,
    },
    selfPid
  );
  assert.equal(maximizedBrowser.isFullscreen, false);
  assert.equal(maximizedBrowser.reason, 'maximized_framed_window');

  // 3. 最小化窗口（关闭/最小化视频后残留）-> false
  const minimizedWin = mainExports.evaluateForegroundWindowFullscreen(
    {
      hwnd: 1003,
      fgPid: 8888,
      fgClassName: 'Chrome_WidgetWin_1',
      isVisible: true,
      isIconic: true,
      isZoomed: false,
      style: 0x16000000,
      fgRect: { left: 0, top: 0, right: 2880, bottom: 1800 },
      monitorRect: mon,
    },
    selfPid
  );
  assert.equal(minimizedWin.isFullscreen, false);
  assert.equal(minimizedWin.reason, 'iconic_minimized');

  // 4. 不可见隐藏窗口 -> false
  const hiddenWin = mainExports.evaluateForegroundWindowFullscreen(
    {
      hwnd: 1004,
      fgPid: 8888,
      fgClassName: 'Chrome_WidgetWin_1',
      isVisible: false,
      isIconic: false,
      isZoomed: false,
      style: 0x16000000,
      fgRect: { left: 0, top: 0, right: 2880, bottom: 1800 },
      monitorRect: mon,
    },
    selfPid
  );
  assert.equal(hiddenWin.isFullscreen, false);
  assert.equal(hiddenWin.reason, 'not_visible');

  // 5. Windows 桌面/任务栏壳窗口与桌宠自身窗口 -> false
  for (const shellCls of ['Progman', 'WorkerW', 'Shell_TrayWnd', 'MultitaskingViewFrame']) {
    const shellRes = mainExports.evaluateForegroundWindowFullscreen(
      {
        hwnd: 1005,
        fgPid: 4000,
        fgClassName: shellCls,
        isVisible: true,
        isIconic: false,
        isZoomed: false,
        style: 0x16000000,
        fgRect: { left: 0, top: 0, right: 2880, bottom: 1800 },
        monitorRect: mon,
      },
      selfPid
    );
    assert.equal(shellRes.isFullscreen, false, `${shellCls} must not be treated as fullscreen`);
    assert.equal(shellRes.reason, 'shell_class');
  }

  const selfRes = mainExports.evaluateForegroundWindowFullscreen(
    {
      hwnd: 1006,
      fgPid: selfPid,
      fgClassName: 'Chrome_WidgetWin_1',
      isVisible: true,
      isIconic: false,
      isZoomed: false,
      style: 0x16000000,
      fgRect: { left: 0, top: 0, right: 2880, bottom: 1800 },
      monitorRect: mon,
    },
    selfPid
  );
  assert.equal(selfRes.isFullscreen, false);
  assert.equal(selfRes.reason, 'self_process');

  // 6. 全屏 -> 退出全屏（force=true 绕过 1000ms TTL 立刻恢复 false）
  let fakeState = true;
  const switchingDeps = {
    platform: 'win32',
    queryFn: (out) => {
      out[0] = 2; // QUNS_BUSY
      return 0;
    },
    inspectForegroundFn: () =>
      fakeState
        ? trueFs
        : maximizedBrowser,
  };
  const duringFs = mainExports.getFullscreenStatusCached({ nowMs: 500000, force: true, deps: switchingDeps });
  assert.equal(duringFs.fullscreenPaused, true);
  assert.equal(duringFs.fgDiag.fgClassName, 'Chrome_WidgetWin_1');

  fakeState = false;
  // 200ms 后强制刷新（如用户退出全屏立刻按 F8）必须立刻返回 false
  const afterExitFs = mainExports.getFullscreenStatusCached({ nowMs: 500200, force: true, deps: switchingDeps });
  assert.equal(afterExitFs.fullscreenPaused, false);
  assert.equal(afterExitFs.fgDiag.reason, 'maximized_framed_window');
});

test('Batch2.6-2: 炸弹被全屏/静音/饶恕中断后槽位 100% 归零不泄漏 + 原版爆炸音双样本随机贯通', () => {
  const bus = new EventBus();
  const sfxLog = [];
  bus.on('audio:play', (p) => sfxLog.push(p));

  let forcedRoll = 0.2;
  const pool = new BombPool({ eventBus: bus, random: () => forcedRoll });

  // 多次生成并中途被全屏/静音/饶恕打断，确保槽位严格归零绝不卡死 activeBombs <= 1
  for (let round = 0; round < 5; round += 1) {
    const b = pool.spawnBomb({ originX: 400, originY: 300, guardBlocked: false });
    assert.ok(b, `round ${round} spawn failed`);
    assert.equal(pool.getActiveBombCount(), 1);
    if (round % 2 === 0) {
      pool.update(40, { guardBlocked: true });
    } else {
      pool.cancelActiveBombs();
    }
    assert.equal(pool.getActiveBombCount(), 0);
  }

  // 恢复后连续两次正常引爆：分别命中 bomb_explosion_0 与 bomb_explosion_1
  const firedNames = [];
  for (const detRoll of [0.1, 0.9]) {
    sfxLog.length = 0;
    forcedRoll = detRoll;
    const b = pool.spawnBomb({ originX: 400, originY: 300, guardBlocked: false });
    assert.ok(b);
    for (let step = 0; step < 60; step += 1) {
      pool.update(50, { guardBlocked: false });
    }
    assert.equal(pool.getActiveBombCount(), 0);
    const hit = sfxLog.find((e) => BOMB_EXPLOSION_SFX_SLOTS.includes(e.name));
    assert.ok(hit, `expected bomb_explosion_0/1 on detonation (roll=${detRoll})`);
    firedNames.push(hit.name);
  }
  assert.deepEqual(firedNames, ['bomb_explosion_0', 'bomb_explosion_1']);
});

test('Batch2.6-3: 扩展音效降级兜底（pickup_lucky 未解码时回退 penny_pickup；bomb_explosion_0 未解码时回退 explosion_strong1）', async () => {
  assert.deepEqual(Array.from(DEFAULT_SLOT_FALLBACKS.pickup_lucky), ['penny_pickup']);
  assert.deepEqual(Array.from(DEFAULT_SLOT_FALLBACKS.bomb_explosion_0), ['bomb_explosion_1', 'explosion_strong1']);
  assert.deepEqual(Array.from(DEFAULT_SLOT_FALLBACKS.bomb_explosion_1), ['bomb_explosion_0', 'explosion_strong1']);

  const playedBuffers = [];
  const fakeCtx = {
    state: 'running',
    destination: {},
    createGain() {
      return { gain: { value: 1 }, connect() {} };
    },
    createBufferSource() {
      return {
        buffer: null,
        connect() {},
        start() {
          playedBuffers.push(this.buffer && this.buffer.tag);
        },
        stop() {},
        onended: null,
      };
    },
    decodeAudioData(ab, ok, err) {
      const tag = Buffer.from(ab).toString('utf8');
      if (tag === 'FAIL_DECODE') {
        err(new Error('decode failed'));
        return;
      }
      ok({ duration: 0.35, tag });
    },
  };

  const mgr = new AudioManager({ audioContextFactory: () => fakeCtx, muted: false, sfxVolume: 5 });
  await mgr.preloadFromBundle({
    penny_pickup: { url: 'file:///penny_pickup.wav', dataBase64: Buffer.from('PENNY_CORE').toString('base64') },
    explosion_strong1: { url: 'file:///explosion_strong1.wav', dataBase64: Buffer.from('STRONG_CORE').toString('base64') },
    pickup_lucky: { url: 'file:///pickup_lucky.wav', dataBase64: Buffer.from('FAIL_DECODE').toString('base64') },
  });

  // pickup_lucky 解码失败/未就绪 -> 自动回退播放核心 penny_pickup
  assert.equal(mgr.getDecodedSlotInfo('pickup_lucky').decoded, false);
  assert.equal(mgr.play('pickup_lucky'), true);
  assert.equal(playedBuffers[playedBuffers.length - 1], 'PENNY_CORE');
  assert.equal(mgr.getPlayCount('penny_pickup'), 1);

  // bomb_explosion_0 / 1 未导入 -> 自动回退播放核心 explosion_strong1
  assert.equal(mgr.play('bomb_explosion_0'), true);
  assert.equal(playedBuffers[playedBuffers.length - 1], 'STRONG_CORE');

  // 静音时即使存在兜底槽位也严禁播放
  mgr.setMuted(true);
  assert.equal(mgr.play('pickup_lucky'), false);
  mgr.setMuted(false);

  // 热重载补齐 pickup_lucky 与 bomb_explosion_0 后，立刻优先播放真实原版音效
  await mgr.preloadFromBundle({
    pickup_lucky: { url: 'file:///pickup_lucky.wav', dataBase64: Buffer.from('LUCKY_REAL').toString('base64') },
    bomb_explosion_0: { url: 'file:///bomb_explosion_0.wav', dataBase64: Buffer.from('BOSS_BOOM_0').toString('base64') },
  });
  assert.equal(mgr.play('pickup_lucky'), true);
  assert.equal(playedBuffers[playedBuffers.length - 1], 'LUCKY_REAL');
  assert.equal(mgr.play('bomb_explosion_0'), true);
  assert.equal(playedBuffers[playedBuffers.length - 1], 'BOSS_BOOM_0');
});

test('Batch2.6-4: reloadRuntimeAssetsAfterImport 失效并重刷主进程缓存并向双窗广播 ASSETS_RELOADED', () => {
  assert.equal(mainExports.CHANNELS.ASSETS_RELOADED, 'baby-plum:assets-reloaded');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b26-hotreload-'));
  try {
    const sfxDir = path.join(tmpDir, 'assets', 'raw', 'v102', 'sfx');
    fs.mkdirSync(sfxDir, { recursive: true });
    const wavBuf = Buffer.alloc(48);
    wavBuf.write('RIFF', 0);
    wavBuf.writeUInt32LE(40, 4);
    wavBuf.write('WAVE', 8);
    wavBuf.write('fmt ', 12);
    wavBuf.writeUInt32LE(16, 16);
    wavBuf.writeUInt16LE(1, 20);
    wavBuf.writeUInt16LE(1, 22);
    wavBuf.writeUInt32LE(22050, 24);
    wavBuf.writeUInt32LE(44100, 28);
    wavBuf.writeUInt16LE(2, 32);
    wavBuf.writeUInt16LE(16, 34);
    wavBuf.write('data', 36);
    wavBuf.writeUInt32LE(4, 40);
    fs.writeFileSync(path.join(sfxDir, 'bomb_explosion_0.wav'), wavBuf);
    fs.writeFileSync(path.join(sfxDir, 'bomb_explosion_1.wav'), wavBuf);
    fs.writeFileSync(path.join(sfxDir, 'pickup_lucky.wav'), wavBuf);

    const sentMain = [];
    const sentPanel = [];
    const fakeMainWin = {
      isDestroyed: () => false,
      webContents: { send: (ch, payload) => sentMain.push({ ch, payload }) },
    };
    const fakePanelWin = {
      isDestroyed: () => false,
      webContents: { send: (ch, payload) => sentPanel.push({ ch, payload }) },
    };

    const res = mainExports.reloadRuntimeAssetsAfterImport({
      reason: 'test_hot_reload',
      resolveOpts: { userDataDir: tmpDir, resourcesPath: null, appRootDir: null },
      mainWindow: fakeMainWin,
      panelWindow: fakePanelWin,
    });

    assert.equal(res.ok, true);
    assert.equal(res.notifiedMain, true);
    assert.equal(res.notifiedPanel, true);
    assert.ok(res.sfxLoadedSlots.includes('bomb_explosion_0'));
    assert.ok(res.sfxLoadedSlots.includes('bomb_explosion_1'));
    assert.ok(res.sfxLoadedSlots.includes('pickup_lucky'));
    assert.equal(sentMain.length, 1);
    assert.equal(sentMain[0].ch, mainExports.CHANNELS.ASSETS_RELOADED);
    assert.equal(sentPanel.length, 1);
    assert.equal(sentPanel[0].ch, mainExports.CHANNELS.ASSETS_RELOADED);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
