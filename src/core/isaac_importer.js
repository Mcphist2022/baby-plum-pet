/**
 * 糖梅宝宝桌宠 · 一键正版《以撒的结合：忏悔》素材导入器（v1.0.1-B）
 *
 * 职责与六项安全护栏：
 *   1. 自动探测 Steam 安装目录 -> libraryfolders.vdf -> appmanifest_250900.acf 定位游戏根目录。
 *   2. 护栏 1（进程互斥）：检测到 isaac-ng.exe 或 ResourceExtractor.exe 运行立即拦截。
 *   3. 护栏 2（正版忏悔校验）：校验 resources/packed/repentance.a 与 tools/ResourceExtractor/ResourceExtractor.exe。
 *   4. 护栏 3（免解包快速通道）：若散装资源已在游戏目录就绪，直接提取且不执行任何删除清理。
 *   5. 护栏 4（空间与写权限）：仅需解包时校验可用空间 >= 3 GB 与 resources/ 写入权限。
 *   6. 护栏 5（风险告知确认弹窗）：由主进程在调用 runIsaacImport 前向用户展示完整确认文案。
 *   7. 护栏 6（解包前快照 + 崩溃恢复日志 + 不可绕过删除黑名单）：
 *      仅删除本次解包新增的文件与新增空目录，绝不触碰 packed/scripts/mods/data/Documents/tools/*.a 及既有文件。
 *   8. 暂存校验（raw.__staging__）+ 原子替换（raw）+ 失败回滚，绝不破坏用户原有素材。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const manifest = require('./isaac_asset_manifest.js');
const rebuilders = require('./isaac_rebuilders.js');
const { readPngHeader } = require('./png_codec.js');

const ISAAC_APP_ID = '250900';
const DEFAULT_INSTALL_DIR = 'The Binding of Isaac Rebirth';
const MIN_FREE_SPACE_BYTES = 3 * 1024 * 1024 * 1024; // 3 GB
const EXTRACTOR_TIMEOUT_MS = 10 * 60 * 1000; // 10 分钟（真机全量解包约 19k 文件 / 1.2 GB，实测约 5 分钟）
const RECOVERY_LOG_FILENAME = 'importer_recovery.json';
const STAGING_DIR_NAME = 'raw.__staging__';
const BACKUP_DIR_NAME = 'raw.__backup__';

// 不可绕过的绝对保护黑名单（小写比对）
const FORBIDDEN_PATH_SEGMENTS = Object.freeze(
  new Set(['packed', 'scripts', 'mods', 'data', 'documents', 'tools'])
);
const ALLOWED_RESOURCE_ROOT_RE = /^resources(?:[-.][a-z0-9_]+)?$/i;
// 老「忏悔」直出目录与官方解包器默认残留目录（仅允许按快照差量清理本次新增内容）
const LEGACY_EXTRACTED_ROOT_RE = /^(?:resources-dlc3.*|extracted_resources.*)$/i;

function isAllowedResourceRootName(name) {
  if (typeof name !== 'string' || name.length === 0) return false;
  return ALLOWED_RESOURCE_ROOT_RE.test(name) || LEGACY_EXTRACTED_ROOT_RE.test(name);
}

const RISK_CONFIRM_BODY =
  '请先完全关闭《以撒的结合》，导入期间请勿启动游戏；约需 1–5 分钟，需游戏盘保留至少 3 GB 临时空间；仅调用官方解包器提取所需素材并本地生成衍生图集，绝不修改存档、Mod 或 packed 游戏本体，完成后自动清理本次新增的临时解包文件。';

const STAGE_LABELS = Object.freeze({
  detecting: '探测中...',
  extracting: '解包中...',
  copying: '提取素材...',
  rebuilding: '生成图集...',
  cleaning: '清理临时文件...',
  done: '导入完成，已生效',
  error: '导入失败',
});

class ImporterError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'ImporterError';
    this.code = code;
    this.details = details;
  }
}

function normalizePathKey(p) {
  const norm = String(p || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function unescapeVdfPath(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\\\\/g, '\\').trim();
}

/**
 * 解析 Steam steamapps/libraryfolders.vdf，兼容新版 ("path") 与旧版 ("1" "D:\\SteamLibrary") 格式。
 * @param {string} vdfText
 * @returns {string[]}
 */
function parseLibraryFoldersVdf(vdfText) {
  if (typeof vdfText !== 'string' || vdfText.length === 0) return [];
  const results = [];
  const seen = new Set();
  const push = (dir) => {
    const clean = unescapeVdfPath(dir);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(clean);
  };

  // 新版格式："path"  "D:\\SteamLibrary"
  const pathKeyRe = /"path"\s+"([^"]+)"/gi;
  let m;
  while ((m = pathKeyRe.exec(vdfText)) !== null) {
    push(m[1]);
  }

  // 旧版格式："1"  "D:\\SteamLibrary"（值含盘符或绝对路径）
  const legacyRe = /"\d+"\s+"([A-Za-z]:\\[^"]+|\/[^"]+)"/g;
  while ((m = legacyRe.exec(vdfText)) !== null) {
    push(m[1]);
  }

  return results;
}

/**
 * 解析 appmanifest_250900.acf 提取 installdir。
 * @param {string} acfText
 * @returns {string | null}
 */
function parseAppManifestAcf(acfText) {
  if (typeof acfText !== 'string' || acfText.length === 0) return null;
  const m = /"installdir"\s+"([^"]+)"/i.exec(acfText);
  return m && m[1] ? unescapeVdfPath(m[1]) : null;
}

function queryWindowsRegistryValue(keyPath, valueName, spawnSyncFn = spawnSync) {
  if (process.platform !== 'win32') return null;
  try {
    const res = spawnSyncFn('reg.exe', ['query', keyPath, '/v', valueName], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    if (!res || res.status !== 0 || typeof res.stdout !== 'string') return null;
    const lineRe = new RegExp(`^\\s*${valueName}\\s+REG_\\w+\\s+(.+)$`, 'im');
    const match = lineRe.exec(res.stdout);
    if (!match || !match[1]) return null;
    return match[1].trim().replace(/\//g, '\\');
  } catch (_err) {
    return null;
  }
}

/**
 * 通过 Windows 注册表定位 Steam 安装目录列表。
 * @param {{ spawnSync?: typeof spawnSync }} [deps]
 * @returns {string[]}
 */
function querySteamRootsFromRegistry(deps = {}) {
  const spawnSyncFn = deps.spawnSync || spawnSync;
  const candidates = [
    ['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
    ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'],
    ['HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'],
  ];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < candidates.length; i += 1) {
    const val = queryWindowsRegistryValue(candidates[i][0], candidates[i][1], spawnSyncFn);
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out;
}

/**
 * 自动探测正版《以撒的结合：忏悔》安装根目录（AppID 250900）。
 * @param {{ steamRoots?: string[], fs?: typeof fs, spawnSync?: typeof spawnSync }} [deps]
 * @returns {{ found: boolean, gameDir: string | null, searchedLibraries: string[] }}
 */
function detectIsaacGameDir(deps = {}) {
  const fsApi = deps.fs || fs;
  const steamRoots = Array.isArray(deps.steamRoots)
    ? deps.steamRoots
    : querySteamRootsFromRegistry(deps);

  const libraryRoots = [];
  const seenLib = new Set();
  const addLibrary = (libPath) => {
    if (typeof libPath !== 'string' || libPath.trim().length === 0) return;
    const resolved = path.resolve(libPath.trim());
    const key = resolved.toLowerCase();
    if (seenLib.has(key)) return;
    seenLib.add(key);
    libraryRoots.push(resolved);
  };

  for (let i = 0; i < steamRoots.length; i += 1) {
    const root = steamRoots[i];
    addLibrary(root);
    const vdfPath = path.join(root, 'steamapps', 'libraryfolders.vdf');
    try {
      if (fsApi.existsSync(vdfPath)) {
        const vdfText = fsApi.readFileSync(vdfPath, 'utf8');
        const parsed = parseLibraryFoldersVdf(vdfText);
        for (let j = 0; j < parsed.length; j += 1) {
          addLibrary(parsed[j]);
        }
      }
    } catch (_err) {
      /* 忽略单个 vdf 读取异常 */
    }
  }

  for (let i = 0; i < libraryRoots.length; i += 1) {
    const lib = libraryRoots[i];
    const steamappsDir = path.join(lib, 'steamapps');
    const acfPath = path.join(steamappsDir, `appmanifest_${ISAAC_APP_ID}.acf`);
    let installDir = DEFAULT_INSTALL_DIR;
    let hasManifest = false;
    try {
      if (fsApi.existsSync(acfPath)) {
        hasManifest = true;
        const parsedDir = parseAppManifestAcf(fsApi.readFileSync(acfPath, 'utf8'));
        if (parsedDir) installDir = parsedDir;
      }
    } catch (_err) {
      /* 继续用默认目录名探测 */
    }

    const candidateGameDir = path.join(steamappsDir, 'common', installDir);
    try {
      if (fsApi.existsSync(candidateGameDir) && fsApi.statSync(candidateGameDir).isDirectory()) {
        const repA = path.join(candidateGameDir, 'resources', 'packed', 'repentance.a');
        const exe = path.join(candidateGameDir, 'isaac-ng.exe');
        if (hasManifest || fsApi.existsSync(repA) || fsApi.existsSync(exe)) {
          return {
            found: true,
            gameDir: candidateGameDir,
            searchedLibraries: libraryRoots,
          };
        }
      }
    } catch (_err) {
      /* 继续探测下一个库 */
    }
  }

  return {
    found: false,
    gameDir: null,
    searchedLibraries: libraryRoots,
  };
}

/**
 * 护栏 1：检测 Windows 进程列表是否存在 isaac-ng.exe 或 ResourceExtractor.exe。
 * @param {{ processNames?: string[], spawnSync?: typeof spawnSync, platform?: string }} [deps]
 */
function checkRunningIsaacProcesses(deps = {}) {
  const platform = deps.platform || process.platform;
  let names = Array.isArray(deps.processNames) ? deps.processNames : null;

  if (!names) {
    if (platform !== 'win32') {
      names = [];
    } else {
      const spawnSyncFn = deps.spawnSync || spawnSync;
      try {
        const res = spawnSyncFn('tasklist.exe', ['/FO', 'CSV', '/NH'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 8000,
        });
        names = [];
        if (res && res.status === 0 && typeof res.stdout === 'string') {
          const lines = res.stdout.split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i].trim();
            if (!line) continue;
            const m = /^"([^"]+)"/.exec(line);
            if (m && m[1]) names.push(m[1]);
          }
        }
      } catch (_err) {
        names = [];
      }
    }
  }

  const running = [];
  for (let i = 0; i < names.length; i += 1) {
    const low = String(names[i] || '').toLowerCase();
    if (low === 'isaac-ng.exe' || low === 'resourceextractor.exe') {
      if (!running.includes(names[i])) running.push(names[i]);
    }
  }

  if (running.length > 0) {
    return {
      blocked: true,
      runningProcesses: running,
      code: 'game_running',
      message: '请先完全关闭《以撒的结合》后再导入',
    };
  }
  return {
    blocked: false,
    runningProcesses: [],
    code: null,
    message: '',
  };
}

