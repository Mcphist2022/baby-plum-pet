'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { EventBus } = require('../src/core/event_bus.js');
const { AudioManager } = require('../src/core/audio.js');
const { Storage, DEFAULT_ECONOMY, createFileAdapter } = require('../src/core/storage.js');
const economyCore = require('../src/core/economy.js');
const { BulletPool } = require('../src/engine/bullet_pool.js');
const { CoinPool, rollBounceCoinKind } = require('../src/engine/coin_pool.js');
const { DebugHud } = require('../src/engine/debug_hud.js');
const { Renderer, computeParchmentRect } = require('../src/engine/renderer.js');
const {
  SpriteLoader,
  parseAnm2Xml,
  sampleSkinFrameFromData,
  clampTint,
  IDLE_MICRO_EXPRESSIONS,
} = require('../src/pet/sprite_loader.js');
const { InputRouter } = require('../src/pet/input_router.js');
const {
  PetStateMachine,
  HAPPY_ANIM_CONFIG,
  DEFAULT_IDLE_ACTIONS_CONFIG,
  IDLE_ACTION_POOL_IDS,
  MICRO_EXPRESSION_IDS,
} = require('../src/pet/state_machine.js');
const { Pomodoro } = require('../src/features/pomodoro.js');
const { ContextMenu } = require('../src/features/context_menu.js');
const { PassThroughController, createSafeFrameRunner, isPointInCircle } = require('../src/app.js');
const http = require('node:http');
const {
  AgentQuotaService,
  DSH_PUSH_PATH,
  DSH_MAX_BODY_BYTES,
  DSH_RECENT_WINDOW_MS,
  formatResetCountdown,
  parseAntigravityQuotaResponse,
  extractCodexRateLimitsFromText,
  parseDeepSeekBalancePayload,
  validateAndSanitizeDshPushPayload,
  createDshLoopbackServer,
} = require('../src/services/agent_quota.js');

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
const FRUITY_XML = fs.readFileSync(
  path.join(ROOT, 'assets', 'raw', 'skins', 'fruity_plum', '003.225_fruity plum.anm2'),
  'utf8'
);

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test('M5.1-1 皮肤 tear_theme 映射、009.006 Tint=360 钳位、实体 colorTheme 绑定与对象池归零重置', async () => {
  const themeBySkin = Object.fromEntries(SKINS_FILE.skins.map((s) => [s.id, s.tear_theme]));
  assert.deepEqual(themeBySkin, {
    classic: 'red',
    delirium: 'white',
    fruity: 'purple',
    delirium_fruity: 'white',
  });

  assert.equal(clampTint(360), 255);
  assert.equal(clampTint(-10), 0);
  const hushProj = parseAnm2Xml(HUSH_PROJ_XML);
  assert.ok(hushProj && hushProj.animationNames.length === 13);
  for (const name of hushProj.animationNames) {
    const frames = hushProj.animations[name].layers[0].frames;
    for (const f of frames) {
      assert.ok(f.redTint >= 0 && f.redTint <= 255);
      assert.ok(f.greenTint >= 0 && f.greenTint <= 255);
      assert.ok(f.blueTint >= 0 && f.blueTint <= 255);
      assert.ok(f.xCrop >= 0 && f.xCrop + f.width <= 256);
      assert.ok(f.yCrop >= 0 && f.yCrop + f.height <= 64);
    }
  }

  const hushPoof = parseAnm2Xml(HUSH_POOF_XML);
  assert.ok(hushPoof && hushPoof.animations.Poof.durationTicks === 15);
  assert.equal(hushPoof.animations.Poof.layers[0].frames[0].visible, true);

  const creepWhite = parseAnm2Xml(CREEP_WHITE_XML);
  assert.ok(creepWhite && creepWhite.animationNames.length === 24);
  for (const name of creepWhite.animationNames) {
    assert.equal(creepWhite.animations[name].durationTicks, 22);
  }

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

  pool.update(50, { width: 800, height: 600 });
  assert.equal(bWhite.active, false);
  assert.equal(bWhite.colorTheme, 'red');
  assert.equal(bPurple.active, true);
  assert.equal(bPurple.colorTheme, 'purple');

  const activeSplash = pool.getSplashSlots().find((s) => s.active);
  assert.ok(activeSplash);
  assert.equal(activeSplash.colorTheme, 'white');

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
    fx: { bullets: [bPurple], splashes: [activeSplash], stains: [], smokes: [] },
  });
  assert.ok(drawCalls.some((c) => c.img === 'PURPLE_TEAR'));
  const poofDraw = drawCalls.find((c) => c.img === 'WHITE_POOF');
  assert.ok(poofDraw && poofDraw.dx < activeSplash.x);
});

test('M5.1-2 CoinPool 去飘字（仅留 Collect 动画与拾取音效）、上限淘汰、15s 闪烁与硬币点击优先于宠物手势', () => {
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

  const seqValues = [0.01, 0.039, 0.05, 0.17, 0.2, 0.5, 0.99];
  const kindsLuck0 = seqValues.map((r) => rollBounceCoinKind(0, SKILLS_FILE.coins, () => r));
  assert.deepEqual(kindsLuck0, ['dime', 'dime', 'nickel', 'nickel', 'penny', 'penny', 'penny']);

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
    assert.ok(slot.targetX <= workArea.width - 22);
    assert.ok(slot.targetY <= workArea.height - 22);
  }
  assert.equal(pool.getActiveCoinCount(), 12);
  assert.equal(pool.getRecycledCount(), 3);

  pool.clear();
  assert.equal(pool.getActiveCoinCount(), 0);

  // 拾取硬币：进入 Collect 动画、播 penny_pickup、发 coin:collect，且绝不生成 +1¢/+5¢/+10¢ 飘字
  for (const kind of ['penny', 'nickel', 'dime']) {
    const coin = pool.spawnCoin({
      originX: 400,
      y: 300,
      originY: 300,
      targetX: 460,
      targetY: 300,
      kind,
      workArea,
      viewport,
    });
    for (let i = 0; i < 24; i += 1) pool.update(50);
    const picked = pool.collectCoinAt(460, 296, 2000);
    assert.ok(picked && picked.kind === kind);
    assert.equal(coin.phase, 'collect', 'picked coin must enter Collect animation');
    const activeFloats = pool.getFloatSlots().filter((f) => f.active);
    assert.equal(activeFloats.length, 0, 'coin pickup must NOT spawn +1c/+5c/+10c floating text');
    for (let i = 0; i < 12; i += 1) pool.update(50);
  }
  assert.equal(collected.length, 3);
  assert.ok(sfxPlayed.filter((s) => s === 'penny_pickup').length === 3);

  // 硬币命中优先于宠物手势，绝不误触大坐
  const passThrough = new PassThroughController({ setIgnoreMouseEvents() {} });
  const singleClicks = [];
  bus.on('pet:single_click', (p) => singleClicks.push(p));
  const petTarget = { x: 400, y: 300, hitRadius: 44, kind: 'pet' };
  pool.spawnCoin({ originX: 420, originY: 310, targetX: 420, targetY: 310, kind: 'dime', workArea, viewport });
  for (let i = 0; i < 24; i += 1) pool.update(50);
  assert.equal(passThrough.evaluate({ x: 420, y: 306, inside: true }, [...pool.getHitTargets(), petTarget]), 'CAPTURE');
  assert.ok(pool.collectCoinAt(420, 306, 3000));
  assert.equal(singleClicks.length, 0);
  assert.equal(pool.getHitTargets().length, 0);
});

