/**
 * 糖梅宝宝桌宠 · 双轨打包入口脚本（M6-C）
 *
 * 支持模式：
 *   - --mode=clean : GitHub Releases 干净发布版（dist/clean/，ASCII 文件名，零 assets/raw）
 *   - --mode=full  : 以撒群全素材一键安装包（dist/full/，素材外置至 resources/assets/raw 并自动打 .zip）
 *
 * 共同保障：
 *   - 构建前自动生成 7 层像素 build/icon.ico
 *   - asar: true 且对 koffi 原生模块启用 asarUnpack 解包
 *   - app.asar 内强断言零 assets/raw
 *   - 两轨均输出 resources/app-update.yml（指向 Mcphist2022/baby-plum-pet）
 *   - NSIS 免 UAC 一键覆盖安装（oneClick: true, perMachine: false, deleteAppDataOnUninstall: false）
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { generateIcon } = require('./generate_icon.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const APP_ID = 'com.mcphist.babyplumpet';
const PRODUCT_NAME = '糖梅宝宝桌宠';
const GITHUB_OWNER = 'Mcphist2022';
const GITHUB_REPO = 'baby-plum-pet';

const BASE_FILES_WHITELIST = Object.freeze([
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
  '!assets/raw/**',
  '!promo_out/**',
  '!docs/**',
  '!tests/**',
  '!dist/**',
  '!config.json',
  '!*.log',
  '!scripts/**',
  '!tmp/**',
  '!**/*.tmp',
  '!**/*.bak',
  '!**/*.test.js',
  '!**/*.psd',
  '!**/*.aseprite',
  '!**/*.kra',
  '!**/*.xcf',
  '!**/*.sketch',
  '!**/*.ai',
]);

function readAppVersion(repoRoot = REPO_ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  return typeof pkg.version === 'string' && pkg.version.trim().length > 0 ? pkg.version.trim() : '1.0.0';
}

function parseCliMode(argv = process.argv.slice(2)) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '').trim();
    if (arg.startsWith('--mode=')) {
      const val = arg.slice('--mode='.length).trim().toLowerCase();
      if (val === 'clean' || val === 'full') return val;
      return null;
    }
    if (arg === '--mode' && i + 1 < argv.length) {
      const val = String(argv[i + 1] || '').trim().toLowerCase();
      if (val === 'clean' || val === 'full') return val;
      return null;
    }
  }
  return null;
}

function resolveArtifactNames(mode, version) {
  if (mode === 'clean') {
    return {
      installerName: `BabyPlumPet-Setup-${version}.exe`,
      blockmapName: `BabyPlumPet-Setup-${version}.exe.blockmap`,
      zipName: null,
    };
  }
  if (mode === 'full') {
    return {
      installerName: `糖梅宝宝桌宠-完整版-v${version}-Setup.exe`,
      blockmapName: `糖梅宝宝桌宠-完整版-v${version}-Setup.exe.blockmap`,
      zipName: `糖梅宝宝桌宠-完整版-v${version}.zip`,
    };
  }
  throw new Error(`Unsupported build mode: ${String(mode)}`);
}

/**
 * 构造 clean / full 双轨共享与差异化 electron-builder 配置。
 * @param {'clean' | 'full'} mode
 * @param {{ repoRoot?: string }} [options]
 */
function buildElectronBuilderConfig(mode, options = {}) {
  if (mode !== 'clean' && mode !== 'full') {
    throw new Error(`Invalid build mode "${String(mode)}": expected "clean" or "full"`);
  }

  const isClean = mode === 'clean';
  const outputRel = isClean ? 'dist/clean' : 'dist/full';
  const artifactPattern = isClean
    ? 'BabyPlumPet-Setup-${version}.exe'
    : '糖梅宝宝桌宠-完整版-v${version}-Setup.exe';

  const config = {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    asar: true,
    asarUnpack: ['**/node_modules/koffi/**'],
    directories: {
      output: outputRel,
    },
    files: BASE_FILES_WHITELIST.slice(),
    extraResources: isClean ? [] : [{ from: 'assets/raw', to: 'assets/raw' }],
    publish: [
      {
        provider: 'github',
        owner: GITHUB_OWNER,
        repo: GITHUB_REPO,
        releaseType: 'release',
      },
    ],
    win: {
      target: [
        {
          target: 'nsis',
          arch: ['x64'],
        },
      ],
      icon: 'build/icon.ico',
    },
    nsis: {
      oneClick: true,
      perMachine: false,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: PRODUCT_NAME,
      runAfterFinish: true,
      installerIcon: 'build/icon.ico',
      uninstallerIcon: 'build/icon.ico',
      deleteAppDataOnUninstall: false,
      artifactName: artifactPattern,
    },
  };

  if (options && typeof options.repoRoot === 'string' && options.repoRoot.trim().length > 0) {
    config.directories.app = path.resolve(options.repoRoot.trim());
  }

  return config;
}

