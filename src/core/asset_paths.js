/**
 * 糖梅宝宝桌宠 · 三级外置素材解析器与自动沉淀底座（M6-A）
 *
 * 单一职责：
 *   1. 按 L1 > L2 > L3 优先级定位外置 `assets/raw` 素材文件与目录：
 *      - L1（用户外置目录）：`path.join(userDataDir, 'assets', 'raw')`
 *      - L2（安装包随附目录）：`path.join(resourcesPath, 'assets', 'raw')`
 *      - L3（开发态/应用根目录）：`path.join(appRootDir, 'assets', 'raw')`
 *   2. 严格归一化相对路径并拦截任何 `..` 路径穿越、空字节或绝对路径注入。
 *   3. 提供 `file://` URL 转换（文件与目录），供渲染进程与 BMFont 跨目录安全加载。
 *   4. 提供非阻塞异步增量沉淀 `seedExternalRawAssetsAsync`，将安装包随附素材复制到用户外置目录，
 *      写入 `.seed_meta.json` 避免重复全量扫描，单文件失败不崩溃仅告警。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const DEFAULT_APP_ROOT = path.resolve(__dirname, '..', '..');
const SEED_META_FILENAME = '.seed_meta.json';
const RAW_PREFIX_RE = /^(?:\.\/)*assets\/raw(?:\/|$)/i;

function isSamePathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 归一化相对于 `assets/raw/` 的子路径，严格拦截 `..` 路径穿越与非法路径。
 * @param {string} relPath
 * @param {{ allowEmpty?: boolean }} [opts]
 * @returns {string | null}
 */
function normalizeRawRelativePath(relPath, opts = {}) {
  if (typeof relPath !== 'string') return null;
  if (relPath.includes('\0')) return null;

  let cleaned = relPath.trim().replace(/\\/g, '/');
  if (cleaned.length === 0) {
    return opts.allowEmpty ? '' : null;
  }

  // 拒绝绝对路径、UNC 路径与 Windows 盘符路径
  if (/^(?:\/|[a-zA-Z]:)/.test(cleaned)) {
    return null;
  }

  // 去除前导 "./"
  while (cleaned.startsWith('./')) {
    cleaned = cleaned.slice(2);
  }

  // 自动归一化去除 "assets/raw/" 前缀（兼容传 "babyplum.png" 与 "assets/raw/babyplum.png"）
  if (RAW_PREFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(RAW_PREFIX_RE, '');
  }

  // 去除尾斜杠（目录查询时常见）
  cleaned = cleaned.replace(/\/+$/, '');
  if (cleaned === '.' || cleaned.length === 0) {
    return opts.allowEmpty ? '' : null;
  }

  const rawSegments = cleaned.split('/');
  const safeSegments = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i];
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    if (/^[a-zA-Z]:/.test(seg)) return null;
    safeSegments.push(seg);
  }

  if (safeSegments.length === 0) {
    return opts.allowEmpty ? '' : null;
  }
  return safeSegments.join('/');
}

/**
 * 校验目标绝对路径严格位于 rootDir 之内，作为二次纵深防线。
 * @param {string} rootDir
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isPathInsideRoot(rootDir, candidatePath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

/**
 * 按 L1 > L2 > L3 优先级构建去重后的 `assets/raw` 搜索根目录列表。
 * @param {{ userDataDir?: string | null, resourcesPath?: string | null, appRootDir?: string | null }} [options]
 * @returns {Array<{ tier: 'L1' | 'L2' | 'L3', dir: string }>}
 */
function getRawAssetSearchRoots(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const entries = [];

  if (typeof opts.userDataDir === 'string' && opts.userDataDir.trim().length > 0) {
    entries.push({
      tier: 'L1',
      dir: path.join(path.resolve(opts.userDataDir.trim()), 'assets', 'raw'),
    });
  }

  if (typeof opts.resourcesPath === 'string' && opts.resourcesPath.trim().length > 0) {
    entries.push({
      tier: 'L2',
      dir: path.join(path.resolve(opts.resourcesPath.trim()), 'assets', 'raw'),
    });
  }

  const hasAppRootKey = Object.prototype.hasOwnProperty.call(opts, 'appRootDir');
  const appRoot = hasAppRootKey ? opts.appRootDir : DEFAULT_APP_ROOT;
  if (typeof appRoot === 'string' && appRoot.trim().length > 0) {
    entries.push({
      tier: 'L3',
      dir: path.join(path.resolve(appRoot.trim()), 'assets', 'raw'),
    });
  }

  const seen = new Set();
  const deduped = [];
  for (let i = 0; i < entries.length; i += 1) {
    const key = isSamePathKey(entries[i].dir);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(entries[i]);
  }
  return deduped;
}

