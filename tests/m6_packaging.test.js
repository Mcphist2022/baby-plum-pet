'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const buildDist = require('../scripts/build_dist.js');

const ROOT = path.resolve(__dirname, '..');

function makeMinimalAsar(headerObj) {
  const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const paddedLen = (jsonBuf.length + 3) & ~3;
  const paddedJson = Buffer.alloc(paddedLen);
  jsonBuf.copy(paddedJson);

  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(paddedLen + 8, 4);
  prefix.writeUInt32LE(paddedLen + 4, 8);
  prefix.writeUInt32LE(jsonBuf.length, 12);
  return Buffer.concat([prefix, paddedJson]);
}

test('M6-C1 package.json 双轨打包脚本与 electron-builder 依赖 + .gitignore 干净红线校验', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['dist:clean'], 'node scripts/build_dist.js --mode=clean');
  assert.equal(pkg.scripts['dist:full'], 'node scripts/build_dist.js --mode=full');
  assert.ok(pkg.devDependencies && pkg.devDependencies['electron-builder'], 'electron-builder must be in devDependencies');

  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  const lines = gitignore.split(/\r?\n/).map((line) => line.trim());
  assert.ok(lines.includes('dist/'), '.gitignore must ignore dist/');
  assert.ok(lines.includes('build/icon.ico'), '.gitignore must ignore build/icon.ico');
  assert.ok(lines.includes('assets/raw/'), '.gitignore must ignore assets/raw/');
});

test('M6-C2 dist:clean 与 dist:full 双轨构建配置契约（koffi 解包、ASCII 文件名、免 UAC NSIS、GitHub 发布、零 raw 进 asar）', () => {
  assert.equal(buildDist.parseCliMode(['--mode=clean']), 'clean');
  assert.equal(buildDist.parseCliMode(['--mode=full']), 'full');
  assert.equal(buildDist.parseCliMode(['--mode', 'clean']), 'clean');
  assert.equal(buildDist.parseCliMode(['--mode=unknown']), null);
  assert.equal(buildDist.parseCliMode([]), null);

  const cleanCfg = buildDist.buildElectronBuilderConfig('clean');
  const fullCfg = buildDist.buildElectronBuilderConfig('full');

  for (const [label, cfg] of [
    ['clean', cleanCfg],
    ['full', fullCfg],
  ]) {
    assert.equal(cfg.appId, 'com.mcphist.babyplumpet', `${label}: appId`);
    assert.equal(cfg.productName, '糖梅宝宝桌宠', `${label}: productName`);
    assert.equal(cfg.asar, true, `${label}: asar must be true`);
    assert.ok(
      Array.isArray(cfg.asarUnpack) && cfg.asarUnpack.includes('**/node_modules/koffi/**'),
      `${label}: asarUnpack must unpack koffi`
    );

    // files 白名单与强制排除
    for (const required of [
      'main.js',
      'preload.js',
      'panel_preload.js',
      'index.html',
      'panel.html',
      'package.json',
      'src/**',
      'data/**',
      'assets/fonts/**',
      'tools/dsh-balance-bridge/**',
    ]) {
      assert.ok(cfg.files.includes(required), `${label}: files must include ${required}`);
    }
    for (const excluded of ['!assets/raw/**', '!tests/**', '!dist/**', '!config.json', '!*.log', '!scripts/**']) {
      assert.ok(cfg.files.includes(excluded), `${label}: files must exclude ${excluded}`);
    }

    // GitHub publish 配置（确保两轨均生成 resources/app-update.yml）
    assert.deepEqual(cfg.publish, [
      {
        provider: 'github',
        owner: 'Mcphist2022',
        repo: 'baby-plum-pet',
        releaseType: 'release',
      },
    ]);

    // Windows 图标与 NSIS 一键覆盖配置
    assert.equal(cfg.win.icon, 'build/icon.ico');
    assert.equal(cfg.nsis.oneClick, true);
    assert.equal(cfg.nsis.perMachine, false);
    assert.equal(cfg.nsis.createDesktopShortcut, true);
    assert.equal(cfg.nsis.createStartMenuShortcut, true);
    assert.equal(cfg.nsis.shortcutName, '糖梅宝宝桌宠');
    assert.equal(cfg.nsis.runAfterFinish, true);
    assert.equal(cfg.nsis.installerIcon, 'build/icon.ico');
    assert.equal(cfg.nsis.uninstallerIcon, 'build/icon.ico');
    assert.equal(cfg.nsis.deleteAppDataOnUninstall, false);
  }

  // clean 轨差异：纯 ASCII 无空格文件名、不附带任何 extraResources
  assert.equal(cleanCfg.directories.output, 'dist/clean');
  assert.equal(cleanCfg.nsis.artifactName, 'BabyPlumPet-Setup-${version}.exe');
  assert.match(cleanCfg.nsis.artifactName.replace('${version}', '1.0.0'), /^[A-Za-z0-9._-]+$/);
  assert.deepEqual(cleanCfg.extraResources, []);

  // full 轨差异：外置 assets/raw 至 resources/assets/raw + 中文安装包命名 + .zip 产物名
  assert.equal(fullCfg.directories.output, 'dist/full');
  assert.equal(fullCfg.nsis.artifactName, '糖梅宝宝桌宠-完整版-v${version}-Setup.exe');
  assert.deepEqual(fullCfg.extraResources, [{ from: 'assets/raw', to: 'assets/raw' }]);

  assert.deepEqual(buildDist.resolveArtifactNames('clean', '1.0.0'), {
    installerName: 'BabyPlumPet-Setup-1.0.0.exe',
    blockmapName: 'BabyPlumPet-Setup-1.0.0.exe.blockmap',
    zipName: null,
  });
  assert.deepEqual(buildDist.resolveArtifactNames('full', '1.0.0'), {
    installerName: '糖梅宝宝桌宠-完整版-v1.0.0-Setup.exe',
    blockmapName: '糖梅宝宝桌宠-完整版-v1.0.0-Setup.exe.blockmap',
    zipName: '糖梅宝宝桌宠-完整版-v1.0.0.zip',
  });
});

