'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { EventBus } = require('../src/core/event_bus.js');
const { Storage, createFileAdapter } = require('../src/core/storage.js');
const { Renderer } = require('../src/engine/renderer.js');
const { BulletPool } = require('../src/engine/bullet_pool.js');
const {
  SpriteLoader,
  parseAnm2Xml,
  sampleSkinFrameFromData,
  collectAnm2Triggers,
} = require('../src/pet/sprite_loader.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { Pomodoro, validateCustomMinutes } = require('../src/features/pomodoro.js');
const { ContextMenu, VALID_SCALES, VALID_SKINS } = require('../src/features/context_menu.js');
const { computeScaleMetrics, clampAnchor } = require('../src/app.js');

const ROOT = path.join(__dirname, '..');
const SKINS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skins.json'), 'utf8'));
const SKILLS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));
const CONFIG_DEFAULT = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.default.json'), 'utf8'));

const BOSS_XML = fs.readFileSync(path.join(ROOT, 'assets', 'raw', '908.000_baby plum.anm2'), 'utf8');
const FRUITY_XML = fs.readFileSync(
  path.join(ROOT, 'assets', 'raw', 'skins', 'fruity_plum', '003.225_fruity plum.anm2'),
  'utf8'
);
const BOSS_ANM2 = parseAnm2Xml(BOSS_XML);
const FRUITY_ANM2 = parseAnm2Xml(FRUITY_XML);

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test('M5-1 data/skins.json 与磁盘 4 套皮肤资产及 .anm2 全量解析合法、零越界', () => {
  assert.equal(SKINS_FILE.schema_version, 1);
  assert.equal(SKINS_FILE.default_skin, 'classic');
  assert.deepEqual(
    SKINS_FILE.scales.map((s) => s.value),
    [1, 1.5, 2, 3]
  );
  assert.deepEqual(
    SKINS_FILE.skins.map((s) => s.id),
    ['classic', 'delirium', 'fruity', 'delirium_fruity']
  );

  for (const skin of SKINS_FILE.skins) {
    const sheetFull = path.join(ROOT, skin.sheet_path);
    const anm2Full = path.join(ROOT, skin.anm2_path);
    assert.equal(fs.existsSync(sheetFull), true, `missing sheet: ${skin.sheet_path}`);
    assert.equal(fs.existsSync(anm2Full), true, `missing anm2: ${skin.anm2_path}`);

    const dims = readPngDimensions(sheetFull);
    const anm2 = parseAnm2Xml(fs.readFileSync(anm2Full, 'utf8'));
    assert.ok(anm2 && anm2.fps === 30, `invalid anm2 for ${skin.id}`);

    // preview_crop 严格在图集范围内
    const pc = skin.preview_crop;
    assert.ok(pc.x >= 0 && pc.y >= 0 && pc.x + pc.width <= dims.width && pc.y + pc.height <= dims.height);

    // 全部动画全部帧零越界
    let frameCount = 0;
    for (const animName of anm2.animationNames) {
      const anim = anm2.animations[animName];
      assert.equal(anim.durationTicks, anim.frameNum, `${skin.id}:${animName} durationTicks mismatch`);
      for (const f of anim.layers[0].frames) {
        frameCount += 1;
        assert.equal(f.width, skin.frame_size);
        assert.equal(f.height, skin.frame_size);
        assert.ok(f.xCrop >= 0 && f.xCrop + f.width <= dims.width, `${skin.id}:${animName} XCrop out of bounds`);
        assert.ok(f.yCrop >= 0 && f.yCrop + f.height <= dims.height, `${skin.id}:${animName} YCrop out of bounds`);
      }
    }
    if (skin.anm2_type === 'boss') {
      assert.equal(frameCount, 327, `${skin.id} boss frame count should be 327`);
      assert.equal(skin.sprite_normalize_scale, 1);
    } else {
      assert.equal(frameCount, 100, `${skin.id} familiar frame count should be 100`);
      assert.ok(
        skin.sprite_normalize_scale >= 1.8 && skin.sprite_normalize_scale <= 2.0,
        `${skin.id} normalize scale should be within 1.8~2.0`
      );
    }
  }
});