/**
 * 护栏 2：校验正版《以撒的结合：忏悔》核心文件（严禁以 resources-dlc3 是否存在为依据）。
 * 默认行为：已解包且活跃素材齐全走免解包直拷通道时自动跳过 exe 检查；否则强校验官方 exe。
 * 显式传入 requireExtractor:true/false 可覆盖自动判定。
 * @param {string} gameDir
 * @param {{ fs?: typeof fs, requireExtractor?: boolean }} [deps]
 */
function validateRepentanceGameDir(gameDir, deps = {}) {
  const fsApi = deps.fs || fs;
  const hasExplicitRequire = deps && Object.prototype.hasOwnProperty.call(deps, 'requireExtractor');
  const explicitRequire = hasExplicitRequire ? deps.requireExtractor !== false : null;
  if (typeof gameDir !== 'string' || gameDir.trim().length === 0) {
    return {
      ok: false,
      code: 'invalid_game_dir',
      message: '未选择有效的《以撒的结合》游戏根目录',
    };
  }
  const resolved = path.resolve(gameDir.trim());
  const requireExtractor =
    explicitRequire !== null ? explicitRequire : !isUnpackedFastPathReady(resolved, { fs: fsApi });
  const repentanceArchive = path.join(resolved, 'resources', 'packed', 'repentance.a');
  const extractorExe = path.join(resolved, 'tools', 'ResourceExtractor', 'ResourceExtractor.exe');

  let hasRepentance = false;
  let hasExtractor = false;
  try {
    hasRepentance = fsApi.existsSync(repentanceArchive) && fsApi.statSync(repentanceArchive).isFile();
  } catch (_err) {
    hasRepentance = false;
  }
  try {
    hasExtractor = fsApi.existsSync(extractorExe) && fsApi.statSync(extractorExe).isFile();
  } catch (_err) {
    hasExtractor = false;
  }

  if (!hasRepentance || (requireExtractor && !hasExtractor)) {
    return {
      ok: false,
      code: 'repentance_missing',
      hasRepentance,
      hasExtractor,
      message: '未检测到正版《以撒的结合：忏悔》核心文件（需包含 resources\\packed\\repentance.a 与官方 ResourceExtractor.exe）',
    };
  }
  return {
    ok: true,
    code: null,
    gameDir: resolved,
    repentanceArchive,
    extractorExe,
    hasExtractor,
    message: '',
  };
}

/**
 * 护栏 3：检测所需散装资源是否已在游戏目录解包就绪（若就绪则跳过解包且不执行任何清理删除）。
 * @param {string} gameDir
 * @param {{ fs?: typeof fs }} [deps]
 */
function isUnpackedFastPathReady(gameDir, deps = {}) {
  const fsApi = deps.fs || fs;
  // 1. 校验全部直接拷贝素材（核心 + v1.0.2 扩展，不含 delirium 兜底）
  const directGroups = [
    manifest.DIRECT_ASSET_MAPPINGS,
    manifest.V102_DIRECT_ASSET_MAPPINGS || [],
  ];
  for (let g = 0; g < directGroups.length; g += 1) {
    const group = directGroups[g];
    for (let i = 0; i < group.length; i += 1) {
      if (!manifest.resolveExtractedSourcePath(gameDir, group[i].sources, fsApi)) {
        return false;
      }
    }
  }
  // 2. 校验全部音效（核心 21 + v1.0.2 扩展 9）
  const sfxGroups = [
    manifest.SFX_ASSET_MAPPINGS,
    manifest.V102_SFX_ASSET_MAPPINGS || [],
  ];
  for (let g = 0; g < sfxGroups.length; g += 1) {
    const group = sfxGroups[g];
    for (let i = 0; i < group.length; i += 1) {
      if (!manifest.resolveExtractedSourcePath(gameDir, group[i].sources, fsApi)) {
        return false;
      }
    }
  }
  // 3. 校验重建必需源文件与 collectibles 图标目录
  const reqSources = manifest.REBUILD_SOURCE_FILES;
  if (!manifest.resolveExtractedSourcePath(gameDir, reqSources.itemsXml, fsApi)) return false;
  if (!manifest.resolveExtractedSourcePath(gameDir, reqSources.itemsMetadataXml, fsApi)) return false;
  if (!manifest.resolveExtractedSourcePath(gameDir, reqSources.stringtableSta, fsApi)) return false;
  if (!manifest.resolveExtractedSourcePath(gameDir, reqSources.plumFluteCollectible, fsApi)) return false;
  if (reqSources.pocketitemsXml && !manifest.resolveExtractedSourcePath(gameDir, reqSources.pocketitemsXml, fsApi)) {
    return false;
  }
  if (reqSources.uiCardfrontsAnm2 && !manifest.resolveExtractedSourcePath(gameDir, reqSources.uiCardfrontsAnm2, fsApi)) {
    return false;
  }
  if (reqSources.uiCardspillsAnm2 && !manifest.resolveExtractedSourcePath(gameDir, reqSources.uiCardspillsAnm2, fsApi)) {
    return false;
  }
  if (Array.isArray(reqSources.pillColorAnm2s)) {
    for (let i = 0; i < reqSources.pillColorAnm2s.length; i += 1) {
      if (!manifest.resolveExtractedSourcePath(gameDir, reqSources.pillColorAnm2s[i].sources, fsApi)) {
        return false;
      }
    }
  }

  const collectibleDirs = reqSources.collectiblesDirs.map((rel) => path.join(gameDir, ...rel.split('/')));
  const iconIndex = rebuilders.indexCollectibleIconFiles(collectibleDirs, fsApi);
  if (iconIndex.size < 700) return false;

  return true;
}

/**
 * 获取目标目录所在磁盘剩余可用字节数。
 * @param {string} targetDir
 * @param {{ fs?: typeof fs, getFreeDiskSpaceBytes?: (dir: string) => number }} [deps]
 * @returns {number | null}
 */
function getFreeDiskSpaceBytes(targetDir, deps = {}) {
  if (typeof deps.getFreeDiskSpaceBytes === 'function') {
    return deps.getFreeDiskSpaceBytes(targetDir);
  }
  const fsApi = deps.fs || fs;
  if (typeof fsApi.statfsSync === 'function') {
    try {
      const stats = fsApi.statfsSync(targetDir);
      if (stats && Number.isFinite(stats.bavail) && Number.isFinite(stats.bsize)) {
        return stats.bavail * stats.bsize;
      }
    } catch (_err) {
      /* 回退 */
    }
  }
  return null;
}

