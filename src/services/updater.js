/**
 * 糖梅宝宝桌宠 · 双引擎更新服务（M6-B）
 *
 * 职责：
 *   1. 严格 SemVer 解析与比较（兼容 v1.0.1 前缀，忽略草稿与 prerelease/build 后缀比较主/次/修订号）。
 *   2. GitHub Releases API 静默检查（支持 BABY_PLUM_UPDATE_API_URL 覆盖、6000ms 超时、User-Agent、
 *      断网/超时/404/限流静默收口，绝不弹框、绝不阻塞主进程启动）。
 *   3. 双轨执行能力：
 *      - 已打包 NSIS 安装版且存在 resources/app-update.yml（canAutoInstall = true）：
 *        接入 electron-updater（autoDownload = false, autoInstallOnAppQuit = true），
 *        实时节流上报下载进度 0–100%，下载完成支持 quitAndInstall(false, true)；
 *        若 electron-updater 拉取或下载报错，自动降级保留 releaseUrl 供用户一键打开下载页。
 *      - 未打包开发态 / 便携无 app-update.yml 态（canAutoInstall = false）：
 *        支持真实版本比对与点亮红点，点击更新时安全校验 https://github.com/Mcphist2022/baby-plum-pet/...
 *        后调用 shell.openExternal(releaseUrl)。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');

const REPO_OWNER = 'Mcphist2022';
const REPO_NAME = 'baby-plum-pet';
const DEFAULT_API_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const DEFAULT_RELEASE_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const ALLOWED_REPO_PATH_PREFIX = `/${REPO_OWNER.toLowerCase()}/${REPO_NAME.toLowerCase()}/`;
const DEFAULT_TIMEOUT_MS = 6000;
const SOURCE_TIMEOUT_MS = 4500;
const RACE_GRACE_WINDOW_MS = 500;
const DOWNLOAD_STALL_TIMEOUT_MS = 25000;
const STARTUP_CHECK_DELAY_MS = 4000;
const PROGRESS_THROTTLE_MS = 120;
const AUTO_INSTALL_DELAY_MS = 800;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
const DEFAULT_UPDATE_SOURCES_PATH = path.resolve(__dirname, '..', '..', 'data', 'update_sources.json');
const DEFAULT_UPDATE_SOURCES = Object.freeze([
  Object.freeze({
    id: 'github-official',
    label: 'GitHub',
    trusted: true,
    feedUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest/download/`,
  }),
  Object.freeze({
    id: 'mirror-gh-proxy',
    label: 'gh-proxy',
    trusted: false,
    feedUrl: `https://gh-proxy.com/https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest/download/`,
  }),
  Object.freeze({
    id: 'mirror-ghfast',
    label: 'ghfast',
    trusted: false,
    feedUrl: `https://ghfast.top/https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest/download/`,
  }),
  Object.freeze({
    id: 'mirror-ghproxy-net',
    label: 'ghproxy-net',
    trusted: false,
    feedUrl: `https://ghproxy.net/https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest/download/`,
  }),
]);

const SEMVER_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/i;

/**
 * 解析版本号字符串为主/次/修订号（兼容 v 前缀，忽略 prerelease/build 标记）。
 * 非法字符串返回 null。
 * @param {string} raw
 * @returns {{ major: number, minor: number, patch: number, normalized: string } | null}
 */
function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = match[3] !== undefined ? Number(match[3]) : 0;
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch) ||
    major < 0 ||
    minor < 0 ||
    patch < 0
  ) {
    return null;
  }

  return {
    major,
    minor,
    patch,
    normalized: `${major}.${minor}.${patch}`,
  };
}

/**
 * 严格比较两个 SemVer 版本号的主/次/修订号。
 * 返回：a > b -> 1；a < b -> -1；a === b -> 0；任一非法 -> null。
 * @param {string} a
 * @param {string} b
 * @returns {1 | 0 | -1 | null}
 */
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return 0;
}

/**
 * 安全白名单校验：仅允许 https://github.com/Mcphist2022/baby-plum-pet/... 链接。
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isAllowedReleaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname.toLowerCase() !== 'github.com') return false;
    const lowerPath = parsed.pathname.toLowerCase();
    return (
      lowerPath.startsWith(ALLOWED_REPO_PATH_PREFIX) ||
      lowerPath === `/${REPO_OWNER.toLowerCase()}/${REPO_NAME.toLowerCase()}`
    );
  } catch (_error) {
    return false;
  }
}

/**
 * 归一化为受信任的 Release 页面地址（非法或跨站链接自动回退 DEFAULT_RELEASE_URL）。
 * @param {string} rawUrl
 * @returns {string}
 */
function sanitizeReleaseUrl(rawUrl) {
  return isAllowedReleaseUrl(rawUrl) ? String(rawUrl).trim() : DEFAULT_RELEASE_URL;
}

/**
 * 判断当前运行态是否满足内置自动安装条件：已打包且 resourcesPath 下存在 app-update.yml。
 * @param {{ app?: { isPackaged?: boolean } | null, resourcesPath?: string | null, fs?: typeof fs }} [deps]
 * @returns {boolean}
 */
function detectCanAutoInstall(deps = {}) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const appApi = opts.app || null;
  if (!appApi || !appApi.isPackaged) return false;

  const resourcesPath =
    typeof opts.resourcesPath === 'string' && opts.resourcesPath.trim().length > 0
      ? opts.resourcesPath.trim()
      : null;
  if (!resourcesPath) return false;

  const fsApi = opts.fs || fs;
  const updateYmlPath = path.join(resourcesPath, 'app-update.yml');
  try {
    return Boolean(fsApi.existsSync(updateYmlPath) && fsApi.statSync(updateYmlPath).isFile());
  } catch (_error) {
    return false;
  }
}

/**
 * 判断是否显式配置了单接口 GitHub API 覆盖环境变量（向后兼容旧单测/Mock 模式）。
 * @param {object} [env]
 * @returns {boolean}
 */
function hasExplicitUpdateApiUrl(env = process.env) {
  const raw = env && typeof env.BABY_PLUM_UPDATE_API_URL === 'string' ? env.BABY_PLUM_UPDATE_API_URL.trim() : '';
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_error) {
    return false;
  }
}

/**
 * 归一化单个更新源条目，强制 http/https 并补齐结尾 `/`。
 * @param {object} entry
 * @param {number} index
 * @returns {{ id: string, label: string, trusted: boolean, feedUrl: string } | null}
 */
function normalizeUpdateSource(entry, index = 0) {
  if (!entry || typeof entry !== 'object') return null;
  const rawUrl = typeof entry.feedUrl === 'string' ? entry.feedUrl.trim() : '';
  if (!rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_error) {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  let feedUrl = parsed.href;
  if (!feedUrl.endsWith('/')) {
    feedUrl += '/';
  }
  const id =
    typeof entry.id === 'string' && entry.id.trim().length > 0 ? entry.id.trim() : `source-${index}`;
  const label =
    typeof entry.label === 'string' && entry.label.trim().length > 0 ? entry.label.trim() : id;
  return {
    id,
    label,
    trusted: Boolean(entry.trusted),
    feedUrl,
  };
}

/**
 * 加载并归一化多路更新源清单：
 *   1. options.updateSources 显式数组；
 *   2. env.BABY_PLUM_UPDATE_SOURCES_JSON 环境变量 JSON；
 *   3. data/update_sources.json（或 options.sourcesPath）；
 *   4. 内置 DEFAULT_UPDATE_SOURCES 兜底。
 * @param {{ updateSources?: Array<object>, env?: object, sourcesPath?: string, fs?: typeof fs, logger?: { warn?: Function } }} [options]
 * @returns {Array<{ id: string, label: string, trusted: boolean, feedUrl: string }>}
 */
function loadUpdateSources(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env || process.env;
  const fsApi = opts.fs || fs;
  const logger = opts.logger || console;

  let rawList = null;
  if (Array.isArray(opts.updateSources)) {
    rawList = opts.updateSources;
  } else if (env && typeof env.BABY_PLUM_UPDATE_SOURCES_JSON === 'string' && env.BABY_PLUM_UPDATE_SOURCES_JSON.trim().length > 0) {
    try {
      const parsed = JSON.parse(env.BABY_PLUM_UPDATE_SOURCES_JSON.trim());
      if (Array.isArray(parsed)) {
        rawList = parsed;
      }
    } catch (err) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('[updater] BABY_PLUM_UPDATE_SOURCES_JSON 解析失败，已回退默认源清单:', err && err.message ? err.message : err);
      }
    }
  }

  if (!rawList) {
    const filePath =
      typeof opts.sourcesPath === 'string' && opts.sourcesPath.trim().length > 0
        ? path.resolve(opts.sourcesPath.trim())
        : DEFAULT_UPDATE_SOURCES_PATH;
    try {
      if (fsApi.existsSync(filePath)) {
        const parsed = JSON.parse(fsApi.readFileSync(filePath, 'utf8'));
        if (Array.isArray(parsed)) {
          rawList = parsed;
        }
      }
    } catch (err) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('[updater] 读取 data/update_sources.json 失败，已回退内置默认源:', err && err.message ? err.message : err);
      }
    }
  }

  const candidates = Array.isArray(rawList) ? rawList : DEFAULT_UPDATE_SOURCES;
  const seenUrls = new Set();
  const normalized = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const item = normalizeUpdateSource(candidates[i], i);
    if (!item) continue;
    const key = item.feedUrl.toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    normalized.push(item);
  }

  if (normalized.length > 0) {
    return normalized;
  }
  return DEFAULT_UPDATE_SOURCES.map((item) => Object.assign({}, item));
}