test('M5-2 甜甜糖梅宝方案 A：自有帧（Fly / Attack*）与借用 Boss 曲线（Attack1/Attack2/Leave/Descend/Death）均无 NaN 且接地对齐', () => {
  const fruityDef = SKINS_FILE.skins.find((s) => s.id === 'fruity');
  const deliriumFruityDef = SKINS_FILE.skins.find((s) => s.id === 'delirium_fruity');

  for (const def of [fruityDef, deliriumFruityDef]) {
    // 1. Idle -> 003.225 Fly（静息中心严格对齐 Boss 基准 -28）
    const idleF0 = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Idle', 0);
    assert.equal(idleF0.sourceMode, 'familiar_native');
    assert.equal(idleF0.nativeAnim, 'Fly');
    assert.equal(idleF0.width, 32);
    assert.equal(idleF0.height, 32);
    assert.equal(idleF0.spriteScale, def.sprite_normalize_scale);
    assert.ok(Math.abs(idleF0.yPosition - -28) < 1e-6, `Idle yPosition expected -28, got ${idleF0.yPosition}`);
    assert.ok(Math.abs(idleF0.centerRelY - -28) < 1e-6);

    // 2. BOUNCE 全部阶段：AttackStart / AttackBackStart / AttackLoop / AttackBackLoop / AttackEnd / AttackBackEnd
    const bStartDown = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Attack3', 15, { movingUp: false });
    assert.equal(bStartDown.sourceMode, 'familiar_native');
    assert.equal(bStartDown.nativeAnim, 'AttackStart');

    const bStartUp = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Attack3', 15, { movingUp: true });
    assert.equal(bStartUp.sourceMode, 'familiar_native');
    assert.equal(bStartUp.nativeAnim, 'AttackBackStart');

    const bLoopDown = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Attack3Loop', 3, { movingUp: false });
    assert.equal(bLoopDown.nativeAnim, 'AttackLoop');

    const bLoopUp = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Attack3BackLoop', 3, { movingUp: true });
    assert.equal(bLoopUp.nativeAnim, 'AttackBackLoop');

    const bEndDown = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Attack3End', 5, { movingUp: false });
    assert.equal(bEndDown.nativeAnim, 'AttackEnd');

    const bEndUp = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Attack3End', 5, { movingUp: true });
    assert.equal(bEndUp.nativeAnim, 'AttackBackEnd');

    // 3. 缺失招式借壳用 Boss 曲线：Attack2（大坐）起跳竖直拉长 + 砸地压扁 + 落地触发 Shoot@19
    const slamJump = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Attack2', 6);
    assert.equal(slamJump.sourceMode, 'familiar_borrowed');
    assert.equal(slamJump.borrowedFrom, 'Attack2');
    assert.equal(slamJump.width, 32);
    assert.equal(slamJump.xScale, 80);
    assert.equal(slamJump.yScale, 120);
    assert.ok(slamJump.yPosition < -30, 'slam jump should lift upward');

    const slamSquash = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Attack2', 28);
    assert.equal(slamSquash.sourceMode, 'familiar_borrowed');
    assert.equal(slamSquash.xScale, 127);
    assert.equal(slamSquash.yScale, 73);
    assert.ok(slamSquash.yPosition > -22 && slamSquash.yPosition < 0, 'slam squash should sit near ground');

    // 4. 遍历 Attack1 / Attack2 / Leave / Descend / Death 全帧无 NaN、无越界
    for (const animName of ['Attack1', 'Attack2', 'Leave', 'Descend', 'Death']) {
      const anim = BOSS_ANM2.animations[animName];
      for (let t = 0; t < anim.durationTicks; t += 1) {
        const frame = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, animName, t);
        if (animName === 'Death' && t === anim.durationTicks - 1) {
          assert.equal(frame, null, 'Death last frame (Visible=false) must hide familiar too');
          continue;
        }
        assert.ok(frame, `${def.id}:${animName}@${t} should return valid frame`);
        assert.equal(frame.sourceMode, 'familiar_borrowed');
        assert.equal(frame.width, 32);
        assert.equal(frame.height, 32);
        assert.ok(
          Number.isFinite(frame.xPosition) &&
            Number.isFinite(frame.yPosition) &&
            Number.isFinite(frame.xScale) &&
            Number.isFinite(frame.yScale) &&
            Number.isFinite(frame.rotation) &&
            Number.isFinite(frame.alphaTint) &&
            Number.isFinite(frame.centerRelY),
          `${def.id}:${animName}@${t} contains non-finite value`
        );
        assert.ok(frame.xCrop >= 0 && frame.xCrop + 32 <= 128);
        assert.ok(frame.yCrop >= 0 && frame.yCrop + 32 <= 128);
      }
    }

    // Descend 最终帧静息中心必须精准落回 -28（无悬空或沉地错位）
    const descendEnd = sampleSkinFrameFromData(def, BOSS_ANM2, FRUITY_ANM2, 'Descend', 36);
    assert.ok(
      Math.abs(descendEnd.centerRelY - -28) < 1e-6,
      `Descend final centerRelY expected -28, got ${descendEnd.centerRelY}`
    );

    // Boss Trigger 时序保持完整
    assert.deepEqual(
      collectAnm2Triggers(BOSS_ANM2, 'Attack2', 18, 19).map((t) => t.eventName),
      ['Shoot']
    );
    assert.deepEqual(
      collectAnm2Triggers(BOSS_ANM2, 'Death', 50, 51).map((t) => t.eventName),
      ['Explosion']
    );
  }
});