test('M5.1-3 storage.js 静默忽略旧版 panel_theme、持久化 tears_enabled、防负数扣费、签到防重与离线保底 30', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-m51-cfg-'));
  try {
    // 旧版 config.json 含 panel_theme: "dark" 或 "isaac_will" → 静默忽略丢弃，其余字段完整保留
    fs.writeFileSync(
      path.join(tmpDir, 'config.json'),
      JSON.stringify({
        schema_version: 1,
        scale: 1.5,
        muted: false,
        position: { x: 320, y: 240 },
        skin: 'fruity',
        panel_theme: 'isaac_will',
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
    assert.equal(migrated.tears_enabled, true);
    assert.deepEqual(migrated.position, { x: 320, y: 240 });
    assert.equal(migrated.skin, 'fruity');
    assert.equal('panel_theme' in migrated, false, 'legacy panel_theme must be silently ignored/dropped');
    assert.deepEqual(migrated.economy, DEFAULT_ECONOMY);

    storage.update({ tears_enabled: false, panel_theme: 'dark', economy: { coins: 42, level: 2, xp: 60 } });
    const reloaded = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    }).load();
    assert.equal(reloaded.tears_enabled, false);
    assert.equal('panel_theme' in reloaded, false);
    assert.equal(reloaded.economy.coins, 42);
    assert.equal(reloaded.economy.vitality, 80);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 防负数扣费、自然日签到防重、离线保底 30
  const eco = economyCore.sanitizeEconomyState({ coins: 3, vitality: 50, fullness: 50, mood: 50 });
  assert.equal(economyCore.addCoins(eco, -10).ok, false);
  const denied = economyCore.applyCareSupply(eco, 'heart_candy', Date.now(), SKILLS_FILE.economy);
  assert.equal(denied.ok, false);
  assert.equal(denied.economy.coins, 3);

  const day1 = new Date(2026, 11, 26, 10, 0, 0).getTime();
  const c1 = economyCore.performDailyCheckin(DEFAULT_ECONOMY, day1, SKILLS_FILE.economy);
  assert.equal(c1.ok, true);
  assert.equal(economyCore.performDailyCheckin(c1.economy, day1 + 3600000, SKILLS_FILE.economy).ok, false);

  const longOffline = economyCore.applyOfflineDecay(
    { coins: 88, xp: 120, level: 2, vitality: 95, fullness: 90, mood: 85, last_care_ts: day1 },
    day1 + 500 * 3600000,
    SKILLS_FILE.economy
  );
  assert.equal(longOffline.vitality, 15);
  assert.equal(longOffline.fullness, 15);
  assert.equal(longOffline.mood, 15);
  assert.equal(longOffline.coins, 88);
});

test('M5.1-4 定时完成发币核算与取消绝不发币', () => {
  assert.equal(economyCore.computeTimerRewardCoins('test', null, SKILLS_FILE.economy), 1);
  assert.equal(economyCore.computeTimerRewardCoins('25m', null, SKILLS_FILE.economy), 15);
  assert.equal(economyCore.computeTimerRewardCoins('45m', null, SKILLS_FILE.economy), 30);
  assert.equal(economyCore.computeTimerRewardCoins('custom', 15, SKILLS_FILE.economy), 9);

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
  assert.equal(earned, 0);
  pomo.startCustom(15);
  scheduledFn();
  assert.equal(earned, 9);
});

test('M5.1-5 纯以撒像素宽屏面板：移除暗色/双主题/空壳页/对勾字符、接入像素中文字体与原版纸面/音效', () => {
  const filesToCheck = [
    'panel.html',
    'src/panel/panel.css',
    'src/panel/panel.js',
    'panel_preload.js',
    'main.js',
    'preload.js',
    'index.html',
  ];

  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(content, /panel_theme/, `${rel} must not contain panel_theme`);
    assert.doesNotMatch(content, /panelTheme/, `${rel} must not contain panelTheme`);
    assert.doesNotMatch(content, /data-theme/, `${rel} must not contain data-theme`);
    assert.doesNotMatch(content, /panel:theme_change/, `${rel} must not contain panel:theme_change`);
    assert.equal(content.includes('✓'), false, `${rel} must not contain ✓ glyph`);
  }

  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  assert.match(panelCss, /font-family:\s*"IsaacPixelCJK"/);
  assert.match(panelCss, /isaac_pixel_cjk\.woff2/);
  assert.match(panelCss, /emptyscreen\.png/);
  assert.match(panelCss, /menuoverlay\.png/);
  assert.match(panelCss, /menushadow\.png/);
  assert.doesNotMatch(panelCss, /\.fnt/);

  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(indexHtml, /isaac_pixel_cjk\.woff2/);

  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const tabMatches = panelHtml.match(/class="tab-item\b/g) || [];
  assert.equal(tabMatches.length, 6, 'panel must have exactly 6 implemented tabs');
  for (const tab of ['养成与互动', '换肤与体型', '专注定时', '地下室探索', '图鉴收藏', '系统设置']) {
    assert.ok(panelHtml.includes(tab), `missing tab ${tab}`);
  }
  assert.equal(panelHtml.includes('tab-shop'), false);
  assert.equal(panelHtml.includes('tab-monitor'), false);
  assert.ok(panelHtml.includes('id="toggle-tears"'));

  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  assert.match(panelJs, /book_page_turn/);
  assert.match(panelJs, /menu_scroll/);
  assert.match(panelJs, /character_select_left/);
  assert.match(panelJs, /character_select_right/);
  assert.match(panelJs, /beep/);
  assert.match(panelJs, /tears:set/);

  // 校验必需像素字体、纸面素材与纸张/菜单音效文件全部存在于磁盘
  const requiredAssets = [
    'assets/fonts/isaac_pixel_cjk.woff2',
    'assets/raw/ui_theme/main_menu/emptyscreen.png',
    'assets/raw/ui_theme/main_menu/menuoverlay.png',
    'assets/raw/ui_theme/main_menu/menushadow.png',
    'assets/raw/ui_theme/main_menu/optionsmenu.png',
    'assets/raw/ui_theme/main_menu/challengemenucustom.png',
    'assets/raw/ui_theme/main_menu/prompt_rebirthdata.png',
    'assets/raw/ui_theme/main_menu/charactermenubg.png',
    'assets/raw/ui_theme/main_menu/sfx/paper_in.wav',
    'assets/raw/ui_theme/main_menu/sfx/paper_out.wav',
    'assets/raw/ui_theme/main_menu/sfx/book_page_turn.wav',
    'assets/raw/ui_theme/main_menu/sfx/menu_scroll.wav',
    'assets/raw/ui_theme/main_menu/sfx/character_select_left.wav',
    'assets/raw/ui_theme/main_menu/sfx/character_select_right.wav',
    'assets/raw/ui_theme/main_menu/sfx/beep.wav',
  ];
  for (const rel of requiredAssets) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `missing asset: ${rel}`);
  }
});