function stripYamlQuotes(raw) {
  if (typeof raw !== 'string') return '';
  let val = raw.trim();
  if (val.length >= 2) {
    const first = val[0];
    const last = val[val.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      val = val.slice(1, -1).trim();
    }
  }
  return val;
}

const HTML_DIRTY_RE = /(?:<!doctype\s+html|<html\b|<head\b|<body\b|<title\b|<script\b|<meta\b)/i;
const SAFE_SHA512_RE = /^[A-Za-z0-9+/=_-]{16,256}$/;
const SAFE_YML_PATH_RE = /^[A-Za-z0-9._\-\u4e00-\u9fff+%]+$/;

/**
 * 纯 Node 轻量 latest.yml 解析器：
 *   - 解析 version、path、sha512（以及 files 首项的 url / sha512）；
 *   - 严格过滤镜像站返回的 HTML 错误页、空响应、缺关键字段、非法 SemVer 或顶层与 files 首项 sha512 冲突。
 * @param {string} rawText
 * @returns {{ version: string, path: string, url: string, sha512: string } | null}
 */
function parseLatestYml(rawText) {
  if (typeof rawText !== 'string') return null;
  if (Buffer.byteLength(rawText, 'utf8') > MAX_RESPONSE_BYTES) return null;
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('<') || HTML_DIRTY_RE.test(cleaned)) {
    return null;
  }

  let topVersion = '';
  let topPath = '';
  let topSha512 = '';
  let firstFileUrl = '';
  let firstFileSha512 = '';
  let inFiles = false;
  let filesItemIndex = -1;

  const lines = cleaned.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = line.length - line.replace(/^ +/, '').length;

    if (indent === 0) {
      inFiles = false;
      const sepIdx = trimmed.indexOf(':');
      if (sepIdx <= 0) continue;
      const key = trimmed.slice(0, sepIdx).trim();
      const val = stripYamlQuotes(trimmed.slice(sepIdx + 1));
      if (key === 'version') {
        topVersion = val;
      } else if (key === 'path') {
        topPath = val;
      } else if (key === 'sha512') {
        topSha512 = val;
      } else if (key === 'files') {
        inFiles = true;
        filesItemIndex = -1;
      }
      continue;
    }

    if (inFiles) {
      if (trimmed.startsWith('-')) {
        filesItemIndex += 1;
        if (filesItemIndex > 0) {
          // 仅关注 files 首项
          inFiles = false;
          continue;
        }
        const rest = trimmed.slice(1).trim();
        if (rest) {
          const sepIdx = rest.indexOf(':');
          if (sepIdx > 0) {
            const key = rest.slice(0, sepIdx).trim();
            const val = stripYamlQuotes(rest.slice(sepIdx + 1));
            if (key === 'url') firstFileUrl = val;
            else if (key === 'sha512') firstFileSha512 = val;
          }
        }
      } else if (filesItemIndex === 0) {
        const sepIdx = trimmed.indexOf(':');
        if (sepIdx > 0) {
          const key = trimmed.slice(0, sepIdx).trim();
          const val = stripYamlQuotes(trimmed.slice(sepIdx + 1));
          if (key === 'url' && !firstFileUrl) firstFileUrl = val;
          else if (key === 'sha512' && !firstFileSha512) firstFileSha512 = val;
        }
      }
    }
  }

  const parsedVersion = parseSemver(topVersion);
  if (!parsedVersion) return null;

  const resolvedPath = topPath || firstFileUrl;
  const resolvedUrl = firstFileUrl || topPath;
  if (!resolvedPath || !resolvedUrl) return null;
  if (
    resolvedPath.includes('..') ||
    resolvedPath.includes('/') ||
    resolvedPath.includes('\\') ||
    !SAFE_YML_PATH_RE.test(resolvedPath)
  ) {
    return null;
  }

  if (topSha512 && firstFileSha512 && topSha512 !== firstFileSha512) {
    return null;
  }
  const resolvedSha512 = topSha512 || firstFileSha512;
  if (!resolvedSha512 || !SAFE_SHA512_RE.test(resolvedSha512)) {
    return null;
  }

  return {
    version: parsedVersion.normalized,
    path: resolvedPath,
    url: resolvedUrl,
    sha512: resolvedSha512,
  };
}

/**
 * 解析当前检查接口地址：支持 BABY_PLUM_UPDATE_API_URL 覆盖（仅允许 http/https）。
 * @param {object} [env]
 * @returns {string}
 */
function resolveUpdateApiUrl(env = process.env) {
  const raw = env && typeof env.BABY_PLUM_UPDATE_API_URL === 'string' ? env.BABY_PLUM_UPDATE_API_URL.trim() : '';
  if (!raw) return DEFAULT_API_URL;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch (_error) {
    /* 非法环境变量回退默认地址 */
  }
  return DEFAULT_API_URL;
}

/**
 * 解析 HTTP 请求所用的 fetch 实现：
 *   1. 外部显式注入 fetchImpl（单测/自定义场景）；
 *   2. Electron 主进程 electron.net.fetch（自动继承 Windows 系统代理）；
 *   3. 全局 fetch（纯 Node 18+/24+ 环境）；
 *   4. 兜底回退 Node 原生 http/https。
 * @param {{ fetchImpl?: Function, net?: { fetch?: Function } | null, isElectron?: boolean, loadElectronNet?: Function }} [options]
 * @returns {{ fetchFn: Function | null, source: 'injected' | 'electron-net' | 'global-fetch' | 'node-http' }}
 */
function resolveDefaultFetchImpl(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  if (typeof opts.fetchImpl === 'function') {
    return { fetchFn: opts.fetchImpl, source: 'injected' };
  }
  if (opts.net && typeof opts.net.fetch === 'function') {
    return {
      fetchFn: (url, init) => opts.net.fetch(url, init),
      source: 'electron-net',
    };
  }
  const runningInElectron =
    typeof opts.isElectron === 'boolean'
      ? opts.isElectron
      : Boolean(process && process.versions && process.versions.electron);
  if (runningInElectron) {
    try {
      const electronNet =
        typeof opts.loadElectronNet === 'function'
          ? opts.loadElectronNet()
          : (() => {
              const electronMod = require('electron');
              return electronMod && electronMod.net ? electronMod.net : null;
            })();
      if (electronNet && typeof electronNet.fetch === 'function') {
        return {
          fetchFn: (url, init) => electronNet.fetch(url, init),
          source: 'electron-net',
        };
      }
    } catch (_error) {
      /* 非 Electron 环境或 net 不可用时安全回退 */
    }
  }
  if (typeof globalThis.fetch === 'function') {
    return {
      fetchFn: (url, init) => globalThis.fetch(url, init),
      source: 'global-fetch',
    };
  }
  return { fetchFn: null, source: 'node-http' };
}

/**
 * 基于 Node 原生 http/https 执行带严格超时的只读 JSON 请求（fetch 不可用时的保底实现）。
 * @param {string} urlStr
 * @param {{ timeoutMs?: number, userAgent?: string, redirectsLeft?: number }} [options]
 * @returns {Promise<{ ok: boolean, statusCode: number, data: any, errorCode: string | null }>}
 */
function fetchJsonViaNodeHttp(urlStr, options = {}) {
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.round(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
  const userAgent =
    typeof options.userAgent === 'string' && options.userAgent.length > 0
      ? options.userAgent
      : `baby-plum-pet/1.0.0`;
  const redirectsLeft = Number.isInteger(options.redirectsLeft) ? options.redirectsLeft : MAX_REDIRECTS;

  return new Promise((resolve) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlStr);
    } catch (_err) {
      resolve({ ok: false, statusCode: 0, data: null, errorCode: 'invalid_url' });
      return;
    }

    const transport = parsedUrl.protocol === 'http:' ? http : parsedUrl.protocol === 'https:' ? https : null;
    if (!transport) {
      resolve({ ok: false, statusCode: 0, data: null, errorCode: 'invalid_url' });
      return;
    }

    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(result);
    };

    const req = transport.request(
      parsedUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/vnd.github+json',
        },
      },
      (res) => {
        const statusCode = Number(res.statusCode) || 0;
        const location = res.headers && typeof res.headers.location === 'string' ? res.headers.location : '';

        if (
          (statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308) &&
          location &&
          redirectsLeft > 0
        ) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(location, parsedUrl).href;
          } catch (_err) {
            finish({ ok: false, statusCode, data: null, errorCode: 'invalid_redirect' });
            return;
          }
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          settled = true;
          fetchJsonViaNodeHttp(nextUrl, {
            timeoutMs,
            userAgent,
            redirectsLeft: redirectsLeft - 1,
          }).then(resolve);
          return;
        }

        const chunks = [];
        let totalBytes = 0;

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            res.destroy();
            finish({ ok: false, statusCode, data: null, errorCode: 'response_too_large' });
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (settled) return;
          if (statusCode === 404) {
            finish({ ok: false, statusCode: 404, data: null, errorCode: 'no_release' });
            return;
          }
          if (statusCode === 403 || statusCode === 429) {
            finish({ ok: false, statusCode, data: null, errorCode: 'rate_limited' });
            return;
          }
          if (statusCode < 200 || statusCode >= 300) {
            finish({ ok: false, statusCode, data: null, errorCode: 'http_error' });
            return;
          }

          const rawText = Buffer.concat(chunks).toString('utf8');
          try {
            const parsed = JSON.parse(rawText);
            finish({ ok: true, statusCode, data: parsed, errorCode: null });
          } catch (_err) {
            finish({ ok: false, statusCode, data: null, errorCode: 'invalid_json' });
          }
        });

        res.on('error', () => {
          finish({ ok: false, statusCode, data: null, errorCode: 'network_error' });
        });
      }
    );

    req.on('error', () => {
      finish({ ok: false, statusCode: 0, data: null, errorCode: 'network_error' });
    });

    timer = setTimeout(() => {
      try {
        req.destroy();
      } catch (_err) {
        /* 忽略销毁异常 */
      }
      finish({ ok: false, statusCode: 0, data: null, errorCode: 'timeout' });
    }, timeoutMs);

    req.end();
  });
}