test('M6-C3 listAsarFiles 索引解析与 latest.yml 校验器能准确拦截 app.asar 中的 assets/raw 泄露', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-m6c-asar-'));
  try {
    const cleanAsar = path.join(tmp, 'clean.asar');
    fs.writeFileSync(
      cleanAsar,
      makeMinimalAsar({
        files: {
          'main.js': { size: 10, offset: '0' },
          assets: {
            files: {
              fonts: {
                files: {
                  'IsaacPixelCJK.ttf': { size: 20, offset: '10' },
                },
              },
            },
          },
        },
      })
    );
    const cleanEntries = buildDist.listAsarFiles(cleanAsar);
    assert.deepEqual(cleanEntries.sort(), ['assets/fonts/IsaacPixelCJK.ttf', 'main.js']);
    assert.equal(cleanEntries.some((p) => /^assets\/raw(?:\/|$)/i.test(p)), false);

    const leakedAsar = path.join(tmp, 'leaked.asar');
    fs.writeFileSync(
      leakedAsar,
      makeMinimalAsar({
        files: {
          assets: {
            files: {
              raw: {
                files: {
                  'babyplum.png': { size: 99, offset: '0' },
                },
              },
            },
          },
        },
      })
    );
    const leakedEntries = buildDist.listAsarFiles(leakedAsar);
    assert.ok(leakedEntries.some((p) => /^assets\/raw(?:\/|$)/i.test(p)));

    const parsedYml = buildDist.parseLatestYmlSummary(
      [
        'version: 1.0.0',
        'files:',
        '  - url: BabyPlumPet-Setup-1.0.0.exe',
        '    sha512: abcdef',
        '    size: 123456',
        'path: BabyPlumPet-Setup-1.0.0.exe',
      ].join('\n')
    );
    assert.deepEqual(parsedYml, {
      path: 'BabyPlumPet-Setup-1.0.0.exe',
      url: 'BabyPlumPet-Setup-1.0.0.exe',
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
