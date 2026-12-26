'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const {
  AgentQuotaService,
  DSH_PUSH_PATH,
  DSH_MAX_BODY_BYTES,
  DSH_LOOPBACK_ORIGIN_RE,
  DSH_APP_ORIGIN,
  isAllowedLoopbackOrigin,
  validateAndSanitizeDshPushPayload,
  createDshLoopbackServer,
} = require('../src/services/agent_quota.js');

const ROOT = path.join(__dirname, '..');
const BRIDGE_DIR = path.join(ROOT, 'tools', 'dsh-balance-bridge');

function loadBridgeClientInSandbox(overrides = {}) {
  const clientSrc = fs.readFileSync(path.join(BRIDGE_DIR, 'client.js'), 'utf8');
  let registered = null;
  const timers = { timeouts: [], intervals: [], clearedTimeouts: [], clearedIntervals: [] };
  let nextTimerId = 1;
  const docListeners = new Map();
  const winListeners = new Map();
  const debugLogs = [];
  const warnLogs = [];
  const errorLogs = [];

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          registered = spec;
        },
      },
      addEventListener(ev, fn) {
        if (!winListeners.has(ev)) winListeners.set(ev, new Set());
        winListeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) {
        if (winListeners.has(ev)) winListeners.get(ev).delete(fn);
      },
    },
    document: {
      visibilityState: 'visible',
      addEventListener(ev, fn) {
        if (!docListeners.has(ev)) docListeners.set(ev, new Set());
        docListeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) {
        if (docListeners.has(ev)) docListeners.get(ev).delete(fn);
      },
    },
    console: {
      debug(...args) {
        debugLogs.push(args.join(' '));
      },
      warn(...args) {
        warnLogs.push(args.join(' '));
      },
      error(...args) {
        errorLogs.push(args.join(' '));
      },
    },
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.timeouts.push({ id, fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.clearedTimeouts.push(id);
    },
    setInterval(fn, delay) {
      const id = nextTimerId++;
      timers.intervals.push({ id, fn, delay });
      return id;
    },
    clearInterval(id) {
      timers.clearedIntervals.push(id);
    },
    fetch: overrides.fetch || (async () => ({ ok: true, status: 200 })),
    Date: overrides.Date || Date,
  };

  vm.runInNewContext(clientSrc, sandbox, { filename: 'client.js' });
  assert.ok(registered && typeof registered.factory === 'function', 'client.js must call __ModuleLoader__.load');
  const plugin = registered.factory();
  return { registered, plugin, timers, docListeners, winListeners, debugLogs, warnLogs, errorLogs, sandbox };
}

