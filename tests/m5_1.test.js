'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { EventBus } = require('../src/core/event_bus.js');
const { Storage, DEFAULT_ECONOMY, createFileAdapter } = require('../src/core/storage.js');
const economyCore = require('../src/core/economy.js');
const { BulletPool } = require('../src/engine/bullet_pool.js');
const { CoinPool, rollBounceCoinKind, DROP_SOUND_TICK, APPEAR_TICKS } = require('../src/engine/coin_pool.js');
const { Renderer } = require('../src/engine/renderer.js');
const { SpriteLoader, parseAnm2Xml, clampTint } = require('../src/pet/sprite_loader.js');
const { InputRouter } = require('../src/pet/input_router.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { Pomodoro } = require('../src/features/pomodoro.js');
const { PassThroughController, isPointInCircle } = require('../src/app.js');

const ROOT = path.join(__dirname, '..');
const SKINS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skins.json'), 'utf8'));
const SKILLS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));
const CONFIG_DEFAULT = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.default.json'), 'utf8'));

const HUSH_PROJ_XML = fs.readFileSync(
  path.join(ROOT, 'assets', 'raw', 'tears', 'variants', '009.006_hush projectile.anm2'),
  'utf8'
);
const HUSH_POOF_XML = fs.readFileSync(
  path.join(ROOT, 'assets', 'raw', 'tears', 'variants', '1000.102_bullet poof_hush.anm2'),
  'utf8'
);
const CREEP_WHITE_XML = fs.readFileSync(
  path.join(ROOT, 'assets', 'raw', 'tears', 'variants', '1000.025_creep (white).anm2'),
  'utf8'
);
const PENNY_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', 'coins', '005.021_penny.anm2'), 'utf8');
const NICKEL_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', 'coins', '005.022_nickel.anm2'), 'utf8');
const DIME_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', 'coins', '005.023_dime.anm2'), 'utf8');
const BOSS_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', '908.000_baby plum.anm2'), 'utf8');

