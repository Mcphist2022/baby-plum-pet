'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const itemCatalogCore = require('../src/core/item_catalog.js');
const { Storage, DEFAULT_CONFIG, createFileAdapter } = require('../src/core/storage.js');
const { EventBus } = require('../src/core/event_bus.js');
const {
  BulletPool,
  DEFAULT_HOMING_TURN_RATE_RAD,
  SPOON_BENDER_TINT,
  SOY_MILK_TINT,
  FRUIT_CAKE_COLORS,
} = require('../src/engine/bullet_pool.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { Renderer } = require('../src/engine/renderer.js');
const { parseAnm2Xml } = require('../src/pet/sprite_loader.js');
const { computeActiveTearMods } = require('../src/app.js');
const mainModule = require('../main.js');

const ROOT = path.join(__dirname, '..');
const SKILLS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));
const CONFIG_DEFAULT = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.default.json'), 'utf8'));

function makeSeqRng(seq) {
  let idx = 0;
  return () => {
    const val = seq[idx % seq.length];
    idx += 1;
    return val;
  };
}

function createHarness(options = {}) {
  let nowMs = 1000;
  let anchor = options.anchor ? { ...options.anchor } : { x: 400, y: 300 };
  const viewport = options.viewport || { width: 800, height: 600, margin: 48 };
  const bus = new EventBus();
  const spawnedBullets = [];
  bus.on('bullet:spawn', (p) => spawnedBullets.push(p));

  const pool = new BulletPool({
    eventBus: bus,
    config: options.bulletPoolConfig || SKILLS_FILE.bullet_pool,
    now: () => nowMs,
    rng: options.rng || makeSeqRng([0.13, 0.47, 0.81, 0.29, 0.63, 0.91]),
    tearMods: options.tearMods || null,
  });

  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_FILE.skills,
    eggConfig: SKILLS_FILE.egg,
    enableSkills: true,
    getAnchor: () => ({ x: anchor.x, y: anchor.y }),
    getGroundOffsetY: () => 0,
    getViewportBounds: () => viewport,
    tearMods: options.tearMods || null,
    onPositionChange: (pos) => {
      anchor = { x: pos.x, y: pos.y };
    },
    onSpawnBullet: (spec) => pool.spawnBullet(spec),
    onSpawnStain: (spec) => pool.spawnStain(spec),
    onSpawnSmoke: (spec) => pool.spawnSmokeBurst(spec),
    now: () => nowMs,
    rng: options.smRng || makeSeqRng([0.21, 0.53, 0.77, 0.34, 0.88]),
  });

  const step = (dtMs, cursorPos = null) => {
    nowMs += dtMs;
    sm.update(dtMs, nowMs);
    pool.update(dtMs, viewport, cursorPos);
  };

  return {
    bus,
    pool,
    sm,
    viewport,
    spawnedBullets,
    step,
    getNow: () => nowMs,
    getAnchor: () => anchor,
  };
}

test('M5.3-1 模块 1：#330 豆奶入特殊池（6 件）、INTERACTIVE_TEAR_ITEM_IDS、#515 排除与 720 总数不变 + 零 raw 兜底校验', () => {
  assert.deepEqual([...itemCatalogCore.SPECIAL_ITEM_POOL], [416, 3, 221, 104, 418, 330]);
  assert.deepEqual([...itemCatalogCore.INTERACTIVE_TEAR_ITEM_IDS], [3, 221, 104, 418, 330]);

  const realCatalog = itemCatalogCore.loadItemCatalog(ROOT);
  assert.equal(realCatalog.totalCount, 720);
  assert.equal(itemCatalogCore.getItemById(realCatalog, 515), null);
  assert.equal(realCatalog.specialItemIds.length, 6);
  assert.equal(realCatalog.normalItemIds.length, 714);
  assert.equal(realCatalog.specialItemSet.has(330), true);
  assert.equal(realCatalog.normalItemSet.has(330), false);

  const realSoy = itemCatalogCore.getItemById(realCatalog, 330);
  assert.ok(realSoy);
  assert.equal(realSoy.id, 330);
  assert.equal(realSoy.name_zh, '豆奶');
  assert.equal(realSoy.name_en, 'Soy Milk');
  assert.equal(realSoy.quality, 2);
  assert.equal(realSoy.atlas_col, 6);
  assert.equal(realSoy.atlas_row, 10);
  assert.equal(realSoy.atlas_x, 192);
  assert.equal(realSoy.atlas_y, 320);
  assert.equal(realSoy.interactive_tier, 'planned_interactive');

  // 零 assets/raw 兜底同样包含精确 #330 豆奶元数据
  const fallback = itemCatalogCore.createFallbackCatalog();
  const fbSoy = itemCatalogCore.getItemById(fallback, 330);
  assert.ok(fbSoy);
  assert.equal(fbSoy.id, 330);
  assert.equal(fbSoy.name_zh, '豆奶');
  assert.equal(fbSoy.name_en, 'Soy Milk');
  assert.equal(fbSoy.quality, 2);
  assert.equal(fbSoy.atlas_col, 6);
  assert.equal(fbSoy.atlas_row, 10);
  assert.equal(fbSoy.atlas_x, 192);
  assert.equal(fbSoy.atlas_y, 320);
  assert.equal(fbSoy.interactive_tier, 'planned_interactive');
  assert.equal(fallback.specialItemSet.has(330), true);
  assert.equal(fallback.normalItemSet.has(330), false);
});