/**
 * 纯 Node 读取 app.asar 头部的 JSON 索引并返回全部内部相对路径（零外部依赖）。
 * @param {string} asarPath
 * @returns {string[]}
 */
function listAsarFiles(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const prefix = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, prefix, 0, 16, 0);
    if (bytesRead < 16) {
      throw new Error(`Invalid ASAR file (too short): ${asarPath}`);
    }
    const headerJsonLen = prefix.readUInt32LE(12);
    if (headerJsonLen <= 0 || headerJsonLen > 64 * 1024 * 1024) {
      throw new Error(`Invalid ASAR header length (${headerJsonLen}): ${asarPath}`);
    }
    const headerBuf = Buffer.alloc(headerJsonLen);
    const readHeader = fs.readSync(fd, headerBuf, 0, headerJsonLen, 16);
    if (readHeader < headerJsonLen) {
      throw new Error(`Truncated ASAR header: ${asarPath}`);
    }
    const headerObj = JSON.parse(headerBuf.toString('utf8'));
    const out = [];
    const walk = (node, relPrefix) => {
      if (!node || typeof node !== 'object' || !node.files || typeof node.files !== 'object') return;
      const names = Object.keys(node.files);
      for (let i = 0; i < names.length; i += 1) {
        const name = names[i];
        const child = node.files[name];
        const nextRel = relPrefix ? `${relPrefix}/${name}` : name;
        if (child && typeof child === 'object' && child.files) {
          walk(child, nextRel);
        } else {
          out.push(nextRel);
        }
      }
    };
    walk(headerObj, '');
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

function hasVisibleFilesInDir(dirPath) {
  if (!fs.existsSync(dirPath)) return false;
  let stat;
  try {
    stat = fs.statSync(dirPath);
  } catch (_err) {
    return false;
  }
  if (!stat.isDirectory()) return false;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch (_err) {
      continue;
    }
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (!e || !e.name || e.name.startsWith('.')) continue;
      if (e.isFile()) return true;
      if (e.isDirectory()) stack.push(path.join(cur, e.name));
    }
  }
  return false;
}

function createUtf8ZipFromSingleFile(sourceFilePath, zipFilePath) {
  if (fs.existsSync(zipFilePath)) {
    fs.unlinkSync(zipFilePath);
  }
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.IO.Compression',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$src = $env:BABY_PLUM_ZIP_SRC',
    '$dst = $env:BABY_PLUM_ZIP_DST',
    '$entryName = [System.IO.Path]::GetFileName($src)',
    '$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create, [System.Text.Encoding]::UTF8)',
    'try {',
    '  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $src, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
    '} finally {',
    '  $zip.Dispose()',
    '}',
  ].join('; ');

  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    env: Object.assign({}, process.env, {
      BABY_PLUM_ZIP_SRC: sourceFilePath,
      BABY_PLUM_ZIP_DST: zipFilePath,
    }),
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`Failed to create zip archive (${zipFilePath}): ${res.stderr || res.stdout || res.status}`);
  }
}