test('M5-3 SpriteLoader 启动预加载 4 套皮肤、缺图安全回退 classic、招式途中热切皮肤无缝零中断', async () => {
  // 模拟 delirium 与 fruity 缺图，仅 classic 与 delirium_fruity 有图
  const partialLoader = new SpriteLoader({
    imageLoader: async (url) => {
      if (url.includes('delirium/babyplum.png') || url.includes('fruity_plum/familiar_fruityplum.png')) {
        return null;
      }
      return { tag: url, naturalWidth: 128, naturalHeight: 128 };
    },
  });

  await partialLoader.loadFromBundle({
    skins: SKINS_FILE,
    anm2: { babyplum: BOSS_XML, fruityplum: FRUITY_XML },
    images: {
      babyplum: './assets/raw/babyplum.png',
      delirium: './assets/raw/skins/delirium/babyplum.png',
      fruity: './assets/raw/skins/fruity_plum/familiar_fruityplum.png',
      delirium_fruity: './assets/raw/skins/delirium/familiar_fruityplum.png',
    },
  });

  assert.equal(partialLoader.resolveSkinId('classic'), 'classic');
  assert.equal(partialLoader.resolveSkinId('delirium'), 'classic', 'missing delirium must fallback to classic');
  assert.equal(partialLoader.resolveSkinId('fruity'), 'classic', 'missing fruity must fallback to classic');
  assert.equal(partialLoader.resolveSkinId('delirium_fruity'), 'delirium_fruity');

  // 全量可用时，在 SLAM / BOUNCE 中途在 4 套皮肤间热切，招式状态与帧采样无缝连续
  const fullLoader = new SpriteLoader({
    imageLoader: async (url) => ({ tag: url, naturalWidth: 512, naturalHeight: 448 }),
  });
  await fullLoader.loadFromBundle({
    skins: SKINS_FILE,
    anm2: { babyplum: BOSS_XML, fruityplum: FRUITY_XML },
    images: {
      babyplum: './assets/raw/babyplum.png',
      delirium: './assets/raw/skins/delirium/babyplum.png',
      fruity: './assets/raw/skins/fruity_plum/familiar_fruityplum.png',
      delirium_fruity: './assets/raw/skins/delirium/familiar_fruityplum.png',
    },
  });

  const bus = new EventBus();
  const pool = new BulletPool({ eventBus: bus, config: SKILLS_FILE.bullet_pool });
  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_FILE.skills,
    anm2Data: BOSS_ANM2,
    enableSkills: true,
    getAnchor: () => ({ x: 400, y: 300 }),
    onSpawnBullet: (spec) => pool.spawnBullet(spec),
    onSpawnStain: (spec) => pool.spawnStain(spec),
  });

  // 面板一键触发大坐，中途逐帧轮换 4 套皮肤
  bus.emit('skill:trigger', { skill: 'slam', timestamp: 1000 });
  assert.equal(sm.getState(), 'slam');
  const skinCycle = ['classic', 'fruity', 'delirium', 'delirium_fruity'];
  for (let i = 0; i < 20; i += 1) {
    sm.update(50, 1000 + (i + 1) * 50);
    const anim = sm.getAnimationState();
    const skinId = skinCycle[i % skinCycle.length];
    const sampled = fullLoader.sampleSkinFrame(skinId, anim.name, anim.tick, { movingUp: anim.movingUp });
    assert.ok(sampled, `hot-swap to ${skinId} at tick=${anim.tick} must succeed`);
    assert.ok(fullLoader.getSkinImage(skinId), `image for ${skinId} must be loaded`);
  }
  assert.ok(pool.getActiveBulletCount() > 0, 'mid-skill skin hot-swap must not break bullet emission');
});