test('DSH-Bridge-1 回环 CORS 白名单与 OPTIONS 预检（允许 127.0.0.1/localhost，拒绝公网 Origin 且不回传 ACAO）', async () => {
  assert.equal(DSH_LOOPBACK_ORIGIN_RE.test('http://127.0.0.1:54321'), true);
  assert.equal(isAllowedLoopbackOrigin('http://127.0.0.1:54321'), true);
  assert.equal(isAllowedLoopbackOrigin('http://127.0.0.1'), true);
  assert.equal(isAllowedLoopbackOrigin('https://localhost:3000'), true);
  assert.equal(isAllowedLoopbackOrigin('http://localhost'), true);
  assert.equal(isAllowedLoopbackOrigin('https://evil.example'), false);
  assert.equal(isAllowedLoopbackOrigin('http://127.0.0.1.evil.example'), false);
  assert.equal(isAllowedLoopbackOrigin('http://localhost.evil.example:8080'), false);
  assert.equal(isAllowedLoopbackOrigin('http://192.168.1.10:54321'), false);
  assert.equal(isAllowedLoopbackOrigin(''), false);
  assert.equal(isAllowedLoopbackOrigin(null), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-dsh-cors-'));
  const cachePath = path.join(tmpDir, 'dsh_quota_cache.json');
  const fixedNow = 1790000100000;
  const svc = new AgentQuotaService({
    homedir: tmpDir,
    dshCachePath: cachePath,
    now: () => fixedNow,
    isPidAlive: () => false,
    listProcessNames: async () => ({ names: new Set(), pidsByName: new Map() }),
  });

  const server = createDshLoopbackServer({ quotaService: svc });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const sendReq = (method, reqPath, headers = {}, body = null) =>
    new Promise((resolve, reject) => {
      const bodyBuf = body === null ? null : Buffer.from(String(body), 'utf8');
      const finalHeaders = Object.assign({}, headers);
      if (bodyBuf !== null) {
        finalHeaders['Content-Length'] = bodyBuf.length;
      }
      const req = http.request(
        { hostname: '127.0.0.1', port, path: reqPath, method, headers: finalHeaders },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            })
          );
        }
      );
      req.on('error', reject);
      if (bodyBuf !== null) req.write(bodyBuf);
      req.end();
    });

  try {
    // 1. 合法回环 Origin 的 OPTIONS 预检 -> 204 + 完整 CORS 响应头
    const optOk = await sendReq('OPTIONS', DSH_PUSH_PATH, {
      Origin: 'http://127.0.0.1:54321',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
    });
    assert.equal(optOk.statusCode, 204);
    assert.equal(optOk.headers['access-control-allow-origin'], 'http://127.0.0.1:54321');
    assert.equal(optOk.headers['access-control-allow-methods'], 'POST, OPTIONS');
    assert.equal(optOk.headers['access-control-allow-headers'], 'Content-Type');
    assert.equal(optOk.headers['access-control-max-age'], '600');

    // 2. localhost Origin 的 OPTIONS 预检同样放行
    const optLocalhost = await sendReq('OPTIONS', DSH_PUSH_PATH, {
      Origin: 'http://localhost:41234',
    });
    assert.equal(optLocalhost.statusCode, 204);
    assert.equal(optLocalhost.headers['access-control-allow-origin'], 'http://localhost:41234');

    // 3. 合法回环 Origin 的 POST -> 200 + ACAO + 正常原子落盘
    const validBody = JSON.stringify({
      schema: 1,
      ts: fixedNow,
      status: 'ready',
      wallets: [{ currency: 'CNY', balance: '25.50' }],
      bonusWallets: [{ currency: 'CNY', balance: '3.20' }],
    });
    const postOk = await sendReq(
      'POST',
      DSH_PUSH_PATH,
      { Origin: 'http://127.0.0.1:54321', 'Content-Type': 'application/json' },
      validBody
    );
    assert.equal(postOk.statusCode, 200);
    assert.equal(postOk.headers['access-control-allow-origin'], 'http://127.0.0.1:54321');
    assert.equal(fs.existsSync(cachePath), true);
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    assert.equal(saved.wallets[0].balance, '25.50');

    // 4. 无 Origin 的本地 curl POST 依然正常放行且不回传 ACAO
    const postCurl = await sendReq('POST', DSH_PUSH_PATH, { 'Content-Type': 'application/json' }, validBody);
    assert.equal(postCurl.statusCode, 200);
    assert.equal(postCurl.headers['access-control-allow-origin'], undefined);

    // 5. 非回环公网 Origin: OPTIONS 与 POST 一律拒绝且严禁回传 Access-Control-Allow-Origin，也不得污染缓存
    const optEvil = await sendReq('OPTIONS', DSH_PUSH_PATH, { Origin: 'https://evil.example' });
    assert.equal(optEvil.statusCode, 403);
    assert.equal(optEvil.headers['access-control-allow-origin'], undefined);

    const postEvil = await sendReq(
      'POST',
      DSH_PUSH_PATH,
      { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      JSON.stringify({
        schema: 1,
        ts: fixedNow + 1000,
        status: 'ready',
        wallets: [{ currency: 'CNY', balance: '9999.00' }],
      })
    );
    assert.equal(postEvil.statusCode, 403);
    assert.equal(postEvil.headers['access-control-allow-origin'], undefined);
    assert.equal(svc.getDshState().wallets[0].balance, '25.50', 'evil origin must not mutate quota state');

    // 6. 合法回环 Origin 下仍保留 16KB 体积上限与 400 Schema 校验
    const postTooBig = await sendReq(
      'POST',
      DSH_PUSH_PATH,
      { Origin: 'http://127.0.0.1:54321', 'Content-Type': 'application/json' },
      JSON.stringify({
        schema: 1,
        ts: fixedNow,
        status: 'ready',
        wallets: [{ currency: 'CNY', balance: '1.00' }],
        pad: 'a'.repeat(DSH_MAX_BODY_BYTES + 64),
      })
    );
    assert.equal(postTooBig.statusCode, 400);
    assert.equal(postTooBig.headers['access-control-allow-origin'], 'http://127.0.0.1:54321');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DSH-Bridge-2 插件包静态结构、唯一 ID 不冲突与零敏感词/凭据读取核查', () => {
  const pkgPath = path.join(BRIDGE_DIR, 'package.json');
  const patchPath = path.join(BRIDGE_DIR, 'cordis.patch.yml');
  const indexPath = path.join(BRIDGE_DIR, 'index.js');
  const clientPath = path.join(BRIDGE_DIR, 'client.js');
  const installerPath = path.join(BRIDGE_DIR, 'install_to_dsh.ps1');
  const readmePath = path.join(BRIDGE_DIR, 'README.md');

  for (const p of [pkgPath, patchPath, indexPath, clientPath, installerPath, readmePath]) {
    assert.equal(fs.existsSync(p), true, `missing bridge file: ${p}`);
  }

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, '@local/baby-plum-balance-bridge');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.dsh.client.immediately, true);
  assert.equal('inject' in pkg.dsh.client, false, 'headless bridge must not inject sidebar UI module');

  const patchYml = fs.readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n').trimEnd();
  assert.equal(
    patchYml,
    "- insert:\n    - id: baby-plum-balance-bridge\n      name: '@local/baby-plum-balance-bridge'"
  );
  assert.equal(patchYml.includes('id: balance-viewer'), false, 'id must not conflict with balance-viewer');

  const indexJs = fs.readFileSync(indexPath, 'utf8');
  assert.match(indexJs, /export\s+function\s+apply\s*\(\s*\)\s*\{\s*\}/);

  const clientJs = fs.readFileSync(clientPath, 'utf8');
  assert.match(clientJs, /window\.__ModuleLoader__\.load\s*\(/);
  assert.equal(clientJs.includes("id: '@local/baby-plum-balance-bridge'"), true);
  assert.equal(clientJs.includes('slots'), false, 'headless bridge must never touch UI slots');
  assert.equal(clientJs.includes('console.error'), false, 'headless bridge must never spam console.error');
  assert.equal(/^\s*export\s/m.test(clientJs), false, 'client.js must remain classic browser script without top-level export');

  // 静态安全红线：插件源码严禁出现任何凭据/Token/Cookie 文件读取或敏感关键词
  for (const rel of ['package.json', 'cordis.patch.yml', 'index.js', 'client.js']) {
    const content = fs.readFileSync(path.join(BRIDGE_DIR, rel), 'utf8');
    for (const forbidden of [
      '.credentials.yaml',
      '.anonymous-user-id',
      'document.cookie',
      'localStorage',
      'sessionStorage',
      'Authorization',
      'fs.readFile',
    ]) {
      assert.equal(content.includes(forbidden), false, `${rel} must not contain ${forbidden}`);
    }
  }
});