test('M5.1-6 恢复 GPU 硬件加速（60 FPS）+ WS_EX_TOOLWINDOW 防黑屏/防暂停、focusable:false、F9 可靠与全局按下态不提前解穿透', () => {
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

  // 1. 严禁禁用硬件加速（恢复 GPU 60 FPS，靠 WS_EX_TOOLWINDOW + focusable:false 避免 Edge/B 站黑屏与暂停）
  assert.doesNotMatch(
    mainJs,
    /app\.disableHardwareAcceleration\s*\(/,
    'main.js must NOT call app.disableHardwareAcceleration()'
  );
  assert.match(mainJs, /ensureMainWindowToolWindowStyle/);
  assert.match(mainJs, /WIN32_WS_EX_TOOLWINDOW/);

  // 2. 主窗口必须启用 focusable: false（Windows WS_EX_NOACTIVATE）并使用 showInactive()
  assert.match(mainJs, /focusable:\s*false/);
  assert.match(mainJs, /win\.showInactive\(\)/);
  assert.doesNotMatch(mainJs, /mainWindow\.focus\(/, 'mainWindow must NEVER be focused');
  assert.doesNotMatch(mainJs, /mainWindow\.show\(/, 'mainWindow must NEVER call show()');
  assert.doesNotMatch(mainJs, /mainWindow\.isFocused\(/, 'watchdog must not depend on mainWindow.isFocused()');

  // 3. createMainWindow 内 ready-to-show 与 second-instance 不重复调用 setAlwaysOnTop 引发 DWM 重排
  const readyBlock = mainJs.match(/win\.once\('ready-to-show',[\s\S]*?\}\);/);
  assert.ok(readyBlock);
  assert.doesNotMatch(readyBlock[0], /setAlwaysOnTop/, 'ready-to-show must not re-call setAlwaysOnTop');
  const secondInstBlock = mainJs.match(/app\.on\('second-instance',[\s\S]*?\}\);/);
  assert.ok(secondInstBlock);
  assert.doesNotMatch(secondInstBlock[0], /setAlwaysOnTop/, 'second-instance must not re-call setAlwaysOnTop');

  // 4. F9 全局快捷键独立于主窗口焦点
  assert.match(mainJs, /globalShortcut\.register\('F9'/);

  // 5. 全局按下态保护：长按触发瞬间手指未抬起，严禁提前释放 dragLock / pressLock；直到 pointerup / cancel 才解锁
  const bus = new EventBus();
  let nowMs = 1000;
  let longPressFn = null;
  const events = [];
  for (const ev of ['pet:long_press', 'pet:drag_start', 'pet:single_click']) {
    bus.on(ev, (p) => events.push({ ev, p }));
  }
  const ipcCalls = [];
  const passThrough = new PassThroughController({
    setIgnoreMouseEvents(ignore, options) {
      ipcCalls.push({ ignore, options });
    },
  });
  const router = new InputRouter({
    eventBus: bus,
    gestureConfig: SKILLS_FILE.gesture,
    getAnchor: () => ({ x: 400, y: 300 }),
    isHit: () => true,
    onDragLockChange: (locked) => passThrough.setDragLock(locked),
    now: () => nowMs,
    setTimer(fn, delay) {
      if (delay >= 500) longPressFn = fn;
      return 1;
    },
    clearTimer() {
      longPressFn = null;
    },
  });

  router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1 });
  passThrough.setPressLock(true);
  assert.equal(passThrough.isDragLocked(), true);
  assert.equal(passThrough.isPressLocked(), true);
  assert.equal(passThrough.getMode(), 'CAPTURE');

  nowMs += 500;
  longPressFn();

  // 长按触发后手指仍按着（例如 800ms 才松手），即使宠物已飞离鼠标，仍必须牢牢锁在 CAPTURE，严防 mouseup 漏进视频触发暂停
  assert.equal(events.length, 1);
  assert.equal(events[0].ev, 'pet:long_press');
  assert.equal(passThrough.isDragLocked(), true, 'long_press must keep dragLock until pointerup');
  assert.equal(passThrough.isLocked(), true);
  assert.equal(
    passThrough.evaluate({ x: 100, y: 100, inside: true }, { x: 400, y: 300, hitRadius: 44 }),
    'CAPTURE'
  );

  // 继续移动但仍按住左键：不触发拖拽、不提前解穿透
  router.handlePointerMove({ x: 520, y: 320, pointerId: 1, buttons: 1 });
  assert.equal(passThrough.getMode(), 'CAPTURE');
  assert.equal(events.length, 1);

  // 松手收到 pointerup 后：立即解锁并按光标位置恢复 THROUGH，绝不误触单击或拖拽
  router.handlePointerUp({ x: 520, y: 320, button: 0, pointerId: 1 });
  passThrough.setPressLock(false, { x: 100, y: 100, inside: true }, { x: 400, y: 300, hitRadius: 44 });
  assert.equal(events.length, 1);
  assert.equal(passThrough.isDragLocked(), false);
  assert.equal(passThrough.isPressLocked(), false);
  assert.equal(passThrough.getMode(), 'THROUGH');

  // 捡硬币/右键/刹停等非 InputRouter 场景的独立 pressLock：按下锁 CAPTURE，抬起立即释放
  passThrough.setPressLock(true);
  assert.equal(
    passThrough.evaluate({ x: 900, y: 900, inside: true }, []),
    'CAPTURE'
  );
  passThrough.setPressLock(false, { x: 900, y: 900, inside: true }, []);
  assert.equal(passThrough.getMode(), 'THROUGH');
});

test('M5.1-7 tears_enabled 热切：关闭仅拦截泪弹/水花/脚下渍并瞬时清屏，完整保留动作、音效、掉币与 HUD 显示', () => {
  const bus = new EventBus();
  const sfx = [];
  const coins = [];
  const configPatches = [];
  bus.on('audio:play', (p) => sfx.push(p.name));
  bus.on('config:change_request', (p) => configPatches.push(p.patch));

  const menu = new ContextMenu({ eventBus: bus });
  assert.equal(menu.dispatchAction('tears:set', false), true);
  assert.deepEqual(configPatches[0], { tears_enabled: false });

  let tearsEnabled = true;
  const pool = new BulletPool({ eventBus: bus, config: SKILLS_FILE.bullet_pool });
  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_FILE.skills,
    anm2Data: parseAnm2Xml(BOSS_XML),
    enableSkills: true,
    getAnchor: () => ({ x: 400, y: 300 }),
    onSpawnBullet: (spec) => {
      if (!tearsEnabled) return;
      pool.spawnBullet(spec);
    },
    onSpawnStain: (spec) => {
      if (!tearsEnabled) return;
      pool.spawnStain(spec);
    },
    onSpawnCoin: (spec) => coins.push(spec),
  });

  // 先在开启态大坐生成泪弹、水花与血泊
  bus.emit('pet:single_click', { x: 400, y: 300, timestamp: 1000 });
  for (let i = 0; i < 15; i += 1) sm.update(50, 1000 + i * 50);
  assert.ok(pool.getActiveBulletCount() > 0);
  assert.ok(pool.getActiveStainCount() > 0);
  pool.spawnSplash({ x: 400, y: 300, radius: 12 });
  assert.equal(pool.getActiveSplashCount(), 1);
  assert.equal(coins.length, 1);

  // 热切关闭 tears_enabled → 瞬时清屏全部泪弹/水花/血泊
  tearsEnabled = false;
  pool.clearTears();
  assert.equal(pool.getActiveBulletCount(), 0);
  assert.equal(pool.getActiveSplashCount(), 0);
  assert.equal(pool.getActiveStainCount(), 0);

  // 播完回 idle 后再大坐：动作、slam 音效、掉币全部保留，泪弹/水花/血泊为 0
  for (let i = 0; i < 20; i += 1) sm.update(50, 2000 + i * 50);
  assert.equal(sm.getState(), 'idle');
  const sfxBefore = sfx.length;
  const coinsBefore = coins.length;
  bus.emit('pet:single_click', { x: 400, y: 300, timestamp: 4000 });
  assert.equal(sm.getState(), 'slam');
  for (let i = 0; i < 16; i += 1) sm.update(50, 4000 + i * 50);
  assert.equal(pool.getActiveBulletCount(), 0);
  assert.equal(pool.getActiveStainCount(), 0);
  assert.ok(sfx.slice(sfxBefore).includes('slam'), 'slam SFX must still play when tears disabled');
  assert.equal(coins.length, coinsBefore + 1, 'coin drop must still trigger when tears disabled');

  // F9 HUD 显示 TEARS: ON / TEARS: OFF
  const texts = [];
  const ctx = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: '',
    fillRect() {},
    strokeRect() {},
    fillText(t) {
      texts.push(t);
    },
    beginPath() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    setLineDash() {},
    save() {},
    restore() {},
  };
  const hud = new DebugHud({ initialVisible: true });
  hud.render(ctx, { state: 'IDLE', passThroughMode: 'THROUGH', fps: 60, dpr: 1, tearsEnabled: false });
  assert.ok(texts.some((t) => t.includes('TEARS: OFF')));
  texts.length = 0;
  hud.render(ctx, { state: 'IDLE', passThroughMode: 'THROUGH', fps: 60, dpr: 1, tearsEnabled: true });
  assert.ok(texts.some((t) => t.includes('TEARS: ON')));
});

test('M5.1-8 IDLE 随机微表情：4 套皮肤 100% 映射真实有效帧且 0ms 被各类交互立即打断', () => {
  const bossAnm2 = parseAnm2Xml(BOSS_XML);
  const fruityAnm2 = parseAnm2Xml(FRUITY_XML);

  // 1. 验证 4 套皮肤全部微表情裁切严格落在各皮肤真实 PNG 尺寸内（0 越界）
  for (const skin of SKINS_FILE.skins) {
    const dims = readPngDimensions(path.join(ROOT, skin.sheet_path));
    const table = skin.anm2_type === 'familiar' ? IDLE_MICRO_EXPRESSIONS.familiar : IDLE_MICRO_EXPRESSIONS.boss;
    const exprIds = Object.keys(table);
    assert.ok(exprIds.length >= 4);

    for (const id of exprIds) {
      const sampled = sampleSkinFrameFromData(skin, bossAnm2, fruityAnm2, 'Idle', 4, {
        microExpression: { id, elapsedMs: 300, durationMs: 1200, flipX: true },
      });
      assert.ok(sampled, `${skin.id}:${id} must sample valid frame`);
      assert.equal(sampled.microExpressionId, id);
      assert.equal(sampled.width, skin.frame_size);
      assert.equal(sampled.height, skin.frame_size);
      assert.ok(sampled.xCrop >= 0 && sampled.xCrop + sampled.width <= dims.width, `${skin.id}:${id} xCrop OOB`);
      assert.ok(sampled.yCrop >= 0 && sampled.yCrop + sampled.height <= dims.height, `${skin.id}:${id} yCrop OOB`);
    }
  }

  // 2. 验证静置自主动作触发间隔严格落在 270000ms–330000ms（4.5–5.5 分钟），1 分钟/4.4 分钟不误触发，到期后触发且 0ms 被各类交互打断
  assert.equal(SKILLS_FILE.idle_actions.wait_min_ms, 270000);
  assert.equal(SKILLS_FILE.idle_actions.wait_max_ms, 330000);
  assert.equal(DEFAULT_IDLE_ACTIONS_CONFIG.wait_min_ms, 270000);
  assert.equal(DEFAULT_IDLE_ACTIONS_CONFIG.wait_max_ms, 330000);

  // 验证边界 rng=0 / rng=0.5 / rng=0.999 对应的预约倒计时严格位于 [270000, 330000]ms
  for (const sampleRng of [0, 0.5, 0.999]) {
    const bus = new EventBus();
    const smRange = new PetStateMachine({
      eventBus: bus,
      skillsConfig: SKILLS_FILE.skills,
      idleActionsConfig: SKILLS_FILE.idle_actions,
      anm2Data: bossAnm2,
      enableSkills: true,
      getAnchor: () => ({ x: 400, y: 300 }),
      rng: () => sampleRng,
    });
    const cd = smRange.getIdleActionCooldownMs();
    assert.ok(cd >= 270000 && cd <= 330000, `cooldown ${cd}ms must fall in [270000, 330000]`);
  }

  const interrupts = [
    ['pet:single_click', { x: 400, y: 300, timestamp: 300000 }],
    ['pet:double_click', { x: 400, y: 300, clickCount: 2, timestamp: 300000 }],
    ['pet:triple_click', { x: 400, y: 300, petX: 400, petY: 300, clickCount: 3, timestamp: 300000 }],
    ['pet:drag_start', { x: 400, y: 300, pointerId: 1, timestamp: 300000 }],
    ['pet:long_press', { x: 400, y: 300, durationMs: 500, timestamp: 300000 }],
    ['flute:collapse', { timestamp: 300000 }],
  ];

  for (const [evName, payload] of interrupts) {
    const bus = new EventBus();
    const sm = new PetStateMachine({
      eventBus: bus,
      skillsConfig: SKILLS_FILE.skills,
      idleActionsConfig: SKILLS_FILE.idle_actions,
      anm2Data: bossAnm2,
      enableSkills: true,
      getAnchor: () => ({ x: 400, y: 300 }),
      rng: () => 0.1, // 270000 + 0.1 * 60000 = 276000ms
    });

    // 推进 60000ms（1 分钟）：绝不提前触发静置动作
    for (let i = 0; i < 1200; i += 1) sm.update(50, 1000 + i * 50);
    assert.equal(sm.getMicroExpression(), null, '1 minute idle must NOT trigger autonomous idle action');

    // 再推进至 275000ms（尚未到达 276000ms）：仍不触发
    for (let i = 1200; i < 5500; i += 1) sm.update(50, 1000 + i * 50);
    assert.equal(sm.getMicroExpression(), null, '275s idle must NOT trigger 276s scheduled action');

    // 推进越过 276000ms：正常触发桌面自带静置动作，且不改变 idle 状态
    for (let i = 5500; i < 5530; i += 1) sm.update(50, 1000 + i * 50);
    assert.equal(sm.getState(), 'idle', 'micro-expression must not change pet state');
    assert.ok(sm.getMicroExpression(), `micro-expression should activate before ${evName}`);
    assert.ok(MICRO_EXPRESSION_IDS.includes(sm.getMicroExpression().id));

    // 0ms 打断，且静置倒计时自动重置回 [270000, 330000]ms
    bus.emit(evName, payload);
    assert.equal(sm.getMicroExpression(), null, `${evName} must interrupt micro-expression in 0ms`);
    const resetCd = sm.getIdleActionCooldownMs();
    assert.ok(resetCd >= 270000 && resetCd <= 330000, `cooldown after ${evName} must reset into [270000, 330000]`);
  }
});

