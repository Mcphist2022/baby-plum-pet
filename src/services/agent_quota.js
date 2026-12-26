/**
 * 糖梅宝宝桌宠 · 3-Agent 动态活跃额度只读采集服务（M5.1 重构，仅主进程加载）
 *
 * 单一职责：
 *   - 严格限定 3 个白名单对象：反重力（antigravity）、Codex（codex）、DeepSeek Harness（deepseek）。
 *   - 严格按需动态返回活跃列表：仅返回当前实际运行且有有效数据的 Agent，绝不构造固定三槽或“未运行”占位行。
 *   - 安全红线：x-codeium-csrf-token / DEEPSEEK_API_KEY 等凭据仅在函数局部内存中短暂使用，
 *     严禁打印日志、严禁落盘、严禁放入返回值或下发给渲染层。
 *   - 异常隔离：Promise.allSettled 并发 + 单项超时 + 短缓存；任一源离线或异常均静默隔离降级。
 *   - 保留本地 127.0.0.1 / JSON 兜底口（仅接受白名单 3-Agent）。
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

// ======================== 3. DeepSeek Harness ========================

function formatCurrencySymbol(currency) {
  const cur = String(currency || '').toUpperCase();
  if (cur === 'CNY' || cur === 'RMB') return '¥';
  if (cur === 'USD') return '$';
  return cur ? `${cur} ` : '¥';
}

function parseDeepSeekBalancePayload(payload) {
  if (!payload || typeof payload !== 'object') return null;

  // 1. DeepSeek Harness Host account.getBalance: { wallets: [{ currency, balance }], bonusWallets: [...] }
  if (Array.isArray(payload.wallets) || Array.isArray(payload.bonusWallets)) {
    const totalsByCur = new Map();
    const accumulate = (list) => {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i += 1) {
        const w = list[i];
        if (!w || typeof w !== 'object') continue;
        const val = Number(w.balance);
        if (!Number.isFinite(val)) continue;
        const cur = String(w.currency || 'CNY').toUpperCase();
        totalsByCur.set(cur, (totalsByCur.get(cur) || 0) + val);
      }
    };
    accumulate(payload.wallets);
    accumulate(payload.bonusWallets);
    if (totalsByCur.size > 0) {
      const lines = [];
      for (const [cur, total] of totalsByCur.entries()) {
        lines.push({
          label: '当前余额',
          pct: null,
          valueText: `${formatCurrencySymbol(cur)}${total.toFixed(2)}`,
          resetText: '',
        });
      }
      return { id: 'deepseek', name: 'DeepSeek', lines };
    }
  }

  // 2. Official DeepSeek API /user/balance: { is_available: true, balance_infos: [{ currency, total_balance }] }
  if (Array.isArray(payload.balance_infos) && payload.balance_infos.length > 0) {
    const lines = [];
    for (let i = 0; i < payload.balance_infos.length; i += 1) {
      const info = payload.balance_infos[i];
      if (!info || typeof info !== 'object') continue;
      const val = Number(info.total_balance);
      if (!Number.isFinite(val)) continue;
      lines.push({
        label: '当前余额',
        pct: null,
        valueText: `${formatCurrencySymbol(info.currency)}${val.toFixed(2)}`,
        resetText: '',
      });
    }
    if (lines.length > 0) {
      return { id: 'deepseek', name: 'DeepSeek', lines };
    }
  }

  // 3. Direct simple shape: { balance: 12.34, currency?: 'CNY' }
  if (payload.balance !== undefined && payload.balance !== null) {
    const val = Number(payload.balance);
    if (Number.isFinite(val)) {
      return {
        id: 'deepseek',
        name: 'DeepSeek',
        lines: [
          {
            label: '当前余额',
            pct: null,
            valueText: `${formatCurrencySymbol(payload.currency)}${val.toFixed(2)}`,
            resetText: '',
          },
        ],
      };
    }
  }

  return null;
}

async function probeDeepSeekHarness(deps) {
  const { httpRequest, processSnapshot, timeoutMs, env, dshPort = 3080 } = deps;

  const hasDshProcess =
    Boolean(processSnapshot && processSnapshot.names) &&
    Array.from(processSnapshot.names).some((n) => n === 'dsh.exe' || n === 'dsh' || n.includes('deepseek'));

  // 1. 优先尝试 DeepSeek Harness 本地回环服务（仅 127.0.0.1）
  const localPaths = ['/api/account/balance', '/account/balance', '/balance'];
  for (let i = 0; i < localPaths.length; i += 1) {
    try {
      const res = await httpRequest({
        protocol: 'http:',
        hostname: '127.0.0.1',
        port: dshPort,
        path: localPaths[i],
        method: 'GET',
        timeoutMs: Math.min(timeoutMs, 800),
      });
      if (res && res.statusCode >= 200 && res.statusCode < 300 && typeof res.body === 'string') {
        const parsed = parseDeepSeekBalancePayload(JSON.parse(res.body));
        if (parsed) return parsed;
      }
    } catch (_err) {
      if (i === 0) break; // 端口未监听时不再重复探测
    }
  }

  // 2. 仅当检测到 dsh 正在运行且本机环境变量配置了 DEEPSEEK_API_KEY 时读取官方余额接口（密钥仅内存使用）
  const apiKey = env && typeof env.DEEPSEEK_API_KEY === 'string' ? env.DEEPSEEK_API_KEY.trim() : '';
  if (hasDshProcess && apiKey.length > 0) {
    try {
      const res = await httpRequest({
        protocol: 'https:',
        hostname: 'api.deepseek.com',
        port: 443,
        path: '/user/balance',
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        timeoutMs,
      });
      if (res && res.statusCode >= 200 && res.statusCode < 300 && typeof res.body === 'string') {
        const parsed = parseDeepSeekBalancePayload(JSON.parse(res.body));
        if (parsed) return parsed;
      }
    } catch (_err) {
      /* 静默降级 */
    }
  }

  return null;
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
  if (id === 'deepseek' && (raw.wallets || raw.balance_infos || raw.balance !== undefined)) {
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

  const defaultName = id === 'antigravity' ? '反重力' : id === 'codex' ? 'Codex' : 'DeepSeek';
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
    this._dshPort = Number.isSafeInteger(options.dshPort) ? options.dshPort : 3080;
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

  clearCache() {
    this._cachedSnapshot = null;
    this._cachedAt = 0;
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
      dshPort: this._dshPort,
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

module.exports = {
  AgentQuotaService,
  WHITELIST_IDS,
  formatResetCountdown,
  parseAntigravityQuotaResponse,
  extractCodexRateLimitsFromText,
  parseDeepSeekBalancePayload,
};