/**
 * 执行带严格超时的只读 JSON 请求：
 *   优先使用 electron.net.fetch（继承 Windows 系统代理），否则回退 fetchImpl / 全局 fetch / Node http。
 * @param {string} urlStr
 * @param {{ timeoutMs?: number, userAgent?: string, fetchImpl?: Function, net?: { fetch?: Function } | null }} [options]
 * @returns {Promise<{ ok: boolean, statusCode: number, data: any, errorCode: string | null }>}
 */
function fetchJsonWithTimeout(urlStr, options = {}) {
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.round(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
  const userAgent =
    typeof options.userAgent === 'string' && options.userAgent.length > 0
      ? options.userAgent
      : `baby-plum-pet/1.0.0`;

  let parsedUrl;
  try {
    parsedUrl = new URL(urlStr);
  } catch (_err) {
    return Promise.resolve({ ok: false, statusCode: 0, data: null, errorCode: 'invalid_url' });
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return Promise.resolve({ ok: false, statusCode: 0, data: null, errorCode: 'invalid_url' });
  }

  const { fetchFn } = resolveDefaultFetchImpl(options);
  if (!fetchFn) {
    return fetchJsonViaNodeHttp(parsedUrl.href, { timeoutMs, userAgent });
  }

  return new Promise((resolve) => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let settled = false;
    let timedOut = false;
    let timer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(result);
    };

    timer = setTimeout(() => {
      timedOut = true;
      if (controller) {
        try {
          controller.abort();
        } catch (_err) {
          /* 忽略中止异常 */
        }
      }
      finish({ ok: false, statusCode: 0, data: null, errorCode: 'timeout' });
    }, timeoutMs);

    const requestInit = {
      method: 'GET',
      headers: {
        'User-Agent': userAgent,
        Accept: 'application/vnd.github+json',
      },
      redirect: 'follow',
    };
    if (controller) {
      requestInit.signal = controller.signal;
    }

    Promise.resolve()
      .then(() => fetchFn(parsedUrl.href, requestInit))
      .then(async (res) => {
        if (settled) return;
        if (!res || typeof res !== 'object') {
          finish({ ok: false, statusCode: 0, data: null, errorCode: 'network_error' });
          return;
        }
        const statusCode = Number(res.status) || 0;
        if (statusCode === 404) {
          finish({ ok: false, statusCode: 404, data: null, errorCode: 'no_release' });
          return;
        }
        if (statusCode === 403 || statusCode === 429) {
          finish({ ok: false, statusCode, data: null, errorCode: 'rate_limited' });
          return;
        }
        if (statusCode < 200 || statusCode >= 300) {
          finish({ ok: false, statusCode, data: null, errorCode: 'http_error' });
          return;
        }

        try {
          let rawText;
          if (typeof res.text === 'function') {
            rawText = await res.text();
          } else if (typeof res.json === 'function') {
            const parsedObj = await res.json();
            finish({ ok: true, statusCode, data: parsedObj, errorCode: null });
            return;
          } else {
            finish({ ok: false, statusCode, data: null, errorCode: 'invalid_json' });
            return;
          }
          if (settled) return;
          if (typeof rawText === 'string' && Buffer.byteLength(rawText, 'utf8') > MAX_RESPONSE_BYTES) {
            finish({ ok: false, statusCode, data: null, errorCode: 'response_too_large' });
            return;
          }
          const parsed = JSON.parse(rawText);
          finish({ ok: true, statusCode, data: parsed, errorCode: null });
        } catch (_err) {
          finish({
            ok: false,
            statusCode,
            data: null,
            errorCode: timedOut ? 'timeout' : 'invalid_json',
          });
        }
      })
      .catch((err) => {
        const isAbort = Boolean(timedOut || (err && err.name === 'AbortError'));
        finish({
          ok: false,
          statusCode: 0,
          data: null,
          errorCode: isAbort ? 'timeout' : 'network_error',
        });
      });
  });
}

function fetchTextViaNodeHttp(urlStr, options = {}) {
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.round(options.timeoutMs)
      : SOURCE_TIMEOUT_MS;
  const userAgent =
    typeof options.userAgent === 'string' && options.userAgent.length > 0
      ? options.userAgent
      : `baby-plum-pet/1.0.0`;
  const redirectsLeft = Number.isInteger(options.redirectsLeft) ? options.redirectsLeft : MAX_REDIRECTS;
  const extSignal = options.signal || null;
  const startedAt = typeof options.now === 'function' ? options.now() : Date.now();

  return new Promise((resolve) => {
    const elapsed = () => Math.max(0, (typeof options.now === 'function' ? options.now() : Date.now()) - startedAt);
    if (extSignal && extSignal.aborted) {
      resolve({ ok: false, statusCode: 0, text: null, errorCode: 'aborted', elapsedMs: elapsed() });
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(urlStr);
    } catch (_err) {
      resolve({ ok: false, statusCode: 0, text: null, errorCode: 'invalid_url', elapsedMs: elapsed() });
      return;
    }

    const transport = parsedUrl.protocol === 'http:' ? http : parsedUrl.protocol === 'https:' ? https : null;
    if (!transport) {
      resolve({ ok: false, statusCode: 0, text: null, errorCode: 'invalid_url', elapsedMs: elapsed() });
      return;
    }

    let settled = false;
    let timer = null;
    let onExtAbort = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (extSignal && onExtAbort) {
        try {
          extSignal.removeEventListener('abort', onExtAbort);
        } catch (_err) {}
      }
      resolve(Object.assign({ elapsedMs: elapsed() }, result));
    };

    const req = transport.request(
      parsedUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent': userAgent,
          Accept: 'text/yaml, text/plain, */*',
        },
      },
      (res) => {
        const statusCode = Number(res.statusCode) || 0;
        const location = res.headers && typeof res.headers.location === 'string' ? res.headers.location : '';

        if (
          (statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308) &&
          location &&
          redirectsLeft > 0
        ) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(location, parsedUrl).href;
          } catch (_err) {
            finish({ ok: false, statusCode, text: null, errorCode: 'invalid_redirect' });
            return;
          }
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (extSignal && onExtAbort) {
            try {
              extSignal.removeEventListener('abort', onExtAbort);
            } catch (_err) {}
          }
          settled = true;
          fetchTextViaNodeHttp(nextUrl, {
            timeoutMs: Math.max(100, timeoutMs - elapsed()),
            userAgent,
            redirectsLeft: redirectsLeft - 1,
            signal: extSignal,
            now: options.now,
          }).then((nested) => {
            resolve(Object.assign({}, nested, { elapsedMs: elapsed() }));
          });
          return;
        }

        const chunks = [];
        let totalBytes = 0;

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            res.destroy();
            finish({ ok: false, statusCode, text: null, errorCode: 'response_too_large' });
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (settled) return;
          if (statusCode === 404) {
            finish({ ok: false, statusCode: 404, text: null, errorCode: 'no_release' });
            return;
          }
          if (statusCode === 403 || statusCode === 429) {
            finish({ ok: false, statusCode, text: null, errorCode: 'rate_limited' });
            return;
          }
          if (statusCode < 200 || statusCode >= 300) {
            finish({ ok: false, statusCode, text: null, errorCode: 'http_error' });
            return;
          }
          finish({ ok: true, statusCode, text: Buffer.concat(chunks).toString('utf8'), errorCode: null });
        });

        res.on('error', () => {
          finish({ ok: false, statusCode, text: null, errorCode: 'network_error' });
        });
      }
    );

    req.on('error', () => {
      finish({ ok: false, statusCode: 0, text: null, errorCode: 'network_error' });
    });

    if (extSignal) {
      onExtAbort = () => {
        try {
          req.destroy();
        } catch (_err) {}
        finish({ ok: false, statusCode: 0, text: null, errorCode: 'aborted' });
      };
      extSignal.addEventListener('abort', onExtAbort, { once: true });
    }

    timer = setTimeout(() => {
      try {
        req.destroy();
      } catch (_err) {}
      finish({ ok: false, statusCode: 0, text: null, errorCode: 'timeout' });
    }, timeoutMs);

    req.end();
  });
}