/**
 * 按 L1 > L2 > L3 顺序解析原始素材文件的绝对路径；未命中或路径非法时返回 null。
 * @param {string} relPath
 * @param {{ userDataDir?: string | null, resourcesPath?: string | null, appRootDir?: string | null, fs?: typeof fs }} [options]
 * @returns {string | null}
 */
function resolveRawAssetPath(relPath, options = {}) {
  const normalized = normalizeRawRelativePath(relPath, { allowEmpty: false });
  if (!normalized) return null;

  const fsApi = options && options.fs ? options.fs : fs;
  const roots = getRawAssetSearchRoots(options);
  const relSegments = normalized.split('/');

  for (let i = 0; i < roots.length; i += 1) {
    const rootDir = roots[i].dir;
    const candidate = path.resolve(rootDir, ...relSegments);
    if (!isPathInsideRoot(rootDir, candidate)) continue;
    try {
      if (fsApi.existsSync(candidate)) {
        const stat = fsApi.statSync(candidate);
        if (stat.isFile()) {
          return candidate;
        }
      }
    } catch (_error) {
      /* 单个层级不可读时继续回退下一层级 */
    }
  }
  return null;
}

/**
 * 解析原始素材文件并转为标准 `file://` URL；缺失或非法返回 null。
 * @param {string} relPath
 * @param {object} [options]
 * @returns {string | null}
 */
function resolveRawAssetUrl(relPath, options = {}) {
  const absPath = resolveRawAssetPath(relPath, options);
  if (!absPath) return null;
  try {
    return pathToFileURL(absPath).href;
  } catch (_error) {
    return null;
  }
}

/**
 * 按 L1 > L2 > L3 顺序解析原始素材目录的绝对路径；未命中或路径非法返回 null。
 * @param {string} relDir
 * @param {object} [options]
 * @returns {string | null}
 */
function resolveRawAssetDirPath(relDir, options = {}) {
  const normalized = normalizeRawRelativePath(relDir, { allowEmpty: true });
  if (normalized === null) return null;

  const fsApi = options && options.fs ? options.fs : fs;
  const roots = getRawAssetSearchRoots(options);
  const relSegments = normalized.length > 0 ? normalized.split('/') : [];

  for (let i = 0; i < roots.length; i += 1) {
    const rootDir = roots[i].dir;
    const candidate = relSegments.length > 0 ? path.resolve(rootDir, ...relSegments) : path.resolve(rootDir);
    if (!isPathInsideRoot(rootDir, candidate)) continue;
    try {
      if (fsApi.existsSync(candidate)) {
        const stat = fsApi.statSync(candidate);
        if (stat.isDirectory()) {
          return candidate;
        }
      }
    } catch (_error) {
      /* 单个层级不可读时继续回退下一层级 */
    }
  }
  return null;
}

/**
 * 解析原始素材目录并转为以 `/` 结尾的标准 `file://` 目录 URL（如 `file:///.../fonts/`）。
 * @param {string} relDir
 * @param {object} [options]
 * @returns {string | null}
 */
function resolveRawAssetDirUrl(relDir, options = {}) {
  const absDir = resolveRawAssetDirPath(relDir, options);
  if (!absDir) return null;
  try {
    const href = pathToFileURL(absDir).href;
    return href.endsWith('/') ? href : `${href}/`;
  } catch (_error) {
    return null;
  }
}

