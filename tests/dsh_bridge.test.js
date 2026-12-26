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
  const debugLogs = [];
  const errorLogs = [];

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          registered = spec;
        },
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
  return { registered, plugin, timers, docListeners, debugLogs, errorLogs, sandbox };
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

  const { registered, plugin, timers, docListeners, debugLogs, errorLogs, sandbox } = loadBridgeClientInSandbox({
    Date: FakeDate,
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      if (failFetch) throw new Error('ECONNREFUSED');
      return { ok: true, status: 200 };
    },
  });

  assert.equal(registered.id, '@local/baby-plum-balance-bridge');
  assert.deepEqual([...plugin.inject], ['remote', 'locale']);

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

  // 非 ready / 非法入参返回 null
  assert.equal(plugin.buildSanitizedPushPayload({ status: 'unavailable' }, fakeNow), null);
  assert.equal(plugin.buildSanitizedPushPayload(null, fakeNow), null);

  // 2. apply(ctx) 启动延迟 3s、3 分钟轮询、visibilitychange >60s 补推、静默降级、effect 卸载清理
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
  assert.equal(timers.intervals.length, 1);
  assert.equal(timers.intervals[0].delay, 3 * 60 * 1000);
  assert.equal(docListeners.get('visibilitychange').size, 1);

  // 触发首次 3s 推送
  timers.timeouts[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'http://127.0.0.1:17821/api/v1/quota/deepseek-harness');
  assert.equal(fetchCalls[0].init.method, 'POST');
  assert.equal(capturedMeta.locale, 'zh-CN');
  assert.equal(typeof capturedMeta.timezoneOffsetSeconds, 'number');
  assert.equal(JSON.parse(fetchCalls[0].init.body).wallets[0].balance, '18.50');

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

  // 桌宠离线静默降级：连续失败 2 次仅记 1 行 console.debug，0 行 console.error
  failFetch = true;
  const debugBeforeOffline = debugLogs.length;
  timers.intervals[0].fn();
  await new Promise((r) => setImmediate(r));
  timers.intervals[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(errorLogs.length, 0);
  assert.equal(debugLogs.length, debugBeforeOffline + 1);

  // 插件卸载：完整清理两个定时器与 visibilitychange 监听
  assert.equal(typeof cleanupFn, 'function');
  cleanupFn();
  assert.deepEqual(timers.clearedTimeouts, [timers.timeouts[0].id]);
  assert.deepEqual(timers.clearedIntervals, [timers.intervals[0].id]);
  assert.equal(docListeners.get('visibilitychange').size, 0);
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