test('DSH-Bridge-3 buildSanitizedPushPayload 白名单脱敏、生命周期推送与静默降级', async () => {
  const fetchCalls = [];
  let failFetch = false;
  let fakeNow = 1790001000000;
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(fakeNow);
      else super(...args);
    }
    static now() {
      return fakeNow;
    }
  }

  const { registered, plugin, timers, docListeners, winListeners, debugLogs, warnLogs, errorLogs, sandbox } =
    loadBridgeClientInSandbox({
      Date: FakeDate,
      fetch: async (url, init) => {
        fetchCalls.push({ url, init });
        if (failFetch) throw new Error('ECONNREFUSED');
        return { ok: true, status: 200 };
      },
    });

  assert.equal(registered.id, '@local/baby-plum-balance-bridge');
  assert.deepEqual([...plugin.inject], ['remote', 'remote.account', 'locale']);

  // 1. 纯函数 buildSanitizedPushPayload 严格白名单脱敏（兼容 result.value 与 detail 两种入参）
  const dirtyBalanceValue = {
    status: 'ready',
    secretMeta: 'SHOULD_NOT_PASS',
    value: {
      wallets: [
        { currency: 'cny', balance: '18.50', walletId: 'w-secret-1', extra: 'drop' },
        { currency: 'USD', balance: 4.5, owner: 'secret-owner' },
        { currency: 'CNY', balance: '-5.00' },
        { currency: 'INVALID_CURR_NAME', balance: '1.00' },
      ],
      bonusWallets: [
        { currency: 'CNY', balance: '2.00', campaignToken: 'drop-me' },
      ],
      uid: 'uid-999',
      cookie: 'session-secret',
      token: 'bearer-secret',
    },
  };

  const sanitized = plugin.buildSanitizedPushPayload(dirtyBalanceValue, fakeNow);
  assert.deepEqual(Object.keys(sanitized).sort(), ['bonusWallets', 'schema', 'status', 'ts', 'wallets']);
  assert.deepEqual(JSON.parse(JSON.stringify(sanitized)), {
    schema: 1,
    ts: fakeNow,
    status: 'ready',
    wallets: [
      { currency: 'CNY', balance: '18.50' },
      { currency: 'USD', balance: '4.50' },
    ],
    bonusWallets: [{ currency: 'CNY', balance: '2.00' }],
  });
  const serialized = JSON.stringify(sanitized);
  assert.equal(serialized.includes('secret'), false);
  assert.equal(serialized.includes('uid-999'), false);
  assert.equal(serialized.includes('drop'), false);

  // 可直接通过服务端白名单 Schema 校验
  const serverValidated = validateAndSanitizeDshPushPayload(sanitized, fakeNow);
  assert.ok(serverValidated && serverValidated.wallets.length === 2);

  // 非 ready / 空钱包 / 非法入参返回 null（禁止推送空钱包覆盖服务端有效余额）
  assert.equal(plugin.buildSanitizedPushPayload({ status: 'unavailable' }, fakeNow), null);
  assert.equal(plugin.buildSanitizedPushPayload({ status: 'ready', wallets: [] }, fakeNow), null);
  assert.equal(plugin.buildSanitizedPushPayload(null, fakeNow), null);

  // 2. apply(ctx) 启动延迟 3s、成功后 3 分钟调度、失败 18s 短重试、visibilitychange/focus 补推、console.warn 与卸载清理
  let capturedMeta = null;
  let cleanupFn = null;
  const mockCtx = {
    remote: {
      account: {
        getState: async () => ({ ok: true, value: { status: 'credential-stored' } }),
        getBalance: async (meta) => {
          capturedMeta = meta;
          return { ok: true, value: dirtyBalanceValue };
        },
      },
    },
    locale: {
      getSnapshot: () => ({ active: 'zh-CN' }),
    },
    effect(fn) {
      cleanupFn = fn();
    },
  };

  plugin.apply(mockCtx);
  assert.equal(timers.timeouts.length, 1);
  assert.equal(timers.timeouts[0].delay, 3000);
  assert.equal(docListeners.get('visibilitychange').size, 1);
  assert.equal(winListeners.get('focus').size, 1);

  // 触发首次 3s 推送 -> 成功后切回 3 分钟周期
  timers.timeouts[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'http://127.0.0.1:17821/api/v1/quota/deepseek-harness');
  assert.equal(fetchCalls[0].init.method, 'POST');
  assert.equal(capturedMeta.locale, 'zh-CN');
  assert.equal(typeof capturedMeta.timezoneOffsetSeconds, 'number');
  assert.equal(JSON.parse(fetchCalls[0].init.body).wallets[0].balance, '18.50');
  assert.equal(timers.timeouts[timers.timeouts.length - 1].delay, 3 * 60 * 1000);

  // visibilitychange 距上次成功 <60s -> 不重复推送
  const onVis = [...docListeners.get('visibilitychange')][0];
  fakeNow += 30 * 1000;
  sandbox.document.visibilityState = 'visible';
  onVis();
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls.length, 1);

  // visibilitychange 距上次成功 >=60s -> 自动补推一次
  fakeNow += 35 * 1000;
  onVis();
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls.length, 2);

  // 桌宠离线：切为 18s 短间隔重试（15-20s），关键失败走 console.warn（0 行 console.error）
  failFetch = true;
  const warnBeforeOffline = warnLogs.length;
  timers.timeouts[timers.timeouts.length - 1].fn();
  await new Promise((r) => setImmediate(r));
  const retryDelay = timers.timeouts[timers.timeouts.length - 1].delay;
  assert.ok(retryDelay >= 15000 && retryDelay <= 20000, `expected 15-20s retry delay, got ${retryDelay}`);
  assert.equal(warnLogs.length, warnBeforeOffline + 1);
  assert.equal(errorLogs.length, 0);

  // 失败态窗口重新聚焦 -> 立即补推（无需等 60s），成功后恢复 3 分钟周期
  failFetch = false;
  const onFocus = [...winListeners.get('focus')][0];
  onFocus();
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls.length, 4);
  assert.equal(timers.timeouts[timers.timeouts.length - 1].delay, 3 * 60 * 1000);

  // 插件卸载：完整清理定时器与 visibilitychange/focus 监听
  assert.equal(typeof cleanupFn, 'function');
  const latestTimerId = timers.timeouts[timers.timeouts.length - 1].id;
  cleanupFn();
  assert.ok(timers.clearedTimeouts.includes(latestTimerId));
  assert.equal(docListeners.get('visibilitychange').size, 0);
  assert.equal(winListeners.get('focus').size, 0);
  assert.ok(debugLogs.length >= 1);

  // 3. ctx.remote.account getter 抛异常时必须在 try/catch 内安全吞掉（零未捕获 rejection）
  const throwingEnv = loadBridgeClientInSandbox({ Date: FakeDate });
  let throwCleanup = null;
  throwingEnv.plugin.apply({
    remote: {
      get account() {
        throw new Error('remote.account not ready');
      },
    },
    effect(fn) {
      throwCleanup = fn();
    },
  });
  throwingEnv.timers.timeouts[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(throwingEnv.errorLogs.length, 0);
  assert.equal(throwingEnv.warnLogs.length, 1);
  if (throwCleanup) throwCleanup();
});