/**
 * 执行带独立超时的只读文本请求（优先 electron.net.fetch 继承系统代理，支持外部取消信号）。
 * @param {string} urlStr
 * @param {{ timeoutMs?: number, userAgent?: string, fetchImpl?: Function, net?: { fetch?: Function } | null, signal?: AbortSignal, now?: Function }} [options]
 * @returns {Promise<{ ok: boolean, statusCode: number, text: string | null, errorCode: string | null, elapsedMs: number }>}
 */
function fetchTextWithTimeout(urlStr, options = {}) {
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.round(options.timeoutMs)
      : SOURCE_TIMEOUT_MS;
  const userAgent =
    typeof options.userAgent === 'string' && options.userAgent.length > 0
      ? options.userAgent
      : `baby-plum-pet/1.0.0`;
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const startedAt = nowFn();
  const extSignal = options.signal || null;

  let parsedUrl;
  try {
    parsedUrl = new URL(urlStr);
  } catch (_err) {
    return Promise.resolve({ ok: false, statusCode: 0, text: null, errorCode: 'invalid_url', elapsedMs: 0 });
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return Promise.resolve({ ok: false, statusCode: 0, text: null, errorCode: 'invalid_url', elapsedMs: 0 });
  }

  const { fetchFn } = resolveDefaultFetchImpl(options);
  if (!fetchFn) {
    return fetchTextViaNodeHttp(parsedUrl.href, { timeoutMs, userAgent, signal: extSignal, now: nowFn });
  }

  return new Promise((resolve) => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let settled = false;
    let timedOut = false;
    let abortedExternally = false;
    let timer = null;
    let onExtAbort = null;

    const elapsed = () => Math.max(0, nowFn() - startedAt);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (extSignal && onExtAbort) {
        try {
          extSignal.removeEventListener('abort', onExtAbort);
        } catch (_err) {}
      }
      resolve(Object.assign({ elapsedMs: elapsed() }, result));
    };

    if (extSignal && extSignal.aborted) {
      finish({ ok: false, statusCode: 0, text: null, errorCode: 'aborted' });
      return;
    }

    if (extSignal && controller) {
      onExtAbort = () => {
        abortedExternally = true;
        try {
          controller.abort();
        } catch (_err) {}
        finish({ ok: false, statusCode: 0, text: null, errorCode: 'aborted' });
      };
      extSignal.addEventListener('abort', onExtAbort, { once: true });
    }

    timer = setTimeout(() => {
      timedOut = true;
      if (controller) {
        try {
          controller.abort();
        } catch (_err) {}
      }
      finish({ ok: false, statusCode: 0, text: null, errorCode: 'timeout' });
    }, timeoutMs);

    const requestInit = {
      method: 'GET',
      headers: {
        'User-Agent': userAgent,
        Accept: 'text/yaml, text/plain, */*',
      },
      redirect: 'follow',
    };
    if (controller) {
      requestInit.signal = controller.signal;
    }

    Promise.resolve()
      .then(() => fetchFn(parsedUrl.href, requestInit))
      .then(async (res) => {
        if (settled) return;
        if (!res || typeof res !== 'object') {
          finish({ ok: false, statusCode: 0, text: null, errorCode: 'network_error' });
          return;
        }
        const statusCode = Number(res.status) || 0;
        if (statusCode === 404) {
          finish({ ok: false, statusCode: 404, text: null, errorCode: 'no_release' });
          return;
        }
        if (statusCode === 403 || statusCode === 429) {
          finish({ ok: false, statusCode, text: null, errorCode: 'rate_limited' });
          return;
        }
        if (statusCode < 200 || statusCode >= 300) {
          finish({ ok: false, statusCode, text: null, errorCode: 'http_error' });
          return;
        }

        try {
          let rawText = '';
          if (typeof res.text === 'function') {
            rawText = await res.text();
          } else {
            finish({ ok: false, statusCode, text: null, errorCode: 'invalid_yml' });
            return;
          }
          if (settled) return;
          if (typeof rawText !== 'string' || Buffer.byteLength(rawText, 'utf8') > MAX_RESPONSE_BYTES) {
            finish({ ok: false, statusCode, text: null, errorCode: 'response_too_large' });
            return;
          }
          finish({ ok: true, statusCode, text: rawText, errorCode: null });
        } catch (_err) {
          finish({
            ok: false,
            statusCode,
            text: null,
            errorCode: timedOut ? 'timeout' : abortedExternally ? 'aborted' : 'network_error',
          });
        }
      })
      .catch((err) => {
        const isAbort = Boolean(timedOut || abortedExternally || (err && err.name === 'AbortError'));
        finish({
          ok: false,
          statusCode: 0,
          text: null,
          errorCode: timedOut ? 'timeout' : abortedExternally ? 'aborted' : isAbort ? 'timeout' : 'network_error',
        });
      });
  });
}

/**
 * 基于防篡改校验 + 最高 SemVer 优先 + 响应耗时升序，从多路竞速结果中选出合法排序队列。
 * @param {Array<{ ok: boolean, source: { id: string, label: string, trusted: boolean, feedUrl: string }, parsed?: { version: string, path: string, url: string, sha512: string } | null, statusCode: number, errorCode: string | null, elapsedMs: number, order?: number }>} outcomes
 */
function selectRankedUpdateCandidates(outcomes = []) {
  const list = Array.isArray(outcomes) ? outcomes : [];
  const valid = list.filter((item) => item && item.ok && item.parsed && item.source);

  if (valid.length === 0) {
    const httpResponded = list.filter((item) => item && Number(item.statusCode) > 0);
    const trusted404 = list.some(
      (item) => item && item.source && item.source.trusted && (item.statusCode === 404 || item.errorCode === 'no_release')
    );
    const allHttp404 =
      httpResponded.length > 0 &&
      httpResponded.every((item) => item.statusCode === 404 || item.errorCode === 'no_release');

    if (allHttp404 || trusted404) {
      return {
        kind: 'no_release',
        latestVersion: null,
        sha512: null,
        rankedFeedUrls: [],
        rankedSources: [],
        rejectedTamperedIds: [],
        errorCode: null,
      };
    }

    const nonAborted = list.filter((item) => item && item.errorCode !== 'aborted');
    const allTimeout =
      nonAborted.length > 0 && nonAborted.every((item) => item.errorCode === 'timeout');
    const anyRateLimited = nonAborted.some((item) => item.errorCode === 'rate_limited');
    const anyHttpError = nonAborted.some((item) => item.errorCode === 'http_error' || item.errorCode === 'invalid_yml');
    const errorCode = allTimeout
      ? 'timeout'
      : anyRateLimited
      ? 'rate_limited'
      : anyHttpError
      ? 'http_error'
      : 'network_error';

    return {
      kind: 'error',
      latestVersion: null,
      sha512: null,
      rankedFeedUrls: [],
      rankedSources: [],
      rejectedTamperedIds: [],
      errorCode,
    };
  }

  // 1. 可信源防篡改锚点：只要任一 trusted: true 源成功返回，即以其最高版本与 sha512 为权威基准
  const trustedValid = valid.filter((item) => Boolean(item.source.trusted));
  let trustedAnchor = null;
  if (trustedValid.length > 0) {
    const sortedTrusted = trustedValid.slice().sort((a, b) => {
      const cmp = compareSemver(b.parsed.version, a.parsed.version);
      if (cmp !== null && cmp !== 0) return cmp;
      return (a.elapsedMs || 0) - (b.elapsedMs || 0);
    });
    trustedAnchor = sortedTrusted[0];
  }

  const rejectedTamperedIds = [];
  const safeValid = [];
  for (let i = 0; i < valid.length; i += 1) {
    const item = valid[i];
    if (trustedAnchor && !item.source.trusted) {
      const cmpToTrusted = compareSemver(item.parsed.version, trustedAnchor.parsed.version);
      if (cmpToTrusted === 0 && item.parsed.sha512 !== trustedAnchor.parsed.sha512) {
        rejectedTamperedIds.push(item.source.id);
        continue;
      }
      if (cmpToTrusted !== null && cmpToTrusted > 0) {
        // 不可信镜像声称版本高于当前在线权威源，视为异常/伪造并剔除
        rejectedTamperedIds.push(item.source.id);
        continue;
      }
    }
    safeValid.push(item);
  }

  if (safeValid.length === 0) {
    return {
      kind: 'error',
      latestVersion: null,
      sha512: null,
      rankedFeedUrls: [],
      rankedSources: [],
      rejectedTamperedIds,
      errorCode: 'tampered_mirror',
    };
  }

  // 2. 防“快但旧”选优：先取最高 SemVer 版本
  let highestVersion = safeValid[0].parsed.version;
  for (let i = 1; i < safeValid.length; i += 1) {
    const cmp = compareSemver(safeValid[i].parsed.version, highestVersion);
    if (cmp !== null && cmp > 0) {
      highestVersion = safeValid[i].parsed.version;
    }
  }

  // 3. 过滤出最高版本候选，并按响应耗时从快到慢排序（耗时相同可信源优先）
  const highestCandidates = safeValid
    .filter((item) => compareSemver(item.parsed.version, highestVersion) === 0)
    .sort((a, b) => {
      const ea = Number.isFinite(a.elapsedMs) ? a.elapsedMs : Number.MAX_SAFE_INTEGER;
      const eb = Number.isFinite(b.elapsedMs) ? b.elapsedMs : Number.MAX_SAFE_INTEGER;
      if (ea !== eb) return ea - eb;
      if (Boolean(a.source.trusted) !== Boolean(b.source.trusted)) {
        return a.source.trusted ? -1 : 1;
      }
      return (a.order || 0) - (b.order || 0);
    });

  const winningSha512 = trustedAnchor && compareSemver(trustedAnchor.parsed.version, highestVersion) === 0
    ? trustedAnchor.parsed.sha512
    : highestCandidates[0].parsed.sha512;

  return {
    kind: 'ok',
    latestVersion: highestVersion,
    sha512: winningSha512,
    rankedFeedUrls: highestCandidates.map((item) => item.source.feedUrl),
    rankedSources: highestCandidates.map((item) => ({
      id: item.source.id,
      label: item.source.label,
      trusted: Boolean(item.source.trusted),
      feedUrl: item.source.feedUrl,
      elapsedMs: item.elapsedMs,
      sha512: item.parsed.sha512,
    })),
    rejectedTamperedIds,
    errorCode: null,
  };
}