/**
 * 护栏 4：仅需解包时校验可用磁盘空间 >= 3 GB 与 resources/ 写权限。
 * @param {string} gameDir
 * @param {{ fs?: typeof fs, minFreeSpaceBytes?: number, getFreeDiskSpaceBytes?: (dir: string) => number }} [deps]
 */
function checkDiskSpaceAndWritePermission(gameDir, deps = {}) {
  const fsApi = deps.fs || fs;
  const minBytes = Number.isFinite(deps.minFreeSpaceBytes) ? deps.minFreeSpaceBytes : MIN_FREE_SPACE_BYTES;
  const resourcesDir = path.join(gameDir, 'resources');

  const freeBytes = getFreeDiskSpaceBytes(resourcesDir, deps);
  if (typeof freeBytes === 'number' && Number.isFinite(freeBytes) && freeBytes < minBytes) {
    const freeGb = (freeBytes / (1024 * 1024 * 1024)).toFixed(2);
    return {
      ok: false,
      code: 'insufficient_disk_space',
      freeBytes,
      requiredBytes: minBytes,
      message: `游戏所在磁盘可用空间不足 3 GB（当前仅剩 ${freeGb} GB），无法执行临时解包`,
    };
  }

  // 写权限探针：创建并立即清理极小临时文件
  const probeName = `.baby_plum_write_probe_${process.pid}_${Date.now()}.tmp`;
  const probePath = path.join(resourcesDir, probeName);
  try {
    fsApi.writeFileSync(probePath, 'ok', 'utf8');
  } catch (err) {
    return {
      ok: false,
      code: 'no_write_permission',
      freeBytes,
      message: `对游戏 resources 目录没有写入权限，无法执行临时解包（${err && err.code ? err.code : 'EACCES'}）`,
    };
  } finally {
    try {
      if (fsApi.existsSync(probePath)) fsApi.unlinkSync(probePath);
    } catch (_cleanupErr) {
      /* 忽略 */
    }
  }

  return {
    ok: true,
    code: null,
    freeBytes,
    requiredBytes: minBytes,
    message: '',
  };
}

/**
 * 绝对删除黑名单判定（不可绕过）：
 *   - 任何位于 gameDir 外部的路径均受保护；
 *   - 顶级目录必须是 resources 或 resources-* / resources.*，其余（mods/data/Documents/tools 等）一律禁止删除；
 *   - 路径任一段命中 packed / scripts / mods / data / documents / tools 一律禁止删除；
 *   - 任何 .a 文件一律禁止删除。
 *
 * @param {string} gameDir
 * @param {string} absPath
 * @returns {boolean} true 表示受保护严禁删除
 */
function isPathProtectedByBlacklist(gameDir, absPath) {
  const resolvedGame = path.resolve(gameDir);
  const resolvedTarget = path.resolve(absPath);
  const rel = path.relative(resolvedGame, resolvedTarget);
  if (!rel || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return true;
  }

  const segments = rel.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0) return true;

  // 顶级目录必须是 resources / resources-* / extracted_resources*（老忏悔/解包器默认输出）等资源目录
  if (!isAllowedResourceRootName(segments[0])) {
    return true;
  }

  for (let i = 0; i < segments.length; i += 1) {
    const low = segments[i].toLowerCase();
    if (FORBIDDEN_PATH_SEGMENTS.has(low)) {
      return true;
    }
  }

  const baseName = segments[segments.length - 1].toLowerCase();
  if (baseName.endsWith('.a')) {
    return true;
  }

  return false;
}

/**
 * 护栏 6A：解包前扫描游戏目录全部既有 resources* 文件与目录集合。
 * @param {string} gameDir
 * @param {{ fs?: typeof fs }} [deps]
 */
function capturePreExtractSnapshot(gameDir, deps = {}) {
  const fsApi = deps.fs || fs;
  const resolvedGame = path.resolve(gameDir);
  const existingTopResourceDirs = [];
  const existingDirs = [];
  const existingFiles = [];

  let topEntries = [];
  try {
    topEntries = fsApi.readdirSync(resolvedGame, { withFileTypes: true });
  } catch (_err) {
    topEntries = [];
  }

  for (let i = 0; i < topEntries.length; i += 1) {
    const entry = topEntries[i];
    if (!entry || !entry.isDirectory()) continue;
    if (!isAllowedResourceRootName(entry.name)) continue;

    const topRel = entry.name;
    existingTopResourceDirs.push(topRel);
    existingDirs.push(topRel);

    const stack = [topRel];
    while (stack.length > 0) {
      const curRel = stack.pop();
      const curAbs = path.join(resolvedGame, ...curRel.split('/'));
      let children;
      try {
        children = fsApi.readdirSync(curAbs, { withFileTypes: true });
      } catch (_err) {
        continue;
      }
      for (let j = 0; j < children.length; j += 1) {
        const ch = children[j];
        if (!ch || !ch.name) continue;
        const childRel = `${curRel}/${ch.name}`;
        if (ch.isDirectory()) {
          existingDirs.push(childRel);
          // packed / scripts 已被绝对黑名单永久保护，无需下钻扫描其内部，但仍记录目录本身
          if (!FORBIDDEN_PATH_SEGMENTS.has(ch.name.toLowerCase())) {
            stack.push(childRel);
          }
        } else if (ch.isFile()) {
          existingFiles.push(childRel);
        }
      }
    }
  }

  return {
    schema_version: 1,
    gameDir: resolvedGame,
    createdAt: new Date().toISOString(),
    existingTopResourceDirs,
    existingDirs,
    existingFiles,
  };
}

function getRecoveryLogPath(userDataDir) {
  return path.join(path.resolve(userDataDir), RECOVERY_LOG_FILENAME);
}