test('M5.3-2 模块 2：disabled_interactive_ids 清洗、未收集拦截、开关持久化与双窗 IPC 契约校验', () => {
  // 1. 默认配置 schema 同步
  assert.deepEqual(CONFIG_DEFAULT.disabled_interactive_ids, []);
  assert.deepEqual(DEFAULT_CONFIG.disabled_interactive_ids, []);

  // 2. 清洗逻辑：仅保留 INTERACTIVE_TEAR_ITEM_IDS 合法去重整数（剔除 416/515/999/NaN/小数/字符串）
  assert.deepEqual(
    mainModule.sanitizeDisabledInteractiveIds([330, 3, 416, 515, 999, 3, '221', 104.5, Number.NaN, null]),
    [3, 221, 330]
  );
  assert.deepEqual(mainModule.sanitizeDisabledInteractiveIds('invalid'), []);

  // 3. 开关切换校验：非交互道具拦截 + 未收集拦截 + 已收集原子开关切换
  const baseCfg = mainModule.sanitizeBusinessConfig({
    basement: { collected_item_ids: [416, 3, 330] },
    disabled_interactive_ids: [],
  });

  // 非交互道具（#416 深口袋 / #515 / #1）拒绝
  assert.equal(mainModule.toggleInteractiveItemEnabled(baseCfg, 416, false).reason, 'invalid_interactive_item');
  assert.equal(mainModule.toggleInteractiveItemEnabled(baseCfg, 515, false).reason, 'invalid_interactive_item');
  assert.equal(mainModule.toggleInteractiveItemEnabled(baseCfg, 1, false).reason, 'invalid_interactive_item');

  // 合法交互道具但未收集（#221 / #104 / #418）拦截
  const uncollectedRes = mainModule.toggleInteractiveItemEnabled(baseCfg, 221, false);
  assert.equal(uncollectedRes.ok, false);
  assert.equal(uncollectedRes.reason, 'item_not_collected');
  assert.deepEqual(uncollectedRes.disabled_interactive_ids, []);

  // 已收集道具 #330 禁用 -> 再启用
  const disableSoy = mainModule.toggleInteractiveItemEnabled(baseCfg, 330, false);
  assert.equal(disableSoy.ok, true);
  assert.equal(disableSoy.enabled, false);
  assert.deepEqual(disableSoy.disabled_interactive_ids, [330]);

  const cfgDisabledSoy = Object.assign({}, baseCfg, {
    disabled_interactive_ids: disableSoy.disabled_interactive_ids,
  });
  assert.deepEqual(computeActiveTearMods(cfgDisabledSoy.basement.collected_item_ids, cfgDisabledSoy.disabled_interactive_ids), {
    spoonBender: true,
    rubberCement: false,
    parasite: false,
    fruitCake: false,
    soyMilk: false,
  });

  const enableSoy = mainModule.toggleInteractiveItemEnabled(cfgDisabledSoy, 330, true);
  assert.equal(enableSoy.ok, true);
  assert.equal(enableSoy.enabled, true);
  assert.deepEqual(enableSoy.disabled_interactive_ids, []);
  assert.deepEqual(computeActiveTearMods(cfgDisabledSoy.basement.collected_item_ids, enableSoy.disabled_interactive_ids), {
    spoonBender: true,
    rubberCement: false,
    parasite: false,
    fruitCake: false,
    soyMilk: true,
  });

  // 4. 跨 Storage 文件持久化重启保留 disabled_interactive_ids
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-m53-cfg-'));
  try {
    const s1 = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    });
    s1.update({
      basement: { collected_item_ids: [3, 221, 104, 418, 330] },
      disabled_interactive_ids: [104, 330],
    });
    const reloaded = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    }).load();
    assert.deepEqual(reloaded.disabled_interactive_ids, [104, 330]);
    assert.deepEqual(computeActiveTearMods(reloaded.basement.collected_item_ids, reloaded.disabled_interactive_ids), {
      spoonBender: true,
      rubberCement: true,
      parasite: false,
      fruitCake: true,
      soyMilk: false,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. IPC 契约核验：main.js / preload.js / panel_preload.js 均暴露 setInteractiveItemEnabled 与通道
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const preloadJs = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const panelPreloadJs = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  const channel = 'baby-plum:set-interactive-item-enabled';
  assert.ok(mainJs.includes(channel));
  assert.ok(preloadJs.includes(channel));
  assert.ok(panelPreloadJs.includes(channel));
  assert.match(preloadJs, /\bsetInteractiveItemEnabled\s*\(/);
  assert.match(panelPreloadJs, /\bsetInteractiveItemEnabled\s*\(/);
  assert.ok(preloadJs.includes('disabled_interactive_ids'));
});

test('M5.3-3 #3 弯勺魔术（Spoon Bender）：紫色着色、平滑弧线追踪光标保持速度标量、NaN/null/零速防护', () => {
  const pool = new BulletPool({
    config: SKILLS_FILE.bullet_pool,
    tearMods: { spoonBender: true },
  });
  const viewport = { width: 1200, height: 800 };

  const b = pool.spawnBullet({
    x: 200,
    y: 400,
    vx: 250,
    vy: 0,
    z: 24,
    vz: 0,
    gravity: 0,
  });

  assert.equal(b.homing, true);
  assert.equal(b.homingTurnRateRad, DEFAULT_HOMING_TURN_RATE_RAD);
  assert.equal(b.tintColor, SPOON_BENDER_TINT);

  // 光标位于上方 (400, 120)，首帧应按 homingTurnRateRad * dt 平滑向上拐弯（非瞬间折线）且速度标量恒定 250
  const cursor = { x: 400, y: 120 };
  pool.update(50, viewport, cursor);
  const speedAfter1 = Math.hypot(b.vx, b.vy);
  assert.ok(Math.abs(speedAfter1 - 250) < 1e-4, `speed should stay 250, got ${speedAfter1}`);
  const angle1 = Math.atan2(b.vy, b.vx);
  assert.ok(angle1 < -0.05 && angle1 > -0.35, `expected smooth gradual turn, got rad=${angle1}`);

  // 持续数帧后进一步转向目标光标
  for (let i = 0; i < 8; i += 1) {
    pool.update(50, viewport, cursor);
  }
  assert.ok(b.vy < -80, `expected tear to curve significantly upward toward cursor, got vy=${b.vy}`);
  assert.ok(Math.abs(Math.hypot(b.vx, b.vy) - 250) < 1e-4);

  // NaN / Infinity / null / 重合光标 / 零速 全部安全无 NaN
  pool.update(50, viewport, null);
  pool.update(50, viewport, { x: Number.NaN, y: 100 });
  pool.update(50, viewport, { x: Number.POSITIVE_INFINITY, y: 100 });
  pool.update(50, viewport, { x: b.x, y: b.y - b.z });
  assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.vx) && Number.isFinite(b.vy));

  const zeroSpeed = pool.spawnBullet({ x: 300, y: 300, vx: 0, vy: 0, gravity: 0 });
  pool.update(50, viewport, { x: 500, y: 500 });
  assert.ok(Number.isFinite(zeroSpeed.vx) && Number.isFinite(zeroSpeed.vy));
});