test('M5.1-1 皮肤 tear_theme 映射、009.006 Tint=360 钳位、实体 colorTheme 绑定与对象池归零重置', async () => {
  // 1. skins.json 4 套皮肤 tear_theme 映射正确
  const themeBySkin = Object.fromEntries(SKINS_FILE.skins.map((s) => [s.id, s.tear_theme]));
  assert.deepEqual(themeBySkin, {
    classic: 'red',
    delirium: 'white',
    fruity: 'purple',
    delirium_fruity: 'white',
  });

  // 2. 009.006_hush projectile.anm2 内 Tint=360 必须被钳位至 [0, 255]
  assert.equal(clampTint(360), 255);
  assert.equal(clampTint(-10), 0);
  const hushProj = parseAnm2Xml(HUSH_PROJ_XML);
  assert.ok(hushProj && hushProj.animationNames.length === 13);
  for (const name of hushProj.animationNames) {
    const frames = hushProj.animations[name].layers[0].frames;
    for (const f of frames) {
      assert.ok(f.redTint >= 0 && f.redTint <= 255, `${name} redTint out of range: ${f.redTint}`);
      assert.ok(f.greenTint >= 0 && f.greenTint <= 255, `${name} greenTint out of range`);
      assert.ok(f.blueTint >= 0 && f.blueTint <= 255, `${name} blueTint out of range`);
      assert.ok(f.xCrop >= 0 && f.xCrop + f.width <= 256);
      assert.ok(f.yCrop >= 0 && f.yCrop + f.height <= 64);
    }
  }

  // 3. 1000.102_bullet poof_hush.anm2 解析合法（含大写 Visible="True"、15 帧 64x64）
  const hushPoof = parseAnm2Xml(HUSH_POOF_XML);
  assert.ok(hushPoof && hushPoof.animations.Poof.durationTicks === 15);
  assert.equal(hushPoof.animations.Poof.layers[0].frames[0].visible, true);

  // 4. 1000.025_creep (white).anm2 强制忽略根 Delay=4，以图层 22 帧为准
  const creepWhite = parseAnm2Xml(CREEP_WHITE_XML);
  assert.ok(creepWhite && creepWhite.animationNames.length === 24);
  for (const name of creepWhite.animationNames) {
    assert.equal(creepWhite.animations[name].durationTicks, 22, `${name} must use layer delay 22, not root 4`);
  }

  // 5. 实体级 colorTheme 绑定：招式中途热切皮肤，旧泪弹不闪变、落地水花继承旧色系、回收槽位重置为 red
  const bus = new EventBus();
  const pool = new BulletPool({ eventBus: bus, config: { max_bullets: 2, max_splashes: 4, max_stains: 4 } });

  const bWhite = pool.spawnBullet({
    x: 100,
    y: 100,
    vx: 10,
    vy: 0,
    z: 2,
    vz: -50,
    gravity: 200,
    colorTheme: 'white',
    source: 'slam',
  });
  const bPurple = pool.spawnBullet({
    x: 120,
    y: 300,
    vx: 10,
    vy: 0,
    z: 40,
    vz: 0,
    gravity: 10,
    colorTheme: 'purple',
    source: 'spin',
  });
  assert.equal(bWhite.colorTheme, 'white');
  assert.equal(bPurple.colorTheme, 'purple');

  // 推进一帧让 bWhite 落地：其落地水花必须继承 'white'，bWhite 槽位被 resetBulletSlot 归零回 'red'，bPurple 保持 'purple'
  pool.update(50, { width: 800, height: 600 });
  assert.equal(bWhite.active, false);
  assert.equal(bWhite.colorTheme, 'red', 'recycled bullet slot must reset colorTheme to red');
  assert.equal(bPurple.active, true);
  assert.equal(bPurple.colorTheme, 'purple', 'in-flight bullet must keep its original colorTheme');

  const activeSplash = pool.getSplashSlots().find((s) => s.active);
  assert.ok(activeSplash, 'landing bullet should spawn splash');
  assert.equal(activeSplash.colorTheme, 'white', 'splash must inherit landed bullet colorTheme');

  // 无 variant 图集时 Renderer 安全回退 red 渲染且不崩溃；有 variant 时优先选用对应色系图集与偏移居中
  const drawCalls = [];
  const mockCtx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    setTransform() {},
    clearRect() {},
    fillRect() {},
    beginPath() {},
    arc() {},
    ellipse() {},
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    drawImage(img, sx, sy, sw, sh, dx, dy) {
      drawCalls.push({ img, dx, dy });
    },
  };
  const renderer = new Renderer(
    { width: 0, height: 0, style: {}, getContext: () => mockCtx },
    { logicalWidth: 800, logicalHeight: 600, dpr: 1 }
  );

  // 传 white 水花 + hushPoofAnm2，验证 (xPosition - xPivot) 居中：sp.x=200, pf.xPosition=-32, scale=2, Poof_Small=0.85 -> dx = 200 - 54 = 146
  renderer.render({
    assets: {
      tearVariants: {
        white: { tearImage: 'WHITE_TEAR', poofImage: 'WHITE_POOF', stainImage: 'WHITE_STAIN' },
        purple: { tearImage: 'PURPLE_TEAR', poofImage: 'PURPLE_POOF', stainImage: 'PURPLE_STAIN' },
      },
      hushProjectileAnm2: hushProj,
      hushPoofAnm2: hushPoof,
      bulletAtlasImage: 'RED_TEAR',
      projectileAnm2: hushProj,
    },
    pet: { x: 400, y: 300, scale: 2, visible: false },
    fx: {
      bullets: [bPurple],
      splashes: [activeSplash],
      stains: [],
      smokes: [],
    },
  });
  assert.ok(drawCalls.some((c) => c.img === 'PURPLE_TEAR'));
  const poofDraw = drawCalls.find((c) => c.img === 'WHITE_POOF');
  assert.ok(poofDraw);
  assert.ok(poofDraw.dx < activeSplash.x, 'hush poof must be centered via (xPosition - xPivot), not shifted right');

  // 缺 variant 时安全回退 RED_TEAR 不崩溃
  drawCalls.length = 0;
  renderer.render({
    assets: {
      tearVariants: { white: { tearImage: null }, purple: { tearImage: null } },
      bulletAtlasImage: 'RED_TEAR',
      projectileAnm2: hushProj,
    },
    pet: { x: 400, y: 300, scale: 2, visible: false },
    fx: { bullets: [bPurple], splashes: [], stains: [], smokes: [] },
  });
  assert.ok(drawCalls.some((c) => c.img === 'RED_TEAR'), 'missing variant must safely fallback to red sheet');
});