function saveRecoveryLog(recoveryLogPath, snapshot, fsApi = fs) {
  fsApi.mkdirSync(path.dirname(recoveryLogPath), { recursive: true });
  const tmpPath = `${recoveryLogPath}.tmp`;
  fsApi.writeFileSync(tmpPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  fsApi.renameSync(tmpPath, recoveryLogPath);
}

function loadRecoveryLog(recoveryLogPath, fsApi = fs) {
  try {
    if (!fsApi.existsSync(recoveryLogPath)) return null;
    const parsed = JSON.parse(fsApi.readFileSync(recoveryLogPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && typeof parsed.gameDir === 'string') {
      return parsed;
    }
  } catch (_err) {
    /* 损坏日志忽略 */
  }
  return null;
}

function removeRecoveryLog(recoveryLogPath, fsApi = fs) {
  try {
    if (fsApi.existsSync(recoveryLogPath)) {
      fsApi.unlinkSync(recoveryLogPath);
    }
  } catch (_err) {
    /* 忽略 */
  }
}

/**
 * 护栏 6B：基于解包前快照执行差分精准清理，绝对遵守删除黑名单。
 * 仅删除本次新增的文件与新增空目录，绝不误删任何既有文件/目录或受保护目录。
 * @param {string} gameDir
 * @param {{ existingTopResourceDirs?: string[], existingDirs?: string[], existingFiles?: string[] }} snapshot
 * @param {{ fs?: typeof fs }} [deps]
 */
function cleanupExtractedDiff(gameDir, snapshot, deps = {}) {
  const fsApi = deps.fs || fs;
  const resolvedGame = path.resolve(gameDir);
  const preTopSet = new Set((snapshot && snapshot.existingTopResourceDirs ? snapshot.existingTopResourceDirs : []).map(normalizePathKey));
  const preDirSet = new Set((snapshot && snapshot.existingDirs ? snapshot.existingDirs : []).map(normalizePathKey));
  const preFileSet = new Set((snapshot && snapshot.existingFiles ? snapshot.existingFiles : []).map(normalizePathKey));

  // 官方解包器会把 filelist 中嵌套的 .a（如 resources/keeper.a、resources/secret.a）解包到资源根目录：
  // 它们属于本次新增产物，并非既有游戏档案；仅对“快照中不存在 + 位于非保护隔离目录”的新增 .a 放行差量清理。
  const isNewExtractedArchiveOutsideProtectedDirs = (rel) => {
    if (!/\.a$/i.test(rel)) return false;
    if (preFileSet.has(normalizePathKey(rel))) return false;
    const segments = rel.split('/').filter(Boolean);
    if (segments.length === 0 || !isAllowedResourceRootName(segments[0])) return false;
    for (let i = 0; i < segments.length; i += 1) {
      if (FORBIDDEN_PATH_SEGMENTS.has(segments[i].toLowerCase())) return false;
    }
    return true;
  };

  let removedFiles = 0;
  let removedDirs = 0;
  let skippedProtected = 0;
  const errors = [];

  let topEntries = [];
  try {
    topEntries = fsApi.readdirSync(resolvedGame, { withFileTypes: true });
  } catch (_err) {
    return { removedFiles, removedDirs, skippedProtected, errors };
  }

  const dirsToConsider = [];

  for (let i = 0; i < topEntries.length; i += 1) {
    const entry = topEntries[i];
    if (!entry || !entry.isDirectory()) continue;
    if (!isAllowedResourceRootName(entry.name)) continue;

    const topRel = entry.name;
    const stack = [topRel];
    while (stack.length > 0) {
      const curRel = stack.pop();
      const curAbs = path.join(resolvedGame, ...curRel.split('/'));

      if (isPathProtectedByBlacklist(resolvedGame, curAbs)) {
        skippedProtected += 1;
        continue;
      }

      dirsToConsider.push({ rel: curRel, abs: curAbs, depth: curRel.split('/').length });

      let children;
      try {
        children = fsApi.readdirSync(curAbs, { withFileTypes: true });
      } catch (_err) {
        continue;
      }

      for (let j = 0; j < children.length; j += 1) {
        const ch = children[j];
        if (!ch || !ch.name) continue;
        const childRel = `${curRel}/${ch.name}`;
        const childAbs = path.join(resolvedGame, ...childRel.split('/'));

        if (isPathProtectedByBlacklist(resolvedGame, childAbs)) {
          const allowedNewArchive = !ch.isDirectory() && isNewExtractedArchiveOutsideProtectedDirs(childRel);
          if (!allowedNewArchive) {
            skippedProtected += 1;
            continue;
          }
        }

        if (ch.isDirectory()) {
          stack.push(childRel);
        } else {
          if (preFileSet.has(normalizePathKey(childRel))) {
            continue;
          }
          try {
            fsApi.unlinkSync(childAbs);
            removedFiles += 1;
          } catch (err) {
            errors.push(`unlink ${childRel}: ${err && err.message ? err.message : err}`);
          }
        }
      }
    }
  }

  // 按最深路径优先，仅删除非快照且已清空的新增目录
  dirsToConsider.sort((a, b) => b.depth - a.depth);
  for (let i = 0; i < dirsToConsider.length; i += 1) {
    const item = dirsToConsider[i];
    const key = normalizePathKey(item.rel);
    if (preDirSet.has(key) || preTopSet.has(key)) continue;
    if (isPathProtectedByBlacklist(resolvedGame, item.abs)) {
      skippedProtected += 1;
      continue;
    }
    try {
      const remaining = fsApi.readdirSync(item.abs);
      if (remaining.length === 0) {
        fsApi.rmdirSync(item.abs);
        removedDirs += 1;
      }
    } catch (err) {
      errors.push(`rmdir ${item.rel}: ${err && err.message ? err.message : err}`);
    }
  }

  return { removedFiles, removedDirs, skippedProtected, errors };
}

/**
 * 崩溃/断电恢复：若上次导入遗留 importer_recovery.json 且游戏未运行，自动安全补清新增临时文件并移除日志。
 * @param {{ userDataDir: string, fs?: typeof fs, processNames?: string[], spawnSync?: typeof spawnSync, platform?: string }} options
 */
function recoverFromCrashLog(options = {}) {
  const fsApi = options.fs || fs;
  if (!options.userDataDir) {
    return { recovered: false, reason: 'no_user_data_dir' };
  }
  const logPath = getRecoveryLogPath(options.userDataDir);
  const snapshot = loadRecoveryLog(logPath, fsApi);
  if (!snapshot) {
    return { recovered: false, reason: 'no_recovery_log' };
  }

  const procCheck = checkRunningIsaacProcesses(options);
  if (procCheck.blocked) {
    return { recovered: false, reason: 'game_running', runningProcesses: procCheck.runningProcesses };
  }

  if (!fsApi.existsSync(snapshot.gameDir)) {
    removeRecoveryLog(logPath, fsApi);
    return { recovered: true, reason: 'game_dir_missing_cleared_log', removedFiles: 0, removedDirs: 0 };
  }

  const stats = cleanupExtractedDiff(snapshot.gameDir, snapshot, { fs: fsApi });
  if (stats.errors.length === 0) {
    removeRecoveryLog(logPath, fsApi);
  }
  return {
    recovered: true,
    reason: stats.errors.length === 0 ? 'cleaned' : 'cleaned_with_errors',
    ...stats,
  };
}

function killProcessTreeWindows(pid, spawnSyncFn = spawnSync) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      spawnSyncFn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5000,
      });
    } catch (_err) {
      /* 忽略 */
    }
  }
}

/**
 * 将官方 filelist.txt 裁剪为仅含本应用运行期所需素材（68 项活跃源素材、重建源文件与全部可收集道具图标），
 * 并为所有 manifest 候选路径合成别名行（例如 resources-dlc3/... 高优先 Repentance 版本）。
 * 官方解包器按文件名哈希匹配归档条目，因此显式加入 resources-dlc3/... 候选可让 Repentance 新版本
 * 独立落盘而不被后续 afterbirthp 旧版覆盖；官方解包器仍完整扫描 22 个 packed 归档，仅落盘清单命中项。
 * @param {string} filelistText
 * @returns {string}
 */
function buildActiveExtractorFilelist(filelistText) {
  if (typeof filelistText !== 'string' || filelistText.trim().length === 0) return '';
  const wantedSpellings = new Map();
  const wantedDirPrefixes = new Set();
  const normalize = (raw) =>
    typeof raw === 'string' ? raw.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : '';
  const addFile = (raw) => {
    if (typeof raw !== 'string') return;
    const spelling = raw.trim().replace(/\\/g, '/');
    const norm = normalize(spelling);
    if (!norm) return;
    if (!wantedSpellings.has(norm)) wantedSpellings.set(norm, spelling);
  };
  const addSourceList = (sources) => {
    if (!Array.isArray(sources)) return;
    for (let i = 0; i < sources.length; i += 1) {
      addFile(sources[i]);
      const expanded = manifest.expandResourceCandidates([sources[i]]);
      for (let j = 0; j < expanded.length; j += 1) addFile(expanded[j]);
    }
  };

  const mappingGroups = [
    manifest.DIRECT_ASSET_MAPPINGS,
    manifest.V102_DIRECT_ASSET_MAPPINGS || [],
    manifest.DELIRIUM_SKIN_MAPPINGS,
    manifest.SFX_ASSET_MAPPINGS,
    manifest.V102_SFX_ASSET_MAPPINGS || [],
  ];
  for (let g = 0; g < mappingGroups.length; g += 1) {
    const group = mappingGroups[g];
    if (!Array.isArray(group)) continue;
    for (let i = 0; i < group.length; i += 1) {
      addSourceList(group[i] && group[i].sources);
    }
  }

  const req = manifest.REBUILD_SOURCE_FILES || {};
  addSourceList(req.itemsXml);
  addSourceList(req.itemsMetadataXml);
  addSourceList(req.stringtableSta);
  addSourceList(req.plumFluteCollectible);
  addSourceList(req.pocketitemsXml);
  addSourceList(req.uiCardfrontsAnm2);
  addSourceList(req.uiCardspillsAnm2);
  if (Array.isArray(req.pillColorAnm2s)) {
    for (let i = 0; i < req.pillColorAnm2s.length; i += 1) {
      addSourceList(req.pillColorAnm2s[i] && req.pillColorAnm2s[i].sources);
    }
  }
  const collectibleDirs = Array.isArray(req.collectiblesDirs) ? req.collectiblesDirs : [];
  for (let i = 0; i < collectibleDirs.length; i += 1) {
    const dir = normalize(collectibleDirs[i]);
    if (dir) wantedDirPrefixes.add(dir);
  }

  const lines = filelistText.split(/\r?\n/);
  const out = [];
  const seen = new Set();
  const dirPrefixes = Array.from(wantedDirPrefixes);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const norm = normalize(trimmed);
    let hit = wantedSpellings.has(norm);
    if (!hit) {
      for (let p = 0; p < dirPrefixes.length; p += 1) {
        if (norm.startsWith(`${dirPrefixes[p]}/`)) {
          hit = true;
          break;
        }
      }
    }
    if (!hit || seen.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
  }
  // 追加官方 filelist 未列出但 manifest 候选需要的别名路径（如 resources-dlc3/...）
  for (const [norm, spelling] of wantedSpellings.entries()) {
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(spelling);
  }
  return out.length > 0 ? `${out.join('\n')}\n` : '';
}