test('M5.1-9 3-Agent 动态活跃采集服务（反重力/Codex/DeepSeek + 兜底 + 凭据隔离）与小羊皮纸自动避边穿透', async () => {
  const fixedNow = Date.parse('2026-12-26T10:00:00Z');
  assert.equal(formatResetCountdown('2026-12-26T14:30:00Z', fixedNow), '4h30m');
  assert.equal(formatResetCountdown('2026-12-27T20:00:00Z', fixedNow), '1d10h');
  assert.equal(formatResetCountdown(null, fixedNow), '');

  // 1. 反重力：按存活 PID + mtime 选最新 hub，POST 回环 RPC，Gemini 带倒计时、Claude/GPT 缺 resetTime 仅显示比例，CSRF 严禁外泄
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-agent-home-'));
  try {
    const daemonDir = path.join(tmpHome, '.gemini', 'antigravity', 'daemon');
    fs.mkdirSync(daemonDir, { recursive: true });
    const SECRET_CSRF = 'SUPER_SECRET_CSRF_TOKEN_DO_NOT_LEAK';
    fs.writeFileSync(
      path.join(daemonDir, 'hub_55555.json'),
      JSON.stringify({ pid: 4321, httpPort: 55555, csrfToken: SECRET_CSRF }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(daemonDir, 'hub_54444.json'),
      JSON.stringify({ pid: 9999, httpPort: 54444, csrfToken: 'DEAD_PID_TOKEN' }),
      'utf8'
    );

    // Codex：同时支持 .jsonl.zst 与 .jsonl 尾部 rate_limits
    const codexSessDir = path.join(tmpHome, '.codex', 'sessions', '2026', '12', '26');
    fs.mkdirSync(codexSessDir, { recursive: true });
    const codexLine = JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          primary: { used_percent: 25, window_minutes: 300, resets_at: '2026-12-26T13:00:00Z' },
          secondary: { used_percent: 40, window_minutes: 10080, resets_at: '2026-12-29T10:00:00Z' },
        },
      },
    });
    const zstBuf = zlib.zstdCompressSync(Buffer.from(`${codexLine}\n`, 'utf8'));
    fs.writeFileSync(path.join(codexSessDir, 'rollout-2026-12-26.jsonl.zst'), zstBuf);

    let capturedCsrfHeader = '';
    const requestedPorts = [];
    const mockHttp = async (req) => {
      requestedPorts.push(`${req.hostname}:${req.port}${req.path}`);
      if (req.hostname === '127.0.0.1' && req.port === 55555) {
        capturedCsrfHeader = req.headers['x-codeium-csrf-token'];
        return {
          statusCode: 200,
          body: JSON.stringify({
            response: {
              groups: [
                {
                  displayName: 'Gemini Models',
                  buckets: [
                    { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.72, resetTime: '2026-12-27T20:00:00Z' },
                    { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.95, resetTime: '2026-12-26T14:30:00Z' },
                  ],
                },
                {
                  displayName: 'Claude and GPT models',
                  buckets: [
                    { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1 },
                    { bucketId: '3p-5h', window: '5h', remainingFraction: 0.88 },
                  ],
                },
              ],
            },
          }),
        };
      }
      throw new Error('ECONNREFUSED');
    };

    const dshCachePath = path.join(tmpHome, 'dsh_quota_cache.json');
    const svcAll = new AgentQuotaService({
      homedir: tmpHome,
      dshCachePath,
      now: () => fixedNow,
      isPidAlive: (pid) => pid === 4321,
      listProcessNames: async () => ({
        names: new Set(['language_server_windows_x64.exe', 'deepseek harness.exe']),
        pidsByName: new Map([['language_server_windows_x64.exe', new Set([4321])]]),
      }),
      httpRequest: mockHttp,
    });

    // 通过本地脱敏推送写入 DSH 余额（附带恶意/敏感字段必须被严格丢弃）
    const ingestRes = svcAll.ingestDshPush(
      {
        schema: 1,
        ts: fixedNow,
        status: 'ready',
        wallets: [{ currency: 'CNY', balance: '18.50' }],
        bonusWallets: [{ currency: 'CNY', balance: '2.00' }],
        cookie: 'dsh-desktop-session=SECRET_SHOULD_DROP',
        token: 'SECRET_TOKEN',
        uid: 'user-12345',
      },
      fixedNow
    );
    assert.equal(ingestRes.ok, true);
    assert.equal(ingestRes.statusCode, 200);
    const savedSnapshotText = fs.readFileSync(dshCachePath, 'utf8');
    assert.equal(savedSnapshotText.includes('SECRET_SHOULD_DROP'), false);
    assert.equal(savedSnapshotText.includes('SECRET_TOKEN'), false);
    assert.equal(savedSnapshotText.includes('user-12345'), false);

    const snap3 = await svcAll.getActiveAgents({ force: true });
    assert.equal(capturedCsrfHeader, SECRET_CSRF);
    assert.equal(
      requestedPorts.some((u) => u.includes(':3080') || u.includes('api.deepseek.com')),
      false,
      'AgentQuotaService must NEVER blindly probe port 3080 or direct DSH HTTP'
    );
    assert.equal(JSON.stringify(snap3).includes(SECRET_CSRF), false, 'CSRF token must NEVER leak into snapshot');
    assert.deepEqual(
      snap3.agents.map((a) => a.id),
      ['antigravity', 'codex', 'deepseek']
    );

    const agy = snap3.agents[0];
    assert.deepEqual(agy.lines, [
      { label: 'Gemini 5h', pct: 95, valueText: '95%', resetText: '4h30m' },
      { label: 'Gemini 周', pct: 72, valueText: '72%', resetText: '1d10h' },
      { label: 'Claude/GPT 5h', pct: 88, valueText: '88%', resetText: '' },
      { label: 'Claude/GPT 周', pct: 100, valueText: '100%', resetText: '' },
    ]);

    const codex = snap3.agents[1];
    assert.deepEqual(codex.lines, [
      { label: '5h', pct: 75, valueText: '75%', resetText: '3h' },
      { label: '周', pct: 60, valueText: '60%', resetText: '3d' },
    ]);

    const ds = snap3.agents[2];
    assert.equal(ds.name, 'DeepSeek Harness');
    assert.deepEqual(ds.lines, [{ label: '当前余额', pct: null, valueText: 'CNY 18.50 (+2.00)', resetText: '' }]);
    assert.equal(JSON.stringify(ds).includes('今日消耗'), false, 'DeepSeek must not fabricate daily usage');

    // 2. 动态活跃裁剪：仅 1 个活跃时数组长度严格为 1，绝不输出“未运行”占位行；全部离线时返回空数组 []
    const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-agent-empty-'));
    try {
      const svcEmpty = new AgentQuotaService({
        homedir: emptyHome,
        now: () => fixedNow,
        isPidAlive: () => false,
        listProcessNames: async () => ({ names: new Set(), pidsByName: new Map() }),
        httpRequest: async () => {
          throw new Error('ECONNREFUSED');
        },
      });
      const snap0 = await svcEmpty.getActiveAgents({ force: true });
      assert.deepEqual(snap0.agents, []);
      assert.equal(JSON.stringify(snap0).includes('未运行'), false);

      // JSON 兜底口：仅白名单对象进入，非白名单对象被过滤
      const fbPath = path.join(emptyHome, '.baby_plum_agent_quota.json');
      fs.writeFileSync(
        fbPath,
        JSON.stringify({
          agents: [
            { id: 'deepseek', balance: 9.9, currency: 'USD' },
            { id: 'rogue_agent', name: 'Bad', lines: [{ label: 'x', valueText: '1' }] },
          ],
        }),
        'utf8'
      );
      const snapFb = await svcEmpty.getActiveAgents({ force: true });
      assert.deepEqual(
        snapFb.agents.map((a) => a.id),
        ['deepseek']
      );
      assert.equal(snapFb.agents[0].lines[0].valueText, 'USD 9.90');
    } finally {
      fs.rmSync(emptyHome, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  // 3. 小羊皮纸纯几何自动避让屏幕四边与任务栏（workArea）
  const workArea = { x: 0, y: 0, width: 1280, height: 680 };
  const viewport = { width: 1280, height: 720 };
  const nearRightBottom = computeParchmentRect({ x: 1200, y: 640, hitRadius: 44 }, 258, 160, viewport, workArea);
  assert.ok(nearRightBottom.x + nearRightBottom.width <= workArea.width - 12);
  assert.ok(nearRightBottom.x < 1200 - 44, 'parchment near right edge must flip to left of pet');
  assert.ok(nearRightBottom.y + nearRightBottom.height <= workArea.height - 12, 'parchment must avoid taskbar');

  // 解析函数边界防御
  assert.equal(parseAntigravityQuotaResponse(null), null);
  assert.equal(extractCodexRateLimitsFromText('invalid json\n{}'), null);
  assert.equal(parseDeepSeekBalancePayload({}), null);
});

