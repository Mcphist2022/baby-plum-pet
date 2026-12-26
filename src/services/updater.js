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
const STARTUP_CHECK_DELAY_MS = 4000;
const PROGRESS_THROTTLE_MS = 120;
const AUTO_INSTALL_DELAY_MS = 800;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;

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
   *   startupDelayMs?: number,
   *   progressThrottleMs?: number,
   *   autoInstallDelayMs?: number,
   *   onBeforeQuitAndInstall?: Function | null,
   *   fetchImpl?: Function,
   *   fetchJson?: Function,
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
    this._fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : null;
    this._fetchJson = typeof opts.fetchJson === 'function' ? opts.fetchJson : fetchJsonWithTimeout;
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
      errorCode: null,
    };

    this._listeners = new Set();
    this._inFlightCheck = null;
    this._startupTimer = null;
    this._autoInstallTimer = null;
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
    return Object.assign({}, this._state);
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
    const changed =
      prev.status !== next.status ||
      prev.currentVersion !== next.currentVersion ||
      prev.latestVersion !== next.latestVersion ||
      prev.hasUpdate !== next.hasUpdate ||
      prev.percent !== next.percent ||
      prev.releaseUrl !== next.releaseUrl ||
      prev.canAutoInstall !== next.canAutoInstall ||
      prev.errorCode !== next.errorCode;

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

  /**
   * 检查 GitHub Releases 最新版本（去重并发请求，绝不抛未捕获异常）。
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

      const apiUrl = resolveUpdateApiUrl(this._env);
      const userAgent = `baby-plum-pet/${this._currentVersion}`;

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
        this._lastProgressEmitAt = 0;
        this._setState({
          status: 'downloading',
          hasUpdate: true,
          percent: 0,
          errorCode: null,
        });
        try {
          if (!this._autoUpdaterChecked && typeof this._autoUpdater.checkForUpdates === 'function') {
            await this._autoUpdater.checkForUpdates();
            this._autoUpdaterChecked = true;
          }
          if (typeof this._autoUpdater.downloadUpdate === 'function') {
            await this._autoUpdater.downloadUpdate();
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
  STARTUP_CHECK_DELAY_MS,
  PROGRESS_THROTTLE_MS,
  AUTO_INSTALL_DELAY_MS,
  parseSemver,
  compareSemver,
  isAllowedReleaseUrl,
  sanitizeReleaseUrl,
  detectCanAutoInstall,
  resolveUpdateApiUrl,
  resolveDefaultFetchImpl,
  fetchJsonViaNodeHttp,
  fetchJsonWithTimeout,
  UpdateService,
};