/**
 * 调用官方 ResourceExtractor.exe，自动处理“按任意键退出”等待与超时保护，绝不挂死或残留子进程。
 *
 * 关键实现细节（经真实游戏目录 Dry-Run 校准）：
 *   1. 实测官方解包器：无参数时默认输出到 `../../extracted_resources`（相对其工作目录），并非游戏根目录；
 *      传入绝对路径又会触发官方 exe 的 `0xC0000005` 崩溃；只有**相对路径**参数
 *      `<isaac path> <output path>`（如 `../..` `../..`）能稳定写入游戏根并保留 filelist 解析。
 *      因此隔离工作目录建在游戏 `resources/` 下的临时子目录，使相对路径 `../..` 精确指向 gameDir，
 *      输出根固定为 gameDir（提取 `resources/**`、`resources.xx/**`），由快照差分清理精确回收。
 *   2. 官方解包器从当前工作目录读取 `filelist.txt` 并写出 `ResourceExtractor_log.txt`；隔离工作目录
 *      仅复制 `filelist.txt`，直接执行游戏目录中的官方 exe，绝不触碰 `tools/ResourceExtractor/`
 *      内任何既有文件，结束后整体删除临时工作目录（异常路径由快照差分清理兜底）。
 *   3. 官方解包器提示语经 C stdio 管道时有块缓冲风险，且存在“Press ENTER to continue”与
 *      “Press ENTER to exit”两次等待；故启动后主动注入回车并周期兜底，识别到 Unpacking finished
 *      后立即补发回车，另设完成后退出宽限保护，杜绝缓冲死锁或过早杀进程。
 * @param {string} gameDir
 * @param {{ timeoutMs?: number, finishExitGraceMs?: number, spawn?: typeof spawn, spawnSync?: typeof spawnSync, fs?: typeof fs }} [deps]
 */
function runResourceExtractor(gameDir, deps = {}) {
  const fsApi = deps.fs || fs;
  const spawnFn = deps.spawn || spawn;
  const spawnSyncFn = deps.spawnSync || spawnSync;
  const timeoutMs = Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0 ? deps.timeoutMs : EXTRACTOR_TIMEOUT_MS;
  const finishExitGraceMs =
    Number.isFinite(deps.finishExitGraceMs) && deps.finishExitGraceMs > 0 ? deps.finishExitGraceMs : 10000;

  const resolvedGameDir = path.resolve(gameDir);
  const extractorDir = path.join(resolvedGameDir, 'tools', 'ResourceExtractor');
  const extractorExe = path.join(extractorDir, 'ResourceExtractor.exe');
  const filelistSrc = path.join(extractorDir, 'filelist.txt');

  return new Promise((resolve, reject) => {
    let settled = false;
    let outputTail = '';
    let lastActivityAt = Date.now();
    let lastLogSize = -1;
    let continueSeen = false;
    let finishSeen = false;
    let workDir = null;
    let logFile = null;
    let child = null;
    let startupNudgeTimer = null;
    let nudgeInterval = null;
    let stabilityInterval = null;
    let hardTimeoutTimer = null;
    let finishExitTimer = null;

    const cleanupTimers = () => {
      if (startupNudgeTimer) {
        clearTimeout(startupNudgeTimer);
        startupNudgeTimer = null;
      }
      if (nudgeInterval) {
        clearInterval(nudgeInterval);
        nudgeInterval = null;
      }
      if (stabilityInterval) {
        clearInterval(stabilityInterval);
        stabilityInterval = null;
      }
      if (hardTimeoutTimer) {
        clearTimeout(hardTimeoutTimer);
        hardTimeoutTimer = null;
      }
      if (finishExitTimer) {
        clearTimeout(finishExitTimer);
        finishExitTimer = null;
      }
    };

    const cleanupWorkDir = () => {
      if (!workDir) return;
      try {
        if (fsApi.existsSync(workDir)) {
          fsApi.rmSync(workDir, { recursive: true, force: true });
        }
      } catch (_err) {
        /* 忽略临时工作目录清理失败 */
      }
    };

    const killChild = () => {
      try {
        if (child && child.exitCode === null && !child.killed) {
          killProcessTreeWindows(child.pid, spawnSyncFn);
          child.kill();
        }
      } catch (_killErr) {
        /* 忽略 */
      }
    };

    const finishOk = (meta) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      cleanupWorkDir();
      resolve(meta);
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      killChild();
      cleanupWorkDir();
      reject(err);
    };

    const nudgeStdin = () => {
      if (settled || !child || !child.stdin) return false;
      try {
        if (!child.stdin.destroyed && child.stdin.writable !== false) {
          child.stdin.write('\n');
          return true;
        }
      } catch (_err) {
        /* 忽略已退出管道写入异常 */
      }
      return false;
    };

    try {
      if (!fsApi.existsSync(filelistSrc) || !fsApi.statSync(filelistSrc).isFile()) {
        throw new ImporterError(
          'extractor_filelist_missing',
          `未找到官方解包器清单文件：${filelistSrc}`
        );
      }
      const resourcesDir = path.join(resolvedGameDir, 'resources');
      fsApi.mkdirSync(resourcesDir, { recursive: true });
      const originalFilelistText = fsApi.readFileSync(filelistSrc, 'utf8');
      const activeFilelistText = buildActiveExtractorFilelist(originalFilelistText);
      if (!activeFilelistText) {
        throw new ImporterError(
          'extractor_filelist_empty',
          `官方解包器清单中未匹配到任何活跃素材：${filelistSrc}`
        );
      }
      workDir = fsApi.mkdtempSync(path.join(resourcesDir, '.baby_plum_extractor_'));
      fsApi.writeFileSync(path.join(workDir, 'filelist.txt'), activeFilelistText, 'utf8');
      logFile = path.join(workDir, 'ResourceExtractor_log.txt');
    } catch (err) {
      finishErr(
        err instanceof ImporterError
          ? err
          : new ImporterError(
              'extractor_prepare_failed',
              `准备官方解包器隔离工作目录失败：${err && err.message ? err.message : err}`
            )
      );
      return;
    }

    try {
      // 必须传相对路径：官方 exe 对绝对路径参数存在崩溃缺陷；相对路径以隔离工作目录为基准解析
      const relativeGameDir = path.relative(workDir, resolvedGameDir).replace(/\\/g, '/');
      child = spawnFn(extractorExe, [relativeGameDir, relativeGameDir], {
        cwd: workDir,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      finishErr(
        new ImporterError('extractor_spawn_failed', `启动官方解包器失败：${err && err.message ? err.message : err}`)
      );
      return;
    }

    if (child.stdin && typeof child.stdin.on === 'function') {
      child.stdin.on('error', () => {
        /* 忽略管道关闭后的写入异常 */
      });
    }

    const markFinishSeen = () => {
      if (finishSeen) return;
      finishSeen = true;
      nudgeStdin();
      finishExitTimer = setTimeout(() => {
        if (settled) return;
        if (child && child.exitCode === null) {
          settled = true;
          cleanupTimers();
          killChild();
          cleanupWorkDir();
          resolve({ code: 0, signal: null, triggeredExit: true, forcedAfterFinish: true });
        }
      }, finishExitGraceMs);
    };

    const handleOutputChunk = (chunk) => {
      lastActivityAt = Date.now();
      const text = String(chunk || '');
      outputTail = (outputTail + text).slice(-4096);
      if (!continueSeen && /press\s+enter\s+to\s+continue/i.test(outputTail)) {
        continueSeen = true;
        nudgeStdin();
      }
      if (/unpacking\s+finished|press\s+enter\s+to\s+exit|all\s+done|unpacking\s+complete/i.test(outputTail)) {
        markFinishSeen();
      }
    };

    if (child.stdout) child.stdout.on('data', handleOutputChunk);
    if (child.stderr) child.stderr.on('data', handleOutputChunk);

    child.on('error', (err) => {
      finishErr(
        new ImporterError('extractor_spawn_failed', `启动官方解包器失败：${err && err.message ? err.message : err}`)
      );
    });

    child.on('exit', (code, signal) => {
      if (settled) {
        cleanupWorkDir();
        return;
      }
      if (code === 0) {
        finishOk({ code, signal, triggeredExit: true });
        return;
      }
      finishErr(
        new ImporterError(
          'extractor_failed',
          `官方解包器异常退出（exitCode=${String(code)}, signal=${String(signal)}）`
        )
      );
    });

    // 官方解包器输出经管道时可能被块缓冲，先主动注入回车解锁 “Press ENTER to continue”，
    // 再以低频周期回车兜底第二次 “Press ENTER to exit” 等待；多余换行会留在输入缓冲中由退出提示消费。
    startupNudgeTimer = setTimeout(() => {
      nudgeStdin();
    }, 250);
    nudgeInterval = setInterval(() => {
      nudgeStdin();
    }, 800);

    // 稳定性轮询：若官方解包器在无控制台模式下未刷新 stdout，监测哨兵日志与核心文件后补发回车防挂死
    stabilityInterval = setInterval(() => {
      if (settled) return;
      try {
        if (logFile && fsApi.existsSync(logFile)) {
          const st = fsApi.statSync(logFile);
          if (st.size !== lastLogSize) {
            lastLogSize = st.size;
            lastActivityAt = Date.now();
          }
        }
      } catch (_err) {
        /* 忽略 */
      }

      const idleMs = Date.now() - lastActivityAt;
      if (idleMs >= 3000) {
        const hasCoreUnpacked =
          Boolean(manifest.resolveExtractedSourcePath(resolvedGameDir, manifest.REBUILD_SOURCE_FILES.itemsXml, fsApi)) &&
          Boolean(manifest.resolveExtractedSourcePath(resolvedGameDir, manifest.REBUILD_SOURCE_FILES.stringtableSta, fsApi)) &&
          Boolean(
            manifest.resolveExtractedSourcePath(
              resolvedGameDir,
              (manifest.DIRECT_ASSET_MAPPINGS.find((m) => m.targetRel === 'fonts/teammeatfontextended16bold.fnt') || {})
                .sources || [],
              fsApi
            )
          ) &&
          Boolean(manifest.resolveExtractedSourcePath(resolvedGameDir, ['resources/gfx/bosses/repentance/babyplum.png'], fsApi));
        if (hasCoreUnpacked) {
          nudgeStdin();
        }
      }
    }, 1500);

    hardTimeoutTimer = setTimeout(() => {
      finishErr(
        new ImporterError(
          'extractor_timeout',
          `官方解包器超时（超过 ${Math.round(timeoutMs / 1000)} 秒），已安全终止并准备清理临时文件`
        )
      );
    }, timeoutMs);
  });
}

/**
 * 裁剪官方解包器在部分文件末尾多写的容器之外垃圾字节：
 *   - PNG：截断到 IEND 块（含 4 字节 CRC）末尾；
 *   - WAV：按 RIFF 头声明的 8 + RIFF size 截断。
 * 仅当尾部存在多余字节时裁剪，正常文件原样返回，确保与本地真值库逐字节 SHA-256 一致。
 * @param {Buffer} buffer
 * @returns {Buffer}
 */
function trimExtractedContainerTrailingBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return buffer;
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  if (isPng) {
    let pos = 8;
    while (pos + 12 <= buffer.length) {
      const len = buffer.readUInt32BE(pos);
      const type = buffer.toString('latin1', pos + 4, pos + 8);
      const chunkEnd = pos + 12 + len;
      if (chunkEnd > buffer.length) break;
      if (type === 'IEND') {
        return chunkEnd < buffer.length ? buffer.subarray(0, chunkEnd) : buffer;
      }
      pos = chunkEnd;
    }
    return buffer;
  }
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WAVE') {
    const declaredSize = 8 + buffer.readUInt32LE(4);
    if (declaredSize >= 12 && declaredSize < buffer.length) {
      return buffer.subarray(0, declaredSize);
    }
  }
  return buffer;
}

