/**
 * 糖梅宝宝桌宠 · 3-Agent 动态活跃额度只读采集服务（M5.1 重构 + DSH 本地回环脱敏推送接收，仅主进程加载）
 *
 * 单一职责：
 *   - 严格限定 3 个白名单对象：反重力（antigravity）、Codex（codex）、DeepSeek Harness（deepseek）。
 *   - 严格按需动态返回活跃列表：仅返回当前实际运行且有有效数据的 Agent，绝不构造固定三槽或“未运行”占位行。
 *   - DeepSeek Harness 仅接受本地 127.0.0.1 回环推送的脱敏余额 JSON 与应用数据目录脱敏快照兜底，
 *     严禁盲猜 DSH 端口、直连 DSH HTTP 或读取任何本地凭据文件。
 *   - 安全红线：x-codeium-csrf-token 仅在反重力局部内存中短暂使用，
 *     严禁打印日志、严禁落盘、严禁放入返回值或下发给渲染层。
 *   - 异常隔离：Promise.allSettled 并发 + 单项超时 + 短缓存；任一源离线或异常均静默隔离降级。
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');

const WHITELIST_IDS = Object.freeze(['antigravity', 'codex', 'deepseek']);
const DEFAULT_TIMEOUT_MS = 1800;
const DEFAULT_CACHE_TTL_MS = 10000;
const CODEX_TAIL_BYTES = 64 * 1024;
const CODEX_MAX_ZST_BYTES = 4 * 1024 * 1024;
const CODEX_MAX_FILES_TO_CHECK = 8;

const DSH_DEFAULT_PORT = 17821;
const DSH_PUSH_PATH = '/api/v1/quota/deepseek-harness';
const DSH_MAX_BODY_BYTES = 16 * 1024;
const DSH_RECENT_WINDOW_MS = 5 * 60 * 1000;
const DSH_MAX_CACHE_TTL_MS = 10 * 60 * 1000;
const DSH_MAX_WALLETS = 16;
const DSH_CURRENCY_RE = /^[A-Za-z]{2,8}$/;
const DSH_BALANCE_STR_RE = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const DSH_MAX_BALANCE_VALUE = 1e15;
const DSH_STATUS_RE = /^[a-z0-9_-]{1,32}$/i;
const DSH_LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const DSH_APP_ORIGIN = 'dsh-app://app';

function isAllowedLoopbackOrigin(origin) {
  if (typeof origin !== 'string') return false;
  if (origin === DSH_APP_ORIGIN) return true;
  return DSH_LOOPBACK_ORIGIN_RE.test(origin);
}

function clampPercent(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.max(0, Math.min(100, Math.round(val)));
}

/**
 * 将 ISO 时间字符串或 Unix 秒/毫秒时间戳格式化为紧凑剩余倒计时（如 1d10h / 4h56m / 18m）。
 * 缺失、非法或已过期返回空字符串 ''。
 */