function listUtf8ZipEntries(zipFilePath) {
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.IO.Compression',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$zip = [System.IO.Compression.ZipFile]::Open($env:BABY_PLUM_ZIP_PATH, [System.IO.Compression.ZipArchiveMode]::Read, [System.Text.Encoding]::UTF8)',
    'try {',
    '  $names = @($zip.Entries | ForEach-Object { $_.FullName })',
    '  ConvertTo-Json -InputObject $names -Compress',
    '} finally {',
    '  $zip.Dispose()',
    '}',
  ].join('; ');

  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    env: Object.assign({}, process.env, {
      BABY_PLUM_ZIP_PATH: zipFilePath,
    }),
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`Failed to inspect zip archive (${zipFilePath}): ${res.stderr || res.stdout || res.status}`);
  }
  const trimmed = String(res.stdout || '').trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function parseLatestYmlSummary(ymlText) {
  const pathMatch = ymlText.match(/^path:\s*(.+)$/m);
  const urlMatch = ymlText.match(/^\s*-\s*url:\s*(.+)$/m);
  const cleanVal = (m) => (m ? m[1].trim().replace(/^['"]|['"]$/g, '') : null);
  return {
    path: cleanVal(pathMatch),
    url: cleanVal(urlMatch),
  };
}

function assertBuildOutputs(mode, version, repoRoot = REPO_ROOT) {
  const outputDir = path.join(repoRoot, 'dist', mode);
  const unpackedDir = path.join(outputDir, 'win-unpacked');
  const resourcesDir = path.join(unpackedDir, 'resources');
  const asarPath = path.join(resourcesDir, 'app.asar');
  const unpackedKoffiDir = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules', 'koffi');
  const appUpdateYmlPath = path.join(resourcesDir, 'app-update.yml');
  const resourcesRawDir = path.join(resourcesDir, 'assets', 'raw');

  if (!fs.existsSync(asarPath)) {
    throw new Error(`[dist:${mode}] Missing app.asar: ${asarPath}`);
  }
  const asarEntries = listAsarFiles(asarPath);
  const leakedRawEntries = asarEntries.filter((entry) => /^assets\/raw(?:\/|$)/i.test(entry));
  if (leakedRawEntries.length > 0) {
    throw new Error(
      `[dist:${mode}] Forbidden assets/raw files found inside app.asar (${leakedRawEntries.length} files, e.g. ${leakedRawEntries[0]})`
    );
  }

  if (!fs.existsSync(unpackedKoffiDir)) {
    throw new Error(`[dist:${mode}] Missing unpacked koffi native module: ${unpackedKoffiDir}`);
  }

  if (!fs.existsSync(appUpdateYmlPath)) {
    throw new Error(`[dist:${mode}] Missing resources/app-update.yml: ${appUpdateYmlPath}`);
  }
  const appUpdateYml = fs.readFileSync(appUpdateYmlPath, 'utf8');
  if (!appUpdateYml.includes(`owner: ${GITHUB_OWNER}`) || !appUpdateYml.includes(`repo: ${GITHUB_REPO}`)) {
    throw new Error(`[dist:${mode}] Invalid resources/app-update.yml content:\n${appUpdateYml}`);
  }

  const names = resolveArtifactNames(mode, version);
  const installerPath = path.join(outputDir, names.installerName);
  if (!fs.existsSync(installerPath)) {
    throw new Error(`[dist:${mode}] Missing installer exe: ${installerPath}`);
  }

  if (mode === 'clean') {
    const blockmapPath = path.join(outputDir, names.blockmapName);
    const latestYmlPath = path.join(outputDir, 'latest.yml');
    if (!fs.existsSync(blockmapPath)) {
      throw new Error(`[dist:clean] Missing blockmap: ${blockmapPath}`);
    }
    if (!fs.existsSync(latestYmlPath)) {
      throw new Error(`[dist:clean] Missing latest.yml: ${latestYmlPath}`);
    }
    const latestSummary = parseLatestYmlSummary(fs.readFileSync(latestYmlPath, 'utf8'));
    if (latestSummary.path !== names.installerName || latestSummary.url !== names.installerName) {
      throw new Error(
        `[dist:clean] latest.yml mismatch: expected "${names.installerName}", got path="${latestSummary.path}", url="${latestSummary.url}"`
      );
    }
    if (fs.existsSync(resourcesRawDir)) {
      throw new Error(`[dist:clean] Clean build must NOT bundle resources/assets/raw: ${resourcesRawDir}`);
    }
    return {
      mode,
      outputDir,
      installerPath,
      blockmapPath,
      latestYmlPath,
      asarFileCount: asarEntries.length,
    };
  }

  if (!hasVisibleFilesInDir(resourcesRawDir)) {
    throw new Error(`[dist:full] Full build missing bundled resources/assets/raw files: ${resourcesRawDir}`);
  }
  const zipPath = path.join(outputDir, names.zipName);
  if (!fs.existsSync(zipPath)) {
    throw new Error(`[dist:full] Missing zip package: ${zipPath}`);
  }
  const zipEntries = listUtf8ZipEntries(zipPath);
  if (!zipEntries.includes(names.installerName)) {
    throw new Error(
      `[dist:full] Zip package missing expected installer "${names.installerName}". Entries: ${JSON.stringify(zipEntries)}`
    );
  }
  return {
    mode,
    outputDir,
    installerPath,
    zipPath,
    zipEntries,
    asarFileCount: asarEntries.length,
  };
}

async function runBuild(mode, options = {}) {
  const repoRoot = options && typeof options.repoRoot === 'string' ? path.resolve(options.repoRoot) : REPO_ROOT;
  if (mode !== 'clean' && mode !== 'full') {
    throw new Error('用法：node scripts/build_dist.js --mode=clean | --mode=full');
  }

  const version = readAppVersion(repoRoot);

  if (mode === 'full') {
    const rawDir = path.join(repoRoot, 'assets', 'raw');
    if (!hasVisibleFilesInDir(rawDir)) {
      throw new Error(
        `[dist:full] 无法构建完整版：未在 ${rawDir} 检测到原版解包素材文件。请先准备 assets/raw/ 或改用 npm run dist:clean。`
      );
    }
  }

  // 1. 构建前自动刷新 7 层像素 build/icon.ico
  const iconRes = generateIcon({ outputPath: path.join(repoRoot, 'build', 'icon.ico') });
  console.log(
    `[dist:${mode}] Icon ready: ${iconRes.outputPath} (${iconRes.byteLength} bytes, mode=${iconRes.mode}, sizes=${iconRes.sizes.join('/')})`
  );

  // 2. 清理本次目标输出目录，防止旧版本产物残留
  const outputDir = path.join(repoRoot, 'dist', mode);
  fs.rmSync(outputDir, { recursive: true, force: true });

  // 3. 调用 electron-builder 构建 NSIS 安装包（仅本地产出 latest.yml / app-update.yml，不触发自动上传）
  const builder = require('electron-builder');
  const config = buildElectronBuilderConfig(mode);
  console.log(`[dist:${mode}] Building v${version} -> ${outputDir} ...`);

  await builder.build({
    projectDir: repoRoot,
    targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64),
    config,
    publish: 'never',
  });

  // 4. full 模式自动压缩 .exe 为 UTF-8 .zip，便于 QQ 群直接分发防吞 .exe
  if (mode === 'full') {
    const names = resolveArtifactNames('full', version);
    const installerPath = path.join(outputDir, names.installerName);
    const zipPath = path.join(outputDir, names.zipName);
    if (!fs.existsSync(installerPath)) {
      throw new Error(`[dist:full] Expected installer not produced: ${installerPath}`);
    }
    console.log(`[dist:full] Packing zip -> ${zipPath} ...`);
    createUtf8ZipFromSingleFile(installerPath, zipPath);
  }

  // 5. 强断言产物完整性与红线约束
  const summary = assertBuildOutputs(mode, version, repoRoot);
  console.log(`[dist:${mode}] Build & assertions PASSED:`, JSON.stringify(summary, null, 2));
  return summary;
}

if (require.main === module) {
  const mode = parseCliMode(process.argv.slice(2));
  if (!mode) {
    console.error('错误：请指定构建模式：--mode=clean 或 --mode=full');
    process.exit(1);
  }
  runBuild(mode).catch((err) => {
    console.error(`[dist:${mode}] Build failed:`, err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  APP_ID,
  PRODUCT_NAME,
  GITHUB_OWNER,
  GITHUB_REPO,
  BASE_FILES_WHITELIST,
  readAppVersion,
  parseCliMode,
  resolveArtifactNames,
  buildElectronBuilderConfig,
  listAsarFiles,
  parseLatestYmlSummary,
  assertBuildOutputs,
  runBuild,
};