async function collectRelativeFilesAsync(rootDir, fsp, prefix = '') {
  const out = [];
  const currentDir = prefix ? path.join(rootDir, prefix) : rootDir;
  let entries;
  try {
    entries = await fsp.readdir(currentDir, { withFileTypes: true });
  } catch (_error) {
    return out;
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || !entry.name) continue;
    if (entry.name === SEED_META_FILENAME) continue;
    const rel = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      const nested = await collectRelativeFilesAsync(rootDir, fsp, rel);
      for (let j = 0; j < nested.length; j += 1) {
        out.push(nested[j]);
      }
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

async function readSeedMetaAsync(metaPath, fsp) {
  try {
    const raw = await fsp.readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (_error) {
    /* 无元信息或损坏时触发正常增量扫描 */
  }
  return null;
}

/**
 * 将随包附带的 `sourceRawDir` 增量异步沉淀到用户外置目录 `targetRawDir`（不阻塞窗口启动）。
 * - 若 `.seed_meta.json` 标记当前 `appVersion` 已完成沉淀，则跳过重复全量扫描。
 * - 仅复制 `targetRawDir` 中尚不存在的文件，绝不覆盖用户已有外置素材。
 * - 单文件复制失败不抛异常，记录告警并继续复制其余文件。
 *
 * @param {{
 *   sourceRawDir: string,
 *   targetRawDir: string,
 *   appVersion?: string,
 *   force?: boolean,
 *   logger?: { warn?: Function },
 *   fsp?: typeof fs.promises,
 * }} options
 */
async function seedExternalRawAssetsAsync(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const fsp = opts.fsp || fs.promises;
  const logger = opts.logger || console;
  const warn = (msg, err) => {
    if (logger && typeof logger.warn === 'function') {
      if (err !== undefined) logger.warn(msg, err);
      else logger.warn(msg);
    }
  };

  if (typeof opts.sourceRawDir !== 'string' || opts.sourceRawDir.trim().length === 0) {
    return { skipped: true, reason: 'missing_source', copied: 0, existing: 0, failed: 0, totalFiles: 0 };
  }
  if (typeof opts.targetRawDir !== 'string' || opts.targetRawDir.trim().length === 0) {
    return { skipped: true, reason: 'missing_target', copied: 0, existing: 0, failed: 0, totalFiles: 0 };
  }

  const sourceRawDir = path.resolve(opts.sourceRawDir.trim());
  const targetRawDir = path.resolve(opts.targetRawDir.trim());
  const appVersion = typeof opts.appVersion === 'string' && opts.appVersion.trim().length > 0 ? opts.appVersion.trim() : '1.0.0';
  const metaPath = path.join(targetRawDir, SEED_META_FILENAME);

  if (isSamePathKey(sourceRawDir) === isSamePathKey(targetRawDir)) {
    return { skipped: true, reason: 'same_dir', copied: 0, existing: 0, failed: 0, totalFiles: 0, metaPath };
  }

  try {
    const srcStat = await fsp.stat(sourceRawDir);
    if (!srcStat.isDirectory()) {
      return { skipped: true, reason: 'source_not_dir', copied: 0, existing: 0, failed: 0, totalFiles: 0, metaPath };
    }
  } catch (_error) {
    return { skipped: true, reason: 'source_missing', copied: 0, existing: 0, failed: 0, totalFiles: 0, metaPath };
  }

  if (!opts.force) {
    const meta = await readSeedMetaAsync(metaPath, fsp);
    if (meta && meta.version === appVersion && Number.isInteger(meta.fileCount) && meta.fileCount > 0) {
      return {
        skipped: true,
        reason: 'already_seeded',
        version: appVersion,
        copied: 0,
        existing: meta.fileCount,
        failed: 0,
        totalFiles: meta.fileCount,
        metaPath,
      };
    }
  }

  const relFiles = await collectRelativeFilesAsync(sourceRawDir, fsp);
  if (relFiles.length === 0) {
    return { skipped: true, reason: 'source_empty', copied: 0, existing: 0, failed: 0, totalFiles: 0, metaPath };
  }

  try {
    await fsp.mkdir(targetRawDir, { recursive: true });
  } catch (error) {
    warn('[asset_paths] 创建目标外置素材目录失败，已安全跳过沉淀:', error);
    return { skipped: false, reason: 'mkdir_failed', copied: 0, existing: 0, failed: relFiles.length, totalFiles: relFiles.length, metaPath };
  }

  let copied = 0;
  let existing = 0;
  let failed = 0;

  for (let i = 0; i < relFiles.length; i += 1) {
    const rel = relFiles[i];
    const srcFile = path.join(sourceRawDir, rel);
    const dstFile = path.join(targetRawDir, rel);

    try {
      await fsp.access(dstFile);
      existing += 1;
      continue;
    } catch (_notFound) {
      /* 目标文件缺失，执行增量复制 */
    }

    try {
      await fsp.mkdir(path.dirname(dstFile), { recursive: true });
      await fsp.copyFile(srcFile, dstFile);
      copied += 1;
    } catch (error) {
      failed += 1;
      warn(`[asset_paths] 沉淀素材文件失败 (${rel})，已跳过继续:`, error);
    }
  }

  if (failed === 0) {
    const metaPayload = {
      version: appVersion,
      fileCount: relFiles.length,
      seededAt: new Date().toISOString(),
    };
    try {
      await fsp.writeFile(metaPath, `${JSON.stringify(metaPayload, null, 2)}\n`, 'utf8');
    } catch (error) {
      warn('[asset_paths] 写入 .seed_meta.json 失败，已忽略:', error);
    }
  }

  return {
    skipped: false,
    reason: failed === 0 ? 'seeded' : 'seeded_with_warnings',
    version: appVersion,
    copied,
    existing,
    failed,
    totalFiles: relFiles.length,
    metaPath,
  };
}

module.exports = {
  SEED_META_FILENAME,
  normalizeRawRelativePath,
  isPathInsideRoot,
  getRawAssetSearchRoots,
  resolveRawAssetPath,
  resolveRawAssetUrl,
  resolveRawAssetDirPath,
  resolveRawAssetDirUrl,
  seedExternalRawAssetsAsync,
};
