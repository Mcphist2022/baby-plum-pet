'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const updaterMod = require('../src/services/updater.js');
const mainMod = require('../main.js');
const panelMod = require('../src/panel/panel.js');

const ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startMockHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}/releases/latest`,
        close: () =>
          new Promise((done) => {
            if (typeof server.closeAllConnections === 'function') {
              server.closeAllConnections();
            }
            server.close(() => done());
          }),
      });
    });
  });
}

test('M6-B1 compareSemver / parseSemver 边界校验（v 前缀、主次修订、忽略 prerelease、非法字符串）与 Release URL 白名单', () => {
  assert.deepEqual(updaterMod.parseSemver('v1.0.1'), {
    major: 1,
    minor: 0,
    patch: 1,
    normalized: '1.0.1',
  });
  assert.deepEqual(updaterMod.parseSemver('V2.3.4-beta.1+build42'), {
    major: 2,
    minor: 3,
    patch: 4,
    normalized: '2.3.4',
  });
  assert.deepEqual(updaterMod.parseSemver('1.2'), {
    major: 1,
    minor: 2,
    patch: 0,
    normalized: '1.2.0',
  });

  // 严格大小比较
  assert.equal(updaterMod.compareSemver('v1.0.1', '1.0.0'), 1);
  assert.equal(updaterMod.compareSemver('1.0.0', 'v1.0.1'), -1);
  assert.equal(updaterMod.compareSemver('1.10.0', '1.2.9'), 1);
  assert.equal(updaterMod.compareSemver('2.0.0', '1.99.99'), 1);
  assert.equal(updaterMod.compareSemver('v1.0.0', '1.0.0'), 0);
  // 忽略 prerelease / build 后缀仅比较主/次/修订号
  assert.equal(updaterMod.compareSemver('v1.0.1-rc.2', '1.0.1'), 0);
  assert.equal(updaterMod.compareSemver('v1.0.2-alpha.1', '1.0.1'), 1);

  // 非法字符串返回 null，绝不误判为有更新
  for (const bad of ['', '   ', 'v', 'abc', '1.2.3.4', '1.a.0', 'v1..0', null, undefined, 123]) {
    assert.equal(updaterMod.parseSemver(bad), null, `parseSemver should reject ${String(bad)}`);
    assert.equal(updaterMod.compareSemver(bad, '1.0.0'), null, `compareSemver should reject ${String(bad)}`);
    assert.equal(updaterMod.compareSemver('1.0.0', bad), null);
  }

  // 安全 Release URL 白名单
  assert.equal(
    updaterMod.isAllowedReleaseUrl('https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1'),
    true
  );
  assert.equal(
    updaterMod.isAllowedReleaseUrl('https://github.com/mcphist2022/baby-plum-pet/releases/latest'),
    true
  );
  for (const unsafeUrl of [
    'http://github.com/Mcphist2022/baby-plum-pet/releases/latest',
    'https://evil.example.com/Mcphist2022/baby-plum-pet/releases/latest',
    'https://github.com/other/repo/releases/latest',
    'javascript:alert(1)',
    'file:///C:/Windows/cmd.exe',
    '',
    null,
  ]) {
    assert.equal(updaterMod.isAllowedReleaseUrl(unsafeUrl), false, `must reject unsafe url: ${String(unsafeUrl)}`);
    assert.equal(updaterMod.sanitizeReleaseUrl(unsafeUrl), updaterMod.DEFAULT_RELEASE_URL);
  }
});

test('M6-B2 GitHub Releases API 真实 HTTP 解析 + 404 / 限流 / 超时 / 断网 / 草稿静默兜底', async () => {
  let mode = 'available';
  let capturedUA = '';
  const mock = await startMockHttpServer((req, res) => {
    capturedUA = req.headers['user-agent'] || '';
    if (mode === 'available') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v1.0.1',
          html_url: 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1',
        })
      );
      return;
    }
    if (mode === 'same') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v1.0.0',
          html_url: 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.0',
        })
      );
      return;
    }
    if (mode === 'draft') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v2.0.0',
          draft: true,
          html_url: 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v2.0.0',
        })
      );
      return;
    }
    if (mode === 'unsafe_url') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v1.0.2',
          html_url: 'https://evil.example.com/phishing',
        })
      );
      return;
    }
    if (mode === '404') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Not Found' }));
      return;
    }
    if (mode === '403') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
      return;
    }
    if (mode === '500') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Internal Server Error' }));
      return;
    }
    if (mode === 'timeout') {
      // 故意不回复，触发客户端 timeout
      return;
    }
  });

  try {
    const openedUrls = [];
    const svc = new updaterMod.UpdateService({
      currentVersion: '1.0.0',
      app: { isPackaged: false },
      shell: {
        openExternal: async (u) => {
          openedUrls.push(u);
        },
      },
      env: { BABY_PLUM_UPDATE_API_URL: mock.url },
      timeoutMs: 180,
    });

    // 1. 发现 v1.0.1 且携带正确 User-Agent
    const s1 = await svc.checkForUpdates();
    assert.equal(capturedUA, 'baby-plum-pet/1.0.0');
    assert.equal(s1.status, 'available');
    assert.equal(s1.hasUpdate, true);
    assert.equal(s1.latestVersion, '1.0.1');
    assert.equal(s1.releaseUrl, 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1');
    assert.equal(s1.canAutoInstall, false);

    // 未打包态点击更新 -> 安全校验后 openExternal 打开 Release 页
    const act = await svc.triggerUpdateAction();
    assert.equal(act.ok, true);
    assert.equal(act.action, 'open_external');
    assert.deepEqual(openedUrls, ['https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1']);

    // 2. 跨站恶意 html_url 自动回退 DEFAULT_RELEASE_URL
    mode = 'unsafe_url';
    const sUnsafe = await svc.checkForUpdates();
    assert.equal(sUnsafe.status, 'available');
    assert.equal(sUnsafe.latestVersion, '1.0.2');
    assert.equal(sUnsafe.releaseUrl, updaterMod.DEFAULT_RELEASE_URL);

    // 3. 切回同版本 v1.0.0 -> up-to-date 且红点关闭
    mode = 'same';
    const s2 = await svc.checkForUpdates();
    assert.equal(s2.status, 'up-to-date');
    assert.equal(s2.hasUpdate, false);

    // 4. 草稿版本忽略
    mode = 'draft';
    const sDraft = await svc.checkForUpdates();
    assert.equal(sDraft.hasUpdate, false);
    assert.equal(sDraft.status, 'up-to-date');

    // 5. 404（尚无 Release）：优雅归为 up-to-date（非 error、无红点、按钮显示检查更新/已是最新）
    mode = '404';
    const s404Manual = await svc.checkForUpdates({ silent: false });
    assert.equal(s404Manual.status, 'up-to-date');
    assert.equal(s404Manual.hasUpdate, false);
    assert.equal(s404Manual.errorCode, null);

    const s404Silent = await svc.checkForUpdates({ silent: true });
    assert.equal(s404Silent.status, 'up-to-date');
    assert.equal(s404Silent.hasUpdate, false);
    assert.equal(s404Silent.errorCode, null);

    // 6. 500 服务端错误 & 403 限流：非 404 异常才进入 error（重试检查），静默启动仍不弹错
    mode = '500';
    const s500Manual = await svc.checkForUpdates({ silent: false });
    assert.equal(s500Manual.status, 'error');
    assert.equal(s500Manual.errorCode, 'http_error');

    mode = '403';
    const s403Silent = await svc.checkForUpdates({ silent: true });
    assert.equal(s403Silent.status, 'idle');
    assert.equal(s403Silent.errorCode, 'rate_limited');
    const s403Manual = await svc.checkForUpdates({ silent: false });
    assert.equal(s403Manual.status, 'error');
    assert.equal(s403Manual.errorCode, 'rate_limited');

    // 7. 超时静默收口
    mode = 'timeout';
    const sTimeout = await svc.checkForUpdates({ silent: false });
    assert.equal(sTimeout.status, 'error');
    assert.equal(sTimeout.errorCode, 'timeout');

    svc.dispose();
  } finally {
    await mock.close();
  }

  // 8. 断网 / 不可达端口静默收口
  const offlineSvc = new updaterMod.UpdateService({
    currentVersion: '1.0.0',
    env: { BABY_PLUM_UPDATE_API_URL: 'http://127.0.0.1:1/releases/latest' },
    timeoutMs: 300,
  });
  const sOffline = await offlineSvc.checkForUpdates({ silent: true });
  assert.equal(sOffline.status, 'idle');
  assert.equal(sOffline.hasUpdate, false);
  assert.ok(sOffline.errorCode === 'network_error' || sOffline.errorCode === 'timeout');
  offlineSvc.dispose();
});

test('M6-B3 双轨状态机流转（一键点击 -> downloadUpdate -> update-downloaded -> 自动静默重启安装 + 手动兜底 + 下载报错降级）', async () => {
  const tmp = makeTempDir('baby-plum-m6b-res-');
  try {
    // 准备 resources/app-update.yml 以激活 canAutoInstall = true
    fs.writeFileSync(path.join(tmp, 'app-update.yml'), 'provider: github\nowner: Mcphist2022\nrepo: baby-plum-pet\n');

    class FakeAutoUpdater extends EventEmitter {
      constructor() {
        super();
        this.autoDownload = true;
        this.autoInstallOnAppQuit = false;
        this.checkCalls = 0;
        this.downloadCalls = 0;
        this.quitCalls = [];
        this.shouldFailDownload = false;
        this.onQuitCall = null;
      }
      async checkForUpdates() {
        this.checkCalls += 1;
        this.emit('update-available', { version: '1.0.1' });
        return { updateInfo: { version: '1.0.1' } };
      }
      async downloadUpdate() {
        this.downloadCalls += 1;
        if (this.shouldFailDownload) {
          throw new Error('simulated download failure');
        }
        this.emit('download-progress', { percent: 15.2 });
        this.emit('download-progress', { percent: 18.4 }); // 同节流窗被合并
        nowMs += 200;
        this.emit('download-progress', { percent: 64.7 });
        nowMs += 200;
        this.emit('download-progress', { percent: 100 });
        this.emit('update-downloaded', { version: '1.0.1' });
        return ['installer.exe'];
      }
      quitAndInstall(isSilent, isForceRunAfter) {
        this.quitCalls.push([isSilent, isForceRunAfter]);
        if (typeof this.onQuitCall === 'function') {
          this.onQuitCall(isSilent, isForceRunAfter);
        }
      }
    }

    let nowMs = 1000;
    const fakeAuto = new FakeAutoUpdater();
    const openedUrls = [];
    const transitions = [];
    const lifecycleLog = [];
    fakeAuto.onQuitCall = (isSilent, isForceRunAfter) => {
      lifecycleLog.push(`quitAndInstall:${isSilent}:${isForceRunAfter}`);
    };

    const svc = new updaterMod.UpdateService({
      currentVersion: '1.0.0',
      app: { isPackaged: true },
      resourcesPath: tmp,
      autoUpdater: fakeAuto,
      autoInstallDelayMs: 30,
      onBeforeQuitAndInstall: () => {
        lifecycleLog.push('onBeforeQuitAndInstall');
      },
      shell: {
        openExternal: async (u) => {
          openedUrls.push(u);
        },
      },
      now: () => nowMs,
      progressThrottleMs: 120,
      fetchJson: async () => ({
        ok: true,
        statusCode: 200,
        data: {
          tag_name: 'v1.0.1',
          html_url: 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1',
        },
        errorCode: null,
      }),
    });

    assert.equal(updaterMod.AUTO_INSTALL_DELAY_MS, 800);
    assert.equal(svc.getState().canAutoInstall, true);
    assert.equal(fakeAuto.autoDownload, false);
    assert.equal(fakeAuto.autoInstallOnAppQuit, true);

    svc.onStateChange((st) => transitions.push(`${st.status}:${st.percent}`));

    // 1. idle -> checking -> available
    const afterCheck = await svc.checkForUpdates();
    assert.equal(afterCheck.status, 'available');
    assert.equal(afterCheck.hasUpdate, true);
    assert.equal(afterCheck.latestVersion, '1.0.1');

    // 2. 一键点击 available -> downloading (节流进度) -> downloaded -> 自动延迟执行 onBeforeQuitAndInstall + quitAndInstall(true, true)
    const afterDownload = await svc.triggerUpdateAction();
    assert.equal(afterDownload.ok, true);
    assert.equal(fakeAuto.checkCalls, 1);
    assert.equal(fakeAuto.downloadCalls, 1);
    assert.equal(svc.getState().status, 'downloaded');
    assert.equal(svc.getState().percent, 100);
    assert.equal(svc.getState().hasUpdate, true);
    // 刚切入 downloaded 时处于延迟窗口，尚未立即调用 quitAndInstall
    assert.deepEqual(fakeAuto.quitCalls, []);

    assert.deepEqual(transitions, [
      'checking:0',
      'available:0',
      'downloading:0',
      'downloading:15',
      'downloading:65',
      'downloading:100',
      'downloaded:100',
    ]);

    // 等待自动重启延迟到期，自动按序触发 onBeforeQuitAndInstall -> quitAndInstall(true, true)
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(lifecycleLog, ['onBeforeQuitAndInstall', 'quitAndInstall:true:true']);
    assert.deepEqual(fakeAuto.quitCalls, [[true, true]]);
    svc.dispose();

    // 3. 兜底手动点击：downloaded 状态下在定时器到期前点击，立即静默重启并取消定时器不重复触发
    const fakeAutoManual = new FakeAutoUpdater();
    const manualLog = [];
    fakeAutoManual.onQuitCall = (isSilent, isForceRunAfter) => {
      manualLog.push(`quitAndInstall:${isSilent}:${isForceRunAfter}`);
    };
    const svcManual = new updaterMod.UpdateService({
      currentVersion: '1.0.0',
      app: { isPackaged: true },
      resourcesPath: tmp,
      autoUpdater: fakeAutoManual,
      autoInstallDelayMs: 60,
      onBeforeQuitAndInstall: () => manualLog.push('onBeforeQuitAndInstall'),
      fetchJson: async () => ({
        ok: true,
        statusCode: 200,
        data: {
          tag_name: 'v1.0.1',
          html_url: 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1',
        },
        errorCode: null,
      }),
    });
    await svcManual.checkForUpdates();
    await svcManual.triggerUpdateAction();
    assert.equal(svcManual.getState().status, 'downloaded');
    const afterInstall = await svcManual.triggerUpdateAction();
    assert.equal(afterInstall.ok, true);
    assert.equal(afterInstall.action, 'quit_and_install');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(manualLog, ['onBeforeQuitAndInstall', 'quitAndInstall:true:true']);
    assert.deepEqual(fakeAutoManual.quitCalls, [[true, true]]);
    svcManual.dispose();

    // 4. 主进程 prepareForUpdateQuitAndInstall 放行退出钩子校验（置 isQuitting、停后台、落盘、销毁托盘、移除 close 拦截并隐藏双窗）
    const prepEvents = [];
    const makeFakeWin = (name) => ({
      isDestroyed: () => false,
      removeAllListeners: (evt) => prepEvents.push(`${name}.removeAllListeners:${evt}`),
      hide: () => prepEvents.push(`${name}.hide`),
    });
    mainMod.prepareForUpdateQuitAndInstall({
      setIsQuitting: (v) => prepEvents.push(`isQuitting:${v}`),
      stopBackgroundServices: () => prepEvents.push('stopBackgroundServices'),
      flushConfig: () => prepEvents.push('flushConfig'),
      tray: {
        isDestroyed: () => false,
        destroy: () => prepEvents.push('tray.destroy'),
      },
      panelWindow: makeFakeWin('panel'),
      mainWindow: makeFakeWin('main'),
    });
    assert.deepEqual(prepEvents, [
      'isQuitting:true',
      'stopBackgroundServices',
      'flushConfig',
      'tray.destroy',
      'panel.removeAllListeners:close',
      'panel.removeAllListeners:blur',
      'panel.hide',
      'main.removeAllListeners:close',
      'main.removeAllListeners:blur',
      'main.hide',
    ]);

    const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert.match(mainSrc, /onBeforeQuitAndInstall:\s*\(\)\s*=>\s*prepareForUpdateQuitAndInstall\(\)/);

    // 5. 下载报错自动降级保留 releaseUrl 供一键打开下载页
    const failingAuto = new FakeAutoUpdater();
    failingAuto.shouldFailDownload = true;
    const svcFail = new updaterMod.UpdateService({
      currentVersion: '1.0.0',
      app: { isPackaged: true },
      resourcesPath: tmp,
      autoUpdater: failingAuto,
      shell: {
        openExternal: async (u) => {
          openedUrls.push(u);
        },
      },
      logger: { warn() {} },
      fetchJson: async () => ({
        ok: true,
        statusCode: 200,
        data: {
          tag_name: 'v1.0.1',
          html_url: 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1',
        },
        errorCode: null,
      }),
    });

    await svcFail.checkForUpdates();
    const failRes = await svcFail.triggerUpdateAction();
    assert.equal(failRes.ok, false);
    assert.equal(failRes.state.status, 'error');
    assert.equal(failRes.state.canAutoInstall, false);
    assert.equal(failRes.state.hasUpdate, true);
    assert.equal(failRes.state.releaseUrl, 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1');

    // 再次点击直接降级打开 Release 页
    const fallbackOpen = await svcFail.triggerUpdateAction();
    assert.equal(fallbackOpen.ok, true);
    assert.equal(fallbackOpen.action, 'open_external');
    assert.deepEqual(openedUrls, ['https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1']);
    svcFail.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M6-B4 主进程 IPC / panel_preload 暴露与托盘工具入口（打开素材目录 + 原生 writeShortcutLink 创建桌面快捷方式）', () => {
  // 1. IPC 通道与 preload 暴露校验
  assert.equal(mainMod.CHANNELS.UPDATE_GET_STATE, 'baby-plum:update-get-state');
  assert.equal(mainMod.CHANNELS.UPDATE_CHECK, 'baby-plum:update-check');
  assert.equal(mainMod.CHANNELS.UPDATE_ACTION, 'baby-plum:update-action');

  const preloadSrc = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  assert.ok(preloadSrc.includes('baby-plum:update-get-state'));
  assert.ok(preloadSrc.includes('baby-plum:update-check'));
  assert.ok(preloadSrc.includes('baby-plum:update-action'));
  assert.match(preloadSrc, /\bgetUpdateState\s*\(/);
  assert.match(preloadSrc, /\bcheckForUpdates\s*\(/);
  assert.match(preloadSrc, /\btriggerUpdateAction\s*\(/);

  // 2. 托盘菜单包含「打开素材目录」与 Windows 专属「创建桌面快捷方式」
  const winMenu = mainMod.buildTrayMenuTemplate({ spared: false, muted: false, platform: 'win32' });
  const winLabels = winMenu.map((item) => item.label).filter(Boolean);
  assert.ok(winLabels.includes('打开素材目录'));
  assert.ok(winLabels.includes('创建桌面快捷方式'));

  const macMenu = mainMod.buildTrayMenuTemplate({ spared: false, muted: false, platform: 'darwin' });
  const macLabels = macMenu.map((item) => item.label).filter(Boolean);
  assert.ok(macLabels.includes('打开素材目录'));
  assert.equal(macLabels.includes('创建桌面快捷方式'), false);

  // 3. openExternalRawAssetsDir：开发态 L1 空回退 L3、开发态 L1 非空打开 L1、打包态空目录自动生成说明文件
  const tmp = makeTempDir('baby-plum-m6b-tray-');
  try {
    const devRoot = path.join(tmp, 'devAppRoot');
    const devL3Raw = path.join(devRoot, 'assets', 'raw');
    fs.mkdirSync(devL3Raw, { recursive: true });
    fs.writeFileSync(path.join(devL3Raw, 'babyplum.png'), 'PNG');

    // 3a. 开发态 L1 为空且 L3 有文件 -> 直接打开 L3 真实素材目录
    const openedDevFallback = [];
    const devFallbackRes = mainMod.openExternalRawAssetsDir({
      env: {},
      appRootDir: devRoot,
      app: { isPackaged: false, getPath: () => path.join(tmp, 'devUserDataEmpty') },
      shell: {
        openPath: (p) => {
          openedDevFallback.push(p);
          return Promise.resolve('');
        },
      },
    });
    assert.equal(devFallbackRes.ok, true);
    assert.equal(devFallbackRes.tier, 'L3');
    assert.equal(devFallbackRes.dir, devL3Raw);
    assert.deepEqual(openedDevFallback, [devL3Raw]);

    // 3b. 开发态 L1 非空 -> 打开 L1
    const devL1UserData = path.join(tmp, 'devUserDataFilled');
    const devL1Raw = path.join(devL1UserData, 'assets', 'raw');
    fs.mkdirSync(devL1Raw, { recursive: true });
    fs.writeFileSync(path.join(devL1Raw, 'custom.png'), 'PNG');
    const openedDevL1 = [];
    const devL1Res = mainMod.openExternalRawAssetsDir({
      env: {},
      appRootDir: devRoot,
      app: { isPackaged: false, getPath: () => devL1UserData },
      shell: {
        openPath: (p) => {
          openedDevL1.push(p);
          return Promise.resolve('');
        },
      },
    });
    assert.equal(devL1Res.ok, true);
    assert.equal(devL1Res.tier, 'L1');
    assert.equal(devL1Res.dir, devL1Raw);
    assert.deepEqual(openedDevL1, [devL1Raw]);

    // 3c. 打包态干净版 L1 为空 -> 自动写入 UTF-8 素材放置说明.txt 后打开 L1
    const pkgCleanUserData = path.join(tmp, 'pkgCleanUserData');
    const expectedPkgCleanRaw = path.join(pkgCleanUserData, 'assets', 'raw');
    const openedPkgClean = [];
    const pkgCleanRes = mainMod.openExternalRawAssetsDir({
      env: {},
      appRootDir: devRoot,
      app: { isPackaged: true, getPath: () => pkgCleanUserData },
      shell: {
        openPath: (p) => {
          openedPkgClean.push(p);
          return Promise.resolve('');
        },
      },
    });
    const readmePath = path.join(expectedPkgCleanRaw, mainMod.RAW_ASSETS_README_FILENAME);
    assert.equal(pkgCleanRes.ok, true);
    assert.equal(pkgCleanRes.tier, 'L1');
    assert.equal(pkgCleanRes.dir, expectedPkgCleanRaw);
    assert.equal(pkgCleanRes.readmeCreated, true);
    assert.equal(fs.existsSync(readmePath), true);
    const readmeText = fs.readFileSync(readmePath, 'utf8');
    assert.ok(readmeText.includes('解包素材') && readmeText.includes('重启'));
    assert.deepEqual(openedPkgClean, [expectedPkgCleanRaw]);

    // 3d. 打包态完整版 L1 已有素材 -> 直接打开 L1 且不写入说明文件
    const pkgFullUserData = path.join(tmp, 'pkgFullUserData');
    const pkgFullRaw = path.join(pkgFullUserData, 'assets', 'raw');
    fs.mkdirSync(pkgFullRaw, { recursive: true });
    fs.writeFileSync(path.join(pkgFullRaw, 'babyplum.png'), 'PNG');
    const openedPkgFull = [];
    const pkgFullRes = mainMod.openExternalRawAssetsDir({
      env: {},
      appRootDir: devRoot,
      app: { isPackaged: true, getPath: () => pkgFullUserData },
      shell: {
        openPath: (p) => {
          openedPkgFull.push(p);
          return Promise.resolve('');
        },
      },
    });
    assert.equal(pkgFullRes.ok, true);
    assert.equal(pkgFullRes.tier, 'L1');
    assert.equal(pkgFullRes.readmeCreated, false);
    assert.equal(fs.existsSync(path.join(pkgFullRaw, mainMod.RAW_ASSETS_README_FILENAME)), false);
    assert.deepEqual(openedPkgFull, [pkgFullRaw]);

    // 4. createDesktopShortcut 使用 Electron 原生 shell.writeShortcutLink('create')，支持打包态与开发态 + 托盘气泡反馈
    const shortcutCalls = [];
    const balloonCalls = [];
    const fakeTray = {
      isDestroyed: () => false,
      displayBalloon: (payload) => balloonCalls.push(payload),
    };
    const fakeIco = path.join(tmp, 'appRoot', 'build', 'icon.ico');
    fs.mkdirSync(path.dirname(fakeIco), { recursive: true });
    fs.writeFileSync(fakeIco, 'ICO');

    // 4a. 打包态：icon 直接使用 process.execPath（已内嵌 7 层像素图标），无 args，operation 为 'create'
    const scPackaged = mainMod.createDesktopShortcut({
      platform: 'win32',
      appRootDir: path.join(tmp, 'appRoot'),
      execPath: 'C:\\Program Files\\BabyPlum\\糖梅宝宝桌宠.exe',
      tray: fakeTray,
      app: { isPackaged: true, getPath: (name) => (name === 'desktop' ? path.join(tmp, 'Desktop') : tmp) },
      shell: {
        writeShortcutLink: (targetPath, op, opts) => {
          shortcutCalls.push({ targetPath, op, opts });
          return true;
        },
      },
    });
    assert.equal(scPackaged.ok, true);
    assert.equal(shortcutCalls.length, 1);
    assert.equal(shortcutCalls[0].targetPath, path.join(tmp, 'Desktop', '糖梅宝宝桌宠.lnk'));
    assert.equal(shortcutCalls[0].op, 'create');
    assert.equal(shortcutCalls[0].opts.target, 'C:\\Program Files\\BabyPlum\\糖梅宝宝桌宠.exe');
    assert.equal(shortcutCalls[0].opts.cwd, 'C:\\Program Files\\BabyPlum');
    assert.equal(shortcutCalls[0].opts.icon, 'C:\\Program Files\\BabyPlum\\糖梅宝宝桌宠.exe');
    assert.equal(shortcutCalls[0].opts.iconIndex, 0);
    assert.equal(shortcutCalls[0].opts.description, '糖梅宝宝桌宠');
    assert.equal('args' in shortcutCalls[0].opts, false);
    assert.equal(balloonCalls.length, 1);
    assert.equal(balloonCalls[0].iconType, 'info');
    assert.ok(balloonCalls[0].content.includes('已创建桌面快捷方式'));

    // 4b. 开发态：带 args: `"<rootDir>"`、cwd: rootDir、优先 build/icon.ico
    const scDev = mainMod.createDesktopShortcut({
      platform: 'win32',
      appRootDir: path.join(tmp, 'appRoot'),
      execPath: 'C:\\node\\electron.exe',
      tray: fakeTray,
      app: { isPackaged: false, getPath: (name) => (name === 'desktop' ? path.join(tmp, 'Desktop') : tmp) },
      shell: {
        writeShortcutLink: (targetPath, op, opts) => {
          shortcutCalls.push({ targetPath, op, opts });
          return true;
        },
      },
    });
    assert.equal(scDev.ok, true);
    assert.equal(shortcutCalls[1].op, 'create');
    assert.equal(shortcutCalls[1].opts.target, 'C:\\node\\electron.exe');
    assert.equal(shortcutCalls[1].opts.args, `"${path.join(tmp, 'appRoot')}"`);
    assert.equal(shortcutCalls[1].opts.cwd, path.join(tmp, 'appRoot'));
    assert.equal(shortcutCalls[1].opts.icon, fakeIco);
    assert.equal(shortcutCalls[1].opts.iconIndex, 0);

    // 4c. writeShortcutLink 返回 false -> 明确失败反馈（warning 气泡）
    const scFail = mainMod.createDesktopShortcut({
      platform: 'win32',
      appRootDir: path.join(tmp, 'appRoot'),
      execPath: 'C:\\node\\electron.exe',
      tray: fakeTray,
      app: { isPackaged: false, getPath: (name) => (name === 'desktop' ? path.join(tmp, 'Desktop') : tmp) },
      shell: {
        writeShortcutLink: () => false,
      },
    });
    assert.equal(scFail.ok, false);
    assert.equal(scFail.reason, 'write_returned_false');
    assert.equal(balloonCalls[balloonCalls.length - 1].iconType, 'warning');

    // 非 Windows 安全跳过
    const nonWinRes = mainMod.createDesktopShortcut({ platform: 'linux' });
    assert.equal(nonWinRes.ok, false);
    assert.equal(nonWinRes.reason, 'non_windows');

    const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert.doesNotMatch(mainSrc, /\.vbs\b|\.bat\b/i, 'main.js must never invoke .vbs or .bat');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M6-B5 面板红点、紧凑更新行、全部 7 态文案与零回归红线契约', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.dependencies && pkg.dependencies['electron-updater'], 'electron-updater must be in dependencies');

  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');

  // 1. 左侧设置红点正右侧垂直居中契约（7×7、#d62828、1px solid #2b2420、间距 6-8px）
  assert.match(panelHtml, /data-tab="settings"[\s\S]{0,400}id="settings-update-dot"/);
  assert.match(panelCss, /\.tab-item\s*\{[\s\S]*?position:\s*relative;/);
  assert.match(
    panelCss,
    /\.settings-update-dot\s*\{[\s\S]*?width:\s*7px;[\s\S]*?height:\s*7px;[\s\S]*?margin-left:\s*3px;[\s\S]*?margin-top:\s*0;[\s\S]*?align-self:\s*center;[\s\S]*?background-color:\s*#d62828;[\s\S]*?border:\s*1px\s+solid\s+#2b2420;/
  );

  // 2. 设置页紧凑更新行位置（位于「调试 HUD」下方、.pencil-rule 上方）与零回归高度红线
  const settingsPaneMatch = panelHtml.match(/<section id="tab-settings"[\s\S]*?<\/section>/);
  assert.ok(settingsPaneMatch, 'missing #tab-settings section');
  const settingsPane = settingsPaneMatch[0];
  const idxHud = settingsPane.indexOf('data-bm-static="调试 HUD"');
  const idxUpdate = settingsPane.indexOf('data-bm-static="版本更新"');
  const idxBtn = settingsPane.indexOf('id="btn-update-action"');
  const idxBm = settingsPane.indexOf('id="bm-update-action"');
  const idxRule = settingsPane.indexOf('class="pencil-rule"');
  assert.ok(idxHud > 0 && idxUpdate > idxHud && idxBtn > idxUpdate && idxBm > idxBtn && idxRule > idxBm);
  assert.match(panelCss, /\.settings-list\s*\{[\s\S]*?gap:\s*2px;/);
  const footerMatch = panelCss.match(/\.settings-footer\s*\{[\s\S]*?\}/);
  assert.ok(footerMatch);
  assert.match(footerMatch[0], /margin-top:\s*1px;/);
  assert.doesNotMatch(footerMatch[0], /margin-top:\s*auto/);
  assert.equal(mainMod.PANEL_WIDTH, 496);
  assert.equal(mainMod.PANEL_HEIGHT, 332);
  assert.match(panelJs, /const\s+bottomH\s*=\s*42;/);

  // 3. resolveUpdateActionUi 全状态文案与红点映射
  assert.equal(panelMod.resolveUpdateActionUi({ status: 'idle', hasUpdate: false }).label, '检查更新');
  assert.equal(panelMod.resolveUpdateActionUi({ status: 'up-to-date', hasUpdate: false }).label, '检查更新');
  assert.equal(
    panelMod.resolveUpdateActionUi({ status: 'up-to-date', hasUpdate: false }, { showUpToDateBrief: true }).label,
    '已是最新'
  );

  const checkingUi = panelMod.resolveUpdateActionUi({ status: 'checking', hasUpdate: false });
  assert.equal(checkingUi.label, '检查中...');
  assert.equal(checkingUi.disabled, true);

  const availUi = panelMod.resolveUpdateActionUi({ status: 'available', hasUpdate: true, latestVersion: '1.0.1' });
  assert.equal(availUi.label, '更新 v1.0.1');
  assert.equal(availUi.color, '#c82828');
  assert.equal(availUi.disabled, false);
  assert.equal(availUi.showDot, true);

  const dlUi = panelMod.resolveUpdateActionUi({ status: 'downloading', hasUpdate: true, percent: 42 });
  assert.equal(dlUi.label, '下载 42%');
  assert.equal(dlUi.disabled, true);
  assert.equal(dlUi.showDot, true);

  const doneAutoUi = panelMod.resolveUpdateActionUi({ status: 'downloaded', hasUpdate: true, percent: 100 });
  assert.equal(doneAutoUi.label, '正在重启...');
  assert.equal(doneAutoUi.color, '#c82828');
  assert.equal(doneAutoUi.disabled, false);
  assert.equal(doneAutoUi.showDot, true);

  const doneManualUi = panelMod.resolveUpdateActionUi(
    { status: 'downloaded', hasUpdate: true, percent: 100 },
    { showManualRestart: true }
  );
  assert.equal(doneManualUi.label, '重启安装');
  assert.equal(doneManualUi.color, '#c82828');
  assert.equal(doneManualUi.disabled, false);
  assert.equal(doneManualUi.showDot, true);

  const errRetryUi = panelMod.resolveUpdateActionUi({ status: 'error', hasUpdate: false });
  assert.equal(errRetryUi.label, '重试检查');
  assert.equal(errRetryUi.showDot, false);

  const errFallbackUi = panelMod.resolveUpdateActionUi({ status: 'error', hasUpdate: true, latestVersion: '1.0.1' });
  assert.equal(errFallbackUi.label, '打开下载页');
  assert.equal(errFallbackUi.showDot, true);
});

test('M6-B6 Electron 系统代理适配：优先调用 electron.net.fetch，支持 fetchImpl 注入与纯 Node 全局 fetch 回退', async () => {
  // 1. 优先级解析：fetchImpl > net.fetch > electron 环境自动加载 net.fetch > globalThis.fetch
  const customFetch = async () => ({ status: 200, text: async () => '{}' });
  const fakeNetFetchCalls = [];
  const fakeNet = {
    fetch: async (url, init) => {
      fakeNetFetchCalls.push({ url, init });
      return {
        status: 200,
        text: async () =>
          JSON.stringify({
            tag_name: 'v1.0.3',
            html_url: 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.3',
          }),
      };
    },
  };

  assert.equal(updaterMod.resolveDefaultFetchImpl({ fetchImpl: customFetch, net: fakeNet }).source, 'injected');
  assert.equal(updaterMod.resolveDefaultFetchImpl({ net: fakeNet }).source, 'electron-net');
  assert.equal(
    updaterMod.resolveDefaultFetchImpl({ isElectron: true, loadElectronNet: () => fakeNet }).source,
    'electron-net'
  );
  assert.equal(updaterMod.resolveDefaultFetchImpl({ isElectron: false }).source, 'global-fetch');

  // 2. UpdateService 传入 electron net 对象时优先走 net.fetch（自动继承系统代理）
  const svcWithNet = new updaterMod.UpdateService({
    currentVersion: '1.0.0',
    net: fakeNet,
    env: { BABY_PLUM_UPDATE_API_URL: 'https://api.github.com/repos/Mcphist2022/baby-plum-pet/releases/latest' },
  });
  const stNet = await svcWithNet.checkForUpdates();
  assert.equal(fakeNetFetchCalls.length, 1);
  assert.equal(fakeNetFetchCalls[0].init.headers['User-Agent'], 'baby-plum-pet/1.0.0');
  assert.equal(stNet.status, 'available');
  assert.equal(stNet.latestVersion, '1.0.3');
  assert.equal(stNet.hasUpdate, true);
  svcWithNet.dispose();

  // 3. 外部注入 fetchImpl 返回 404 时优雅归为 up-to-date 且不报 error
  const svcInjected404 = new updaterMod.UpdateService({
    currentVersion: '1.0.0',
    fetchImpl: async () => ({ status: 404, text: async () => '{"message":"Not Found"}' }),
  });
  const st404 = await svcInjected404.checkForUpdates();
  assert.equal(st404.status, 'up-to-date');
  assert.equal(st404.hasUpdate, false);
  assert.equal(st404.errorCode, null);
  svcInjected404.dispose();

  // 4. fetchImpl 超时静默兜底（绝不抛异常）
  const svcTimeout = new updaterMod.UpdateService({
    currentVersion: '1.0.0',
    timeoutMs: 80,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        if (init && init.signal) {
          init.signal.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        }
      }),
  });
  const stTimeout = await svcTimeout.checkForUpdates();
  assert.equal(stTimeout.status, 'error');
  assert.equal(stTimeout.errorCode, 'timeout');
  svcTimeout.dispose();

  // 5. main.js 将 electron.net 注入给 UpdateService
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(mainSrc, /const\s*\{[\s\S]*?\bnet\b[\s\S]*?\}\s*=\s*require\('electron'\)/);
  assert.match(mainSrc, /new\s+UpdateService\s*\(\s*\{[\s\S]*?\bnet\b/);
});

test('M6-C.1-1 data/update_sources.json 清单契约与 parseLatestYml（合法解析 + HTML 脏页/缺字段/非法版本/冲突 sha512 拦截）', () => {
  const sourcesFile = path.join(ROOT, 'data', 'update_sources.json');
  assert.equal(fs.existsSync(sourcesFile), true, 'data/update_sources.json must exist');
  const rawSources = JSON.parse(fs.readFileSync(sourcesFile, 'utf8'));
  assert.equal(Array.isArray(rawSources), true);
  assert.equal(rawSources.length, 4);
  assert.equal(rawSources[0].id, 'github-official');
  assert.equal(rawSources[0].trusted, true);
  for (const s of rawSources) {
    assert.equal(typeof s.feedUrl, 'string');
    assert.ok(s.feedUrl.startsWith('https://'), `feedUrl must be https: ${s.feedUrl}`);
    assert.ok(s.feedUrl.endsWith('/'), `feedUrl must end with /: ${s.feedUrl}`);
  }

  const loadedDefault = updaterMod.loadUpdateSources({ env: {} });
  assert.equal(loadedDefault.length, 4);
  assert.equal(loadedDefault[0].trusted, true);

  const loadedOverride = updaterMod.loadUpdateSources({
    env: {
      BABY_PLUM_UPDATE_SOURCES_JSON: JSON.stringify([
        { id: 'custom', label: 'Custom', trusted: true, feedUrl: 'http://127.0.0.1:9999/dl' },
      ]),
    },
  });
  assert.equal(loadedOverride.length, 1);
  assert.equal(loadedOverride[0].feedUrl, 'http://127.0.0.1:9999/dl/');

  // 合法 latest.yml 解析
  const validYml = [
    'version: 1.0.1',
    'files:',
    '  - url: BabyPlumPet-Setup-1.0.1.exe',
    '    sha512: OHR+LraBGKDGCbRhPYylvPGEcZTiQrsCOIesRG3FJU+wThIAJzr/Wy+JDvLs8JGhPH7BYbLW3ywzlnBKoU8RAA==',
    '    size: 123164967',
    'path: BabyPlumPet-Setup-1.0.1.exe',
    'sha512: OHR+LraBGKDGCbRhPYylvPGEcZTiQrsCOIesRG3FJU+wThIAJzr/Wy+JDvLs8JGhPH7BYbLW3ywzlnBKoU8RAA==',
    "releaseDate: '2026-12-27T00:00:00.000Z'",
  ].join('\n');
  assert.deepEqual(updaterMod.parseLatestYml(validYml), {
    version: '1.0.1',
    path: 'BabyPlumPet-Setup-1.0.1.exe',
    url: 'BabyPlumPet-Setup-1.0.1.exe',
    sha512: 'OHR+LraBGKDGCbRhPYylvPGEcZTiQrsCOIesRG3FJU+wThIAJzr/Wy+JDvLs8JGhPH7BYbLW3ywzlnBKoU8RAA==',
  });

  // 仅 files 首项含 url/sha512 也可解析
  const filesOnlyYml = [
    "version: 'v1.2.3'",
    'files:',
    '  - url: "BabyPlumPet-Setup-1.2.3.exe"',
    '    sha512: "validSha512TokenFor1234567890=="',
  ].join('\r\n');
  assert.deepEqual(updaterMod.parseLatestYml(filesOnlyYml), {
    version: '1.2.3',
    path: 'BabyPlumPet-Setup-1.2.3.exe',
    url: 'BabyPlumPet-Setup-1.2.3.exe',
    sha512: 'validSha512TokenFor1234567890==',
  });

  // 严格拦截 HTML 脏页、空响应、缺字段、非法版本、路径穿越、sha512 冲突
  const invalidPayloads = [
    '',
    '   \n  ',
    '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>',
    '<html><head><title>403 Forbidden</title></head></html>',
    'version: 1.0.1\npath: BabyPlumPet-Setup-1.0.1.exe\n', // 缺 sha512
    'version: 1.0.1\nsha512: validSha512TokenFor1234567890==\n', // 缺 path
    'version: not-a-version\npath: a.exe\nsha512: validSha512TokenFor1234567890==\n',
    'version: 1.0.1\npath: ../evil.exe\nsha512: validSha512TokenFor1234567890==\n',
    'version: 1.0.1\nfiles:\n  - url: a.exe\n    sha512: shaAAAAAAAAAAAAAAAAAAA==\npath: a.exe\nsha512: shaBBBBBBBBBBBBBBBBBBB==\n',
  ];
  for (const bad of invalidPayloads) {
    assert.equal(updaterMod.parseLatestYml(bad), null, `must reject invalid latest.yml: ${bad.slice(0, 40)}`);
  }
});

test('M6-C.1-2 四路并发竞速 + 500ms 宽限窗（高版本胜过快但旧）+ 可信源 sha512 防篡改 + 全 404 归为 up-to-date', async () => {
  const makeYml = (ver, sha) =>
    `version: ${ver}\nfiles:\n  - url: BabyPlumPet-Setup-${ver}.exe\n    sha512: ${sha}\npath: BabyPlumPet-Setup-${ver}.exe\nsha512: ${sha}\n`;

  const VALID_SHA_101 = 'ValidSha512ForV101ReleaseAAAAAAAAAAAAAAAAAAAA==';
  const TAMPERED_SHA = 'TamperedSha512EvilMirrorXXXXXXXXXXXXXXXXXXXXX==';
  const VALID_SHA_102 = 'ValidSha512ForV102ReleaseBBBBBBBBBBBBBBBBBBBB==';

  // 场景 1：A 路 502 故障 + B 路篡改 sha512（15ms）+ C 路最快合法镜像（30ms）+ D 路 trusted 权威源（100ms）
  const sources1 = [
    { id: 'src-a', label: 'A', trusted: false, feedUrl: 'https://a.example/dl/' },
    { id: 'src-b', label: 'B-tampered', trusted: false, feedUrl: 'https://b.example/dl/' },
    { id: 'src-c', label: 'C-fast', trusted: false, feedUrl: 'https://c.example/dl/' },
    { id: 'src-d', label: 'D-trusted', trusted: true, feedUrl: 'https://d.example/dl/' },
  ];
  const svc1 = new updaterMod.UpdateService({
    currentVersion: '1.0.0',
    updateSources: sources1,
    graceWindowMs: 250,
    sourceTimeoutMs: 1000,
    logger: { warn() {} },
    fetchImpl: async (url) => {
      if (url.startsWith('https://a.example/')) {
        return { status: 502, text: async () => '<html>502 Bad Gateway</html>' };
      }
      if (url.startsWith('https://b.example/')) {
        await new Promise((r) => setTimeout(r, 15));
        return { status: 200, text: async () => makeYml('1.0.1', TAMPERED_SHA) };
      }
      if (url.startsWith('https://c.example/')) {
        await new Promise((r) => setTimeout(r, 35));
        return { status: 200, text: async () => makeYml('1.0.1', VALID_SHA_101) };
      }
      if (url.startsWith('https://d.example/')) {
        await new Promise((r) => setTimeout(r, 95));
        return { status: 200, text: async () => makeYml('1.0.1', VALID_SHA_101) };
      }
      return { status: 404, text: async () => 'Not Found' };
    },
  });

  const st1 = await svc1.checkForUpdates();
  assert.equal(st1.status, 'available');
  assert.equal(st1.hasUpdate, true);
  assert.equal(st1.latestVersion, '1.0.1');
  // B 路篡改源被剔除，C 路最快合法镜像排第 1，D 路可信源排第 2 备胎
  assert.deepEqual(st1.rankedFeedUrls, ['https://c.example/dl/', 'https://d.example/dl/']);
  svc1.dispose();

  // 场景 2：防“快但旧”选优 — 快镜像 15ms 返回旧版 v1.0.1，权威源 90ms（500ms 宽限窗内）返回新版 v1.0.2
  const sources2 = [
    { id: 'fast-stale', label: 'FastStale', trusted: false, feedUrl: 'https://stale.example/dl/' },
    { id: 'slow-newer', label: 'SlowNewer', trusted: true, feedUrl: 'https://newer.example/dl/' },
  ];
  const svc2 = new updaterMod.UpdateService({
    currentVersion: '1.0.0',
    updateSources: sources2,
    graceWindowMs: 250,
    sourceTimeoutMs: 1000,
    fetchImpl: async (url) => {
      if (url.startsWith('https://stale.example/')) {
        await new Promise((r) => setTimeout(r, 15));
        return { status: 200, text: async () => makeYml('1.0.1', VALID_SHA_101) };
      }
      await new Promise((r) => setTimeout(r, 85));
      return { status: 200, text: async () => makeYml('1.0.2', VALID_SHA_102) };
    },
  });
  const st2 = await svc2.checkForUpdates();
  assert.equal(st2.status, 'available');
  assert.equal(st2.latestVersion, '1.0.2');
  assert.deepEqual(st2.rankedFeedUrls, ['https://newer.example/dl/']);
  svc2.dispose();

  // 场景 3：四路全部 404（尚未发版）优雅归为 up-to-date（无红点、不进入 error）
  const svc404 = new updaterMod.UpdateService({
    currentVersion: '1.0.0',
    updateSources: sources1,
    graceWindowMs: 100,
    sourceTimeoutMs: 500,
    fetchImpl: async () => ({ status: 404, text: async () => 'Not Found' }),
  });
  const st404 = await svc404.checkForUpdates({ silent: false });
  assert.equal(st404.status, 'up-to-date');
  assert.equal(st404.hasUpdate, false);
  assert.equal(st404.errorCode, null);
  assert.deepEqual(st404.rankedFeedUrls, []);
  svc404.dispose();
});

test('M6-C.1-3 下载中途断流自动切备胎（setFeedURL 逐源尝试）+ 保留 800ms 自动静默重启闭环 + 全败降级', async () => {
  const tmp = makeTempDir('baby-plum-m6c1-failover-');
  try {
    fs.writeFileSync(path.join(tmp, 'app-update.yml'), 'provider: github\nowner: Mcphist2022\nrepo: baby-plum-pet\n');
    const validYml =
      'version: 1.0.1\nfiles:\n  - url: BabyPlumPet-Setup-1.0.1.exe\n    sha512: ValidSha512FailoverTokenAAAAAAAAAAAAAAAAAAA==\npath: BabyPlumPet-Setup-1.0.1.exe\nsha512: ValidSha512FailoverTokenAAAAAAAAAAAAAAAAAAA==\n';

    class FailoverMockAutoUpdater extends EventEmitter {
      constructor(failUrls) {
        super();
        this.failUrls = new Set(failUrls);
        this.autoDownload = true;
        this.autoInstallOnAppQuit = false;
        this.currentFeed = null;
        this.feedHistory = [];
        this.quitCalls = [];
      }
      setFeedURL(opts) {
        this.currentFeed = opts;
        this.feedHistory.push(opts);
      }
      async checkForUpdates() {
        this.emit('update-available', { version: '1.0.1' });
        return { updateInfo: { version: '1.0.1' } };
      }
      async downloadUpdate() {
        const url = this.currentFeed ? this.currentFeed.url : '';
        if (this.failUrls.has(url)) {
          this.emit('download-progress', { percent: 28 });
          const err = new Error(`stream reset on ${url}`);
          this.emit('error', err);
          throw err;
        }
        this.emit('download-progress', { percent: 55 });
        this.emit('download-progress', { percent: 100 });
        this.emit('update-downloaded', { version: '1.0.1' });
        return ['installer.exe'];
      }
      quitAndInstall(isSilent, isForceRunAfter) {
        this.quitCalls.push([isSilent, isForceRunAfter]);
      }
    }

    const sources = [
      { id: 'fast-flaky', label: 'FastFlaky', trusted: false, feedUrl: 'https://flaky.example/dl/' },
      { id: 'backup-ok', label: 'BackupOK', trusted: true, feedUrl: 'https://backup.example/dl/' },
    ];
    const mockAuto = new FailoverMockAutoUpdater(['https://flaky.example/dl/']);
    const beforeQuitCalls = [];

    const svc = new updaterMod.UpdateService({
      currentVersion: '1.0.0',
      app: { isPackaged: true },
      resourcesPath: tmp,
      autoUpdater: mockAuto,
      updateSources: sources,
      graceWindowMs: 200,
      sourceTimeoutMs: 1000,
      autoInstallDelayMs: 30,
      onBeforeQuitAndInstall: () => beforeQuitCalls.push('before'),
      logger: { warn() {} },
      fetchImpl: async (url) => {
        if (url.startsWith('https://flaky.example/')) {
          await new Promise((r) => setTimeout(r, 10));
          return { status: 200, text: async () => validYml };
        }
        await new Promise((r) => setTimeout(r, 50));
        return { status: 200, text: async () => validYml };
      },
    });

    const stAvail = await svc.checkForUpdates();
    assert.equal(stAvail.status, 'available');
    assert.deepEqual(stAvail.rankedFeedUrls, ['https://flaky.example/dl/', 'https://backup.example/dl/']);

    // 点击更新：优先走 flaky 源并在 28% 断流，无缝切至 backup 源完成下载，随后自动静默重启安装
    const dlRes = await svc.triggerUpdateAction();
    assert.equal(dlRes.ok, true);
    assert.equal(dlRes.feedUrl, 'https://backup.example/dl/');
    assert.deepEqual(mockAuto.feedHistory, [
      { provider: 'generic', url: 'https://flaky.example/dl/' },
      { provider: 'generic', url: 'https://backup.example/dl/' },
    ]);
    assert.equal(svc.getState().status, 'downloaded');
    assert.equal(svc.getState().canAutoInstall, true);

    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(beforeQuitCalls, ['before']);
    assert.deepEqual(mockAuto.quitCalls, [[true, true]]);
    svc.dispose();

    // 全源均下载失败 -> 降级保留 releaseUrl 供用户打开 Release 页
    const allFailAuto = new FailoverMockAutoUpdater(['https://flaky.example/dl/', 'https://backup.example/dl/']);
    const openedUrls = [];
    const svcAllFail = new updaterMod.UpdateService({
      currentVersion: '1.0.0',
      app: { isPackaged: true },
      resourcesPath: tmp,
      autoUpdater: allFailAuto,
      shell: { openExternal: async (u) => openedUrls.push(u) },
      updateSources: sources,
      graceWindowMs: 200,
      sourceTimeoutMs: 1000,
      logger: { warn() {} },
      fetchImpl: async () => ({ status: 200, text: async () => validYml }),
    });
    await svcAllFail.checkForUpdates();
    const failRes = await svcAllFail.triggerUpdateAction();
    assert.equal(failRes.ok, false);
    assert.equal(failRes.state.status, 'error');
    assert.equal(failRes.state.canAutoInstall, false);
    assert.equal(failRes.state.hasUpdate, true);
    assert.equal(failRes.state.releaseUrl, 'https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1');

    const fallbackClick = await svcAllFail.triggerUpdateAction();
    assert.equal(fallbackClick.ok, true);
    assert.equal(fallbackClick.action, 'open_external');
    assert.deepEqual(openedUrls, ['https://github.com/Mcphist2022/baby-plum-pet/releases/tag/v1.0.1']);
    svcAllFail.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
