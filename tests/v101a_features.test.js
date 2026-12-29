'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const mainMod = require('../main.js');
const reminders = require('../src/core/reminders.js');
const { Storage, createFileAdapter, createMemoryAdapter, DEFAULT_CONFIG } = require('../src/core/storage.js');
const { AudioManager } = require('../src/core/audio.js');
const { EventBus } = require('../src/core/event_bus.js');
const { InputRouter } = require('../src/pet/input_router.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { computeReminderHintRect } = require('../src/engine/renderer.js');
const { compareSemver } = require('../src/services/updater.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('v1.0.1-A-1 package.json 版本号 >= 1.0.1，config.default.json 与 DEFAULT_CONFIG 包含 4 项新默认开关', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(compareSemver(pkg.version, '1.0.1') >= 0, `expected package.json version >= 1.0.1, got ${pkg.version}`);

  const cfgDefault = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.default.json'), 'utf8'));
  for (const key of ['autoStart', 'startupFluteEnabled', 'hourlyChimeEnabled', 'sedentaryReminderEnabled']) {
    assert.equal(cfgDefault[key], true, `data/config.default.json.${key} must default to true`);
    assert.equal(DEFAULT_CONFIG[key], true, `DEFAULT_CONFIG.${key} must default to true`);
  }
});