test('M5.1-2 CoinPool 上限淘汰、15s 过期闪烁、收起清场、台球镍/银币确定性分布与硬币点击优先级高于宠物手势', () => {
  // 1. 原版三币 .anm2 解析核验（均含 DropSound@23、Appear 33f、Idle 30f、Collect 14f）
  for (const [label, xml] of [
    ['penny', PENNY_XML],
    ['nickel', NICKEL_XML],
    ['dime', DIME_XML],
  ]) {
    const parsed = parseAnm2Xml(xml);
    assert.ok(parsed, `${label} anm2 parse failed`);
    assert.equal(parsed.animations.Appear.durationTicks, 33);
    assert.equal(parsed.animations.Idle.durationTicks, 30);
    assert.equal(parsed.animations.Collect.durationTicks, 14);
    assert.equal(parsed.animations.Appear.triggers[0].atFrame, 23);
  }

  // 2. 确定性 RNG 校验台球反弹硬币概率分布（默认 4% dime / 14% nickel / 82% penny，高幸运值提升高面额率）
  const seqValues = [0.01, 0.039, 0.05, 0.17, 0.2, 0.5, 0.99];
  const kindsLuck0 = seqValues.map((r) => rollBounceCoinKind(0, SKILLS_FILE.coins, () => r));
  assert.deepEqual(kindsLuck0, ['dime', 'dime', 'nickel', 'nickel', 'penny', 'penny', 'penny']);

  // luck = 10 时：dimeRate = min(0.14, 0.04 + 0.05) = 0.09, nickelRate = min(0.30, 0.14 + 0.12) = 0.26 -> r=0.08 变 dime, r=0.30 变 nickel
  assert.equal(rollBounceCoinKind(10, SKILLS_FILE.coins, () => 0.08), 'dime');
  assert.equal(rollBounceCoinKind(10, SKILLS_FILE.coins, () => 0.3), 'nickel');
  assert.equal(rollBounceCoinKind(10, SKILLS_FILE.coins, () => 0.5), 'penny');

  // 3. 上限 12 枚淘汰最老 + workArea 夹紧 + DropSound@23 + 15 秒过期与末 3 秒闪烁
  const bus = new EventBus();
  const sfxPlayed = [];
  const collected = [];
  bus.on('audio:play', (p) => sfxPlayed.push(p.name));
  bus.on('coin:collect', (p) => collected.push(p));

  const pool = new CoinPool({
    eventBus: bus,
    config: SKILLS_FILE.coins,
    random: () => 0.5,
  });

  const workArea = { x: 0, y: 0, width: 1280, height: 680 };
  const viewport = { width: 1280, height: 720 };

  for (let i = 0; i < 15; i += 1) {
    const slot = pool.spawnCoin({
      originX: 1270,
      originY: 710,
      kind: 'penny',
      workArea,
      viewport,
      source: 'slam',
    });
    assert.ok(slot.targetX <= workArea.width - 22, 'coin targetX must stay inside workArea');
    assert.ok(slot.targetY <= workArea.height - 22, 'coin targetY must stay above taskbar');
  }
  assert.equal(pool.getActiveCoinCount(), 12, 'coin pool hard cap must stay at 12');
  assert.equal(pool.getRecycledCount(), 3, '3 oldest coins should be recycled');

  // 清场测试（溜溜笛收起/退出）
  pool.clear();
  assert.equal(pool.getActiveCoinCount(), 0);
  assert.equal(pool.getHitTargets().length, 0);

  // 单枚生命周期测试：Appear -> DropSound@23 -> Idle -> 末 3 秒闪烁 -> 15 秒彻底消失
  const coin = pool.spawnCoin({
    originX: 400,
    originY: 300,
    targetX: 460,
    targetY: 300,
    kind: 'nickel',
    workArea,
    viewport,
    source: 'bounce_wall',
  });
  for (let i = 0; i < 24; i += 1) pool.update(50); // 1200ms > 33 ticks (1100ms)
  assert.ok(sfxPlayed.includes('penny_drop'), 'Appear must trigger penny_drop at tick 23');
  assert.equal(coin.phase, 'idle');

  // 推进 13 秒（进入最后 3 秒闪烁窗口）
  let sawBlink = false;
  for (let i = 0; i < 260; i += 1) {
    pool.update(50);
    if (coin.blinkHidden) sawBlink = true;
  }
  assert.equal(sawBlink, true, 'coin must blink during final 3 seconds');

  // 再推进 2.5 秒 → 彻底过期回收
  for (let i = 0; i < 50; i += 1) pool.update(50);
  assert.equal(pool.getActiveCoinCount(), 0);
  assert.equal(pool.getHitTargets().length, 0);

  // 4. 多目标 PassThroughController + 点击宠物脚边硬币绝对消费事件，绝不透传给 InputRouter 误触发大坐
  let ignoreCalls = [];
  const passThrough = new PassThroughController({
    setIgnoreMouseEvents(ignore) {
      ignoreCalls.push(ignore);
    },
  });

  const singleClicks = [];
  const petTarget = { x: 400, y: 300, hitRadius: 44, kind: 'pet' };
  const router = new InputRouter({
    eventBus: bus,
    gestureConfig: SKILLS_FILE.gesture,
    getAnchor: () => ({ x: petTarget.x, y: petTarget.y }),
    isHit: (x, y) => isPointInCircle(x, y, petTarget.x, petTarget.y, petTarget.hitRadius),
    now: () => 1000,
    setTimer: (fn) => {
      fn();
      return 1;
    },
    clearTimer: () => {},
  });
  bus.on('pet:single_click', (p) => singleClicks.push(p));

  // 在宠物碰撞圈边缘内放一枚硬币（重叠区！）
  const overlapCoin = pool.spawnCoin({
    originX: 420,
    originY: 310,
    targetX: 420,
    targetY: 310,
    kind: 'dime',
    workArea,
    viewport,
  });
  for (let i = 0; i < 24; i += 1) pool.update(50);

  // 鼠标悬停到独立硬币区域 → CAPTURE
  const coinTargets = pool.getHitTargets();
  assert.equal(passThrough.evaluate({ x: 420, y: 306, inside: true }, [...coinTargets, petTarget]), 'CAPTURE');

  // 模拟 app.js pointerdown 优先级：先 coinPool.collectCoinAt，命中则直接消费绝不调用 inputRouter
  const picked = pool.collectCoinAt(420, 306, 2000);
  assert.ok(picked);
  assert.equal(picked.kind, 'dime');
  assert.equal(picked.value, 10);
  assert.equal(collected.length, 1);
  assert.ok(sfxPlayed.includes('penny_pickup'));
  // 命中硬币直接消费，未进 InputRouter → 0 次 single_click，绝不误触大坐
  assert.equal(singleClicks.length, 0);

  // 拾取后立即刷新穿透：硬币不再是可捕获目标（仅剩宠物自身；若在空位捡币则瞬间回 THROUGH）
  assert.equal(pool.getHitTargets().length, 0);
  assert.equal(passThrough.evaluate({ x: 900, y: 500, inside: true }, pool.getHitTargets()), 'THROUGH');

  // 5. PetStateMachine 单次台球反弹最多触发 2 次掉落判定（首次撞墙 + 收尾），防刷屏
  const bounceDrops = [];
  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_FILE.skills,
    anm2Data: parseAnm2Xml(BOSS_XML),
    enableSkills: true,
    getAnchor: () => ({ x: 200, y: 200 }),
    getViewportBounds: () => ({ width: 500, height: 400, margin: 40 }),
    onSpawnCoin: (spec) => bounceDrops.push(spec),
    random: () => 0.3,
  });
  bus.emit('skill:trigger', { skill: 'bounce', timestamp: 1000 });
  for (let i = 0; i < 160; i += 1) sm.update(50, 1000 + i * 50);
  assert.ok(bounceDrops.length >= 1 && bounceDrops.length <= 2, `bounce drops must be 1..2, got ${bounceDrops.length}`);
  assert.ok(bounceDrops.every((d) => d.allowHighTier === true));
});