test('DSH-Bridge-5 agent_quota 缓存 10 分钟硬 TTL、防空 wallets 覆盖、写盘失败告警与 balance_infos 解析兜底', async () => {
  const {
    DSH_MAX_CACHE_TTL_MS,
    parseDeepSeekBalancePayload,
    writeDshSnapshotAtomic,
  } = require('../src/services/agent_quota.js');

  assert.equal(DSH_MAX_CACHE_TTL_MS, 10 * 60 * 1000);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-dsh-ttl-'));
  const cachePath = path.join(tmpDir, 'dsh_quota_cache.json');
  let nowMs = 1790005000000;

  try {
    const svc = new AgentQuotaService({
      homedir: tmpDir,
      dshCachePath: cachePath,
      now: () => nowMs,
      isPidAlive: () => false,
      listProcessNames: async () => ({
        names: new Set(['deepseek harness.exe']),
        pidsByName: new Map(),
      }),
    });

    // 1. 写入有效余额后，拒绝 status='ready' 的空 wallets: [] 覆盖已有有效余额
    assert.equal(
      svc.ingestDshPush(
        {
          schema: 1,
          ts: nowMs,
          status: 'ready',
          wallets: [{ currency: 'CNY', balance: '66.66' }],
          bonusWallets: [],
        },
        nowMs
      ).ok,
      true
    );
    const emptyReject = svc.ingestDshPush(
      {
        schema: 1,
        ts: nowMs + 1000,
        status: 'ready',
        wallets: [],
        bonusWallets: [],
      },
      nowMs + 1000
    );
    assert.equal(emptyReject.ok, false);
    assert.equal(emptyReject.statusCode, 400);
    assert.equal(svc.getDshState().wallets[0].balance, '66.66');

    // 2. 即使 DSH 进程存活，超过 10 分钟最大 TTL 后绝不再展示历史假余额
    nowMs += 9 * 60 * 1000;
    const withinTtl = await svc.getActiveAgents({ force: true });
    assert.equal(withinTtl.agents.length, 1);
    assert.equal(withinTtl.agents[0].lines[0].valueText, 'CNY 66.66');

    nowMs += 2 * 60 * 1000; // 总计 11 分钟 > 10 分钟 TTL
    const expired = await svc.getActiveAgents({ force: true });
    assert.deepEqual(expired.agents, [], 'cache past 10m TTL must NOT display stale balance even if DSH process is alive');

    // 3. writeDshSnapshotAtomic 失败时记录 console.warn，不静默吞错
    const origWarn = console.warn;
    const capturedWarns = [];
    console.warn = (...args) => capturedWarns.push(args.join(' '));
    try {
      const okWrite = writeDshSnapshotAtomic(
        {
          mkdirSync() {},
          writeFileSync() {
            throw new Error('disk full');
          },
          renameSync() {},
          unlinkSync() {},
        },
        cachePath,
        { schema: 1, ts: nowMs, receivedAt: nowMs, status: 'ready', wallets: [], bonusWallets: [] }
      );
      assert.equal(okWrite, false);
      assert.ok(capturedWarns.some((w) => w.includes('disk full')));
    } finally {
      console.warn = origWarn;
    }

    // 4. parseDeepSeekBalancePayload 完整支持 balance_infos / total_balance / granted_balance / topped_up_balance
    const parsedInfos = parseDeepSeekBalancePayload({
      is_available: true,
      balance_infos: [
        {
          currency: 'CNY',
          total_balance: '18.50',
          granted_balance: '2.00',
          topped_up_balance: '16.50',
        },
      ],
    });
    assert.ok(parsedInfos && parsedInfos.id === 'deepseek');
    assert.deepEqual(parsedInfos.lines, [
      { label: '当前余额', pct: null, valueText: 'CNY 16.50 (+2.00)', resetText: '' },
    ]);

    const parsedTotalOnly = parseDeepSeekBalancePayload({
      currency: 'USD',
      total_balance: '12.00',
      granted_balance: '0.00',
    });
    assert.ok(parsedTotalOnly && parsedTotalOnly.lines[0].valueText === 'USD 12.00');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DSH-Bridge-4 install_to_dsh.ps1 干跑(-WhatIf)、幂等挂载、自动备份与无痕卸载（隔离临时目录）', () => {
  if (process.platform !== 'win32') return;

  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-dsh-profile-'));
  const installer = path.join(BRIDGE_DIR, 'install_to_dsh.ps1');
  const pkgPath = path.join(tmpProfile, 'package.json');
  const cordisYmlPath = path.join(tmpProfile, 'cordis.yml');
  const junctionPath = path.join(tmpProfile, 'node_modules', '@local', 'baby-plum-balance-bridge');

  const initialPkg = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {
      '@local/balance-viewer': 'link:D:/existing/balance-viewer',
    },
    dsh: {
      profile: {
        bundles: ['@local/balance-viewer'],
      },
    },
  };
  const initialCordisYml = 'plugins:\n  - id: balance-viewer\n';

  try {
    fs.writeFileSync(pkgPath, `${JSON.stringify(initialPkg, null, 2)}\n`, 'utf8');
    fs.writeFileSync(cordisYmlPath, initialCordisYml, 'utf8');

    const runPs = (extraArgs) =>
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installer, '-DshProfileDir', tmpProfile, ...extraArgs],
        { encoding: 'utf8' }
      );

    // 1. -WhatIf 干跑：不改动 package.json、不建 .bak、不建 junction
    const whatIfOut = runPs(['-WhatIf']);
    assert.match(whatIfOut, /Mode: INSTALL/);
    assert.equal(fs.existsSync(junctionPath), false);
    assert.equal(fs.readdirSync(tmpProfile).some((f) => f.endsWith('.bak')), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(pkgPath, 'utf8')), initialPkg);

    // 2. 真实安装：创建备份 + 创建 junction + 写入 dependencies 与 bundles，不动 cordis.yml 与 balance-viewer
    const installOut = runPs([]);
    assert.match(installOut, /Created junction/);
    assert.equal(fs.existsSync(junctionPath), true);
    assert.equal(fs.lstatSync(junctionPath).isSymbolicLink(), true);
    assert.equal(fs.existsSync(path.join(junctionPath, 'client.js')), true);
    assert.equal(fs.readdirSync(tmpProfile).some((f) => f.endsWith('.bak')), true);

    const installedPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert.equal(installedPkg.dependencies['@local/balance-viewer'], 'link:D:/existing/balance-viewer');
    assert.match(installedPkg.dependencies['@local/baby-plum-balance-bridge'], /^link:.*\/tools\/dsh-balance-bridge$/);
    assert.deepEqual(installedPkg.dsh.profile.bundles, [
      '@local/balance-viewer',
      '@local/baby-plum-balance-bridge',
    ]);
    assert.equal(fs.readFileSync(cordisYmlPath, 'utf8'), initialCordisYml);

    // 3. 重复安装幂等性：不重复追加 bundles，跳过更新
    const idempotentOut = runPs([]);
    assert.match(idempotentOut, /\[SKIP\] Junction already points/);
    assert.match(idempotentOut, /\[SKIP\] package\.json already up to date/);
    const afterSecond = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert.deepEqual(afterSecond.dsh.profile.bundles, [
      '@local/balance-viewer',
      '@local/baby-plum-balance-bridge',
    ]);

    // 4. 一键无痕卸载：移除 junction 且绝不误删源目录，恢复 package.json 并保留 balance-viewer 与 cordis.yml
    const uninstallOut = runPs(['-Uninstall']);
    assert.match(uninstallOut, /Removed junction/);
    assert.equal(fs.existsSync(junctionPath), false);
    assert.equal(fs.existsSync(path.join(BRIDGE_DIR, 'client.js')), true, 'uninstall must never delete source files');

    const afterUninstall = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert.equal('@local/baby-plum-balance-bridge' in afterUninstall.dependencies, false);
    assert.equal(afterUninstall.dependencies['@local/balance-viewer'], 'link:D:/existing/balance-viewer');
    assert.deepEqual(afterUninstall.dsh.profile.bundles, ['@local/balance-viewer']);
    assert.equal(fs.readFileSync(cordisYmlPath, 'utf8'), initialCordisYml);
  } finally {
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  }
});