test('M5.3-4 #221 橡胶胶水（Rubber Cement）：反重力防半路截杀、四边真实弹墙 3 次后第 4 次销毁、不贴边死循环', () => {
  const pool = new BulletPool({
    config: SKILLS_FILE.bullet_pool,
    tearMods: { rubberCement: true },
  });
  const viewport = { width: 400, height: 300 };

  // 1. 即使原本传入高重力 220 与低速 145，也能压低重力确保飞到远墙而不 z<=0 夭折
  const slow = pool.spawnBullet({
    x: 200,
    y: 150,
    vx: 145,
    vy: 0,
    z: 24,
    vz: 0,
    gravity: 220,
    maxLifetimeMs: 2000,
  });
  assert.equal(slow.bouncesLeft, 3);
  assert.equal(slow.gravity, 0);
  assert.ok(slow.maxLifetimeMs >= 4200);

  // 推进 40 帧（2000ms）：跨越 200px 撞右墙弹回，仍存活且 vx 已反向为负
  for (let i = 0; i < 40; i += 1) {
    pool.update(50, viewport);
  }
  assert.equal(slow.active, true);
  assert.equal(slow.bouncesLeft, 2);
  assert.ok(slow.vx < 0);
  assert.ok(slow.x > 0 && slow.x < viewport.width);

  // 2. 四边分别验证（右 -> 左 -> 右 -> 第 4 次销毁；以及上/下边翻转 vy）
  pool.clear();
  const lr = pool.spawnBullet({ x: 390, y: 150, vx: 400, vy: 0, z: 24, gravity: 200 });
  // 撞右墙 (3 -> 2)
  pool.update(50, viewport);
  assert.equal(lr.active, true);
  assert.equal(lr.bouncesLeft, 2);
  assert.ok(lr.vx < 0 && lr.x < viewport.width);

  // 穿越到左墙 (2 -> 1)
  for (let i = 0; i < 25; i += 1) {
    pool.update(50, viewport);
    if (lr.bouncesLeft === 1) break;
  }
  assert.equal(lr.active, true);
  assert.equal(lr.bouncesLeft, 1);
  assert.ok(lr.vx > 0 && lr.x > 0);

  // 再次到右墙 (1 -> 0)
  for (let i = 0; i < 25; i += 1) {
    pool.update(50, viewport);
    if (lr.bouncesLeft === 0) break;
  }
  assert.equal(lr.active, true);
  assert.equal(lr.bouncesLeft, 0);
  assert.ok(lr.vx < 0);

  // 第 4 次撞左墙（bouncesLeft === 0）：正常销毁
  for (let i = 0; i < 25; i += 1) {
    pool.update(50, viewport);
    if (!lr.active) break;
  }
  assert.equal(lr.active, false);

  // 上/下边弹墙
  pool.clear();
  const tb = pool.spawnBullet({ x: 200, y: 34, vx: 0, vy: -300, z: 24, gravity: 200 });
  pool.update(50, viewport); // 撞顶边 (y - z <= 0)
  assert.equal(tb.active, true);
  assert.equal(tb.bouncesLeft, 2);
  assert.ok(tb.vy > 0 && tb.y - tb.z > 0);

  for (let i = 0; i < 25; i += 1) {
    pool.update(50, viewport);
    if (tb.bouncesLeft === 1) break;
  }
  assert.equal(tb.active, true);
  assert.equal(tb.bouncesLeft, 1);
  assert.ok(tb.vy < 0 && tb.y < viewport.height);
});

