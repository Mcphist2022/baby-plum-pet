/**
 * Batch 7C 综合验收测试：
 *   1. 纯原版 BMFont 公告弹窗（零新增外部图片/字体资产、中央原版大字标语）与正式包洁净白名单校验
 *   2. 升级至 v1.0.2 重启后首次开面板自动弹出 → 点击即关并持久化 lastSeenReleaseNoticeVersion → 二次开面板/重启不重弹 + 手动复看
 *   3. 原版羊皮纸覆盖层（撕边纸 + 图钉 + 全原版 BMFont + 不抢占顶部拖拽条与右上角 ×）与三段结构文案严格核验
 *   4. 红线核验：isaac_asset_manifest.js 严格 145 项零改动、19876 正式包零监听双保险与调试台拖拽修复完好
 *   5. 方案B「桌面掉落」彻底零掉落零自动入账 + 跨版本冲突修复
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { Storage, createFileAdapter, DEFAULT_CONFIG } = require('../src/core/storage.js');
const manifest = require('../src/core/isaac_asset_manifest.js');
const buildDist = require('../scripts/build_dist.js');
const panelModule = require('../src/panel/panel.js');
const mainExports = require('../main.js');

test('Batch7C-1: 更新公告纯原版 BMFont 零新增图片资产，且正式包白名单洁净规则完好', () => {
  // 公告改用中央原版大字标语，src/panel 下零新增图片文件
  const removedArtPath = path.join(ROOT, 'src', 'panel', 'v102_announce_art.png');
  assert.equal(fs.existsSync(removedArtPath), false, 'v102_announce_art.png must be removed');

  // 打包白名单保持洁净：包含 panel.html / src/** 且严格排除 !docs/** 与 !assets/raw/**
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const cleanCfg = buildDist.buildElectronBuilderConfig('clean');
  const fullCfg = buildDist.buildElectronBuilderConfig('full');
  for (const [label, files] of [
    ['package.json', pkg.build.files],
    ['dist:clean', cleanCfg.files],
    ['dist:full', fullCfg.files],
  ]) {
    assert.ok(files.includes('panel.html'), `${label}: must include panel.html`);
    assert.ok(files.includes('src/**'), `${label}: must include src/**`);
    assert.ok(files.includes('!docs/**'), `${label}: must keep !docs/** exclusion`);
    assert.ok(files.includes('!assets/raw/**'), `${label}: must keep !assets/raw/** exclusion`);
  }
});

test('Batch7C-2: 升级至 v1.0.2 首次开面板自动弹出 → 点击即关并持久化已读标记 → 二次开面板与重启不重弹', () => {
  // 1. 存档三处同步检查（config.default.json / storage.js / main.js）
  const defaultJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.default.json'), 'utf8'));
  assert.equal(defaultJson.lastSeenReleaseNoticeVersion, '');
  assert.equal(DEFAULT_CONFIG.lastSeenReleaseNoticeVersion, '');
  assert.equal(mainExports.RELEASE_NOTICE_VERSION, '1.0.2');
  assert.equal(panelModule.RELEASE_NOTICE_VERSION, '1.0.2');
  assert.equal(mainExports.sanitizeBusinessConfig({}).lastSeenReleaseNoticeVersion, '');
  assert.equal(
    mainExports.sanitizeBusinessConfig({ lastSeenReleaseNoticeVersion: 'v1.0.2' }).lastSeenReleaseNoticeVersion,
    '1.0.2'
  );

  // 2. 版本触发门控校验
  assert.equal(
    mainExports.shouldAutoShowReleaseNotice({ appVersion: '1.0.1', lastSeenVersion: '' }),
    false,
    'v1.0.1 must not auto-show v1.0.2 notice'
  );
  assert.equal(
    mainExports.shouldAutoShowReleaseNotice({ appVersion: '1.0.2', lastSeenVersion: '' }),
    true,
    'upgraded v1.0.2 with empty seen version must auto-show'
  );
  assert.equal(
    mainExports.shouldAutoShowReleaseNotice({ appVersion: '1.0.2', lastSeenVersion: '1.0.1' }),
    true,
    'upgraded v1.0.2 with older seen version must auto-show'
  );
  assert.equal(
    mainExports.shouldAutoShowReleaseNotice({ appVersion: '1.0.2', lastSeenVersion: '1.0.2' }),
    false,
    'v1.0.2 already marked seen must not auto-show again'
  );

  // 3. 隔离临时数据目录端到端闭环：老用户 v1.0.1 配置 -> 升级 v1.0.2 重启 -> 首次开面板弹出 -> 点击关闭写盘 -> 重启不重弹
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b7c-'));
  try {
    // 写入 v1.0.1 老版本存档（无 lastSeenReleaseNoticeVersion 字段）
    fs.writeFileSync(
      path.join(tmpDir, 'config.json'),
      JSON.stringify({ schema_version: 1, scale: 2, skin: 'fruity', muted: false }, null, 2),
      'utf8'
    );

    const storage1 = new Storage({ adapter: createFileAdapter(fs, path, tmpDir) });
    const loadedBefore = mainExports.sanitizeBusinessConfig(storage1.load());
    assert.equal(loadedBefore.lastSeenReleaseNoticeVersion, '');
    assert.equal(loadedBefore.skin, 'fruity');

    const ctrl = panelModule.createReleaseNoticeController({ targetVersion: '1.0.2' });

    // 3a. 启动预创建面板窗口（隐藏态 panelOpened=false）绝不偷弹
    const preOpenSnap = mainExports.buildReleaseNoticeSnapshot(loadedBefore, {
      appVersion: '1.0.2',
      panelOpened: false,
    });
    assert.equal(preOpenSnap.shouldAutoShow, true);
    assert.equal(preOpenSnap.panelOpened, false);
    const preSync = ctrl.syncFromState(preOpenSnap);
    assert.equal(preSync.visible, false);
    assert.equal(preSync.justOpened, false);

    // 3b. 首次打开控制面板（panelOpened=true）自动弹出
    const firstOpenSnap = mainExports.buildReleaseNoticeSnapshot(loadedBefore, {
      appVersion: '1.0.2',
      panelOpened: true,
    });
    const firstSync = ctrl.syncFromState(firstOpenSnap);
    assert.equal(firstSync.visible, true);
    assert.equal(firstSync.justOpened, true);
    assert.equal(ctrl.isVisible(), true);

    // 3c. 点一下遮罩或纸面即关，并持久化 lastSeenReleaseNoticeVersion: '1.0.2' 到数据目录
    const dismissed = ctrl.dismiss();
    assert.equal(dismissed.visible, false);
    assert.equal(dismissed.justClosed, true);
    assert.equal(dismissed.shouldPersist, true);
    assert.equal(dismissed.version, '1.0.2');

    const markRes = mainExports.handleMarkReleaseNoticeSeenInMain(
      { version: dismissed.version },
      { configDir: tmpDir, appVersion: '1.0.2', panelOpened: true }
    );
    assert.equal(markRes.ok, true);
    assert.equal(markRes.lastSeenReleaseNoticeVersion, '1.0.2');
    assert.equal(markRes.releaseNotice.shouldAutoShow, false);

    // 真实落盘校验（保留老用户已有配置且写入已读版本号）
    const diskConfig = JSON.parse(fs.readFileSync(path.join(tmpDir, 'config.json'), 'utf8'));
    assert.equal(diskConfig.lastSeenReleaseNoticeVersion, '1.0.2');
    assert.equal(diskConfig.skin, 'fruity');

    // 3d. 同会话二次打开控制面板不重弹
    const secondSyncSameSession = ctrl.syncFromState(firstOpenSnap);
    assert.equal(secondSyncSameSession.visible, false);
    assert.equal(secondSyncSameSession.justOpened, false);

    // 3e. 模拟完全重启后再次打开控制面板：从磁盘读回 lastSeenReleaseNoticeVersion === '1.0.2'，绝不重弹
    const storage2 = new Storage({ adapter: createFileAdapter(fs, path, tmpDir) });
    const loadedAfterRestart = mainExports.sanitizeBusinessConfig(storage2.load());
    assert.equal(loadedAfterRestart.lastSeenReleaseNoticeVersion, '1.0.2');

    const afterRestartSnap = mainExports.buildReleaseNoticeSnapshot(loadedAfterRestart, {
      appVersion: '1.0.2',
      panelOpened: true,
    });
    assert.equal(afterRestartSnap.shouldAutoShow, false);

    const ctrlAfterRestart = panelModule.createReleaseNoticeController({ targetVersion: '1.0.2' });
    const restartSync = ctrlAfterRestart.syncFromState(afterRestartSnap);
    assert.equal(restartSync.visible, false);
    assert.equal(restartSync.justOpened, false);

    // 3f. 在「设置 → 关于」手动点击「查看更新公告」可随时复看，点击后再次关闭
    const manualOpen = ctrlAfterRestart.openManual();
    assert.equal(manualOpen.visible, true);
    assert.equal(manualOpen.justOpened, true);
    assert.equal(ctrlAfterRestart.isManualOpen(), true);
    const manualClose = ctrlAfterRestart.dismiss();
    assert.equal(manualClose.visible, false);
    assert.equal(manualClose.justClosed, true);
    assert.equal(manualClose.shouldPersist, false, 'already seen version does not need redundant disk write');

    // 3g. 非法版本号拒绝落盘
    const badRes = mainExports.handleMarkReleaseNoticeSeenInMain(
      { version: 'not-a-semver' },
      { configDir: tmpDir }
    );
    assert.equal(badRes.ok, false);
    assert.equal(badRes.reason, 'invalid_version');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Batch7C-3: 原版羊皮纸覆盖层结构、三段结构文案、设置复看入口、音效与层级不抢占拖拽/关闭按钮', () => {
  const html = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  const panelPreload = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

  // 1. 覆盖层 DOM、撕边羊皮纸 + 双图钉 + 中央大字标语 + 设置关于页复看入口（无 <img> 插画）
  assert.ok(html.includes('id="release-notice-overlay"'));
  assert.ok(html.includes('id="release-notice-sheet"'));
  assert.ok(html.includes('class="release-notice-sheet-bg"'));
  assert.ok(html.includes('id="bm-release-notice-title"'));
  assert.ok(html.includes('id="bm-release-notice-hero"'));
  assert.equal(html.includes('v102_announce_art.png'), false, 'release notice must no longer embed art image');
  assert.ok(html.includes('id="btn-release-notice"'));
  assert.ok(html.includes('data-bm-static="查看更新公告"'));

  // 2. 全部文案均走原版 BMFont (data-bm-static)，顺序严格：顶部强提醒 < 中央原版大字标语 < 正文摘要 < 文末彩蛋提示
  const overlayMatch = html.match(/<section[\s\S]*?id="release-notice-overlay"[\s\S]*?<\/section>/);
  assert.ok(overlayMatch, 'panel.html must contain #release-notice-overlay section');
  const overlayHtml = overlayMatch[0];
  assert.doesNotMatch(overlayHtml, /<img\b/i, 'release notice overlay must not contain <img>');

  const idxAlert = overlayHtml.indexOf('id="release-notice-alert"');
  const idxHero = overlayHtml.indexOf('id="release-notice-hero"');
  const idxSummary = overlayHtml.indexOf('id="release-notice-summary"');
  const idxEaster = overlayHtml.indexOf('id="release-notice-easter"');
  assert.ok(
    idxAlert > 0 && idxHero > idxAlert && idxSummary > idxHero && idxEaster > idxSummary,
    'release notice sections must be ordered: top alert -> center hero -> summary -> footer easter hint'
  );

  // 中央原版大字标语
  assert.ok(
    overlayHtml.includes('data-bm-static="“全新内容”已出现在桌面！"'),
    'center hero must display exact BMFont headline'
  );

  // 顶部强提醒（原版 BMFont 红字）
  assert.ok(overlayHtml.includes('id="bm-release-notice-alert-1"'));
  assert.ok(overlayHtml.includes('id="bm-release-notice-alert-2"'));
  assert.ok(overlayHtml.includes('data-bm-static="! 老用户升级请先点 [设置 -> 补全素材]"'));
  assert.ok(overlayHtml.includes('data-bm-static="补齐 77 项新素材 (68->145), 否则部分新道具/音效缺失"'));

  // 精简正文说明（原版 BMFont）
  assert.ok(overlayHtml.includes('id="bm-release-notice-summary"'));
  assert.ok(
    overlayHtml.includes('data-bm-static="50 种药丸与大药丸、44 张塔罗/逆位塔罗、多种新增掉落物"'),
    'summary must use exact concise BMFont copy'
  );

  // 文末彩蛋提示（原版 BMFont）
  assert.ok(overlayHtml.includes('id="bm-release-notice-easter"'));
  assert.ok(
    overlayHtml.includes('data-bm-static="点击7下版本号有神秘小彩蛋~"'),
    'footer easter egg hint must match exact BMFont copy'
  );

  // 2b. 养成状态三栏低状态 (<30)：取消橙色边框/底色，仅在数值右侧显示原版 BMFont 红色感叹号
  assert.ok(html.includes('id="bm-warn-vitality"'));
  assert.ok(html.includes('id="bm-warn-fullness"'));
  assert.ok(html.includes('id="bm-warn-mood"'));
  assert.match(css, /\.heart-col\.stat-warn\s*\{\s*background:\s*transparent;\s*box-shadow:\s*none;\s*\}/);
  assert.match(css, /\.stat-warn-mark\s*\{[\s\S]*?margin-left:\s*5px;/);
  assert.equal(panelJs.includes('#ea580c'), false, 'low-stat orange highlight must be removed');
  assert.match(panelJs, /paintBmText\(markCanvas,\s*'!'/);

  // 3. CSS 层级与羊皮纸复用：z-index: 23 低于顶部拖拽区(25)、关闭 ×(35) 与调试台(24)
  assert.match(
    css,
    /\.release-notice-overlay\s*\{[\s\S]*?z-index:\s*23;[\s\S]*?-webkit-app-region:\s*no-drag;/
  );
  assert.match(
    css,
    /\.release-notice-sheet-bg\s*\{[\s\S]*?border-image-source:\s*var\(--ui-paper-blank-url\);/
  );
  assert.match(css, /\.release-notice-shadow\s*\{[\s\S]*?var\(--raw-menushadow,\s*none\)/);
  assert.match(css, /\.release-notice-hero\s*\{[\s\S]*?justify-content:\s*center;/);
  assert.match(css, /\.paper-drag-strip\s*\{[\s\S]*?z-index:\s*25;[\s\S]*?-webkit-app-region:\s*drag;/);
  assert.match(css, /\.close-doodle-btn\s*\{[\s\S]*?z-index:\s*35;[\s\S]*?-webkit-app-region:\s*no-drag;/);

  // 4. 遮罩/纸面点击关闭 + 音效播放 + preload/main IPC 接线
  assert.match(panelJs, /releaseNoticeOverlayEl\.addEventListener\('click',\s*\(\)\s*=>\s*\{\s*dismissReleaseNotice\(\);/);
  assert.match(panelJs, /function openReleaseNoticeManual\([\s\S]*?playUiSfx\('paper_in'\);/);
  assert.match(panelJs, /function dismissReleaseNotice\([\s\S]*?playUiSfx\('paper_out'\);/);
  assert.ok(panelPreload.includes("RELEASE_NOTICE_MARK_SEEN: 'baby-plum:release-notice-mark-seen'"));
  assert.match(panelPreload, /\bmarkReleaseNoticeSeen\s*\(/);
  assert.ok(mainSrc.includes("RELEASE_NOTICE_MARK_SEEN: 'baby-plum:release-notice-mark-seen'"));
  assert.ok(mainSrc.includes('ipcMain.handle(CHANNELS.RELEASE_NOTICE_MARK_SEEN'));
});

test('Batch7C-4: 红线复核（manifest 145 项锁定、19876 正式包双保险零监听、调试台拖拽修复完好）', () => {
  // 1. src/core/isaac_asset_manifest.js 严格 68 + 95 = 163 项（v1.0.3 Batch 2B）
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 95);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);

  // 2. 127.0.0.1:19876 正式包零监听双保险完好
  const packagedOpts = {
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1', BABY_PLUM_DEV_TRIGGER_PORT: '19876' },
  };
  assert.equal(mainExports.isDevTriggersAllowed(packagedOpts), false);
  assert.equal(mainExports.startDevTriggerHttpServer(Object.assign({ port: 0 }, packagedOpts)), null);

  // 3. 调试台拖拽修复（外框/纸面 drag + 交互控件 no-drag）完好保留
  const css = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  assert.match(css, /\.debug-console-red-parchment\s*\{[\s\S]*?-webkit-app-region:\s*drag;/);
  assert.match(css, /\.debug-sheet\s*\{[\s\S]*?-webkit-app-region:\s*drag;/);
  assert.match(css, /\.debug-opt-btn\s*\{[\s\S]*?-webkit-app-region:\s*no-drag;/);
  assert.match(css, /\.debug-paper-input\s*\{[\s\S]*?-webkit-app-region:\s*no-drag;/);
});

test('Batch7C-5: 方案B「桌面掉落」彻底零掉落零自动入账 + 跨版本冲突修复（泪弹开关/20连击破清场/休眠离线衰减保底15）', () => {
  const html = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

  // 1. 方案 B：设置页改名「桌面掉落」；关闭时 onSpawnCoin / triggerV102ActionRoll / spawnV102Drop(!isDev) 零掉落零自动入账，热切关闭全池清场
  assert.ok(html.includes('data-bm-static="桌面掉落"'));
  assert.ok(html.includes('aria-label="桌面掉落"'));
  assert.match(appSrc, /onSpawnCoin:\s*\(spec\)\s*=>\s*\{[\s\S]{0,180}if\s*\(!coinDropEnabled\)\s*return;/);
  assert.match(appSrc, /function triggerV102ActionRoll\([\s\S]{0,120}if\s*\(!coinDropEnabled\s*\|\|/);
  assert.match(appSrc, /if\s*\(!isDev\s*&&\s*!coinDropEnabled\)\s*\{\s*return false;\s*\}/);
  assert.equal(appSrc.includes('coin_drop_disabled_burst_'), false, 'Plan B must not auto-credit golden penny when drops are off');
  assert.equal(appSrc.includes('coin_drop_disabled_auto'), false, 'Plan B must not auto-credit lucky penny when drops are off');
  assert.match(
    appSrc,
    /if\s*\(prevCoinDrop\s*&&\s*!coinDropEnabled\)\s*\{[\s\S]*?coinPool\.clear\(\)[\s\S]*?cardPool\.clear\(\)[\s\S]*?pillPool\.clear\(\)[\s\S]*?specialDropPool\.clear\(\)[\s\S]*?companionPool\.clear\(\)[\s\S]*?bombPool\.clear\(\)[\s\S]*?clearActiveChestLootTimers\(\)/
  );

  // 2. 冲突修复：tears_enabled=false 时，卡牌/药丸泪弹与血渍同步尊重开关
  assert.match(appSrc, /function emitCardTears\(spec\)\s*\{\s*if\s*\(!tearsEnabled\s*\|\|/);
  const bloodStainGuards = appSrc.match(/spawnBloodStain\([^)]*\)\s*\{\s*if\s*\(!tearsEnabled\s*\|\|\s*!bulletPool\)\s*return;/g) || [];
  assert.equal(bloodStainGuards.length, 2, 'both card and pill spawnBloodStain must respect tearsEnabled');

  // 3. 冲突修复：20 连点击破隐藏彩蛋（egg:defeat）清理瞬态卡牌/药丸演出与箱子错峰定时器
  assert.match(
    appSrc,
    /eventBus\.on\('egg:defeat'[\s\S]*?clearActiveChestLootTimers\(\)[\s\S]*?resetTransientCardEffects[\s\S]*?resetTransientPillEffects/
  );

  // 4. 冲突修复：休眠/锁屏/收起态暂停在线衰减，唤醒后按离线速率（-6/-5/-4，保底 15）结算而非在线速率扣穿至 0
  const pausedTick = mainExports.runOnlineCareDecayTickInMain({
    isPaused: true,
    dryRun: true,
    config: { economy: { fullness: 80, vitality: 80, mood: 80 } },
  });
  assert.equal(pausedTick.ok, true);
  assert.equal(pausedTick.skipped, true);
  assert.equal(pausedTick.changed, false);

  const baseTs = new Date(2026, 11, 28, 12, 0, 0).getTime();
  // 12h 休眠：按离线速率 -6/-5/-4（保底 15）得 15 / 20 / 32，而非在线速率扣成 0 / 0 / 0
  const wake12h = mainExports.resumeOnlineCareDecayAfterSleepOrLock(baseTs + 12 * 3600000, {
    pausedSince: baseTs,
    dryRun: true,
    config: { economy: { fullness: 80, vitality: 80, mood: 80, last_care_ts: baseTs } },
  });
  assert.equal(wake12h.ok, true);
  assert.equal(wake12h.appliedOffline, true);
  assert.equal(wake12h.economy.fullness, 15, '12h sleep fullness must clamp at offline floor 15');
  assert.equal(wake12h.economy.vitality, 20, '12h sleep vitality drops by offline -5/h (80 -> 20)');
  assert.equal(wake12h.economy.mood, 32, '12h sleep mood drops by offline -4/h (80 -> 32)');

  // 24h 超长休眠：三项全部稳稳卡在离线保底 15，绝不扣至 0
  const wake24h = mainExports.resumeOnlineCareDecayAfterSleepOrLock(baseTs + 24 * 3600000, {
    pausedSince: baseTs,
    dryRun: true,
    config: { economy: { fullness: 80, vitality: 80, mood: 80, last_care_ts: baseTs } },
  });
  assert.equal(wake24h.economy.fullness, 15);
  assert.equal(wake24h.economy.vitality, 15);
  assert.equal(wake24h.economy.mood, 15);
});