function inspectRiffWaveHeader(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return { valid: false, riff: '', wave: '', byteLength: Buffer.isBuffer(buffer) ? buffer.length : 0, declaredSize: 0 };
  }
  const riff = buffer.toString('latin1', 0, 4);
  const wave = buffer.toString('latin1', 8, 12);
  const declaredSize = 8 + buffer.readUInt32LE(4);
  const valid = riff === 'RIFF' && wave === 'WAVE' && declaredSize >= 12 && declaredSize <= buffer.length;
  return {
    valid,
    riff,
    wave,
    byteLength: buffer.length,
    declaredSize,
  };
}

function copyFileWithDirs(srcAbs, dstAbs, fsApi = fs) {
  fsApi.mkdirSync(path.dirname(dstAbs), { recursive: true });
  const raw = fsApi.readFileSync(srcAbs);
  const normalized = trimExtractedContainerTrailingBytes(raw);
  fsApi.writeFileSync(dstAbs, normalized);
}

/**
 * 为具有多个候选的音效选择最佳匹配（若定义了 expectedSizeBytes，优先匹配精确字节大小，否则取首个存在候选）。
 */
function resolveBestSfxSourcePath(gameDir, entry, fsApi = fs) {
  const expanded = manifest.expandResourceCandidates(entry.sources);
  let firstExisting = null;
  for (let i = 0; i < expanded.length; i += 1) {
    const abs = path.join(gameDir, ...expanded[i].split('/'));
    try {
      if (!fsApi.existsSync(abs)) continue;
      const st = fsApi.statSync(abs);
      if (!st.isFile() || st.size <= 0) continue;
      if (!firstExisting) firstExisting = abs;
      if (Number.isFinite(entry.expectedSizeBytes) && st.size === entry.expectedSizeBytes) {
        return abs;
      }
    } catch (_err) {
      /* 忽略 */
    }
  }
  return firstExisting;
}

/**
 * 从已解包的游戏目录提取全部活跃素材并纯代码重建 catalog/atlas/plumflute 至 stagingDir。
 * @param {string} gameDir
 * @param {string} stagingDir
 * @param {{ fs?: typeof fs, onProgress?: (ev: { stage: string, message: string }) => void }} [options]
 */