test('M5-4 4 套皮肤 × 4 档通用体型（1/1.5/2/3）：几何指标、1.5x 渲染无四舍五入与旧版 config.json 向后兼容持久化', () => {
  assert.deepEqual(VALID_SCALES, [1, 1.5, 2, 3]);
  assert.deepEqual(VALID_SKINS, ['classic', 'delirium', 'fruity', 'delirium_fruity']);

  const metrics = VALID_SCALES.map((s) => computeScaleMetrics(s, true));
  assert.deepEqual(
    metrics.map((m) => [m.scale, m.bodyRadius, m.hitRadius, m.groundOffsetY, m.clampMargin]),
    [
      [1, 18, 26, 28, 42],
      [1.5, 27, 35, 42, 56],
      [2, 36, 44, 56, 70],
      [3, 54, 62, 84, 98],
    ]
  );

  // 验证 Renderer 在 scale=1.5 与 fruity (spriteScale=1.85) 下严格按 1.5*1.85=2.775 缩放，不被 Math.round(1.5)=2 破坏
  const scaleCalls = [];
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
    arc() {},
    ellipse() {},
    fill() {},
    stroke() {},
    drawImage() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale(sx, sy) {
      scaleCalls.push([sx, sy]);
    },
  };
  const renderer = new Renderer({ width: 0, height: 0, style: {}, getContext: () => ctx }, { logicalWidth: 800, logicalHeight: 600, dpr: 1 });
  const fruityDef = SKINS_FILE.skins.find((s) => s.id === 'fruity');
  const fruityFrame = sampleSkinFrameFromData(fruityDef, BOSS_ANM2, FRUITY_ANM2, 'Idle', 0);

  renderer.render({
    state: 'IDLE',
    skin: 'fruity',
    pet: {
      x: 400,
      y: 300,
      groundX: 400,
      groundY: 300 + metrics[1].groundOffsetY,
      scale: 1.5,
      bodyRadius: metrics[1].bodyRadius,
      hitRadius: metrics[1].hitRadius,
      visible: true,
      anm2Frame: fruityFrame,
      spriteImage: { tag: 'fruity' },
    },
    fx: { bullets: [], stains: [], splashes: [], smokes: [] },
  });

  const expectedSx = (fruityFrame.xScale / 100) * 1.5 * fruityDef.sprite_normalize_scale;
  const expectedSy = (fruityFrame.yScale / 100) * 1.5 * fruityDef.sprite_normalize_scale;
  assert.ok(
    scaleCalls.some(([sx, sy]) => Math.abs(sx - expectedSx) < 1e-6 && Math.abs(sy - expectedSy) < 1e-6),
    `expected renderer scale (${expectedSx}, ${expectedSy}), got ${JSON.stringify(scaleCalls)}`
  );

  // 旧版 M4 config.json（不含 skin 字段）读取后自动补默认 skin: 'classic' 且保留旧 scale/muted/position
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-m5-cfg-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'config.json'),
      JSON.stringify({ schema_version: 1, scale: 3, muted: false, position: { x: 200, y: 300 } }),
      'utf8'
    );
    const storage = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    });
    const migrated = storage.load();
    assert.deepEqual(migrated, Object.assign({}, CONFIG_DEFAULT, {
      scale: 3,
      muted: false,
      position: { x: 200, y: 300 },
      skin: 'classic',
    }));

    // 保存 1.5x 与 delirium_fruity 后跨实例重启保留
    storage.update({ scale: 1.5, skin: 'delirium_fruity' });
    const reloaded = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    }).load();
    assert.equal(reloaded.scale, 1.5);
    assert.equal(reloaded.skin, 'delirium_fruity');
    assert.equal(reloaded.schema_version, 1);

    // 边界夹紧测试
    const clamped = clampAnchor({ x: -100, y: 5000 }, 1280, 720, metrics[1].clampMargin);
    assert.deepEqual(clamped, { x: 56, y: 720 - 56 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M5-5 自定义定时分钟数边界校验（1～180 整数）与每秒倒计时状态同步', () => {
  // 边界校验
  assert.deepEqual(validateCustomMinutes(1), { valid: true, minutes: 1, durationMs: 60000, error: '' });
  assert.deepEqual(validateCustomMinutes('180'), { valid: true, minutes: 180, durationMs: 10800000, error: '' });
  assert.equal(validateCustomMinutes(0).valid, false);
  assert.equal(validateCustomMinutes(-5).valid, false);
  assert.equal(validateCustomMinutes(181).valid, false);
  assert.equal(validateCustomMinutes(1.5).valid, false);
  assert.equal(validateCustomMinutes('15.5').valid, false);
  assert.equal(validateCustomMinutes('').valid, false);
  assert.equal(validateCustomMinutes(null).valid, false);
  assert.equal(validateCustomMinutes(Number.NaN).valid, false);

  // 定时运行、每秒状态与到期触发 pomodoro:finish
  let nowMs = 5000;
  let scheduledFn = null;
  let scheduledDelay = 0;
  const bus = new EventBus();
  const finishes = [];
  bus.on('pomodoro:finish', (p) => finishes.push(p));

  const pomodoro = new Pomodoro({
    eventBus: bus,
    config: SKILLS_FILE.pomodoro,
    now: () => nowMs,
    setTimer(fn, delay) {
      scheduledFn = fn;
      scheduledDelay = delay;
      return 1;
    },
    clearTimer() {
      scheduledFn = null;
    },
  });

  const menu = new ContextMenu({ eventBus: bus, now: () => nowMs });
  assert.equal(menu.dispatchAction('pomodoro:start-custom', 0), false);
  assert.equal(menu.dispatchAction('pomodoro:start-custom', 181), false);
  assert.equal(menu.dispatchAction('pomodoro:start-custom', 2.5), false);
  assert.equal(pomodoro.isRunning(), false);

  assert.equal(menu.dispatchAction('pomodoro:start-custom', 5), true);
  assert.equal(pomodoro.isRunning(), true);
  assert.equal(scheduledDelay, 5 * 60 * 1000);

  const s0 = pomodoro.getStatus(nowMs);
  assert.equal(s0.running, true);
  assert.equal(s0.mode, 'custom');
  assert.equal(s0.customMinutes, 5);
  assert.equal(s0.formatted, '05:00');
  assert.ok(Number.isFinite(s0.endsAtEpochMs));

  nowMs += 1000;
  assert.equal(pomodoro.getStatus(nowMs).formatted, '04:59');

  scheduledFn();
  assert.equal(pomodoro.isRunning(), false);
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].mode, 'custom');
  assert.equal(finishes[0].minutes, 5);
  assert.equal(finishes[0].duration_ms, 300000);
});

