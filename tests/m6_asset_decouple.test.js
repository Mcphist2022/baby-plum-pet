'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const assetPaths = require('../src/core/asset_paths.js');
const itemCatalogCore = require('../src/core/item_catalog.js');
const { IsaacBMFont } = require('../src/core/isaac_bmfont.js');
const mainModule = require('../main.js');
const iconGen = require('../scripts/generate_icon.js');

const ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFileRecursive(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function buildMinimalBmFontBinary(pageFileName = 'TestFont_0.png') {
  const fontName = Buffer.from('TestFont\0', 'utf8');
  const infoSize = 14 + fontName.length;
  const commonSize = 15;
  const pageBuf = Buffer.from(`${pageFileName}\0`, 'utf8');
  const pagesSize = pageBuf.length;
  const charsSize = 20;
  const buf = Buffer.alloc(4 + (5 + infoSize) + (5 + commonSize) + (5 + pagesSize) + (5 + charsSize));
  let off = 0;

  buf[0] = 0x42;
  buf[1] = 0x4d;
  buf[2] = 0x46;
  buf[3] = 3;
  off = 4;

  buf.writeUInt8(1, off);
  buf.writeUInt32LE(infoSize, off + 1);
  off += 5;
  buf.writeInt16LE(-16, off);
  buf.writeUInt16LE(100, off + 4);
  fontName.copy(buf, off + 14);
  off += infoSize;

  buf.writeUInt8(2, off);
  buf.writeUInt32LE(commonSize, off + 1);
  off += 5;
  buf.writeUInt16LE(25, off);
  buf.writeUInt16LE(22, off + 2);
  buf.writeUInt16LE(256, off + 4);
  buf.writeUInt16LE(256, off + 6);
  buf.writeUInt16LE(1, off + 8);
  off += commonSize;

  buf.writeUInt8(3, off);
  buf.writeUInt32LE(pagesSize, off + 1);
  off += 5;
  pageBuf.copy(buf, off);
  off += pagesSize;

  buf.writeUInt8(4, off);
  buf.writeUInt32LE(charsSize, off + 1);
  off += 5;
  buf.writeUInt32LE(65, off); // 'A'
  buf.writeUInt16LE(0, off + 4);
  buf.writeUInt16LE(0, off + 6);
  buf.writeUInt16LE(12, off + 8);
  buf.writeUInt16LE(16, off + 10);
  buf.writeInt16LE(0, off + 12);
  buf.writeInt16LE(2, off + 14);
  buf.writeInt16LE(12, off + 16);
  buf.writeUInt8(0, off + 18);
  buf.writeUInt8(15, off + 19);

  return buf;
}

test('M6-A1 三级 assets/raw 优先级（L1 > L2 > L3）、前缀归一化与 file:// URL 生成', () => {
  const tmp = makeTempDir('baby-plum-m6-tiers-');
  try {
    const l1Base = path.join(tmp, 'user data dir'); // 含空格以验证 file:// 编码
    const l2Base = path.join(tmp, 'resources_dir');
    const l3Base = path.join(tmp, 'app_root');

    const l1File = path.join(l1Base, 'assets', 'raw', 'babyplum.png');
    const l2File = path.join(l2Base, 'assets', 'raw', 'babyplum.png');
    const l3File = path.join(l3Base, 'assets', 'raw', 'babyplum.png');
    const l2Only = path.join(l2Base, 'assets', 'raw', 'tears', 'BulletAtlas.png');
    const l3Only = path.join(l3Base, 'assets', 'raw', 'fonts', 'teammeatfontextended16bold.fnt');

    writeFileRecursive(l1File, 'L1');
    writeFileRecursive(l2File, 'L2');
    writeFileRecursive(l3File, 'L3');
    writeFileRecursive(l2Only, 'L2-ONLY');
    writeFileRecursive(l3Only, 'L3-ONLY');

    const opts = { userDataDir: l1Base, resourcesPath: l2Base, appRootDir: l3Base };

    // L1 胜出（同时兼容不带前缀与带 assets/raw/ 前缀）
    assert.equal(assetPaths.resolveRawAssetPath('babyplum.png', opts), l1File);
    assert.equal(assetPaths.resolveRawAssetPath('assets/raw/babyplum.png', opts), l1File);
    assert.equal(assetPaths.resolveRawAssetPath('./assets\\raw\\babyplum.png', opts), l1File);

    // file:// URL 正确编码空格并可无损还原路径
    const l1Url = assetPaths.resolveRawAssetUrl('babyplum.png', opts);
    assert.ok(l1Url && l1Url.startsWith('file:///'), `expected file:// URL, got ${l1Url}`);
    assert.equal(l1Url.includes('%20'), true);
    assert.equal(fileURLToPath(l1Url), l1File);

    // L1 缺失时回退 L2
    assert.equal(assetPaths.resolveRawAssetPath('tears/BulletAtlas.png', opts), l2Only);
    assert.equal(assetPaths.resolveRawAssetPath('assets/raw/tears/BulletAtlas.png', opts), l2Only);

    // L1/L2 均缺失时回退 L3
    assert.equal(assetPaths.resolveRawAssetPath('fonts/teammeatfontextended16bold.fnt', opts), l3Only);

    // 目录 URL 解析返回以 / 结尾的 file:// URL
    const fontsDirUrl = assetPaths.resolveRawAssetDirUrl('fonts', opts);
    assert.ok(fontsDirUrl && fontsDirUrl.startsWith('file:///') && fontsDirUrl.endsWith('/'));
    assert.equal(path.resolve(fileURLToPath(fontsDirUrl)), path.dirname(l3Only));

    // 删除 L1 文件后自动降级至 L2
    fs.unlinkSync(l1File);
    assert.equal(assetPaths.resolveRawAssetPath('babyplum.png', opts), l2File);

    // 三级全缺失返回 null
    assert.equal(assetPaths.resolveRawAssetPath('nonexistent/missing.png', opts), null);
    assert.equal(assetPaths.resolveRawAssetUrl('nonexistent/missing.png', opts), null);
    assert.equal(assetPaths.resolveRawAssetDirUrl('nonexistent_dir', opts), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M6-A2 严格路径穿越拦截（.. / 绝对路径 / 盘符 / 空字节）', () => {
  const tmp = makeTempDir('baby-plum-m6-traversal-');
  try {
    const appRoot = path.join(tmp, 'app');
    const secretOutside = path.join(tmp, 'secret.txt');
    writeFileRecursive(secretOutside, 'TOP_SECRET');
    writeFileRecursive(path.join(appRoot, 'assets', 'raw', 'ok.png'), 'OK');

    const opts = { userDataDir: null, resourcesPath: null, appRootDir: appRoot };
    const maliciousInputs = [
      '../secret.txt',
      '../../secret.txt',
      '../../../secret.txt',
      'assets/raw/../../../secret.txt',
      'fonts/../../../../secret.txt',
      '..\\..\\..\\secret.txt',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'D:/baby_plum_pet/package.json',
      'ok.png\0.txt',
      '',
      '   ',
      null,
      undefined,
    ];

    for (const bad of maliciousInputs) {
      assert.equal(assetPaths.resolveRawAssetPath(bad, opts), null, `must block path: ${String(bad)}`);
      assert.equal(assetPaths.resolveRawAssetUrl(bad, opts), null, `must block url: ${String(bad)}`);
    }

    assert.equal(assetPaths.resolveRawAssetDirUrl('../..', opts), null);
    assert.equal(assetPaths.resolveRawAssetDirUrl('assets/raw/../../..', opts), null);
    assert.equal(assetPaths.resolveRawAssetPath('ok.png', opts), path.join(appRoot, 'assets', 'raw', 'ok.png'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M6-A3 seedExternalRawAssetsAsync 增量沉淀、版本跳过、不覆盖已有文件与单文件失败容错', async () => {
  const tmp = makeTempDir('baby-plum-m6-seed-');
  try {
    const sourceRawDir = path.join(tmp, 'resources', 'assets', 'raw');
    const targetRawDir = path.join(tmp, 'userData', 'assets', 'raw');

    writeFileRecursive(path.join(sourceRawDir, 'babyplum.png'), 'SRC_BABYPLUM');
    writeFileRecursive(path.join(sourceRawDir, 'fonts', 'a.fnt'), 'SRC_FONT');
    // 预置一个用户已有文件，验证增量沉淀绝不覆盖
    writeFileRecursive(path.join(targetRawDir, 'babyplum.png'), 'USER_CUSTOM_BABYPLUM');

    // 1. 首次增量沉淀：仅复制缺失的 fonts/a.fnt，保留用户 babyplum.png，写入 .seed_meta.json
    const first = await assetPaths.seedExternalRawAssetsAsync({
      sourceRawDir,
      targetRawDir,
      appVersion: '1.0.0',
    });
    assert.equal(first.skipped, false);
    assert.equal(first.reason, 'seeded');
    assert.equal(first.copied, 1);
    assert.equal(first.existing, 1);
    assert.equal(first.failed, 0);
    assert.equal(fs.readFileSync(path.join(targetRawDir, 'babyplum.png'), 'utf8'), 'USER_CUSTOM_BABYPLUM');
    assert.equal(fs.readFileSync(path.join(targetRawDir, 'fonts', 'a.fnt'), 'utf8'), 'SRC_FONT');

    const meta = JSON.parse(fs.readFileSync(path.join(targetRawDir, '.seed_meta.json'), 'utf8'));
    assert.equal(meta.version, '1.0.0');
    assert.equal(meta.fileCount, 2);

    // 2. 同版本二次调用直接跳过全量扫描
    writeFileRecursive(path.join(sourceRawDir, 'extra_new.png'), 'NEW_ASSET');
    const second = await assetPaths.seedExternalRawAssetsAsync({
      sourceRawDir,
      targetRawDir,
      appVersion: '1.0.0',
    });
    assert.equal(second.skipped, true);
    assert.equal(second.reason, 'already_seeded');
    assert.equal(fs.existsSync(path.join(targetRawDir, 'extra_new.png')), false);

    // 3. 新版本升级后增量补齐新增文件
    const third = await assetPaths.seedExternalRawAssetsAsync({
      sourceRawDir,
      targetRawDir,
      appVersion: '1.0.1',
    });
    assert.equal(third.skipped, false);
    assert.equal(third.copied, 1);
    assert.equal(third.existing, 2);
    assert.equal(fs.readFileSync(path.join(targetRawDir, 'extra_new.png'), 'utf8'), 'NEW_ASSET');

    // 4. 同目录或缺失源目录安全跳过
    const sameDirRes = await assetPaths.seedExternalRawAssetsAsync({
      sourceRawDir,
      targetRawDir: sourceRawDir,
      appVersion: '1.0.1',
    });
    assert.equal(sameDirRes.skipped, true);
    assert.equal(sameDirRes.reason, 'same_dir');

    const missingSrcRes = await assetPaths.seedExternalRawAssetsAsync({
      sourceRawDir: path.join(tmp, 'does_not_exist'),
      targetRawDir,
      appVersion: '1.0.1',
    });
    assert.equal(missingSrcRes.skipped, true);
    assert.equal(missingSrcRes.reason, 'source_missing');

    // 5. 单文件失败不崩溃且记录告警，其余文件照常复制
    const targetFail = path.join(tmp, 'userDataFail', 'assets', 'raw');
    const warnings = [];
    const customFsp = Object.assign({}, fs.promises, {
      async copyFile(src, dst) {
        if (src.endsWith('babyplum.png')) {
          throw new Error('simulated EACCES');
        }
        return fs.promises.copyFile(src, dst);
      },
    });
    const partial = await assetPaths.seedExternalRawAssetsAsync({
      sourceRawDir,
      targetRawDir: targetFail,
      appVersion: '1.0.1',
      fsp: customFsp,
      logger: { warn: (msg) => warnings.push(msg) },
    });
    assert.equal(partial.skipped, false);
    assert.equal(partial.reason, 'seeded_with_warnings');
    assert.equal(partial.failed, 1);
    assert.equal(partial.copied, 2);
    assert.ok(warnings.length >= 1);
    assert.equal(fs.existsSync(path.join(targetFail, 'fonts', 'a.fnt')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M6-A4 打包态存档路径收口与旧版 exe 同目录 config.json 无损迁移', () => {
  const tmp = makeTempDir('baby-plum-m6-config-');
  try {
    const devRoot = path.join(tmp, 'dev_repo');
    const isolatedDir = path.join(tmp, 'isolated_data');
    const exeDir = path.join(tmp, 'install_dir');
    const userDataDir = path.join(tmp, 'appdata_userData');
    const fakeExe = path.join(exeDir, 'BabyPlumPet.exe');

    // 1. 开发态（!isPackaged 且无 BABY_PLUM_DATA_DIR）继续走 appRootDir
    assert.equal(
      mainModule.resolveConfigDirectory({
        env: {},
        app: { isPackaged: false, getPath: () => userDataDir },
        appRootDir: devRoot,
        execPath: fakeExe,
      }),
      devRoot
    );

    // 2. 设置 BABY_PLUM_DATA_DIR 严格走隔离目录（无论打包与否）
    assert.equal(
      mainModule.resolveConfigDirectory({
        env: { BABY_PLUM_DATA_DIR: isolatedDir },
        app: { isPackaged: true, getPath: () => userDataDir },
        appRootDir: devRoot,
        execPath: fakeExe,
      }),
      path.resolve(isolatedDir)
    );

    // 3. 打包态 + 旧版 exe 同目录有 config.json 且 userData 无 -> 无损复制迁移到 userData
    const legacyContent = JSON.stringify({ schema_version: 1, scale: 3, skin: 'fruity' });
    writeFileRecursive(path.join(exeDir, 'config.json'), legacyContent);

    const resolvedPackaged = mainModule.resolveConfigDirectory({
      env: {},
      app: { isPackaged: true, getPath: () => userDataDir },
      appRootDir: devRoot,
      execPath: fakeExe,
    });
    assert.equal(resolvedPackaged, userDataDir);
    assert.equal(fs.existsSync(path.join(userDataDir, 'config.json')), true);
    assert.equal(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'), legacyContent);
    // 原文件保持无损
    assert.equal(fs.existsSync(path.join(exeDir, 'config.json')), true);

    // 4. userData 已有 config.json 时绝不被旧文件覆盖
    const newerContent = JSON.stringify({ schema_version: 1, scale: 1, skin: 'delirium' });
    fs.writeFileSync(path.join(userDataDir, 'config.json'), newerContent, 'utf8');
    mainModule.resolveConfigDirectory({
      env: {},
      app: { isPackaged: true, getPath: () => userDataDir },
      appRootDir: devRoot,
      execPath: fakeExe,
    });
    assert.equal(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'), newerContent);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M6-A5 item_catalog.js 外置目录加载（catalogPath / rawAssetResolver）与缺失降级', () => {
  const tmp = makeTempDir('baby-plum-m6-catalog-');
  try {
    const extCatalogPath = path.join(tmp, 'userData', 'assets', 'raw', 'items', 'items_catalog.json');
    writeFileRecursive(
      extCatalogPath,
      JSON.stringify({
        schema_version: 2,
        items: [
          { id: 3, type: 'passive', quality: 3, name_en: 'Spoon Bender', name_zh: '外置弯勺', interactive_tier: 'planned_interactive' },
          { id: 416, type: 'passive', quality: 2, name_en: 'Deep Pockets', name_zh: '外置深口袋', interactive_tier: 'collectible_only' },
          { id: 515, type: 'active', quality: 3, name_en: 'Mystery Gift', name_zh: '神秘礼物', interactive_tier: 'collectible_only' },
        ],
      })
    );

    // 1. 显式 catalogPath 加载
    const byPath = itemCatalogCore.loadItemCatalog({ catalogPath: extCatalogPath });
    assert.equal(byPath.source, 'file');
    assert.equal(byPath.totalCount, 2); // #515 仍被严格剔除
    assert.equal(itemCatalogCore.getItemById(byPath, 3).name_zh, '外置弯勺');

    // 2. rawAssetResolver 三级解析器加载
    const byResolver = itemCatalogCore.loadItemCatalog({
      rawAssetResolver: (rel) =>
        assetPaths.resolveRawAssetPath(rel, {
          userDataDir: path.join(tmp, 'userData'),
          resourcesPath: null,
          appRootDir: path.join(tmp, 'empty_root'),
        }),
    });
    assert.equal(byResolver.source, 'file');
    assert.equal(byResolver.totalCount, 2);
    assert.equal(itemCatalogCore.getItemById(byResolver, 416).name_zh, '外置深口袋');

    // 3. 缺失时安全降级为内置兜底目录（不报错、含核心兼容道具）
    const degraded = itemCatalogCore.loadItemCatalog({
      rawAssetResolver: () => null,
    });
    assert.equal(degraded.source, 'fallback');
    assert.ok(degraded.totalCount >= 10);
    assert.ok(itemCatalogCore.getItemById(degraded, 416));
    assert.ok(itemCatalogCore.getItemById(degraded, 3));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M6-A6 IsaacBMFont 支持 IPC 结构化 { bytes, fontDirUrl } 与 file:// 页图加载', async () => {
  const fntBuf = buildMinimalBmFontBinary('MixedCase_0.png');
  const attempted = [];
  const font = new IsaacBMFont({
    readBytes: async () => ({
      bytes: new Uint8Array(fntBuf.buffer, fntBuf.byteOffset, fntBuf.byteLength),
      fontDirUrl: 'file:///C:/external/assets/raw/fonts/',
    }),
    imageLoader: async (url) => {
      attempted.push(url);
      if (url === 'file:///C:/external/assets/raw/fonts/mixedcase_0.png') {
        return { complete: true, naturalWidth: 256, naturalHeight: 256 };
      }
      return null;
    },
  });

  await font.load();
  assert.equal(font.isReady(), true);
  assert.equal(font.isUsingBmFont(), true);
  assert.equal(font.getStatus().mode, 'bmfont');
  assert.deepEqual(attempted, [
    'file:///C:/external/assets/raw/fonts/MixedCase_0.png',
    'file:///C:/external/assets/raw/fonts/mixedcase_0.png',
  ]);
  assert.deepEqual(font.getStatus().loadedPageUrls, [
    'file:///C:/external/assets/raw/fonts/mixedcase_0.png',
  ]);
});

test('M6-A7 scripts/generate_icon.js 双模式（有 raw 与无 raw）生成合法 7 层 32bpp 像素 .ico', () => {
  const tmp = makeTempDir('baby-plum-m6-icon-');
  try {
    // 1. 有 raw 模式：构造 512×448 RGBA 测试图，在 Idle 首帧 { x: 0, y: 128, width: 64, height: 64 } 内绘制 2 色锐利像素图案
    const w = 512;
    const h = 448;
    const rgba = Buffer.alloc(w * h * 4);
    for (let y = 140; y < 180; y += 1) {
      for (let x = 12; x < 52; x += 1) {
        const off = (y * w + x) * 4;
        const isBorder = x === 12 || x === 51 || y === 140 || y === 179;
        rgba[off] = isBorder ? 43 : 229;
        rgba[off + 1] = isBorder ? 36 : 136;
        rgba[off + 2] = isBorder ? 32 : 158;
        rgba[off + 3] = 255;
      }
    }
    const syntheticRawPng = path.join(tmp, 'assets', 'raw', 'babyplum.png');
    writeFileRecursive(syntheticRawPng, iconGen.encodePngRgba(w, h, rgba));

    const rawIcoPath = path.join(tmp, 'out_raw', 'icon.ico');
    const rawResult = iconGen.generateIcon({
      sourcePngPath: syntheticRawPng,
      outputPath: rawIcoPath,
    });
    assert.equal(rawResult.mode, 'raw');
    assert.deepEqual(rawResult.sizes, [16, 24, 32, 48, 64, 128, 256]);
    assert.equal(fs.existsSync(rawIcoPath), true);

    const rawIcoBuf = fs.readFileSync(rawIcoPath);
    const rawParsed = iconGen.parseIcoHeader(rawIcoBuf);
    assert.equal(rawParsed.type, 1);
    assert.equal(rawParsed.count, 7);
    assert.deepEqual(
      rawParsed.entries.map((e) => e.width),
      [16, 24, 32, 48, 64, 128, 256]
    );
    for (const entry of rawParsed.entries) {
      assert.equal(entry.height, entry.width);
      assert.equal(entry.bitCount, 32);
      assert.equal(entry.isPng, true);
      assert.equal(entry.pngWidth, entry.width);
      assert.equal(entry.pngHeight, entry.height);
    }

    // 校验 256px 层的 Nearest-Neighbor 锐利性：仅包含原始 2 色（零双线性插值过渡色）
    const entry256 = rawParsed.entries[6];
    const png256 = rawIcoBuf.subarray(entry256.imageOffset, entry256.imageOffset + entry256.bytesInRes);
    const decoded256 = iconGen.decodePng(png256);
    assert.equal(decoded256.width, 256);
    assert.equal(decoded256.height, 256);
    const uniqueColors = new Set();
    for (let i = 0; i < decoded256.rgba.length; i += 4) {
      uniqueColors.add(`${decoded256.rgba[i]},${decoded256.rgba[i + 1]},${decoded256.rgba[i + 2]},${decoded256.rgba[i + 3]}`);
    }
    assert.equal(uniqueColors.size, 2, `nearest-neighbor must preserve exact 2 palette colors, got ${uniqueColors.size}`);

    // 2. 无 raw 降级模式（干净 GitHub 仓库场景）：零报错输出同样 7 层合法 .ico
    const fallbackIcoPath = path.join(tmp, 'out_fallback', 'icon.ico');
    const fallbackResult = iconGen.generateIcon({
      assetPathOptions: { userDataDir: null, resourcesPath: null, appRootDir: path.join(tmp, 'empty_repo') },
      outputPath: fallbackIcoPath,
    });
    assert.equal(fallbackResult.mode, 'fallback');
    assert.equal(fallbackResult.sourcePath, null);
    assert.deepEqual(fallbackResult.sizes, [16, 24, 32, 48, 64, 128, 256]);
    assert.equal(fs.existsSync(fallbackIcoPath), true);

    const fbIcoBuf = fs.readFileSync(fallbackIcoPath);
    const fbParsed = iconGen.parseIcoHeader(fbIcoBuf);
    assert.equal(fbParsed.count, 7);
    assert.deepEqual(
      fbParsed.entries.map((e) => e.width),
      [16, 24, 32, 48, 64, 128, 256]
    );
    for (const entry of fbParsed.entries) {
      assert.equal(entry.bitCount, 32);
      assert.equal(entry.isPng, true);
      assert.equal(entry.pngWidth, entry.width);
      assert.equal(entry.pngHeight, entry.height);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M6-A8 package.json 版本号、.gitignore 与 panel.css/panel.js CSS 变量去硬编码契约', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const pkgAgain = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, pkgAgain.version);
  assert.deepEqual(pkg.repository, {
    type: 'git',
    url: 'https://github.com/Mcphist2022/baby-plum-pet.git',
  });
  assert.equal(pkg.scripts['build:icon'], 'node scripts/generate_icon.js');
  assert.equal(pkg.scripts.start, 'electron .');
  assert.equal(pkg.scripts.test, 'node --test');

  const gitignoreLines = fs
    .readFileSync(path.join(ROOT, '.gitignore'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim());
  assert.ok(gitignoreLines.includes('build/icon.ico'), '.gitignore must ignore build/icon.ico');
  assert.ok(gitignoreLines.includes('dist/'), '.gitignore must ignore dist/');

  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  assert.doesNotMatch(panelCss, /url\(["']?\.\.\/\.\.\/assets\/raw\//, 'panel.css must not hardcode ../../assets/raw/');
  assert.ok(panelCss.includes('var(--raw-emptyscreen, none)'));
  assert.ok(panelCss.includes('var(--raw-menuoverlay, none)'));
  assert.ok(panelCss.includes('var(--raw-menushadow, none)'));

  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  assert.ok(panelJs.includes('--raw-emptyscreen'));
  assert.ok(panelJs.includes('--raw-menuoverlay'));
  assert.ok(panelJs.includes('--raw-menushadow'));
});