/**
 * 四路并发竞速请求 <feedUrl>latest.yml（每路独立超时 + 首个合法响应后等待最多 graceWindowMs 宽限窗）。
 * @param {Array<{ id: string, label: string, trusted: boolean, feedUrl: string }>} sources
 * @param {{
 *   timeoutMs?: number,
 *   graceWindowMs?: number,
 *   userAgent?: string,
 *   fetchImpl?: Function,
 *   fetchText?: Function,
 *   net?: { fetch?: Function } | null,
 *   now?: Function,
 * }} [options]
 */
function raceUpdateSources(sources, options = {}) {
  const list = Array.isArray(sources) ? sources : [];
  if (list.length === 0) {
    return Promise.resolve({
      outcomes: [],
      selection: selectRankedUpdateCandidates([]),
    });
  }

  const opts = options && typeof options === 'object' ? options : {};
  const timeoutMs =
    Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? Math.round(opts.timeoutMs) : SOURCE_TIMEOUT_MS;
  const graceWindowMs =
    Number.isFinite(opts.graceWindowMs) && opts.graceWindowMs >= 0
      ? Math.round(opts.graceWindowMs)
      : RACE_GRACE_WINDOW_MS;
  const fetchTextFn = typeof opts.fetchText === 'function' ? opts.fetchText : fetchTextWithTimeout;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();

  return new Promise((resolve) => {
    const raceAbortController = typeof AbortController === 'function' ? new AbortController() : null;
    const outcomes = [];
    let settledCount = 0;
    let firstValidSeen = false;
    let graceTimer = null;
    let finished = false;

    const finalize = () => {
      if (finished) return;
      finished = true;
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (raceAbortController) {
        try {
          raceAbortController.abort();
        } catch (_err) {}
      }
      resolve({
        outcomes: outcomes.slice(),
        selection: selectRankedUpdateCandidates(outcomes),
      });
    };

    for (let i = 0; i < list.length; i += 1) {
      const source = list[i];
      const ymlUrl = `${source.feedUrl}latest.yml`;
      const startedAt = nowFn();

      Promise.resolve()
        .then(() =>
          fetchTextFn(ymlUrl, {
            timeoutMs,
            userAgent: opts.userAgent,
            fetchImpl: opts.fetchImpl,
            net: opts.net,
            signal: raceAbortController ? raceAbortController.signal : undefined,
            now: nowFn,
          })
        )
        .then((res) => {
          if (finished) return;
          const elapsedMs =
            res && Number.isFinite(res.elapsedMs) ? res.elapsedMs : Math.max(0, nowFn() - startedAt);
          if (res && res.ok && typeof res.text === 'string') {
            const parsed = parseLatestYml(res.text);
            if (parsed) {
              outcomes.push({
                ok: true,
                source,
                parsed,
                statusCode: res.statusCode || 200,
                errorCode: null,
                elapsedMs,
                order: i,
              });
              if (!firstValidSeen) {
                firstValidSeen = true;
                if (settledCount + 1 < list.length) {
                  if (graceWindowMs === 0) {
                    finalize();
                    return;
                  }
                  graceTimer = setTimeout(() => {
                    graceTimer = null;
                    finalize();
                  }, graceWindowMs);
                  if (graceTimer && typeof graceTimer.unref === 'function') {
                    graceTimer.unref();
                  }
                }
              }
            } else {
              outcomes.push({
                ok: false,
                source,
                parsed: null,
                statusCode: res.statusCode || 200,
                errorCode: 'invalid_yml',
                elapsedMs,
                order: i,
              });
            }
          } else {
            outcomes.push({
              ok: false,
              source,
              parsed: null,
              statusCode: res && Number.isFinite(res.statusCode) ? res.statusCode : 0,
              errorCode: res && typeof res.errorCode === 'string' ? res.errorCode : 'network_error',
              elapsedMs,
              order: i,
            });
          }
        })
        .catch(() => {
          if (finished) return;
          outcomes.push({
            ok: false,
            source,
            parsed: null,
            statusCode: 0,
            errorCode: 'network_error',
            elapsedMs: Math.max(0, nowFn() - startedAt),
            order: i,
          });
        })
        .finally(() => {
          settledCount += 1;
          if (!finished && settledCount >= list.length) {
            finalize();
          }
        });
    }
  });
}

function clampPercent(val) {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val)));
}

class UpdateService {
  /**
   * @param {{
   *   currentVersion?: string,
   *   app?: { isPackaged?: boolean } | null,
   *   net?: { fetch?: Function } | null,
   *   shell?: { openExternal?: Function } | null,
   *   resourcesPath?: string | null,
   *   env?: object,
   *   fs?: typeof fs,
   *   timeoutMs?: number,
   *   sourceTimeoutMs?: number,
   *   graceWindowMs?: number,
   *   downloadStallTimeoutMs?: number,
   *   startupDelayMs?: number,
   *   progressThrottleMs?: number,
   *   autoInstallDelayMs?: number,
   *   onBeforeQuitAndInstall?: Function | null,
   *   updateSources?: Array<object>,
   *   sourcesPath?: string,
   *   fetchImpl?: Function,
   *   fetchJson?: Function,
   *   fetchText?: Function,
   *   autoUpdater?: object | null,
   *   loadAutoUpdater?: Function,
   *   now?: Function,
   *   logger?: { warn?: Function },
   * }} [options]
   */
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const parsedCurrent = parseSemver(typeof opts.currentVersion === 'string' ? opts.currentVersion : '1.0.0');
    this._currentVersion = parsedCurrent ? parsedCurrent.normalized : '1.0.0';
    this._app = opts.app || null;
    this._net = opts.net || null;
    this._shell = opts.shell || null;
    this._resourcesPath =
      'resourcesPath' in opts
        ? opts.resourcesPath
        : typeof process.resourcesPath === 'string'
        ? process.resourcesPath
        : null;
    this._env = opts.env || process.env;
    this._fs = opts.fs || fs;
    this._timeoutMs =
      Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? Math.round(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
    this._sourceTimeoutMs =
      Number.isFinite(opts.sourceTimeoutMs) && opts.sourceTimeoutMs > 0
        ? Math.round(opts.sourceTimeoutMs)
        : Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? Math.round(opts.timeoutMs)
        : SOURCE_TIMEOUT_MS;
    this._graceWindowMs =
      Number.isFinite(opts.graceWindowMs) && opts.graceWindowMs >= 0
        ? Math.round(opts.graceWindowMs)
        : RACE_GRACE_WINDOW_MS;
    this._downloadStallTimeoutMs =
      Number.isFinite(opts.downloadStallTimeoutMs) && opts.downloadStallTimeoutMs > 0
        ? Math.round(opts.downloadStallTimeoutMs)
        : DOWNLOAD_STALL_TIMEOUT_MS;
    this._startupDelayMs =
      Number.isFinite(opts.startupDelayMs) && opts.startupDelayMs >= 0
        ? Math.round(opts.startupDelayMs)
        : STARTUP_CHECK_DELAY_MS;
    this._progressThrottleMs =
      Number.isFinite(opts.progressThrottleMs) && opts.progressThrottleMs >= 0
        ? Math.round(opts.progressThrottleMs)
        : PROGRESS_THROTTLE_MS;
    this._autoInstallDelayMs =
      Number.isFinite(opts.autoInstallDelayMs) && opts.autoInstallDelayMs >= 0
        ? Math.round(opts.autoInstallDelayMs)
        : AUTO_INSTALL_DELAY_MS;
    this._onBeforeQuitAndInstall =
      typeof opts.onBeforeQuitAndInstall === 'function' ? opts.onBeforeQuitAndInstall : null;
    this._explicitUpdateSources = Array.isArray(opts.updateSources) ? opts.updateSources : null;
    this._sourcesPath = typeof opts.sourcesPath === 'string' ? opts.sourcesPath : null;
    this._fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : null;
    this._hasInjectedFetchJson = typeof opts.fetchJson === 'function';
    this._fetchJson = typeof opts.fetchJson === 'function' ? opts.fetchJson : fetchJsonWithTimeout;
    this._fetchText = typeof opts.fetchText === 'function' ? opts.fetchText : fetchTextWithTimeout;
    this._now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this._logger = opts.logger || console;
    this._injectedAutoUpdater = 'autoUpdater' in opts ? opts.autoUpdater : undefined;
    this._loadAutoUpdater = typeof opts.loadAutoUpdater === 'function' ? opts.loadAutoUpdater : null;

    const initialCanAutoInstall = detectCanAutoInstall({
      app: this._app,
      resourcesPath: this._resourcesPath,
      fs: this._fs,
    });

    this._state = {
      status: 'idle',
      currentVersion: this._currentVersion,
      latestVersion: null,
      hasUpdate: false,
      percent: 0,
      releaseUrl: DEFAULT_RELEASE_URL,
      canAutoInstall: initialCanAutoInstall,
      rankedFeedUrls: [],
      errorCode: null,
    };

    this._listeners = new Set();
    this._inFlightCheck = null;
    this._startupTimer = null;
    this._autoInstallTimer = null;
    this._downloadStallTimer = null;
    this._activeStallReject = null;
    this._failoverInProgress = false;
    this._disposed = false;
    this._autoUpdater = null;
    this._autoUpdaterBound = false;
    this._autoUpdaterChecked = false;
    this._autoUpdaterHandlers = null;
    this._lastProgressEmitAt = 0;

    if (this._state.canAutoInstall) {
      this._initAutoUpdater();
    }
  }