test('M5-6 独立控制面板安全边界与主进程双窗口生命周期闭环校验', () => {
  const panelPreload = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  assert.match(panelPreload, /contextBridge\.exposeInMainWorld\('babyPlumPanel'/);
  assert.doesNotMatch(panelPreload, /require\(['"](node:)?fs['"]\)/);

  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  assert.doesNotMatch(panelJs, /require\(['"](node:)?fs['"]\)/);
  assert.doesNotMatch(panelJs, /require\(['"]electron['"]\)/);

  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  for (const label of ['养成与互动', '换肤与体型', '专注定时', '系统设置']) {
    assert.ok(panelHtml.includes(label), `panel.html missing tab: ${label}`);
  }
  assert.equal(panelHtml.includes('tab-shop'), false, 'placeholder shop tab must be removed');
  assert.equal(panelHtml.includes('tab-monitor'), false, 'placeholder monitor tab must be removed');
  assert.ok(panelHtml.includes('id="avatar-canvas"'));

  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(mainJs, /panelWindow/);
  assert.match(mainJs, /panel_preload\.js/);
  assert.match(mainJs, /PANEL_BLUR_GUARD_MS/);
  assert.match(mainJs, /panelWindow\.destroy\(\)/);
  assert.match(mainJs, /mainWindow\.destroy\(\)/);
  assert.match(mainJs, /打开控制面板/);
  assert.doesNotMatch(mainJs, /番茄钟/);
});