test('M5.1-3 storage.js 旧配置平滑迁移、panel_theme 校验、防负数扣费、自然日签到防重与离线保底 30 衰减', () => {
  // 1. 旧版 M5 config.json（无 panel_theme 与 economy）迁移：保留全部既有字段并补齐新默认
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-m51-cfg-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'config.json'),
      JSON.stringify({
        schema_version: 1,
        scale: 1.5,
        muted: false,
        position: { x: 320, y: 240 },
        skin: 'fruity',
      }),
      'utf8'
    );
    const storage = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    });
    const migrated = storage.load();
    assert.equal(migrated.scale, 1.5);
    assert.equal(migrated.muted, false);
    assert.deepEqual(migrated.position, { x: 320, y: 240 });
    assert.equal(migrated.skin, 'fruity');
    assert.equal(migrated.panel_theme, 'dark');
    assert.deepEqual(migrated.economy, DEFAULT_ECONOMY);

    // 切换 isaac_will 并写入 economy 跨重启保留
    storage.update({ panel_theme: 'isaac_will', economy: { coins: 42, level: 2, xp: 60 } });
    const reloaded = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    }).load();
    assert.equal(reloaded.panel_theme, 'isaac_will');
    assert.equal(reloaded.economy.coins, 42);
    assert.equal(reloaded.economy.vitality, 80); // 深合并未覆盖其余字段
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. panel_theme 合法校验
  assert.equal(economyCore.normalizePanelTheme('dark'), 'dark');
  assert.equal(economyCore.normalizePanelTheme('isaac_will'), 'isaac_will');
  assert.equal(economyCore.normalizePanelTheme('invalid'), 'dark');

  // 3. 加币与补给消费防负数校验
  let eco = economyCore.sanitizeEconomyState({ coins: 3, vitality: 50, fullness: 50, mood: 50 });
  assert.equal(economyCore.addCoins(eco, -10).ok, false);
  assert.equal(economyCore.addCoins(eco, 0).ok, false);

  const denied = economyCore.applyCareSupply(eco, 'heart_candy', Date.now(), SKILLS_FILE.economy);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'insufficient_coins');
  assert.equal(denied.economy.coins, 3, 'failed purchase must never result in negative coins');

  const added = economyCore.addCoins(eco, 10, { xpGain: 10, nowMs: Date.now(), config: SKILLS_FILE.economy });
  assert.equal(added.ok, true);
  assert.equal(added.economy.coins, 13);

  const bought = economyCore.applyCareSupply(added.economy, 'soul_soda', Date.now(), SKILLS_FILE.economy);
  assert.equal(bought.ok, true);
  assert.equal(bought.economy.coins, 5);
  assert.equal(bought.economy.luck, 1);
  assert.equal(bought.economy.vitality, 78);

  // 4. 每日自然日签到防重复 + 连续签到递增
  const day1 = new Date(2026, 11, 26, 10, 0, 0).getTime();
  const day1Later = new Date(2026, 11, 26, 22, 30, 0).getTime();
  const day2 = new Date(2026, 11, 27, 9, 0, 0).getTime();

  const c1 = economyCore.performDailyCheckin(DEFAULT_ECONOMY, day1, SKILLS_FILE.economy);
  assert.equal(c1.ok, true);
  assert.equal(c1.streak, 1);
  assert.equal(c1.rewardCoins, 10);
  assert.equal(c1.economy.coins, 10);

  const c1Dup = economyCore.performDailyCheckin(c1.economy, day1Later, SKILLS_FILE.economy);
  assert.equal(c1Dup.ok, false);
  assert.equal(c1Dup.reason, 'already_checked_in');
  assert.equal(c1Dup.economy.coins, 10);

  const c2 = economyCore.performDailyCheckin(c1.economy, day2, SKILLS_FILE.economy);
  assert.equal(c2.ok, true);
  assert.equal(c2.streak, 2);
  assert.equal(c2.rewardCoins, 12);
  assert.equal(c2.economy.coins, 22);

  // 5. 离线柔和衰减：离线 500 小时也不低于保底值 30，绝不扣金币不降级
  const longOffline = economyCore.applyOfflineDecay(
    { coins: 88, xp: 120, level: 2, vitality: 95, fullness: 90, mood: 85, last_care_ts: day1 },
    day1 + 500 * 3600000,
    SKILLS_FILE.economy
  );
  assert.equal(longOffline.vitality, 30);
  assert.equal(longOffline.fullness, 30);
  assert.equal(longOffline.mood, 30);
  assert.equal(longOffline.coins, 88, 'offline decay must never deduct coins');
  assert.equal(longOffline.xp, 120, 'offline decay must never deduct xp');
});