test('v1.0.1-A-2 开机自启动：老配置升级兼容、用户关闭永久尊重、开发态严禁写注册表、打包态带 --autostart 与 2500ms 错峰', () => {
  // 1. 从 v1.0.0 老配置升级（缺少 autoStart 字段）-> 默认 true；用户关闭为 false 后永久尊重绝不重置
  const tmp = makeTempDir('baby-plum-v101a-cfg-');
  try {
    const legacyV100 = {
      schema_version: 1,
      scale: 2,
      muted: true,
      sfx_volume: 4,
      tears_enabled: true,
      coin_drop_enabled: false,
      position: { x: 200, y: 300 },
      skin: 'delirium',
    };
    fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(legacyV100, null, 2), 'utf8');

    const storage = new Storage({ adapter: createFileAdapter(fs, path, tmp) });
    const upgraded = storage.load();
    assert.equal(upgraded.autoStart, true);
    assert.equal(upgraded.startupFluteEnabled, true);
    assert.equal(upgraded.hourlyChimeEnabled, true);
    assert.equal(upgraded.sedentaryReminderEnabled, true);
    assert.equal(upgraded.muted, true);
    assert.equal(upgraded.coin_drop_enabled, false);
    assert.equal(upgraded.skin, 'delirium');

    // 用户手动关闭 autoStart -> 持久为 false，重新加载绝不再改回 true
    storage.update({ autoStart: false });
    const reloadedStorage = new Storage({ adapter: createFileAdapter(fs, path, tmp) });
    const afterRestart = reloadedStorage.load();
    assert.equal(afterRestart.autoStart, false);
    assert.equal(mainMod.sanitizeBusinessConfig(afterRestart).autoStart, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 2. 开发态（!isPackaged）严禁调用 app.setLoginItemSettings
  let devLoginItemCalls = 0;
  const devApp = {
    isPackaged: false,
    setLoginItemSettings() {
      devLoginItemCalls += 1;
      throw new Error('must never call setLoginItemSettings in dev mode');
    },
  };
  const devResOn = mainMod.applyAutoStartSetting(true, {
    app: devApp,
    platform: 'win32',
    execPath: 'C:\\node\\electron.exe',
  });
  assert.deepEqual(devResOn, { ok: true, enabled: true, appliedToOs: false, reason: 'dev_mode' });
  assert.equal(devLoginItemCalls, 0);

  const devResOff = mainMod.applyAutoStartSetting(false, {
    app: devApp,
    platform: 'win32',
    execPath: 'C:\\node\\electron.exe',
  });
  assert.deepEqual(devResOff, { ok: true, enabled: false, appliedToOs: false, reason: 'dev_mode' });
  assert.equal(devLoginItemCalls, 0);

  // 3. 打包态非 Windows 平台不写注册表
  let macLoginItemCalls = 0;
  const macRes = mainMod.applyAutoStartSetting(true, {
    app: {
      isPackaged: true,
      setLoginItemSettings() {
        macLoginItemCalls += 1;
      },
    },
    platform: 'darwin',
    execPath: '/Applications/BabyPlum.app/Contents/MacOS/BabyPlum',
  });
  assert.deepEqual(macRes, { ok: true, enabled: true, appliedToOs: false, reason: 'non_windows' });
  assert.equal(macLoginItemCalls, 0);

  // 4. 打包态 Windows：准确调用 setLoginItemSettings 且 args 含 ['--autostart']
  const packagedCalls = [];
  const pkgApp = {
    isPackaged: true,
    setLoginItemSettings(opts) {
      packagedCalls.push(opts);
    },
  };
  const pkgOn = mainMod.applyAutoStartSetting(true, {
    app: pkgApp,
    platform: 'win32',
    execPath: 'C:\\Program Files\\BabyPlum\\糖梅宝宝桌宠.exe',
  });
  assert.deepEqual(pkgOn, { ok: true, enabled: true, appliedToOs: true, reason: 'applied' });
  assert.equal(packagedCalls.length, 1);
  assert.deepEqual(packagedCalls[0], {
    openAtLogin: true,
    path: 'C:\\Program Files\\BabyPlum\\糖梅宝宝桌宠.exe',
    args: ['--autostart'],
  });

  const pkgOff = mainMod.applyAutoStartSetting(false, {
    app: pkgApp,
    platform: 'win32',
    execPath: 'C:\\Program Files\\BabyPlum\\糖梅宝宝桌宠.exe',
  });
  assert.deepEqual(pkgOff, { ok: true, enabled: false, appliedToOs: true, reason: 'applied' });
  assert.equal(packagedCalls[1].openAtLogin, false);
  assert.deepEqual(packagedCalls[1].args, ['--autostart']);

  // 5. --autostart 错峰入场：仅打包态 + --autostart 延迟 2500ms
  assert.equal(reminders.AUTOSTART_SHOW_DELAY_MS, 2500);
  assert.equal(reminders.shouldDelayAutoStartShow({ isPackaged: false, argv: ['electron', '.', '--autostart'] }), false);
  assert.equal(reminders.shouldDelayAutoStartShow({ isPackaged: true, argv: ['app.exe'] }), false);
  assert.equal(reminders.shouldDelayAutoStartShow({ isPackaged: true, argv: ['app.exe', '--autostart'] }), true);

  let delayedShown = 0;
  let scheduledMs = 0;
  let scheduledCb = null;
  const delayRes = mainMod.presentMainWindowOnReady(null, {
    isPackaged: true,
    argv: ['app.exe', '--autostart'],
    showNow: () => {
      delayedShown += 1;
    },
    setTimeout: (cb, ms) => {
      scheduledCb = cb;
      scheduledMs = ms;
      return 1;
    },
  });
  assert.equal(delayRes.delayed, true);
  assert.equal(delayRes.delayMs, 2500);
  assert.equal(scheduledMs, 2500);
  assert.equal(delayedShown, 0);
  scheduledCb();
  assert.equal(delayedShown, 1);

  // 6. 托盘菜单包含「开机自启动」勾选且与设置页双向同步
  const toggledValues = [];
  const trayMenu = mainMod.buildTrayMenuTemplate({
    spared: false,
    muted: false,
    autoStart: true,
    platform: 'win32',
    onAutoStartToggle: (checked) => toggledValues.push(checked),
  });
  const autoStartItem = trayMenu.find((item) => item && item.label === '开机自启动');
  assert.ok(autoStartItem, 'tray menu must include 开机自启动');
  assert.equal(autoStartItem.type, 'checkbox');
  assert.equal(autoStartItem.checked, true);
  autoStartItem.click({ checked: false });
  assert.deepEqual(toggledValues, [false]);
});

test('v1.0.1-A-3 autoplay-policy 开关、启动溜溜笛每进程仅 1 次与静音/饶恕/测试环境变量跳过', () => {
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const whenReadyIdx = mainJs.indexOf('app.whenReady()');
  assert.ok(whenReadyIdx > 0);
  const topSection = mainJs.slice(0, whenReadyIdx);
  assert.ok(
    topSection.includes("app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')"),
    'main.js must call appendSwitch autoplay-policy before app.whenReady()'
  );
  // 确认既有 4 个防遮挡开关全部保留
  for (const sw of [
    "app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')",
    "app.commandLine.appendSwitch('disable-renderer-backgrounding')",
    "app.commandLine.appendSwitch('disable-background-timer-throttling')",
    "app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')",
  ]) {
    assert.ok(topSection.includes(sw), `missing anti-occlusion switch: ${sw}`);
  }

  // shouldPlayStartupFlute 全边界验证
  assert.equal(
    reminders.shouldPlayStartupFlute({
      startupFluteEnabled: true,
      muted: false,
      isSpared: false,
      isPetVisible: true,
      alreadyPlayed: false,
      disableStartupSfx: false,
    }),
    true
  );
  assert.equal(
    reminders.shouldPlayStartupFlute({
      startupFluteEnabled: false,
      muted: false,
      isSpared: false,
      isPetVisible: true,
      alreadyPlayed: false,
      disableStartupSfx: false,
    }),
    false
  );
  assert.equal(
    reminders.shouldPlayStartupFlute({
      startupFluteEnabled: true,
      muted: true,
      isSpared: false,
      isPetVisible: true,
      alreadyPlayed: false,
      disableStartupSfx: false,
    }),
    false
  );
  assert.equal(
    reminders.shouldPlayStartupFlute({
      startupFluteEnabled: true,
      muted: false,
      isSpared: true,
      isPetVisible: true,
      alreadyPlayed: false,
      disableStartupSfx: false,
    }),
    false
  );
  assert.equal(
    reminders.shouldPlayStartupFlute({
      startupFluteEnabled: true,
      muted: false,
      isSpared: false,
      isPetVisible: true,
      alreadyPlayed: true,
      disableStartupSfx: false,
    }),
    false
  );
  assert.equal(
    reminders.shouldPlayStartupFlute({
      startupFluteEnabled: true,
      muted: false,
      isSpared: false,
      isPetVisible: true,
      alreadyPlayed: false,
      disableStartupSfx: true,
    }),
    false
  );

  // 每进程仅 1 次消费守卫 + BABY_PLUM_DISABLE_STARTUP_SFX=1
  const envBlocked = mainMod.consumeStartupFluteOnce({
    env: { BABY_PLUM_DISABLE_STARTUP_SFX: '1' },
    state: { consumed: false },
  });
  assert.deepEqual(envBlocked, { allowed: false, reason: 'env_disabled' });

  const processState = { consumed: false };
  assert.deepEqual(mainMod.consumeStartupFluteOnce({ env: {}, state: processState }), { allowed: true, reason: 'ok' });
  assert.deepEqual(mainMod.consumeStartupFluteOnce({ env: {}, state: processState }), {
    allowed: false,
    reason: 'already_consumed',
  });
});

test('v1.0.1-A-4 整点报时 YYYY-MM-DD HH 去重、启动 60s 防误触与 resume 防休眠补报', () => {
  const hourlyEvents = [];
  // 在 13:59:30 启动进程
  const startDate = new Date(2026, 11, 27, 13, 59, 30, 0);
  const startMs = startDate.getTime();
  const scheduler = new reminders.ReminderScheduler({
    processStartedAtMs: startMs,
    random: () => 0.5,
    getSystemIdleTime: () => 0,
    getConfig: () => ({ hourlyChimeEnabled: true, sedentaryReminderEnabled: false }),
    onHourly: (ev) => hourlyEvents.push(ev),
  });

  // 14:00:15 仅过 45s（< 60s 保护窗），严禁误触发
  const t140015 = new Date(2026, 11, 27, 14, 0, 15, 0).getTime();
  const r1 = scheduler.tick(t140015);
  assert.equal(r1.hourlyFired, false);
  assert.equal(hourlyEvents.length, 0);

  // 14:00:35 已过 65s（>= 60s）且 minutes === 0 -> 触发 1 次 14:00
  const t140035 = new Date(2026, 11, 27, 14, 0, 35, 0).getTime();
  const r2 = scheduler.tick(t140035);
  assert.equal(r2.hourlyFired, true);
  assert.equal(hourlyEvents.length, 1);
  assert.equal(hourlyEvents[0].hourKey, '2026-12-27 14');
  assert.equal(hourlyEvents[0].label, '14:00');

  // 14:00:50 同一 YYYY-MM-DD HH 去重不重报
  const t140050 = new Date(2026, 11, 27, 14, 0, 50, 0).getTime();
  const r3 = scheduler.tick(t140050);
  assert.equal(r3.hourlyFired, false);
  assert.equal(hourlyEvents.length, 1);

  // 模拟电脑休眠到 16:00:05 唤醒 -> powerMonitor.on('resume') 同步刷新当前小时去重键，严防补报过期整点
  const t160005 = new Date(2026, 11, 27, 16, 0, 5, 0).getTime();
  scheduler.handleSystemResume(t160005);
  assert.equal(scheduler.getState().lastHourlyKey, '2026-12-27 16');

  const r4 = scheduler.tick(t160005 + 15000);
  assert.equal(r4.hourlyFired, false);
  assert.equal(hourlyEvents.length, 1);

  // 下一个整点 17:00:05 正常触发
  const t170005 = new Date(2026, 11, 27, 17, 0, 5, 0).getTime();
  const r5 = scheduler.tick(t170005);
  assert.equal(r5.hourlyFired, true);
  assert.equal(hourlyEvents.length, 2);
  assert.equal(hourlyEvents[1].hourKey, '2026-12-27 17');
  assert.equal(hourlyEvents[1].label, '17:00');
});

test('v1.0.1-A-5 久坐提醒 120~180 分钟随机范围、idle >= 300s 清零重抽、锁屏/解锁/休眠清零及全屏/静音/饶恕静默跳过', () => {
  // 1. 随机范围严格落在 [7200, 10800] 秒（120~180 分钟）
  assert.equal(reminders.drawSedentaryThresholdSec(() => 0), 7200);
  assert.equal(reminders.drawSedentaryThresholdSec(() => 0.5), 9000);
  assert.equal(reminders.drawSedentaryThresholdSec(() => 0.999999), 10800);
  for (let i = 0; i < 50; i += 1) {
    const sec = reminders.drawSedentaryThresholdSec();
    assert.ok(sec >= 7200 && sec <= 10800, `out of range: ${sec}`);
  }

  // 2. idle >= 300s 清零累计并重抽随机阈值；连续活跃达标后派发 reminder:sedentary 并重抽
  const rolls = [0.0, 0.5, 1.0]; // 7200s, 9000s, 10800s
  let rollIdx = 0;
  let idleSec = 0;
  const sedentaryEvents = [];
  let nowMs = new Date(2026, 11, 27, 10, 10, 0, 0).getTime();

  const scheduler = new reminders.ReminderScheduler({
    processStartedAtMs: nowMs,
    now: () => nowMs,
    random: () => rolls[Math.min(rollIdx++, rolls.length - 1)],
    getSystemIdleTime: () => idleSec,
    getConfig: () => ({ hourlyChimeEnabled: false, sedentaryReminderEnabled: true }),
    onSedentary: (ev) => sedentaryEvents.push(ev),
  });
  assert.equal(scheduler.getState().sedentaryThresholdSec, 7200);

  // 累计 10 分钟活跃（40 * 15s = 600s）
  for (let i = 0; i < 40; i += 1) {
    nowMs += 15000;
    scheduler.tick(nowMs);
  }
  assert.equal(scheduler.getState().sedentaryActiveSec, 600);
  assert.equal(sedentaryEvents.length, 0);

  // 系统空闲达到 300s -> 自动清零累计并重抽到下一次阈值（9000s）
  idleSec = 300;
  nowMs += 15000;
  const idleRes = scheduler.tick(nowMs);
  assert.equal(idleRes.idleReset, true);
  assert.equal(scheduler.getState().sedentaryActiveSec, 0);
  assert.equal(scheduler.getState().sedentaryThresholdSec, 9000);

  // 恢复活跃并连续推进 9000s（600 * 15s）-> 触发 1 次久坐提醒并重抽到 10800s
  idleSec = 0;
  for (let i = 0; i < 600; i += 1) {
    nowMs += 15000;
    scheduler.tick(nowMs);
  }
  assert.equal(sedentaryEvents.length, 1);
  assert.equal(sedentaryEvents[0].label, '动一动~');
  assert.equal(sedentaryEvents[0].thresholdSeconds, 9000);
  assert.equal(scheduler.getState().sedentaryActiveSec, 0);
  assert.equal(scheduler.getState().sedentaryThresholdSec, 10800);

  // lock-screen / unlock-screen 清零累计
  nowMs += 15000;
  scheduler.tick(nowMs);
  assert.equal(scheduler.getState().sedentaryActiveSec, 15);
  scheduler.handleScreenLockOrUnlock('lock-screen', nowMs);
  assert.equal(scheduler.getState().sedentaryActiveSec, 0);

  // 3. 静音 / 饶恕 / 全屏暂停静默跳过守卫
  assert.equal(
    reminders.shouldSkipReminderPresentation({
      muted: false,
      isSpared: false,
      isPetInteractive: true,
      isPetVisible: true,
      fullscreenPaused: false,
      documentHidden: false,
    }),
    false
  );
  assert.equal(reminders.shouldSkipReminderPresentation({ muted: true }), true);
  assert.equal(reminders.shouldSkipReminderPresentation({ isSpared: true }), true);
  assert.equal(reminders.shouldSkipReminderPresentation({ fullscreenPaused: true }), true);
  assert.equal(reminders.shouldSkipReminderPresentation({ documentHidden: true }), true);
  assert.equal(reminders.shouldSkipReminderPresentation({ isPetVisible: false }), true);

  // 全屏检测纯逻辑校验（QUNS 2/3/4 为全屏，5 为正常桌面）
  assert.equal(
    mainMod.isFullscreenAppActive({
      platform: 'win32',
      queryFn: (out) => {
        out[0] = 3;
        return 0;
      },
    }),
    true
  );
  assert.equal(
    mainMod.isFullscreenAppActive({
      platform: 'win32',
      queryFn: (out) => {
        out[0] = 5;
        return 0;
      },
    }),
    false
  );

  // 4. 头顶 4000ms 羊皮纸短提示透明度平滑淡出 + 不越界夹紧
  assert.equal(reminders.computeReminderHintAlpha(-1), 0);
  assert.ok(reminders.computeReminderHintAlpha(110) > 0 && reminders.computeReminderHintAlpha(110) < 1);
  assert.equal(reminders.computeReminderHintAlpha(1500), 1);
  assert.ok(reminders.computeReminderHintAlpha(3600) > 0 && reminders.computeReminderHintAlpha(3600) < 1);
  assert.equal(reminders.computeReminderHintAlpha(4000), 0);

  const clampedRect = computeReminderHintRect(
    { x: 10, y: 10, hitRadius: 40 },
    100,
    28,
    { width: 1280, height: 720 },
    { x: 0, y: 0, width: 1280, height: 680 }
  );
  assert.ok(clampedRect.x >= 8 && clampedRect.y >= 8);
  assert.ok(clampedRect.x + clampedRect.width <= 1280 - 8);

  // 5. PetStateMachine.triggerReminderAction 仅在 idle 触发轻快微动作、零额外音效/掉币
  const bus = new EventBus();
  const sfxPlayed = [];
  bus.on('audio:play', (p) => sfxPlayed.push(p));
  const sm = new PetStateMachine({ eventBus: bus });
  assert.equal(sm.triggerReminderAction(), true);
  assert.ok(sm.getMicroExpression() !== null);
  assert.equal(sfxPlayed.length, 0);
  sm.destroy();
});

test('v1.0.1-A-6 拖拽叫声：仅越过拖拽阈值进入拖拽态触发、0.75 柔和音量、1200ms 冷却防叠音、单击/三连击/右键不误触、静音跳过', () => {
  const bus = new EventBus();
  let fakeNow = 1000;
  const playCalls = [];

  const audio = new AudioManager({
    muted: false,
    sfxVolume: 4,
    audioFactory: (src) => {
      const inst = {
        src,
        volume: 1,
        paused: true,
        currentTime: 0,
        play() {
          playCalls.push({ src, volume: inst.volume });
          return Promise.resolve();
        },
        pause() {
          inst.paused = true;
        },
      };
      return inst;
    },
  });
  audio.register('flute', 'flute.wav');

  const dragSfx = new reminders.DragSoundController({
    cooldownMs: 1200,
    volumeScale: 0.75,
    sfxName: 'flute',
    now: () => fakeNow,
  });

  bus.on('pet:drag_start', () => {
    dragSfx.tryPlay({
      muted: audio.isMuted(),
      nowMs: fakeNow,
      playSfx: (name, opts) => audio.play(name, opts),
    });
  });

  const router = new InputRouter({
    eventBus: bus,
    gestureConfig: { drag_threshold_px: 5, long_press_ms: 500, multi_click_window_ms: 240 },
    getAnchor: () => ({ x: 400, y: 300 }),
    isHit: () => true,
    now: () => fakeNow,
    setTimer: () => 1,
    clearTimer: () => {},
  });

  // 1. 普通单击（位移 2px <= 5px）-> 不触发拖拽叫声
  router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1, timestamp: fakeNow });
  router.handlePointerMove({ x: 402, y: 300, pointerId: 1, buttons: 1, timestamp: fakeNow + 10 });
  router.handlePointerUp({ x: 402, y: 300, button: 0, pointerId: 1, timestamp: fakeNow + 20 });
  assert.equal(playCalls.length, 0);

  // 2. 右键按下 -> 不触发拖拽叫声
  router.handlePointerDown({ x: 400, y: 300, button: 2, pointerId: 2, timestamp: fakeNow + 50 });
  router.handlePointerUp({ x: 400, y: 300, button: 2, pointerId: 2, timestamp: fakeNow + 70 });
  assert.equal(playCalls.length, 0);

  // 3. 三连击（位移 0）-> 不触发拖拽叫声
  for (let i = 0; i < 3; i += 1) {
    fakeNow += 30;
    router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 10 + i, timestamp: fakeNow });
    router.handlePointerUp({ x: 400, y: 300, button: 0, pointerId: 10 + i, timestamp: fakeNow + 10 });
  }
  assert.equal(playCalls.length, 0);

  // 4. 真正越过拖拽阈值（位移 20px > 5px）进入拖拽态 -> 触发 1 次，音量为全局增益 * 0.75，继续拖动不重复播
  fakeNow = 2000;
  router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 20, timestamp: fakeNow });
  router.handlePointerMove({ x: 420, y: 300, pointerId: 20, buttons: 1, timestamp: fakeNow + 16 });
  router.handlePointerMove({ x: 460, y: 320, pointerId: 20, buttons: 1, timestamp: fakeNow + 32 });
  router.handlePointerUp({ x: 460, y: 320, button: 0, pointerId: 20, timestamp: fakeNow + 48 });
  assert.equal(playCalls.length, 1);
  const expectedVol = Number((audio.getGain() * 0.75).toFixed(6));
  assert.ok(Math.abs(playCalls[0].volume - expectedVol) < 1e-6);

  // 5. 1200ms 冷却期内再次拎起拖拽（仅过 500ms）-> 被冷却防抖拦截，不叠音
  fakeNow = 2500;
  router.handlePointerDown({ x: 460, y: 320, button: 0, pointerId: 21, timestamp: fakeNow });
  router.handlePointerMove({ x: 490, y: 320, pointerId: 21, buttons: 1, timestamp: fakeNow + 16 });
  router.handlePointerUp({ x: 490, y: 320, button: 0, pointerId: 21, timestamp: fakeNow + 32 });
  assert.equal(playCalls.length, 1);

  // 6. 超过 1200ms 冷却后再次拖拽 -> 正常触发第 2 次
  fakeNow = 3300;
  router.handlePointerDown({ x: 490, y: 320, button: 0, pointerId: 22, timestamp: fakeNow });
  router.handlePointerMove({ x: 520, y: 320, pointerId: 22, buttons: 1, timestamp: fakeNow + 16 });
  router.handlePointerUp({ x: 520, y: 320, button: 0, pointerId: 22, timestamp: fakeNow + 32 });
  assert.equal(playCalls.length, 2);

  // 7. 全局静音时静默跳过
  audio.setMuted(true);
  fakeNow = 5000;
  router.handlePointerDown({ x: 520, y: 320, button: 0, pointerId: 23, timestamp: fakeNow });
  router.handlePointerMove({ x: 560, y: 320, pointerId: 23, buttons: 1, timestamp: fakeNow + 16 });
  router.handlePointerUp({ x: 560, y: 320, button: 0, pointerId: 23, timestamp: fakeNow + 32 });
  assert.equal(playCalls.length, 2);

  router.destroy();
});

test('v1.0.1-A-7 设置页双列紧凑排版与 7 个布尔开关 + 面板尺寸循环格 + 横向操作区契约', () => {
  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const settingsPane = panelHtml.match(/<section id="tab-settings"[\s\S]*?<\/section>/)[0];

  assert.ok(settingsPane.includes('class="settings-toggle-grid"'));
  assert.match(panelCss, /\.settings-toggle-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,/);
  assert.equal(settingsPane.includes('id="toggle-startup-flute"'), false, '启动溜溜笛已合并入开机自启动');
  for (const id of [
    'toggle-mute',
    'toggle-autostart',
    'toggle-tears',
    'toggle-coin-drop',
    'btn-panel-size-cycle',
    'toggle-hourly-chime',
    'toggle-sedentary-reminder',
    'toggle-hud',
  ]) {
    assert.ok(settingsPane.includes(`id="${id}"`), `settings pane missing #${id}`);
  }
  assert.ok(settingsPane.includes('class="settings-ops-actions"'));
  assert.equal(mainMod.PANEL_WIDTH, 496);
  assert.equal(mainMod.PANEL_HEIGHT, 332);
});