  getState() {
    return Object.assign({}, this._state, {
      rankedFeedUrls: Array.isArray(this._state.rankedFeedUrls) ? this._state.rankedFeedUrls.slice() : [],
    });
  }

  onStateChange(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('UpdateService.onStateChange listener must be a function');
    }
    this._listeners.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this._listeners.delete(listener);
    };
  }

  _setState(patch) {
    const prev = this._state;
    const next = Object.assign({}, prev, patch);
    if (Array.isArray(next.rankedFeedUrls)) {
      next.rankedFeedUrls = next.rankedFeedUrls.slice();
    } else {
      next.rankedFeedUrls = [];
    }
    const prevFeeds = Array.isArray(prev.rankedFeedUrls) ? prev.rankedFeedUrls : [];
    const feedsChanged =
      prevFeeds.length !== next.rankedFeedUrls.length ||
      prevFeeds.some((u, idx) => u !== next.rankedFeedUrls[idx]);

    const changed =
      prev.status !== next.status ||
      prev.currentVersion !== next.currentVersion ||
      prev.latestVersion !== next.latestVersion ||
      prev.hasUpdate !== next.hasUpdate ||
      prev.percent !== next.percent ||
      prev.releaseUrl !== next.releaseUrl ||
      prev.canAutoInstall !== next.canAutoInstall ||
      prev.errorCode !== next.errorCode ||
      feedsChanged;

    this._state = next;
    if (changed) {
      const snapshot = this.getState();
      for (const fn of [...this._listeners]) {
        try {
          fn(snapshot);
        } catch (_err) {
          /* 单个监听异常隔离 */
        }
      }
    }
    return this.getState();
  }

  _resolveAutoUpdaterInstance() {
    if (this._autoUpdater) return this._autoUpdater;
    if (this._injectedAutoUpdater !== undefined) {
      this._autoUpdater = this._injectedAutoUpdater;
      return this._autoUpdater;
    }
    try {
      if (this._loadAutoUpdater) {
        this._autoUpdater = this._loadAutoUpdater();
      } else {
        const mod = require('electron-updater');
        this._autoUpdater = mod && mod.autoUpdater ? mod.autoUpdater : null;
      }
    } catch (_error) {
      this._autoUpdater = null;
    }
    return this._autoUpdater;
  }

  _initAutoUpdater() {
    if (this._autoUpdaterBound) return true;
    const updater = this._resolveAutoUpdaterInstance();
    if (!updater) {
      this._state.canAutoInstall = false;
      return false;
    }

    try {
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = true;
    } catch (_error) {
      this._state.canAutoInstall = false;
      return false;
    }

    const onUpdateAvailable = (info) => {
      if (this._disposed) return;
      this._autoUpdaterChecked = true;
      const parsed = info && typeof info.version === 'string' ? parseSemver(info.version) : null;
      const nextLatest = parsed ? parsed.normalized : this._state.latestVersion;
      if (this._state.status === 'downloading' || this._state.status === 'downloaded') {
        if (nextLatest && !this._state.latestVersion) {
          this._setState({ latestVersion: nextLatest, hasUpdate: true });
        }
        return;
      }
      this._setState({
        status: 'available',
        latestVersion: nextLatest,
        hasUpdate: true,
        errorCode: null,
      });
    };

    const onDownloadProgress = (progressObj) => {
      if (this._disposed) return;
      this._touchDownloadStallWatchdog();
      const pct = clampPercent(progressObj && typeof progressObj.percent === 'number' ? progressObj.percent : 0);
      const nowMs = this._now();
      const shouldEmit =
        this._state.status !== 'downloading' ||
        pct >= 100 ||
        (pct !== this._state.percent && nowMs - this._lastProgressEmitAt >= this._progressThrottleMs);
      if (!shouldEmit) return;
      this._lastProgressEmitAt = nowMs;
      this._setState({
        status: 'downloading',
        hasUpdate: true,
        percent: pct,
        errorCode: null,
      });
    };

    const onUpdateDownloaded = (info) => {
      if (this._disposed) return;
      this._clearDownloadStallWatchdog();
      const parsed = info && typeof info.version === 'string' ? parseSemver(info.version) : null;
      this._setState({
        status: 'downloaded',
        latestVersion: parsed ? parsed.normalized : this._state.latestVersion,
        hasUpdate: true,
        percent: 100,
        errorCode: null,
      });
      if (this._state.canAutoInstall) {
        this._scheduleAutoQuitAndInstall();
      }
    };

    const onError = (err) => {
      if (this._disposed) return;
      if (this._failoverInProgress) {
        if (this._logger && typeof this._logger.warn === 'function') {
          this._logger.warn('[updater] 当前镜像源下载异常，将尝试切换备用源:', err && err.message ? err.message : err);
        }
        return;
      }
      if (this._logger && typeof this._logger.warn === 'function') {
        this._logger.warn('[updater] electron-updater 异常，已自动降级为打开 Release 页:', err && err.message ? err.message : err);
      }
      this._setState({
        status: 'error',
        canAutoInstall: false,
        percent: 0,
        errorCode: 'auto_updater_error',
      });
    };

    if (typeof updater.on === 'function') {
      updater.on('update-available', onUpdateAvailable);
      updater.on('download-progress', onDownloadProgress);
      updater.on('update-downloaded', onUpdateDownloaded);
      updater.on('error', onError);
    }

    this._autoUpdaterHandlers = {
      onUpdateAvailable,
      onDownloadProgress,
      onUpdateDownloaded,
      onError,
    };
    this._autoUpdaterBound = true;
    return true;
  }

  _shouldUseSingleApiMode() {
    if (hasExplicitUpdateApiUrl(this._env)) {
      return true;
    }
    const hasExplicitSources =
      Boolean(this._explicitUpdateSources) ||
      Boolean(
        this._env &&
          typeof this._env.BABY_PLUM_UPDATE_SOURCES_JSON === 'string' &&
          this._env.BABY_PLUM_UPDATE_SOURCES_JSON.trim().length > 0
      );
    if (!hasExplicitSources && this._hasInjectedFetchJson) {
      return true;
    }
    return false;
  }

  /**
   * 检查更新：
   *   - 显式设置 BABY_PLUM_UPDATE_API_URL（或旧单测显式注入 fetchJson）时保持单接口 JSON 检查；
   *   - 常规运行与多源覆盖时走四路 latest.yml 并发竞速 + 500ms 宽限窗 + 可信源防篡改。
   * @param {{ silent?: boolean }} [options]
   * @returns {Promise<object>}
   */
  async checkForUpdates(options = {}) {
    if (this._disposed) return this.getState();
    const silent = Boolean(options && options.silent);

    if (this._state.status === 'downloading' || this._state.status === 'downloaded') {
      return this.getState();
    }
    if (this._inFlightCheck) {
      return this._inFlightCheck;
    }

    const prevState = this.getState();
    const run = async () => {
      this._setState({
        status: 'checking',
        errorCode: null,
      });

      const userAgent = `baby-plum-pet/${this._currentVersion}`;

      if (!this._shouldUseSingleApiMode()) {
        const sources = loadUpdateSources({
          updateSources: this._explicitUpdateSources,
          env: this._env,
          sourcesPath: this._sourcesPath,
          fs: this._fs,
          logger: this._logger,
        });

        let raceResult;
        try {
          raceResult = await raceUpdateSources(sources, {
            timeoutMs: this._sourceTimeoutMs,
            graceWindowMs: this._graceWindowMs,
            userAgent,
            fetchImpl: this._fetchImpl,
            fetchText: this._fetchText,
            net: this._net,
            now: this._now,
          });
        } catch (_err) {
          raceResult = {
            outcomes: [],
            selection: { kind: 'error', errorCode: 'network_error', rankedFeedUrls: [], rejectedTamperedIds: [] },
          };
        }

        if (this._disposed) return this.getState();

        const selection = raceResult && raceResult.selection ? raceResult.selection : { kind: 'error', errorCode: 'network_error' };
        if (selection.rejectedTamperedIds && selection.rejectedTamperedIds.length > 0) {
          if (this._logger && typeof this._logger.warn === 'function') {
            this._logger.warn(
              `[updater] 已剔除 sha512 不一致的可疑镜像源: ${selection.rejectedTamperedIds.join(', ')}`
            );
          }
        }

        if (selection.kind === 'no_release') {
          return this._setState({
            status: 'up-to-date',
            latestVersion: null,
            hasUpdate: false,
            percent: 0,
            releaseUrl: DEFAULT_RELEASE_URL,
            rankedFeedUrls: [],
            errorCode: null,
          });
        }

        if (selection.kind !== 'ok' || !selection.latestVersion) {
          const errorCode = typeof selection.errorCode === 'string' ? selection.errorCode : 'network_error';
          if (silent) {
            return this._setState({
              status: prevState.hasUpdate ? prevState.status : 'idle',
              latestVersion: prevState.latestVersion,
              hasUpdate: prevState.hasUpdate,
              percent: prevState.percent,
              releaseUrl: prevState.releaseUrl,
              rankedFeedUrls: prevState.rankedFeedUrls,
              errorCode,
            });
          }
          return this._setState({
            status: 'error',
            latestVersion: prevState.latestVersion,
            hasUpdate: prevState.hasUpdate,
            percent: 0,
            releaseUrl: prevState.releaseUrl,
            rankedFeedUrls: prevState.rankedFeedUrls,
            errorCode,
          });
        }

        const cmp = compareSemver(selection.latestVersion, this._currentVersion);
        if (cmp !== null && cmp > 0) {
          const safeReleaseUrl = sanitizeReleaseUrl(
            `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/tag/v${selection.latestVersion}`
          );
          return this._setState({
            status: 'available',
            latestVersion: selection.latestVersion,
            hasUpdate: true,
            percent: 0,
            releaseUrl: safeReleaseUrl,
            rankedFeedUrls: Array.isArray(selection.rankedFeedUrls) ? selection.rankedFeedUrls : [],
            errorCode: null,
          });
        }

        return this._setState({
          status: 'up-to-date',
          latestVersion: selection.latestVersion,
          hasUpdate: false,
          percent: 0,
          releaseUrl: DEFAULT_RELEASE_URL,
          rankedFeedUrls: [],
          errorCode: null,
        });
      }

      const apiUrl = resolveUpdateApiUrl(this._env);

      let res;
      try {
        res = await this._fetchJson(apiUrl, {
          timeoutMs: this._timeoutMs,
          userAgent,
          fetchImpl: this._fetchImpl,
          net: this._net,
        });
      } catch (_err) {
        res = { ok: false, statusCode: 0, data: null, errorCode: 'network_error' };
      }

      if (this._disposed) return this.getState();

      if (!res || !res.ok) {
        const errorCode = res && typeof res.errorCode === 'string' ? res.errorCode : 'network_error';
        if (errorCode === 'no_release' || res.statusCode === 404) {
          return this._setState({
            status: 'up-to-date',
            latestVersion: null,
            hasUpdate: false,
            percent: 0,
            releaseUrl: DEFAULT_RELEASE_URL,
            errorCode: null,
          });
        }
        if (silent) {
          return this._setState({
            status: prevState.hasUpdate ? prevState.status : 'idle',
            latestVersion: prevState.latestVersion,
            hasUpdate: prevState.hasUpdate,
            percent: prevState.percent,
            releaseUrl: prevState.releaseUrl,
            errorCode,
          });
        }
        return this._setState({
          status: 'error',
          latestVersion: prevState.latestVersion,
          hasUpdate: prevState.hasUpdate,
          percent: 0,
          releaseUrl: prevState.releaseUrl,
          errorCode,
        });
      }

      const payload = res.data && typeof res.data === 'object' ? res.data : null;
      if (!payload) {
        return this._setState({
          status: silent ? (prevState.hasUpdate ? prevState.status : 'idle') : 'error',
          errorCode: 'invalid_json',
        });
      }

      // 忽略草稿与预发布版本
      if (payload.draft === true || payload.prerelease === true) {
        return this._setState({
          status: silent ? 'idle' : 'up-to-date',
          latestVersion: null,
          hasUpdate: false,
          percent: 0,
          releaseUrl: DEFAULT_RELEASE_URL,
          errorCode: null,
        });
      }

      const rawTag = typeof payload.tag_name === 'string' ? payload.tag_name : typeof payload.name === 'string' ? payload.name : '';
      const parsedLatest = parseSemver(rawTag);
      if (!parsedLatest) {
        return this._setState({
          status: silent ? (prevState.hasUpdate ? prevState.status : 'idle') : 'error',
          errorCode: 'invalid_release_tag',
        });
      }

      const cmp = compareSemver(parsedLatest.normalized, this._currentVersion);
      const safeReleaseUrl = sanitizeReleaseUrl(payload.html_url);

      if (cmp !== null && cmp > 0) {
        return this._setState({
          status: 'available',
          latestVersion: parsedLatest.normalized,
          hasUpdate: true,
          percent: 0,
          releaseUrl: safeReleaseUrl,
          errorCode: null,
        });
      }

      return this._setState({
        status: 'up-to-date',
        latestVersion: parsedLatest.normalized,
        hasUpdate: false,
        percent: 0,
        releaseUrl: DEFAULT_RELEASE_URL,
        errorCode: null,
      });
    };

    this._inFlightCheck = run().finally(() => {
      this._inFlightCheck = null;
    });
    return this._inFlightCheck;
  }

  _clearDownloadStallWatchdog() {
    if (this._downloadStallTimer !== null) {
      clearTimeout(this._downloadStallTimer);
      this._downloadStallTimer = null;
    }
    this._activeStallReject = null;
  }

  _touchDownloadStallWatchdog() {
    if (!this._activeStallReject) return;
    if (this._downloadStallTimer !== null) {
      clearTimeout(this._downloadStallTimer);
    }
    const rejectFn = this._activeStallReject;
    this._downloadStallTimer = setTimeout(() => {
      this._downloadStallTimer = null;
      rejectFn(new Error('download_stall_timeout'));
    }, this._downloadStallTimeoutMs);
    if (this._downloadStallTimer && typeof this._downloadStallTimer.unref === 'function') {
      this._downloadStallTimer.unref();
    }
  }

  async _runWithDownloadStallWatchdog(workFn) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (ok, val) => {
        if (settled) return;
        settled = true;
        this._clearDownloadStallWatchdog();
        if (ok) resolve(val);
        else reject(val);
      };
      this._activeStallReject = (err) => done(false, err);
      this._touchDownloadStallWatchdog();
      Promise.resolve()
        .then(() => workFn())
        .then(
          (val) => done(true, val),
          (err) => done(false, err)
        );
    });
  }

  _scheduleAutoQuitAndInstall() {
    this._cancelAutoQuitAndInstall();
    this._autoInstallTimer = setTimeout(() => {
      this._autoInstallTimer = null;
      if (this._disposed || this._state.status !== 'downloaded') return;
      this._executeQuitAndInstall();
    }, this._autoInstallDelayMs);
    if (this._autoInstallTimer && typeof this._autoInstallTimer.unref === 'function') {
      this._autoInstallTimer.unref();
    }
  }

  _cancelAutoQuitAndInstall() {
    if (this._autoInstallTimer !== null) {
      clearTimeout(this._autoInstallTimer);
      this._autoInstallTimer = null;
    }
  }

  _executeQuitAndInstall() {
    this._cancelAutoQuitAndInstall();
    const updater = this._autoUpdater || this._resolveAutoUpdaterInstance();
    if (!this._state.canAutoInstall || !updater || typeof updater.quitAndInstall !== 'function') {
      return { ok: false, action: 'unavailable', state: this.getState() };
    }
    if (this._onBeforeQuitAndInstall) {
      try {
        this._onBeforeQuitAndInstall();
      } catch (err) {
        if (this._logger && typeof this._logger.warn === 'function') {
          this._logger.warn('[updater] onBeforeQuitAndInstall 执行异常，继续静默安装重启:', err);
        }
      }
    }
    try {
      updater.quitAndInstall(true, true);
      return { ok: true, action: 'quit_and_install', state: this.getState() };
    } catch (err) {
      if (this._logger && typeof this._logger.warn === 'function') {
        this._logger.warn('[updater] quitAndInstall 失败，降级为打开 Release 页:', err);
      }
      this._setState({
        status: 'error',
        canAutoInstall: false,
        hasUpdate: true,
        errorCode: 'install_failed',
      });
      return { ok: false, action: 'install_failed', state: this.getState() };
    }
  }

  /**
   * 触发当前状态对应的主操作：
   *   - idle / up-to-date / error(无已知新版) -> 手动检查更新
   *   - available -> 自动下载（canAutoInstall=true）或安全打开 GitHub Release 页
   *   - downloaded -> 静默安装并自动重启 quitAndInstall(true, true)（异常降级打开 Release 页）
   *   - error(有已知新版) -> 降级安全打开 GitHub Release 页
   *   - checking / downloading -> 静默忽略防连点
   */
  async triggerUpdateAction() {
    if (this._disposed) {
      return { ok: false, action: 'disposed', state: this.getState() };
    }

    const cur = this.getState();

    if (cur.status === 'checking' || cur.status === 'downloading') {
      return { ok: true, action: 'noop', state: cur };
    }

    if (cur.status === 'idle' || cur.status === 'up-to-date' || (cur.status === 'error' && !cur.hasUpdate)) {
      const next = await this.checkForUpdates({ silent: false });
      return { ok: true, action: 'checked', state: next };
    }

    if (cur.status === 'downloaded') {
      if (cur.canAutoInstall && this._initAutoUpdater() && this._autoUpdater && typeof this._autoUpdater.quitAndInstall === 'function') {
        const res = this._executeQuitAndInstall();
        if (res.ok) return res;
      }
      return this._openReleaseUrlExternal();
    }

    if (cur.status === 'available') {
      if (cur.canAutoInstall && this._initAutoUpdater() && this._autoUpdater) {
        const updater = this._autoUpdater;
        const rankedFeeds = Array.isArray(cur.rankedFeedUrls) ? cur.rankedFeedUrls.filter(Boolean) : [];
        this._lastProgressEmitAt = 0;
        this._setState({
          status: 'downloading',
          hasUpdate: true,
          percent: 0,
          errorCode: null,
        });

        // 多源竞速队列：按速度顺序依次 setFeedURL({ provider: 'generic', url }) 尝试下载，断流/报错无缝切备胎
        if (rankedFeeds.length > 0 && typeof updater.setFeedURL === 'function') {
          this._failoverInProgress = true;
          let lastErr = null;
          try {
            for (let i = 0; i < rankedFeeds.length; i += 1) {
              if (this._disposed) {
                return { ok: false, action: 'disposed', state: this.getState() };
              }
              const candidateUrl = rankedFeeds[i];
              if (i > 0) {
                this._lastProgressEmitAt = 0;
                this._setState({
                  status: 'downloading',
                  hasUpdate: true,
                  percent: 0,
                  errorCode: null,
                });
              }
              try {
                updater.setFeedURL({ provider: 'generic', url: candidateUrl });
                await this._runWithDownloadStallWatchdog(async () => {
                  if (typeof updater.checkForUpdates === 'function') {
                    await updater.checkForUpdates();
                    this._autoUpdaterChecked = true;
                  }
                  if (typeof updater.downloadUpdate === 'function') {
                    await updater.downloadUpdate();
                  }
                });
                return { ok: true, action: 'downloading', feedUrl: candidateUrl, state: this.getState() };
              } catch (err) {
                lastErr = err;
                if (this._logger && typeof this._logger.warn === 'function') {
                  this._logger.warn(
                    `[updater] 下载源 ${candidateUrl} 失败（${i + 1}/${rankedFeeds.length}），${
                      i + 1 < rankedFeeds.length ? '自动切换下一备用源' : '已无更多备用源'
                    }:`,
                    err && err.message ? err.message : err
                  );
                }
              }
            }
          } finally {
            this._failoverInProgress = false;
            this._clearDownloadStallWatchdog();
          }

          if (this._logger && typeof this._logger.warn === 'function') {
            this._logger.warn(
              '[updater] 全部更新源均下载失败，已降级保留 Release 页:',
              lastErr && lastErr.message ? lastErr.message : lastErr
            );
          }
          const degraded = this._setState({
            status: 'error',
            canAutoInstall: false,
            percent: 0,
            hasUpdate: true,
            errorCode: 'download_failed',
          });
          return { ok: false, action: 'download_failed', state: degraded };
        }

        // 单源回退路径（未经过多源竞速时保持原有逻辑）
        try {
          if (!this._autoUpdaterChecked && typeof updater.checkForUpdates === 'function') {
            await updater.checkForUpdates();
            this._autoUpdaterChecked = true;
          }
          if (typeof updater.downloadUpdate === 'function') {
            await updater.downloadUpdate();
          }
          return { ok: true, action: 'downloading', state: this.getState() };
        } catch (err) {
          if (this._logger && typeof this._logger.warn === 'function') {
            this._logger.warn('[updater] 自动下载失败，已降级保留 Release 页:', err && err.message ? err.message : err);
          }
          const degraded = this._setState({
            status: 'error',
            canAutoInstall: false,
            percent: 0,
            hasUpdate: true,
            errorCode: 'download_failed',
          });
          return { ok: false, action: 'download_failed', state: degraded };
        }
      }

      return this._openReleaseUrlExternal();
    }

    if (cur.status === 'error' && cur.hasUpdate) {
      return this._openReleaseUrlExternal();
    }

    return { ok: true, action: 'noop', state: cur };
  }

  async _openReleaseUrlExternal() {
    const safeUrl = sanitizeReleaseUrl(this._state.releaseUrl);
    if (!isAllowedReleaseUrl(safeUrl)) {
      return { ok: false, action: 'blocked_url', state: this.getState() };
    }
    if (!this._shell || typeof this._shell.openExternal !== 'function') {
      return { ok: false, action: 'shell_unavailable', url: safeUrl, state: this.getState() };
    }
    try {
      await this._shell.openExternal(safeUrl);
      return { ok: true, action: 'open_external', url: safeUrl, state: this.getState() };
    } catch (err) {
      if (this._logger && typeof this._logger.warn === 'function') {
        this._logger.warn('[updater] 打开外部 Release 页失败:', err);
      }
      return { ok: false, action: 'open_external_failed', url: safeUrl, state: this.getState() };
    }
  }

  /**
   * 启动后非阻塞延迟静默检查（默认 4000ms，可通过环境变量控制测试时延或禁用）。
   */
  scheduleStartupCheck(delayOverrideMs = null) {
    if (this._disposed) return false;
    if (this._env && this._env.BABY_PLUM_DISABLE_STARTUP_UPDATE_CHECK === '1') {
      return false;
    }
    this.cancelStartupCheck();

    let delayMs = this._startupDelayMs;
    if (Number.isFinite(delayOverrideMs) && delayOverrideMs >= 0) {
      delayMs = Math.round(delayOverrideMs);
    } else if (this._env && typeof this._env.BABY_PLUM_UPDATE_STARTUP_DELAY_MS === 'string') {
      const parsed = Number(this._env.BABY_PLUM_UPDATE_STARTUP_DELAY_MS.trim());
      if (Number.isFinite(parsed) && parsed >= 0) {
        delayMs = Math.round(parsed);
      }
    }

    this._startupTimer = setTimeout(() => {
      this._startupTimer = null;
      if (this._disposed) return;
      this.checkForUpdates({ silent: true }).catch(() => {});
    }, delayMs);
    if (this._startupTimer && typeof this._startupTimer.unref === 'function') {
      this._startupTimer.unref();
    }
    return true;
  }

  cancelStartupCheck() {
    if (this._startupTimer !== null) {
      clearTimeout(this._startupTimer);
      this._startupTimer = null;
    }
  }

  dispose() {
    this._disposed = true;
    this.cancelStartupCheck();
    this._cancelAutoQuitAndInstall();
    this._clearDownloadStallWatchdog();
    this._failoverInProgress = false;
    if (this._autoUpdater && this._autoUpdaterHandlers && typeof this._autoUpdater.removeListener === 'function') {
      try {
        this._autoUpdater.removeListener('update-available', this._autoUpdaterHandlers.onUpdateAvailable);
        this._autoUpdater.removeListener('download-progress', this._autoUpdaterHandlers.onDownloadProgress);
        this._autoUpdater.removeListener('update-downloaded', this._autoUpdaterHandlers.onUpdateDownloaded);
        this._autoUpdater.removeListener('error', this._autoUpdaterHandlers.onError);
      } catch (_err) {
        /* 忽略清理异常 */
      }
    }
    this._autoUpdaterHandlers = null;
    this._autoUpdaterBound = false;
    this._listeners.clear();
  }
}

module.exports = {
  REPO_OWNER,
  REPO_NAME,
  DEFAULT_API_URL,
  DEFAULT_RELEASE_URL,
  DEFAULT_TIMEOUT_MS,
  SOURCE_TIMEOUT_MS,
  RACE_GRACE_WINDOW_MS,
  DOWNLOAD_STALL_TIMEOUT_MS,
  STARTUP_CHECK_DELAY_MS,
  PROGRESS_THROTTLE_MS,
  AUTO_INSTALL_DELAY_MS,
  DEFAULT_UPDATE_SOURCES_PATH,
  DEFAULT_UPDATE_SOURCES,
  parseSemver,
  compareSemver,
  isAllowedReleaseUrl,
  sanitizeReleaseUrl,
  detectCanAutoInstall,
  hasExplicitUpdateApiUrl,
  normalizeUpdateSource,
  loadUpdateSources,
  parseLatestYml,
  resolveUpdateApiUrl,
  resolveDefaultFetchImpl,
  fetchJsonViaNodeHttp,
  fetchJsonWithTimeout,
  fetchTextViaNodeHttp,
  fetchTextWithTimeout,
  selectRankedUpdateCandidates,
  raceUpdateSources,
  UpdateService,
};