test('M5.3-5 #104 寄生虫（The Parasite）：落地与撞墙一分为二、子泪弹继承属性且绝不二次分裂、联动橡胶胶水仅首弹分裂', () => {
  const viewport = { width: 800, height: 600 };

  // 1. 落地分裂（z <= 0）：母弹销毁，产生 2 颗 ±90° 子泪弹，速度 0.78x，半径与 visualScale 0.72x
  const pool1 = new BulletPool({
    config: SKILLS_FILE.bullet_pool,
    tearMods: { parasite: true, spoonBender: true },
  });
  pool1.spawnBullet({ x: 400, y: 300, vx: 200, vy: 0, z: 5, vz: 0, gravity: 500, radius: 12.5 });
  for (let i = 0; i < 5; i += 1) {
    pool1.update(50, viewport);
    if (pool1.getActiveBulletCount() === 2) break;
  }

  const active1 = pool1.getBulletSlots().filter((s) => s.active);
  assert.equal(active1.length, 2, 'must spawn exactly 2 split children on landing');
  for (const child of active1) {
    assert.equal(child.isSplitChild, true);
    assert.equal(child.splitOnDestroy, false);
    assert.equal(child.homing, true, 'split child must inherit homing');
    assert.equal(child.tintColor, SPOON_BENDER_TINT, 'split child must inherit tintColor');
    assert.ok(Math.abs(Math.hypot(child.vx, child.vy) - 200 * 0.78) < 1);
    assert.ok(Math.abs(child.radius - 12.5 * 0.72) <= 0.15);
    assert.ok(Math.abs(child.visualScale - 0.72) < 1e-4);
  }
  // 2 颗子泪弹朝向相反的 ±90°（vy 一正一负）
  assert.ok(active1[0].vy * active1[1].vy < 0);

  // 让子泪弹落地：绝不可二次分裂，池应归零
  for (let i = 0; i < 40; i += 1) {
    pool1.update(50, viewport);
  }
  assert.equal(pool1.getActiveBulletCount(), 0, 'split children must NEVER split again');

  // 2. 联动橡胶胶水：首次撞墙触发分裂，母弹继续反弹且 splitOnDestroy 置 false，子泪弹继承最多 1 次 bouncesLeft 且法向朝内
  const pool2 = new BulletPool({
    config: SKILLS_FILE.bullet_pool,
    tearMods: { parasite: true, rubberCement: true },
  });
  const parent = pool2.spawnBullet({ x: 790, y: 300, vx: 300, vy: 0, z: 24, gravity: 200 });
  assert.equal(parent.bouncesLeft, 3);
  assert.equal(parent.splitOnDestroy, true);

  pool2.update(50, viewport); // 首次撞右墙
  assert.equal(parent.active, true);
  assert.equal(parent.bouncesLeft, 2);
  assert.equal(parent.splitOnDestroy, false, 'parent must not split more than once');

  const children = pool2.getBulletSlots().filter((s) => s.active && s.isSplitChild);
  assert.equal(children.length, 2);
  for (const c of children) {
    assert.equal(c.bouncesLeft, 1, 'split child inherits max 1 bounce');
    assert.equal(c.splitOnDestroy, false);
    assert.ok(c.vx < 0, 'wall split child must head inward away from right wall');
  }

  // 母弹后续第 2 次撞墙不应再分裂
  let totalChildrenCreated = children.length;
  for (let i = 0; i < 65; i += 1) {
    pool2.update(50, viewport);
    const curChildren = pool2.getBulletSlots().filter((s) => s.active && s.isSplitChild);
    assert.ok(curChildren.length <= totalChildrenCreated, 'no secondary splits allowed');
  }
});

test('M5.3-6 #418 水果蛋糕（Fruit Cake）：独立彩虹染色、随机 1–2 个特效组合、与真实道具做逻辑并集不覆盖', () => {
  let seed = 1337;
  const lcgRng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const pool = new BulletPool({
    config: SKILLS_FILE.bullet_pool,
    rng: lcgRng,
    tearMods: { fruitCake: true },
  });

  const colors = new Set();
  let sawHoming = false;
  let sawBounce = false;
  let sawSplit = false;
  let sawScaleChange = false;
  let sawSpeedUp = false;

  for (let i = 0; i < 40; i += 1) {
    const b = pool.spawnBullet({ x: 400, y: 300, vx: 200, vy: 0, z: 24, gravity: 150 });
    assert.ok(FRUIT_CAKE_COLORS.includes(b.tintColor), `unexpected rainbow tint: ${b.tintColor}`);
    colors.add(b.tintColor);
    if (b.homing) sawHoming = true;
    if (b.bouncesLeft >= 2) sawBounce = true;
    if (b.splitOnDestroy) sawSplit = true;
    if (Math.abs(b.visualScale - 1) > 0.05) sawScaleChange = true;
    if (Math.hypot(b.vx, b.vy) > 220) sawSpeedUp = true;
  }

  assert.ok(colors.size >= 3, 'fruit cake should assign varied rainbow colors');
  assert.ok(sawHoming && sawBounce && sawSplit && sawScaleChange && sawSpeedUp, 'should sample all 5 fruit cake effects');

  // 与真实道具逻辑并集叠加：同时开启橡胶胶水（3 次）+ 弯勺 + 寄生虫，水果蛋糕绝不降级 bouncesLeft 或覆盖已有真实特性
  pool.clear();
  pool.setTearMods({
    spoonBender: true,
    rubberCement: true,
    parasite: true,
    fruitCake: true,
  });
  for (let i = 0; i < 20; i += 1) {
    const b = pool.spawnBullet({ x: 400, y: 300, vx: 200, vy: 0, z: 24, gravity: 150 });
    assert.equal(b.homing, true);
    assert.equal(b.bouncesLeft, 3, 'must preserve real Rubber Cement 3 bounces');
    assert.equal(b.splitOnDestroy, true);
    assert.ok(FRUIT_CAKE_COLORS.includes(b.tintColor));
  }
});