test('M5.1-4 定时完成发币核算（含自定义线性向上取整）与取消定时绝不发币', () => {
  assert.equal(economyCore.computeTimerRewardCoins('test', null, SKILLS_FILE.economy), 1);
  assert.equal(economyCore.computeTimerRewardCoins('25m', null, SKILLS_FILE.economy), 15);
  assert.equal(economyCore.computeTimerRewardCoins('45m', null, SKILLS_FILE.economy), 30);
  assert.equal(economyCore.computeTimerRewardCoins('custom', 1, SKILLS_FILE.economy), 1);
  assert.equal(economyCore.computeTimerRewardCoins('custom', 10, SKILLS_FILE.economy), 6);
  assert.equal(economyCore.computeTimerRewardCoins('custom', 15, SKILLS_FILE.economy), 9);
  assert.equal(economyCore.computeTimerRewardCoins('custom', 180, SKILLS_FILE.economy), 108);
  assert.equal(economyCore.computeTimerRewardCoins('custom', 0, SKILLS_FILE.economy), 0);
  assert.equal(economyCore.computeTimerRewardCoins('custom', 181, SKILLS_FILE.economy), 0);

  // Pomodoro 取消绝不发 pomodoro:finish → 不会发币；自然归零才会发 pomodoro:finish 并结算发币
  const bus = new EventBus();
  let earned = 0;
  let scheduledFn = null;
  bus.on('pomodoro:finish', (p) => {
    earned += economyCore.computeTimerRewardCoins(p.mode, p.minutes, SKILLS_FILE.economy);
  });

  const pomo = new Pomodoro({
    eventBus: bus,
    config: SKILLS_FILE.pomodoro,
    now: () => 1000,
    setTimer(fn) {
      scheduledFn = fn;
      return 1;
    },
    clearTimer() {
      scheduledFn = null;
    },
  });

  pomo.start('25m');
  pomo.cancel();
  assert.equal(scheduledFn, null);
  assert.equal(earned, 0, 'cancelled timer must award 0 coins');

  pomo.startCustom(15);
  assert.ok(typeof scheduledFn === 'function');
  scheduledFn();
  assert.equal(earned, 9, 'completed 15m custom timer must award 9 coins');
});