test('DSH-Bridge-6 dsh-app://app Origin 白名单、PNA 预检、真实回环落盘与 getActiveAgents 端到端验证', async () => {
  assert.equal(DSH_APP_ORIGIN, 'dsh-app://app');
  assert.equal(isAllowedLoopbackOrigin('dsh-app://app'), true);
  assert.equal(isAllowedLoopbackOrigin('dsh-app://app/'), false);
  assert.equal(isAllowedLoopbackOrigin('dsh-app://app:17821'), false);
  assert.equal(isAllowedLoopbackOrigin('dsh-app://other'), false);
  assert.equal(isAllowedLoopbackOrigin('dsh-app://app.evil.example'), false);
  assert.equal(isAllowedLoopbackOrigin('DSH-APP://app'), false);
  assert.equal(isAllowedLoopbackOrigin('*'), false);
  assert.equal(isAllowedLoopbackOrigin('null'), false);
  assert.equal(isAllowedLoopbackOrigin(null), false);
  assert.equal(isAllowedLoopbackOrigin('https://evil.example'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-dsh-app-origin-'));
  const cachePath = path.join(tmpDir, 'dsh_quota_cache.json');
  const fixedNow = 1790010000000;
  const svc = new AgentQuotaService({
    homedir: tmpDir,
    dshCachePath: cachePath,
    now: () => fixedNow,
    isPidAlive: () => false,
    listProcessNames: async () => ({ names: new Set(), pidsByName: new Map() }),
  });

  const server = createDshLoopbackServer({ quotaService: svc });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const sendReq = (method, reqPath, headers = {}, body = null) =>
    new Promise((resolve, reject) => {
      const bodyBuf = body === null ? null : Buffer.from(String(body), 'utf8');
      const finalHeaders = Object.assign({}, headers);
      if (bodyBuf !== null) {
        finalHeaders['Content-Length'] = bodyBuf.length;
      }
      const req = http.request(
        { hostname: '127.0.0.1', port, path: reqPath, method, headers: finalHeaders },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            })
          );
        }
      );
      req.on('error', reject);
      if (bodyBuf !== null) req.write(bodyBuf);
      req.end();
    });

  try {
    // 1. Origin: dsh-app://app + PNA 请求头 -> OPTIONS 返回 204 与完整 CORS + PNA 响应头
    const optPna = await sendReq('OPTIONS', DSH_PUSH_PATH, {
      Origin: 'dsh-app://app',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
      'Access-Control-Request-Private-Network': 'true',
    });
    assert.equal(optPna.statusCode, 204);
    assert.equal(optPna.headers['access-control-allow-origin'], 'dsh-app://app');
    assert.equal(optPna.headers['access-control-allow-methods'], 'POST, OPTIONS');
    assert.equal(optPna.headers['access-control-allow-headers'], 'Content-Type');
    assert.equal(optPna.headers.vary, 'Origin');
    assert.equal(optPna.headers['access-control-allow-private-network'], 'true');

    // 2. 不携带 PNA 请求头时不额外下发 Access-Control-Allow-Private-Network
    const optNoPna = await sendReq('OPTIONS', DSH_PUSH_PATH, {
      Origin: 'dsh-app://app',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
    });
    assert.equal(optNoPna.statusCode, 204);
    assert.equal(optNoPna.headers['access-control-allow-origin'], 'dsh-app://app');
    assert.equal(optNoPna.headers.vary, 'Origin');
    assert.equal(optNoPna.headers['access-control-allow-private-network'], undefined);

    // 3. POST /api/v1/quota/deepseek-harness (Origin: dsh-app://app) -> 200、原子落盘且 getActiveAgents 读出余额
    const pushPayload = JSON.stringify({
      schema: 1,
      ts: fixedNow,
      status: 'ready',
      wallets: [{ currency: 'CNY', balance: '42.80' }],
      bonusWallets: [{ currency: 'CNY', balance: '1.50' }],
    });
    const postOk = await sendReq(
      'POST',
      DSH_PUSH_PATH,
      {
        Origin: 'dsh-app://app',
        'Content-Type': 'application/json',
      },
      pushPayload
    );
    assert.equal(postOk.statusCode, 200);
    assert.equal(postOk.headers['access-control-allow-origin'], 'dsh-app://app');
    assert.equal(postOk.headers.vary, 'Origin');
    assert.equal(fs.existsSync(cachePath), true);

    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    assert.deepEqual(saved.wallets, [{ currency: 'CNY', balance: '42.80' }]);
    assert.deepEqual(saved.bonusWallets, [{ currency: 'CNY', balance: '1.50' }]);

    const snap = await svc.getActiveAgents({ force: true });
    assert.deepEqual(
      snap.agents.map((a) => a.id),
      ['deepseek']
    );
    assert.deepEqual(snap.agents[0].lines, [
      { label: '当前余额', pct: null, valueText: 'CNY 42.80 (+1.50)', resetText: '' },
    ]);

    // 4. 严格拦截非白名单 Origin（https://evil.example、null、伪造 dsh-app 子路径）均返回 403 且绝不回传 ACAO / PNA
    for (const badOrigin of ['https://evil.example', 'null', 'dsh-app://other']) {
      const optBad = await sendReq('OPTIONS', DSH_PUSH_PATH, {
        Origin: badOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
        'Access-Control-Request-Private-Network': 'true',
      });
      assert.equal(optBad.statusCode, 403, `OPTIONS must reject ${badOrigin}`);
      assert.equal(optBad.headers['access-control-allow-origin'], undefined);
      assert.equal(optBad.headers['access-control-allow-private-network'], undefined);

      const postBad = await sendReq(
        'POST',
        DSH_PUSH_PATH,
        {
          Origin: badOrigin,
          'Content-Type': 'application/json',
        },
        JSON.stringify({
          schema: 1,
          ts: fixedNow + 1000,
          status: 'ready',
          wallets: [{ currency: 'CNY', balance: '9999.99' }],
        })
      );
      assert.equal(postBad.statusCode, 403, `POST must reject ${badOrigin}`);
      assert.equal(postBad.headers['access-control-allow-origin'], undefined);
    }

    // 确认缓存未被非法 Origin 污染
    const savedAfterBad = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    assert.equal(savedAfterBad.wallets[0].balance, '42.80');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DSH-Bridge-7 真实 DSH getBalance 返回层级端到端链路 + 科学计数法/简写小数/纯赠金/非法值边界全覆盖', async () => {
  const fixedNow = 1790020000000;
  const { plugin } = loadBridgeClientInSandbox();

  // 1. 真实 DSH 结构：{ status: 'ready', value: Wallet[], bonusWallets: Wallet[] }
  const realDshValue = {
    status: 'ready',
    value: [{ currency: 'CNY', balance: '17.55', walletId: 'secret-w1' }],
    bonusWallets: [{ currency: 'CNY', balance: '0E-16', campaignId: 'secret-c1' }],
    uid: 'secret-uid',
  };
  const realPayload = plugin.buildSanitizedPushPayload(realDshValue, fixedNow);
  assert.deepEqual(JSON.parse(JSON.stringify(realPayload)), {
    schema: 1,
    ts: fixedNow,
    status: 'ready',
    wallets: [{ currency: 'CNY', balance: '17.55' }],
    bonusWallets: [{ currency: 'CNY', balance: '0.00' }],
  });

  // 2. 边界用例：科学计数法（0E-16 / 1.25e+2 / 1e+3）、简写小数（.5）、非法负值/NaN/Infinity/十六进制/空白/非法字符安全丢弃
  const edgePayload = plugin.buildSanitizedPushPayload(
    {
      status: 'ready',
      value: [
        { currency: 'CNY', balance: '0E-16' },
        { currency: 'USD', balance: '1.25e+2' },
        { currency: 'EUR', balance: '.5' },
        { currency: 'JPY', balance: '1e+3' },
        { currency: 'CNY', balance: '-0.01' },
        { currency: 'CNY', balance: -5 },
        { currency: 'CNY', balance: 'NaN' },
        { currency: 'CNY', balance: Number.NaN },
        { currency: 'CNY', balance: 'Infinity' },
        { currency: 'CNY', balance: Number.POSITIVE_INFINITY },
        { currency: 'CNY', balance: '0x10' },
        { currency: 'CNY', balance: '   ' },
        { currency: 'CNY', balance: '12abc' },
      ],
      bonusWallets: [
        { currency: 'CNY', balance: '.5' },
        { currency: 'CNY', balance: '-1e-3' },
      ],
    },
    fixedNow
  );
  assert.deepEqual(JSON.parse(JSON.stringify(edgePayload)), {
    schema: 1,
    ts: fixedNow,
    status: 'ready',
    wallets: [
      { currency: 'CNY', balance: '0.00' },
      { currency: 'USD', balance: '125.00' },
      { currency: 'EUR', balance: '0.50' },
      { currency: 'JPY', balance: '1000.00' },
    ],
    bonusWallets: [{ currency: 'CNY', balance: '0.50' }],
  });

  // 3. 纯赠金场景（value: [] + 正额 bonusWallets）不再被误拦截
  const bonusOnlyPayload = plugin.buildSanitizedPushPayload(
    {
      status: 'ready',
      value: [],
      bonusWallets: [{ currency: 'CNY', balance: '8.5' }],
    },
    fixedNow
  );
  assert.deepEqual(JSON.parse(JSON.stringify(bonusOnlyPayload)), {
    schema: 1,
    ts: fixedNow,
    status: 'ready',
    wallets: [],
    bonusWallets: [{ currency: 'CNY', balance: '8.50' }],
  });

  // 4. 向下兼容 normal_wallets / bonus_wallets 与嵌套 value.wallets
  const snakeCompat = plugin.buildSanitizedPushPayload(
    {
      status: 'ready',
      normal_wallets: [{ currency: 'CNY', balance: '3.2' }],
      bonus_wallets: [{ currency: 'CNY', balance: '.5' }],
    },
    fixedNow
  );
  assert.deepEqual(JSON.parse(JSON.stringify(snakeCompat)), {
    schema: 1,
    ts: fixedNow,
    status: 'ready',
    wallets: [{ currency: 'CNY', balance: '3.20' }],
    bonusWallets: [{ currency: 'CNY', balance: '0.50' }],
  });

  // 全部非法或双空返回 null
  assert.equal(
    plugin.buildSanitizedPushPayload(
      {
        status: 'ready',
        value: [{ currency: 'CNY', balance: '-1' }, { currency: 'CNY', balance: 'NaN' }],
        bonusWallets: [{ currency: 'CNY', balance: '0x10' }],
      },
      fixedNow
    ),
    null
  );

  // 5. 服务端直接校验科学计数法与简写小数（纵深兜底）
  const serverDirectSci = validateAndSanitizeDshPushPayload(
    {
      schema: 1,
      ts: fixedNow,
      status: 'ready',
      wallets: [
        { currency: 'CNY', balance: '1.25e+2' },
        { currency: 'USD', balance: '.5' },
      ],
      bonusWallets: [{ currency: 'CNY', balance: '0E-16' }],
    },
    fixedNow
  );
  assert.ok(serverDirectSci);
  assert.deepEqual(serverDirectSci.wallets, [
    { currency: 'CNY', balance: '125.00' },
    { currency: 'USD', balance: '0.50' },
  ]);
  assert.deepEqual(serverDirectSci.bonusWallets, [{ currency: 'CNY', balance: '0.00' }]);
  assert.equal(
    validateAndSanitizeDshPushPayload(
      {
        schema: 1,
        ts: fixedNow,
        status: 'ready',
        wallets: [{ currency: 'CNY', balance: '0x10' }],
      },
      fixedNow
    ),
    null
  );

  // 6. 真实 client.js -> Origin: dsh-app://app -> 真实 HTTP 回环服务端到端链路
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-dsh-real-e2e-'));
  const cachePath = path.join(tmpDir, 'dsh_quota_cache.json');
  const svc = new AgentQuotaService({
    homedir: tmpDir,
    dshCachePath: cachePath,
    now: () => fixedNow,
    isPidAlive: () => false,
    listProcessNames: async () => ({ names: new Set(), pidsByName: new Map() }),
  });

  const server = createDshLoopbackServer({ quotaService: svc });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const sendReq = (method, reqPath, headers = {}, body = null) =>
    new Promise((resolve, reject) => {
      const bodyBuf = body === null ? null : Buffer.from(String(body), 'utf8');
      const finalHeaders = Object.assign({}, headers);
      if (bodyBuf !== null) {
        finalHeaders['Content-Length'] = bodyBuf.length;
      }
      const req = http.request(
        { hostname: '127.0.0.1', port, path: reqPath, method, headers: finalHeaders },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            })
          );
        }
      );
      req.on('error', reject);
      if (bodyBuf !== null) req.write(bodyBuf);
      req.end();
    });

  let cleanupFn = null;
  try {
    // 6a. OPTIONS 预检（Origin: dsh-app://app + PNA）-> 204
    const optRes = await sendReq('OPTIONS', DSH_PUSH_PATH, {
      Origin: 'dsh-app://app',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
      'Access-Control-Request-Private-Network': 'true',
    });
    assert.equal(optRes.statusCode, 204);
    assert.equal(optRes.headers['access-control-allow-origin'], 'dsh-app://app');
    assert.equal(optRes.headers['access-control-allow-private-network'], 'true');

    // 6b. 驱动真实 client.js apply(ctx) 读取真实 DSH getBalance 结构并经真实 HTTP POST 发往回环服务
    const httpResponses = [];
    const env = loadBridgeClientInSandbox({
      fetch: async (url, init) => {
        const u = new URL(url);
        const res = await sendReq(
          init.method,
          u.pathname,
          Object.assign({ Origin: 'dsh-app://app' }, init.headers),
          init.body
        );
        httpResponses.push(res);
        return { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode };
      },
    });

    env.plugin.apply({
      remote: {
        account: {
          getState: async () => ({ ok: true, value: { status: 'credential-stored' } }),
          getBalance: async () => ({ ok: true, value: realDshValue }),
        },
      },
      locale: { getSnapshot: () => ({ active: 'zh-CN' }) },
      effect(fn) {
        cleanupFn = fn();
      },
    });

    assert.equal(env.timers.timeouts.length, 1);
    env.timers.timeouts[0].fn();
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(httpResponses.length, 1);
    assert.equal(httpResponses[0].statusCode, 200);
    assert.equal(httpResponses[0].headers['access-control-allow-origin'], 'dsh-app://app');
    assert.equal(httpResponses[0].headers.vary, 'Origin');
    assert.equal(env.errorLogs.length, 0);
    assert.equal(env.warnLogs.length, 0);

    // 验证隔离目录 dsh_quota_cache.json 落盘且 getActiveAgents 正确输出余额
    assert.equal(fs.existsSync(cachePath), true);
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    assert.deepEqual(saved.wallets, [{ currency: 'CNY', balance: '17.55' }]);
    assert.deepEqual(saved.bonusWallets, [{ currency: 'CNY', balance: '0.00' }]);

    const snap = await svc.getActiveAgents({ force: true });
    assert.deepEqual(
      snap.agents.map((a) => a.id),
      ['deepseek']
    );
    assert.deepEqual(snap.agents[0].lines, [
      { label: '当前余额', pct: null, valueText: 'CNY 17.55', resetText: '' },
    ]);

    // 6c. 纯赠金连续推送（首次 + 更新）均返回 200 且 getActiveAgents 正确输出赠金余额
    const bonusPost1 = await sendReq(
      'POST',
      DSH_PUSH_PATH,
      { Origin: 'dsh-app://app', 'Content-Type': 'application/json' },
      JSON.stringify(bonusOnlyPayload)
    );
    assert.equal(bonusPost1.statusCode, 200);
    const snapBonus1 = await svc.getActiveAgents({ force: true });
    assert.deepEqual(snapBonus1.agents[0].lines, [
      { label: '赠金余额', pct: null, valueText: 'CNY 8.50', resetText: '' },
    ]);

    const bonusUpdatedPayload = plugin.buildSanitizedPushPayload(
      {
        status: 'ready',
        value: [],
        bonusWallets: [{ currency: 'CNY', balance: '6.25' }],
      },
      fixedNow + 1000
    );
    const bonusPost2 = await sendReq(
      'POST',
      DSH_PUSH_PATH,
      { Origin: 'dsh-app://app', 'Content-Type': 'application/json' },
      JSON.stringify(bonusUpdatedPayload)
    );
    assert.equal(bonusPost2.statusCode, 200);
    const snapBonus2 = await svc.getActiveAgents({ force: true });
    assert.deepEqual(snapBonus2.agents[0].lines, [
      { label: '赠金余额', pct: null, valueText: 'CNY 6.25', resetText: '' },
    ]);
  } finally {
    if (cleanupFn) cleanupFn();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