test('M5.1-10 小羊皮纸容错/不阻塞交互、单帧异常不杀 rAF 主循环、纯只读外部点击关闭链路', () => {
  // 1. 单帧渲染异常隔离：单帧抛错只记日志，后续帧继续执行，绝不杀死 rAF 循环
  const caughtErrors = [];
  let executedFrames = 0;
  const runSafe = createSafeFrameRunner(
    (frameIdx) => {
      executedFrames += 1;
      if (frameIdx === 2) {
        throw new Error('simulated single-frame draw error');
      }
    },
    (err) => caughtErrors.push(err.message)
  );
  assert.equal(runSafe(1), true);
  assert.equal(runSafe(2), false);
  assert.equal(runSafe(3), true);
  assert.equal(executedFrames, 3);
  assert.deepEqual(caughtErrors, ['simulated single-frame draw error']);

  // 2. Renderer 小羊皮纸防御：破损/未就绪贴图与脏 agent/line 数据零抛错，且 save/restore 严格配对
  let saveDepth = 0;
  const mockCtx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    fill() {},
    stroke() {},
    save() {
      saveDepth += 1;
    },
    restore() {
      saveDepth -= 1;
    },
    translate() {},
    scale() {},
    rotate() {},
    drawImage() {
      throw new Error('broken image must not be drawn');
    },
  };
  const renderer = new Renderer(
    { width: 0, height: 0, style: {}, getContext: () => mockCtx },
    { logicalWidth: 1280, logicalHeight: 720, dpr: 1 }
  );
  assert.doesNotThrow(() => {
    renderer.render({
      assets: {
        uiPromptRebirthImage: { complete: true, naturalWidth: 0, naturalHeight: 0 },
        uiCharacterMenuBgImage: { complete: false, naturalWidth: 0, naturalHeight: 0 },
      },
      viewport: { width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 680 },
      pet: { x: 400, y: 300, scale: 2, hitRadius: 44, visible: true },
      parchment: {
        visible: true,
        loading: false,
        agents: [
          null,
          { id: 'agy', name: '反重力', lines: [null, { label: 'Gemini 5h', pct: 80, valueText: '80%', resetText: '2h' }] },
        ],
      },
      fx: { bullets: [], splashes: [], stains: [], smokes: [] },
    });
  });
  assert.equal(saveDepth, 0, 'ctx.save/restore must stay balanced even with broken parchment assets');

  // 3. 静态与协议核验：main.js 外部点击关闭走纯只读 GetAsyncKeyState，绝不为了捕获外部点击改成 setIgnoreMouseEvents(false)
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const preloadJs = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

  assert.match(mainJs, /GetAsyncKeyState/);
  assert.match(mainJs, /baby-plum:parchment-state/);
  assert.match(mainJs, /baby-plum:parchment-close/);
  assert.match(mainJs, /stopParchmentOutsideClickMonitor/);
  const parchmentMonitorBlock = mainJs.match(/function startParchmentOutsideClickMonitor[\s\S]*?PARCHMENT_POLL_INTERVAL_MS\);/);
  assert.ok(parchmentMonitorBlock, 'main.js must define startParchmentOutsideClickMonitor');
  assert.doesNotMatch(
    parchmentMonitorBlock[0],
    /setIgnoreMouseEvents/,
    'parchment outside-click monitor must NEVER toggle setIgnoreMouseEvents'
  );

  assert.match(preloadJs, /syncParchmentState\(/);
  assert.match(preloadJs, /onParchmentClose\(/);
  assert.match(appJs, /bridge\.onParchmentClose/);
  assert.match(appJs, /bridge\.syncParchmentState/);
  assert.match(appJs, /createSafeFrameRunner/);
});

test('M5.2-1 coin_drop_enabled 关闭自动入账、热切清屏零吞币防重入账与 F9 HUD COINS: DROP / AUTO', () => {
  const bus = new EventBus();
  const sfxPlayed = [];
  const configPatches = [];
  bus.on('audio:play', (p) => sfxPlayed.push(p.name));
  bus.on('config:change_request', (p) => configPatches.push(p.patch));

  const menu = new ContextMenu({ eventBus: bus });
  assert.equal(menu.dispatchAction('coin-drop:set', false), true);
  assert.deepEqual(configPatches[0], { coin_drop_enabled: false });
  assert.equal(menu.dispatchAction('volume:set', 7), true);
  assert.deepEqual(configPatches[1], { sfx_volume: 7 });

  const pool = new CoinPool({
    eventBus: bus,
    config: SKILLS_FILE.coins,
    random: () => 0.01, // 命中 dime (10c)
  });
  const workArea = { x: 0, y: 0, width: 1280, height: 680 };
  const viewport = { width: 1280, height: 720 };

  // 1. 开启态在桌面生成 1 penny + 1 nickel + 1 dime + 1 枚正在播放 collect 动画的已拾取硬币
  pool.spawnCoin({ originX: 400, originY: 300, targetX: 430, targetY: 300, kind: 'penny', workArea, viewport });
  pool.spawnCoin({ originX: 400, originY: 300, targetX: 460, targetY: 300, kind: 'nickel', workArea, viewport });
  pool.spawnCoin({ originX: 400, originY: 300, targetX: 490, targetY: 300, kind: 'dime', workArea, viewport });
  pool.spawnCoin({ originX: 400, originY: 300, targetX: 520, targetY: 300, kind: 'dime', workArea, viewport });
  for (let i = 0; i < 24; i += 1) pool.update(50);

  // 先手动拾取第 4 枚（dime），使其进入 collect 动画态
  const alreadyPicked = pool.collectCoinAt(520, 296, 2000);
  assert.ok(alreadyPicked && alreadyPicked.kind === 'dime');
  assert.equal(pool.getActiveCoinCount(), 4);

  // 2. 热切关闭 coin_drop_enabled：drainUncollectedCoins 仅折算未拾取的 3 枚（1+5+10=16¢），跳过已 collect 的防重复入账，且立刻清屏
  const sfxBeforeDrain = sfxPlayed.length;
  const drained = pool.drainUncollectedCoins();
  assert.equal(drained.count, 3);
  assert.equal(drained.totalValue, 16);
  assert.deepEqual(drained.byKind, { penny: 1, nickel: 1, dime: 1 });
  assert.equal(pool.getActiveCoinCount(), 0);
  assert.equal(pool.getHitTargets().length, 0);
  assert.equal(sfxPlayed.length, sfxBeforeDrain, 'drainUncollectedCoins must not play drop/pickup SFX');

  // 3. 关闭态自动入账：resolveCoinSpec 产出面额，不生成桌面实体、不播 penny_drop 音效、不生成飘字
  let walletCoins = 0;
  let coinDropEnabled = false;
  const earnCalls = [];
  const sfxBeforeAuto = sfxPlayed.length;
  const handleSpawnCoin = (spec) => {
    if (!coinDropEnabled) {
      const resolved = pool.resolveCoinSpec(spec);
      earnCalls.push(resolved);
      walletCoins += resolved.value;
      return;
    }
    pool.spawnCoin(Object.assign({}, spec, { workArea, viewport }));
  };
  handleSpawnCoin({ originX: 400, originY: 300, kind: 'penny', source: 'slam' });
  handleSpawnCoin({ originX: 400, originY: 300, kind: 'nickel', source: 'spin' });
  handleSpawnCoin({ originX: 400, originY: 300, allowHighTier: true, luck: 0, source: 'bounce' }); // random=0.01 -> dime
  assert.equal(walletCoins, 16);
  assert.deepEqual(
    earnCalls.map((c) => [c.kind, c.value]),
    [
      ['penny', 1],
      ['nickel', 5],
      ['dime', 10],
    ]
  );
  assert.equal(pool.getActiveCoinCount(), 0);
  assert.equal(pool.getFloatSlots().filter((f) => f.active).length, 0);
  assert.equal(sfxPlayed.length, sfxBeforeAuto, 'auto-credit must NOT play penny_drop SFX');

  // 4. F9 调试 HUD 显示 DROPS: ON / DROPS: OFF（方案 B 桌面掉落总开关）
  const texts = [];
  const mockCtx = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: '',
    fillRect() {},
    strokeRect() {},
    fillText(t) {
      texts.push(t);
    },
    beginPath() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    setLineDash() {},
    save() {},
    restore() {},
  };
  const hud = new DebugHud({ initialVisible: true });
  hud.render(mockCtx, { state: 'IDLE', passThroughMode: 'THROUGH', fps: 60, dpr: 1, coinDropEnabled: true });
  assert.ok(texts.includes('DROPS: ON'), `expected DROPS: ON in ${JSON.stringify(texts)}`);
  texts.length = 0;
  hud.render(mockCtx, { state: 'IDLE', passThroughMode: 'THROUGH', fps: 60, dpr: 1, coinDropEnabled: false });
  assert.ok(texts.includes('DROPS: OFF'), `expected DROPS: OFF in ${JSON.stringify(texts)}`);
});