test('M5.1-5 双风格面板 CSS/HTML、字体合规性与主进程单一账本/音效路径边界核查', () => {
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  assert.match(panelCss, /inconsolata-bold\.ttf/);
  assert.doesNotMatch(panelCss, /\.fnt/, 'panel.css must never load binary .fnt via @font-face');
  assert.match(panelCss, /data-theme="isaac_will"/);

  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  assert.match(panelHtml, /data-theme="dark"/);
  assert.ok(panelHtml.includes('养成'));
  assert.ok(panelHtml.includes('以撒遗嘱'));
  assert.ok(panelHtml.includes('id="header-coin-canvas"'));
  assert.ok(panelHtml.includes('id="hearts-vitality"'));

  const panelPreload = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  assert.ok(panelPreload.includes('panel:theme_change'));
  assert.ok(panelPreload.includes('care:checkin'));
  assert.ok(panelPreload.includes('care:supply'));
  assert.doesNotMatch(panelPreload, /require\(['"](node:)?fs['"]\)/);

  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(mainJs, /assets\/raw\/shop\/sfx/);
  assert.match(mainJs, /penny_drop/);
  assert.match(mainJs, /penny_pickup/);
  assert.match(mainJs, /handleEconomyEarnInMain/);
  assert.match(mainJs, /handleCareCheckinInMain/);
  assert.match(mainJs, /handleCareSupplyInMain/);
  assert.match(mainJs, /handlePanelThemeChangeInMain/);
  assert.doesNotMatch(mainJs, /番茄钟/);

  // 确认真实磁盘音频与字体验证文件存在
  assert.equal(fs.existsSync(path.join(ROOT, 'assets/raw/shop/sfx/penny_drop.wav')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'assets/raw/shop/sfx/penny_pickup.wav')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'assets/raw/ui_theme/fonts/inconsolata-bold.ttf')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'assets/raw/ui_theme/hearts/ui_hearts.png')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'assets/raw/ui_theme/paper/hudpickups.png')), true);
});