function extractAndRebuildToStaging(gameDir, stagingDir, options = {}) {
  const fsApi = options.fs || fs;
  const emitProgress = (stage, customMsg) => {
    if (typeof options.onProgress === 'function') {
      options.onProgress({ stage, message: customMsg || STAGE_LABELS[stage] || stage });
    }
  };

  fsApi.rmSync(stagingDir, { recursive: true, force: true });
  fsApi.mkdirSync(stagingDir, { recursive: true });

  emitProgress('copying');

  let copiedCount = 0;
  let derivedSkinsCount = 0;
  const missingSources = [];

  // 1. 直接拷贝活跃素材（核心 + v1.0.2 扩展：.anm2 / PNG / BMFont）
  const allDirectMappings = [
    ...manifest.DIRECT_ASSET_MAPPINGS,
    ...(manifest.V102_DIRECT_ASSET_MAPPINGS || []),
  ];
  for (let i = 0; i < allDirectMappings.length; i += 1) {
    const item = allDirectMappings[i];
    const srcAbs = manifest.resolveExtractedSourcePath(gameDir, item.sources, fsApi);
    if (!srcAbs) {
      missingSources.push(item.targetRel);
      continue;
    }
    copyFileWithDirs(srcAbs, path.join(stagingDir, ...item.targetRel.split('/')), fsApi);
    copiedCount += 1;
  }

  // 2. 谵妄皮肤（优先官方原版直出，缺失时纯代码像素级白化衍生生成）
  for (let i = 0; i < manifest.DELIRIUM_SKIN_MAPPINGS.length; i += 1) {
    const skin = manifest.DELIRIUM_SKIN_MAPPINGS[i];
    const dstAbs = path.join(stagingDir, ...skin.targetRel.split('/'));
    const srcAbs = manifest.resolveExtractedSourcePath(gameDir, skin.sources, fsApi);
    if (srcAbs) {
      copyFileWithDirs(srcAbs, dstAbs, fsApi);
      copiedCount += 1;
    } else {
      const baseAbs = path.join(stagingDir, ...skin.fallbackBaseRel.split('/'));
      if (!fsApi.existsSync(baseAbs)) {
        missingSources.push(skin.targetRel);
        continue;
      }
      const derivedPng = rebuilders.deriveDeliriumWhitenedPng(fsApi.readFileSync(baseAbs));
      fsApi.mkdirSync(path.dirname(dstAbs), { recursive: true });
      fsApi.writeFileSync(dstAbs, derivedPng);
      derivedSkinsCount += 1;
    }
  }

  // 3. 运行时活跃音效（核心 21 + v1.0.2 扩展 9）
  let sfxCount = 0;
  const allSfxMappings = [
    ...manifest.SFX_ASSET_MAPPINGS,
    ...(manifest.V102_SFX_ASSET_MAPPINGS || []),
  ];
  for (let i = 0; i < allSfxMappings.length; i += 1) {
    const sfx = allSfxMappings[i];
    const srcAbs = resolveBestSfxSourcePath(gameDir, sfx, fsApi);
    if (!srcAbs) {
      missingSources.push(sfx.targetRel);
      continue;
    }
    copyFileWithDirs(srcAbs, path.join(stagingDir, ...sfx.targetRel.split('/')), fsApi);
    sfxCount += 1;
  }

  if (missingSources.length > 0) {
    throw new ImporterError(
      'missing_extracted_assets',
      `解包目录缺少 ${missingSources.length} 个必需素材（如 ${missingSources.slice(0, 3).join(', ')}）`,
      { missingSources }
    );
  }

  // 4. 纯代码重建 items_catalog.json、items_atlas.png、plumflute_clean.png 与 v1.0.2 pocket_catalog.json
  emitProgress('rebuilding');

  const req = manifest.REBUILD_SOURCE_FILES;
  const itemsXmlPath = manifest.resolveExtractedSourcePath(gameDir, req.itemsXml, fsApi);
  const metadataXmlPath = manifest.resolveExtractedSourcePath(gameDir, req.itemsMetadataXml, fsApi);
  const stringtablePath = manifest.resolveExtractedSourcePath(gameDir, req.stringtableSta, fsApi);
  const fluteSrcPath = manifest.resolveExtractedSourcePath(gameDir, req.plumFluteCollectible, fsApi);

  if (!itemsXmlPath || !metadataXmlPath || !stringtablePath || !fluteSrcPath) {
    throw new ImporterError(
      'missing_rebuild_sources',
      '缺少道具目录或溜溜笛重建源文件（items.xml / items_metadata.xml / stringtable.sta / collectibles_650_plumflute.png）'
    );
  }

  const stringtableStaText = fsApi.readFileSync(stringtablePath, 'utf8');

  const catalog = rebuilders.buildItemsCatalog({
    itemsXml: fsApi.readFileSync(itemsXmlPath, 'utf8'),
    metadataXml: fsApi.readFileSync(metadataXmlPath, 'utf8'),
    stringtableSta: stringtableStaText,
  });

  const collectibleDirs = req.collectiblesDirs.map((rel) => path.join(gameDir, ...rel.split('/')));
  const iconIndex = rebuilders.indexCollectibleIconFiles(collectibleDirs, fsApi);

  const atlasResult = rebuilders.stitchItemsAtlasPng({
    catalog,
    resolveIconBuffer: (item) => {
      const iconPath = iconIndex.get(String(item.gfx || '').toLowerCase());
      if (!iconPath) return null;
      return fsApi.readFileSync(iconPath);
    },
  });

  if (atlasResult.missingIcons.length > 0) {
    throw new ImporterError(
      'missing_collectible_icons',
      `道具图集拼接缺少 ${atlasResult.missingIcons.length} 张道具图标（如 #${atlasResult.missingIcons[0].id} ${atlasResult.missingIcons[0].gfx}）`,
      { missingIcons: atlasResult.missingIcons.slice(0, 10) }
    );
  }

  const catalogOutPath = path.join(stagingDir, 'items', 'items_catalog.json');
  const atlasOutPath = path.join(stagingDir, 'items', 'items_atlas.png');
  const fluteOutPath = path.join(stagingDir, 'plumflute_clean.png');

  fsApi.mkdirSync(path.dirname(catalogOutPath), { recursive: true });
  fsApi.writeFileSync(catalogOutPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  fsApi.writeFileSync(atlasOutPath, atlasResult.pngBuffer);
  fsApi.writeFileSync(fluteOutPath, rebuilders.buildPlumFluteCleanPng(fsApi.readFileSync(fluteSrcPath)));

  // 4B. 重建 v1.0.2 口袋图鉴 pocket_catalog.json
  const pocketitemsXmlPath = manifest.resolveExtractedSourcePath(gameDir, req.pocketitemsXml, fsApi);
  const uiCardfrontsPath = manifest.resolveExtractedSourcePath(gameDir, req.uiCardfrontsAnm2, fsApi);
  const uiCardspillsPath = manifest.resolveExtractedSourcePath(gameDir, req.uiCardspillsAnm2, fsApi);
  if (!pocketitemsXmlPath || !uiCardfrontsPath || !uiCardspillsPath) {
    throw new ImporterError(
      'missing_pocket_rebuild_sources',
      '缺少口袋图鉴重建源文件（pocketitems.xml / ui_cardfronts.anm2 / ui_cardspills.anm2）'
    );
  }
  const pillColorAnm2s = [];
  const pillSpecs = Array.isArray(req.pillColorAnm2s) ? req.pillColorAnm2s : [];
  for (let i = 0; i < pillSpecs.length; i += 1) {
    const spec = pillSpecs[i];
    const pPath = manifest.resolveExtractedSourcePath(gameDir, spec.sources, fsApi);
    if (!pPath) {
      throw new ImporterError(
        'missing_pocket_rebuild_sources',
        `缺少药丸颜色动画源文件：${spec.sources[0]}`
      );
    }
    pillColorAnm2s.push({
      colorId: spec.colorId,
      key: spec.key,
      nameZh: spec.nameZh,
      isGold: Boolean(spec.isGold),
      isHorse: Boolean(spec.isHorse),
      xml: fsApi.readFileSync(pPath, 'utf8'),
    });
  }

  const pocketCatalog = rebuilders.rebuildPocketCatalog({
    pocketitemsXml: fsApi.readFileSync(pocketitemsXmlPath, 'utf8'),
    stringtableSta: stringtableStaText,
    uiCardfrontsAnm2: fsApi.readFileSync(uiCardfrontsPath, 'utf8'),
    uiCardspillsAnm2: fsApi.readFileSync(uiCardspillsPath, 'utf8'),
    pillColorAnm2s,
  });

  const pocketCatalogOutPath = path.join(stagingDir, 'v102', 'pocket', 'pocket_catalog.json');
  fsApi.mkdirSync(path.dirname(pocketCatalogOutPath), { recursive: true });
  fsApi.writeFileSync(pocketCatalogOutPath, `${JSON.stringify(pocketCatalog, null, 2)}\n`, 'utf8');

  return {
    copiedCount,
    derivedSkinsCount,
    sfxCount,
    rebuiltCount: 4,
    catalogItemCount: catalog.items.length,
    atlasWidth: atlasResult.width,
    atlasHeight: atlasResult.height,
    pocketMeta: pocketCatalog.meta,
  };
}

/**
 * 校验暂存目录中全部活跃文件均存在、非空且关键重建产物合法。
 * @param {string} stagingDir
 * @param {{ fs?: typeof fs }} [deps]
 */
function validateStagingDir(stagingDir, deps = {}) {
  const fsApi = deps.fs || fs;
  const missing = [];
  const empty = [];
  const requiredFiles = manifest.ALL_ACTIVE_FILES || manifest.REQUIRED_ACTIVE_FILES;

  for (let i = 0; i < requiredFiles.length; i += 1) {
    const rel = requiredFiles[i];
    const abs = path.join(stagingDir, ...rel.split('/'));
    try {
      if (!fsApi.existsSync(abs)) {
        missing.push(rel);
        continue;
      }
      const st = fsApi.statSync(abs);
      if (!st.isFile() || st.size <= 0) {
        empty.push(rel);
      }
    } catch (_err) {
      missing.push(rel);
    }
  }

  if (missing.length > 0 || empty.length > 0) {
    return {
      ok: false,
      missing,
      empty,
      message: `暂存素材校验未通过（缺失 ${missing.length} 项，空文件 ${empty.length} 项）`,
    };
  }

  // 深度校验 catalog JSON 与 atlas PNG 头
  try {
    const cat = JSON.parse(fsApi.readFileSync(path.join(stagingDir, 'items', 'items_catalog.json'), 'utf8'));
    if (!cat || !Array.isArray(cat.items) || cat.items.length === 0) {
      return { ok: false, missing: [], empty: [], message: '重建的 items_catalog.json 道具列表为空' };
    }
  } catch (_err) {
    return { ok: false, missing: [], empty: [], message: '重建的 items_catalog.json JSON 格式非法' };
  }

  try {
    const atlasHdr = readPngHeader(fsApi.readFileSync(path.join(stagingDir, 'items', 'items_atlas.png')));
    if (!atlasHdr || atlasHdr.width <= 0 || atlasHdr.height <= 0 || atlasHdr.colorType !== 6) {
      return { ok: false, missing: [], empty: [], message: '重建的 items_atlas.png 非合法 RGBA PNG' };
    }
    const fluteHdr = readPngHeader(fsApi.readFileSync(path.join(stagingDir, 'plumflute_clean.png')));
    if (!fluteHdr || fluteHdr.width <= 0 || fluteHdr.height <= 0) {
      return { ok: false, missing: [], empty: [], message: '重建的 plumflute_clean.png 非合法 PNG' };
    }
  } catch (_err) {
    return { ok: false, missing: [], empty: [], message: '校验重建 PNG 头失败' };
  }

  try {
    const pocketCat = JSON.parse(
      fsApi.readFileSync(path.join(stagingDir, 'v102', 'pocket', 'pocket_catalog.json'), 'utf8')
    );
    if (
      !pocketCat ||
      !Array.isArray(pocketCat.tarot_cards) ||
      pocketCat.tarot_cards.length === 0 ||
      !Array.isArray(pocketCat.pill_effects) ||
      pocketCat.pill_effects.length === 0
    ) {
      return { ok: false, missing: [], empty: [], message: '重建的 pocket_catalog.json 内容不完整' };
    }
  } catch (_err) {
    return { ok: false, missing: [], empty: [], message: '重建的 pocket_catalog.json JSON 格式非法' };
  }

  return {
    ok: true,
    verifiedCount: requiredFiles.length,
    missing: [],
    empty: [],
    message: '',
  };
}

/**
 * 原子替换：先备份已有 raw -> raw.__backup__，再将 raw.__staging__ 重命名为 raw；失败立即回滚。
 * @param {{ stagingDir: string, targetDir: string, backupDir?: string, fs?: typeof fs }} options
 */
function commitStagingAtomically(options) {
  const fsApi = options.fs || fs;
  const stagingDir = path.resolve(options.stagingDir);
  const targetDir = path.resolve(options.targetDir);
  const backupDir = options.backupDir
    ? path.resolve(options.backupDir)
    : path.join(path.dirname(targetDir), BACKUP_DIR_NAME);

  fsApi.mkdirSync(path.dirname(targetDir), { recursive: true });
  if (fsApi.existsSync(backupDir)) {
    fsApi.rmSync(backupDir, { recursive: true, force: true });
  }

  const hadExistingTarget = fsApi.existsSync(targetDir);
  if (hadExistingTarget) {
    fsApi.renameSync(targetDir, backupDir);
  }

  try {
    fsApi.renameSync(stagingDir, targetDir);
  } catch (err) {
    // 失败回滚：恢复原有素材目录，确保零破坏
    if (hadExistingTarget && fsApi.existsSync(backupDir) && !fsApi.existsSync(targetDir)) {
      try {
        fsApi.renameSync(backupDir, targetDir);
      } catch (_rollbackErr) {
        /* 尽力回滚 */
      }
    }
    throw new ImporterError(
      'atomic_commit_failed',
      `原子替换素材目录失败，已回滚保留原有素材：${err && err.message ? err.message : err}`
    );
  }

  if (hadExistingTarget && fsApi.existsSync(backupDir)) {
    try {
      fsApi.rmSync(backupDir, { recursive: true, force: true });
    } catch (_cleanupBackupErr) {
      /* 备份清理失败不影响新素材生效 */
    }
  }
}

/**
 * 完整导入主编排流程（含全部前置护栏、官方解包器防挂死、暂存校验原子替换、finally 差分精准清理）。
 * @param {{
 *   gameDir: string,
 *   userDataDir: string,
 *   onProgress?: (ev: { stage: string, message: string }) => void,
 *   fs?: typeof fs,
 *   spawn?: typeof spawn,
 *   spawnSync?: typeof spawnSync,
 *   platform?: string,
 *   processNames?: string[],
 *   getFreeDiskSpaceBytes?: (dir: string) => number,
 *   minFreeSpaceBytes?: number,
 *   extractorTimeoutMs?: number,
 *   runExtractorFn?: (gameDir: string) => Promise<any>,
 * }} options
 */
async function runIsaacImport(options = {}) {
  const fsApi = options.fs || fs;
  const emitProgress = (stage, customMsg) => {
    if (typeof options.onProgress === 'function') {
      options.onProgress({ stage, message: customMsg || STAGE_LABELS[stage] || stage });
    }
  };

  if (!options.userDataDir || typeof options.userDataDir !== 'string') {
    throw new ImporterError('invalid_user_data_dir', '未提供有效的用户素材保存目录');
  }

  const userDataDir = path.resolve(options.userDataDir);
  const assetsParentDir = path.join(userDataDir, 'assets');
  const stagingDir = path.join(assetsParentDir, STAGING_DIR_NAME);
  const targetDir = path.join(assetsParentDir, 'raw');
  const backupDir = path.join(assetsParentDir, BACKUP_DIR_NAME);
  const recoveryLogPath = getRecoveryLogPath(userDataDir);

  emitProgress('detecting');

  // 护栏 1：进程互斥
  const procCheck = checkRunningIsaacProcesses(options);
  if (procCheck.blocked) {
    throw new ImporterError(procCheck.code, procCheck.message, { runningProcesses: procCheck.runningProcesses });
  }

  // 护栏 2：正版《忏悔》核心校验（先宽松校验忏悔档案；若无需解包则跳过 exe 强制存在校验）
  const repCheck = validateRepentanceGameDir(options.gameDir, { fs: fsApi, requireExtractor: false });
  if (!repCheck.ok) {
    throw new ImporterError(repCheck.code, repCheck.message, repCheck);
  }
  const gameDir = repCheck.gameDir;

  // 护栏 3：免解包快速通道判定（兼容老忏悔 resources-dlc3 优先于 resources）
  const usedFastPath = isUnpackedFastPathReady(gameDir, { fs: fsApi });
  if (!usedFastPath) {
    // 仅确需调用官方解包器时强校验 ResourceExtractor.exe 存在
    const fullRepCheck = validateRepentanceGameDir(gameDir, { fs: fsApi });
    if (!fullRepCheck.ok) {
      throw new ImporterError(fullRepCheck.code, fullRepCheck.message, fullRepCheck);
    }
  }
  let snapshot = null;
  let extractionStarted = false;
  let cleanupDone = false;
  let cleanupStats = { removedFiles: 0, removedDirs: 0, skippedProtected: 0, errors: [] };

  const runCleanupOnce = () => {
    if (!extractionStarted || !snapshot || cleanupDone) return;
    cleanupDone = true;
    emitProgress('cleaning');
    cleanupStats = cleanupExtractedDiff(gameDir, snapshot, { fs: fsApi });
    if (cleanupStats.errors.length === 0) {
      removeRecoveryLog(recoveryLogPath, fsApi);
    }
  };

  try {
    if (!usedFastPath) {
      // 护栏 4：仅需解包时校验磁盘空间 >= 3 GB 与写权限
      const spaceCheck = checkDiskSpaceAndWritePermission(gameDir, options);
      if (!spaceCheck.ok) {
        throw new ImporterError(spaceCheck.code, spaceCheck.message, spaceCheck);
      }

      // 护栏 6：解包前扫描快照 + 落盘恢复日志
      snapshot = capturePreExtractSnapshot(gameDir, { fs: fsApi });
      saveRecoveryLog(recoveryLogPath, snapshot, fsApi);
      extractionStarted = true;

      emitProgress('extracting');
      if (typeof options.runExtractorFn === 'function') {
        await options.runExtractorFn(gameDir);
      } else {
        await runResourceExtractor(gameDir, {
          timeoutMs: options.extractorTimeoutMs,
          spawn: options.spawn,
          spawnSync: options.spawnSync,
          fs: fsApi,
        });
      }
    }

    // 提取 68+ 活跃素材与纯代码重建到暂存目录
    const buildSummary = extractAndRebuildToStaging(gameDir, stagingDir, {
      fs: fsApi,
      onProgress: options.onProgress,
    });

    // 校验暂存目录完整性
    const validation = validateStagingDir(stagingDir, { fs: fsApi });
    if (!validation.ok) {
      throw new ImporterError('staging_validation_failed', validation.message, validation);
    }

    // 原子替换至 userData/assets/raw
    commitStagingAtomically({
      stagingDir,
      targetDir,
      backupDir,
      fs: fsApi,
    });

    // 正常路径先完成游戏目录清理，再报告导入完成准备重启
    runCleanupOnce();
    emitProgress('done');

    return {
      ok: true,
      gameDir,
      targetDir,
      usedFastPath,
      verifiedCount: validation.verifiedCount,
      ...buildSummary,
      cleanupStats,
    };
  } finally {
    // 清理残余暂存目录（正常提交后 stagingDir 已更名为 targetDir，不再存在）
    try {
      if (fsApi.existsSync(stagingDir)) {
        fsApi.rmSync(stagingDir, { recursive: true, force: true });
      }
    } catch (_err) {
      /* 忽略 */
    }

    // 任意异常路径均兜底执行差分精准清理；免解包通道绝不清理
    runCleanupOnce();
  }
}

module.exports = {
  ISAAC_APP_ID,
  DEFAULT_INSTALL_DIR,
  MIN_FREE_SPACE_BYTES,
  EXTRACTOR_TIMEOUT_MS,
  RECOVERY_LOG_FILENAME,
  STAGING_DIR_NAME,
  BACKUP_DIR_NAME,
  FORBIDDEN_PATH_SEGMENTS,
  RISK_CONFIRM_BODY,
  STAGE_LABELS,
  ImporterError,
  parseLibraryFoldersVdf,
  parseAppManifestAcf,
  querySteamRootsFromRegistry,
  detectIsaacGameDir,
  checkRunningIsaacProcesses,
  validateRepentanceGameDir,
  isUnpackedFastPathReady,
  checkDiskSpaceAndWritePermission,
  isPathProtectedByBlacklist,
  capturePreExtractSnapshot,
  getRecoveryLogPath,
  saveRecoveryLog,
  loadRecoveryLog,
  removeRecoveryLog,
  cleanupExtractedDiff,
  recoverFromCrashLog,
  runResourceExtractor,
  buildActiveExtractorFilelist,
  trimExtractedContainerTrailingBytes,
  inspectRiffWaveHeader,
  extractAndRebuildToStaging,
  validateStagingDir,
  commitStagingAtomically,
  runIsaacImport,
};
