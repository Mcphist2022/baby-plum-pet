'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { EventBus } = require('../src/core/event_bus.js');
const { Renderer } = require('../src/engine/renderer.js');
const { DebugHud } = require('../src/engine/debug_hud.js');
const {
  IDLE_ORBIT_RADIUS_PX,
  isPointInCircle,
  computeOrbitPosition,
  clampAnchor,
  PassThroughController,
} = require('../src/app.js');

function createMockCanvas() {
  const ops = [];
  const ctx = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: '',
    setTransform(...args) {
      ops.push(['setTransform', ...args]);
    },
    clearRect(...args) {
      ops.push(['clearRect', ...args]);
    },
    fillRect(...args) {
      ops.push(['fillRect', ...args]);
    },
    strokeRect(...args) {
      ops.push(['strokeRect', ...args]);
    },
    fillText(...args) {
      ops.push(['fillText', ...args]);
    },
    beginPath() {
      ops.push(['beginPath']);
    },
    arc(...args) {
      ops.push(['arc', ...args]);
    },
    moveTo(...args) {
      ops.push(['moveTo', ...args]);
    },
    lineTo(...args) {
      ops.push(['lineTo', ...args]);
    },
    stroke() {
      ops.push(['stroke']);
    },
    fill() {
      ops.push(['fill']);
    },
    setLineDash(dash) {
      ops.push(['setLineDash', dash]);
    },
    save() {
      ops.push(['save']);
    },
    restore() {
      ops.push(['restore']);
    },
  };

  const canvas = {
    width: 0,
    height: 0,
    style: { width: '', height: '' },
    getContext(kind) {
      return kind === '2d' ? ctx : null;
    },
  };

  return { canvas, ctx, ops };
}

test('Renderer 按 DPR 校准物理像素尺寸、强制关闭 imageSmoothingEnabled 并保持只读渲染', () => {
  const { canvas, ctx, ops } = createMockCanvas();
  const renderer = new Renderer(canvas, { logicalWidth: 1280, logicalHeight: 720, dpr: 1.5 });

  assert.equal(canvas.width, 1920);
  assert.equal(canvas.height, 1080);
  assert.equal(canvas.style.width, '1280px');
  assert.equal(canvas.style.height, '720px');
  assert.equal(ctx.imageSmoothingEnabled, false);

  const frame = Object.freeze({
    state: 'IDLE',
    passThroughMode: 'THROUGH',
    fps: 60,
    dpr: 1.5,
    anchor: Object.freeze({ x: 640, y: 360, orbitRadius: 10 }),
    pet: Object.freeze({ x: 650, y: 360, scale: 2, bodyRadius: 20, hitRadius: 28, facingX: 0, facingY: 1 }),
    mouse: Object.freeze({ x: 100, y: 100, inside: true }),
  });

  ops.length = 0;
  ctx.imageSmoothingEnabled = true; // 模拟外部篡改，确认每帧强制复原
  renderer.render(frame, null);

  assert.equal(ctx.imageSmoothingEnabled, false);
  assert.ok(ops.some((entry) => entry[0] === 'clearRect' && entry[3] === 1280 && entry[4] === 720));
  assert.ok(ops.some((entry) => entry[0] === 'fillRect'));

  // 动态切换 125% DPI 缩放
  renderer.resize(1536, 864, 1.25);
  assert.equal(canvas.width, 1920);
  assert.equal(canvas.height, 1080);
  assert.equal(ctx.imageSmoothingEnabled, false);
});

