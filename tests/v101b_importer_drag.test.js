'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const mainMod = require('../main.js');
const { EventBus } = require('../src/core/event_bus.js');
const { InputRouter } = require('../src/pet/input_router.js');
const { PetStateMachine, MICRO_EXPRESSION_IDS } = require('../src/pet/state_machine.js');
const spriteLoaderMod = require('../src/pet/sprite_loader.js');
const itemCatalogCore = require('../src/core/item_catalog.js');
const pngCodec = require('../src/core/png_codec.js');
const rebuilders = require('../src/core/isaac_rebuilders.js');
const manifest = require('../src/core/isaac_asset_manifest.js');
const importer = require('../src/core/isaac_importer.js');
const panelMod = require('../src/panel/panel.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFileDeep(absPath, content) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content);
}

function makeSolidPng(width, height, r, g, b, a = 255) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return pngCodec.encodePngRgba(width, height, rgba);
}

const MINIMAL_BOSS_ANM2 = `
<AnimatedActor>
  <Info Fps="30" />
  <Content>
    <Spritesheets><Spritesheet Path="babyplum.png" Id="0" /></Spritesheets>
    <Layers><Layer Name="body" Id="0" SpritesheetId="0" /></Layers>
    <Events />
  </Content>
  <Animations DefaultAnimation="Idle">
    <Animation Name="Idle" FrameNum="8" Loop="true">
      <RootAnimation><Frame XPosition="0" YPosition="0" Delay="8" Visible="true" /></RootAnimation>
      <LayerAnimations>
        <LayerAnimation LayerId="0" Visible="true">
          <Frame XPosition="0" YPosition="0" XPivot="32" YPivot="60" XCrop="0" YCrop="128" Width="64" Height="64" XScale="100" YScale="100" Delay="4" Visible="true" />
          <Frame XPosition="0" YPosition="0" XPivot="32" YPivot="60" XCrop="64" YCrop="128" Width="64" Height="64" XScale="100" YScale="100" Delay="4" Visible="true" />
        </LayerAnimation>
      </LayerAnimations>
    </Animation>
  </Animations>
</AnimatedActor>
`;

const MINIMAL_FAMILIAR_ANM2 = `
<AnimatedActor>
  <Info Fps="30" />
  <Content>
    <Spritesheets><Spritesheet Path="familiar_fruityplum.png" Id="0" /></Spritesheets>
    <Layers><Layer Name="body" Id="0" SpritesheetId="0" /></Layers>
    <Events />
  </Content>
  <Animations DefaultAnimation="Fly">
    <Animation Name="Fly" FrameNum="8" Loop="true">
      <RootAnimation><Frame XPosition="0" YPosition="0" Delay="8" Visible="true" /></RootAnimation>
      <LayerAnimations>
        <LayerAnimation LayerId="0" Visible="true">
          <Frame XPosition="0" YPosition="-16" XPivot="16" YPivot="16" XCrop="0" YCrop="0" Width="32" Height="32" XScale="100" YScale="100" Delay="4" Visible="true" />
          <Frame XPosition="0" YPosition="-16" XPivot="16" YPivot="16" XCrop="32" YCrop="0" Width="32" Height="32" XScale="100" YScale="100" Delay="4" Visible="true" />
        </LayerAnimation>
      </LayerAnimations>
    </Animation>
  </Animations>
</AnimatedActor>
`;

test('v1.0.1-B-1 拖拽越阈值触发不重复喂食动作池、拖拽期持续保持且不被静态待机覆盖、松手/甩飞正常恢复、单击/三连击/右键不误触', () => {
  const bus = new EventBus();
  let fakeNow = 1000;
  let seq = 0;
  const fixedRng = () => {
    seq = (seq + 1) % 7;
    return seq / 7;
  };

  const sm = new PetStateMachine({
    eventBus: bus,
    enableSkills: true,
    now: () => fakeNow,
    rng: fixedRng,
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

  // 1. 普通单击（位移 2px <= 5px）不触发拖拽表情
  router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 1, timestamp: fakeNow });
  router.handlePointerMove({ x: 402, y: 300, pointerId: 1, buttons: 1, timestamp: fakeNow + 10 });
  router.handlePointerUp({ x: 402, y: 300, button: 0, pointerId: 1, timestamp: fakeNow + 20 });
  assert.equal(sm.getDragExpression(), null);
  assert.equal(sm.getLastDragActionId(), null);

  // 2. 右键按下不触发拖拽表情
  router.handlePointerDown({ x: 400, y: 300, button: 2, pointerId: 2, timestamp: fakeNow + 50 });
  router.handlePointerUp({ x: 400, y: 300, button: 2, pointerId: 2, timestamp: fakeNow + 70 });
  assert.equal(sm.getDragExpression(), null);
  assert.equal(sm.getLastDragActionId(), null);

  // 3. 三连击滑移不触发拖拽表情
  for (let i = 0; i < 3; i += 1) {
    fakeNow += 30;
    router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 10 + i, timestamp: fakeNow });
    router.handlePointerUp({ x: 400, y: 300, button: 0, pointerId: 10 + i, timestamp: fakeNow + 10 });
  }
  assert.equal(sm.getState(), 'spin');
  assert.equal(sm.getDragExpression(), null);
  assert.equal(sm.getLastDragActionId(), null);
  sm.interrupt('test-reset', fakeNow + 100);
  assert.equal(sm.getState(), 'idle');

  // 4. 越过拖拽阈值（20px > 5px）触发喂食动作池表情，并在连续 120 帧渲染更新中持续保持不被覆盖
  const bossAnm2 = spriteLoaderMod.parseAnm2Xml(MINIMAL_BOSS_ANM2);
  const famAnm2 = spriteLoaderMod.parseAnm2Xml(MINIMAL_FAMILIAR_ANM2);
  const bossSkin = spriteLoaderMod.DEFAULT_SKINS_MANIFEST.skins[0];
  const famSkin = spriteLoaderMod.DEFAULT_SKINS_MANIFEST.skins[2];

  fakeNow = 2000;
  router.handlePointerDown({ x: 400, y: 300, button: 0, pointerId: 20, timestamp: fakeNow });
  router.handlePointerMove({ x: 420, y: 300, pointerId: 20, buttons: 1, timestamp: fakeNow + 16 });
  assert.equal(sm.getState(), 'dragging');

  const firstExpr = sm.getDragExpression();
  assert.ok(firstExpr, 'drag_start must activate a drag expression');
  assert.ok(MICRO_EXPRESSION_IDS.includes(firstExpr.id), `actionId ${firstExpr.id} must be from feed pool`);
  assert.equal(sm.getAnimationState().microExpression.id, firstExpr.id);

  // 推进 120 帧（3.6 秒）：拖拽表情必须始终保持且驱动真实裁切帧，绝不被静态 Idle 覆盖
  for (let f = 0; f < 120; f += 1) {
    fakeNow += 30;
    sm.update(30, fakeNow);
    const animState = sm.getAnimationState();
    assert.equal(sm.getState(), 'dragging');
    assert.ok(animState.microExpression, `frame ${f} lost drag microExpression`);
    assert.equal(animState.microExpression.id, firstExpr.id);

    const sampledBoss = spriteLoaderMod.sampleSkinFrameFromData(bossSkin, bossAnm2, famAnm2, animState.name, animState.tick, {
      microExpression: animState.microExpression,
    });
    assert.equal(sampledBoss.microExpressionId, firstExpr.id);

    const sampledFam = spriteLoaderMod.sampleSkinFrameFromData(famSkin, bossAnm2, famAnm2, animState.name, animState.tick, {
      microExpression: animState.microExpression,
    });
    assert.equal(sampledFam.microExpressionId, firstExpr.id);
  }

  // 5. 普通松手回落 idle：自然退出拖拽表情，不滞留状态
  router.handlePointerUp({ x: 420, y: 300, button: 0, pointerId: 20, timestamp: fakeNow + 100 });
  assert.equal(sm.getState(), 'idle');
  assert.equal(sm.getDragExpression(), null);
  assert.equal(sm.getAnimationState().microExpression, null);

  // 6. 连续 20 次拖拽：严格不与上一次重复
  let prevId = firstExpr.id;
  for (let k = 0; k < 20; k += 1) {
    fakeNow += 200;
    bus.emit('pet:drag_start', { x: 400 + k, y: 300, timestamp: fakeNow });
    const expr = sm.getDragExpression();
    assert.ok(expr && MICRO_EXPRESSION_IDS.includes(expr.id));
    assert.notEqual(expr.id, prevId, `drag #${k} repeated previous action ${prevId}`);
    prevId = expr.id;
    bus.emit('pet:drag_end', { x: 400 + k, y: 300, timestamp: fakeNow + 50 });
    assert.equal(sm.getState(), 'idle');
    assert.equal(sm.getDragExpression(), null);
  }

  // 7. 拖拽后甩飞（pet:drag_end -> pet:flick）：自然退出拖拽表情并进入 bounce
  fakeNow += 200;
  bus.emit('pet:drag_start', { x: 400, y: 300, timestamp: fakeNow });
  assert.ok(sm.getDragExpression() !== null);
  bus.emit('pet:drag_end', { x: 520, y: 300, timestamp: fakeNow + 40 });
  bus.emit('pet:flick', { x: 520, y: 300, vx: 1200, vy: -300, speed: 1236, timestamp: fakeNow + 40 });
  assert.equal(sm.getState(), 'bounce');
  assert.equal(sm.getDragExpression(), null);
  assert.equal(sm.getAnimationState().microExpression, null);

  router.destroy();
  sm.destroy();
});