test('M5.3-7 #330 豆奶（Soy Milk）：小体积乳白着色与三大招式高频连发节奏（Slam / Spin / Bounce / Egg）', () => {
  // 1. 单独豆奶：小体积、乳白色、略提速
  const h = createHarness({ tearMods: { soyMilk: true } });

  // 大坐（Slam）：命中后持续 ~480ms 连发 48–56 颗小泪
  h.bus.emit('pet:single_click', { x: 400, y: 300, timestamp: h.getNow() });
  for (let i = 0; i < 30; i += 1) h.step(50);
  assert.equal(h.sm.getState(), 'idle');
  const slamCount = h.spawnedBullets.length;
  assert.ok(slamCount >= 48 && slamCount <= 56, `expected Soy Milk Slam 48-56 tears, got ${slamCount}`);

  // 检查豆奶小泪属性
  const soySample = h.pool.spawnBullet({ x: 400, y: 300, vx: 200, vy: 0, radius: 12.5 });
  assert.equal(soySample.tintColor, SOY_MILK_TINT);
  assert.ok(Math.abs(soySample.radius - 12.5 * 0.56) <= 0.15);
  assert.ok(Math.abs(soySample.visualScale - 0.62) < 1e-4);
  assert.ok(Math.abs(Math.hypot(soySample.vx, soySample.vy) - 200 * 1.15) < 1);

  // 豆奶 + 弯勺：颜色优先弯勺紫，而非乳白
  h.pool.setTearMods({ soyMilk: true, spoonBender: true });
  const soySpoon = h.pool.spawnBullet({ x: 400, y: 300, vx: 200, vy: 0, radius: 12.5 });
  assert.equal(soySpoon.tintColor, SPOON_BENDER_TINT);
  assert.ok(Math.abs(soySpoon.visualScale - 0.62) < 1e-4);

  // 2. 螺旋旋转（Spin）：36–42 颗小泪高频连射
  const hSpin = createHarness({ tearMods: { soyMilk: true } });
  hSpin.bus.emit('pet:triple_click', { x: 425, y: 300, petX: 400, petY: 300, clickCount: 3, timestamp: hSpin.getNow() });
  for (let i = 0; i < 30; i += 1) hSpin.step(50);
  assert.equal(hSpin.sm.getState(), 'idle');
  assert.ok(
    hSpin.spawnedBullets.length >= 36 && hSpin.spawnedBullets.length <= 42,
    `expected Soy Milk Spin 36-42 tears, got ${hSpin.spawnedBullets.length}`
  );

  // 3. 台球反弹（Bounce）：射速约 3x（喷射间隔 16-18ms vs 正常 52ms）
  const hBounceNormal = createHarness({ tearMods: { soyMilk: false } });
  const hBounceSoy = createHarness({ tearMods: { soyMilk: true } });
  hBounceNormal.bus.emit('pet:flick', { x: 400, y: 300, vx: 500, vy: 400, speed: 640, timestamp: hBounceNormal.getNow() });
  hBounceSoy.bus.emit('pet:flick', { x: 400, y: 300, vx: 500, vy: 400, speed: 640, timestamp: hBounceSoy.getNow() });
  for (let i = 0; i < 30; i += 1) {
    hBounceNormal.step(50);
    hBounceSoy.step(50);
  }
  assert.ok(
    hBounceSoy.spawnedBullets.length >= hBounceNormal.spawnedBullets.length * 2.2,
    `expected Soy Milk Bounce >= 2.2x fire rate: soy=${hBounceSoy.spawnedBullets.length}, normal=${hBounceNormal.spawnedBullets.length}`
  );

  // 4. 击破彩蛋爆发适配高频小泪（Batch 5A：@51 爆裂起同步触发豆奶连发）
  const hEgg = createHarness({ tearMods: { soyMilk: true } });
  hEgg.bus.emit('egg:defeat', { timestamp: hEgg.getNow() });
  for (let i = 0; i < 45; i += 1) hEgg.step(50);
  assert.ok(hEgg.spawnedBullets.length >= 36, `expected Soy Milk Egg burst >= 36 tears, got ${hEgg.spawnedBullets.length}`);
});