function formatResetCountdown(resetTime, nowMs = Date.now()) {
  if (resetTime === null || resetTime === undefined || resetTime === '') return '';
  let targetMs = Number.NaN;
  if (typeof resetTime === 'number' && Number.isFinite(resetTime)) {
    targetMs = resetTime > 1e12 ? resetTime : resetTime * 1000;
  } else if (typeof resetTime === 'string') {
    const num = Number(resetTime);
    if (Number.isFinite(num) && /^\d+(\.\d+)?$/.test(resetTime.trim())) {
      targetMs = num > 1e12 ? num : num * 1000;
    } else {
      targetMs = Date.parse(resetTime);
    }
  }
  if (!Number.isFinite(targetMs)) return '';
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return '';

  const totalMin = Math.ceil(diffMs / 60000);
  if (totalMin < 60) {
    return `${totalMin}m`;
  }
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    return remMin > 0 ? `${totalHours}h${remMin}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
}

function defaultIsPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function defaultHttpRequest(options) {
  return new Promise((resolve, reject) => {
    const {
      protocol = 'http:',
      hostname = '127.0.0.1',
      port,
      path: reqPath = '/',
      method = 'GET',
      headers = {},
      body = null,
      timeoutMs = DEFAULT_TIMEOUT_MS,
    } = options;

    const transport = protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        hostname,
        port,
        path: reqPath,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;
        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes <= 512 * 1024) {
            chunks.push(chunk);
          }
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ statusCode: res.statusCode || 0, body: text });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', (err) => {
      reject(err);
    });

    if (body !== null && body !== undefined) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function defaultListProcessNames(timeoutMs = 1000) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile(
        'tasklist',
        ['/FO', 'CSV', '/NH'],
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          if (err || typeof stdout !== 'string') {
            resolve({ names: new Set(), pidsByName: new Map() });
            return;
          }
          const names = new Set();
          const pidsByName = new Map();
          const lines = stdout.split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i].trim();
            if (!line) continue;
            const match = /^"([^"]+)","(\d+)"/.exec(line);
            if (!match) continue;
            const procName = match[1].toLowerCase();
            const pid = Number(match[2]);
            names.add(procName);
            if (!pidsByName.has(procName)) pidsByName.set(procName, new Set());
            if (Number.isSafeInteger(pid)) pidsByName.get(procName).add(pid);
          }
          resolve({ names, pidsByName });
        }
      );
      return;
    }
    resolve({ names: new Set(), pidsByName: new Map() });
  });
}

function isLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

// ======================== 1. 反重力（Antigravity） ========================

function parseAntigravityQuotaResponse(jsonObj, nowMs = Date.now()) {
  const root = jsonObj && jsonObj.response ? jsonObj.response : jsonObj;
  const groups = root && Array.isArray(root.groups) ? root.groups : [];
  if (groups.length === 0) return null;

  const lines = [];

  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (!g || typeof g !== 'object' || !Array.isArray(g.buckets)) continue;
    const gName = typeof g.displayName === 'string' ? g.displayName : '';
    const isGemini = /gemini/i.test(gName) || g.buckets.some((b) => b && /^gemini-/i.test(String(b.bucketId || '')));
    const is3p =
      /claude|gpt/i.test(gName) || g.buckets.some((b) => b && /^3p-/i.test(String(b.bucketId || '')));

    if (!isGemini && !is3p) continue;
    const prefix = isGemini ? 'Gemini' : 'Claude/GPT';

    let weeklyBucket = null;
    let fiveHourBucket = null;
    for (let k = 0; k < g.buckets.length; k += 1) {
      const b = g.buckets[k];
      if (!b || typeof b !== 'object') continue;
      const bid = String(b.bucketId || '').toLowerCase();
      const win = String(b.window || '').toLowerCase();
      if (win === 'weekly' || bid.includes('weekly')) {
        weeklyBucket = b;
      } else if (win === '5h' || bid.includes('5h')) {
        fiveHourBucket = b;
      }
    }

    const pushBucket = (bucket, windowLabel, allowResetCountdown) => {
      if (!bucket) return;
      const frac = typeof bucket.remainingFraction === 'number' ? bucket.remainingFraction : Number.NaN;
      if (!Number.isFinite(frac)) return;
      const pct = clampPercent(frac * 100);
      if (pct === null) return;
      const resetText = allowResetCountdown && bucket.resetTime ? formatResetCountdown(bucket.resetTime, nowMs) : '';
      lines.push({
        label: `${prefix} ${windowLabel}`,
        pct,
        valueText: `${pct}%`,
        resetText,
      });
    };

    pushBucket(fiveHourBucket, '5h', true);
    pushBucket(weeklyBucket, '周', true);
  }

  if (lines.length === 0) return null;
  return {
    id: 'antigravity',
    name: '反重力',
    lines,
  };
}

async function probeAntigravity(deps) {
  const { fsMod, homedir, isPidAlive, httpRequest, processSnapshot, timeoutMs, nowMs } = deps;
  const daemonDir = path.join(homedir, '.gemini', 'antigravity', 'daemon');
  if (!fsMod.existsSync(daemonDir)) return null;

  let entries;
  try {
    entries = fsMod.readdirSync(daemonDir);
  } catch (_err) {
    return null;
  }

  const liveLsPids = new Set();
  if (processSnapshot && processSnapshot.pidsByName) {
    for (const [procName, pidSet] of processSnapshot.pidsByName.entries()) {
      if (procName.includes('language_server')) {
        for (const pid of pidSet) liveLsPids.add(pid);
      }
    }
  }

  const candidates = [];
  for (let i = 0; i < entries.length; i += 1) {
    const file = entries[i];
    const match = /^hub_(\d+)\.json$/.exec(file);
    if (!match) continue;
    const fullPath = path.join(daemonDir, file);
    try {
      const stat = fsMod.statSync(fullPath);
      if (!stat.isFile()) continue;
      const parsed = JSON.parse(fsMod.readFileSync(fullPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') continue;
      const pid = Number(parsed.pid);
      const httpPort = Number(parsed.httpPort || parsed.http_port || match[1]);
      if (!Number.isSafeInteger(httpPort) || httpPort <= 0 || httpPort > 65535) continue;

      const pidMatchesLs = liveLsPids.size > 0 ? liveLsPids.has(pid) : isPidAlive(pid);
      if (!pidMatchesLs) continue;

      candidates.push({
        httpPort,
        mtimeMs: stat.mtimeMs || 0,
        // 仅保存在局部变量中，严禁打印或返回
        csrfToken: typeof parsed.csrfToken === 'string' ? parsed.csrfToken : typeof parsed.csrf_token === 'string' ? parsed.csrf_token : '',
      });
    } catch (_err) {
      /* 忽略损坏的 hub json */
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (let i = 0; i < Math.min(3, candidates.length); i += 1) {
    const cand = candidates[i];
    try {
      const res = await httpRequest({
        protocol: 'http:',
        hostname: '127.0.0.1',
        port: cand.httpPort,
        path: '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': cand.csrfToken,
        },
        body: '{}',
        timeoutMs,
      });
      if (res && res.statusCode >= 200 && res.statusCode < 300 && typeof res.body === 'string') {
        const parsedBody = JSON.parse(res.body);
        const item = parseAntigravityQuotaResponse(parsedBody, nowMs);
        if (item) return item;
      }
    } catch (_err) {
      /* 尝试下一个候选 hub */
    }
  }

  return null;
}

// ======================== 2. Codex ========================

function collectCodexSessionFiles(fsMod, dirPath, results, depth = 0) {
  if (depth > 5 || results.length >= 200) return;
  let items;
  try {
    items = fsMod.readdirSync(dirPath, { withFileTypes: true });
  } catch (_err) {
    return;
  }
  for (let i = 0; i < items.length; i += 1) {
    const entry = items[i];
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectCodexSessionFiles(fsMod, full, results, depth + 1);
    } else if (entry.isFile() && /^rollout-.*\.jsonl(\.zst)?$/i.test(entry.name)) {
      try {
        const st = fsMod.statSync(full);
        results.push({ path: full, size: st.size, mtimeMs: st.mtimeMs || 0, isZst: /\.zst$/i.test(entry.name) });
      } catch (_err) {
        /* 忽略 */
      }
    }
  }
}

function readCodexTailText(fsMod, fileInfo) {
  try {
    if (fileInfo.isZst) {
      if (typeof zlib.zstdDecompressSync !== 'function' || fileInfo.size > CODEX_MAX_ZST_BYTES) {
        return null;
      }
      const compressed = fsMod.readFileSync(fileInfo.path);
      const decompressed = zlib.zstdDecompressSync(compressed);
      if (decompressed.length > CODEX_TAIL_BYTES) {
        return decompressed.subarray(decompressed.length - CODEX_TAIL_BYTES).toString('utf8');
      }
      return decompressed.toString('utf8');
    }

    const readLen = Math.min(fileInfo.size, CODEX_TAIL_BYTES);
    if (readLen <= 0) return null;
    const fd = fsMod.openSync(fileInfo.path, 'r');
    try {
      const buf = Buffer.alloc(readLen);
      const offset = Math.max(0, fileInfo.size - readLen);
      const bytesRead = fsMod.readSync(fd, buf, 0, readLen, offset);
      return buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      fsMod.closeSync(fd);
    }
  } catch (_err) {
    return null;
  }
}

function extractCodexRateLimitsFromText(tailText, nowMs = Date.now()) {
  if (typeof tailText !== 'string' || tailText.length === 0) return null;
  const lines = tailText.split(/\r?\n/);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const rawLine = lines[i].trim();
    if (!rawLine || rawLine[0] !== '{' || !rawLine.includes('rate_limits')) continue;

    let obj;
    try {
      obj = JSON.parse(rawLine);
    } catch (_err) {
      continue;
    }

    const payload = obj && obj.type === 'event_msg' && obj.payload && typeof obj.payload === 'object' ? obj.payload : obj;
    const isTokenCount =
      (payload && payload.type === 'token_count') ||
      (obj && obj.type === 'token_count') ||
      Boolean(payload && payload.rate_limits);
    if (!isTokenCount) continue;

    const rl =
      (payload && payload.rate_limits && typeof payload.rate_limits === 'object' && payload.rate_limits) ||
      (payload && payload.info && payload.info.rate_limits && typeof payload.info.rate_limits === 'object'
        ? payload.info.rate_limits
        : null);
    if (!rl) continue;

    const resultLines = [];
    const pushWindow = (slot, fallbackLabel) => {
      if (!slot || typeof slot !== 'object') return;
      const used = typeof slot.used_percent === 'number' ? slot.used_percent : Number.NaN;
      if (!Number.isFinite(used)) return;
      const pct = clampPercent(100 - used);
      if (pct === null) return;
      const mins = Number(slot.window_minutes);
      let label = fallbackLabel;
      if (Number.isFinite(mins) && mins > 0) {
        if (mins >= 60 * 24 * 5) label = '周';
        else if (mins >= 60) label = `${Math.round(mins / 60)}h`;
        else label = `${Math.round(mins)}m`;
      }
      const resetText = slot.resets_at ? formatResetCountdown(slot.resets_at, nowMs) : '';
      resultLines.push({
        label,
        pct,
        valueText: `${pct}%`,
        resetText,
      });
    };

    pushWindow(rl.primary, '5h');
    pushWindow(rl.secondary, '周');

    if (resultLines.length > 0) {
      return {
        id: 'codex',
        name: 'Codex',
        lines: resultLines,
      };
    }
  }

  return null;
}

async function probeCodex(deps) {
  const { fsMod, homedir, nowMs } = deps;
  const sessionsDir = path.join(homedir, '.codex', 'sessions');
  if (!fsMod.existsSync(sessionsDir)) return null;

  const files = [];
  collectCodexSessionFiles(fsMod, sessionsDir, files, 0);
  if (files.length === 0) return null;

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (let i = 0; i < Math.min(CODEX_MAX_FILES_TO_CHECK, files.length); i += 1) {
    const tailText = readCodexTailText(fsMod, files[i]);
    const parsed = extractCodexRateLimitsFromText(tailText, nowMs);
    if (parsed) return parsed;
  }
  return null;
}

// ======================== 3. DeepSeek Harness（仅 127.0.0.1 脱敏推送 + 快照兜底） ========================

function isPlainObject(val) {
  return Object.prototype.toString.call(val) === '[object Object]';
}

function sanitizeDshWalletList(rawList) {
  if (!Array.isArray(rawList) || rawList.length > DSH_MAX_WALLETS) return null;
  const clean = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!isPlainObject(item)) return null;
    if (typeof item.currency !== 'string') return null;
    const currency = item.currency.trim().toUpperCase();
    if (!DSH_CURRENCY_RE.test(currency)) return null;

    if (typeof item.balance !== 'string') return null;
    const balanceStr = item.balance.trim();
    if (!DSH_BALANCE_STR_RE.test(balanceStr)) return null;
    const numVal = Number(balanceStr);
    if (!Number.isFinite(numVal) || numVal < 0 || numVal >= DSH_MAX_BALANCE_VALUE) return null;

    clean.push({
      currency,
      balance: numVal < 1e-9 ? '0.00' : numVal.toFixed(2),
    });
  }
  return clean;
}

/**
 * 严格白名单 Schema 校验 DeepSeek Harness 本地回环推送包，仅提取脱敏字段，其余字段一律丢弃。
 * @param {unknown} raw
 * @param {number} [nowMs=Date.now()]
 * @returns {{ schema: 1, ts: number, receivedAt: number, status: string, wallets: Array<{currency: string, balance: string}>, bonusWallets: Array<{currency: string, balance: string}> } | null}
 */
function validateAndSanitizeDshPushPayload(raw, nowMs = Date.now()) {
  if (!isPlainObject(raw)) return null;
  if (raw.schema !== 1) return null;
  if (typeof raw.ts !== 'number' || !Number.isFinite(raw.ts) || raw.ts <= 0) return null;
  if (typeof raw.status !== 'string') return null;
  const status = raw.status.trim().toLowerCase();
  if (!DSH_STATUS_RE.test(status)) return null;

  if (!Array.isArray(raw.wallets)) return null;
  const wallets = sanitizeDshWalletList(raw.wallets);
  if (wallets === null) return null;

  let bonusWallets = [];
  if (raw.bonusWallets !== undefined) {
    const parsedBonus = sanitizeDshWalletList(raw.bonusWallets);
    if (parsedBonus === null) return null;
    bonusWallets = parsedBonus;
  }

  const receivedAt = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : Date.now();
  return {
    schema: 1,
    ts: Math.floor(raw.ts),
    receivedAt,
    status,
    wallets,
    bonusWallets,
  };
}

function formatDshQuotaEntry(sanitized) {
  if (!sanitized || typeof sanitized !== 'object') return null;
  if (sanitized.status !== 'ready') return null;

  const mainByCur = new Map();
  const bonusByCur = new Map();
  const order = [];
  const ensureOrder = (cur) => {
    if (!order.includes(cur)) order.push(cur);
  };

  if (Array.isArray(sanitized.wallets)) {
    for (let i = 0; i < sanitized.wallets.length; i += 1) {
      const w = sanitized.wallets[i];
      if (!w || typeof w !== 'object') continue;
      const val = Number(w.balance);
      if (!Number.isFinite(val) || val < 0) continue;
      const cur = String(w.currency || '').trim().toUpperCase();
      if (!cur) continue;
      ensureOrder(cur);
      mainByCur.set(cur, (mainByCur.get(cur) || 0) + val);
    }
  }

  if (Array.isArray(sanitized.bonusWallets)) {
    for (let i = 0; i < sanitized.bonusWallets.length; i += 1) {
      const b = sanitized.bonusWallets[i];
      if (!b || typeof b !== 'object') continue;
      const val = Number(b.balance);
      if (!Number.isFinite(val) || val < 0) continue;
      const cur = String(b.currency || '').trim().toUpperCase();
      if (!cur) continue;
      if (val > 0) ensureOrder(cur);
      bonusByCur.set(cur, (bonusByCur.get(cur) || 0) + val);
    }
  }

  const lines = [];
  for (let i = 0; i < order.length; i += 1) {
    const cur = order[i];
    const hasMain = mainByCur.has(cur);
    const mainVal = mainByCur.get(cur) || 0;
    const bonusVal = bonusByCur.get(cur) || 0;

    if (hasMain) {
      const valueText =
        bonusVal > 0
          ? `${cur} ${mainVal.toFixed(2)} (+${bonusVal.toFixed(2)})`
          : `${cur} ${mainVal.toFixed(2)}`;
      lines.push({
        label: '当前余额',
        pct: null,
        valueText,
        resetText: '',
      });
    } else if (bonusVal > 0) {
      lines.push({
        label: '赠金余额',
        pct: null,
        valueText: `${cur} ${bonusVal.toFixed(2)}`,
        resetText: '',
      });
    }
  }

  if (lines.length === 0) return null;
  return {
    id: 'deepseek',
    name: 'DeepSeek Harness',
    lines,
  };
}

function parseBalanceInfoRecord(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const curRaw = typeof entry.currency === 'string' && entry.currency.trim().length > 0 ? entry.currency.trim().toUpperCase() : 'CNY';
  if (!DSH_CURRENCY_RE.test(curRaw)) return null;

  const parseNonNeg = (v) => {
    if (v === undefined || v === null || v === '') return Number.NaN;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
  };

  const topped = parseNonNeg(entry.topped_up_balance);
  const granted = parseNonNeg(entry.granted_balance);
  const total = parseNonNeg(entry.total_balance);

  if (Number.isFinite(topped)) {
    return {
      wallet: { currency: curRaw, balance: topped.toFixed(2) },
      bonusWallet: Number.isFinite(granted) && granted > 0 ? { currency: curRaw, balance: granted.toFixed(2) } : null,
    };
  }
  if (Number.isFinite(total)) {
    if (Number.isFinite(granted) && granted > 0 && total >= granted) {
      const mainPart = Math.max(0, total - granted);
      return {
        wallet: { currency: curRaw, balance: mainPart.toFixed(2) },
        bonusWallet: { currency: curRaw, balance: granted.toFixed(2) },
      };
    }
    return {
      wallet: { currency: curRaw, balance: total.toFixed(2) },
      bonusWallet: null,
    };
  }
  if (Number.isFinite(granted)) {
    return {
      wallet: null,
      bonusWallet: { currency: curRaw, balance: granted.toFixed(2) },
    };
  }
  return null;
}

function parseDeepSeekBalancePayload(payload) {
  if (!payload || typeof payload !== 'object') return null;

  // 1. 标准脱敏推送结构（含 status/wallets/bonusWallets）
  if (payload.schema === 1 && typeof payload.status === 'string' && Array.isArray(payload.wallets)) {
    const sanitized = validateAndSanitizeDshPushPayload(payload, payload.receivedAt || payload.ts || Date.now());
    return sanitized ? formatDshQuotaEntry(sanitized) : null;
  }

  // 2. 兼容仅带 wallets / bonusWallets 的余额结构
  if (Array.isArray(payload.wallets) || Array.isArray(payload.bonusWallets)) {
    return formatDshQuotaEntry({
      status: 'ready',
      wallets: Array.isArray(payload.wallets) ? payload.wallets : [],
      bonusWallets: Array.isArray(payload.bonusWallets) ? payload.bonusWallets : [],
    });
  }

  // 3. 兼容 DeepSeek 官方 balance_infos 数组结构（total_balance / granted_balance / topped_up_balance）
  if (Array.isArray(payload.balance_infos) && payload.balance_infos.length > 0) {
    const wallets = [];
    const bonusWallets = [];
    for (let i = 0; i < Math.min(payload.balance_infos.length, DSH_MAX_WALLETS); i += 1) {
      const parsed = parseBalanceInfoRecord(payload.balance_infos[i]);
      if (!parsed) continue;
      if (parsed.wallet) wallets.push(parsed.wallet);
      if (parsed.bonusWallet) bonusWallets.push(parsed.bonusWallet);
    }
    if (wallets.length > 0 || bonusWallets.length > 0) {
      return formatDshQuotaEntry({
        status: 'ready',
        wallets,
        bonusWallets,
      });
    }
  }

  // 4. 兼容扁平 total_balance / topped_up_balance / granted_balance 结构
  if (
    payload.total_balance !== undefined ||
    payload.topped_up_balance !== undefined ||
    payload.granted_balance !== undefined
  ) {
    const parsed = parseBalanceInfoRecord(payload);
    if (parsed) {
      return formatDshQuotaEntry({
        status: 'ready',
        wallets: parsed.wallet ? [parsed.wallet] : [],
        bonusWallets: parsed.bonusWallet ? [parsed.bonusWallet] : [],
      });
    }
  }

  // 5. 兼容直接余额字段 { balance: 12.34, currency?: 'CNY' }
  if (payload.balance !== undefined && payload.balance !== null) {
    const val = Number(payload.balance);
    if (Number.isFinite(val) && val >= 0) {
      const cur = String(payload.currency || 'CNY').trim().toUpperCase() || 'CNY';
      return {
        id: 'deepseek',
        name: 'DeepSeek Harness',
        lines: [
          {
            label: '当前余额',
            pct: null,
            valueText: `${cur} ${val.toFixed(2)}`,
            resetText: '',
          },
        ],
      };
    }
  }

  return null;
}

function writeDshSnapshotAtomic(fsMod, filePath, sanitized) {
  if (!fsMod || typeof filePath !== 'string' || filePath.length === 0 || !sanitized) return false;
  const tempPath = `${filePath}.tmp`;
  try {
    fsMod.mkdirSync(path.dirname(filePath), { recursive: true });
    const cleanSnapshot = {
      schema: 1,
      ts: sanitized.ts,
      receivedAt: sanitized.receivedAt,
      status: sanitized.status,
      wallets: sanitized.wallets,
      bonusWallets: sanitized.bonusWallets,
    };
    fsMod.writeFileSync(tempPath, `${JSON.stringify(cleanSnapshot, null, 2)}\n`, 'utf8');
    fsMod.renameSync(tempPath, filePath);
    return true;
  } catch (err) {
    console.warn('[agent_quota] 写入 DSH 余额快照失败:', err && err.message ? err.message : err);
    try {
      if (typeof fsMod.unlinkSync === 'function') fsMod.unlinkSync(tempPath);
    } catch (_cleanupErr) {
      /* 忽略清理异常 */
    }
    return false;
  }
}

function readDshSnapshotSafe(fsMod, filePath) {
  if (!fsMod || typeof filePath !== 'string' || filePath.length === 0) return null;
  try {
    if (!fsMod.existsSync(filePath)) return null;
    const raw = JSON.parse(fsMod.readFileSync(filePath, 'utf8'));
    const fallbackNow =
      raw && typeof raw.receivedAt === 'number' && Number.isFinite(raw.receivedAt) && raw.receivedAt > 0
        ? raw.receivedAt
        : raw && typeof raw.ts === 'number' && Number.isFinite(raw.ts) && raw.ts > 0
        ? raw.ts
        : 0;
    if (fallbackNow <= 0) return null;
    return validateAndSanitizeDshPushPayload(raw, fallbackNow);
  } catch (_err) {
    return null;
  }
}

function isDshProcessRunning(processSnapshot) {
  if (!processSnapshot || !processSnapshot.names) return false;
  for (const name of processSnapshot.names) {
    if (
      name === 'deepseek harness.exe' ||
      name === 'deepseek harness' ||
      name === 'dsh.exe' ||
      name === 'dsh'
    ) {
      return true;
    }
  }
  return false;
}

function isDshPushRecent(sanitized, nowMs) {
  if (!sanitized || typeof sanitized.receivedAt !== 'number' || !Number.isFinite(sanitized.receivedAt)) {
    return false;
  }
  const ageMs = nowMs - sanitized.receivedAt;
  return ageMs >= -60000 && ageMs <= DSH_RECENT_WINDOW_MS;
}

function isDshCacheWithinMaxTtl(sanitized, nowMs) {
  if (!sanitized || typeof sanitized.receivedAt !== 'number' || !Number.isFinite(sanitized.receivedAt)) {
    return false;
  }
  const ageMs = nowMs - sanitized.receivedAt;
  return ageMs >= -60000 && ageMs <= DSH_MAX_CACHE_TTL_MS;
}

async function probeDeepSeekHarness(deps) {
  const { fsMod, processSnapshot, nowMs, dshMemoryState, dshCachePath } = deps;

  const state = dshMemoryState || readDshSnapshotSafe(fsMod, dshCachePath);
  if (!state || state.status !== 'ready') return null;

  // 消灭无限期旧缓存：即使 DSH 进程存活，磁盘/内存快照也受最大 TTL（10 分钟）约束
  if (!isDshCacheWithinMaxTtl(state, nowMs)) return null;

  const alive = isDshProcessRunning(processSnapshot);
  const recent = isDshPushRecent(state, nowMs);
  if (!alive && !recent) return null;

  return formatDshQuotaEntry(state);
}

// ======================== 本地 127.0.0.1 / JSON 兜底口 ========================

function sanitizeFallbackAgentEntry(raw, nowMs) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.toLowerCase() : '';
  if (!WHITELIST_IDS.includes(id)) return null;

  // 若兜底对象为原始 DeepSeek / Antigravity 结构也兼容解析
  if (id === 'antigravity' && (raw.response || raw.groups)) {
    return parseAntigravityQuotaResponse(raw, nowMs);
  }
  if (
    id === 'deepseek' &&
    (raw.wallets ||
      raw.balance_infos ||
      raw.total_balance !== undefined ||
      raw.topped_up_balance !== undefined ||
      raw.granted_balance !== undefined ||
      raw.balance !== undefined)
  ) {
    return parseDeepSeekBalancePayload(raw);
  }

  if (!Array.isArray(raw.lines) || raw.lines.length === 0) return null;
  const cleanLines = [];
  for (let i = 0; i < raw.lines.length; i += 1) {
    const l = raw.lines[i];
    if (!l || typeof l !== 'object' || typeof l.label !== 'string' || typeof l.valueText !== 'string') continue;
    cleanLines.push({
      label: l.label.slice(0, 24),
      pct: typeof l.pct === 'number' && Number.isFinite(l.pct) ? clampPercent(l.pct) : null,
      valueText: l.valueText.slice(0, 24),
      resetText: typeof l.resetText === 'string' ? l.resetText.slice(0, 16) : '',
    });
  }
  if (cleanLines.length === 0) return null;

  const defaultName = id === 'antigravity' ? '反重力' : id === 'codex' ? 'Codex' : 'DeepSeek Harness';
  return {
    id,
    name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name.slice(0, 20) : defaultName,
    lines: cleanLines,
  };
}

function parseFallbackBundle(rawObj, nowMs) {
  const byId = new Map();
  if (!rawObj || typeof rawObj !== 'object') return byId;

  if (Array.isArray(rawObj.agents)) {
    for (let i = 0; i < rawObj.agents.length; i += 1) {
      const entry = sanitizeFallbackAgentEntry(rawObj.agents[i], nowMs);
      if (entry) byId.set(entry.id, entry);
    }
    return byId;
  }

  for (let i = 0; i < WHITELIST_IDS.length; i += 1) {
    const id = WHITELIST_IDS[i];
    if (rawObj[id] && typeof rawObj[id] === 'object') {
      const entry = sanitizeFallbackAgentEntry(Object.assign({ id }, rawObj[id]), nowMs);
      if (entry) byId.set(id, entry);
    }
  }
  return byId;
}

async function loadLocalFallback(deps) {
  const { fsMod, httpRequest, fallbackJsonPath, fallbackLoopbackUrl, timeoutMs, nowMs } = deps;
  const merged = new Map();

  // 1. 本地 JSON 兜底文件
  if (typeof fallbackJsonPath === 'string' && fallbackJsonPath.length > 0) {
    try {
      if (fsMod.existsSync(fallbackJsonPath)) {
        const parsed = JSON.parse(fsMod.readFileSync(fallbackJsonPath, 'utf8'));
        for (const [id, entry] of parseFallbackBundle(parsed, nowMs).entries()) {
          merged.set(id, entry);
        }
      }
    } catch (_err) {
      /* 静默降级 */
    }
  }

  // 2. 本地 127.0.0.1 HTTP JSON 兜底口（严格仅允许回环地址）
  if (typeof fallbackLoopbackUrl === 'string' && fallbackLoopbackUrl.length > 0) {
    try {
      const u = new URL(fallbackLoopbackUrl);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.hostname)) {
        const res = await httpRequest({
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80,
          path: `${u.pathname}${u.search}`,
          method: 'GET',
          timeoutMs: Math.min(timeoutMs, 1000),
        });
        if (res && res.statusCode >= 200 && res.statusCode < 300 && typeof res.body === 'string') {
          for (const [id, entry] of parseFallbackBundle(JSON.parse(res.body), nowMs).entries()) {
            merged.set(id, entry);
          }
        }
      }
    } catch (_err) {
      /* 静默降级 */
    }
  }

  return merged;
}

class AgentQuotaService {
  constructor(options = {}) {
    this._fs = options.fs || fs;
    this._homedir = typeof options.homedir === 'string' ? options.homedir : os.homedir();
    this._httpRequest = typeof options.httpRequest === 'function' ? options.httpRequest : defaultHttpRequest;
    this._isPidAlive = typeof options.isPidAlive === 'function' ? options.isPidAlive : defaultIsPidAlive;
    this._listProcessNames =
      typeof options.listProcessNames === 'function' ? options.listProcessNames : defaultListProcessNames;
    this._now = typeof options.now === 'function' ? options.now : () => Date.now();
    this._timeoutMs =
      Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    this._cacheTtlMs =
      Number.isFinite(options.cacheTtlMs) && options.cacheTtlMs >= 0 ? options.cacheTtlMs : DEFAULT_CACHE_TTL_MS;
    this._env = options.env || process.env;
    this._dshCachePath =
      typeof options.dshCachePath === 'string' && options.dshCachePath.length > 0
        ? options.dshCachePath
        : '';
    this._dshState = null;
    this._fallbackJsonPath =
      typeof options.fallbackJsonPath === 'string'
        ? options.fallbackJsonPath
        : path.join(this._homedir, '.baby_plum_agent_quota.json');
    this._fallbackLoopbackUrl =
      typeof options.fallbackLoopbackUrl === 'string'
        ? options.fallbackLoopbackUrl
        : typeof this._env.BABY_PLUM_AGENT_QUOTA_URL === 'string'
        ? this._env.BABY_PLUM_AGENT_QUOTA_URL.trim()
        : '';

    this._cachedSnapshot = null;
    this._cachedAt = 0;
  }

  setDshCachePath(cachePath) {
    if (typeof cachePath === 'string' && cachePath.length > 0) {
      this._dshCachePath = cachePath;
    }
  }

  clearCache() {
    this._cachedSnapshot = null;
    this._cachedAt = 0;
  }

  /**
   * 接收并白名单校验来自本地 127.0.0.1 的 DeepSeek Harness 脱敏余额推送。
   * 非法输入静默忽略且绝不污染内存或磁盘快照。
   */
  ingestDshPush(rawPayload, nowMs = this._now()) {
    const sanitized = validateAndSanitizeDshPushPayload(rawPayload, nowMs);
    if (!sanitized) {
      return { ok: false, statusCode: 400 };
    }
    // 拒绝 status==='ready' 时的空钱包包（主/赠金均为空，或无有效可展示余额时覆盖已有有效余额）
    if (sanitized.status === 'ready' && sanitized.wallets.length === 0) {
      if (sanitized.bonusWallets.length === 0) {
        return { ok: false, statusCode: 400, reason: 'empty_wallets_rejected' };
      }
      const hasIncomingValidBalance = Boolean(formatDshQuotaEntry(sanitized));
      if (!hasIncomingValidBalance) {
        const existing = this._dshState || readDshSnapshotSafe(this._fs, this._dshCachePath);
        if (existing && formatDshQuotaEntry(existing)) {
          return { ok: false, statusCode: 400, reason: 'empty_wallets_rejected' };
        }
      }
    }
    this._dshState = sanitized;
    this._cachedSnapshot = null;
    this._cachedAt = 0;
    if (this._dshCachePath) {
      writeDshSnapshotAtomic(this._fs, this._dshCachePath, sanitized);
    }
    return { ok: true, statusCode: 200, data: sanitized };
  }

  getDshState() {
    return this._dshState || readDshSnapshotSafe(this._fs, this._dshCachePath);
  }

  /**
   * 并发只读探测 3 个白名单对象，仅返回当前活跃且有效的数据条目（严禁返回凭据或“未运行”占位行）。
   * @param {{ force?: boolean }} [options]
   * @returns {Promise<{ agents: Array<{ id: string, name: string, lines: Array<object> }>, updatedAt: number }>}
   */
  async getActiveAgents(options = {}) {
    const force = Boolean(options && options.force);
    const nowMs = this._now();

    if (!force && this._cachedSnapshot && nowMs - this._cachedAt < this._cacheTtlMs) {
      return this._cachedSnapshot;
    }

    let processSnapshot = { names: new Set(), pidsByName: new Map() };
    try {
      processSnapshot = await this._listProcessNames(Math.min(1000, this._timeoutMs));
    } catch (_err) {
      /* 进程枚举失败安全降级 */
    }

    const deps = {
      fsMod: this._fs,
      homedir: this._homedir,
      httpRequest: this._httpRequest,
      isPidAlive: this._isPidAlive,
      processSnapshot,
      timeoutMs: this._timeoutMs,
      nowMs,
      env: this._env,
      dshMemoryState: this._dshState,
      dshCachePath: this._dshCachePath,
      fallbackJsonPath: this._fallbackJsonPath,
      fallbackLoopbackUrl: this._fallbackLoopbackUrl,
    };

    const [agyRes, codexRes, dsRes, fbRes] = await Promise.allSettled([
      probeAntigravity(deps),
      probeCodex(deps),
      probeDeepSeekHarness(deps),
      loadLocalFallback(deps),
    ]);

    const fallbackMap = fbRes.status === 'fulfilled' && fbRes.value instanceof Map ? fbRes.value : new Map();
    const resolvedById = new Map();

    if (agyRes.status === 'fulfilled' && agyRes.value) resolvedById.set('antigravity', agyRes.value);
    if (codexRes.status === 'fulfilled' && codexRes.value) resolvedById.set('codex', codexRes.value);
    if (dsRes.status === 'fulfilled' && dsRes.value) resolvedById.set('deepseek', dsRes.value);

    // 兜底口补充缺失的白名单对象
    const agents = [];
    for (let i = 0; i < WHITELIST_IDS.length; i += 1) {
      const id = WHITELIST_IDS[i];
      const item = resolvedById.get(id) || fallbackMap.get(id) || null;
      if (item && Array.isArray(item.lines) && item.lines.length > 0) {
        agents.push(item);
      }
    }

    const snapshot = {
      agents,
      updatedAt: nowMs,
    };
    this._cachedSnapshot = snapshot;
    this._cachedAt = nowMs;
    return snapshot;
  }
}

/**
 * 创建轻量级本地回环接收服务：严格仅绑定 127.0.0.1，仅接受 POST / OPTIONS /api/v1/quota/deepseek-harness，
 * 严格校验本地回环 Origin 白名单（仅放行 127.0.0.1/localhost 或无 Origin 的本地请求），
 * 限制请求体 <= 16KB，白名单校验后更新内存与快照，非法请求返回 HTTP 400 且静默忽略。
 */
function createDshLoopbackServer(options = {}) {
  const { quotaService, httpMod = http } = options;
  const server = httpMod.createServer((req, res) => {
    const rawOrigin = req.headers && typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const hasOrigin = rawOrigin.length > 0;
    const originAllowed = hasOrigin && isAllowedLoopbackOrigin(rawOrigin);

    const sendJson = (code, payload, extraHeaders = null) => {
      if (res.writableEnded) return;
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      };
      if (originAllowed) {
        headers['Access-Control-Allow-Origin'] = rawOrigin;
        headers.Vary = 'Origin';
      }
      if (extraHeaders && typeof extraHeaders === 'object') {
        Object.assign(headers, extraHeaders);
      }
      res.writeHead(code, headers);
      res.end(JSON.stringify(payload));
    };

    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch (_err) {
      sendJson(400, { ok: false });
      return;
    }

    if (pathname !== DSH_PUSH_PATH) {
      sendJson(404, { ok: false });
      return;
    }

    if (req.method === 'OPTIONS') {
      if (hasOrigin && !originAllowed) {
        sendJson(403, { ok: false });
        return;
      }
      const preflightHeaders = {
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        'Cache-Control': 'no-store',
      };
      if (originAllowed) {
        preflightHeaders['Access-Control-Allow-Origin'] = rawOrigin;
        preflightHeaders.Vary = 'Origin';
        const pnaReq = req.headers && req.headers['access-control-request-private-network'];
        if (typeof pnaReq === 'string' && pnaReq.trim().toLowerCase() === 'true') {
          preflightHeaders['Access-Control-Allow-Private-Network'] = 'true';
        }
      }
      res.writeHead(204, preflightHeaders);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(405, { ok: false });
      return;
    }

    if (hasOrigin && !originAllowed) {
      sendJson(403, { ok: false });
      req.resume();
      return;
    }

    const contentLengthHeader = req.headers && req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const declaredLen = Number(contentLengthHeader);
      if (Number.isFinite(declaredLen) && declaredLen > DSH_MAX_BODY_BYTES) {
        sendJson(400, { ok: false });
        req.resume();
        return;
      }
    }

    const chunks = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > DSH_MAX_BODY_BYTES) {
        aborted = true;
        sendJson(400, { ok: false });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('error', () => {
      if (!aborted) {
        aborted = true;
        sendJson(400, { ok: false });
      }
    });

    req.on('end', () => {
      if (aborted) return;
      const rawText = Buffer.concat(chunks).toString('utf8');
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch (_err) {
        sendJson(400, { ok: false });
        return;
      }

      if (!quotaService || typeof quotaService.ingestDshPush !== 'function') {
        sendJson(500, { ok: false });
        return;
      }

      const result = quotaService.ingestDshPush(parsed);
      if (!result || !result.ok) {
        sendJson(400, { ok: false });
        return;
      }

      sendJson(200, { ok: true });
    });
  });

  return server;
}

module.exports = {
  AgentQuotaService,
  WHITELIST_IDS,
  DSH_DEFAULT_PORT,
  DSH_PUSH_PATH,
  DSH_MAX_BODY_BYTES,
  DSH_RECENT_WINDOW_MS,
  DSH_MAX_CACHE_TTL_MS,
  DSH_LOOPBACK_ORIGIN_RE,
  DSH_APP_ORIGIN,
  isAllowedLoopbackOrigin,
  formatResetCountdown,
  parseAntigravityQuotaResponse,
  extractCodexRateLimitsFromText,
  parseDeepSeekBalancePayload,
  validateAndSanitizeDshPushPayload,
  formatDshQuotaEntry,
  writeDshSnapshotAtomic,
  createDshLoopbackServer,
};