test('M5.2-2 DeepSeek Harness 本地 127.0.0.1 回环推送服务：白名单校验、400 拒绝防污染、16KB 限流与羊皮纸动态显隐', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-dsh-loopback-'));
  const cachePath = path.join(tmpDir, 'dsh_quota_cache.json');
  let nowMs = 1790000000000;
  let dshAlive = false;

  const svc = new AgentQuotaService({
    homedir: tmpDir,
    dshCachePath: cachePath,
    now: () => nowMs,
    isPidAlive: () => false,
    listProcessNames: async () => ({
      names: dshAlive ? new Set(['deepseek harness.exe']) : new Set(),
      pidsByName: new Map(),
    }),
    httpRequest: async () => {
      throw new Error('should not make outbound http requests');
    },
  });

  const server = createDshLoopbackServer({ quotaService: svc });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const postJson = (reqPath, rawBody, method = 'POST') =>
    new Promise((resolve, reject) => {
      const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': bodyBuf.length,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
        }
      );
      req.on('error', reject);
      if (method === 'POST') req.write(bodyBuf);
      req.end();
    });

  try {
    // 1. 合法推送（含敏感多余字段）-> HTTP 200，脱敏落盘，羊皮纸在 5 分钟内无需进程存活即可显示
    const validRes = await postJson(
      DSH_PUSH_PATH,
      JSON.stringify({
        schema: 1,
        ts: nowMs,
        status: 'ready',
        wallets: [
          { currency: 'CNY', balance: '12.34' },
          { currency: 'USD', balance: '5.00' },
        ],
        bonusWallets: [{ currency: 'CNY', balance: '0.00' }],
        cookie: 'dsh-desktop-session=TOP_SECRET',
        token: 'Bearer_SECRET',
        uid: 'uid_secret_999',
      })
    );
    assert.equal(validRes.statusCode, 200);
    assert.equal(fs.existsSync(cachePath), true);
    const cacheText = fs.readFileSync(cachePath, 'utf8');
    assert.equal(cacheText.includes('TOP_SECRET'), false);
    assert.equal(cacheText.includes('Bearer_SECRET'), false);
    assert.equal(cacheText.includes('uid_secret_999'), false);

    const snapFresh = await svc.getActiveAgents({ force: true });
    assert.deepEqual(
      snapFresh.agents.map((a) => a.id),
      ['deepseek']
    );
    assert.deepEqual(snapFresh.agents[0].lines, [
      { label: '当前余额', pct: null, valueText: 'CNY 12.34', resetText: '' },
      { label: '当前余额', pct: null, valueText: 'USD 5.00', resetText: '' },
    ]);

    // 2. 非法 JSON / 缺必填字段 / 非数字余额 / 错误 schema / 超 16KB -> 全部返回 HTTP 400 且不污染既有状态与快照
    const badPayloads = [
      '{not-json',
      JSON.stringify({ schema: 2, ts: nowMs, status: 'ready', wallets: [{ currency: 'CNY', balance: '1.00' }] }),
      JSON.stringify({ schema: 1, status: 'ready', wallets: [{ currency: 'CNY', balance: '1.00' }] }),
      JSON.stringify({ schema: 1, ts: nowMs, status: 'ready' }),
      JSON.stringify({ schema: 1, ts: nowMs, status: 'ready', wallets: [{ currency: 'CNY', balance: 'abc' }] }),
      JSON.stringify({ schema: 1, ts: nowMs, status: 'ready', wallets: [{ currency: 'CNY', balance: '-1.00' }] }),
      JSON.stringify({ schema: 1, ts: nowMs, status: 'ready', wallets: [{ currency: 'CNY', balance: 12.34 }] }),
      JSON.stringify({ schema: 1, ts: nowMs, status: 'ready', wallets: [{ currency: 'CNY', balance: '1.00' }], pad: 'x'.repeat(DSH_MAX_BODY_BYTES + 100) }),
    ];
    for (const bad of badPayloads) {
      const r = await postJson(DSH_PUSH_PATH, bad);
      assert.equal(r.statusCode, 400, `expected 400 for payload length=${bad.length}`);
    }
    assert.equal((await postJson('/api/v1/other', '{}')).statusCode, 404);
    assert.equal((await postJson(DSH_PUSH_PATH, '', 'GET')).statusCode, 405);

    // 校验状态与快照未被 400 请求污染
    const snapAfterBad = await svc.getActiveAgents({ force: true });
    assert.equal(snapAfterBad.agents.length, 1);
    assert.equal(snapAfterBad.agents[0].lines[0].valueText, 'CNY 12.34');

    // 3. 超过 5 分钟且 DeepSeek Harness.exe 未运行 -> 不渲染 DeepSeek 栏，绝无“未运行”占位
    nowMs += DSH_RECENT_WINDOW_MS + 1000;
    dshAlive = false;
    const snapStaleOffline = await svc.getActiveAgents({ force: true });
    assert.deepEqual(snapStaleOffline.agents, []);
    assert.equal(JSON.stringify(snapStaleOffline).includes('未运行'), false);

    // 4. 超过 5 分钟但 DeepSeek Harness.exe 存活 -> 从新实例（冷启动仅靠磁盘快照兜底）仍正常渲染余额
    dshAlive = true;
    const coldRestartSvc = new AgentQuotaService({
      homedir: tmpDir,
      dshCachePath: cachePath,
      now: () => nowMs,
      isPidAlive: () => false,
      listProcessNames: async () => ({
        names: new Set(['deepseek harness.exe']),
        pidsByName: new Map(),
      }),
    });
    const snapFromDiskFallback = await coldRestartSvc.getActiveAgents({ force: true });
    assert.deepEqual(
      snapFromDiskFallback.agents.map((a) => a.id),
      ['deepseek']
    );
    assert.equal(snapFromDiskFallback.agents[0].lines[0].valueText, 'CNY 12.34');

    // 5. status 非 ready（例如 unavailable）即使进程存活也不渲染
    const nonReadyRes = await postJson(
      DSH_PUSH_PATH,
      JSON.stringify({ schema: 1, ts: nowMs, status: 'unavailable', wallets: [], bonusWallets: [] })
    );
    assert.equal(nonReadyRes.statusCode, 200);
    const snapNonReady = await svc.getActiveAgents({ force: true });
    assert.deepEqual(snapNonReady.agents, []);

    // 6. 静态安全核查：agent_quota.js 不含盲猜 DSH 端口或直连 DSH HTTP/凭据文件；main.js 仅绑定 127.0.0.1 且退出关闭 server
    const quotaSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'agent_quota.js'), 'utf8');
    assert.equal(quotaSrc.includes('3080'), false, 'agent_quota.js must not hardcode port 3080');
    assert.equal(quotaSrc.includes('/api/account/balance'), false);
    assert.equal(quotaSrc.includes('api.deepseek.com'), false);
    assert.equal(quotaSrc.includes('.credentials.yaml'), false);

    const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert.match(mainSrc, /server\.listen\(port,\s*'127\.0\.0\.1'\)/);
    assert.match(mainSrc, /stopDshLoopbackServer\(\)/);
    assert.equal(validateAndSanitizeDshPushPayload(null), null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M5.2-3 原版硬币/钥匙上限(99/999)与补零格式化规则：getCoinCap / formatPickupCount / total_coins_earned 不截断', () => {
  // 1. getCoinCap 常规 99 与深口袋 999
  assert.equal(economyCore.getCoinCap(null), 99);
  assert.equal(economyCore.getCoinCap({}), 99);
  assert.equal(economyCore.getCoinCap({ has_deep_pockets: false }), 99);
  assert.equal(economyCore.getCoinCap({ has_deep_pockets: true }), 999);

  // 2. formatPickupCount 全边界：常规 99 (2 位补零)
  assert.equal(economyCore.formatPickupCount(0, 99), '00');
  assert.equal(economyCore.formatPickupCount(5, 99), '05');
  assert.equal(economyCore.formatPickupCount(66, 99), '66');
  assert.equal(economyCore.formatPickupCount(99, 99), '99');
  assert.equal(economyCore.formatPickupCount(150, 99), '99');
  assert.equal(economyCore.formatPickupCount(-3, 99), '00');

  // 3. formatPickupCount 全边界：深口袋 999 (3 位补零)
  assert.equal(economyCore.formatPickupCount(0, 999), '000');
  assert.equal(economyCore.formatPickupCount(5, 999), '005');
  assert.equal(economyCore.formatPickupCount(66, 999), '066');
  assert.equal(economyCore.formatPickupCount(640, 999), '640');
  assert.equal(economyCore.formatPickupCount(999, 999), '999');
  assert.equal(economyCore.formatPickupCount(1234, 999), '999');

  // 4. 存档归一化：无深口袋旧存档超过 99 的硬币按 99 封顶，total_coins_earned 保留历史累计不截断；钥匙封顶 99
  const cappedLegacy = economyCore.sanitizeEconomyState({
    coins: 185,
    keys: 120,
    has_deep_pockets: false,
    total_coins_earned: 185,
  });
  assert.equal(cappedLegacy.coins, 99);
  assert.equal(cappedLegacy.keys, 99);
  assert.equal(cappedLegacy.has_deep_pockets, false);
  assert.equal(cappedLegacy.total_coins_earned, 185);

  // 5. 加币封顶 99 且 total_coins_earned 持续累加不截断
  const nearCap = economyCore.sanitizeEconomyState({ coins: 95, total_coins_earned: 95, has_deep_pockets: false });
  const addRes = economyCore.addCoins(nearCap, 10);
  assert.equal(addRes.ok, true);
  assert.equal(addRes.economy.coins, 99);
  assert.equal(addRes.economy.total_coins_earned, 105);

  // 深口袋开启时允许突破 99 并在 999 封顶，total_coins_earned 依然不截断
  const deepPocketState = economyCore.sanitizeEconomyState({
    coins: 995,
    total_coins_earned: 995,
    has_deep_pockets: true,
  });
  assert.equal(deepPocketState.coins, 995);
  const addDeepRes = economyCore.addCoins(deepPocketState, 20);
  assert.equal(addDeepRes.ok, true);
  assert.equal(addDeepRes.economy.coins, 999);
  assert.equal(addDeepRes.economy.total_coins_earned, 1015);

  // 6. addKeys 严格封顶 99，且 buildEconomyView 透传 keys / has_deep_pockets / coinCap / keyCap
  const k1 = economyCore.addKeys(nearCap, 5);
  assert.equal(k1.ok, true);
  assert.equal(k1.economy.keys, 5);
  const k2 = economyCore.addKeys(k1.economy, 200);
  assert.equal(k2.ok, true);
  assert.equal(k2.economy.keys, 99);
  assert.equal(economyCore.addKeys(k2.economy, -1).ok, false);

  const view = economyCore.buildEconomyView(addDeepRes.economy);
  assert.equal(view.has_deep_pockets, true);
  assert.equal(view.coinCap, 999);
  assert.equal(view.keyCap, 99);
  assert.equal(view.keys, 0);
});