test('M5.3-8 渲染层着色离屏缓存复用、visualScale 缩放与零 assets/raw 兜底校验', () => {
  const projXml = fs.readFileSync(path.join(ROOT, 'assets', 'raw', 'tears', '009.000_projectile.anm2'), 'utf8');
  const projAnm2 = parseAnm2Xml(projXml);

  let offscreenCreations = 0;
  const drawCalls = [];
  const fillCalls = [];
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    setTransform() {},
    clearRect() {},
    fillRect() {},
    beginPath() {},
    arc(x, y, r) {
      fillCalls.push({ kind: 'arc', x, y, r, color: this.fillStyle });
    },
    ellipse(x, y, rx, ry) {
      fillCalls.push({ kind: 'ellipse', x, y, rx, ry, color: this.fillStyle });
    },
    fill() {},
    drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
      drawCalls.push({ img, sx, sy, sw, sh, dx, dy, dw, dh, smoothing: this.imageSmoothingEnabled });
    },
    save() {},
    restore() {},
  };

  const createOffscreenCanvas = (w, h) => {
    offscreenCreations += 1;
    const pixels = new Uint8ClampedArray(w * h * 4);
    pixels[0] = 220;
    pixels[1] = 30;
    pixels[2] = 40;
    pixels[3] = 255;
    return {
      width: w,
      height: h,
      tag: `tinted-${offscreenCreations}`,
      getContext: () => ({
        imageSmoothingEnabled: true,
        clearRect() {},
        drawImage() {},
        getImageData: () => ({ data: pixels, width: w, height: h }),
        putImageData() {},
      }),
    };
  };

  const canvas = { width: 0, height: 0, style: {}, getContext: () => ctx };
  const renderer = new Renderer(canvas, { logicalWidth: 800, logicalHeight: 600, dpr: 1, createOffscreenCanvas });

  const sheet = { tag: 'bulletAtlas' };
  const frame = {
    assets: { bulletAtlasImage: sheet, projectileAnm2: projAnm2 },
    pet: { scale: 2, visible: false },
    fx: {
      bullets: [
        { active: true, x: 200, y: 200, z: 24, radius: 12.5, visualScale: 0.62, tintColor: '#9b4dca', tearAnim: 'RegularTear7' },
        { active: true, x: 260, y: 200, z: 24, radius: 12.5, visualScale: 1.28, tintColor: '#9b4dca', tearAnim: 'RegularTear7' },
      ],
    },
  };

  // 连续渲染 3 帧：同色同帧仅烘焙 1 次离屏缓存，绝不每帧新建 canvas
  renderer.render(frame);
  renderer.render(frame);
  renderer.render(frame);
  assert.equal(offscreenCreations, 1, 'tinted tear tile must be cached across frames without per-frame canvas GC');

  // 核验 visualScale 按比例缩放绘制尺寸与保持 imageSmoothingEnabled = false
  assert.ok(drawCalls.length >= 6);
  const firstFrameSmall = drawCalls[0];
  const firstFrameBig = drawCalls[1];
  assert.equal(firstFrameSmall.smoothing, false);
  assert.equal(firstFrameBig.smoothing, false);
  assert.ok(firstFrameBig.dw > firstFrameSmall.dw * 1.9, 'visualScale 1.28 must draw much larger than 0.62');

  // 零 assets/raw 兜底：无任何贴图时按 tintColor 与 visualScale 正常绘制且零抛错
  fillCalls.length = 0;
  renderer.render({
    assets: null,
    pet: { scale: 2, visible: false },
    fx: {
      bullets: [
        { active: true, x: 300, y: 300, z: 20, radius: 10, visualScale: 0.62, tintColor: '#33d6ff', colorTheme: 'red' },
      ],
    },
  });
  assert.ok(fillCalls.some((c) => c.color === '#33d6ff'), 'fallback tear must draw with bullet tintColor');
});

test('M5.3-9 5 件全开协同 + 满池 180 压测（Slam + Spin + Bounce 数百帧）与关闭后零脏污染复用验证', () => {
  const allOn = {
    spoonBender: true,
    rubberCement: true,
    parasite: true,
    fruitCake: true,
    soyMilk: true,
  };
  const h = createHarness({
    anchor: { x: 400, y: 300 },
    viewport: { width: 960, height: 640, margin: 48 },
    tearMods: allOn,
  });

  const cursor = { x: 720, y: 180 };
  let maxObservedActive = 0;

  // 1. 连续触发 Slam -> Spin -> Bounce，累计推进 360 帧（18 秒模拟）
  h.bus.emit('pet:single_click', { x: 400, y: 300, timestamp: h.getNow() });
  for (let i = 0; i < 35; i += 1) {
    h.step(50, cursor);
    maxObservedActive = Math.max(maxObservedActive, h.pool.getActiveBulletCount());
  }

  h.bus.emit('pet:triple_click', { x: 425, y: 300, petX: 400, petY: 300, clickCount: 3, timestamp: h.getNow() });
  for (let i = 0; i < 35; i += 1) {
    h.step(50, cursor);
    maxObservedActive = Math.max(maxObservedActive, h.pool.getActiveBulletCount());
  }

  h.bus.emit('pet:flick', { x: 400, y: 300, vx: 620, vy: 460, speed: 772, timestamp: h.getNow() });
  for (let i = 0; i < 150; i += 1) {
    cursor.x = 120 + ((i * 37) % 720);
    cursor.y = 100 + ((i * 29) % 440);
    h.step(50, cursor);
    const activeCount = h.pool.getActiveBulletCount();
    assert.ok(activeCount <= 180, `active bullets exceeded 180 cap: ${activeCount}`);
    maxObservedActive = Math.max(maxObservedActive, activeCount);

    for (const slot of h.pool.getBulletSlots()) {
      if (!slot.active) continue;
      assert.ok(Number.isFinite(slot.x) && Number.isFinite(slot.y), 'bullet position NaN');
      assert.ok(Number.isFinite(slot.vx) && Number.isFinite(slot.vy), 'bullet velocity NaN');
      assert.ok(Number.isFinite(slot.z) && Number.isFinite(slot.vz), 'bullet height NaN');
      assert.ok(Number.isFinite(slot.radius) && slot.radius > 0, 'bullet radius invalid');
      assert.ok(Number.isFinite(slot.visualScale) && slot.visualScale > 0, 'bullet visualScale invalid');
    }
  }

  assert.ok(maxObservedActive >= 100, `expected dense 5-item barrage, peak=${maxObservedActive}`);
  assert.ok(h.pool.getRecycledBulletCount() > 0, 'expected oldest-slot recycling under 5-item stress');

  // 2. 关闭全部 5 件道具后，复用满池全部 180 个槽位发普通泪弹：严禁任何脏字段残留
  const allOff = {
    spoonBender: false,
    rubberCement: false,
    parasite: false,
    fruitCake: false,
    soyMilk: false,
  };
  h.sm.setTearMods(allOff);
  h.pool.setTearMods(allOff);

  for (let i = 0; i < 180; i += 1) {
    const clean = h.pool.spawnBullet({ x: 300, y: 300, vx: 180, vy: 0, source: 'clean_check' });
    assert.equal(clean.homing, false);
    assert.equal(clean.homingTurnRateRad, DEFAULT_HOMING_TURN_RATE_RAD);
    assert.equal(clean.bouncesLeft, 0);
    assert.equal(clean.splitOnDestroy, false);
    assert.equal(clean.isSplitChild, false);
    assert.equal(clean.tintColor, null);
    assert.equal(clean.visualScale, 1);
    assert.equal(clean.radius, SKILLS_FILE.bullet_pool.bullet_radius_px);
    assert.equal(clean.gravity, SKILLS_FILE.bullet_pool.default_gravity_px_s2);
  }
});