test('v1.0.1-B-2 Steam libraryfolders.vdf 解析、appmanifest_250900 探测、进程互斥、忏悔校验与 3GB 空间拦截', () => {
  const sampleVdf = `
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
    "apps"
    {
      "730"   "123"
    }
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
    "apps"
    {
      "250900" "987654321"
    }
  }
}
`;
  const libs = importer.parseLibraryFoldersVdf(sampleVdf);
  assert.deepEqual(libs, ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);

  // 兼容旧版数字键 VDF
  const legacyVdf = `"LibraryFolders" { "1" "E:\\\\Games\\\\SteamLib" }`;
  assert.deepEqual(importer.parseLibraryFoldersVdf(legacyVdf), ['E:\\Games\\SteamLib']);

  // 端到端模拟 Steam 目录探测
  const tmp = makeTempDir('baby-plum-v101b-steam-');
  try {
    const steamRoot = path.join(tmp, 'Steam');
    const secondLib = path.join(tmp, 'SteamLibrary');
    const gameDir = path.join(secondLib, 'steamapps', 'common', 'The Binding of Isaac Rebirth');
    writeFileDeep(
      path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
      `"libraryfolders" { "0" { "path" "${steamRoot.replace(/\\/g, '\\\\')}" } "1" { "path" "${secondLib.replace(/\\/g, '\\\\')}" } }`
    );
    writeFileDeep(
      path.join(secondLib, 'steamapps', 'appmanifest_250900.acf'),
      `"AppState" { "appid" "250900" "installdir" "The Binding of Isaac Rebirth" }`
    );
    writeFileDeep(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'FAKE_A');
    writeFileDeep(path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe'), 'FAKE_EXE');

    const detected = importer.detectIsaacGameDir({ steamRoots: [steamRoot] });
    assert.equal(detected.found, true);
    assert.equal(detected.gameDir, gameDir);

    // 护栏 1：进程互斥拦截 isaac-ng.exe 与 ResourceExtractor.exe
    const procIsaac = importer.checkRunningIsaacProcesses({ processNames: ['explorer.exe', 'isaac-ng.exe'] });
    assert.equal(procIsaac.blocked, true);
    assert.equal(procIsaac.code, 'game_running');
    assert.ok(procIsaac.message.includes('完全关闭'));

    const procExt = importer.checkRunningIsaacProcesses({ processNames: ['ResourceExtractor.exe'] });
    assert.equal(procExt.blocked, true);

    const procClean = importer.checkRunningIsaacProcesses({ processNames: ['explorer.exe', 'node.exe'] });
    assert.equal(procClean.blocked, false);

    // 护栏 2：正版《忏悔》校验（不以 resources-dlc3 是否存在为依据）
    const repOk = importer.validateRepentanceGameDir(gameDir);
    assert.equal(repOk.ok, true);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources-dlc3')), false);

    // 删除 repentance.a 后明确拦截
    fs.unlinkSync(path.join(gameDir, 'resources', 'packed', 'repentance.a'));
    const repMissing = importer.validateRepentanceGameDir(gameDir);
    assert.equal(repMissing.ok, false);
    assert.equal(repMissing.code, 'repentance_missing');

    // 护栏 4：可用空间 < 3 GB 拦截
    const lowSpace = importer.checkDiskSpaceAndWritePermission(gameDir, {
      getFreeDiskSpaceBytes: () => 2.5 * 1024 * 1024 * 1024,
    });
    assert.equal(lowSpace.ok, false);
    assert.equal(lowSpace.code, 'insufficient_disk_space');

    const enoughSpace = importer.checkDiskSpaceAndWritePermission(gameDir, {
      getFreeDiskSpaceBytes: () => 10 * 1024 * 1024 * 1024,
    });
    assert.equal(enoughSpace.ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.0.1-B-3 解包前快照差分清理、绝对黑名单不可绕过、崩溃恢复日志与原子替换失败回滚', () => {
  const tmp = makeTempDir('baby-plum-v101b-safety-');
  try {
    const gameDir = path.join(tmp, 'IsaacGame');
    const userDataDir = path.join(tmp, 'UserData');

    // 既有受保护文件与普通既有文件
    writeFileDeep(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'PACKED_A');
    writeFileDeep(path.join(gameDir, 'resources', 'scripts', 'main.lua'), 'SCRIPT');
    writeFileDeep(path.join(gameDir, 'resources', 'preexisting_user.txt'), 'KEEP_ME');
    writeFileDeep(path.join(gameDir, 'resources', 'legacy.a'), 'EXISTING_ROOT_A');
    writeFileDeep(path.join(gameDir, 'mods', 'my_mod', 'main.lua'), 'MOD');
    writeFileDeep(path.join(gameDir, 'data', 'save.dat'), 'SAVE');
    writeFileDeep(path.join(gameDir, 'Documents', 'options.ini'), 'OPT');
    writeFileDeep(path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe'), 'EXE');

    // 黑名单绝对保护断言
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'resources', 'packed', 'repentance.a')), true);
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'resources', 'scripts', 'main.lua')), true);
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'resources', 'stray.a')), true);
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'mods', 'my_mod', 'main.lua')), true);
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'data', 'save.dat')), true);
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'Documents', 'options.ini')), true);
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe')), true);
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'resources', 'gfx', 'babyplum.png')), false);
    assert.equal(importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'resources-dlc3', 'items.xml')), false);

    // 1. 捕获解包前快照并写入恢复日志
    const snapshot = importer.capturePreExtractSnapshot(gameDir);
    const logPath = importer.getRecoveryLogPath(userDataDir);
    importer.saveRecoveryLog(logPath, snapshot);
    assert.equal(fs.existsSync(logPath), true);

    // 2. 模拟解包器写入新增临时文件（含 resources、resources-dlc3、resources.zh）
    writeFileDeep(path.join(gameDir, 'resources', 'gfx', 'bosses', 'babyplum.png'), 'TEMP1');
    writeFileDeep(path.join(gameDir, 'resources', 'keeper.a'), 'TEMP_NESTED_A1');
    writeFileDeep(path.join(gameDir, 'resources', 'secret.a'), 'TEMP_NESTED_A2');
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'items.xml'), 'TEMP2');
    writeFileDeep(path.join(gameDir, 'resources.zh', 'font', 'test.fnt'), 'TEMP3');

    // 3. 崩溃恢复：若游戏正在运行则安全跳过不清理
    const skipWhileRunning = importer.recoverFromCrashLog({
      userDataDir,
      processNames: ['isaac-ng.exe'],
    });
    assert.equal(skipWhileRunning.recovered, false);
    assert.equal(skipWhileRunning.reason, 'game_running');
    assert.equal(fs.existsSync(logPath), true);

    // 4. 游戏未运行时执行崩溃恢复：新增文件与新增空目录全清，所有既有/黑名单文件毫发无损，恢复日志清除
    const recovered = importer.recoverFromCrashLog({
      userDataDir,
      processNames: [],
    });
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.removedFiles, 5);
    assert.equal(fs.existsSync(logPath), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'gfx')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'keeper.a')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'secret.a')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources-dlc3')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources.zh')), false);
    // 既有文件与受保护目录 100% 完好（含既有 .a 与 packed 档案）
    assert.equal(fs.readFileSync(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'utf8'), 'PACKED_A');
    assert.equal(fs.readFileSync(path.join(gameDir, 'resources', 'legacy.a'), 'utf8'), 'EXISTING_ROOT_A');
    assert.equal(fs.readFileSync(path.join(gameDir, 'resources', 'scripts', 'main.lua'), 'utf8'), 'SCRIPT');
    assert.equal(fs.readFileSync(path.join(gameDir, 'resources', 'preexisting_user.txt'), 'utf8'), 'KEEP_ME');
    assert.equal(fs.readFileSync(path.join(gameDir, 'mods', 'my_mod', 'main.lua'), 'utf8'), 'MOD');
    assert.equal(fs.readFileSync(path.join(gameDir, 'data', 'save.dat'), 'utf8'), 'SAVE');
    assert.equal(fs.readFileSync(path.join(gameDir, 'Documents', 'options.ini'), 'utf8'), 'OPT');

    // 5. 暂存原子替换失败回滚：模拟第二次 renameSync 失败时，原有 raw 必须无损恢复
    const rawTarget = path.join(userDataDir, 'assets', 'raw');
    const rawStaging = path.join(userDataDir, 'assets', 'raw.__staging__');
    writeFileDeep(path.join(rawTarget, 'original.txt'), 'ORIGINAL_ASSET');
    writeFileDeep(path.join(rawStaging, 'new.txt'), 'NEW_ASSET');

    let renameCall = 0;
    const fakeFs = Object.assign({}, fs, {
      renameSync(from, to) {
        renameCall += 1;
        if (renameCall === 2) {
          throw new Error('EPERM simulated commit failure');
        }
        return fs.renameSync(from, to);
      },
    });

    assert.throws(
      () => importer.commitStagingAtomically({ stagingDir: rawStaging, targetDir: rawTarget, fs: fakeFs }),
      /原子替换素材目录失败/
    );
    assert.equal(fs.readFileSync(path.join(rawTarget, 'original.txt'), 'utf8'), 'ORIGINAL_ASSET');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.0.1-B-4 纯 Node 道具目录 JSON 重建、1024×736 道具图集 PNG 无损拼接、溜溜笛清理与谵妄白化兜底', () => {
  const sampleItemsXml = `
<items gfxroot="gfx/items/" version="1">
  <passive id="335" name="#THE_SOUL_NAME" description="#THE_SOUL_DESCRIPTION" gfx="Collectibles_335_TheSoul.png" />
  <passive id="1" name="#THE_SAD_ONION_NAME" description="#THE_SAD_ONION_DESCRIPTION" gfx="Collectibles_001_TheSadOnion.png" />
  <active id="650" name="#PLUM_FLUTE_NAME" description="#PLUM_FLUTE_DESCRIPTION" gfx="collectibles_650_plumflute.png" />
  <trinket id="1" name="#TRINKET_IGNORE" description="#TRINKET_DESC" gfx="trinket_001.png" />
</items>
`;
  const sampleMetaXml = `
<items>
  <item id="1" quality="3" tags="summonable tearsup" />
  <item id="335" quality="3" tags="angel" />
  <item id="650" quality="2" tags="offensive" />
  <trinket id="1" quality="0" />
</items>
`;
  const sampleSta = `
<stringtable>
  <languages>
    <language id="21" index="0" name="Key" />
    <language id="0" index="1" name="English" />
    <language id="2" index="2" name="Japanese" />
    <language id="11" index="3" name="Korean" />
    <language id="13" index="4" name="Chinese (Simple)" />
    <language id="10" index="5" name="Russian" />
  </languages>
  <category name="Players">
    <key name="THE_SOUL_NAME">
      <string>The Soul (Player)</string>
      <string>jp</string>
      <string>kr</string>
      <string>遗骸之魂</string>
    </key>
  </category>
  <category name="Items">
    <key name="THE_SAD_ONION_NAME">
      <string>The Sad Onion</string><string>jp</string><string>kr</string><string>悲伤洋葱</string>
    </key>
    <key name="THE_SAD_ONION_DESCRIPTION">
      <string>Tears up</string><string>jp</string><string>kr</string><string>射速上升</string>
    </key>
    <key name="THE_SOUL_NAME">
      <string>The Soul</string><string>jp</string><string>kr</string><string>灵魂</string>
    </key>
    <key name="THE_SOUL_DESCRIPTION">
      <string>I am rubber, you are glue</string><string>jp</string><string>kr</string><string>弹开子弹</string>
    </key>
    <key name="PLUM_FLUTE_NAME">
      <string>Plum Flute</string><string>jp</string><string>kr</string><string>糖梅溜溜笛</string>
    </key>
    <key name="PLUM_FLUTE_DESCRIPTION">
      <string>Playtime!</string><string>jp</string><string>kr</string><string>玩耍时间！</string>
    </key>
  </category>
</stringtable>
`;

  const catalog = rebuilders.buildItemsCatalog({
    itemsXml: sampleItemsXml,
    metadataXml: sampleMetaXml,
    stringtableSta: sampleSta,
  });

  assert.equal(catalog.schema_version, 2);
  assert.equal(catalog.items.length, 3);
  assert.deepEqual(
    catalog.items.map((x) => x.id),
    [1, 335, 650]
  );
  // 严格区分 Items vs Players 分类同名键冲突
  assert.equal(catalog.items[0].name_en, 'The Sad Onion');
  assert.equal(catalog.items[0].description_en, 'Tears up');
  assert.equal(catalog.items[0].name_zh, '悲伤洋葱');
  assert.equal(catalog.items[0].quality, 3);
  assert.equal(catalog.items[0].atlas_x, 0);
  assert.equal(catalog.items[0].atlas_y, 0);
  assert.equal(catalog.items[1].name_zh, '灵魂');
  assert.equal(catalog.items[2].name_zh, '糖梅溜溜笛');
  assert.equal(catalog.items[2].atlas_col, 2);
  assert.equal(catalog.items[2].atlas_x, 64);

  // item_catalog.js 100% 兼容消费
  const runtimeCat = itemCatalogCore.buildCatalogFromData(catalog, { source: 'file' });
  assert.equal(runtimeCat.items.length, 3);
  assert.equal(runtimeCat.byId.get(335).name_zh, '灵魂');

  // 拼接 1024×736 道具图集并逐像素验证每个槽位与尾格透明
  const iconBuffers = new Map([
    [1, makeSolidPng(32, 32, 220, 40, 60, 255)],
    [335, makeSolidPng(32, 32, 40, 180, 240, 255)],
    [650, makeSolidPng(32, 32, 240, 140, 190, 255)],
  ]);

  const atlasRes = rebuilders.stitchItemsAtlasPng({
    catalog,
    resolveIconBuffer: (item) => iconBuffers.get(item.id) || null,
  });
  assert.equal(atlasRes.width, 1024);
  assert.equal(atlasRes.height, 736);
  assert.equal(atlasRes.stitchedCount, 3);
  assert.equal(atlasRes.missingIcons.length, 0);

  const decodedAtlas = pngCodec.decodePng(atlasRes.pngBuffer);
  assert.equal(decodedAtlas.width, 1024);
  assert.equal(decodedAtlas.height, 736);
  assert.equal(decodedAtlas.colorType, 6);

  const pxAt = (x, y) => {
    const off = (y * decodedAtlas.width + x) * 4;
    return [decodedAtlas.rgba[off], decodedAtlas.rgba[off + 1], decodedAtlas.rgba[off + 2], decodedAtlas.rgba[off + 3]];
  };
  assert.deepEqual(pxAt(0, 0), [220, 40, 60, 255]);
  assert.deepEqual(pxAt(32, 0), [40, 180, 240, 255]);
  assert.deepEqual(pxAt(64, 0), [240, 140, 190, 255]);
  // 未用尾部格子严格全透明 RGBA(0,0,0,0)
  assert.deepEqual(pxAt(96, 0), [0, 0, 0, 0]);
  assert.deepEqual(pxAt(1023, 735), [0, 0, 0, 0]);

  // 溜溜笛清理居中 + 谵妄白化兜底（保透明通道与深色描边）
  const fluteRgba = new Uint8Array(32 * 32 * 4);
  // 画 1 个暗描边像素 + 1 个粉体像素，并留周围透明
  const setPx = (arr, w, x, y, r, g, b, a) => {
    const o = (y * w + x) * 4;
    arr[o] = r;
    arr[o + 1] = g;
    arr[o + 2] = b;
    arr[o + 3] = a;
  };
  setPx(fluteRgba, 32, 2, 2, 10, 10, 10, 255);
  setPx(fluteRgba, 32, 3, 2, 224, 108, 159, 255);
  const fluteClean = pngCodec.decodePng(rebuilders.buildPlumFluteCleanPng(pngCodec.encodePngRgba(32, 32, fluteRgba)));
  assert.equal(fluteClean.width, 32);
  assert.equal(fluteClean.height, 32);
  // 原在 (2,2) 的 2x1 像素块应居中到 (15,15) 与 (16,15)
  assert.equal(fluteClean.rgba[(15 * 32 + 15) * 4 + 3], 255);
  assert.equal(fluteClean.rgba[(0 * 32 + 0) * 4 + 3], 0);

  const deliriumPng = pngCodec.decodePng(rebuilders.deriveDeliriumWhitenedPng(pngCodec.encodePngRgba(32, 32, fluteRgba)));
  assert.equal(deliriumPng.rgba[(0 * 32 + 0) * 4 + 3], 0, 'transparent pixels must remain alpha=0');
  const outlineOff = (2 * 32 + 2) * 4;
  const bodyOff = (2 * 32 + 3) * 4;
  assert.ok(deliriumPng.rgba[outlineOff] < 60, 'dark outline stays dark');
  assert.ok(deliriumPng.rgba[bodyOff] >= 200 && deliriumPng.rgba[bodyOff + 1] >= 200, 'body whitened to delirium cream');
});