test('M5.2-4 喂食开心闭环：从桌面静置动作池随机抽取不同动作展示+重置5分钟静置计时+糖梅笛音效(静音不发声)+零额外掉币产泪+全状态安全守卫', () => {
  const bossAnm2 = parseAnm2Xml(BOSS_XML);
  const fruityAnm2 = parseAnm2Xml(FRUITY_XML);
  assert.equal(HAPPY_ANIM_CONFIG.animName, 'Idle');
  assert.deepEqual([...HAPPY_ANIM_CONFIG.pool], [...IDLE_ACTION_POOL_IDS]);
  assert.equal(HAPPY_ANIM_CONFIG.sfxName, 'flute');

  const bus = new EventBus();
  const playedSfx = [];
  const audioPlayCalls = [];
  const spawnedBullets = [];
  const spawnedStains = [];
  const spawnedCoins = [];
  const audioMgr = new AudioManager({
    muted: false,
    sfxVolume: 3,
    audioContextFactory: () => null,
    audioFactory: (src) => ({
      src,
      volume: 1,
      paused: true,
      currentTime: 0,
      play() {
        audioPlayCalls.push({ src, volume: this.volume });
        return Promise.resolve();
      },
      pause() {
        this.paused = true;
      },
    }),
  });
  audioMgr.register('flute', 'flute.wav');

  bus.on('audio:play', (p) => {
    playedSfx.push(p.name);
    audioMgr.play(p.name);
  });

  const transitions = [];
  bus.on('pet:state_change', (p) => transitions.push(`${p.from}->${p.to}`));

  // 注入确定性 rng 序列，覆盖多次喂食抽中桌面自带池中不同动作
  let rngCursor = 0;
  const rngSeq = [0.5, 0.05, 0.1, 0.4, 0.25, 0.8, 0.65, 0.15, 0.9, 0.35, 0.55, 0.2];
  const deterministicRng = () => {
    const val = rngSeq[rngCursor % rngSeq.length];
    rngCursor += 1;
    return val;
  };

  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_FILE.skills,
    idleActionsConfig: SKILLS_FILE.idle_actions,
    anm2Data: bossAnm2,
    enableSkills: true,
    getAnchor: () => ({ x: 400, y: 300 }),
    onSpawnBullet: (spec) => spawnedBullets.push(spec),
    onSpawnStain: (spec) => spawnedStains.push(spec),
    onSpawnCoin: (spec) => spawnedCoins.push(spec),
    rng: deterministicRng,
  });

  // 1. 先推进 260 秒使静置计时接近到期，再连续喂食 5 次：
  //    每次必须抽中桌面自带动作池中的有效动作、连续两次绝不重复、播糖梅笛音效、零掉币/零产泪、展示完平滑回 idle 且重置 5 分钟静置计时
  for (let i = 0; i < 5200; i += 1) sm.update(50, 1000 + i * 50);
  const cdBeforeFeed = sm.getIdleActionCooldownMs();
  assert.ok(cdBeforeFeed < 75000, `expected reduced cooldown before feed, got ${cdBeforeFeed}`);

  const ecoBefore = economyCore.sanitizeEconomyState({ coins: 40 });
  const feedOk = economyCore.applyCareSupply(ecoBefore, 'heart_candy', Date.now(), SKILLS_FILE.economy);
  assert.equal(feedOk.ok, true);
  assert.equal(feedOk.economy.coins, 35);

  const pickedActions = [];
  let nowTs = 270000;
  for (let round = 0; round < 5; round += 1) {
    const sfxCountBefore = playedSfx.length;
    bus.emit('pet:feed_happy', { supplyId: 'heart_candy', timestamp: nowTs });

    assert.equal(sm.getState(), 'happy');
    assert.equal(sm.getStateLabel(), 'HAPPY');
    const happyInfo = sm.getHappyInfo();
    assert.ok(happyInfo && MICRO_EXPRESSION_IDS.includes(happyInfo.actionId), 'must pick action from real desktop idle pool');
    if (pickedActions.length > 0) {
      assert.notEqual(
        happyInfo.actionId,
        pickedActions[pickedActions.length - 1],
        'consecutive feeds must avoid repeating identical action'
      );
    }
    pickedActions.push(happyInfo.actionId);

    // 验证抽中的动作在全部 4 套皮肤中都能采样出有效画面帧
    const animDuring = sm.getAnimationState();
    assert.equal(animDuring.name, 'Idle');
    assert.ok(animDuring.microExpression && animDuring.microExpression.id === happyInfo.actionId);
    for (const skin of SKINS_FILE.skins) {
      const sampled = sampleSkinFrameFromData(skin, bossAnm2, fruityAnm2, animDuring.name, animDuring.tick, {
        microExpression: animDuring.microExpression,
      });
      assert.ok(sampled && sampled.microExpressionId === happyInfo.actionId, `${skin.id} must render ${happyInfo.actionId}`);
    }

    assert.equal(playedSfx.length, sfxCountBefore + 1);
    assert.equal(playedSfx[playedSfx.length - 1], 'flute');

    // 推进全过程直至自动平滑回 idle
    for (let step = 1; step <= 30; step += 1) {
      nowTs += 50;
      sm.update(50, nowTs);
    }
    assert.equal(sm.getState(), 'idle');
    assert.equal(sm.getHappyInfo(), null);
    assert.equal(sm.getMicroExpression(), null);
    assert.equal(sm.getAnimationState().extraLiftPx, 0);
    assert.deepEqual(transitions.slice(-2), ['idle->happy', 'happy->idle']);

    // 展示结束后静置倒计时必须重新落回 [270000, 330000]ms（防止刚喂完立刻撞上静置计时）
    const resetCd = sm.getIdleActionCooldownMs();
    assert.ok(resetCd >= 270000 && resetCd <= 330000, `idle cooldown must reset after feed, got ${resetCd}`);
  }

  assert.ok(new Set(pickedActions).size >= 3, `expected >=3 distinct desktop actions across 5 feeds, got ${pickedActions.join(',')}`);
  assert.equal(audioPlayCalls.length, 5);
  assert.ok(audioPlayCalls.every((c) => c.volume > 0), 'flute must play with loudness gain when unmuted');
  assert.equal(spawnedBullets.length, 0, 'feed showcase must NOT emit tears');
  assert.equal(spawnedStains.length, 0, 'feed showcase must NOT emit stains');
  assert.equal(spawnedCoins.length, 0, 'feed showcase must NOT drop extra coins');

  // 2. 常数 rng=0 下连续投喂 4 次同样严禁连续重复
  const constBus = new EventBus();
  const constSm = new PetStateMachine({
    eventBus: constBus,
    skillsConfig: SKILLS_FILE.skills,
    idleActionsConfig: SKILLS_FILE.idle_actions,
    anm2Data: bossAnm2,
    enableSkills: true,
    rng: () => 0,
  });
  let prevConstAction = null;
  for (let i = 0; i < 4; i += 1) {
    constBus.emit('pet:feed_happy', { supplyId: 'soul_soda', timestamp: 1000 + i * 2000 });
    const curAction = constSm.getHappyInfo().actionId;
    if (prevConstAction !== null) {
      assert.notEqual(curAction, prevConstAction, 'even with constant rng, consecutive feed actions must differ');
    }
    prevConstAction = curAction;
  }
  for (let i = 0; i < 30; i += 1) constSm.update(50, 10000 + i * 50);
  assert.equal(constSm.getState(), 'idle');

  // 3. 静音状态下投喂成功：依然播随机桌面动作，但 AudioManager 静默不发声（sfxVolume=0 同理）
  audioMgr.setMuted(true);
  const callsBeforeMute = audioPlayCalls.length;
  bus.emit('pet:feed_happy', { supplyId: 'soul_soda', timestamp: nowTs + 100 });
  assert.equal(sm.getState(), 'happy');
  assert.ok(sm.getHappyInfo() && MICRO_EXPRESSION_IDS.includes(sm.getHappyInfo().actionId));
  assert.equal(audioPlayCalls.length, callsBeforeMute, 'muted audio must NOT emit flute sound');
  for (let step = 1; step <= 30; step += 1) sm.update(50, nowTs + 100 + step * 50);
  assert.equal(sm.getState(), 'idle');

  audioMgr.setMuted(false);
  audioMgr.setVolume(0);
  bus.emit('pet:feed_happy', { supplyId: 'heart_candy', timestamp: nowTs + 3000 });
  assert.equal(sm.getState(), 'happy');
  assert.equal(audioPlayCalls.length, callsBeforeMute, 'sfx_volume=0 must NOT emit flute sound');

  // 4. 喂食展示期间随时允许玩家交互打断（单击大坐 / 拖拽），零死锁
  bus.emit('pet:single_click', { x: 400, y: 300, timestamp: nowTs + 3100 });
  assert.equal(sm.getState(), 'slam');
  assert.equal(sm.getHappyInfo(), null);
  for (let step = 1; step <= 35; step += 1) sm.update(50, nowTs + 3100 + step * 50);
  assert.equal(sm.getState(), 'idle');

  bus.emit('pet:feed_happy', { supplyId: 'heart_candy', timestamp: nowTs + 6000 });
  assert.equal(sm.getState(), 'happy');
  bus.emit('pet:drag_start', { x: 400, y: 300, timestamp: nowTs + 6200 });
  assert.equal(sm.getState(), 'dragging');

  // 5. dragging 态下收到 pet:feed_happy：安全忽略，绝不打断拖拽
  const sfxBeforeDragging = playedSfx.length;
  bus.emit('pet:feed_happy', { supplyId: 'heart_candy', timestamp: nowTs + 6300 });
  assert.equal(sm.getState(), 'dragging');
  assert.equal(playedSfx.length, sfxBeforeDragging);
  bus.emit('pet:drag_end', { x: 400, y: 300, timestamp: nowTs + 6400 });
  assert.equal(sm.getState(), 'idle');

  // 6. 余额不足投喂失败：applyCareSupply 返回 ok=false，不触发开心事件与笛声
  const poor = economyCore.sanitizeEconomyState({ coins: 2 });
  const feedFail = economyCore.applyCareSupply(poor, 'heart_candy', Date.now(), SKILLS_FILE.economy);
  assert.equal(feedFail.ok, false);
  assert.equal(feedFail.reason, 'insufficient_coins');

  // 7. spared / flute_hidden 态下收到 pet:feed_happy：严禁强行显形或破坏溜溜笛流程
  bus.emit('flute:collapse', { timestamp: nowTs + 7000 });
  assert.equal(sm.getState(), 'spared');
  for (let i = 0; i < 45; i += 1) sm.update(50, nowTs + 7000 + i * 50);
  assert.equal(sm.getSubPhase(), 'flute');
  assert.equal(sm.isPetVisible(), false);
  const sfxBeforeSpared = playedSfx.length;
  bus.emit('pet:feed_happy', { supplyId: 'heart_candy', timestamp: nowTs + 10000 });
  assert.equal(sm.getState(), 'spared');
  assert.equal(sm.getSubPhase(), 'flute');
  assert.equal(sm.isPetVisible(), false);
  assert.equal(playedSfx.length, sfxBeforeSpared);

  // 8. hidden / dying 与 quitting 态下收到 pet:feed_happy：安全忽略零破坏
  const guardBus = new EventBus();
  const guardSfx = [];
  guardBus.on('audio:play', (p) => guardSfx.push(p.name));
  const guardSm = new PetStateMachine({
    eventBus: guardBus,
    skillsConfig: SKILLS_FILE.skills,
    idleActionsConfig: SKILLS_FILE.idle_actions,
    anm2Data: bossAnm2,
    enableSkills: true,
  });
  guardBus.emit('egg:defeat', { timestamp: 1000 });
  assert.equal(guardSm.getState(), 'hidden');
  assert.equal(guardSm.getSubPhase(), 'dying');
  const sfxBeforeDying = guardSfx.length;
  guardBus.emit('pet:feed_happy', { supplyId: 'heart_candy', timestamp: 1100 });
  assert.equal(guardSm.getState(), 'hidden');
  assert.equal(guardSm.getSubPhase(), 'dying');
  assert.equal(guardSfx.length, sfxBeforeDying);

  const quitBus = new EventBus();
  const quitSfx = [];
  quitBus.on('audio:play', (p) => quitSfx.push(p.name));
  const quitSm = new PetStateMachine({
    eventBus: quitBus,
    skillsConfig: SKILLS_FILE.skills,
    idleActionsConfig: SKILLS_FILE.idle_actions,
    anm2Data: bossAnm2,
    enableSkills: true,
  });
  quitBus.emit('app:quit_request', { timestamp: 2000 });
  const sfxBeforeQuitFeed = quitSfx.length;
  quitBus.emit('pet:feed_happy', { supplyId: 'heart_candy', timestamp: 2100 });
  assert.equal(quitSm.getState(), 'spared');
  assert.equal(quitSfx.length, sfxBeforeQuitFeed);
});