test('M5.3-10 M5.3-B 图鉴「兼容」栏、像素正方形开关三态映射、未收集拦截与零 assets/raw 安全降级', () => {
  const basementUi = require('../src/panel/basement_ui.js');
  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');

  // 1. panel.html 结构校验：4 项收集态筛选顺序、兼容视图容器、item_catalog.js 引入、零箭头无违禁符号
  const codexSection = panelHtml.slice(
    panelHtml.indexOf('id="codex-stage-items"'),
    panelHtml.indexOf('id="codex-stage-cards"')
  );
  const statusMatches = [...codexSection.matchAll(/data-codex-status="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(statusMatches, ['all', 'collected', 'uncollected', 'compatible']);
  const statusLabelMatches = [...codexSection.matchAll(/class="bm-canvas codex-status-bm"\s+data-label="([^"]+)"/g)].map(
    (m) => m[1]
  );
  assert.deepEqual(statusLabelMatches, ['全部', '已收', '未收', '兼容']);
  assert.equal(codexSection.includes('id="codex-compat-view"'), true);
  assert.equal(codexSection.includes('id="codex-compat-row"'), true);
  assert.equal(codexSection.includes('id="codex-grid-wrap"'), true);
  assert.equal(codexSection.includes('id="codex-pager"'), true);
  assert.equal(codexSection.includes('←'), false);
  assert.ok(
    panelHtml.indexOf('src/core/item_catalog.js') > 0 &&
      panelHtml.indexOf('src/core/item_catalog.js') < panelHtml.indexOf('src/panel/panel.js'),
    'panel.html must load item_catalog.js before panel.js for unified INTERACTIVE_TEAR_ITEM_IDS'
  );

  // 2. panel.css 极简纯羊皮纸正方形开关样式校验（实心黑开启 / 透明空心关闭 / 淡化未收，零虚线框零外框）
  assert.match(panelCss, /\.codex-topbar\s*\{[\s\S]*?flex-wrap:\s*nowrap;/);
  assert.match(panelCss, /\.codex-compat-square\s*\{[\s\S]*?border:\s*2px\s+solid\s+#2b201c;/);
  assert.match(panelCss, /\.codex-compat-switch\.is-enabled\s+\.codex-compat-square\s*\{[\s\S]*?background-color:\s*#1e1613;/);
  assert.match(panelCss, /\.codex-compat-switch\.is-disabled\s+\.codex-compat-square\s*\{[\s\S]*?background-color:\s*transparent;/);
  assert.match(panelCss, /\.codex-compat-switch\.is-uncollected\s+\.codex-compat-square\s*\{[\s\S]*?opacity:\s*0\.55;/);
  const compatCssSlice = panelCss.slice(panelCss.indexOf('.codex-compat-view'));
  assert.equal(compatCssSlice.includes('dashed'), false, 'compat CSS must NOT use dashed borders');

  // 3. panel.js 逻辑契约校验：统一真相源、未收集拦截、IPC 开关调用、底部状态文案与实时同步
  assert.ok(panelJs.includes('INTERACTIVE_TEAR_ITEM_IDS'));
  assert.ok(panelJs.includes('setInteractiveItemEnabled'));
  assert.match(panelJs, /if\s*\(!entry\s*\|\|\s*!entry\.collected\)\s*return;/);
  assert.ok(panelJs.includes("'已开启'") && panelJs.includes("'已关闭'"));
  assert.ok(panelJs.includes("codexFilterStatus === 'compatible'"));

  // 4. 正方形开关三态映射纯函数 + 统一真相源顺序 + 扩展兼容性（自动兼容追加新 ID）
  assert.equal(basementUi.resolveCompatSwitchState(false, false), 'uncollected');
  assert.equal(basementUi.resolveCompatSwitchState(false, true), 'uncollected');
  assert.equal(basementUi.resolveCompatSwitchState(true, false), 'enabled');
  assert.equal(basementUi.resolveCompatSwitchState(true, true), 'disabled');

  const fallbackCatalog = itemCatalogCore.createFallbackCatalog();
  const entries = basementUi.buildCompatCodexEntries(
    itemCatalogCore.INTERACTIVE_TEAR_ITEM_IDS,
    fallbackCatalog.items,
    [3, 104, 330],
    [104, 221]
  );
  assert.deepEqual(
    entries.map((e) => e.id),
    [3, 221, 104, 418, 330]
  );
  assert.deepEqual(
    entries.map((e) => ({ id: e.id, collected: e.collected, enabled: e.enabled, state: e.switchState })),
    [
      { id: 3, collected: true, enabled: true, state: 'enabled' },
      { id: 221, collected: false, enabled: false, state: 'uncollected' },
      { id: 104, collected: true, enabled: false, state: 'disabled' },
      { id: 418, collected: false, enabled: false, state: 'uncollected' },
      { id: 330, collected: true, enabled: true, state: 'enabled' },
    ]
  );

  // 追加未来新交互 ID 自动扩展兼容
  const extended = basementUi.buildCompatCodexEntries(
    [...itemCatalogCore.INTERACTIVE_TEAR_ITEM_IDS, 118],
    fallbackCatalog.items,
    [3, 118],
    []
  );
  assert.equal(extended.length, 6);
  assert.equal(extended[5].id, 118);
  assert.equal(extended[5].switchState, 'enabled');

  // 5. 兼容栏单件图标绘制（已收全彩 / 未收 #3b2f2a 50% 剪影）与零 assets/raw 安全降级
  const fakeAtlas = { complete: true, naturalWidth: 1024, naturalHeight: 736 };
  const offOps = [];
  const createMockOffscreen = (w, h) => ({
    width: w,
    height: h,
    complete: true,
    getContext: () => ({
      imageSmoothingEnabled: true,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      clearRect() {},
      drawImage() {
        offOps.push({ op: 'drawImage', gco: this.globalCompositeOperation });
      },
      fillRect() {
        offOps.push({ op: 'fillRect', gco: this.globalCompositeOperation, color: this.fillStyle });
      },
    }),
  });

  const makeMockCanvas = () => {
    const ops = { smoothing: true, drawImage: [], fillRect: 0 };
    return {
      width: 40,
      height: 40,
      ops,
      getContext: () => ({
        imageSmoothingEnabled: true,
        globalAlpha: 1,
        fillStyle: '',
        _stack: [],
        save() {
          this._stack.push(this.globalAlpha);
        },
        restore() {
          if (this._stack.length) this.globalAlpha = this._stack.pop();
        },
        clearRect() {},
        fillRect() {
          ops.smoothing = this.imageSmoothingEnabled;
          ops.fillRect += 1;
        },
        drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
          ops.smoothing = this.imageSmoothingEnabled;
          ops.drawImage.push({ img, sx, sy, sw, sh, dx, dy, dw, dh, alpha: this.globalAlpha });
        },
      }),
    };
  };

  const cCollected = makeMockCanvas();
  const rCollected = basementUi.drawCodexCompatItemIcon(cCollected, entries[0].item, {
    collected: true,
    images: { itemsAtlas: fakeAtlas },
    createOffscreenCanvas: createMockOffscreen,
  });
  assert.equal(rCollected.usedAtlas, true);
  assert.equal(rCollected.usedSilhouette, false);
  assert.equal(cCollected.ops.smoothing, false);
  assert.equal(cCollected.ops.drawImage.length, 1);
  assert.equal(cCollected.ops.drawImage[0].sx, 64);
  assert.equal(cCollected.ops.drawImage[0].dw, 40);

  const cUncollected = makeMockCanvas();
  const rUncollected = basementUi.drawCodexCompatItemIcon(cUncollected, entries[1].item, {
    collected: false,
    images: { itemsAtlas: fakeAtlas },
    createOffscreenCanvas: createMockOffscreen,
  });
  assert.equal(rUncollected.usedAtlas, true);
  assert.equal(rUncollected.usedSilhouette, true);
  assert.equal(cUncollected.ops.smoothing, false);
  assert.equal(cUncollected.ops.drawImage[0].alpha, 0.5);
  assert.equal(offOps.some((o) => o.op === 'fillRect' && o.gco === 'source-in' && o.color === '#3b2f2a'), true);

  // 零 assets/raw 安全降级：无 atlas 时已收与未收均走纯像素兜底，零 drawImage、零异常
  const brokenImages = { itemsAtlas: { complete: false, naturalWidth: 0, naturalHeight: 0 } };
  const cFbCollected = makeMockCanvas();
  const rFbCollected = basementUi.drawCodexCompatItemIcon(cFbCollected, entries[0].item, {
    collected: true,
    images: brokenImages,
  });
  assert.equal(rFbCollected.usedAtlas, false);
  assert.equal(cFbCollected.ops.drawImage.length, 0);
  assert.equal(cFbCollected.ops.smoothing, false);
  assert.ok(cFbCollected.ops.fillRect >= 4);

  const cFbUncollected = makeMockCanvas();
  const rFbUncollected = basementUi.drawCodexCompatItemIcon(cFbUncollected, entries[1].item, {
    collected: false,
    images: brokenImages,
  });
  assert.equal(rFbUncollected.usedAtlas, false);
  assert.equal(cFbUncollected.ops.drawImage.length, 0);
  assert.equal(cFbUncollected.ops.smoothing, false);
  assert.ok(cFbUncollected.ops.fillRect >= 6);
});