test('v1.0.1-B-5 UI/托盘/IPC 契约与 BABY_PLUM_DISABLE_REPO_RAW_FALLBACK 隔离', () => {
  assert.equal(mainMod.CHANNELS.IMPORT_GET_STATE, 'baby-plum:import-get-state');
  assert.equal(mainMod.CHANNELS.IMPORT_START, 'baby-plum:import-start');
  assert.ok(manifest.REQUIRED_ACTIVE_FILES.length >= 68, `expected >=68 active files, got ${manifest.REQUIRED_ACTIVE_FILES.length}`);

  const preloadSrc = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  assert.ok(preloadSrc.includes('baby-plum:import-get-state'));
  assert.ok(preloadSrc.includes('baby-plum:import-start'));
  assert.match(preloadSrc, /\bgetImportState\s*\(/);
  assert.match(preloadSrc, /\bstartAssetImport\s*\(/);

  // 托盘菜单在「打开素材目录」旁镜像新增「导入以撒素材」
  const trayMenu = mainMod.buildTrayMenuTemplate({ spared: false, muted: false, platform: 'win32' });
  const labels = trayMenu.map((item) => item && item.label).filter(Boolean);
  const openIdx = labels.indexOf('打开素材目录');
  const importIdx = labels.indexOf('导入以撒素材');
  assert.ok(openIdx >= 0 && importIdx === openIdx + 1, `expected 导入以撒素材 right after 打开素材目录: ${labels}`);

  // 设置页按钮与红点契约
  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const settingsPane = panelHtml.match(/<section id="tab-settings"[\s\S]*?<\/section>/)[0];
  assert.ok(settingsPane.includes('id="btn-import-assets"'));
  assert.ok(settingsPane.includes('id="import-assets-dot"'));

  // 6 阶段进度与缺素材提示标记 UI 状态机
  assert.deepEqual(
    panelMod.resolveImportActionUi({ status: 'idle', running: false, assetsMissing: true }),
    {
      label: '导入素材',
      color: '#7d2922',
      disabled: false,
      showMissingDot: true,
      ariaLabel: '导入正版《以撒的结合》素材（当前缺少外置素材）',
    }
  );
  assert.equal(panelMod.resolveImportActionUi({ status: 'extracting', running: true, message: '解包中...' }).disabled, true);
  assert.equal(panelMod.resolveImportActionUi({ status: 'cleaning', running: true, message: '清理临时文件...' }).label, '清理临时文件...');
  assert.equal(panelMod.resolveImportActionUi({ status: 'done', running: true, message: '导入完成，正在重启...' }).label, '导入完成，正在重启...');

  // BABY_PLUM_DISABLE_REPO_RAW_FALLBACK=1 严格禁用 L2/L3 仓库回退
  const optsDisabled = mainMod.getRawAssetResolveOptions({
    env: { BABY_PLUM_DATA_DIR: 'C:\\Temp\\IsolatedData', BABY_PLUM_DISABLE_REPO_RAW_FALLBACK: '1' },
    appRootDir: ROOT,
    resourcesPath: 'C:\\FakeResources',
  });
  assert.equal(optsDisabled.userDataDir, path.resolve('C:\\Temp\\IsolatedData'));
  assert.equal(optsDisabled.appRootDir, null);
  assert.equal(optsDisabled.resourcesPath, null);
});

test('v1.0.1-B-6 官方解包器真实参数/隔离工作目录/双回车解锁与完成后退出宽限（零触碰 tools）', async () => {
  const tmp = makeTempDir('baby-plum-v101b-extractor-');
  try {
    const { EventEmitter } = require('node:events');
    const { PassThrough } = require('node:stream');
    const gameDir = path.join(tmp, 'Isaac');
    writeFileDeep(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'A');
    writeFileDeep(path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe'), 'EXE');
    const neededLine = 'resources/gfx/bosses/repentance/babyplum.png';
    const iconLine = 'resources/gfx/items/collectibles/collectibles_001_thesadonion.png';
    const unrelatedLine = 'resources/unrelated/dummy.png';
    writeFileDeep(
      path.join(gameDir, 'tools', 'ResourceExtractor', 'filelist.txt'),
      `${neededLine}\n${iconLine}\n${unrelatedLine}\n`
    );
    writeFileDeep(path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor_log.txt'), 'ORIGINAL_LOG');
    const logPath = path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor_log.txt');

    // 1. 成功路径：参数固定 <gameDir> <gameDir>、隔离工作目录仅复制 filelist.txt、主动回车解锁双提示
    let captured = null;
    let newlineCount = 0;
    const spawnSuccess = (exe, args, opts) => {
      const child = new EventEmitter();
      child.pid = 43210;
      child.killed = false;
      child.exitCode = null;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => {
        child.killed = true;
      };
      captured = {
        exe,
        args,
        opts,
        child,
        filelistContent: fs.readFileSync(path.join(opts.cwd, 'filelist.txt'), 'utf8'),
        logExistsAtStart: fs.existsSync(path.join(opts.cwd, 'ResourceExtractor_log.txt')),
      };
      child.stdin.on('data', (chunk) => {
        newlineCount += String(chunk).split('\n').length - 1;
        if (newlineCount === 1) {
          child.stdout.write('Press ENTER to continue.\r\nUnpacking resources/packed/repentance.a.\r\n');
        } else if (newlineCount === 2) {
          child.stdout.write('Unpacking finished.\r\nPress ENTER to exit.\r\n');
          setTimeout(() => {
            child.exitCode = 0;
            child.emit('exit', 0, null);
          }, 5);
        }
      });
      return child;
    };
    const res = await importer.runResourceExtractor(gameDir, {
      spawn: spawnSuccess,
      spawnSync: () => ({ status: 0 }),
      timeoutMs: 5000,
      finishExitGraceMs: 1000,
    });
    assert.equal(res.code, 0);
    assert.equal(captured.exe, path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe'));
    assert.equal(captured.args.length, 2);
    assert.equal(captured.args[0], captured.args[1]);
    assert.equal(path.isAbsolute(captured.args[0]), false, 'extractor args must be relative to avoid absolute-path crash');
    assert.equal(path.resolve(captured.opts.cwd, captured.args[0]), path.resolve(gameDir));
    assert.notEqual(
      path.resolve(captured.opts.cwd),
      path.resolve(path.join(gameDir, 'tools', 'ResourceExtractor'))
    );
    const filelistLines = captured.filelistContent.split(/\r?\n/).filter(Boolean);
    assert.ok(filelistLines.includes(neededLine));
    assert.ok(filelistLines.includes(iconLine));
    assert.ok(
      filelistLines.includes('resources-dlc3/gfx/bosses/repentance/babyplum.png'),
      'must synthesize resources-dlc3 alias candidate even when absent from original filelist'
    );
    assert.equal(filelistLines.includes(unrelatedLine), false);
    assert.equal(
      new Set(filelistLines.map((l) => l.toLowerCase())).size,
      filelistLines.length,
      'filtered filelist must not contain duplicate lines'
    );
    assert.equal(captured.logExistsAtStart, false);
    assert.equal(fs.existsSync(captured.opts.cwd), false, 'isolated extractor workdir must be removed');
    assert.ok(newlineCount >= 2);
    assert.equal(fs.readFileSync(logPath, 'utf8'), 'ORIGINAL_LOG');
    assert.equal(
      fs.readFileSync(path.join(gameDir, 'tools', 'ResourceExtractor', 'filelist.txt'), 'utf8'),
      `${neededLine}\n${iconLine}\n${unrelatedLine}\n`
    );
    // 4. 裁剪清单：仅保留活跃素材、重建源文件与 collectibles 图标，剔除无关项
    const filtered = importer.buildActiveExtractorFilelist(
      `resources/gfx/bosses/repentance/babyplum.png\n` +
        `resources/gfx/items/collectibles/collectibles_650_plumflute.png\n` +
        `resources/stringtable.sta\n` +
        `resources/items.xml\n` +
        `resources/items_metadata.xml\n` +
        `resources/gfx/unused.png\n`
    );
    const filteredLines = filtered.split(/\r?\n/).filter(Boolean);
    for (const requiredLine of [
      'resources/gfx/bosses/repentance/babyplum.png',
      'resources/gfx/items/collectibles/collectibles_650_plumflute.png',
      'resources/stringtable.sta',
      'resources/items.xml',
      'resources/items_metadata.xml',
      'resources-dlc3/gfx/bosses/repentance/babyplum.png',
      'resources-dlc3/gfx/items/collectibles/collectibles_650_plumflute.png',
      'resources-dlc3/gfx/ui/ui_hearts.png',
      'resources-dlc3/items.xml',
    ]) {
      assert.ok(filteredLines.includes(requiredLine), `missing filtered filelist line: ${requiredLine}`);
    }
    assert.equal(filteredLines.includes('resources/gfx/unused.png'), false);
    assert.equal(
      new Set(filteredLines.map((l) => l.toLowerCase())).size,
      filteredLines.length,
      'filtered filelist must be de-duplicated'
    );

    // 2. 完成后未响应退出回车：宽限期后安全收尾并清理隔离工作目录（不挂死）
    let killed = false;
    let forcedCwd = null;
    const spawnStuckExit = (exe, args, opts) => {
      const child = new EventEmitter();
      child.pid = 43211;
      child.killed = false;
      child.exitCode = null;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => {
        killed = true;
        child.killed = true;
      };
      forcedCwd = opts.cwd;
      setTimeout(() => child.stdout.write('Unpacking finished.\r\nPress ENTER to exit.\r\n'), 10);
      return child;
    };
    const forced = await importer.runResourceExtractor(gameDir, {
      spawn: spawnStuckExit,
      spawnSync: () => ({ status: 0 }),
      timeoutMs: 5000,
      finishExitGraceMs: 80,
    });
    assert.equal(forced.forcedAfterFinish, true);
    assert.equal(killed, true);
    assert.equal(fs.existsSync(forcedCwd), false);

    // 3. 超时路径：拒绝 extractor_timeout 并清理隔离工作目录、不残留
    let timeoutCwd = null;
    let timeoutKilled = false;
    const spawnHang = (exe, args, opts) => {
      const child = new EventEmitter();
      child.pid = 43212;
      child.killed = false;
      child.exitCode = null;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => {
        timeoutKilled = true;
        child.killed = true;
      };
      timeoutCwd = opts.cwd;
      return child;
    };
    await assert.rejects(
      () =>
        importer.runResourceExtractor(gameDir, {
          spawn: spawnHang,
          spawnSync: () => ({ status: 0 }),
          timeoutMs: 120,
          finishExitGraceMs: 1000,
        }),
      (err) => err && err.code === 'extractor_timeout'
    );
    assert.equal(timeoutKilled, true);
    assert.equal(fs.existsSync(timeoutCwd), false);

    // 5. filelist.txt 缺失时快速失败且不启动解包器
    fs.unlinkSync(path.join(gameDir, 'tools', 'ResourceExtractor', 'filelist.txt'));
    await assert.rejects(
      () =>
        importer.runResourceExtractor(gameDir, {
          spawn: () => {
            throw new Error('should not spawn');
          },
        }),
      (err) => err && err.code === 'extractor_filelist_missing'
    );
    assert.equal(fs.readFileSync(logPath, 'utf8'), 'ORIGINAL_LOG');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.0.1-B.2-1 真值哈希校准映射：fixture 音效/Repentance UI 路径与容器尾随垃圾裁剪', () => {
  // 1. 21 音效 + 42 直拷映射按真值库校准的关键条目（已剔除 5 项零渲染死素材）
  const sfxBySlot = new Map(manifest.SFX_ASSET_MAPPINGS.map((m) => [m.slot, m]));
  assert.deepEqual(sfxBySlot.get('flute').sources, ['resources/sfx/flute1.wav']);
  assert.equal(sfxBySlot.get('flute').expectedSizeBytes, 56954);
  assert.deepEqual(sfxBySlot.get('bounce').sources, ['resources/sfx/boss 2 bubbles.wav']);
  assert.equal(sfxBySlot.get('bounce').expectedSizeBytes, 28584);
  assert.deepEqual(sfxBySlot.get('slam').sources, ['resources/sfx/meat jumps 1.wav']);
  assert.equal(sfxBySlot.get('slam').expectedSizeBytes, 12370);
  assert.deepEqual(sfxBySlot.get('penny_pickup').sources, ['resources/sfx/v2/pickup_penny_02.wav']);
  assert.equal(sfxBySlot.get('penny_pickup').expectedSizeBytes, 59666);

  const directByTarget = new Map(manifest.DIRECT_ASSET_MAPPINGS.map((m) => [m.targetRel, m]));
  assert.deepEqual(directByTarget.get('ui_theme/hearts/ui_hearts.png').sources, [
    'resources-dlc3/gfx/ui/ui_hearts.png',
    'resources/gfx/ui/ui_hearts.png',
  ]);
  assert.deepEqual(directByTarget.get('ui_theme/paper/hudpickups.png').sources, [
    'resources-dlc3/gfx/ui/hudpickups.png',
    'resources/gfx/ui/hudpickups.png',
  ]);
  assert.equal(manifest.DIRECT_ASSET_MAPPINGS.length, 42);
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  for (const deadRel of [
    'items/pedestal/questionmark.png',
    'ui_theme/main_menu/seedwidget.png',
    'rooms/doors/grid_locks.png',
    'rooms/minimap/minimap_icons.png',
    'tears/variants/1000.025_creep (white).anm2',
  ]) {
    assert.equal(directByTarget.has(deadRel), false, `dead asset must be removed: ${deadRel}`);
    assert.equal(manifest.CORE_REQUIRED_FILES.includes(deadRel), false, `dead asset must not be in CORE_REQUIRED_FILES: ${deadRel}`);
  }
  // 官方 filelist 未列 resources-dlc3 时也必须由裁剪器合成高优先别名
  const lines = importer
    .buildActiveExtractorFilelist('resources/gfx/ui/ui_hearts.png\nresources/gfx/ui/hudpickups.png\n')
    .split(/\r?\n/)
    .filter(Boolean);
  assert.ok(lines.includes('resources-dlc3/gfx/ui/ui_hearts.png'));
  assert.ok(lines.includes('resources-dlc3/gfx/ui/hudpickups.png'));
  assert.ok(lines.includes('resources/gfx/ui/ui_hearts.png'));
  assert.ok(lines.includes('resources/gfx/ui/hudpickups.png'));

  // 2. PNG 尾随垃圾裁剪：仅截断 IEND 之后多余字节
  const rgba = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < rgba.length; i += 1) rgba[i] = 255;
  const cleanPng = pngCodec.encodePngRgba(4, 4, rgba);
  const paddedPng = Buffer.concat([cleanPng, Buffer.from([0xde, 0xad, 0xbe])]);
  assert.deepEqual(importer.trimExtractedContainerTrailingBytes(cleanPng), cleanPng);
  const trimmedPng = importer.trimExtractedContainerTrailingBytes(paddedPng);
  assert.equal(trimmedPng.length, cleanPng.length);
  assert.equal(Buffer.compare(trimmedPng, cleanPng), 0);

  // 3. WAV RIFF 声明长度之后多余字节裁剪（官方解包器对 slam 多写 2 字节）
  const cleanWav = Buffer.alloc(52);
  cleanWav.write('RIFF', 0, 'latin1');
  cleanWav.writeUInt32LE(44, 4);
  cleanWav.write('WAVE', 8, 'latin1');
  cleanWav.write('fmt ', 12, 'latin1');
  cleanWav.writeUInt32LE(16, 16);
  cleanWav.writeUInt16LE(1, 20);
  cleanWav.writeUInt16LE(1, 22);
  cleanWav.writeUInt32LE(44100, 24);
  cleanWav.writeUInt32LE(88200, 28);
  cleanWav.writeUInt16LE(2, 32);
  cleanWav.writeUInt16LE(16, 34);
  cleanWav.write('data', 36, 'latin1');
  cleanWav.writeUInt32LE(8, 40);
  cleanWav.writeInt16LE(123, 44);
  cleanWav.writeInt16LE(-456, 46);
  cleanWav.writeInt16LE(789, 48);
  cleanWav.writeInt16LE(-321, 50);
  const paddedWav = Buffer.concat([cleanWav, Buffer.from([0x3f, 0x7c])]);
  assert.deepEqual(importer.trimExtractedContainerTrailingBytes(cleanWav), cleanWav);
  const trimmedWav = importer.trimExtractedContainerTrailingBytes(paddedWav);
  assert.equal(trimmedWav.length, cleanWav.length);
  assert.equal(Buffer.compare(trimmedWav, cleanWav), 0);
});

test('v1.0.1-B.3-1 老忏悔 resources-dlc3/新增 extracted_resources* 快照差分与崩溃恢复零残留', () => {
  const tmp = makeTempDir('baby-plum-v101b3-legacy-');
  try {
    const gameDir = path.join(tmp, 'IsaacGame');
    const userDataDir = path.join(tmp, 'UserData');
    writeFileDeep(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'PACKED_A');
    writeFileDeep(path.join(gameDir, 'resources', 'scripts', 'main.lua'), 'SCRIPT');
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'gfx', 'keep.png'), 'OLD_DLC3_KEEP');
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'packed', 'keep.a'), 'OLD_DLC3_PACKED_A');
    writeFileDeep(path.join(gameDir, 'extracted_resources', 'keep.txt'), 'OLD_EXTRACTED_KEEP');
    writeFileDeep(path.join(gameDir, 'mods', 'kept.lua'), 'MOD');
    writeFileDeep(path.join(gameDir, 'data', 'save.dat'), 'SAVE');

    // 黑名单：允许资源根差量清理，但嵌套 packed/.a 永远受保护
    assert.equal(
      importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'resources-dlc3', 'gfx', 'keep.png')),
      false
    );
    assert.equal(
      importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'extracted_resources', 'x.png')),
      false
    );
    assert.equal(
      importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'extracted_resources', 'packed', 'x.a')),
      true
    );
    assert.equal(
      importer.isPathProtectedByBlacklist(gameDir, path.join(gameDir, 'resources-dlc3', 'packed', 'keep.a')),
      true
    );

    const snapshot = importer.capturePreExtractSnapshot(gameDir);
    assert.ok(snapshot.existingTopResourceDirs.includes('resources-dlc3'));
    assert.ok(snapshot.existingTopResourceDirs.includes('extracted_resources'));
    assert.ok(snapshot.existingFiles.includes('resources-dlc3/gfx/keep.png'));
    assert.ok(snapshot.existingFiles.includes('extracted_resources/keep.txt'));

    const logPath = importer.getRecoveryLogPath(userDataDir);
    importer.saveRecoveryLog(logPath, snapshot);

    // 模拟本次新增：既有根内新文件、全新 resources-dlc3*/extracted_resources* 根、以及受保护 packed 内新文件
    writeFileDeep(path.join(gameDir, 'resources', 'gfx', 'new.png'), 'NEW1');
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'gfx', 'new.png'), 'NEW2');
    writeFileDeep(path.join(gameDir, 'resources-dlc3-extra', 'gfx', 'new.png'), 'NEW3');
    writeFileDeep(path.join(gameDir, 'extracted_resources', 'new.txt'), 'NEW4');
    writeFileDeep(path.join(gameDir, 'extracted_resources_old', 'gfx', 'new.png'), 'NEW5');
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'packed', 'new.a'), 'PROTECTED_NEW_A');

    const recovered = importer.recoverFromCrashLog({ userDataDir, processNames: [] });
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.reason, 'cleaned');
    assert.equal(recovered.removedFiles, 5);
    assert.equal(fs.existsSync(logPath), false);

    // 新增内容全清（含新 resources-dlc3* / extracted_resources* 根）
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'gfx', 'new.png')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources-dlc3', 'gfx', 'new.png')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources-dlc3-extra')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'extracted_resources', 'new.txt')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'extracted_resources_old')), false);

    // 既有目录/文件与 packed 受保护内容 100% 完好
    assert.equal(fs.readFileSync(path.join(gameDir, 'resources-dlc3', 'gfx', 'keep.png'), 'utf8'), 'OLD_DLC3_KEEP');
    assert.equal(fs.readFileSync(path.join(gameDir, 'resources-dlc3', 'packed', 'keep.a'), 'utf8'), 'OLD_DLC3_PACKED_A');
    assert.equal(fs.readFileSync(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'utf8'), 'PACKED_A');
    assert.equal(fs.readFileSync(path.join(gameDir, 'extracted_resources', 'keep.txt'), 'utf8'), 'OLD_EXTRACTED_KEEP');
    assert.equal(fs.existsSync(path.join(gameDir, 'resources-dlc3', 'packed', 'new.a')), true);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources-dlc3')), true);
    assert.equal(fs.existsSync(path.join(gameDir, 'extracted_resources')), true);
    assert.equal(fs.readFileSync(path.join(gameDir, 'mods', 'kept.lua'), 'utf8'), 'MOD');
    assert.equal(fs.readFileSync(path.join(gameDir, 'data', 'save.dat'), 'utf8'), 'SAVE');

    // 直接差分清理同样覆盖新增 extracted_resources2* 与 resources-dlc3 内新文件
    const snap2 = importer.capturePreExtractSnapshot(gameDir);
    writeFileDeep(path.join(gameDir, 'extracted_resources2', 'nested', 'y.txt'), 'NEW6');
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'new_after_snapshot.txt'), 'NEW7');
    const clean = importer.cleanupExtractedDiff(gameDir, snap2);
    assert.equal(clean.errors.length, 0);
    assert.equal(clean.removedFiles, 2);
    assert.equal(fs.existsSync(path.join(gameDir, 'extracted_resources2')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources-dlc3', 'new_after_snapshot.txt')), false);
    assert.equal(fs.readFileSync(path.join(gameDir, 'resources-dlc3', 'gfx', 'keep.png'), 'utf8'), 'OLD_DLC3_KEEP');
    assert.equal(fs.readFileSync(path.join(gameDir, 'extracted_resources', 'keep.txt'), 'utf8'), 'OLD_EXTRACTED_KEEP');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.0.1-B.3-2 已解包学习版免 exe 校验直拷通道、resources-dlc3 覆盖读取与需解包强校验', async () => {
  const tmp = makeTempDir('baby-plum-v101b3-fastpath-');
  try {
    const gameDir = path.join(tmp, 'OldRepentance');
    const userDataDir = path.join(tmp, 'UserData');
    writeFileDeep(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'PACKED_A');

    const sampleItemsXml = `
<items gfxroot="gfx/items/" version="1">
  <passive id="335" name="#THE_SOUL_NAME" description="#THE_SOUL_DESCRIPTION" gfx="Collectibles_335_TheSoul.png" />
  <passive id="1" name="#THE_SAD_ONION_NAME" description="#THE_SAD_ONION_DESCRIPTION" gfx="Collectibles_001_TheSadOnion.png" />
  <active id="650" name="#PLUM_FLUTE_NAME" description="#PLUM_FLUTE_DESCRIPTION" gfx="collectibles_650_plumflute.png" />
</items>
`;
    const sampleMetaXml = `
<items>
  <item id="1" quality="3" tags="summonable tearsup" />
  <item id="335" quality="3" tags="angel" />
  <item id="650" quality="2" tags="offensive" />
</items>
`;
    const sampleSta = `
<stringtable>
  <languages>
    <language name="English" />
    <language name="Japanese" />
    <language name="Korean" />
    <language name="Chinese (Simple)" />
  </languages>
  <category name="Items">
    <key name="THE_SOUL_NAME"><string>The Soul</string><string>jp</string><string>kr</string><string>灵魂</string></key>
    <key name="THE_SOUL_DESCRIPTION"><string>I am rubber, you are glue</string><string>jp</string><string>kr</string><string>弹开子弹</string></key>
    <key name="THE_SAD_ONION_NAME"><string>The Sad Onion</string><string>jp</string><string>kr</string><string>悲伤洋葱</string></key>
    <key name="THE_SAD_ONION_DESCRIPTION"><string>Tears up</string><string>jp</string><string>kr</string><string>射速上升</string></key>
    <key name="PLUM_FLUTE_NAME"><string>Plum Flute</string><string>jp</string><string>kr</string><string>糖梅溜溜笛</string></key>
    <key name="PLUM_FLUTE_DESCRIPTION"><string>Playtime!</string><string>jp</string><string>kr</string><string>玩耍时间！</string></key>
  </category>
</stringtable>
`;

    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'items.xml'), sampleItemsXml);
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'items_metadata.xml'), sampleMetaXml);
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'stringtable.sta'), sampleSta);

    // 700+ collectibles 图标（含 3 个道具目录实际引用图标）
    const iconBuf = makeSolidPng(32, 32, 200, 50, 80, 255);
    const iconDir = path.join(gameDir, 'resources-dlc3', 'gfx', 'items', 'collectibles');
    for (const name of [
      'collectibles_001_thesadonion.png',
      'collectibles_335_thesoul.png',
      'collectibles_650_plumflute.png',
    ]) {
      writeFileDeep(path.join(iconDir, name), iconBuf);
    }
    for (let i = 0; i < 717; i += 1) {
      writeFileDeep(path.join(iconDir, `collectibles_${700 + i}_dummy.png`), iconBuf);
    }

    // 全部直拷/音效源文件按 resources-dlc3 高优先布局提供；babyplum 额外在 resources 放旧版冲突文件
    const firstCandidate = (sources) => manifest.expandResourceCandidates(sources)[0];
    const oldPlumPng = makeSolidPng(32, 32, 1, 2, 3, 255);
    const newPlumPng = makeSolidPng(32, 32, 4, 5, 6, 255);
    writeFileDeep(path.join(gameDir, 'resources', 'gfx', 'bosses', 'repentance', 'babyplum.png'), oldPlumPng);
    for (const item of manifest.DIRECT_ASSET_MAPPINGS) {
      const rel = firstCandidate(item.sources);
      if (item.targetRel === 'babyplum.png') {
        assert.ok(rel.startsWith('resources-dlc3/'));
        writeFileDeep(path.join(gameDir, ...rel.split('/')), newPlumPng);
      } else if (item.targetRel.startsWith('fonts/')) {
        // 纯 Repentance 原生字体位于 resources-dlc3.zh/font/...（B.4 显式次候选）
        const fontRel = `resources-dlc3.zh/font/${path.basename(item.targetRel)}`;
        writeFileDeep(path.join(gameDir, ...fontRel.split('/')), `DIRECT:${item.targetRel}`);
      } else {
        writeFileDeep(path.join(gameDir, ...rel.split('/')), `DIRECT:${item.targetRel}`);
      }
    }
    for (const skin of manifest.DELIRIUM_SKIN_MAPPINGS) {
      writeFileDeep(path.join(gameDir, ...firstCandidate(skin.sources).split('/')), iconBuf);
    }
    for (const sfx of manifest.SFX_ASSET_MAPPINGS) {
      writeFileDeep(path.join(gameDir, ...firstCandidate(sfx.sources).split('/')), `SFX:${sfx.slot}`);
    }
    // 同步放入 v1.0.2 扩展资产与口袋图鉴重建最小 fixture
    const minimalPocketXml = `
<pocketitems>
  <card id="1" type="tarot" name="#CARD_FOOL" description="#CARD_FOOL_DESC" />
  <card id="56" type="tarot_reverse" name="#CARD_FOOL_REV" description="#CARD_FOOL_REV_DESC" />
  <pilleffect id="0" name="#PILL_GOOD" class="1+" />
  <pilleffect id="1" name="#PILL_BAD" class="2-" />
</pocketitems>
`;
    const minimalCardfrontsAnm2 = `<AnimatedActor><Animations><Animation Name="00_TheFool"><LayerAnimations><LayerAnimation><Frame XCrop="0" YCrop="0" Width="16" Height="24" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`;
    const minimalCardspillsAnm2 = `<AnimatedActor><Animations><Animation Name="CardFronts"><LayerAnimations><LayerAnimation><Frame XCrop="0" YCrop="0" Width="16" Height="24" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`;
    const minimalPillAnm2 = `<AnimatedActor><Animations><Animation Name="Idle"><LayerAnimations><LayerAnimation><Frame XCrop="0" YCrop="0" Width="32" Height="32" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`;
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'pocketitems.xml'), minimalPocketXml);
    for (const item of manifest.V102_DIRECT_ASSET_MAPPINGS) {
      const rel = firstCandidate(item.sources);
      if (item.targetRel.endsWith('ui_cardfronts.anm2')) {
        writeFileDeep(path.join(gameDir, ...rel.split('/')), minimalCardfrontsAnm2);
      } else if (item.targetRel.endsWith('ui_cardspills.anm2')) {
        writeFileDeep(path.join(gameDir, ...rel.split('/')), minimalCardspillsAnm2);
      } else if (item.targetRel.endsWith('.anm2')) {
        writeFileDeep(path.join(gameDir, ...rel.split('/')), minimalPillAnm2);
      } else {
        writeFileDeep(path.join(gameDir, ...rel.split('/')), `V102:${item.targetRel}`);
      }
    }
    for (const pillSpec of manifest.REBUILD_SOURCE_FILES.pillColorAnm2s) {
      writeFileDeep(path.join(gameDir, ...firstCandidate(pillSpec.sources).split('/')), minimalPillAnm2);
    }
    for (const sfx of manifest.V102_SFX_ASSET_MAPPINGS) {
      writeFileDeep(path.join(gameDir, ...firstCandidate(sfx.sources).split('/')), `V102_SFX:${sfx.slot}`);
    }

    // resources-dlc3 优先于 resources 读取；默认校验在已解包快速通道下自动免查 exe
    assert.equal(
      manifest.resolveExtractedSourcePath(gameDir, ['resources/gfx/bosses/repentance/babyplum.png']),
      path.join(gameDir, 'resources-dlc3', 'gfx', 'bosses', 'repentance', 'babyplum.png')
    );
    assert.equal(
      importer.validateRepentanceGameDir(gameDir, { requireExtractor: true }).ok,
      false,
      'explicit requireExtractor:true must still require exe'
    );
    assert.equal(importer.validateRepentanceGameDir(gameDir).ok, true);
    assert.equal(fs.existsSync(path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe')), false);

    let extractorCalled = false;
    const result = await importer.runIsaacImport({
      gameDir,
      userDataDir,
      processNames: [],
      runExtractorFn: async () => {
        extractorCalled = true;
        throw new Error('must not call extractor on unpacked fast path');
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.usedFastPath, true);
    assert.equal(extractorCalled, false);
    assert.equal(result.verifiedCount, manifest.ALL_ACTIVE_FILES.length);
    assert.equal(
      result.copiedCount,
      manifest.DIRECT_ASSET_MAPPINGS.length +
        manifest.V102_DIRECT_ASSET_MAPPINGS.length +
        manifest.DELIRIUM_SKIN_MAPPINGS.length
    );
    assert.equal(result.sfxCount, manifest.SFX_ASSET_MAPPINGS.length + manifest.V102_SFX_ASSET_MAPPINGS.length);
    assert.equal(result.rebuiltCount, 4);
    assert.equal(result.catalogItemCount, 3);
    assert.equal(result.cleanupStats.removedFiles, 0);
    assert.equal(result.cleanupStats.removedDirs, 0);
    assert.equal(fs.existsSync(path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe')), false);

    const rawDir = path.join(userDataDir, 'assets', 'raw');
    assert.equal(Buffer.compare(fs.readFileSync(path.join(rawDir, 'babyplum.png')), newPlumPng), 0);
    assert.notEqual(Buffer.compare(fs.readFileSync(path.join(rawDir, 'babyplum.png')), oldPlumPng), 0);
    assert.equal(fs.readFileSync(path.join(rawDir, 'ui_theme', 'hearts', 'ui_hearts.png'), 'utf8'), 'DIRECT:ui_theme/hearts/ui_hearts.png');
    assert.equal(
      fs.readFileSync(path.join(rawDir, 'fonts', 'teammeatfontextended16bold.fnt'), 'utf8'),
      'DIRECT:fonts/teammeatfontextended16bold.fnt'
    );
    assert.equal(fs.readFileSync(path.join(rawDir, 'sfx', 'flute.wav'), 'utf8'), 'SFX:flute');
    assert.equal(fs.existsSync(path.join(rawDir, 'items', 'items_catalog.json')), true);
    assert.equal(fs.existsSync(path.join(rawDir, 'items', 'items_atlas.png')), true);
    assert.equal(fs.existsSync(path.join(rawDir, 'plumflute_clean.png')), true);

    // 真实主进程入口（托盘/面板共用）：无 exe 已解包目录必须通过前置校验并走免解包直拷
    const entryUserData = path.join(tmp, 'UserDataEntry');
    const entryRes = await mainMod.triggerIsaacAssetImport({
      source: 'panel',
      gameDir,
      env: { BABY_PLUM_DATA_DIR: entryUserData },
      skipConfirm: true,
      skipRelaunch: true,
    });
    assert.equal(entryRes.ok, true, `triggerIsaacAssetImport failed: ${JSON.stringify(entryRes)}`);
    assert.equal(entryRes.result.usedFastPath, true);
    assert.equal(entryRes.result.verifiedCount, manifest.ALL_ACTIVE_FILES.length);
    assert.equal(
      Buffer.compare(
        fs.readFileSync(path.join(entryUserData, 'assets', 'raw', 'babyplum.png')),
        newPlumPng
      ),
      0
    );
    assert.equal(fs.existsSync(path.join(gameDir, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe')), false);

    // 未解包且缺 exe：确需解包时仍必须强校验拦截
    const blockedGameDir = path.join(tmp, 'PackedOnlyNoExe');
    writeFileDeep(path.join(blockedGameDir, 'resources', 'packed', 'repentance.a'), 'PACKED_A');
    await assert.rejects(
      () =>
        importer.runIsaacImport({
          gameDir: blockedGameDir,
          userDataDir: path.join(tmp, 'BlockedData'),
          processNames: [],
        }),
      (err) => err && err.code === 'repentance_missing' && /ResourceExtractor/.test(err.message)
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.0.1-B.4-1 双版本原生候选优先级：忏悔+ 首候选真值不变，纯忏悔命中 resources-dlc3.zh 与 SlotSpawn', () => {
  const fontMappings = manifest.DIRECT_ASSET_MAPPINGS.filter((m) => m.targetRel.startsWith('fonts/'));
  assert.equal(fontMappings.length, 3);
  for (const font of fontMappings) {
    const base = path.basename(font.targetRel);
    assert.equal(font.sources[0], `resources.zh/font/${base}`);
    assert.equal(font.sources[1], `resources-dlc3.zh/font/${base}`);
  }
  const d6 = manifest.SFX_ASSET_MAPPINGS.find((m) => m.slot === 'd6_roll');
  assert.deepEqual(d6.sources, [
    'resources/sfx/the_d6_roll.wav',
    'resources/sfx/feedback/slotspawn1.wav',
    'resources/sfx/feedback/slotspawn 0.wav',
  ]);

  const plusDir = makeTempDir('baby-plum-v101b4-plus-');
  const pureDir = makeTempDir('baby-plum-v101b4-puremap-');
  try {
    for (const font of fontMappings) {
      const base = path.basename(font.targetRel);
      writeFileDeep(path.join(plusDir, 'resources.zh', 'font', base), `PLUS_FONT:${base}`);
      writeFileDeep(path.join(plusDir, 'resources-dlc3.zh', 'font', base), `PURE_FONT:${base}`);
      writeFileDeep(path.join(pureDir, 'resources-dlc3.zh', 'font', base), `PURE_FONT:${base}`);
      assert.equal(
        manifest.resolveExtractedSourcePath(plusDir, font.sources),
        path.join(plusDir, 'resources.zh', 'font', base)
      );
      assert.equal(
        manifest.resolveExtractedSourcePath(pureDir, font.sources),
        path.join(pureDir, 'resources-dlc3.zh', 'font', base)
      );
    }
    writeFileDeep(path.join(plusDir, 'resources', 'sfx', 'the_d6_roll.wav'), 'PLUS_D6');
    writeFileDeep(path.join(plusDir, 'resources', 'sfx', 'feedback', 'slotspawn1.wav'), 'PURE_D6');
    writeFileDeep(path.join(pureDir, 'resources', 'sfx', 'feedback', 'slotspawn1.wav'), 'PURE_D6');
    assert.equal(
      manifest.resolveExtractedSourcePath(plusDir, d6.sources),
      path.join(plusDir, 'resources', 'sfx', 'the_d6_roll.wav')
    );
    assert.equal(
      manifest.resolveExtractedSourcePath(pureDir, d6.sources),
      path.join(pureDir, 'resources', 'sfx', 'feedback', 'slotspawn1.wav')
    );

    // 官方 filelist 裁剪器须同时保留双版本原生路径行（不依赖仓库 raw）
    const activeLines = importer
      .buildActiveExtractorFilelist(
        [
          'resources.zh/font/teammeatfontextended16bold.fnt',
          'resources-dlc3.zh/font/teammeatfontextended16bold.fnt',
          'resources/sfx/the_d6_roll.wav',
          'resources/sfx/feedback/slotspawn1.wav',
        ].join('\n')
      )
      .split(/\r?\n/)
      .filter(Boolean);
    for (const expected of [
      'resources.zh/font/teammeatfontextended16bold.fnt',
      'resources-dlc3.zh/font/teammeatfontextended16bold.fnt',
      'resources/sfx/the_d6_roll.wav',
      'resources/sfx/feedback/slotspawn1.wav',
    ]) {
      assert.ok(activeLines.includes(expected), `active filelist missing ${expected}`);
    }
  } finally {
    fs.rmSync(plusDir, { recursive: true, force: true });
    fs.rmSync(pureDir, { recursive: true, force: true });
  }
});

test('v1.0.1-B.4-2 纯忏悔次候选端到端导入：resources-dlc3.zh 字体与 SlotSpawn 骰子音效直出 68/68', async () => {
  const tmp = makeTempDir('baby-plum-v101b4-pure-e2e-');
  try {
    const gameDir = path.join(tmp, 'PureRepentance');
    const userDataDir = path.join(tmp, 'UserData');
    writeFileDeep(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'PACKED_A');

    const sampleItemsXml = `
<items gfxroot="gfx/items/" version="1">
  <passive id="335" name="#THE_SOUL_NAME" description="#THE_SOUL_DESCRIPTION" gfx="Collectibles_335_TheSoul.png" />
  <passive id="1" name="#THE_SAD_ONION_NAME" description="#THE_SAD_ONION_DESCRIPTION" gfx="Collectibles_001_TheSadOnion.png" />
  <active id="650" name="#PLUM_FLUTE_NAME" description="#PLUM_FLUTE_DESCRIPTION" gfx="collectibles_650_plumflute.png" />
</items>
`;
    const sampleMetaXml = `
<items>
  <item id="1" quality="3" tags="summonable tearsup" />
  <item id="335" quality="3" tags="angel" />
  <item id="650" quality="2" tags="offensive" />
</items>
`;
    const sampleSta = `
<stringtable>
  <languages>
    <language name="English" />
    <language name="Japanese" />
    <language name="Korean" />
    <language name="Chinese (Simple)" />
  </languages>
  <category name="Items">
    <key name="THE_SOUL_NAME"><string>The Soul</string><string>jp</string><string>kr</string><string>灵魂</string></key>
    <key name="THE_SOUL_DESCRIPTION"><string>I am rubber, you are glue</string><string>jp</string><string>kr</string><string>弹开子弹</string></key>
    <key name="THE_SAD_ONION_NAME"><string>The Sad Onion</string><string>jp</string><string>kr</string><string>悲伤洋葱</string></key>
    <key name="THE_SAD_ONION_DESCRIPTION"><string>Tears up</string><string>jp</string><string>kr</string><string>射速上升</string></key>
    <key name="PLUM_FLUTE_NAME"><string>Plum Flute</string><string>jp</string><string>kr</string><string>糖梅溜溜笛</string></key>
    <key name="PLUM_FLUTE_DESCRIPTION"><string>Playtime!</string><string>jp</string><string>kr</string><string>玩耍时间！</string></key>
  </category>
</stringtable>
`;
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'items.xml'), sampleItemsXml);
    writeFileDeep(path.join(gameDir, 'resources-dlc3', 'items_metadata.xml'), sampleMetaXml);
    writeFileDeep(path.join(gameDir, 'resources', 'stringtable.sta'), sampleSta);

    const iconBuf = makeSolidPng(32, 32, 200, 50, 80, 255);
    const iconDir = path.join(gameDir, 'resources-dlc3', 'gfx', 'items', 'collectibles');
    for (const name of [
      'collectibles_001_thesadonion.png',
      'collectibles_335_thesoul.png',
      'collectibles_650_plumflute.png',
    ]) {
      writeFileDeep(path.join(iconDir, name), iconBuf);
    }
    for (let i = 0; i < 717; i += 1) {
      writeFileDeep(path.join(iconDir, `collectibles_${700 + i}_dummy.png`), iconBuf);
    }

    const firstCandidate = (sources) => manifest.expandResourceCandidates(sources)[0];
    for (const item of manifest.DIRECT_ASSET_MAPPINGS) {
      if (item.targetRel.startsWith('fonts/')) {
        const fontRel = `resources-dlc3.zh/font/${path.basename(item.targetRel)}`;
        writeFileDeep(path.join(gameDir, ...fontRel.split('/')), `PURE_FONT:${item.targetRel}`);
      } else {
        writeFileDeep(
          path.join(gameDir, ...firstCandidate(item.sources).split('/')),
          `DIRECT:${item.targetRel}`
        );
      }
    }
    for (const skin of manifest.DELIRIUM_SKIN_MAPPINGS) {
      writeFileDeep(path.join(gameDir, ...firstCandidate(skin.sources).split('/')), iconBuf);
    }
    for (const sfx of manifest.SFX_ASSET_MAPPINGS) {
      if (sfx.slot === 'd6_roll') {
        // 纯 Repentance 无 the_d6_roll.wav；只在原生 SlotSpawn 次候选路径提供
        writeFileDeep(
          path.join(gameDir, 'resources', 'sfx', 'feedback', 'slotspawn1.wav'),
          'PURE_SFX:d6_roll_slotspawn1'
        );
      } else {
        writeFileDeep(
          path.join(gameDir, ...firstCandidate(sfx.sources).split('/')),
          `SFX:${sfx.slot}`
        );
      }
    }
    // 同步提供 v1.0.2 扩展源素材（验证全量 99/99 直出）
    const purePocketXml = `<pocketitems><card id="1" type="tarot" name="#CARD_FOOL" description="#CARD_FOOL_DESC" /><card id="56" type="tarot_reverse" name="#CARD_FOOL_REV" description="#CARD_FOOL_REV_DESC" /><pilleffect id="0" name="#PILL_GOOD" class="1+" /></pocketitems>`;
    const pureCardfronts = `<AnimatedActor><Animations><Animation Name="00_TheFool"><LayerAnimations><LayerAnimation><Frame XCrop="0" YCrop="0" Width="16" Height="24" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`;
    const purePillAnm2 = `<AnimatedActor><Animations><Animation Name="Idle"><LayerAnimations><LayerAnimation><Frame XCrop="0" YCrop="0" Width="32" Height="32" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`;
    writeFileDeep(path.join(gameDir, 'resources', 'pocketitems.xml'), purePocketXml);
    for (const item of manifest.V102_DIRECT_ASSET_MAPPINGS) {
      const rel = firstCandidate(item.sources);
      if (item.targetRel.endsWith('ui_cardfronts.anm2')) {
        writeFileDeep(path.join(gameDir, ...rel.split('/')), pureCardfronts);
      } else if (item.targetRel.endsWith('.anm2')) {
        writeFileDeep(path.join(gameDir, ...rel.split('/')), purePillAnm2);
      } else {
        writeFileDeep(path.join(gameDir, ...rel.split('/')), `V102:${item.targetRel}`);
      }
    }
    for (const pillSpec of manifest.REBUILD_SOURCE_FILES.pillColorAnm2s) {
      writeFileDeep(path.join(gameDir, ...firstCandidate(pillSpec.sources).split('/')), purePillAnm2);
    }
    const pureV102SfxFallbacks = {
      bomb_fuse_fizzle: 'resources-dlc3/sfx/matchstick.wav',
      pill_gulp: 'resources/sfx/large chew.wav',
      pill_vomit: 'resources/sfx/gurgbarf1.wav',
      moms_random_pill: 'resources-dlc3/sfx/voiceover/experimental pill_1.wav',
    };
    for (const sfx of manifest.V102_SFX_ASSET_MAPPINGS) {
      const pureRel = pureV102SfxFallbacks[sfx.slot] || firstCandidate(sfx.sources);
      writeFileDeep(path.join(gameDir, ...pureRel.split('/')), `PURE_V102_SFX:${sfx.slot}`);
    }
    assert.equal(fs.existsSync(path.join(gameDir, 'resources.zh')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'sfx', 'the_d6_roll.wav')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources-dlc3', 'sfx', 'the_d6_roll.wav')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'sfx', 'bomb_fuse_fizzle.wav')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'sfx', 'megafatty', 'megafatty_gulp.wav')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'sfx', 'megafatty', 'megafatty_vomit.wav')), false);
    assert.equal(fs.existsSync(path.join(gameDir, 'resources', 'sfx', 'moms_random_pill.wav')), false);
    assert.equal(importer.isUnpackedFastPathReady(gameDir), true);

    const result = await importer.runIsaacImport({
      gameDir,
      userDataDir,
      processNames: [],
      runExtractorFn: async () => {
        throw new Error('must not call extractor for pure Repentance unpacked fixture');
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.usedFastPath, true);
    assert.equal(result.verifiedCount, manifest.ALL_ACTIVE_FILES.length);
    assert.equal(
      result.copiedCount,
      manifest.DIRECT_ASSET_MAPPINGS.length +
        manifest.V102_DIRECT_ASSET_MAPPINGS.length +
        manifest.DELIRIUM_SKIN_MAPPINGS.length
    );
    assert.equal(result.sfxCount, manifest.SFX_ASSET_MAPPINGS.length + manifest.V102_SFX_ASSET_MAPPINGS.length);
    assert.equal(result.rebuiltCount, 4);
    const rawDir = path.join(userDataDir, 'assets', 'raw');
    assert.equal(
      fs.readFileSync(path.join(rawDir, 'fonts', 'teammeatfontextended16bold.fnt'), 'utf8'),
      'PURE_FONT:fonts/teammeatfontextended16bold.fnt'
    );
    assert.equal(
      fs.readFileSync(path.join(rawDir, 'rooms', 'sfx', 'd6_roll.wav'), 'utf8'),
      'PURE_SFX:d6_roll_slotspawn1'
    );
    for (const slot of ['bomb_fuse_fizzle', 'pill_gulp', 'pill_vomit', 'moms_random_pill']) {
      assert.equal(
        fs.readFileSync(path.join(rawDir, 'v102', 'sfx', `${slot}.wav`), 'utf8'),
        `PURE_V102_SFX:${slot}`
      );
    }
    assert.equal(
      manifest.REQUIRED_ACTIVE_FILES.every((rel) => fs.existsSync(path.join(rawDir, ...rel.split('/')))),
      true
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.0.1-B.4-3 导入器严禁回退仓库或外置 assets/raw：缺游戏源素材仅报 missing_extracted_assets', () => {
  // 开发仓存在完整真值库；若导入器仍有 assets/raw 兜底，本用例会错误跳过 missing_extracted_assets
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'raw', 'babyplum.png')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'raw', 'rooms', 'sfx', 'd6_roll.wav')), true);
  const tmp = makeTempDir('baby-plum-v101b4-noraw-');
  try {
    const gameDir = path.join(tmp, 'EmptyGame');
    writeFileDeep(path.join(gameDir, 'resources', 'packed', 'repentance.a'), 'PACKED_A');
    assert.equal(importer.isUnpackedFastPathReady(gameDir), false);
    const stagingDir = path.join(tmp, 'staging');
    assert.throws(
      () => importer.extractAndRebuildToStaging(gameDir, stagingDir),
      (err) => {
        assert.equal(err && err.code, 'missing_extracted_assets');
        assert.equal(
          err.details.missingSources.length,
          manifest.DIRECT_ASSET_MAPPINGS.length +
            manifest.V102_DIRECT_ASSET_MAPPINGS.length +
            manifest.DELIRIUM_SKIN_MAPPINGS.length +
            manifest.SFX_ASSET_MAPPINGS.length +
            manifest.V102_SFX_ASSET_MAPPINGS.length
        );
        for (const rel of [
          'babyplum.png',
          'fonts/teammeatfontextended16bold.fnt',
          'sfx/flute.wav',
          'rooms/sfx/d6_roll.wav',
        ]) {
          assert.ok(err.details.missingSources.includes(rel), `missingSources should include ${rel}`);
        }
        return true;
      }
    );
    assert.equal(fs.existsSync(stagingDir), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Batch 1A P0-1: inspectActiveAssetsStatus 分级检测（none / extended / core）与向后兼容字段', () => {
  const coreFiles = ['babyplum.png', 'sfx/flute.wav'];
  const extendedFiles = ['coins/golden_penny.png', 'cards/ui_cardfronts.png'];

  // 1. 全部齐全 -> missingTier = 'none'
  const allPresent = manifest.inspectActiveAssetsStatus((rel) => `/raw/${rel}`, {
    coreFiles,
    extendedFiles,
  });
  assert.equal(allPresent.complete, true);
  assert.equal(allPresent.total, 4);
  assert.equal(allPresent.present, 4);
  assert.deepEqual(allPresent.missing, []);
  assert.equal(allPresent.coreMissing, false);
  assert.equal(allPresent.extendedMissing, false);
  assert.equal(allPresent.missingTier, 'none');
  assert.deepEqual(allPresent.core, { complete: true, total: 2, present: 2, missing: [] });
  assert.deepEqual(allPresent.extended, { complete: true, total: 2, present: 2, missing: [] });

  // 2. 老用户升级仅缺扩展素材 -> missingTier = 'extended'（coreMissing 必须为 false）
  const onlyExtendedMissing = manifest.inspectActiveAssetsStatus(
    (rel) => (coreFiles.includes(rel) ? `/raw/${rel}` : null),
    { coreFiles, extendedFiles }
  );
  assert.equal(onlyExtendedMissing.complete, false);
  assert.equal(onlyExtendedMissing.total, 4);
  assert.equal(onlyExtendedMissing.present, 2);
  assert.deepEqual(onlyExtendedMissing.missing, extendedFiles);
  assert.equal(onlyExtendedMissing.coreMissing, false);
  assert.equal(onlyExtendedMissing.extendedMissing, true);
  assert.equal(onlyExtendedMissing.missingTier, 'extended');
  assert.equal(onlyExtendedMissing.core.complete, true);
  assert.equal(onlyExtendedMissing.extended.complete, false);
  assert.deepEqual(onlyExtendedMissing.extended.missing, extendedFiles);

  // 3. 缺核心素材 -> missingTier = 'core'（coreMissing = true, extendedMissing = false）
  const coreMissingStatus = manifest.inspectActiveAssetsStatus(
    (rel) => (rel === 'sfx/flute.wav' ? `/raw/${rel}` : null),
    { coreFiles, extendedFiles }
  );
  assert.equal(coreMissingStatus.complete, false);
  assert.equal(coreMissingStatus.coreMissing, true);
  assert.equal(coreMissingStatus.extendedMissing, false);
  assert.equal(coreMissingStatus.missingTier, 'core');
  assert.deepEqual(coreMissingStatus.core.missing, ['babyplum.png']);
  assert.deepEqual(coreMissingStatus.extended.missing, extendedFiles);

  // 4. 默认清单导出校验：68 核心 + 95 扩展（含 Batch 2B 新增 18 项 = 163 总活跃）+ ALL_ACTIVE_FILES 兼容别名
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 95);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);
  assert.deepEqual(manifest.ALL_ACTIVE_FILES, manifest.REQUIRED_ACTIVE_FILES);
});

test('Batch 1A P0-1: panel resolveImportActionUi 在三种缺失层级下正确映射且不对 extended 亮警报点', () => {
  const panelMod = require('../src/panel/panel.js');

  // 1. core 缺失：维持现有导入文案 + 强调色 + 亮警报点
  assert.deepEqual(
    panelMod.resolveImportActionUi({
      status: 'idle',
      running: false,
      assetsMissing: true,
      coreMissing: true,
      extendedMissing: false,
      missingTier: 'core',
    }),
    {
      label: '导入素材',
      color: '#7d2922',
      disabled: false,
      showMissingDot: true,
      ariaLabel: '导入正版《以撒的结合》素材（当前缺少外置素材）',
    }
  );

  // 2. extended 缺失（老用户刚升级）：不亮红/橙警报点，普通主色「补全素材」
  assert.deepEqual(
    panelMod.resolveImportActionUi({
      status: 'idle',
      running: false,
      assetsMissing: false,
      coreMissing: false,
      extendedMissing: true,
      missingTier: 'extended',
      extendedMissingCount: 5,
    }),
    {
      label: '补全素材',
      color: '#2b2420',
      disabled: false,
      showMissingDot: false,
      ariaLabel: '检测到新版扩展素材，点击一键增量补全',
    }
  );

  // 3. none 常态：普通「导入素材」，不亮警报点
  assert.deepEqual(
    panelMod.resolveImportActionUi({
      status: 'idle',
      running: false,
      assetsMissing: false,
      coreMissing: false,
      extendedMissing: false,
      missingTier: 'none',
    }),
    {
      label: '导入素材',
      color: '#2b2420',
      disabled: false,
      showMissingDot: false,
      ariaLabel: '导入正版《以撒的结合》素材',
    }
  );
});

test('Batch 1A P0-2: 4 种手势脉冲彩圈仅在 F9 调试 HUD 开启时绘制，关闭时彻底跳过', () => {
  const { Renderer } = require('../src/engine/renderer.js');

  function makeMockCanvas() {
    const strokes = [];
    const ctx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      translate() {},
      scale() {},
      rotate() {},
      beginPath() {},
      arc() {},
      ellipse() {},
      fill() {},
      fillRect() {},
      stroke() {
        strokes.push({ strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, alpha: this.globalAlpha });
      },
      strokeRect() {},
      drawImage() {},
    };
    const canvas = {
      width: 640,
      height: 360,
      style: {},
      getContext() {
        return ctx;
      },
    };
    return { canvas, strokes };
  }

  const feedbackColors = ['#f43f5e', '#a855f7', '#f59e0b', '#38bdf8'];

  // 1. debugHudVisible = false（默认常态）：全部 4 种手势脉冲彩圈均不绘制
  for (const color of feedbackColors) {
    const { canvas, strokes } = makeMockCanvas();
    const renderer = new Renderer(canvas);
    renderer.render(
      {
        pet: {
          x: 200,
          y: 180,
          scale: 2,
          bodyRadius: 24,
          feedback: { label: 'TEST', color, progress: 0.35 },
        },
        debugHudVisible: false,
      },
      { isVisible: () => false, render() {} }
    );
    assert.equal(
      strokes.some((s) => s.strokeStyle === color),
      false,
      `pulse ring for ${color} must NOT be drawn when debugHudVisible is false`
    );
  }

  // 2. debugHudVisible = true（F9 调试态）：全部 4 种手势脉冲彩圈均正常绘制
  for (const color of feedbackColors) {
    const { canvas, strokes } = makeMockCanvas();
    const renderer = new Renderer(canvas);
    renderer.render(
      {
        pet: {
          x: 200,
          y: 180,
          scale: 2,
          bodyRadius: 24,
          feedback: { label: 'TEST', color, progress: 0.35 },
        },
        debugHudVisible: true,
      },
      { isVisible: () => true, render() {} }
    );
    assert.equal(
      strokes.some((s) => s.strokeStyle === color),
      true,
      `pulse ring for ${color} MUST be drawn when debugHudVisible is true`
    );
  }
});

test('Batch 1B-1: parseStringTableByCategories 多分类解析与 parseStringTableItems 向后兼容', () => {
  const sta = `
<stringtable>
  <languages>
    <language name="Key" />
    <language name="English" />
    <language name="Japanese" />
    <language name="Korean" />
    <language name="Chinese (Simple)" />
  </languages>
  <category name="Items">
    <key name="THE_SOUL_NAME"><string>The Soul</string><string>jp</string><string>kr</string><string>灵魂</string></key>
  </category>
  <category name="PocketItems">
    <key name="THE_SOUL_NAME"><string>Soul of Isaac</string><string>jp</string><string>kr</string><string>以撒的灵魂</string></key>
    <key name="POCKETITEM_FOOL_NAME"><string>0 - The Fool</string><string>jp</string><string>kr</string><string>0-愚者</string></key>
  </category>
</stringtable>
`;
  const byCat = rebuilders.parseStringTableByCategories(sta, ['Items', 'PocketItems']);
  assert.equal(byCat.get('items').get('THE_SOUL_NAME').zh, '灵魂');
  assert.equal(byCat.get('pocketitems').get('THE_SOUL_NAME').zh, '以撒的灵魂');
  assert.equal(byCat.get('pocketitems').get('POCKETITEM_FOOL_NAME').zh, '0-愚者');

  // 向后兼容薄包装 parseStringTableItems 严格隔离在 Items 分类
  const itemsOnly = rebuilders.parseStringTableItems(sta);
  assert.equal(itemsOnly.get('THE_SOUL_NAME').zh, '灵魂');
  assert.equal(itemsOnly.has('POCKETITEM_FOOL_NAME'), false);
});

test('Batch 1B-2: rebuildPocketCatalog 正/逆塔罗牌、13 色药丸与药丸极性/裁切映射', () => {
  const pocketXml = `
<pocketitems>
  <card id="1" type="tarot" name="#FOOL_NAME" description="#FOOL_DESC" />
  <card id="22" type="tarot" name="#WORLD_NAME" description="#WORLD_DESC" />
  <card id="56" type="tarot_reverse" name="#FOOL_REV_NAME" description="#FOOL_REV_DESC" />
  <card id="77" type="tarot_reverse" name="#WORLD_REV_NAME" description="#WORLD_REV_DESC" />
  <pilleffect id="0" name="#PILL_0" class="1+" />
  <pilleffect id="1" name="#PILL_1" class="2-" />
  <pilleffect id="2" name="#PILL_2" class="3" />
  <pilleffect id="3" name="#PILL_3" class="0" />
</pocketitems>
`;
  const sta = `
<stringtable>
  <languages>
    <language name="Key" />
    <language name="English" />
    <language name="Chinese (Simple)" />
  </languages>
  <category name="PocketItems">
    <key name="FOOL_NAME"><string>0 - The Fool</string><string>0-愚者</string></key>
    <key name="FOOL_DESC"><string>Where journey begins</string><string>旅程开始之地</string></key>
    <key name="WORLD_NAME"><string>XXI - The World</string><string>XXI-世界</string></key>
    <key name="WORLD_DESC"><string>Open your eyes and see</string><string>睁眼洞察世界</string></key>
    <key name="FOOL_REV_NAME"><string>0 - The Fool?</string><string>0-愚者？</string></key>
    <key name="FOOL_REV_DESC"><string>Let go and move on</string><string>一切从零开始</string></key>
    <key name="WORLD_REV_NAME"><string>XXI - The World?</string><string>XXI-世界？</string></key>
    <key name="WORLD_REV_DESC"><string>Step into the abyss</string><string>步入无尽深渊</string></key>
    <key name="PILL_0"><string>Bad Gas</string><string>剧毒臭屁</string></key>
    <key name="PILL_1"><string>Bad Trip</string><string>过激幻觉</string></key>
    <key name="PILL_2"><string>Experimental Pill</string><string>实验性胶囊</string></key>
    <key name="PILL_3"><string>I Found Pills</string><string>我找到了药丸</string></key>
  </category>
</stringtable>
`;
  const cardfrontsAnm2 = `
<AnimatedActor>
  <Animations>
    <Animation Name="00_TheFool"><LayerAnimations><LayerAnimation><Frame XCrop="0" YCrop="0" Width="16" Height="24" Visible="true"/></LayerAnimation></LayerAnimations></Animation>
    <Animation Name="01_TheMagician"><LayerAnimations><LayerAnimation><Frame XCrop="16" YCrop="0" Width="16" Height="24" Visible="true"/></LayerAnimation></LayerAnimations></Animation>
  </Animations>
</AnimatedActor>
`;
  const pillColorAnm2s = [
    {
      colorId: 1,
      key: 'blue-blue',
      nameZh: '蓝-蓝',
      xml: `<AnimatedActor><Animations><Animation Name="Idle"><LayerAnimations><LayerAnimation><Frame XCrop="0" YCrop="0" Width="32" Height="32" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`,
    },
    {
      colorId: 13,
      key: 'white-yellow',
      nameZh: '白-黄',
      xml: `<AnimatedActor><Animations><Animation Name="Idle"><LayerAnimations><LayerAnimation><Frame XCrop="96" YCrop="96" Width="32" Height="32" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`,
    },
  ];

  const cat = rebuilders.rebuildPocketCatalog({
    pocketitemsXml: pocketXml,
    stringtableSta: sta,
    uiCardfrontsAnm2: cardfrontsAnm2,
    uiCardspillsAnm2: '',
    pillColorAnm2s,
  });

  assert.equal(cat.meta.version, 1);
  assert.equal(cat.tarot_cards.length, 2);
  assert.equal(cat.reverse_tarot_cards.length, 2);
  assert.equal(cat.tarot_cards[0].reversed, false);
  assert.equal(cat.tarot_cards[0].name_zh, '0-愚者');
  assert.equal(cat.tarot_cards[0].hud_anim, '00_TheFool');
  assert.deepEqual(cat.tarot_cards[0].crop, { x: 0, y: 0, w: 16, h: 24 });
  assert.equal(cat.reverse_tarot_cards[0].reversed, true);
  assert.equal(cat.reverse_tarot_cards[0].name_zh, '0-愚者？');
  assert.deepEqual(cat.reverse_tarot_cards[0].crop, { x: 0, y: 0, w: 16, h: 24 });

  assert.equal(cat.pill_colors.length, 2);
  assert.deepEqual(cat.pill_colors[0].pickup_crop, { x: 0, y: 0, w: 32, h: 32 });
  assert.deepEqual(cat.pill_colors[0].hud_crop, { x: 0, y: 0, w: 16, h: 16 });
  assert.deepEqual(cat.pill_colors[1].pickup_crop, { x: 96, y: 96, w: 32, h: 32 });
  assert.deepEqual(cat.pill_colors[1].hud_crop, { x: 48, y: 48, w: 16, h: 16 });

  assert.deepEqual(
    cat.pill_effects.map((e) => ({ id: e.id, name_zh: e.name_zh, polarity: e.polarity })),
    [
      { id: 0, name_zh: '剧毒臭屁', polarity: 'positive' },
      { id: 1, name_zh: '过激幻觉', polarity: 'negative' },
      { id: 2, name_zh: '实验性胶囊', polarity: 'neutral' },
      { id: 3, name_zh: '我找到了药丸', polarity: 'neutral' },
    ]
  );
});

test('Batch 1B-3: pocket_catalog.js 与老用户 68 核心降级（缺 v1.0.2 扩展资产零抛错）', () => {
  const pocketCatalogCore = require('../src/core/pocket_catalog.js');
  const coreSet = new Set(manifest.CORE_REQUIRED_FILES);

  // 老用户仅有 68 项核心资产，缺失全部 77 项 v1.0.2 扩展资产
  const status = manifest.inspectActiveAssetsStatus((rel) => (coreSet.has(rel) ? `/legacy/${rel}` : null));
  assert.equal(status.core.complete, true);
  assert.equal(status.core.total, 68);
  assert.equal(status.coreMissing, false);
  assert.equal(status.extendedMissing, true);
  assert.equal(status.missingTier, 'extended');
  assert.equal(status.extended.missing.length, 95);

  // pocket_catalog 缺失或损坏时静默返回 null / ready:false，绝不抛错
  assert.equal(pocketCatalogCore.loadPocketCatalog({ rawAssetResolver: () => null }), null);
  assert.deepEqual(pocketCatalogCore.loadPocketCatalogStatus({ rawAssetResolver: () => null }), {
    ready: false,
    catalog: null,
  });
});

test('v1.0.3-P0: 纯忏悔 163 项双版本候选路径回归锁死（bomb_fuse_fizzle / pill_gulp / pill_vomit / moms_random_pill）', () => {
  // 1. 严格锁定 163 项活跃基线不变
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 95);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);

  // 2. 4 个纯 Repentance 缺失项必须同时保留 Rep+ 首候选与纯 Repentance 原生次候选
  const dualSpecs = [
    {
      slot: 'bomb_fuse_fizzle',
      repPlusPrimary: 'resources/sfx/bomb_fuse_fizzle.wav',
      pureRepSecondary: 'resources-dlc3/sfx/matchstick.wav',
      pureRepFallback: 'resources/sfx/firedeath hiss.wav',
    },
    {
      slot: 'pill_gulp',
      repPlusPrimary: 'resources/sfx/megafatty/megafatty_gulp.wav',
      pureRepSecondary: 'resources/sfx/large chew.wav',
      pureRepFallback: 'resources/sfx/mouth full.wav',
    },
    {
      slot: 'pill_vomit',
      repPlusPrimary: 'resources/sfx/megafatty/megafatty_vomit.wav',
      pureRepSecondary: 'resources/sfx/gurgbarf1.wav',
      pureRepFallback: 'resources/sfx/boss spit blob barf 1.wav',
    },
    {
      slot: 'moms_random_pill',
      repPlusPrimary: 'resources/sfx/moms_random_pill.wav',
      pureRepSecondary: 'resources-dlc3/sfx/voiceover/experimental pill_1.wav',
      pureRepFallback: 'resources/sfx/voiceover/i found pills 3.wav',
    },
  ];

  const plusDir = makeTempDir('baby-plum-v103-p0-plus-');
  const pureDir = makeTempDir('baby-plum-v103-p0-pure-');
  try {
    for (const spec of dualSpecs) {
      const entry = manifest.V102_SFX_ASSET_MAPPINGS.find((m) => m.slot === spec.slot);
      assert.ok(entry, `missing V102_SFX_ASSET_MAPPINGS entry for ${spec.slot}`);
      assert.equal(entry.sources[0], spec.repPlusPrimary, `${spec.slot} must keep Rep+ primary`);
      assert.ok(entry.sources.includes(spec.pureRepSecondary), `${spec.slot} must include pure Repentance secondary`);
      assert.ok(entry.sources.includes(spec.pureRepFallback), `${spec.slot} must include pure Repentance fallback`);

      // Repentance+ 目录同时存在首/次候选 -> 严格优先命中首候选
      writeFileDeep(path.join(plusDir, ...spec.repPlusPrimary.split('/')), `PLUS:${spec.slot}`);
      writeFileDeep(path.join(plusDir, ...spec.pureRepSecondary.split('/')), `PURE:${spec.slot}`);
      assert.equal(
        manifest.resolveExtractedSourcePath(plusDir, entry.sources),
        path.join(plusDir, ...spec.repPlusPrimary.split('/'))
      );

      // 纯 Repentance 目录仅有原生次候选 -> 精确命中次候选
      writeFileDeep(path.join(pureDir, ...spec.pureRepSecondary.split('/')), `PURE:${spec.slot}`);
      assert.equal(
        manifest.resolveExtractedSourcePath(pureDir, entry.sources),
        path.join(pureDir, ...spec.pureRepSecondary.split('/'))
      );
    }

    // 3. 官方 filelist 裁剪器在纯 Repentance filelist（不含 4 个 Rep+ 路径）下必须保留全部纯忏悔次候选
    const pureFilelistInput = dualSpecs.map((s) => s.pureRepSecondary).join('\n');
    const trimmedLines = importer
      .buildActiveExtractorFilelist(pureFilelistInput)
      .split(/\r?\n/)
      .filter(Boolean);
    for (const spec of dualSpecs) {
      assert.ok(
        trimmedLines.includes(spec.pureRepSecondary),
        `trimmed filelist must retain pure Repentance candidate ${spec.pureRepSecondary}`
      );
    }

    // 4. resources.zh 扩展顺序必须优先命中 resources-dlc3.zh 再回退非中文目录
    const expandedFont = manifest.expandResourceCandidates(['resources.zh/font/teammeatfontextended16bold.fnt']);
    assert.deepEqual(expandedFont, [
      'resources.zh/font/teammeatfontextended16bold.fnt',
      'resources-dlc3.zh/font/teammeatfontextended16bold.fnt',
      'resources-dlc3/font/teammeatfontextended16bold.fnt',
      'resources/font/teammeatfontextended16bold.fnt',
    ]);

    // 5. 全量 163 项横向防退化断言：禁止任何条目仅依赖已知 Repentance+ 独占路径而无纯忏悔原生候选
    const repPlusOnlyPaths = new Set([
      'resources.zh/font/teammeatfontextended16bold.fnt',
      'resources.zh/font/teammeatfontextended16bold_0.png',
      'resources.zh/font/teammeatfontextended16bold_1.png',
      'resources/sfx/the_d6_roll.wav',
      'resources-dlc3/sfx/the_d6_roll.wav',
      'resources/sfx/bomb_fuse_fizzle.wav',
      'resources-dlc3/sfx/bomb_fuse_fizzle.wav',
      'resources/sfx/megafatty/megafatty_gulp.wav',
      'resources-dlc3/sfx/megafatty/megafatty_gulp.wav',
      'resources/sfx/megafatty/megafatty_vomit.wav',
      'resources-dlc3/sfx/megafatty/megafatty_vomit.wav',
      'resources/sfx/moms_random_pill.wav',
      'resources-dlc3/sfx/moms_random_pill.wav',
    ]);
    const allMappings = [
      ...manifest.DIRECT_ASSET_MAPPINGS,
      ...manifest.DELIRIUM_SKIN_MAPPINGS,
      ...manifest.SFX_ASSET_MAPPINGS,
      ...manifest.V102_DIRECT_ASSET_MAPPINGS,
      ...manifest.V102_SFX_ASSET_MAPPINGS,
    ];
    for (const item of allMappings) {
      const expanded = manifest.expandResourceCandidates(item.sources);
      const hasPureCandidate = expanded.some((p) => !repPlusOnlyPaths.has(p.toLowerCase()));
      assert.ok(hasPureCandidate, `${item.targetRel} must have at least one pure Repentance candidate`);
    }
  } finally {
    fs.rmSync(plusDir, { recursive: true, force: true });
    fs.rmSync(pureDir, { recursive: true, force: true });
  }
});