test('M5.2-5 Lv.1–99 十档以撒萌梗阶梯称号完整边界映射、导出契约与面板兜底文案同步', () => {
  assert.equal(economyCore.LEVEL_TITLES.length, 10);
  assert.equal(economyCore.LEVEL_TITLE_TIERS.length, 10);
  assert.equal(typeof economyCore.getLevelTitle, 'function');

  const boundaryCases = [
    [1, '小小以撒'],
    [2, '小小以撒'],
    [3, '小小伯大尼'],
    [5, '小小伯大尼'],
    [6, '小小拉撒路'],
    [9, '小小拉撒路'],
    [10, '小小参孙'],
    [14, '小小参孙'],
    [15, '小小？？？'],
    [24, '小小？？？'],
    [25, '小小游魂'],
    [39, '小小游魂'],
    [40, '小小店长'],
    [59, '小小店长'],
    [60, '小小亚伯仑'],
    [79, '小小亚伯仑'],
    [80, '小小AZ'],
    [98, '小小AZ'],
    [99, '糖梅宝宝'],
  ];

  for (const [lv, expected] of boundaryCases) {
    assert.equal(economyCore.getLevelTitle(lv), expected, `Lv.${lv} expected ${expected}`);
  }

  // 异常与越界等级安全钳位至 [1, 99]
  assert.equal(economyCore.getLevelTitle(0), '小小以撒');
  assert.equal(economyCore.getLevelTitle(-3), '小小以撒');
  assert.equal(economyCore.getLevelTitle(Number.NaN), '小小以撒');
  assert.equal(economyCore.getLevelTitle(100), '糖梅宝宝');
  assert.equal(economyCore.getLevelTitle(999), '糖梅宝宝');

  // 通过累计 XP 精确核验 computeLevelProgress 与 buildEconomyView 产出一致
  function minXpForLevel(targetLevel) {
    const cfg = economyCore.DEFAULT_ECONOMY_CONFIG;
    let total = 0;
    for (let lv = 1; lv < targetLevel; lv += 1) {
      total += cfg.xp_per_level_base + (lv - 1) * cfg.xp_per_level_step;
    }
    return total;
  }

  for (const [lv, expected] of boundaryCases) {
    const xp = minXpForLevel(lv);
    const prog = economyCore.computeLevelProgress(xp);
    assert.equal(prog.level, lv, `minXpForLevel(${lv})=${xp} should reach Lv.${lv}`);
    assert.equal(prog.title, expected);
    const view = economyCore.buildEconomyView({ xp });
    assert.equal(view.level, lv);
    assert.equal(view.title, expected);
  }

  // 超过 Lv.99 所需经验依然锁定 Lv.99 糖梅宝宝
  const overMax = economyCore.computeLevelProgress(minXpForLevel(99) + 999999);
  assert.equal(overMax.level, 99);
  assert.equal(overMax.title, '糖梅宝宝');

  // panel.js 兜底称号已同步为「小小以撒」，不再残留旧称号「地下室小梅宝」
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  assert.equal(panelJs.includes('地下室小梅宝'), false, 'panel.js must not keep legacy fallback title');
  assert.ok(panelJs.includes("'小小以撒'"), 'panel.js must use 小小以撒 as fallback title');
});