test('DebugHud 订阅 hud:toggle 切换显隐并绘制碰撞圈与 6 项诊断信息', () => {
  const bus = new EventBus();
  const hud = new DebugHud({ eventBus: bus, initialVisible: false });
  assert.equal(hud.isVisible(), false);

  bus.emit('hud:toggle', { visible: true, timestamp: 123 });
  assert.equal(hud.isVisible(), true);

  const { ctx, ops } = createMockCanvas();
  hud.render(ctx, {
    state: 'IDLE',
    passThroughMode: 'CAPTURE',
    fps: 59.8,
    dpr: 1.5,
    anchor: { x: 500, y: 300, orbitRadius: 10 },
    pet: { x: 510, y: 300, bodyRadius: 20, hitRadius: 28 },
    mouse: { x: 515, y: 302, inside: true },
  });

  const texts = ops.filter((entry) => entry[0] === 'fillText').map((entry) => entry[1]);
  assert.ok(texts.some((t) => t.includes('IDLE')));
  assert.ok(texts.some((t) => t.includes('CAPTURE')));
  assert.ok(texts.some((t) => t.includes('(515, 302)')));
  assert.ok(texts.some((t) => t.includes('(500, 300)')));
  assert.ok(texts.some((t) => t.includes('59.8')));
  assert.ok(texts.some((t) => t.includes('1.50')));
  assert.ok(ops.some((entry) => entry[0] === 'arc' && entry[3] === 28));

  // payload 缺省字段时容错切换
  bus.emit('hud:toggle');
  assert.equal(hud.isVisible(), false);

  // 退订后不再响应
  hud.destroy();
  bus.emit('hud:toggle', { visible: true });
  assert.equal(hud.isVisible(), false);
});

test('PassThroughController 严格去重 IPC、几何命中切换与失焦强制恢复 THROUGH', () => {
  const calls = [];
  const bridge = {
    setIgnoreMouseEvents(ignore, options) {
      calls.push({ ignore, options });
    },
  };

  const controller = new PassThroughController(bridge);
  assert.equal(controller.getMode(), 'THROUGH');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { ignore: true, options: { forward: true } });

  const pet = { x: 400, y: 300, hitRadius: 28 };

  // 连续多帧在命中圈外：不重复发 IPC
  for (let i = 0; i < 10; i += 1) {
    assert.equal(controller.evaluate({ x: 100 + i, y: 100, inside: true }, pet), 'THROUGH');
  }
  assert.equal(calls.length, 1);

  // 进入碰撞圈：仅发 1 次 CAPTURE
  assert.equal(controller.evaluate({ x: 410, y: 300, inside: true }, pet), 'CAPTURE');
  assert.equal(controller.evaluate({ x: 405, y: 305, inside: true }, pet), 'CAPTURE');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].ignore, false);

  // 离开碰撞圈：仅发 1 次 THROUGH
  assert.equal(controller.evaluate({ x: 450, y: 300, inside: true }, pet), 'THROUGH');
  assert.equal(controller.evaluate({ x: 500, y: 300, inside: true }, pet), 'THROUGH');
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], { ignore: true, options: { forward: true } });

  // 再次进入 CAPTURE 后触发 blur 强制恢复 THROUGH
  assert.equal(controller.evaluate({ x: 400, y: 300, inside: true }, pet), 'CAPTURE');
  assert.equal(calls.length, 4);
  assert.equal(controller.forceThrough({ reason: 'window-blur', notifyMain: true, forceSend: true }), 'THROUGH');
  assert.equal(calls.length, 5);
  assert.equal(calls[4].ignore, true);

  // 主进程侧同步 forceThrough（notifyMain: false）不回弹 IPC
  assert.equal(controller.evaluate({ x: 400, y: 300, inside: true }, pet), 'CAPTURE');
  assert.equal(calls.length, 6);
  assert.equal(controller.forceThrough({ reason: 'main:window-blur', notifyMain: false }), 'THROUGH');
  assert.equal(calls.length, 6);
});

test('几何命中、原地转圈轨道与锚点边界夹紧在非法输入下安全兜底', () => {
  assert.equal(isPointInCircle(10, 0, 0, 0, 10), true);
  assert.equal(isPointInCircle(10.1, 0, 0, 0, 10), false);
  assert.equal(isPointInCircle(Number.NaN, 0, 0, 0, 10), false);
  assert.equal(isPointInCircle(0, 0, 0, 0, 0), false);

  const p0 = computeOrbitPosition({ x: 500, y: 300 }, 0);
  assert.ok(Math.abs(p0.x - (500 + IDLE_ORBIT_RADIUS_PX)) < 1e-6);
  assert.ok(Math.abs(p0.y - 300) < 1e-6);

  const pQuarter = computeOrbitPosition({ x: 500, y: 300 }, Math.PI / 2);
  assert.ok(Math.abs(pQuarter.x - 500) < 1e-6);
  assert.ok(Math.abs(pQuarter.y - (300 + IDLE_ORBIT_RADIUS_PX)) < 1e-6);

  assert.deepEqual(clampAnchor({ x: -20, y: 9999 }, 1280, 720, 40), { x: 40, y: 680 });
});

