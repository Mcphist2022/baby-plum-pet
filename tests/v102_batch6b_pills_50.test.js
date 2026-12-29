/**
 * v1.0.2 Batch 6B 单元测试：
 *   1. 互斥掉落轮盘新概率断言：招式 3%/5%/10%/10%/10%/10%/10% + 42%、待机 3%/5%/10%/10%/10%/10% + 52%、
 *      高 dailyLuck 及超额表钳制不产生负兜底且总和严格 100%、喂食 50%/50% 不变；
 *   2. 全部 50 种药丸（0..49）普通版与大药丸（Horse Pill）版 1 对 1 独立处理器全覆盖、无旧占位光环、衍生项全带 fromPill:true；
 *   3. 真实伴随物池（CompanionPool：fly_orbital / attack_fly / blue_spider / poop / bomb_to_key）与桌面特殊掉落池（SpecialDropPool）联动、
 *      非交互伴随物鼠标穿透保证与 clearFromPill() 原子清理；
 *   4. 7 个药丸细分原版音效（pill_derp 双变体轮播、pill_teleport 双变体轮播、pill_battery_charge、pill_powerup_spewer、pill_powerup_spewer_amp）
 *      真实对接与 68 核心态安全回退；
 *   5. PillTempEffectController 全通道自动复原 + reset() 零残留 + 特色机制（#1 反转彩蛋 / #9 青春期3连 / #17 幸运下限0 / #44 绿吐根烟 / #46 防套娃 / #49 组合）；
 *   6. 渲染器药丸水渍/头顶贴纸/双标号羊皮纸横幅（[09/50] pillId=8 ... / [09/50][大] pillId=8 ...）核验；
 *   7. 开发态 HTTP 调试口 type=pill、type=pill_showcase（intervalMs/start/horse=1/切项清场/双标号/自动完结）、
 *      统一 showcase_stop 定时器清零、跨巡演互斥与正式包 403/零放行双保险门控。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const v102Drops = require('../src/core/v102_drops.js');
const pillEffects = require('../src/core/pill_effects.js');
const { EventBus } = require('../src/core/event_bus.js');
const { AudioManager } = require('../src/core/audio.js');
const { CompanionPool } = require('../src/pet/companion_pool.js');
const { SpecialDropPool } = require('../src/pet/special_drop_pool.js');
const { PillPool } = require('../src/pet/pill_pool.js');
const { BulletPool } = require('../src/engine/bullet_pool.js');
const rendererMod = require('../src/engine/renderer.js');
const mainExports = require('../main.js');

const ROOT = path.resolve(__dirname, '..');

function httpGetJson(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: reqPath }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(body) });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
  });
}

function createFakeRecordingCtx() {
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
    save() { ops.push({ op: 'save' }); },
    restore() { ops.push({ op: 'restore' }); },
    setTransform() {},
    clearRect() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc(x, y, r) { ops.push({ op: 'arc', x, y, r, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }); },
    ellipse(x, y, rx, ry) { ops.push({ op: 'ellipse', x, y, rx, ry, fillStyle: ctx.fillStyle }); },
    fill() { ops.push({ op: 'fill', fillStyle: ctx.fillStyle }); },
    stroke() { ops.push({ op: 'stroke', strokeStyle: ctx.strokeStyle }); },
    fillRect(x, y, w, h) { ops.push({ op: 'fillRect', x, y, w, h, fillStyle: ctx.fillStyle }); },
    strokeRect(x, y, w, h) { ops.push({ op: 'strokeRect', x, y, w, h, strokeStyle: ctx.strokeStyle }); },
    fillText(text, x, y) { ops.push({ op: 'fillText', text: String(text), x, y }); },
    drawImage(...args) { ops.push({ op: 'drawImage', args, filter: ctx.filter }); },
  };
  return { ctx, ops };
}

test('Batch6B-1: 互斥轮盘新概率（招式 58%+42%、待机 48%+52%、高 dailyLuck 钳制不负、喂食 50:50）', () => {
  // 1. 招式轮盘（dailyLuck = 0）：3%/5%/10%/10%/10%/10%/10% + 42% = 100%
  for (const skill of ['slam', 'spin', 'bounce']) {
    const dist = v102Drops.computeWheelDistribution(skill, 0);
    assert.equal(dist.totalRate, 1);
    const byKind = new Map(dist.slots.map((s) => [s.kind, s.rate]));
    assert.ok(Math.abs(byKind.get('golden_penny') - 0.03) < 1e-9);
    assert.ok(Math.abs(byKind.get('lucky_penny') - 0.05) < 1e-9);
    assert.ok(Math.abs(byKind.get('card') - 0.1) < 1e-9);
    assert.ok(Math.abs(byKind.get('pill') - 0.1) < 1e-9);
    assert.ok(Math.abs(byKind.get('mega_troll_bomb') - 0.1) < 1e-9);
    assert.ok(Math.abs(byKind.get('chest_normal') - 0.1) < 1e-9);
    assert.ok(Math.abs(byKind.get('chest_golden') - 0.1) < 1e-9);
    assert.ok(Math.abs(dist.noneRate - 0.42) < 1e-9);
  }

  // 2. 待机轮盘（idle_action，effectiveLuck = 0）：v1.0.3 6 项 100% 稀有池（22/22/22/15/11/8，0% 轮空，不含炸弹）
  const idleDist = v102Drops.computeWheelDistribution('idle_action', 0);
  assert.equal(idleDist.totalRate, 1);
  const idleMap = new Map(idleDist.slots.map((s) => [s.kind, s.rate]));
  assert.equal(idleMap.has('mega_troll_bomb'), false);
  assert.ok(Math.abs(idleMap.get('card') - 0.22) < 1e-9);
  assert.ok(Math.abs(idleMap.get('pill') - 0.22) < 1e-9);
  assert.ok(Math.abs(idleMap.get('chest_normal') - 0.22) < 1e-9);
  assert.ok(Math.abs(idleMap.get('chest_golden') - 0.15) < 1e-9);
  assert.ok(Math.abs(idleMap.get('lucky_penny') - 0.11) < 1e-9);
  assert.ok(Math.abs(idleMap.get('golden_penny') - 0.08) < 1e-9);
  assert.equal(idleDist.noneRate, 0);

  // 3. 高 dailyLuck（10 及 99 钳制）：兜底 >= 0 且总概率严格 100%
  for (const luck of [5, 10, 99]) {
    const sDist = v102Drops.computeWheelDistribution('slam', luck);
    assert.ok(sDist.noneRate >= 0, `skill noneRate must be >= 0 at luck=${luck}`);
    assert.equal(sDist.totalRate, 1);
    const iDist = v102Drops.computeWheelDistribution('idle_action', luck);
    assert.ok(iDist.noneRate >= 0, `idle noneRate must be >= 0 at luck=${luck}`);
    assert.equal(iDist.totalRate, 1);
  }
  // 极端自定义超额表：总概率仍严格钳制到 1.0 且 noneRate === 0
  const extremeTable = v102Drops.normalizeDropTable({
    card: { baseRate: 0.45 },
    pill: { baseRate: 0.45 },
    chest_normal: { baseRate: 0.3 },
  });
  const extDist = v102Drops.computeWheelDistribution('slam', 10, extremeTable);
  assert.equal(extDist.noneRate, 0);
  assert.equal(extDist.totalRate, 1);

  // 4. 喂食轮盘（happy）：无兜底区间，严格 50% 卡牌 / 50% 药丸
  const happyDist = v102Drops.computeWheelDistribution('happy', 10);
  assert.equal(happyDist.totalRate, 1);
  assert.equal(happyDist.noneRate, 0);
  const happyMap = new Map(happyDist.slots.map((s) => [s.kind, s.rate]));
  assert.equal(happyMap.get('card'), 0.5);
  assert.equal(happyMap.get('pill'), 0.5);
});

test('Batch6B-2: 全部 50 种药丸（0..49）普通版与大药丸版 1 对 1 处理器、零旧占位光环与 fromPill:true 防套娃', () => {
  assert.equal(pillEffects.ALL_PILL_EFFECT_IDS.length, 50);
  const handlerIds = new Set();
  const forbiddenLegacyAuras = new Set(['golden', 'holy', 'void_rift', 'blood_rage', 'pretty_fly', 'bad_trip', 'goofy_face', 'pink_charm', 'lemon_glow', 'retro_pixel']);
  const allowedAuras = new Set(pillEffects.ALLOWED_PILL_AURAS);

  for (let id = 0; id <= 49; id += 1) {
    assert.equal(pillEffects.hasDedicatedPillHandler(id), true, `missing dedicated handler for pill #${id}`);
    const eff = pillEffects.getPillEffect(id);
    assert.ok(eff, `missing table entry for #${id}`);
    assert.equal(handlerIds.has(eff.handlerId), false, `duplicate handlerId ${eff.handlerId}`);
    handlerIds.add(eff.handlerId);

    if (eff.aura !== null) {
      assert.equal(allowedAuras.has(eff.aura), true, `aura ${eff.aura} for #${id} must be in ALLOWED_PILL_AURAS`);
      assert.equal(forbiddenLegacyAuras.has(eff.aura), false, `legacy aura ${eff.aura} must be removed for #${id}`);
    }

    // 分别执行普通版与大药丸版（含调度步立即执行），验证零抛错、全带 fromPill:true、且真实产出回调
    for (const isHorse of [false, true]) {
      const tempCtrl = new pillEffects.PillTempEffectController();
      const sfxPlayed = [];
      const spawnedCompanions = [];
      const spawnedDrops = [];
      const spawnedCoins = [];
      const firedTears = [];
      const scheduled = [];
      const ctx = {
        rng: () => 0.35,
        getMood: () => 80,
        playSfx: (name) => sfxPlayed.push(name),
        spawnParticles: () => {},
        spawnSmoke: () => {},
        spawnBloodStain: () => {},
        spawnShockwave: () => {},
        spawnPuddle: () => {},
        startLeap: () => {},
        startSlipSlide: () => {},
        teleport: () => {},
        triggerExpression: () => {},
        triggerSkill: (_s, o) => {
          if (o) assert.equal(o.fromPill, true, `triggerSkill for #${id} must carry fromPill:true`);
        },
        fireTears: (spec) => {
          assert.equal(spec.fromPill, true, `fireTears for #${id} must carry fromPill:true`);
          firedTears.push(spec);
        },
        spawnCompanion: (kind, opts) => {
          assert.equal(opts.fromPill, true, `spawnCompanion for #${id} must carry fromPill:true`);
          spawnedCompanions.push(kind);
        },
        spawnSpecialDrop: (kind, opts) => {
          assert.equal(opts.fromPill, true, `spawnSpecialDrop for #${id} must carry fromPill:true`);
          spawnedDrops.push(kind);
        },
        spawnBomb: (opts) => {
          assert.equal(opts.fromPill, true, `spawnBomb for #${id} must carry fromPill:true`);
        },
        spawnCoin: (kind, opts) => {
          assert.equal(opts.fromPill, true, `spawnCoin for #${id} must carry fromPill:true`);
          spawnedCoins.push(kind);
        },
        collectAllDesktopCoins: () => 2,
        spawnPill: (opts) => {
          assert.equal(opts.fromPill, true, `spawnPill for #${id} must carry fromPill:true`);
          return true;
        },
        applyTempEffect: (patch) => tempCtrl.applyPatch(patch),
        schedule: (_ms, fn) => {
          scheduled.push(fn);
          fn();
        },
        incrementPubertyCount: () => 1,
        resetPubertyCount: () => {},
        adjustDailyLuck: () => {},
        grantSafeReward: () => {},
        showToast: () => {},
      };

      const resolved = pillEffects.resolvePillConsumption({
        colorId: isHorse ? 15 : (id % 13) + 1,
        effectId: id,
      });
      assert.equal(resolved.fromPill, true);
      assert.equal(resolved.isHorse, isHorse);

      const res = pillEffects.executePillEffect(resolved, ctx);
      assert.equal(res.ok, true, `handler #${id} (horse=${isHorse}) failed`);
      assert.equal(res.id, id);
      assert.equal(res.fromPill, true);
      assert.equal(res.isHorse, isHorse);
      assert.ok(sfxPlayed.length >= 1, `pill #${id} (horse=${isHorse}) must play at least 1 sfx`);

      // 验证 reset() 100% 原子复原所有临时状态通道
      tempCtrl.reset();
      const st = tempCtrl.getState();
      assert.equal(st.scaleMultiplier, 1);
      assert.equal(st.scaleXMultiplier, 1);
      assert.equal(st.scaleYMultiplier, 1);
      assert.equal(st.speedMultiplier, 1);
      assert.equal(st.timeScale, 1);
      assert.equal(st.filter, null);
      assert.equal(st.pixelateLevel, 0);
      assert.equal(st.aura, null);
      assert.equal(st.overlayBadge, null);
      assert.equal(st.frozen, false);
      assert.equal(st.wobble, false);
      assert.equal(st.flipY, false);
      assert.equal(st.flipX, false);
      assert.equal(st.shakeIntensity, 0);
      assert.equal(st.hoverLiftPx, 0);
      assert.equal(st.trailPreset, null);
      assert.equal(st.attractMouse, false);
      assert.equal(st.dizzyOrbit, false);
      assert.equal(st.skittishOnClick, false);
      assert.equal(st.heavyStomp, false);
    }
  }
  assert.equal(handlerIds.size, 50);
});

test('Batch6B-3: 真实 CompanionPool / SpecialDropPool / BulletPool / PillPool 联动、穿透保证与 clearFromPill 清场', () => {
  const bus = new EventBus();
  const specialDropPool = new SpecialDropPool({ eventBus: bus, random: () => 0.4 });
  const companionPool = new CompanionPool({
    eventBus: bus,
    random: () => 0.4,
    onMorphToKey: (evt) => {
      specialDropPool.spawnDrop({
        kind: 'key',
        originX: evt.x,
        originY: evt.y,
        source: 'pill_bomb_to_key',
        fromCard: false,
        fromPill: Boolean(evt.fromPill),
      });
    },
  });
  const bulletPool = new BulletPool({ eventBus: bus });
  const pillPool = new PillPool({ eventBus: bus, pillEffects, random: () => 0.5 });

  // 预先放 1 个非药丸普通箱子，确保 clearFromPill 不会误清自然箱子，且仅箱子可点击
  companionPool.spawn({ kind: 'chest_normal', originX: 300, originY: 300, fromPill: false });
  for (let i = 0; i < 8; i += 1) {
    companionPool.update(50, (i + 1) * 50, { x: 400, y: 300 }); // 推进 400ms 跨越 clickable appear 帧
  }
  assert.equal(companionPool.getHitTargets().length, 1);

  const realCtx = {
    rng: () => 0.5,
    playSfx: () => {},
    spawnParticles: () => {},
    spawnSmoke: () => {},
    spawnBloodStain: () => {},
    spawnShockwave: () => {},
    spawnPuddle: () => {},
    startLeap: () => {},
    startSlipSlide: () => {},
    triggerExpression: () => {},
    triggerSkill: () => {},
    applyTempEffect: () => {},
    schedule: (_ms, fn) => fn(),
    spawnCompanion: (kind, opts) =>
      companionPool.spawn(Object.assign({}, opts, { kind, originX: 400, originY: 300, fromPill: true })),
    spawnSpecialDrop: (kind) =>
      specialDropPool.spawnDrop({ kind, originX: 400, originY: 300, source: 'pill', fromCard: false, fromPill: true }),
    fireTears: (spec) => {
      if (spec.pattern === 'pill_horf_ipecac') {
        bulletPool.spawnBullet({
          x: 400,
          y: 300,
          vx: 100,
          vy: 0,
          z: 10,
          vz: 10,
          gravity: 400,
          radius: 14,
          color: '#4ade80',
          tintColor: '#22c55e',
          smokeBurstColor: '#4ade80',
          fromPill: true,
        });
      }
    },
    spawnPill: (opts) =>
      pillPool.spawnPill({
        colorId: opts.colorId || 1,
        excludeEffectIds: opts.excludeEffectIds || [46],
        originX: 400,
        originY: 300,
        source: 'pill_vurp',
        fromPill: true,
      }),
  };

  // #2 钢铁双蛋 -> 2 颗魂心（fromPill:true）
  pillEffects.executePillEffect(2, realCtx);
  assert.equal(specialDropPool.getActiveDropCount(), 2);
  assert.equal(specialDropPool.getDropSlots().filter((s) => s.active && s.kind === 'heart_soul' && s.fromPill).length, 2);

  // #7 生命上升 -> +1 红心（fromPill:true）
  pillEffects.executePillEffect(7, realCtx);
  assert.equal(specialDropPool.getDropSlots().filter((s) => s.active && s.kind === 'heart_red' && s.fromPill).length, 1);

  // #3 炸弹变钥匙 -> 生成 bomb_to_key -> 推进 1000ms 化烟回调生成 1 把地面钥匙（fromPill:true）
  pillEffects.executePillEffect(3, realCtx);
  assert.equal(companionPool.getActiveCountByKind('bomb_to_key'), 1);
  for (let i = 0; i < 25; i += 1) {
    companionPool.update(50, 400 + i * 50, { x: 400, y: 300 });
  }
  assert.equal(specialDropPool.getDropSlots().filter((s) => s.active && s.kind === 'key' && s.fromPill).length, 1);

  // #10 漂亮苍蝇（最多叠 3 只）、#30 棕色便便、#34/#35 蓝蜘蛛、#38 蓝苍蝇 -> 全为非交互穿透伴随物
  pillEffects.executePillEffect(10, realCtx);
  pillEffects.executePillEffect(30, realCtx);
  pillEffects.executePillEffect(34, realCtx);
  pillEffects.executePillEffect(35, realCtx);
  pillEffects.executePillEffect(38, realCtx);
  assert.ok(companionPool.getActiveCountByKind('fly_orbital') >= 1);
  assert.ok(companionPool.getActiveCountByKind('poop') >= 1);
  assert.ok(companionPool.getActiveCountByKind('blue_spider') >= 3);
  assert.ok(companionPool.getActiveCountByKind('attack_fly') >= 3);
  // 鼠标穿透红线：只有原来的 1 个自然箱子暴露给 getHitTargets()，全部药丸伴随物绝不拦截鼠标穿透！
  assert.equal(companionPool.getHitTargets().length, 1);

  // #44 呕！：吐出绿色吐根炸弹，落地炸出绿色烟雾
  pillEffects.executePillEffect(44, realCtx);
  for (let i = 0; i < 12; i += 1) {
    bulletPool.update(50, { width: 1280, height: 720 });
  }
  assert.ok(bulletPool.getSmokeSlots().some((s) => s.active && s.color === '#4ade80'), 'Horf! must burst green smoke on landing');

  // #46 反刍！：吐出 1 颗随机新药丸且排除 #46 防套娃
  pillEffects.executePillEffect(46, realCtx);
  const vurpSlot = pillPool.getPillSlots().find((s) => s.active && s.fromPill);
  assert.ok(vurpSlot, 'Vurp! must spawn a pill');
  assert.notEqual(vurpSlot.effectId, 46, 'Vurp! spawned pill must NEVER roll #46');

  // clearFromPill() 原子清理全部药丸衍生伴随物/掉落/药丸，但保留自然箱子
  companionPool.clearFromPill();
  specialDropPool.clearFromPill();
  pillPool.clearFromPill();
  assert.equal(companionPool.getActiveCountByKind('fly_orbital'), 0);
  assert.equal(companionPool.getActiveCountByKind('poop'), 0);
  assert.equal(companionPool.getActiveCountByKind('blue_spider'), 0);
  assert.equal(companionPool.getActiveCountByKind('attack_fly'), 0);
  assert.equal(companionPool.getActiveCountByKind('chest_normal'), 1);
  assert.equal(specialDropPool.getActiveDropCount(), 0);
  assert.equal(pillPool.getActivePillCount(), 0);
});

test('Batch6B-4: 7 个药丸细分原版音效对接、双变体轮播、68 核心态回退及特色彩蛋（#1/#9/#17/#18/#49）', () => {
  // 1. 验证 7 个新药丸音效均可通过 AudioManager 正常播放（含双变体轮播 + 68 核心态安全回退）
  const playedSrcs = [];
  const mgrFull = new AudioManager({
    muted: false,
    sfxVolume: 6,
    audioFactory: (src) => ({
      src,
      volume: 1,
      paused: true,
      currentTime: 0,
      play() {
        playedSrcs.push(src);
        return Promise.resolve();
      },
      pause() {},
    }),
  });
  mgrFull.registerAll({
    pill_gulp: 'v102/sfx/pill_gulp.wav',
    thumbs_up: 'v102/sfx/thumbs_up.wav',
    thumbs_up_amplified: 'v102/sfx/thumbs_up_amplified.wav',
    thumbs_down: 'v102/sfx/thumbs_down.wav',
    pill_derp_0: 'v102/sfx/pill_derp_0.wav',
    pill_derp_1: 'v102/sfx/pill_derp_1.wav',
    pill_teleport_1: 'v102/sfx/pill_teleport_1.wav',
    pill_teleport_2: 'v102/sfx/pill_teleport_2.wav',
    pill_battery_charge: 'v102/sfx/pill_battery_charge.wav',
    pill_powerup_spewer: 'v102/sfx/pill_powerup_spewer.wav',
    pill_powerup_spewer_amp: 'v102/sfx/pill_powerup_spewer_amp.wav',
  });

  const runWithAudio = (id, isHorse = false, extraCtx = null) => {
    const names = [];
    const ctx = Object.assign(
      {
        rng: () => 0.2,
        playSfx: (name, opts) => {
          names.push(name);
          mgrFull.unlock();
          assert.equal(mgrFull.play(name, opts), true, `AudioManager must play ${name}`);
        },
        schedule: (_ms, fn) => fn(),
      },
      extraCtx || null
    );
    const res = pillEffects.executePillEffect(id, ctx, { isHorse });
    return { res, names };
  };

  // #8 我嗑药了：直放 pill_derp，不播 pill_gulp
  const derpRun = runWithAudio(8, false);
  assert.equal(derpRun.names.includes('pill_gulp'), false, '#8 must NOT play pill_gulp');
  assert.equal(derpRun.names.includes('pill_derp'), true);

  // #19 传送药丸 -> pill_teleport；#31 ??? -> pill_teleport_1
  assert.equal(runWithAudio(19, false).names.includes('pill_teleport'), true);
  assert.equal(runWithAudio(31, false).names.includes('pill_teleport_1'), true);

  // #20 48小时能量！ -> pill_battery_charge + thumbs_up
  const batRun = runWithAudio(20, false);
  assert.equal(batRun.names.includes('pill_battery_charge'), true);
  assert.equal(batRun.names.includes('thumbs_up'), true);

  // 正向增益药丸（#5/#7/#12/#14/#16/#18/#48）普通播 pill_powerup_spewer，大药丸播 pill_powerup_spewer_amp
  for (const buffId of [5, 7, 12, 14, 16, 18, 48]) {
    assert.equal(runWithAudio(buffId, false).names.includes('pill_powerup_spewer'), true, `#${buffId} normal must play pill_powerup_spewer`);
    assert.equal(runWithAudio(buffId, true).names.includes('pill_powerup_spewer_amp'), true, `#${buffId} horse must play pill_powerup_spewer_amp`);
  }

  // 68 核心态（无扩展 WAV）：安全回退核心音，绝不抛错
  const fallbackPlayed = [];
  const mgrCore68 = new AudioManager({
    muted: false,
    sfxVolume: 5,
    audioFactory: (src) => ({
      src,
      volume: 1,
      paused: true,
      currentTime: 0,
      play() {
        fallbackPlayed.push(src);
        return Promise.resolve();
      },
      pause() {},
    }),
  });
  mgrCore68.registerAll({ beep: 'beep.wav', smoke_01: 'smoke_01.wav', powerup_1: 'powerup_1.wav' });
  assert.equal(mgrCore68.play('pill_derp'), true);
  assert.equal(mgrCore68.play('pill_teleport'), true);
  assert.equal(mgrCore68.play('pill_battery_charge'), true);
  assert.equal(mgrCore68.play('pill_powerup_spewer'), true);
  assert.equal(mgrCore68.play('pill_powerup_spewer_amp'), true);
  assert.equal(fallbackPlayed.length, 5);

  // 2. #1 噩梦低心情反转彩蛋（mood <= 25）
  let grantedReward = null;
  const badTripRev = pillEffects.executePillEffect(1, {
    getMood: () => 15,
    playSfx: () => {},
    schedule: (_ms, fn) => fn(),
    grantSafeReward: (r) => { grantedReward = r; },
  });
  assert.equal(badTripRev.reversedEasterEgg, true);
  assert.equal(grantedReward.mood, 100);
  assert.equal(grantedReward.fullness, 100);

  // 3. #9 青春期累计 3 次触发“长大了！”吐硬币
  let pubCnt = 0;
  let pubCoins = 0;
  const pubCtx = {
    playSfx: () => {},
    schedule: (_ms, fn) => fn(),
    incrementPubertyCount: (step) => { pubCnt += step; return pubCnt; },
    resetPubertyCount: () => { pubCnt = 0; },
    spawnCoin: () => { pubCoins += 1; },
  };
  assert.equal(pillEffects.executePillEffect(9, pubCtx).grownUp, false);
  assert.equal(pillEffects.executePillEffect(9, pubCtx).grownUp, false);
  assert.equal(pillEffects.executePillEffect(9, pubCtx).grownUp, true);
  assert.equal(pubCoins, 1);

  // 4. #17 幸运下降经 main.js 结算时严格保底 >= 0；#18 不复弹额外羊皮纸
  const lowLuckCfg = mainExports.sanitizeBusinessConfig({ economy: { daily_luck: 0 } });
  const luckDownRes = mainExports.handleCollectPocketPillInMain(
    { colorId: 1, effectId: 17, reward: { dailyLuckDelta: -1 } },
    { dryRun: true, config: lowLuckCfg }
  );
  assert.equal(luckDownRes.ok, true);
  assert.equal(luckDownRes.economy.daily_luck, 0, 'Luck Down must never drop daily_luck below 0');

  const luckUpExec = pillEffects.executePillEffect(18, { playSfx: () => {}, schedule: (_ms, fn) => fn() });
  assert.equal(luckUpExec.suppressExtraLuckBanner, true);

  // 5. #49 实验性药丸组合（1 正 + 1 负，排除 #46/#49 防套娃）
  const expRes = pillEffects.executePillEffect(49, { rng: () => 0.4, playSfx: () => {}, schedule: (_ms, fn) => fn() });
  assert.equal(expRes.ok, true);
  assert.ok(pillEffects.EXPERIMENTAL_POSITIVE_POOL.includes(expRes.combo.positiveId));
  assert.ok(pillEffects.EXPERIMENTAL_NEGATIVE_POOL.includes(expRes.combo.negativeId));
  assert.notEqual(expRes.combo.positiveId, 46);
  assert.notEqual(expRes.combo.positiveId, 49);
});

test('Batch6B-5: 渲染器药丸水渍/头顶贴纸/无旧占位光环及双标号羊皮纸横幅布局', () => {
  // 1. 双标号横幅布局：[09/50] pillId=8 我找到枚怪药 与 [09/50][大] pillId=8 我找到枚怪药
  const normalLayout = rendererMod.computePillBannerLayout(
    { effectId: 8, nameZh: '我找到枚怪药', progressLabel: '[09/50] pillId=8', isHorse: false, isNew: false },
    null,
    true
  );
  assert.equal(normalLayout.titleStr, '[09/50] pillId=8 我找到枚怪药');

  const horseLayout = rendererMod.computePillBannerLayout(
    { effectId: 8, nameZh: '我找到枚怪药', progressLabel: '[09/50][大] pillId=8', isHorse: true, isNew: false },
    null,
    true
  );
  assert.equal(horseLayout.titleStr, '[09/50][大] pillId=8 我找到枚怪药');
  assert.equal(horseLayout.iconSize, 34);

  // 2. 渲染水渍（lemon/brown_slip/black_tar）与头顶贴纸（derp_face/puberty_ahoge/amnesia_q/sleepy_zzz）零抛错
  const { ctx, ops } = createFakeRecordingCtx();
  const renderer = new rendererMod.Renderer({ width: 800, height: 600, style: {}, getContext: () => ctx });
  renderer.render({
    viewport: { width: 800, height: 600 },
    workArea: { x: 0, y: 0, width: 800, height: 600 },
    pet: {
      x: 400,
      y: 300,
      scale: 2,
      visible: true,
      pillAura: 'toxic_gas',
      tempOverlayBadge: 'amnesia_q',
      tempFilter: 'rainbow_cycle',
      tempPixelateLevel: 6,
    },
    fx: {
      pillPuddles: [
        { active: true, kind: 'lemon', x: 380, y: 340, radius: 52, alpha: 1 },
        { active: true, kind: 'brown_slip', x: 420, y: 340, radius: 44, alpha: 1 },
        { active: true, kind: 'black_tar', x: 400, y: 345, radius: 54, alpha: 1 },
      ],
    },
  });
  assert.ok(ops.some((o) => o.op === 'ellipse' && o.fillStyle === '#facc15'), 'lemon puddle must render');
  assert.ok(ops.some((o) => o.op === 'ellipse' && o.fillStyle === '#0f172a'), 'black_tar puddle must render');
  assert.ok(ops.some((o) => o.op === 'fillText' && o.text === '???'), 'amnesia_q overlay must render');
});

test('Batch6B-6: 开发态 type=pill / type=pill_showcase / 统一 showcase_stop 双保险门控、双标号、跨巡演互斥与定时器清零', async () => {
  // 1. 正式包（isPackaged=true）严格 403 / 零放行
  assert.equal(
    mainExports.dispatchDevPillTrigger('8', {
      isPackaged: true,
      env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
      log: () => {},
    }).statusCode,
    403
  );
  const prodPillCtrl = mainExports.createDevPillShowcaseController();
  assert.equal(
    prodPillCtrl.start(
      { intervalMs: 5000, start: 0, horse: 0 },
      { isPackaged: true, env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' }, log: () => {} }
    ).statusCode,
    403
  );
  assert.equal(prodPillCtrl.isRunning(), false);

  // 2. 启动本地回环 HTTP 调试服务器，全面测试 type=pill / type=pill_showcase / 统一 showcase_stop / 跨巡演互斥
  const sentPayloads = [];
  const logs = [];
  const fakeWin = {
    isDestroyed: () => false,
    webContents: {
      send(ch, payload) {
        sentPayloads.push({ ch, payload });
      },
    },
  };
  let nextTimerId = 1;
  const activeTimers = new Map();
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    activeTimers.set(id, { fn, ms });
    return id;
  };
  const fakeClearTimeout = (id) => {
    activeTimers.delete(id);
  };

  const cardCtrl = mainExports.createDevCardShowcaseController();
  const pillCtrl = mainExports.createDevPillShowcaseController({ cardShowcaseController: cardCtrl });

  const server = mainExports.createDevTriggerHttpServer({
    isPackaged: false,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: fakeWin,
    isQuitting: false,
    spared: false,
    showcaseController: cardCtrl,
    pillShowcaseController: pillCtrl,
    setTimeoutFn: fakeSetTimeout,
    clearTimeoutFn: fakeClearTimeout,
    log: (line) => logs.push(String(line)),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // (a) type=pill 参数校验 + 普通/大药丸单颗定向派发
    const badPillMissing = await httpGetJson(port, '/dev/trigger?type=pill');
    assert.equal(badPillMissing.statusCode, 400);
    assert.equal(badPillMissing.body.reason, 'invalid_pill_id');

    const badPillRange = await httpGetJson(port, '/dev/trigger?type=pill&pillId=50');
    assert.equal(badPillRange.statusCode, 400);

    const badHorse = await httpGetJson(port, '/dev/trigger?type=pill&pillId=8&horse=2');
    assert.equal(badHorse.statusCode, 400);
    assert.equal(badHorse.body.reason, 'invalid_horse_flag');

    const okPill8 = await httpGetJson(port, '/dev/trigger?type=pill&pillId=8&horse=0');
    assert.equal(okPill8.statusCode, 200);
    assert.equal(okPill8.body.ok, true);
    assert.equal(okPill8.body.pillId, 8);
    assert.equal(okPill8.body.isHorse, false);
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.kind, 'pill_direct');
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.pillId, 8);

    const okPillHorse = await httpGetJson(port, '/dev/trigger?type=pill&pillId=32&horse=1');
    assert.equal(okPillHorse.statusCode, 200);
    assert.equal(okPillHorse.body.isHorse, true);
    assert.equal(okPillHorse.body.colorId, 15);
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.isHorse, true);

    // (b) type=pill_showcase 参数边界校验
    assert.equal((await httpGetJson(port, '/dev/trigger?type=pill_showcase&intervalMs=500')).statusCode, 400);
    assert.equal((await httpGetJson(port, '/dev/trigger?type=pill_showcase&start=50')).statusCode, 400);
    assert.equal((await httpGetJson(port, '/dev/trigger?type=pill_showcase&horse=9')).statusCode, 400);

    // (c) 启动大药丸巡演（start=8, intervalMs=5000, horse=1），核验双标号与自动完结到 pillId=49
    sentPayloads.length = 0;
    logs.length = 0;
    const startHorse = await httpGetJson(port, '/dev/trigger?type=pill_showcase&intervalMs=5000&start=8&horse=1');
    assert.equal(startHorse.statusCode, 200);
    assert.equal(startHorse.body.ok, true);
    assert.equal(startHorse.body.started, true);
    assert.equal(startHorse.body.currentPillId, 8);
    assert.equal(startHorse.body.isHorse, true);
    assert.equal(startHorse.body.progressLabel, '[09/50][大] pillId=8');
    assert.ok(logs.some((l) => l.includes('[09/50][大] pillId=8')), 'stdout must include dual label [09/50][大] pillId=8');
    assert.equal(pillCtrl.isRunning(), true);
    assert.equal(activeTimers.size, 1);

    let steps = 0;
    while (activeTimers.size > 0 && steps < 60) {
      steps += 1;
      const [tid, entry] = activeTimers.entries().next().value;
      activeTimers.delete(tid);
      assert.equal(entry.ms, 5000);
      entry.fn();
    }
    assert.equal(pillCtrl.isRunning(), false, 'pill_showcase must auto-stop after pillId=49');
    assert.equal(activeTimers.size, 0);
    assert.equal(sentPayloads.length, 42); // 8..49 共 42 颗
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.pillId, 49);
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.progressLabel, '[50/50][大] pillId=49');

    // (d) 跨巡演互斥：先启卡牌巡演，再启普通药丸巡演 -> 卡牌巡演自动停表，无残留定时器
    sentPayloads.length = 0;
    logs.length = 0;
    const cardStart = await httpGetJson(port, '/dev/trigger?type=card_showcase&intervalMs=5000&start=1');
    assert.equal(cardStart.statusCode, 200);
    assert.equal(cardCtrl.isRunning(), true);
    assert.equal(activeTimers.size, 1);

    const pillStart = await httpGetJson(port, '/dev/trigger?type=pill_showcase&intervalMs=5000&start=0&horse=0');
    assert.equal(pillStart.statusCode, 200);
    assert.equal(cardCtrl.isRunning(), false, 'starting pill_showcase must auto-stop card_showcase');
    assert.equal(pillCtrl.isRunning(), true);
    assert.equal(activeTimers.size, 1);
    assert.equal(pillStart.body.progressLabel, '[01/50] pillId=0');
    assert.ok(logs.some((l) => l.includes('[01/50] pillId=0')));

    // (e) 统一 showcase_stop：叫停药丸巡演，清空全部定时器并向渲染端发送 showcase_stop
    const stopRes = await httpGetJson(port, '/dev/trigger?type=showcase_stop');
    assert.equal(stopRes.statusCode, 200);
    assert.equal(stopRes.body.ok, true);
    assert.equal(stopRes.body.stopped, true);
    assert.equal(stopRes.body.wasRunning, true);
    assert.equal(stopRes.body.stoppedPill, true);
    assert.equal(pillCtrl.isRunning(), false);
    assert.equal(cardCtrl.isRunning(), false);
    assert.equal(activeTimers.size, 0);
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.kind, 'showcase_stop');

    // (f) 源码级实机链路咬合核验：src/app.js 必须同时响应 pill_direct / pill_showcase_step / showcase_stop 并调用 resetTransientPillEffects
    const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
    assert.ok(appSrc.includes("payload.kind === 'pill_direct'"));
    assert.ok(appSrc.includes("payload.kind === 'pill_showcase_step'"));
    assert.ok(appSrc.includes("payload.kind === 'showcase_stop'"));
    assert.ok(appSrc.includes('resetTransientPillEffects('));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