test('M1 静态安全边界检查：渲染层不引入 fs，preload 不暴露原始 ipcRenderer，main 清理全局快捷键', () => {
  const root = path.join(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  for (const rendererFile of ['index.html', 'src/app.js', 'src/engine/renderer.js', 'src/engine/debug_hud.js']) {
    const content = read(rendererFile);
    assert.doesNotMatch(content, /require\(['"](node:)?fs['"]\)/, `${rendererFile} must not require fs`);
    assert.doesNotMatch(content, /require\(['"]electron['"]\)/, `${rendererFile} must not require electron`);
  }

  const mainJs = read('main.js');
  assert.match(mainJs, /globalShortcut\.unregisterAll\(\)/);
  assert.match(mainJs, /contextIsolation:\s*true/);
  assert.match(mainJs, /nodeIntegration:\s*false/);
  assert.match(mainJs, /sandbox:\s*true/);
});

test('ensureMainWindowToolWindowStyle 幂等位运算：加 TOOLWINDOW、去 APPWINDOW、保留其余标志位且无变化时不调用 SetWindowPos', () => {
  const {
    ensureMainWindowToolWindowStyle,
    WIN32_GWL_EXSTYLE,
    WIN32_WS_EX_TOOLWINDOW,
    WIN32_WS_EX_APPWINDOW,
    WIN32_SWP_FRAMECHANGED_FLAGS,
  } = require('../main.js');

  const WS_EX_TOPMOST = 0x00000008;
  const WS_EX_TRANSPARENT = 0x00000020;
  const WS_EX_LAYERED = 0x00080000;
  const WS_EX_NOACTIVATE = 0x08000000;
  const EXPECTED_SWP = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020;

  assert.equal(WIN32_GWL_EXSTYLE, -20);
  assert.equal(WIN32_WS_EX_TOOLWINDOW, 0x00000080);
  assert.equal(WIN32_WS_EX_APPWINDOW, 0x00040000);
  assert.equal(WIN32_SWP_FRAMECHANGED_FLAGS, EXPECTED_SWP);

  function createMockEnv(initialExStyle, handleBytes = 8) {
    let currentExStyle = initialExStyle >>> 0;
    const setLongCalls = [];
    const setPosCalls = [];
    const handleBuf = Buffer.alloc(handleBytes);
    if (handleBytes === 8) {
      handleBuf.writeBigUInt64LE(0x12345678n, 0);
    } else {
      handleBuf.writeUInt32LE(0x12345678, 0);
    }
    const win = {
      isDestroyed: () => false,
      getNativeWindowHandle: () => handleBuf,
    };
    const win32Api = {
      getWindowLong(_hwnd, index) {
        assert.equal(index, WIN32_GWL_EXSTYLE);
        return currentExStyle;
      },
      setWindowLong(hwnd, index, nextVal) {
        setLongCalls.push({ hwnd, index, nextVal });
        currentExStyle = nextVal >>> 0;
        return currentExStyle;
      },
      setWindowPos(hwnd, insertAfter, x, y, cx, cy, flags) {
        setPosCalls.push({ hwnd, insertAfter, x, y, cx, cy, flags });
        return true;
      },
    };
    return {
      win,
      win32Api,
      setLongCalls,
      setPosCalls,
      getCurrentExStyle: () => currentExStyle,
    };
  }

  // 1) THROUGH 态（含 NOACTIVATE/TOPMOST/LAYERED/TRANSPARENT + APPWINDOW，缺 TOOLWINDOW）
  const throughEnv = createMockEnv(
    WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT | WIN32_WS_EX_APPWINDOW
  );
  assert.equal(
    ensureMainWindowToolWindowStyle(throughEnv.win, { platform: 'win32', win32Api: throughEnv.win32Api }),
    true
  );
  const expectedThrough =
    (WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT | WIN32_WS_EX_TOOLWINDOW) >>> 0;
  assert.equal(throughEnv.getCurrentExStyle(), expectedThrough);
  assert.equal((throughEnv.getCurrentExStyle() & WIN32_WS_EX_TOOLWINDOW) !== 0, true);
  assert.equal((throughEnv.getCurrentExStyle() & WIN32_WS_EX_APPWINDOW) === 0, true);
  assert.equal((throughEnv.getCurrentExStyle() & WS_EX_NOACTIVATE) !== 0, true);
  assert.equal((throughEnv.getCurrentExStyle() & WS_EX_TOPMOST) !== 0, true);
  assert.equal((throughEnv.getCurrentExStyle() & WS_EX_LAYERED) !== 0, true);
  assert.equal((throughEnv.getCurrentExStyle() & WS_EX_TRANSPARENT) !== 0, true);
  assert.equal(throughEnv.setLongCalls.length, 1);
  assert.equal(throughEnv.setPosCalls.length, 1);
  assert.deepEqual(throughEnv.setPosCalls[0], {
    hwnd: 0x12345678n,
    insertAfter: 0,
    x: 0,
    y: 0,
    cx: 0,
    cy: 0,
    flags: EXPECTED_SWP,
  });

  // 2) 再次调用严格幂等：不重复写样式、不重复触发 SetWindowPos
  assert.equal(
    ensureMainWindowToolWindowStyle(throughEnv.win, { platform: 'win32', win32Api: throughEnv.win32Api }),
    false
  );
  assert.equal(throughEnv.setLongCalls.length, 1);
  assert.equal(throughEnv.setPosCalls.length, 1);

  // 3) CAPTURE 态（Electron 清除 LAYERED/TRANSPARENT，仅剩 NOACTIVATE/TOPMOST）：严禁回添 LAYERED/TRANSPARENT
  const captureEnv = createMockEnv(WS_EX_NOACTIVATE | WS_EX_TOPMOST, 4);
  assert.equal(
    ensureMainWindowToolWindowStyle(captureEnv.win, { platform: 'win32', win32Api: captureEnv.win32Api }),
    true
  );
  assert.equal(captureEnv.getCurrentExStyle(), (WS_EX_NOACTIVATE | WS_EX_TOPMOST | WIN32_WS_EX_TOOLWINDOW) >>> 0);
  assert.equal((captureEnv.getCurrentExStyle() & WS_EX_LAYERED) === 0, true);
  assert.equal((captureEnv.getCurrentExStyle() & WS_EX_TRANSPARENT) === 0, true);
  assert.equal(captureEnv.setPosCalls.length, 1);
  assert.equal(captureEnv.setPosCalls[0].hwnd, 0x12345678);

  // 4) 仅有 APPWINDOW 残留（TOOLWINDOW 已置位）：必须清除 APPWINDOW
  const appWinEnv = createMockEnv(WS_EX_NOACTIVATE | WS_EX_TOPMOST | WIN32_WS_EX_TOOLWINDOW | WIN32_WS_EX_APPWINDOW);
  assert.equal(
    ensureMainWindowToolWindowStyle(appWinEnv.win, { platform: 'win32', win32Api: appWinEnv.win32Api }),
    true
  );
  assert.equal(appWinEnv.getCurrentExStyle(), (WS_EX_NOACTIVATE | WS_EX_TOPMOST | WIN32_WS_EX_TOOLWINDOW) >>> 0);
  assert.equal(appWinEnv.setPosCalls.length, 1);

  // 5) 非 Windows 平台与销毁窗口安全跳过
  const macEnv = createMockEnv(WS_EX_NOACTIVATE | WS_EX_TOPMOST);
  assert.equal(
    ensureMainWindowToolWindowStyle(macEnv.win, { platform: 'darwin', win32Api: macEnv.win32Api }),
    false
  );
  assert.equal(macEnv.setLongCalls.length, 0);
  assert.equal(macEnv.setPosCalls.length, 0);

  const destroyedWin = { isDestroyed: () => true, getNativeWindowHandle: () => Buffer.alloc(8) };
  assert.equal(
    ensureMainWindowToolWindowStyle(destroyedWin, { platform: 'win32', win32Api: macEnv.win32Api }),
    false
  );
  assert.equal(macEnv.setPosCalls.length, 0);
});
