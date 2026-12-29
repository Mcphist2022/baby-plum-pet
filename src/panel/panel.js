/**
 * 糖梅宝宝桌宠 · 原版《以撒》纸面风格宽屏控制面板脚本（M5.1 Batch 3 重做版）
 *
 * 职责：
 *   - 全面接入共享 BMFont v3 二进制官中字体渲染器（src/core/isaac_bmfont.js），无 raw 时自动无缝回退 IsaacPixelCJK。
 *   - 启动期从预加载原版图集离屏裁切撕边纸 9-slice（prompt_rebirthdata.png / challengemenucustom.png）、
 *     图钉（charactermenubg.png）与 ► 指针（optionsmenu.png），彻底移除现代黑框与标题栏。
 *   - 解析 optionsmenu.anm2 精确切出 11 帧手绘竖杠刻度条 Adjustor1（0–10 档），支持点击与拖拽实时调节音效音量。
 *   - 布尔开关全面采用裸纸手写大号「开 / 关」并配 ► 指针与原版纸张/菜单音效。
 *   - 完整保留 4 个实装 Tab（养成 / 换肤 / 定时 / 设置）全部既有交互逻辑。
 */
(function (root) {
  'use strict';

  const ns = root.BabyPlum || {};
  const bridge = root.babyPlumPanel || null;
  const economyHelper = ns.economy || null;
  const PANEL_INK = Object.freeze({
    primary: '#2b2420',
    secondary: '#6a5f56',
    reward: '#5e534a',
    mutedOff: '#8a7e75',
    accent: '#7d2922',
    updateRed: '#c82828',
    xpFill: '#3a312c',
    xpEmpty: '#c2b8ae',
  });

  // 原版浅色撕边羊皮纸调试台高对比墨色表（复用同一套 BMFont 渲染器）
  // 标题/分组名=暗褐 #3b2218，可操作选项=深墨 #241612，急停/低状态=醒目朱红 #b8291e，状态行=暖灰褐 #6e564a
  const DEBUG_INK = Object.freeze({
    primary: '#241612',
    title: '#3b2218',
    secondary: '#6e564a',
    mutedOff: '#8c7a70',
    accent: '#b8291e',
    preview: '#4a231b',
  });

  const DEBUG_SHOWCASE_INTERVAL_CHOICES = Object.freeze([3000, 5000, 8000]);

  function cycleDebugShowcaseInterval(currentMs) {
    const idx = DEBUG_SHOWCASE_INTERVAL_CHOICES.indexOf(Number(currentMs));
    if (idx < 0) return DEBUG_SHOWCASE_INTERVAL_CHOICES[1];
    return DEBUG_SHOWCASE_INTERVAL_CHOICES[(idx + 1) % DEBUG_SHOWCASE_INTERVAL_CHOICES.length];
  }

  /**
   * 定向卡牌数字框解析：同时支持顺序编号 1..44（1..22 正位 / 23..44 逆位）与逆位原始 cardId 56..77（互不重叠）。
   */
  function resolveDebugCardInput(rawValue, cards = null) {
    const str = String(rawValue ?? '').trim();
    if (!/^\d+$/.test(str)) {
      return { valid: false, cardId: null, index1Based: null, nameZh: '', displayText: '输入 1~44', error: '请输入 1~44 或 56~77' };
    }
    const num = Number(str);
    const list = Array.isArray(cards) ? cards : [];

    if (num >= 1 && num <= 44) {
      const cardId = num <= 22 ? num : num + 33;
      const item = list[num - 1] || list.find((c) => c && c.id === cardId) || null;
      const nameZh = item && typeof item.nameZh === 'string' && item.nameZh.length > 0 ? item.nameZh : `card#${cardId}`;
      return {
        valid: true,
        cardId: item && Number.isSafeInteger(item.id) ? item.id : cardId,
        index1Based: num,
        nameZh,
        displayText: nameZh,
        error: '',
      };
    }

    if (num >= 56 && num <= 77) {
      const index1Based = num - 33;
      const item = list.find((c) => c && c.id === num) || list[index1Based - 1] || null;
      const nameZh = item && typeof item.nameZh === 'string' && item.nameZh.length > 0 ? item.nameZh : `card#${num}`;
      return {
        valid: true,
        cardId: num,
        index1Based,
        nameZh,
        displayText: nameZh,
        error: '',
      };
    }

    return { valid: false, cardId: null, index1Based: null, nameZh: '', displayText: '无效 (1~44)', error: '请输入 1~44 或 56~77' };
  }

  /**
   * 定向药丸数字框解析：支持 0..49，回显格式如 `#35 虫害？`。
   */
  function resolveDebugPillInput(rawValue, pills = null, fallbackNameFn = null) {
    const str = String(rawValue ?? '').trim();
    if (!/^\d+$/.test(str)) {
      return { valid: false, pillId: null, nameZh: '', displayText: '输入 0~49', error: '请输入 0~49' };
    }
    const num = Number(str);
    if (!Number.isSafeInteger(num) || num < 0 || num > 49) {
      return { valid: false, pillId: null, nameZh: '', displayText: '无效 (0~49)', error: '请输入 0~49' };
    }
    const list = Array.isArray(pills) ? pills : [];
    const item = list.find((p) => p && p.id === num) || list[num] || null;
    const fallbackName = typeof fallbackNameFn === 'function' ? fallbackNameFn(num) : '';
    const nameZh =
      (item && typeof item.nameZh === 'string' && item.nameZh.length > 0 && item.nameZh) ||
      (typeof fallbackName === 'string' && fallbackName.length > 0 && fallbackName) ||
      `pill#${num}`;
    const idLabel = String(num).padStart(2, '0');
    return {
      valid: true,
      pillId: num,
      nameZh,
      displayText: `#${idLabel} ${nameZh}`,
      error: '',
    };
  }

  const DEBUG_EASTER_EGG_THRESHOLD = 7;
  const DEBUG_EASTER_EGG_HINT_START = 4;
  const DEBUG_EASTER_EGG_WINDOW_MS = 1500;
  const RELEASE_NOTICE_VERSION = '1.0.3';
  const RELEASE_NOTICE_AUTO_SHOW_DELAY_MS = 300;
  const RELEASE_NOTICE_HIDE_ANIM_MS = 180;
  const PANEL_SIZE_REPAINT_RECHECK_MS = 60;
  const PANEL_SIZE_CYCLE_ORDER = Object.freeze(['small', 'medium', 'large']);
  const PANEL_SIZE_LABELS = Object.freeze({
    small: '小',
    medium: '中',
    large: '大',
  });

  function normalizePanelSizeChoice(size) {
    return size === 'medium' || size === 'large' ? size : 'small';
  }

  /**
   * 面板尺寸循环切换：小 → 中 → 大 → 小。
   */
  function cyclePanelSize(currentSize) {
    const cur = normalizePanelSizeChoice(currentSize);
    const idx = PANEL_SIZE_CYCLE_ORDER.indexOf(cur);
    return PANEL_SIZE_CYCLE_ORDER[(idx + 1) % PANEL_SIZE_CYCLE_ORDER.length];
  }

  /**
   * P1-3: 面板尺寸切换与高 DPI BMFont 缓存失效协调器。
   * 解决点击小/中/大时乐观改写 state.panelSize 导致 onStateUpdate 误判未变、跳过 invalidateBmCacheAndRepaint 的问题，
   * 并在收到主进程确认后补一帧 rAF + 60ms 延迟复检覆盖 setZoomFactor 生效窗口。
   */
  function createPanelSizeRepaintCoordinator(options = null) {
    const opts = options && typeof options === 'object' ? options : {};
    const getDpr = typeof opts.getDpr === 'function' ? opts.getDpr : () => 1;
    const onInvalidate = typeof opts.onInvalidate === 'function' ? opts.onInvalidate : () => {};
    const onRenderOnly = typeof opts.onRenderOnly === 'function' ? opts.onRenderOnly : () => {};
    const scheduleRaf =
      typeof opts.scheduleRaf === 'function'
        ? opts.scheduleRaf
        : (fn) => (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(fn) : null);
    const setTimer =
      typeof opts.setTimer === 'function'
        ? opts.setTimer
        : (fn, ms) => (typeof window !== 'undefined' && typeof window.setTimeout === 'function' ? window.setTimeout(fn, ms) : null);
    const clearTimer =
      typeof opts.clearTimer === 'function'
        ? opts.clearTimer
        : (id) => {
            if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function' && id !== null) {
              window.clearTimeout(id);
            }
          };
    const recheckDelayMs =
      Number.isFinite(opts.recheckDelayMs) && opts.recheckDelayMs >= 0
        ? Math.round(opts.recheckDelayMs)
        : PANEL_SIZE_REPAINT_RECHECK_MS;

    let lastConfirmedSize = typeof opts.initialSize === 'string' && opts.initialSize ? opts.initialSize : 'small';
    let lastPaintedDpr = getDpr();
    let pendingSizeChange = false;
    let recheckTimerId = null;

    function triggerInvalidate() {
      lastPaintedDpr = getDpr();
      onInvalidate(lastPaintedDpr);
    }

    function checkDprAndRepaint(force = false) {
      const nextDpr = getDpr();
      if (force || Math.abs(nextDpr - lastPaintedDpr) > 1e-4) {
        triggerInvalidate();
        return true;
      }
      return false;
    }

    function scheduleDelayedRecheck(forceOnSettle = false) {
      scheduleRaf(() => {
        checkDprAndRepaint(false);
      });
      if (recheckTimerId !== null) {
        clearTimer(recheckTimerId);
        recheckTimerId = null;
      }
      recheckTimerId = setTimer(() => {
        recheckTimerId = null;
        checkDprAndRepaint(forceOnSettle);
      }, recheckDelayMs);
    }

    return {
      onUserSelectSize(nextSize) {
        if (nextSize !== 'small' && nextSize !== 'medium' && nextSize !== 'large') return false;
        pendingSizeChange = true;
        scheduleDelayedRecheck(false);
        return true;
      },
      onStateUpdate(nextSize, prevStateSize = '') {
        const normalizedNext = nextSize === 'medium' || nextSize === 'large' ? nextSize : 'small';
        const sizeChanged =
          pendingSizeChange ||
          normalizedNext !== lastConfirmedSize ||
          (Boolean(prevStateSize) && normalizedNext !== prevStateSize);
        const dprChanged = Math.abs(getDpr() - lastPaintedDpr) > 1e-4;
        lastConfirmedSize = normalizedNext;

        if (sizeChanged || dprChanged) {
          pendingSizeChange = false;
          triggerInvalidate();
          scheduleDelayedRecheck(sizeChanged);
          return { repainted: true, sizeChanged, dprChanged };
        }
        onRenderOnly();
        return { repainted: false, sizeChanged: false, dprChanged: false };
      },
      checkDprAndRepaint,
      markDprPainted(dpr) {
        if (Number.isFinite(dpr) && dpr > 0) lastPaintedDpr = dpr;
      },
      getState() {
        return {
          lastConfirmedSize,
          lastPaintedDpr,
          pendingSizeChange,
          hasPendingRecheck: recheckTimerId !== null,
        };
      },
      dispose() {
        if (recheckTimerId !== null) {
          clearTimer(recheckTimerId);
          recheckTimerId = null;
        }
      },
    };
  }

  /**
   * Batch 7C / v1.0.3: 版本更新公告弹窗状态机（升级重启后首次打开控制面板延迟弹出，点击即关并持久化已读版本号，支持设置页手动复看）。
   */
  function createReleaseNoticeController(options = null) {
    const opts = options && typeof options === 'object' ? options : {};
    const targetVersion =
      typeof opts.targetVersion === 'string' && opts.targetVersion.trim().length > 0
        ? opts.targetVersion.trim()
        : RELEASE_NOTICE_VERSION;

    let visible = false;
    let manualOpen = false;
    let dismissedThisSession = false;
    let lastSeenVersion = '';

    return {
      shouldScheduleAutoShow(releaseNoticeState) {
        const rn = releaseNoticeState && typeof releaseNoticeState === 'object' ? releaseNoticeState : null;
        if (!rn || dismissedThisSession || visible) return false;
        return Boolean(rn.shouldAutoShow && rn.panelOpened);
      },
      syncFromState(releaseNoticeState) {
        const rn = releaseNoticeState && typeof releaseNoticeState === 'object' ? releaseNoticeState : null;
        if (!rn) return { visible, justOpened: false };
        if (typeof rn.lastSeenVersion === 'string') {
          lastSeenVersion = rn.lastSeenVersion.trim();
        }
        if (dismissedThisSession) {
          return { visible, justOpened: false };
        }
        if (rn.shouldAutoShow && rn.panelOpened && !visible) {
          visible = true;
          manualOpen = false;
          return { visible: true, justOpened: true };
        }
        return { visible, justOpened: false };
      },
      openManual() {
        const wasVisible = visible;
        visible = true;
        manualOpen = true;
        return { visible: true, justOpened: !wasVisible };
      },
      dismiss() {
        if (!visible) {
          return { visible: false, justClosed: false, shouldPersist: false, version: targetVersion };
        }
        visible = false;
        const shouldPersist = lastSeenVersion !== targetVersion;
        dismissedThisSession = true;
        lastSeenVersion = targetVersion;
        manualOpen = false;
        return { visible: false, justClosed: true, shouldPersist, version: targetVersion };
      },
      isVisible() {
        return visible;
      },
      isManualOpen() {
        return manualOpen;
      },
      getState() {
        return {
          visible,
          manualOpen,
          dismissedThisSession,
          lastSeenVersion,
          targetVersion,
        };
      },
    };
  }

  /**
   * 版本号 7 连击彩蛋唤醒状态机（纯会话内存态，绝不持久化；点击间隔 <= 1500ms）。
   * 第 4–6 次返回「再点 N 次唤醒隐藏调试台…」，第 7 次解锁并展开，收起后立即重置锁定。
   */
  function createDebugConsoleEasterEggController(options = null) {
    const opts = options && typeof options === 'object' ? options : {};
    const threshold =
      Number.isSafeInteger(opts.threshold) && opts.threshold >= 2 ? opts.threshold : DEBUG_EASTER_EGG_THRESHOLD;
    const hintStart =
      Number.isSafeInteger(opts.hintStart) && opts.hintStart >= 1 && opts.hintStart < threshold
        ? opts.hintStart
        : DEBUG_EASTER_EGG_HINT_START;
    const windowMs =
      Number.isFinite(opts.windowMs) && opts.windowMs > 0 ? opts.windowMs : DEBUG_EASTER_EGG_WINDOW_MS;

    let unlocked = false;
    let count = 0;
    let lastClickAt = 0;

    return {
      click(nowMs = Date.now()) {
        const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
        if (unlocked) {
          return { unlocked: true, count: threshold, remaining: 0, hintText: '', justUnlocked: false };
        }
        if (lastClickAt > 0 && ts - lastClickAt > windowMs) {
          count = 0;
        }
        count += 1;
        lastClickAt = ts;
        if (count >= threshold) {
          unlocked = true;
          count = 0;
          lastClickAt = 0;
          return { unlocked: true, count: threshold, remaining: 0, hintText: '', justUnlocked: true };
        }
        const remaining = threshold - count;
        const hintText = count >= hintStart ? `再点 ${remaining} 次唤醒隐藏调试台…` : '';
        return { unlocked: false, count, remaining, hintText, justUnlocked: false };
      },
      lock() {
        unlocked = false;
        count = 0;
        lastClickAt = 0;
        return { unlocked: false, count: 0, remaining: threshold, hintText: '' };
      },
      isUnlocked() {
        return unlocked;
      },
      getState() {
        return { unlocked, count, lastClickAt, threshold, hintStart, windowMs };
      },
    };
  }

  function resolveUpdateActionUi(updateState, options = {}) {
    const upd = updateState && typeof updateState === 'object' ? updateState : {};
    const status = typeof upd.status === 'string' ? upd.status : 'idle';
    const hasUpdate = Boolean(upd.hasUpdate);
    const latestVersion = typeof upd.latestVersion === 'string' && upd.latestVersion.trim().length > 0
      ? upd.latestVersion.trim().replace(/^v/i, '')
      : '';
    const percent = Number.isFinite(upd.percent) ? Math.max(0, Math.min(100, Math.round(upd.percent))) : 0;
    const showUpToDateBrief = Boolean(options && options.showUpToDateBrief);

    if (status === 'checking') {
      return {
        label: '检查中...',
        color: PANEL_INK.mutedOff,
        disabled: true,
        showDot: hasUpdate,
        ariaLabel: '正在检查更新',
      };
    }
    if (status === 'available') {
      const label = latestVersion ? `更新 v${latestVersion}` : '发现新版本';
      return {
        label,
        color: PANEL_INK.updateRed,
        disabled: false,
        showDot: true,
        ariaLabel: latestVersion ? `立即更新到 v${latestVersion}` : '立即更新',
      };
    }
    if (status === 'downloading') {
      return {
        label: `下载 ${percent}%`,
        color: PANEL_INK.accent,
        disabled: true,
        showDot: true,
        ariaLabel: `正在下载更新 ${percent}%`,
      };
    }
    if (status === 'downloaded') {
      const showManualRestart = Boolean(options && options.showManualRestart);
      return {
        label: showManualRestart ? '重启安装' : '正在重启...',
        color: PANEL_INK.updateRed,
        disabled: false,
        showDot: true,
        ariaLabel: showManualRestart ? '重启并安装新版本' : '正在自动重启并安装新版本，若未退出可点击手动重启安装',
      };
    }
    if (status === 'error') {
      if (hasUpdate) {
        return {
          label: '打开下载页',
          color: PANEL_INK.accent,
          disabled: false,
          showDot: true,
          ariaLabel: '打开发布页手动下载更新',
        };
      }
      return {
        label: '重试检查',
        color: PANEL_INK.secondary,
        disabled: false,
        showDot: false,
        ariaLabel: '重试检查更新',
      };
    }
    if (status === 'up-to-date') {
      return {
        label: showUpToDateBrief ? '已是最新' : '检查更新',
        color: showUpToDateBrief ? PANEL_INK.secondary : PANEL_INK.primary,
        disabled: false,
        showDot: false,
        ariaLabel: '检查更新',
      };
    }
    return {
      label: '检查更新',
      color: PANEL_INK.primary,
      disabled: false,
      showDot: false,
      ariaLabel: '检查更新',
    };
  }

  const IMPORT_STAGE_LABELS = Object.freeze({
    detecting: '探测中...',
    extracting: '解包中...',
    copying: '提取素材...',
    rebuilding: '生成图集...',
    cleaning: '清理临时文件...',
    done: '导入完成，已生效',
  });

  function resolveImportActionUi(importState) {
    const imp = importState && typeof importState === 'object' ? importState : {};
    const status = typeof imp.status === 'string' ? imp.status : 'idle';
    const running = Boolean(imp.running);

    if (running || IMPORT_STAGE_LABELS[status]) {
      const label =
        typeof imp.message === 'string' && imp.message.trim().length > 0
          ? imp.message.trim()
          : IMPORT_STAGE_LABELS[status] || '导入中...';
      return {
        label,
        color: status === 'done' ? PANEL_INK.updateRed : PANEL_INK.accent,
        disabled: true,
        showMissingDot: false,
        ariaLabel: label,
      };
    }

    const coreMissing =
      typeof imp.coreMissing === 'boolean' ? imp.coreMissing : Boolean(imp.assetsMissing);
    const extendedMissing = !coreMissing && Boolean(imp.extendedMissing);
    const missingTier =
      imp.missingTier === 'core' || imp.missingTier === 'extended' || imp.missingTier === 'none'
        ? imp.missingTier
        : coreMissing
          ? 'core'
          : extendedMissing
            ? 'extended'
            : 'none';

    if (missingTier === 'core') {
      return {
        label: '导入素材',
        color: PANEL_INK.accent,
        disabled: false,
        showMissingDot: true,
        ariaLabel: '导入正版《以撒的结合》素材（当前缺少外置素材）',
      };
    }

    if (missingTier === 'extended') {
      return {
        label: '补全素材',
        color: PANEL_INK.primary,
        disabled: false,
        showMissingDot: false,
        ariaLabel: '检测到新版扩展素材，点击一键增量补全',
      };
    }

    return {
      label: '导入素材',
      color: PANEL_INK.primary,
      disabled: false,
      showMissingDot: false,
      ariaLabel: '导入正版《以撒的结合》素材',
    };
  }

  const STATE_BADGE_MAP = Object.freeze({
    IDLE: '待机中',
    DRAGGING: '拖拽中',
    HAPPY: '开心互动',
    SLAM: '大坐中',
    SPIN: '螺旋中',
    BOUNCE: '反弹中',
    LEAVING: '挥手离开',
    SPARED: '溜溜笛收起',
    SUMMONING: '召回中',
    DEFEATED: '击破演出',
    HIDDEN: '隐藏复活中',
  });

  const TEAR_THEME_LABELS = Object.freeze({
    red: '血红泪弹',
    white: '乳白 Hush 泪弹',
    purple: '梅子紫泪弹',
  });

  // ui_hearts.png (112x64) 原版 16x16 精确裁切坐标
  const HEART_CROPS = Object.freeze({
    red: {
      full: { x: 0, y: 0 },
      half: { x: 16, y: 0 },
      empty: { x: 32, y: 0 },
      fallbackFull: '#941f24',
      fallbackEmpty: '#a3928c',
    },
    coin: {
      full: { x: 80, y: 0 },
      half: { x: 80, y: 16 },
      empty: { x: 96, y: 0 },
      fallbackFull: '#b47412',
      fallbackEmpty: '#a3928c',
    },
    blue: {
      full: { x: 0, y: 16 },
      half: { x: 16, y: 16 },
      empty: { x: 32, y: 0 },
      fallbackFull: '#33658a',
      fallbackEmpty: '#a3928c',
    },
  });

  function formatCountdown(ms) {
    if (typeof ns.formatRemainingTime === 'function') {
      return ns.formatRemainingTime(ms);
    }
    const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
    const totalSec = Math.ceil(safeMs / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  function validateMinutes(val) {
    if (typeof ns.validateCustomMinutes === 'function') {
      return ns.validateCustomMinutes(val);
    }
    const str = String(val ?? '').trim();
    if (!/^\d+$/.test(str)) {
      return { valid: false, minutes: null, error: '仅支持 1~180 的正整数分钟' };
    }
    const num = Number(str);
    if (!Number.isSafeInteger(num) || num < 1 || num > 180) {
      return { valid: false, minutes: null, error: '分钟数需在 1~180 之间' };
    }
    return { valid: true, minutes: num, error: '' };
  }

  function trimTransparentCanvas(srcCanvas, alphaThreshold = 8) {
    if (!srcCanvas || typeof document === 'undefined') return srcCanvas;
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const ctx = srcCanvas.getContext('2d');
    if (!ctx || w <= 0 || h <= 0) return srcCanvas;
    try {
      const data = ctx.getImageData(0, 0, w, h).data;
      let minX = w;
      let minY = h;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < h; y += 1) {
        const rowOff = y * w * 4;
        for (let x = 0; x < w; x += 1) {
          if (data[rowOff + x * 4 + 3] > alphaThreshold) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) return srcCanvas;
      const cw = maxX - minX + 1;
      const ch = maxY - minY + 1;
      if (minX === 0 && minY === 0 && cw === w && ch === h) return srcCanvas;
      const trimmed = document.createElement('canvas');
      trimmed.width = cw;
      trimmed.height = ch;
      const tctx = trimmed.getContext('2d');
      if (!tctx) return srcCanvas;
      tctx.imageSmoothingEnabled = false;
      tctx.drawImage(srcCanvas, minX, minY, cw, ch, 0, 0, cw, ch);
      return trimmed;
    } catch (_err) {
      return srcCanvas;
    }
  }

  function findRowOpaqueSpan(imgData, width, rowY, alphaThreshold = 8) {
    const rowOff = rowY * width * 4;
    let left = -1;
    let right = -1;
    for (let x = 0; x < width; x += 1) {
      if (imgData[rowOff + x * 4 + 3] > alphaThreshold) {
        if (left < 0) left = x;
        right = x;
      }
    }
    return { left, right };
  }

  function sliceToDataUrl(img, sx, sy, sw, sh, options = {}) {
    if (!img || typeof document === 'undefined') return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const out = options.trimTransparent ? trimTransparentCanvas(canvas) : canvas;
      return out.toDataURL('image/png');
    } catch (_err) {
      return null;
    }
  }

  /**
   * 精确拼接 challengemenucustom.png 便签纸面：
   *   - 去掉底部 6 行全透明空白（208..249 共 42 行）；
   *   - 自动匹配上下段左右描边衔接行并紧裁四周透明留白，杜绝接缝错位与外圈白边。
   */
  function buildChallengeCardDataUrl(img) {
    if (!img || typeof document === 'undefined') return null;
    try {
      const topH = 112;
      const bottomH = 42; // 原 48 行末尾含 6 行全透明空白
      const topCanvas = document.createElement('canvas');
      topCanvas.width = 256;
      topCanvas.height = topH;
      const topCtx = topCanvas.getContext('2d');
      const botCanvas = document.createElement('canvas');
      botCanvas.width = 256;
      botCanvas.height = bottomH;
      const botCtx = botCanvas.getContext('2d');
      if (!topCtx || !botCtx) return null;

      topCtx.imageSmoothingEnabled = false;
      botCtx.imageSmoothingEnabled = false;
      topCtx.drawImage(img, 0, 48, 256, topH, 0, 0, 256, topH);
      botCtx.drawImage(img, 0, 208, 256, bottomH, 0, 0, 256, bottomH);

      // 寻找 topCanvas 末尾区（76..111）与 botCanvas 首行左右边线最贴合的接合行，消除接缝错位
      let joinTopH = topH;
      let botShiftX = 0;
      try {
        const topData = topCtx.getImageData(0, 0, 256, topH).data;
        const botData = botCtx.getImageData(0, 0, 256, bottomH).data;
        const botSpan = findRowOpaqueSpan(botData, 256, 0);
        if (botSpan.left >= 0 && botSpan.right >= botSpan.left) {
          let bestScore = Infinity;
          for (let y = 76; y < topH; y += 1) {
            const topSpan = findRowOpaqueSpan(topData, 256, y);
            if (topSpan.left < 0) continue;
            const leftDiff = Math.abs(topSpan.left - botSpan.left);
            const rightDiff = Math.abs(topSpan.right - botSpan.right);
            const score = leftDiff + rightDiff;
            if (score < bestScore) {
              bestScore = score;
              joinTopH = y + 1;
              botShiftX = Math.round(((topSpan.left - botSpan.left) + (topSpan.right - botSpan.right)) / 2);
            }
          }
          if (Math.abs(botShiftX) > 4) {
            botShiftX = 0;
          }
        }
      } catch (_err) {
        joinTopH = topH;
        botShiftX = 0;
      }

      const merged = document.createElement('canvas');
      merged.width = 256;
      merged.height = joinTopH + bottomH;
      const mctx = merged.getContext('2d');
      if (!mctx) return null;
      mctx.imageSmoothingEnabled = false;
      mctx.drawImage(topCanvas, 0, 0, 256, joinTopH, 0, 0, 256, joinTopH);
      mctx.drawImage(botCanvas, 0, 0, 256, bottomH, botShiftX, joinTopH, 256, bottomH);

      const trimmed = trimTransparentCanvas(merged);
      return trimmed.toDataURL('image/png');
    } catch (_err) {
      return null;
    }
  }

  function toSafeCssBgUrl(urlStr) {
    if (typeof urlStr !== 'string' || urlStr.trim().length === 0) return 'none';
    const escaped = urlStr.trim().replace(/["\\]/g, (ch) => encodeURIComponent(ch));
    return `url("${escaped}")`;
  }

  function injectRawBackgroundCssVars(bundle) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const rootStyle = document.documentElement.style;
    const imgs = bundle && bundle.images && typeof bundle.images === 'object' ? bundle.images : {};
    const emptyScreen = (bundle && bundle.menuEmptyScreen) || imgs.menuEmptyScreen || imgs.uiEmptyScreen || null;
    const menuOverlay = (bundle && bundle.menuOverlay) || imgs.menuOverlay || imgs.uiMenuOverlay || null;
    const menuShadow = (bundle && bundle.menuShadow) || imgs.menuShadow || imgs.uiMenuShadow || null;
    rootStyle.setProperty('--raw-emptyscreen', toSafeCssBgUrl(emptyScreen));
    rootStyle.setProperty('--raw-menuoverlay', toSafeCssBgUrl(menuOverlay));
    rootStyle.setProperty('--raw-menushadow', toSafeCssBgUrl(menuShadow));
  }

  function injectIsaacUiSprites(images) {
    const rootStyle = document.documentElement.style;

    // 1. 空白撕边纸 9-slice（prompt_rebirthdata.png (0,208,400,192)，紧裁外圈全透明边）
    const blankPaperUrl = sliceToDataUrl(images.uiPromptRebirth, 0, 208, 400, 192, { trimTransparent: true });
    if (blankPaperUrl) {
      rootStyle.setProperty('--ui-paper-blank-url', `url("${blankPaperUrl}")`);
    }

    // 2. 便签/导航撕边纸（challengemenucustom.png 去底 6 行空白 + 齐缝拼接，缺图回退 blankPaperUrl）
    const cardPaperUrl = buildChallengeCardDataUrl(images.uiChallengeCustom) || blankPaperUrl;
    if (cardPaperUrl) {
      rootStyle.setProperty('--ui-paper-card-url', `url("${cardPaperUrl}")`);
    }

    if (!blankPaperUrl && !cardPaperUrl) {
      document.documentElement.classList.add('no-paper-sprites');
    } else {
      document.documentElement.classList.remove('no-paper-sprites');
    }

    // 3. 独立图钉（charactermenubg.png (480,0,32,32)）
    const pinUrl = sliceToDataUrl(images.uiCharacterMenuBg, 480, 0, 32, 32);
    if (pinUrl) {
      rootStyle.setProperty('--ui-pin-url', `url("${pinUrl}")`);
    }

    // 4. ► 指针（optionsmenu.png (235,24,18,22)）
    const cursorUrl = sliceToDataUrl(images.uiOptionsMenu, 235, 24, 18, 22);
    if (cursorUrl) {
      rootStyle.setProperty('--ui-cursor-url', `url("${cursorUrl}")`);
    }
  }

  function formatPickupCount(value, cap = 99) {
    if (economyHelper && typeof economyHelper.formatPickupCount === 'function') {
      return economyHelper.formatPickupCount(value, cap);
    }
    const safeCap = typeof cap === 'number' && Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : 99;
    const digits = safeCap >= 100 ? String(safeCap).length : 2;
    const safeVal = Number.isFinite(value) ? Math.floor(value) : 0;
    const clamped = Math.min(safeCap, Math.max(0, safeVal));
    return String(clamped).padStart(digits, '0');
  }

  function drawPickupCoinIcon(canvasEl, hudPickupsImg) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;
    if (hudPickupsImg) {
      ctx.drawImage(hudPickupsImg, 0, 0, 16, 16, 0, 0, canvasEl.width, canvasEl.height);
      return;
    }
    // 无 raw 像素画布兜底：原版风格金黄像素硬币
    ctx.fillStyle = '#1b1411';
    ctx.fillRect(4, 2, 8, 12);
    ctx.fillRect(3, 4, 10, 8);
    ctx.fillStyle = '#d9a426';
    ctx.fillRect(5, 3, 6, 10);
    ctx.fillRect(4, 5, 8, 6);
    ctx.fillStyle = '#fae17d';
    ctx.fillRect(6, 4, 3, 5);
  }

  function drawPickupKeyIcon(canvasEl, hudPickupsImg) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;
    if (hudPickupsImg) {
      // hudpickups.png (128x80) 第一行第 2 格 (16, 0, 16, 16) 为以撒原版银钥匙
      ctx.drawImage(hudPickupsImg, 16, 0, 16, 16, 0, 0, canvasEl.width, canvasEl.height);
      return;
    }
    // 无 raw 像素画布兜底：原版风格斜向像素银钥匙
    ctx.fillStyle = '#1b1411';
    ctx.fillRect(6, 1, 7, 7);
    ctx.fillRect(5, 6, 6, 4);
    ctx.fillRect(3, 8, 6, 6);
    ctx.fillRect(2, 10, 5, 5);
    ctx.fillStyle = '#bfc5cc';
    ctx.fillRect(7, 2, 5, 5);
    ctx.fillRect(6, 7, 3, 3);
    ctx.fillRect(4, 9, 4, 4);
    ctx.fillRect(3, 11, 2, 3);
    ctx.fillStyle = '#1b1411';
    ctx.fillRect(9, 4, 2, 2);
    ctx.fillStyle = '#eef2f6';
    ctx.fillRect(7, 2, 3, 1);
    ctx.fillRect(6, 7, 1, 2);
    ctx.fillRect(4, 9, 1, 2);
  }

  const STAT_LOW_WARNING_THRESHOLD = 30;
  const STAT_WARNING_COLOR = PANEL_INK.updateRed;

  function drawHeartMeter(canvasEl, value, styleKey, uiHeartsImg) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;

    const style = HEART_CROPS[styleKey] || HEART_CROPS.red;
    const safeVal = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
    const halfUnits = Math.round(safeVal / 10);
    const heartSize = Math.min(14, canvasEl.height);
    const stride = Math.max(14, Math.floor((canvasEl.width - heartSize) / 4));

    for (let i = 0; i < 5; i += 1) {
      const heartFill = Math.max(0, Math.min(2, halfUnits - i * 2));
      const dx = i * stride;
      const dy = 0;
      if (uiHeartsImg) {
        const crop = heartFill >= 2 ? style.full : heartFill === 1 ? style.half : style.empty;
        ctx.drawImage(uiHeartsImg, crop.x, crop.y, 16, 16, dx, dy, heartSize, heartSize);
      } else {
        ctx.fillStyle = heartFill > 0 ? style.fallbackFull : style.fallbackEmpty;
        ctx.fillRect(dx + 2, dy + 2, heartFill === 1 ? 5 : 10, 9);
      }
    }
  }

  function drawXpSketchBar(canvasEl, ratio) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
    const totalTicks = 24;
    const filled = Math.round(clamped * totalTicks);
    const step = w / totalTicks;

    for (let i = 0; i < totalTicks; i += 1) {
      const x = Math.round(i * step + 1);
      const barH = i % 3 === 0 ? h - 1 : h - 2;
      const y = Math.round((h - barH) / 2);
      ctx.fillStyle = i < filled ? PANEL_INK.xpFill : PANEL_INK.xpEmpty;
      ctx.fillRect(x, y, Math.max(4, Math.floor(step * 0.56)), barH);
    }
  }

  async function initPanel() {
    const avatarCanvas = document.getElementById('avatar-canvas');
    const avatarCtx = avatarCanvas ? avatarCanvas.getContext('2d') : null;
    const pickupCoinCanvas = document.getElementById('pickup-coin-canvas');
    const pickupKeyCanvas = document.getElementById('pickup-key-canvas');
    const closeBtn = document.getElementById('btn-close-panel');
    const closeXCanvas = document.getElementById('bm-close-x');
    const tabBtns = Array.from(document.querySelectorAll('.tab-item'));
    const tabPanes = Array.from(document.querySelectorAll('.tab-pane'));

    // 左侧档案与独立硬币/钥匙小羊皮纸 BMFont Canvas
    const bmFormName = document.getElementById('bm-form-name');
    const bmLevelTag = document.getElementById('bm-level-tag');
    const bmStateLuck = document.getElementById('bm-state-luck');
    const bmCoinValue = document.getElementById('bm-coin-value');
    const bmKeyValue = document.getElementById('bm-key-value');
    const badgeTimerEl = document.getElementById('badge-timer');
    const bmBadgeTimer = document.getElementById('bm-badge-timer');

    // 养成与互动控件
    const bmXpText = document.getElementById('bm-xp-text');
    const xpSketchCanvas = document.getElementById('xp-sketch-canvas');
    const heartsVitalityCanvas = document.getElementById('hearts-vitality');
    const heartsFullnessCanvas = document.getElementById('hearts-fullness');
    const heartsMoodCanvas = document.getElementById('hearts-mood');
    const bmValVitality = document.getElementById('bm-val-vitality');
    const bmValFullness = document.getElementById('bm-val-fullness');
    const bmValMood = document.getElementById('bm-val-mood');
    const bmWarnVitality = document.getElementById('bm-warn-vitality');
    const bmWarnFullness = document.getElementById('bm-warn-fullness');
    const bmWarnMood = document.getElementById('bm-warn-mood');
    const bmDailyLuckLabel = document.getElementById('bm-daily-luck-label');
    const bmDailyLuckMeta = document.getElementById('bm-daily-luck-meta');
    const bmCheckinStreak = document.getElementById('bm-checkin-streak');
    const dailyCheckinBtn = document.getElementById('btn-daily-checkin');
    const checkinMarkEl = document.getElementById('checkin-mark');
    const bmCheckinTitle = document.getElementById('bm-checkin-title');
    const checkinRewardRowEl = document.getElementById('checkin-reward-row');
    const bmCheckinCoins = document.getElementById('bm-checkin-coins');
    const checkinCoinIconCanvas = document.getElementById('checkin-coin-icon');
    const bmCheckinKeys = document.getElementById('bm-checkin-keys');
    const checkinKeyIconCanvas = document.getElementById('checkin-key-icon');
    const bmCheckinSub = document.getElementById('bm-checkin-sub');
    const supplyGridEl = document.getElementById('supply-grid');
    const careNoticeEl = document.getElementById('care-notice');
    const bmCareNotice = document.getElementById('bm-care-notice');

    const skillBtns = Array.from(document.querySelectorAll('.skill-btn'));
    const bmInteractHint = document.getElementById('bm-interact-hint');
    const fluteToggleBtn = document.getElementById('btn-flute-toggle');
    const bmFluteToggle = document.getElementById('bm-flute-toggle');
    const resetPosBtn = document.getElementById('btn-reset-pos');

    // 换肤与体型
    const skinGridEl = document.getElementById('skin-grid');
    const scaleBtns = Array.from(document.querySelectorAll('#scale-segment .scale-btn'));

    // 专注定时
    const bmTimerStatus = document.getElementById('bm-timer-status');
    const bmTimerCountdown = document.getElementById('bm-timer-countdown');
    const timerRewardBannerEl = document.getElementById('timer-reward-banner');
    const bmTimerReward = document.getElementById('bm-timer-reward');
    const timerPresetBtns = Array.from(document.querySelectorAll('.timer-preset-btn'));
    const customMinutesInput = document.getElementById('custom-minutes-input');
    const bmCustomReward = document.getElementById('bm-custom-reward');
    const startCustomTimerBtn = document.getElementById('btn-start-custom-timer');
    const customTimerErrorEl = document.getElementById('custom-timer-error');
    const bmCustomError = document.getElementById('bm-custom-error');
    const cancelTimerBtn = document.getElementById('btn-cancel-timer');
    const bmCancelTimer = document.getElementById('bm-cancel-timer');

    // 系统设置
    const muteSwitchBtn = document.getElementById('toggle-mute');
    const bmToggleMute = document.getElementById('bm-toggle-mute');
    const autoStartSwitchBtn = document.getElementById('toggle-autostart');
    const bmToggleAutoStart = document.getElementById('bm-toggle-autostart');
    const adjustorCanvas = document.getElementById('sfx-volume-adjustor');
    const bmSfxVolume = document.getElementById('bm-sfx-volume');
    const tearsSwitchBtn = document.getElementById('toggle-tears');
    const bmToggleTears = document.getElementById('bm-toggle-tears');
    const coinDropSwitchBtn = document.getElementById('toggle-coin-drop');
    const bmToggleCoinDrop = document.getElementById('bm-toggle-coin-drop');
    const panelSizeCycleBtn = document.getElementById('btn-panel-size-cycle');
    const bmPanelSizeCycle = document.getElementById('bm-panel-size-cycle');
    const hourlyChimeSwitchBtn = document.getElementById('toggle-hourly-chime');
    const bmToggleHourlyChime = document.getElementById('bm-toggle-hourly-chime');
    const sedentarySwitchBtn = document.getElementById('toggle-sedentary-reminder');
    const bmToggleSedentary = document.getElementById('bm-toggle-sedentary-reminder');
    const hudSwitchBtn = document.getElementById('toggle-hud');
    const bmToggleHud = document.getElementById('bm-toggle-hud');
    const settingsUpdateDotEl = document.getElementById('settings-update-dot');
    const updateActionBtn = document.getElementById('btn-update-action');
    const bmUpdateAction = document.getElementById('bm-update-action');
    const importAssetsBtn = document.getElementById('btn-import-assets');
    const bmImportAssets = document.getElementById('bm-import-assets');
    const importAssetsDotEl = document.getElementById('import-assets-dot');
    const bmAppVersion = document.getElementById('bm-app-version');
    const versionEasterBtn = document.getElementById('btn-version-easter-egg');
    const releaseNoticeEntryBtn = document.getElementById('btn-release-notice');
    const releaseNoticeOverlayEl = document.getElementById('release-notice-overlay');
    const debugUnlockHintEl = document.getElementById('debug-unlock-hint');
    const bmDebugUnlockHint = document.getElementById('bm-debug-unlock-hint');
    const safeQuitBtn = document.getElementById('btn-safe-quit');
    const panelShellEl = document.querySelector('.panel-shell');

    // Batch 7B-UI: 隐藏彩蛋「糖梅调试台 · Debug Console」DOM 控件（无 <select>，对齐定时数字框 + 设置无框选项）
    const debugDrawerEl = document.getElementById('debug-console-drawer');
    const debugCollapseBtn = document.getElementById('btn-debug-collapse');
    const debugIntervalBtn = document.getElementById('btn-debug-showcase-interval');
    const bmDebugInterval = document.getElementById('bm-debug-interval');
    const debugStartInput = document.getElementById('debug-showcase-start');
    const debugCardShowcaseBtn = document.getElementById('btn-debug-card-showcase');
    const debugPillShowcaseBtn = document.getElementById('btn-debug-pill-showcase');
    const debugHorseShowcaseBtn = document.getElementById('btn-debug-horse-showcase');
    const debugShowcaseStopBtn = document.getElementById('btn-debug-showcase-stop');
    const debugStatusBarEl = document.getElementById('debug-showcase-status');
    const bmDebugStatus = document.getElementById('bm-debug-status');
    const debugCardInput = document.getElementById('debug-card-input');
    const debugCardPreviewEl = document.getElementById('debug-card-preview');
    const bmDebugCardPreview = document.getElementById('bm-debug-card-preview');
    const debugCardDirectBtn = document.getElementById('btn-debug-card-direct');
    const debugCardDropBtn = document.getElementById('btn-debug-card-drop');
    const debugPillInput = document.getElementById('debug-pill-input');
    const debugPillPreviewEl = document.getElementById('debug-pill-preview');
    const bmDebugPillPreview = document.getElementById('bm-debug-pill-preview');
    const debugPillHorseCell = document.getElementById('debug-pill-horse-cell');
    const debugPillHorseBtn = document.getElementById('toggle-debug-pill-horse');
    const bmToggleDebugPillHorse = document.getElementById('bm-toggle-debug-pill-horse');
    const debugPillDirectBtn = document.getElementById('btn-debug-pill-direct');
    const debugPillDropBtn = document.getElementById('btn-debug-pill-drop');
    const debugSpawnBtns = Array.from(document.querySelectorAll('.debug-spawn-btn'));
    const debugGrantCoinsBtn = document.getElementById('btn-debug-grant-coins');
    const debugGrantKeysBtn = document.getElementById('btn-debug-grant-keys');
    const debugStatsFullBtn = document.getElementById('btn-debug-stats-full');
    const debugStatsLowBtn = document.getElementById('btn-debug-stats-low');

    // 地下室极简纯羊皮纸三段式 UI 控件（100% BMFont 面板像素字体）
    const basementUi = ns.basementUi || null;
    const pocketCatalogHelper = ns.pocketCatalog || null;
    const basementStageEls = {
      entry: document.getElementById('basement-stage-entry'),
      door: document.getElementById('basement-stage-door'),
      shop: document.getElementById('basement-stage-shop'),
      treasure: document.getElementById('basement-stage-treasure'),
      dice: document.getElementById('basement-stage-dice'),
    };
    const roomBtns = {
      shop: document.getElementById('btn-room-shop'),
      treasure: document.getElementById('btn-room-treasure'),
      dice: document.getElementById('btn-room-dice'),
    };
    const entryIconCanvases = {
      shop: document.getElementById('entry-icon-shop'),
      treasure: document.getElementById('entry-icon-treasure'),
      dice: document.getElementById('entry-icon-dice'),
    };
    const entryLabelCanvases = {
      shop: document.getElementById('bm-entry-shop'),
      treasure: document.getElementById('bm-entry-treasure'),
      dice: document.getElementById('bm-entry-dice'),
    };
    const bmEntryShopCd = document.getElementById('bm-entry-shop-cd');
    const bmEntryTreasureCd = document.getElementById('bm-entry-treasure-cd');
    const quickRefreshBtn = document.getElementById('btn-basement-quick-refresh');
    const bmQuickRefresh = document.getElementById('bm-basement-quick-refresh');

    // 独立图鉴一级页签控件（居中三入口目录 + 道具图鉴 / 卡牌图鉴 / 药丸图鉴）
    const codexStageEls = {
      hub: document.getElementById('codex-stage-hub'),
      items: document.getElementById('codex-stage-items'),
      cards: document.getElementById('codex-stage-cards'),
      pills: document.getElementById('codex-stage-pills'),
    };
    const codexHubEntryBtns = {
      items: document.getElementById('btn-codex-entry-items'),
      cards: document.getElementById('btn-codex-entry-cards'),
      pills: document.getElementById('btn-codex-entry-pills'),
    };
    const codexHubIconCanvases = {
      items: document.getElementById('codex-entry-icon-items'),
      cards: document.getElementById('codex-entry-icon-cards'),
      pills: document.getElementById('codex-entry-icon-pills'),
    };
    const codexHubLabelCanvases = {
      items: document.getElementById('bm-codex-entry-items'),
      cards: document.getElementById('bm-codex-entry-cards'),
      pills: document.getElementById('bm-codex-entry-pills'),
    };
    const codexHubCountCanvases = {
      items: document.getElementById('bm-codex-entry-items-count'),
      cards: document.getElementById('bm-codex-entry-cards-count'),
      pills: document.getElementById('bm-codex-entry-pills-count'),
    };
    const bmCodexHubHint = document.getElementById('bm-codex-hub-hint');

    // 卡牌图鉴控件
    const cardsCodexBackBtn = document.getElementById('btn-cards-codex-back');
    const cardCodexModeBtns = Array.from(document.querySelectorAll('[data-card-codex-mode]'));
    const bmCardsCodexCount = document.getElementById('bm-cards-codex-count');
    const cardsCodexGridWrapEl = document.getElementById('cards-codex-grid-wrap');
    const cardsCodexCanvas = document.getElementById('cards-codex-canvas');
    const cardsCodexLockViewEl = document.getElementById('cards-codex-lock-view');
    const bmCardsLockTitle = document.getElementById('bm-cards-lock-title');
    const bmCardsLockSub = document.getElementById('bm-cards-lock-sub');
    const bmCardsDetailTitle = document.getElementById('bm-cards-detail-title');
    const bmCardsDetailDesc1 = document.getElementById('bm-cards-detail-desc1');
    const bmCardsDetailDesc2 = document.getElementById('bm-cards-detail-desc2');

    // 药丸图鉴控件
    const pillsCodexBackBtn = document.getElementById('btn-pills-codex-back');
    const pillCodexModeBtns = Array.from(document.querySelectorAll('[data-pill-codex-mode]'));
    const bmPillsCodexCount = document.getElementById('bm-pills-codex-count');
    const pillsAppearanceWrapEl = document.getElementById('pills-appearance-wrap');
    const pillsAppearanceCanvas = document.getElementById('pills-appearance-canvas');
    const pillsEffectWrapEl = document.getElementById('pills-effect-wrap');
    const pillsEffectCanvas = document.getElementById('pills-effect-canvas');
    const pillsEffectPagerEl = document.getElementById('pills-effect-pager');
    const pillsPrevBtn = document.getElementById('btn-pills-prev');
    const bmPillsPrev = document.getElementById('bm-pills-prev');
    const bmPillsPage = document.getElementById('bm-pills-page');
    const pillsNextBtn = document.getElementById('btn-pills-next');
    const bmPillsNext = document.getElementById('bm-pills-next');
    const bmPillsDetailTitle = document.getElementById('bm-pills-detail-title');
    const bmPillsDetailDesc1 = document.getElementById('bm-pills-detail-desc1');
    const bmPillsDetailDesc2 = document.getElementById('bm-pills-detail-desc2');

    // 阶段 2 门锁控件
    const doorBackBtn = document.getElementById('btn-door-back');
    const doorCanvasBtn = document.getElementById('btn-door-canvas');
    const doorCanvasEl = document.getElementById('basement-door-canvas');
    const bmDoorFeedback = document.getElementById('bm-door-feedback');

    // 阶段 3A 商店控件
    const shopBackBtn = document.getElementById('btn-shop-back');
    const shopMidRowEl = document.getElementById('shop-mid-row');
    const shopBotRowEl = document.getElementById('shop-bot-row');
    const restockBtn = document.getElementById('btn-restock-machine');
    const restockCanvasEl = document.getElementById('restock-machine-canvas');
    const shopkeeperCanvasEl = document.getElementById('shopkeeper-canvas');
    const shopDropsLayerEl = document.getElementById('shop-drops-layer');
    const bmShopHover = document.getElementById('bm-shop-hover');
    const collectAllDropsBtn = document.getElementById('btn-collect-all-drops');
    const bmCollectAllDrops = document.getElementById('bm-collect-all-drops');

    // 阶段 3B 宝箱房控件
    const treasureBackBtn = document.getElementById('btn-treasure-back');
    const treasurePedestalBtn = document.getElementById('btn-treasure-pedestal');
    const treasurePedestalCanvas = document.getElementById('treasure-pedestal-canvas');
    const bmTreasureName = document.getElementById('bm-treasure-name');

    // 阶段 3C 骰子房控件
    const diceBackBtn = document.getElementById('btn-dice-back');
    const diceFloorBtn = document.getElementById('btn-dice-floor');
    const diceFloorCanvas = document.getElementById('dice-floor-canvas');
    const bmDiceResult = document.getElementById('bm-dice-result');

    // 阶段 3D 单图集像素道具图鉴控件
    const codexBackBtn = document.getElementById('btn-codex-back');
    const codexStatusBtns = Array.from(document.querySelectorAll('[data-codex-status]'));
    const codexQualityBtn = document.getElementById('btn-codex-quality');
    const bmCodexQuality = document.getElementById('bm-codex-quality');
    const bmCodexCount = document.getElementById('bm-codex-count');
    const codexGridWrapEl = document.getElementById('codex-grid-wrap');
    const codexGridCanvas = document.getElementById('codex-grid-canvas');
    const codexPagerEl = document.getElementById('codex-pager');
    const codexPrevBtn = document.getElementById('btn-codex-prev');
    const bmCodexPrev = document.getElementById('bm-codex-prev');
    const bmCodexPage = document.getElementById('bm-codex-page');
    const codexNextBtn = document.getElementById('btn-codex-next');
    const bmCodexNext = document.getElementById('bm-codex-next');
    const codexCompatViewEl = document.getElementById('codex-compat-view');
    const codexCompatRowEl = document.getElementById('codex-compat-row');
    const bmCodexDetailTitle = document.getElementById('bm-codex-detail-title');
    const bmCodexDetailDesc1 = document.getElementById('bm-codex-detail-desc1');
    const bmCodexDetailDesc2 = document.getElementById('bm-codex-detail-desc2');

    const basementBackBtns = [
      doorBackBtn,
      shopBackBtn,
      treasureBackBtn,
      diceBackBtn,
      codexBackBtn,
      cardsCodexBackBtn,
      pillsCodexBackBtn,
    ].filter(Boolean);

    let state = {
      skin: 'classic',
      effectiveSkin: 'classic',
      scale: 2,
      muted: false,
      sfxVolume: 3,
      tearsEnabled: true,
      coinDropEnabled: true,
      autoStart: true,
      startupFluteEnabled: true,
      hourlyChimeEnabled: true,
      sedentaryReminderEnabled: true,
      disabled_interactive_ids: [],
      economy: {
        coins: 0,
        keys: 0,
        has_deep_pockets: false,
        coinCap: 99,
        keyCap: 99,
        xp: 0,
        level: 1,
        title: '小小以撒',
        currentLevelXp: 0,
        nextLevelXp: 50,
        xpProgressRatio: 0,
        vitality: 80,
        fullness: 80,
        mood: 80,
        luck: 0,
        daily_luck: 0,
        daily_luck_date: '',
        maxDailyLuck: 10,
        effectiveLuck: 0,
        checkedInToday: false,
        checkin_streak: 0,
        total_coins_earned: 0,
        supplies: economyHelper ? economyHelper.DEFAULT_ECONOMY_CONFIG.supplies : [],
      },
      careNotice: null,
      basement: {
        today: '',
        collected_item_ids: [],
        collectionStats: { total: 720, collected: 0, uncollected: 720, ratio: 0 },
        quickRefresh: { cooldownMs: 600000, cooldownRemainingMs: 0, lastRefreshTs: 0 },
        shop: {
          unlockedToday: false,
          openKeyCost: 1,
          slots: [],
          restockCost: 5,
          restockCount: 0,
          restockBroken: false,
          nextRestockBreakChance: 0,
          pendingHalfPrice: false,
        },
        treasure: { openKeyCost: 1, freeOpenAvailable: false, room: null },
        dice: { openKeyCost: 2, room: null, lastResult: null },
      },
      pocket_codex: {
        collected_tarot_ids: [],
        collected_reverse_tarot_ids: [],
        collected_pill_color_ids: [],
        collected_pill_effect_ids: [],
      },
      deathCertificateSprite: null,
      pocketCatalogReady: false,
      hudVisible: false,
      petState: 'idle',
      stateLabel: 'IDLE',
      isSpared: false,
      fluteVisible: false,
      petInteractive: true,
      version: '1.0.1',
      updateState: {
        status: 'idle',
        currentVersion: '1.0.1',
        latestVersion: null,
        hasUpdate: false,
        percent: 0,
        releaseUrl: 'https://github.com/Mcphist2022/baby-plum-pet/releases/latest',
        canAutoInstall: false,
        errorCode: null,
      },
      importState: {
        status: 'idle',
        running: false,
        message: '',
        error: '',
        assetsMissing: false,
        coreMissing: false,
        extendedMissing: false,
        missingTier: 'none',
        extendedMissingCount: 0,
      },
      pomodoro: {
        running: false,
        mode: null,
        customMinutes: null,
        durationMs: 0,
        remainingMs: 0,
        formatted: '',
        endsAtEpochMs: null,
      },
    };

    const spriteLoader = ns.SpriteLoader ? new ns.SpriteLoader() : null;
    const uiAudio = ns.AudioManager ? new ns.AudioManager({ muted: false, sfxVolume: 3 }) : null;
    const bmfont = ns.IsaacBMFont
      ? new ns.IsaacBMFont({
          readBytes:
            bridge && typeof bridge.getBmFontBytes === 'function' ? () => bridge.getBmFontBytes() : null,
        })
      : null;

    const [initialState, assetBundle, initialPocketCatalog] = await Promise.all([
      bridge && typeof bridge.getState === 'function' ? bridge.getState().catch(() => null) : Promise.resolve(null),
      bridge && typeof bridge.getAssetBundle === 'function'
        ? bridge.getAssetBundle().catch(() => null)
        : Promise.resolve(null),
      bridge && typeof bridge.getPocketCatalog === 'function'
        ? bridge.getPocketCatalog().catch(() => null)
        : Promise.resolve(null),
      bmfont ? bmfont.load() : Promise.resolve(null),
    ]);
    let pocketCatalog = initialPocketCatalog && initialPocketCatalog.ready ? initialPocketCatalog : null;

    if (bmfont) {
      ns.bmfont = bmfont;
      root.BabyPlum = ns;
    }

    if (initialState && typeof initialState === 'object') {
      state = Object.assign({}, state, initialState);
    }

    injectRawBackgroundCssVars(assetBundle);

    if (uiAudio) {
      uiAudio.setMuted(Boolean(state.muted));
      uiAudio.setVolume(typeof state.sfxVolume === 'number' ? state.sfxVolume : 3);
      if (assetBundle && assetBundle.sfx) {
        await uiAudio.preloadFromBundle(assetBundle.sfx);
      }
    }

    function playUiSfx(name) {
      if (!uiAudio) return false;
      uiAudio.unlock();
      return Boolean(uiAudio.play(name));
    }

    if (spriteLoader && assetBundle) {
      await spriteLoader.loadFromBundle(assetBundle);
    }

    const adjustorFrames =
      typeof ns.parseAdjustor1FramesFromAnm2 === 'function'
        ? ns.parseAdjustor1FramesFromAnm2(assetBundle && assetBundle.anm2 ? assetBundle.anm2.optionsMenu : '')
        : ns.DEFAULT_ADJUSTOR1_FRAMES;

    const skinsManifest =
      spriteLoader && typeof spriteLoader.getSkinsManifest === 'function'
        ? spriteLoader.getSkinsManifest()
        : ns.DEFAULT_SKINS_MANIFEST;

    if (spriteLoader && spriteLoader.images) {
      injectIsaacUiSprites(spriteLoader.images);
    }

    let uiHeartsImg = spriteLoader && spriteLoader.images ? spriteLoader.images.uiHearts : null;
    let hudPickupsImg = spriteLoader && spriteLoader.images ? spriteLoader.images.hudPickups : null;
    let uiOptionsMenuImg = spriteLoader && spriteLoader.images ? spriteLoader.images.uiOptionsMenu : null;
    drawPickupCoinIcon(pickupCoinCanvas, hudPickupsImg);
    drawPickupKeyIcon(pickupKeyCanvas, hudPickupsImg);
    drawPickupCoinIcon(checkinCoinIconCanvas, hudPickupsImg);
    drawPickupKeyIcon(checkinKeyIconCanvas, hudPickupsImg);

    // BMFont 文本绘制缓存：纳入当前 devicePixelRatio（适配 Electron setZoomFactor + Windows 高 DPI）
    let bmCache = new WeakMap();
    function getCurrentPanelDpr() {
      const raw =
        typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
          ? window.devicePixelRatio
          : 1;
      return Number(Math.min(3, Math.max(1, raw)).toFixed(3));
    }
    let lastRenderedDpr = getCurrentPanelDpr();

    function clearBmCanvas(canvasEl) {
      if (!canvasEl) return;
      if (bmCache.get(canvasEl) === '') return;
      bmCache.set(canvasEl, '');
      canvasEl.width = 1;
      canvasEl.height = 1;
      canvasEl.style.width = '0px';
      canvasEl.style.height = '0px';
      const ctx = canvasEl.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, 1, 1);
    }

    function paintBmText(canvasEl, text, options = {}) {
      if (!canvasEl || !bmfont) return;
      const str = text === null || text === undefined ? '' : String(text);
      if (str.length === 0) {
        clearBmCanvas(canvasEl);
        return;
      }
      const scale = Number.isFinite(options.scale) ? options.scale : 1;
      const color = options.color || PANEL_INK.primary;
      const jitter = options.jitter || 'handwritten';
      const seed = options.seed !== undefined ? options.seed : str;
      const dpr = getCurrentPanelDpr();
      const bmMode =
        typeof bmfont.getStatus === 'function' && bmfont.getStatus() && bmfont.getStatus().usingBmFont ? 'bm' : 'fb';
      const key = `${bmMode}|${dpr}|${str}|${scale}|${color}|${jitter}|${seed}`;
      if (bmCache.get(canvasEl) === key) return;
      bmCache.set(canvasEl, key);
      bmfont.renderToCanvasElement(canvasEl, str, {
        scale,
        color,
        jitter,
        seed,
        dpr,
        padX: Number.isFinite(options.padX) ? options.padX : undefined,
        padY: Number.isFinite(options.padY) ? options.padY : undefined,
      });
    }

    function paintDebugStaticBmLabels() {
      const debugStaticEls = document.querySelectorAll('[data-bm-debug]');
      for (const el of debugStaticEls) {
        const text = el.getAttribute('data-bm-debug') || '';
        const scale = Number(el.getAttribute('data-bm-scale')) || 0.56;
        const jitter = el.getAttribute('data-bm-jitter') || 'handwritten';
        const colorKey = el.getAttribute('data-bm-color') || 'primary';
        const color = DEBUG_INK[colorKey] || colorKey || DEBUG_INK.primary;
        paintBmText(el, text, { scale, jitter, color, seed: `dbg:${text}`, padY: 1 });
      }
    }

    function paintStaticBmLabels() {
      paintBmText(closeXCanvas, '×', { scale: 0.92, color: PANEL_INK.primary, jitter: 'handwritten', seed: 'close-x', padX: 3, padY: 1 });

      const staticEls = document.querySelectorAll('[data-bm-static]');
      for (const el of staticEls) {
        const text = el.getAttribute('data-bm-static') || '';
        const scale = Number(el.getAttribute('data-bm-scale')) || 1;
        const jitter = el.getAttribute('data-bm-jitter') || 'handwritten';
        const colorKey = el.getAttribute('data-bm-color') || 'primary';
        const color = PANEL_INK[colorKey] || colorKey || PANEL_INK.primary;
        paintBmText(el, text, { scale, jitter, color, seed: text });
      }

      paintDebugStaticBmLabels();
    }

    let activeTabId = 'nurture';
    function renderTabLabels() {
      for (const btn of tabBtns) {
        const canvas = btn.querySelector('.tab-bm');
        const label = canvas ? canvas.getAttribute('data-tab-label') || '' : '';
        const active = btn.dataset.tab === activeTabId;
        paintBmText(canvas, label, {
          scale: 0.78,
          color: active ? PANEL_INK.accent : PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `tab:${btn.dataset.tab}`,
        });
      }
    }

    paintStaticBmLabels();
    renderTabLabels();

    // 1. 构建 4 套裸纸皮肤入口（严格单 ► 指针逻辑）
    const skinCards = new Map();
    const skinOrder = Array.isArray(skinsManifest.skins) ? skinsManifest.skins.map((s) => s.id) : [];

    function clearSkinHoverState() {
      if (!skinGridEl) return;
      skinGridEl.classList.remove('has-hover');
      for (const entry of skinCards.values()) {
        entry.card.classList.remove('hovered');
      }
    }

    function drawSkinPreview(canvasEl, skinDef) {
      if (!canvasEl) return;
      const ctx = canvasEl.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      ctx.imageSmoothingEnabled = false;

      const img =
        spriteLoader && spriteLoader.images ? spriteLoader.images[skinDef.sheet_key] || spriteLoader.images.babyplum : null;
      if (img && skinDef.preview_crop) {
        const c = skinDef.preview_crop;
        const size = Math.min(canvasEl.width, canvasEl.height);
        ctx.drawImage(img, c.x, c.y, c.width, c.height, 0, 0, size, size);
      } else {
        ctx.fillStyle = skinDef.accent_color || '#7d2922';
        ctx.fillRect(6, 6, 30, 30);
      }
    }

    function buildSkinCards() {
      if (!skinGridEl || !skinsManifest || !Array.isArray(skinsManifest.skins)) return;
      skinGridEl.innerHTML = '';
      skinCards.clear();

      for (const skinDef of skinsManifest.skins) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'skin-item';
        card.dataset.skin = skinDef.id;
        card.setAttribute('aria-label', skinDef.name);

        const cursor = document.createElement('span');
        cursor.className = 'mini-cursor';
        cursor.setAttribute('aria-hidden', 'true');

        const previewCanvas = document.createElement('canvas');
        previewCanvas.className = 'skin-preview-canvas';
        previewCanvas.width = 32;
        previewCanvas.height = 32;
        drawSkinPreview(previewCanvas, skinDef);

        const info = document.createElement('div');
        info.className = 'skin-info';
        const nameCanvas = document.createElement('canvas');
        nameCanvas.className = 'bm-canvas';
        const subCanvas = document.createElement('canvas');
        subCanvas.className = 'bm-canvas';
        const tearCanvas = document.createElement('canvas');
        tearCanvas.className = 'bm-canvas';

        paintBmText(subCanvas, skinDef.subtitle || '', {
          scale: 0.44,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `skin-sub:${skinDef.id}`,
          padY: 1,
        });
        paintBmText(tearCanvas, TEAR_THEME_LABELS[skinDef.tear_theme] || TEAR_THEME_LABELS.red, {
          scale: 0.46,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `skin-tear:${skinDef.id}`,
          padY: 1,
        });

        info.appendChild(nameCanvas);
        info.appendChild(subCanvas);
        info.appendChild(tearCanvas);

        card.appendChild(cursor);
        card.appendChild(previewCanvas);
        card.appendChild(info);

        card.addEventListener('mouseenter', () => {
          for (const entry of skinCards.values()) {
            entry.card.classList.toggle('hovered', entry.card === card);
          }
          skinGridEl.classList.add('has-hover');
        });

        card.addEventListener('mouseleave', () => {
          card.classList.remove('hovered');
          if (!skinGridEl.querySelector('.skin-item.hovered')) {
            skinGridEl.classList.remove('has-hover');
          }
        });

        card.addEventListener('click', () => {
          const prevIdx = skinOrder.indexOf(state.skin);
          const nextIdx = skinOrder.indexOf(skinDef.id);
          playUiSfx(nextIdx < prevIdx ? 'character_select_left' : 'character_select_right');
          if (bridge) bridge.sendCommand('skin:set', skinDef.id);
        });

        skinGridEl.appendChild(card);
        skinCards.set(skinDef.id, { card, nameCanvas, def: skinDef });
      }

      skinGridEl.addEventListener('mouseleave', clearSkinHoverState);
    }

    buildSkinCards();

    // 2. 构建裸纸金币补给项
    const supplyButtons = new Map();
    function ensureSupplyButtons(supplies) {
      if (!supplyGridEl || !Array.isArray(supplies) || supplies.length === 0) return;
      if (supplyButtons.size === supplies.length) return;
      supplyGridEl.innerHTML = '';
      supplyButtons.clear();

      for (const item of supplies) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'paper-action supply-btn';
        btn.dataset.supplyId = item.id;

        const line = document.createElement('span');
        line.className = 'action-line';
        const cur = document.createElement('span');
        cur.className = 'mini-cursor';
        cur.setAttribute('aria-hidden', 'true');
        const titleCanvas = document.createElement('canvas');
        titleCanvas.className = 'bm-canvas';
        paintBmText(titleCanvas, `${item.name} ${item.cost}¢`, {
          scale: 0.54,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `supply:${item.id}`,
          padY: 1,
        });
        line.appendChild(cur);
        line.appendChild(titleCanvas);

        const descCanvas = document.createElement('canvas');
        descCanvas.className = 'bm-canvas action-sub-canvas';
        paintBmText(descCanvas, item.desc || '', {
          scale: 0.43,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `supply-desc:${item.id}`,
          padY: 1,
        });

        btn.appendChild(line);
        btn.appendChild(descCanvas);

        btn.addEventListener('click', () => {
          const curCoins =
            state.economy && Number.isFinite(state.economy.coins) ? state.economy.coins : 0;
          if (curCoins < item.cost) {
            playUiSfx('beep');
            return;
          }
          // 投喂成功由主宠物窗口播放糖梅溜溜笛音效，面板侧不叠加通用 beep 避免冲突
          if (bridge) bridge.sendCommand('care:supply', item.id);
        });

        supplyGridEl.appendChild(btn);
        supplyButtons.set(item.id, { btn, item });
      }
    }

    // 3. 11 帧 Adjustor1 音量竖杠渲染与点击/拖拽交互
    function renderVolumeAdjustor(level) {
      const normalizedVol = Math.min(10, Math.max(0, Math.round(Number.isFinite(level) ? level : 3)));
      if (adjustorCanvas) {
        adjustorCanvas.setAttribute('aria-valuenow', String(normalizedVol));
        const ctx = adjustorCanvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, adjustorCanvas.width, adjustorCanvas.height);
          if (typeof ns.drawAdjustor1Bar === 'function') {
            ns.drawAdjustor1Bar(
              ctx,
              uiOptionsMenuImg,
              normalizedVol,
              0,
              0,
              adjustorCanvas.width,
              adjustorCanvas.height,
              { frames: adjustorFrames }
            );
          }
        }
      }
      paintBmText(bmSfxVolume, `${normalizedVol}/10`, {
        scale: 0.6,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'sfx-vol',
      });
    }

    // 4. 定时显示
    function getLiveRemainingMs() {
      const pomo = state.pomodoro;
      if (!pomo || !pomo.running) return 0;
      if (Number.isFinite(pomo.endsAtEpochMs)) {
        return Math.max(0, pomo.endsAtEpochMs - Date.now());
      }
      return Math.max(0, Number.isFinite(pomo.remainingMs) ? pomo.remainingMs : 0);
    }

    function updateCustomRewardPreview() {
      if (!customMinutesInput) return;
      const check = validateMinutes(customMinutesInput.value);
      if (!check.valid) {
        paintBmText(bmCustomReward, '1~180 整数', {
          scale: 0.56,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: 'custom-rew',
        });
        return;
      }
      const coins =
        economyHelper && typeof economyHelper.computeTimerRewardCoins === 'function'
          ? economyHelper.computeTimerRewardCoins('custom', check.minutes)
          : Math.max(1, Math.ceil(check.minutes * 0.6));
      paintBmText(bmCustomReward, `完成奖 +${coins}¢`, {
        scale: 0.56,
        color: PANEL_INK.reward,
        jitter: 'subtle',
        seed: 'custom-rew',
      });
    }

    function renderTimerDisplay() {
      const pomo = state.pomodoro;
      const running = Boolean(pomo && pomo.running);
      const remMs = getLiveRemainingMs();
      const text = running ? formatCountdown(remMs) : '00:00';

      paintBmText(bmTimerCountdown, text, {
        scale: 1.48,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'timer-clock',
      });

      let modeText = '未开启定时（完成后自动发币）';
      if (running) {
        modeText = '定时运行中';
        if (pomo.mode === 'test') modeText = '10秒测试 倒计时中';
        else if (pomo.mode === '25m') modeText = '25分钟专注 倒计时中';
        else if (pomo.mode === '45m') modeText = '45分钟专注 倒计时中';
        else if (pomo.mode === 'custom' && Number.isFinite(pomo.customMinutes)) {
          modeText = `自定义 ${pomo.customMinutes} 分钟 倒计时中`;
        }
      }
      paintBmText(bmTimerStatus, modeText, {
        scale: 0.62,
        color: running ? PANEL_INK.primary : PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'timer-status',
      });

      if (badgeTimerEl) {
        if (running) {
          paintBmText(bmBadgeTimer, `定时 ${text}`, {
            scale: 0.54,
            color: PANEL_INK.primary,
            jitter: 'subtle',
            seed: 'badge-timer',
          });
          badgeTimerEl.classList.remove('hidden');
        } else {
          badgeTimerEl.classList.add('hidden');
        }
      }

      for (const btn of timerPresetBtns) {
        const selected = running && pomo.mode === btn.dataset.mode;
        btn.classList.toggle('selected', selected);
        const c = btn.querySelector('.preset-bm');
        const label = c ? c.getAttribute('data-preset-label') || '' : '';
        paintBmText(c, label, {
          scale: 0.68,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `preset:${btn.dataset.mode}`,
        });
      }

      if (cancelTimerBtn) {
        cancelTimerBtn.disabled = !running;
      }
      paintBmText(bmCancelTimer, '取消定时', {
        scale: 0.7,
        color: running ? PANEL_INK.primary : PANEL_INK.secondary,
        jitter: 'handwritten',
        seed: 'cancel-timer',
      });
    }

    function applyBareToggleUi(btn, canvasEl, isOn, seedKey, scale = 0.78) {
      if (!btn) return;
      const on = Boolean(isOn);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
      paintBmText(canvasEl, on ? '开' : '关', {
        scale,
        color: on ? PANEL_INK.primary : PANEL_INK.mutedOff,
        jitter: 'handwritten',
        seed: `${seedKey}:${on ? 'on' : 'off'}`,
      });
    }

    let lastFeedFailNoticeTs = 0;
    let upToDateDisplayUntil = 0;
    let upToDateResetTimer = null;
    let downloadedFallbackReady = false;
    let downloadedFallbackTimer = null;
    let lastUpdateStatus = 'idle';
    let lastUpdateBtnText = '检查更新';

    function renderUpdateUi() {
      const upd = state.updateState && typeof state.updateState === 'object' ? state.updateState : {};
      const curStatus = typeof upd.status === 'string' ? upd.status : 'idle';
      if (curStatus === 'up-to-date' && lastUpdateStatus === 'checking') {
        upToDateDisplayUntil = Date.now() + 4000;
        if (upToDateResetTimer !== null) {
          window.clearTimeout(upToDateResetTimer);
        }
        upToDateResetTimer = window.setTimeout(() => {
          upToDateResetTimer = null;
          renderUpdateUi();
        }, 4100);
      } else if (curStatus !== 'up-to-date') {
        upToDateDisplayUntil = 0;
        if (upToDateResetTimer !== null) {
          window.clearTimeout(upToDateResetTimer);
          upToDateResetTimer = null;
        }
      }

      if (curStatus === 'downloaded' && lastUpdateStatus !== 'downloaded') {
        downloadedFallbackReady = false;
        if (downloadedFallbackTimer !== null) {
          window.clearTimeout(downloadedFallbackTimer);
        }
        downloadedFallbackTimer = window.setTimeout(() => {
          downloadedFallbackTimer = null;
          downloadedFallbackReady = true;
          renderUpdateUi();
        }, 3500);
      } else if (curStatus !== 'downloaded') {
        downloadedFallbackReady = false;
        if (downloadedFallbackTimer !== null) {
          window.clearTimeout(downloadedFallbackTimer);
          downloadedFallbackTimer = null;
        }
      }
      lastUpdateStatus = curStatus;

      const showUpToDateBrief = curStatus === 'up-to-date' && Date.now() < upToDateDisplayUntil;
      const ui = resolveUpdateActionUi(upd, {
        showUpToDateBrief,
        showManualRestart: downloadedFallbackReady,
      });
      const dotVisible = Boolean(upd && upd.hasUpdate === true);
      lastUpdateBtnText = ui.label;

      if (settingsUpdateDotEl) {
        settingsUpdateDotEl.classList.toggle('hidden', !dotVisible);
      }
      if (updateActionBtn) {
        updateActionBtn.disabled = Boolean(ui.disabled);
        updateActionBtn.setAttribute('aria-label', ui.ariaLabel);
        updateActionBtn.title = ui.ariaLabel;
      }
      paintBmText(bmUpdateAction, ui.label, {
        scale: 0.64,
        color: ui.color,
        jitter: 'handwritten',
        seed: `update-action:${curStatus}:${ui.label}`,
      });
    }

    let lastImportBtnText = '导入素材';

    function renderImportUi() {
      const imp = state.importState && typeof state.importState === 'object' ? state.importState : {};
      const ui = resolveImportActionUi(imp);
      lastImportBtnText = ui.label;

      if (importAssetsDotEl) {
        importAssetsDotEl.classList.toggle('hidden', !ui.showMissingDot);
      }
      if (importAssetsBtn) {
        importAssetsBtn.disabled = Boolean(ui.disabled);
        importAssetsBtn.setAttribute('aria-label', ui.ariaLabel);
        importAssetsBtn.title = ui.ariaLabel;
      }
      const scale = ui.label.length > 6 ? 0.54 : 0.64;
      paintBmText(bmImportAssets, ui.label, {
        scale,
        color: ui.color,
        jitter: 'handwritten',
        seed: `import-action:${imp.status || 'idle'}:${ui.label}`,
      });
    }

    // 5. 渲染只读状态快照
    function renderState() {
      const normalizedVol =
        typeof state.sfxVolume === 'number' && Number.isFinite(state.sfxVolume)
          ? Math.min(10, Math.max(0, Math.round(state.sfxVolume)))
          : 3;
      if (uiAudio) {
        uiAudio.setMuted(Boolean(state.muted));
        uiAudio.setVolume(normalizedVol);
      }

      const skinId = state.skin || 'classic';
      const skinDef =
        spriteLoader && typeof spriteLoader.getSkinDef === 'function'
          ? spriteLoader.getSkinDef(skinId)
          : skinsManifest.skins[0];

      const eco = state.economy && typeof state.economy === 'object' ? state.economy : {};
      const coins = Number.isFinite(eco.coins) ? eco.coins : 0;
      const keys = Number.isFinite(eco.keys) ? eco.keys : 0;
      const coinCap =
        economyHelper && typeof economyHelper.getCoinCap === 'function'
          ? economyHelper.getCoinCap(eco)
          : eco.has_deep_pockets
          ? 999
          : 99;
      const keyCap = Number.isFinite(eco.keyCap) && eco.keyCap >= 1 ? eco.keyCap : 99;
      const level = Number.isFinite(eco.level) ? eco.level : 1;
      const title = typeof eco.title === 'string' && eco.title.length > 0 ? eco.title : '小小以撒';
      const curXp = Number.isFinite(eco.currentLevelXp) ? eco.currentLevelXp : 0;
      const nextXp = Number.isFinite(eco.nextLevelXp) && eco.nextLevelXp > 0 ? eco.nextLevelXp : 50;
      const xpRatio = Number.isFinite(eco.xpProgressRatio) ? eco.xpProgressRatio : Math.min(1, curXp / nextXp);
      const vitality = Number.isFinite(eco.vitality) ? eco.vitality : 80;
      const fullness = Number.isFinite(eco.fullness) ? eco.fullness : 80;
      const mood = Number.isFinite(eco.mood) ? eco.mood : 80;
      const dailyLuck = Number.isFinite(eco.daily_luck) ? Math.max(0, Math.min(10, Math.floor(eco.daily_luck))) : 0;
      const maxDailyLuck = Number.isFinite(eco.maxDailyLuck) && eco.maxDailyLuck > 0 ? Math.floor(eco.maxDailyLuck) : 10;
      const effLuck = Number.isFinite(eco.effectiveLuck) ? eco.effectiveLuck : Number.isFinite(eco.luck) ? eco.luck : 0;
      const streak = Number.isFinite(eco.checkin_streak) ? eco.checkin_streak : 0;
      const checkedInToday = Boolean(eco.checkedInToday);

      paintBmText(bmFormName, skinDef ? skinDef.name : '糖梅宝宝', {
        scale: 0.62,
        color: PANEL_INK.primary,
        jitter: 'handwritten',
        seed: 'form-name',
        padY: 1,
      });
      paintBmText(bmLevelTag, `Lv.${level} ${title}`, {
        scale: 0.48,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'level-tag',
        padY: 1,
      });
      const stateText = STATE_BADGE_MAP[state.stateLabel] || state.stateLabel || '待机中';
      paintBmText(bmStateLuck, `${stateText} · LUCK+${effLuck}`, {
        scale: 0.43,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'state-luck',
        padY: 1,
      });
      paintBmText(bmCoinValue, formatPickupCount(coins, coinCap), {
        scale: coinCap >= 100 ? 0.66 : 0.72,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'pickup-coin',
        padY: 1,
      });
      paintBmText(bmKeyValue, formatPickupCount(keys, keyCap), {
        scale: 0.72,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'pickup-key',
        padY: 1,
      });

      // 养成页
      paintBmText(bmXpText, `Lv.${level} · ${curXp}/${nextXp} XP`, {
        scale: 0.52,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'xp-text',
      });
      drawXpSketchBar(xpSketchCanvas, xpRatio);

      const vitWarn = vitality < STAT_LOW_WARNING_THRESHOLD;
      const fulWarn = fullness < STAT_LOW_WARNING_THRESHOLD;
      const moodWarn = mood < STAT_LOW_WARNING_THRESHOLD;

      const syncWarnCol = (canvasEl, isWarn) => {
        const col = canvasEl && typeof canvasEl.closest === 'function' ? canvasEl.closest('.heart-col') : null;
        if (col && col.classList) {
          col.classList.toggle('stat-warn', Boolean(isWarn));
        }
      };
      syncWarnCol(heartsVitalityCanvas, vitWarn);
      syncWarnCol(heartsFullnessCanvas, fulWarn);
      syncWarnCol(heartsMoodCanvas, moodWarn);

      drawHeartMeter(heartsVitalityCanvas, vitality, 'red', uiHeartsImg);
      drawHeartMeter(heartsFullnessCanvas, fullness, 'coin', uiHeartsImg);
      drawHeartMeter(heartsMoodCanvas, mood, 'blue', uiHeartsImg);
      paintBmText(bmValVitality, String(Math.round(vitality)), {
        scale: 0.58,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'val-vit',
      });
      paintBmText(bmValFullness, String(Math.round(fullness)), {
        scale: 0.58,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'val-ful',
      });
      paintBmText(bmValMood, String(Math.round(mood)), {
        scale: 0.58,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'val-mood',
      });

      const syncWarnMark = (markCanvas, isWarn, seed) => {
        if (!markCanvas) return;
        markCanvas.classList.toggle('hidden', !isWarn);
        if (isWarn) {
          paintBmText(markCanvas, '!', {
            scale: 0.62,
            color: STAT_WARNING_COLOR,
            jitter: 'subtle',
            seed,
          });
        } else {
          clearBmCanvas(markCanvas);
        }
      };
      syncWarnMark(bmWarnVitality, vitWarn, 'warn-vit');
      syncWarnMark(bmWarnFullness, fulWarn, 'warn-ful');
      syncWarnMark(bmWarnMood, moodWarn, 'warn-mood');
      if (bmDailyLuckLabel) {
        paintBmText(bmDailyLuckLabel, `当日幸运 +${dailyLuck}`, {
          scale: 0.48,
          color: dailyLuck > 0 ? PANEL_INK.accent : PANEL_INK.primary,
          jitter: 'subtle',
          seed: 'daily-luck-label',
        });
      }
      if (bmDailyLuckMeta) {
        paintBmText(bmDailyLuckMeta, `+${dailyLuck}/${maxDailyLuck} · 零点重置`, {
          scale: 0.42,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: 'daily-luck-meta',
        });
      }

      paintBmText(bmCheckinStreak, `连签 ${streak} 天`, {
        scale: 0.52,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'checkin-streak',
      });
      if (dailyCheckinBtn) dailyCheckinBtn.disabled = checkedInToday;
      if (checkinMarkEl) checkinMarkEl.classList.toggle('hidden', !checkedInToday);
      paintBmText(bmCheckinTitle, checkedInToday ? '今日已签' : '每日签到', {
        scale: 0.66,
        color: checkedInToday ? PANEL_INK.mutedOff : PANEL_INK.primary,
        jitter: 'handwritten',
        seed: 'checkin-title',
        padY: 1,
      });
      const nextReward = Number.isFinite(eco.nextCheckinReward) ? eco.nextCheckinReward : 10;
      const nextCheckinKeys = Number.isFinite(eco.nextCheckinKeys) ? eco.nextCheckinKeys : 3;
      if (checkinRewardRowEl) {
        checkinRewardRowEl.classList.toggle('hidden', checkedInToday);
      }
      if (bmCheckinSub) {
        bmCheckinSub.classList.toggle('hidden', !checkedInToday);
      }
      if (checkedInToday) {
        paintBmText(bmCheckinSub, '明日再来', {
          scale: 0.48,
          color: PANEL_INK.reward,
          jitter: 'subtle',
          seed: 'checkin-sub',
          padY: 1,
        });
      } else {
        paintBmText(bmCheckinCoins, `+${nextReward}`, {
          scale: 0.48,
          color: PANEL_INK.reward,
          jitter: 'subtle',
          seed: `checkin-coins:${nextReward}`,
          padX: 1,
          padY: 1,
        });
        paintBmText(bmCheckinKeys, `+${nextCheckinKeys}`, {
          scale: 0.48,
          color: PANEL_INK.reward,
          jitter: 'subtle',
          seed: `checkin-keys:${nextCheckinKeys}`,
          padX: 1,
          padY: 1,
        });
      }

      const supplies =
        Array.isArray(eco.supplies) && eco.supplies.length > 0
          ? eco.supplies
          : economyHelper
          ? economyHelper.DEFAULT_ECONOMY_CONFIG.supplies
          : [];
      ensureSupplyButtons(supplies);
      for (const { btn, item } of supplyButtons.values()) {
        const affordable = coins >= item.cost;
        btn.disabled = !affordable;
        btn.title = affordable ? `花费 ${item.cost}¢ 投喂「${item.name}」` : `金币不足（需要 ${item.cost}¢，当前 ${coins}¢）`;
      }

      if (careNoticeEl) {
        const notice = state.careNotice;
        const noticeActive = Boolean(
          notice && typeof notice.text === 'string' && notice.text.length > 0 && Date.now() - notice.timestamp < 15000
        );
        if (noticeActive) {
          if (
            notice.ok === false &&
            (notice.reason === 'insufficient_coins' || notice.reason === 'unknown_supply') &&
            notice.timestamp !== lastFeedFailNoticeTs
          ) {
            lastFeedFailNoticeTs = notice.timestamp;
            playUiSfx('beep');
          }
          paintBmText(bmCareNotice, notice.text, {
            scale: 0.48,
            color: notice.ok === false ? PANEL_INK.accent : PANEL_INK.primary,
            jitter: 'subtle',
            seed: 'care-notice',
            padY: 1,
          });
          careNoticeEl.classList.remove('hidden');
          if (bmCheckinStreak) bmCheckinStreak.classList.add('hidden');
        } else {
          careNoticeEl.classList.add('hidden');
          if (bmCheckinStreak) bmCheckinStreak.classList.remove('hidden');
        }
      }

      if (timerRewardBannerEl) {
        const notice = state.careNotice;
        if (notice && notice.reason === 'timer' && Date.now() - notice.timestamp < 30000) {
          paintBmText(bmTimerReward, notice.text, {
            scale: 0.58,
            color: PANEL_INK.primary,
            jitter: 'subtle',
            seed: 'timer-reward',
          });
          timerRewardBannerEl.classList.remove('hidden');
        } else {
          timerRewardBannerEl.classList.add('hidden');
        }
      }

      const canTriggerSkill = state.petState === 'idle' && state.petInteractive && !state.isSpared;
      for (const btn of skillBtns) {
        btn.disabled = !canTriggerSkill;
      }
      const interactText = state.isSpared
        ? '收起态，需先吹笛召回'
        : !canTriggerSkill
        ? '招式演出中...'
        : '待机立即可放';
      paintBmText(bmInteractHint, interactText, {
        scale: 0.52,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'interact-hint',
      });
      paintBmText(bmFluteToggle, state.isSpared ? '吹响溜溜笛（召回）' : '放过它（和平收起）', {
        scale: 0.62,
        color: PANEL_INK.accent,
        jitter: 'handwritten',
        seed: 'flute-toggle',
      });

      // 换肤与体型（全炭黑墨色，选中态靠 ► 与炭黑下划线区分）
      for (const [id, entry] of skinCards.entries()) {
        const active = id === skinId;
        entry.card.classList.toggle('selected', active);
        paintBmText(entry.nameCanvas, entry.def.name, {
          scale: 0.62,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `skin-name:${id}`,
          padY: 1,
        });
      }

      const currentScale = Number(state.scale) || 2;
      for (const btn of scaleBtns) {
        const btnScale = Number(btn.dataset.scale);
        const active = Math.abs(btnScale - currentScale) < 1e-6;
        btn.classList.toggle('selected', active);
        const c = btn.querySelector('.scale-bm');
        const label = c ? c.getAttribute('data-scale-label') || '' : '';
        paintBmText(c, label, {
          scale: 0.58,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `scale:${btn.dataset.scale}`,
        });
      }

      // 系统设置
      const currentPanelSize = normalizePanelSizeChoice(state.panelSize || state.panel_size);
      if (panelSizeCycleBtn) {
        const sizeLabel = PANEL_SIZE_LABELS[currentPanelSize] || '小';
        panelSizeCycleBtn.dataset.panelSize = currentPanelSize;
        panelSizeCycleBtn.setAttribute('aria-label', `面板尺寸：${sizeLabel}`);
        paintBmText(bmPanelSizeCycle, sizeLabel, {
          scale: 0.64,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `panel-size:${currentPanelSize}`,
          padY: 1,
        });
      }

      applyBareToggleUi(muteSwitchBtn, bmToggleMute, Boolean(state.muted), 'mute');
      applyBareToggleUi(autoStartSwitchBtn, bmToggleAutoStart, state.autoStart !== false, 'autostart');
      renderVolumeAdjustor(normalizedVol);
      applyBareToggleUi(tearsSwitchBtn, bmToggleTears, state.tearsEnabled !== false, 'tears');
      applyBareToggleUi(coinDropSwitchBtn, bmToggleCoinDrop, state.coinDropEnabled !== false, 'coin-drop');
      applyBareToggleUi(
        hourlyChimeSwitchBtn,
        bmToggleHourlyChime,
        state.hourlyChimeEnabled !== false,
        'hourly-chime'
      );
      applyBareToggleUi(
        sedentarySwitchBtn,
        bmToggleSedentary,
        state.sedentaryReminderEnabled !== false,
        'sedentary-reminder'
      );
      applyBareToggleUi(hudSwitchBtn, bmToggleHud, Boolean(state.hudVisible), 'hud');
      renderUpdateUi();
      renderImportUi();

      paintBmText(bmAppVersion, `版本 v${state.version || '0.1.0'}`, {
        scale: 0.58,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'app-ver',
        padY: 1,
      });

      renderTimerDisplay();
      renderBasement();
      renderCodex();
      syncReleaseNoticeFromState();
    }

    // ======================== v1.0.3 极简原版羊皮纸版本更新公告覆盖层（延迟 300ms + 双音效展卷） ========================
    const releaseNoticeCtrl = createReleaseNoticeController({ targetVersion: RELEASE_NOTICE_VERSION });
    let releaseNoticeAutoShowTimer = null;
    let releaseNoticeHideTimer = null;

    function playReleaseNoticeAppearSfx() {
      if (!playUiSfx('menu_note_appear')) {
        playUiSfx('paper_in');
      }
    }

    function playReleaseNoticeHideSfx() {
      if (!playUiSfx('menu_note_hide')) {
        playUiSfx('paper_out');
      }
    }

    function clearReleaseNoticeAutoShowTimer() {
      if (releaseNoticeAutoShowTimer !== null) {
        window.clearTimeout(releaseNoticeAutoShowTimer);
        releaseNoticeAutoShowTimer = null;
      }
    }

    function clearReleaseNoticeHideTimer() {
      if (releaseNoticeHideTimer !== null) {
        window.clearTimeout(releaseNoticeHideTimer);
        releaseNoticeHideTimer = null;
      }
    }

    function applyReleaseNoticeVisibility(isVisible, immediate = false) {
      if (!releaseNoticeOverlayEl) return;
      clearReleaseNoticeHideTimer();
      if (isVisible) {
        releaseNoticeOverlayEl.classList.remove('hidden', 'is-leaving');
        releaseNoticeOverlayEl.setAttribute('aria-hidden', 'false');
        // 触发一次样式回流，确保展卷/缩放淡入过渡每次都能平滑播放
        void releaseNoticeOverlayEl.offsetWidth;
        releaseNoticeOverlayEl.classList.add('is-visible');
      } else {
        releaseNoticeOverlayEl.setAttribute('aria-hidden', 'true');
        releaseNoticeOverlayEl.classList.remove('is-visible');
        if (immediate) {
          releaseNoticeOverlayEl.classList.remove('is-leaving');
          releaseNoticeOverlayEl.classList.add('hidden');
        } else {
          releaseNoticeOverlayEl.classList.add('is-leaving');
          releaseNoticeHideTimer = window.setTimeout(() => {
            releaseNoticeHideTimer = null;
            if (!releaseNoticeCtrl.isVisible() && releaseNoticeOverlayEl) {
              releaseNoticeOverlayEl.classList.add('hidden');
              releaseNoticeOverlayEl.classList.remove('is-leaving');
            }
          }, RELEASE_NOTICE_HIDE_ANIM_MS);
        }
      }
    }

    function syncReleaseNoticeFromState() {
      const rnState = state && state.releaseNotice && typeof state.releaseNotice === 'object'
        ? state.releaseNotice
        : null;
      if (!releaseNoticeCtrl.shouldScheduleAutoShow(rnState)) {
        return;
      }
      if (releaseNoticeAutoShowTimer !== null) return;
      releaseNoticeAutoShowTimer = window.setTimeout(() => {
        releaseNoticeAutoShowTimer = null;
        const latestRn =
          state && state.releaseNotice && typeof state.releaseNotice === 'object' ? state.releaseNotice : rnState;
        const step = releaseNoticeCtrl.syncFromState(latestRn);
        if (step.justOpened) {
          applyReleaseNoticeVisibility(true);
          playReleaseNoticeAppearSfx();
        }
      }, RELEASE_NOTICE_AUTO_SHOW_DELAY_MS);
    }

    function openReleaseNoticeManual() {
      clearReleaseNoticeAutoShowTimer();
      const step = releaseNoticeCtrl.openManual();
      applyReleaseNoticeVisibility(true);
      if (step.justOpened) {
        playReleaseNoticeAppearSfx();
      }
    }

    function dismissReleaseNotice(options = null) {
      clearReleaseNoticeAutoShowTimer();
      const silent = Boolean(options && options.silent);
      const step = releaseNoticeCtrl.dismiss();
      applyReleaseNoticeVisibility(false, silent);
      if (!step.justClosed) return false;
      if (!silent) {
        playReleaseNoticeHideSfx();
      }
      if (state && state.releaseNotice && typeof state.releaseNotice === 'object') {
        state.releaseNotice = Object.assign({}, state.releaseNotice, {
          lastSeenVersion: step.version,
          shouldAutoShow: false,
        });
      }
      if (step.shouldPersist && bridge && typeof bridge.markReleaseNoticeSeen === 'function') {
        Promise.resolve(bridge.markReleaseNoticeSeen(step.version)).catch(() => {});
      }
      return true;
    }

    if (releaseNoticeOverlayEl) {
      releaseNoticeOverlayEl.addEventListener('click', () => {
        dismissReleaseNotice();
      });
    }

    if (releaseNoticeEntryBtn) {
      releaseNoticeEntryBtn.addEventListener('click', () => {
        openReleaseNoticeManual();
      });
    }

    // ======================== 地下室极简纯羊皮纸三段式 UI 控制器 ========================
    let basementStage = 'entry';
    let basementDoorRoom = 'shop';
    let doorUnlockBusy = false;
    let doorTransitionTimer = null;
    let doorFeedback = { text: '', isError: false };
    let shopNotice = null;
    let shopHoverIndex = null;
    let shopDropHoverKind = null;
    let shopActionBusy = false;
    let restockExplosionStartMs = 0;
    let restockJustExplodedDrops = false;
    let lastShopDropsSig = '';
    const RESTOCK_EXPLOSION_DURATION_MS = 460;
    let treasureActionBusy = false;
    let diceActionBusy = false;
    let diceFloorHovered = false;
    let lastTreasureBobKey = '';
    let quickRefreshBusy = false;
    let quickRefreshHovered = false;
    let codexEntryHovered = false;
    let hadActiveBasementCooldown = false;
    let hoveredEntryRoom = null;

    // 图鉴子页状态（单图集 Canvas 9×5 网格 + 兼容栏 5 件核心交互道具正方形开关）
    const itemCatalogHelper = ns.itemCatalog || null;
    const CODEX_QUALITY_CYCLE = Object.freeze(['all', 0, 1, 2, 3, 4]);
    let codexFilterStatus = 'all';
    let codexQualityIdx = 0;
    let codexPage = 1;
    let codexTotalPages = 1;
    let codexFilteredItems = [];
    let codexPageItems = [];
    let codexStats = { total: 720, collected: 0, uncollected: 720 };
    let codexHoverIndex = -1;
    let codexSelectedItem = null;
    let codexRequestSeq = 0;
    let codexLastCollectedSig = null;
    let codexLastDisabledSig = null;
    let codexDetailTexts = { title: '', desc1: '', desc2: '' };

    const codexCatalogById = new Map();
    if (itemCatalogHelper && typeof itemCatalogHelper.createFallbackCatalog === 'function') {
      const fbCat = itemCatalogHelper.createFallbackCatalog();
      if (fbCat && Array.isArray(fbCat.items)) {
        for (let i = 0; i < fbCat.items.length; i += 1) {
          const it = fbCat.items[i];
          if (it && Number.isSafeInteger(it.id)) {
            codexCatalogById.set(it.id, it);
          }
        }
      }
    }
    let codexCompatEntries = [];
    let codexCompatHoverId = null;
    let codexCompatSelectedId = null;
    let codexCompatLayoutSig = '';
    const codexCompatSlotNodes = new Map();
    const compatToggleBusyIds = new Set();

    const DICE_EFFECT_HINT_FALLBACK = Object.freeze({
      1: '商店免费重随并打折',
      2: '+2 钥匙与 +10¢',
      3: '修复补货机+免费刷新商店',
      4: '随机获得 1 件未收集道具',
      5: '修复补货机+宝箱',
      6: '道具 + 修复并半价刷新',
    });

    const ENTRY_ROOM_LABELS = Object.freeze({
      shop: '商店',
      treasure: '宝箱房',
      dice: '骰子房',
    });

    function paintBasementBackButtons() {
      for (const btn of basementBackBtns) {
        const c = btn.querySelector('.back-bm');
        if (!c) continue;
        const hovered = btn.matches(':hover');
        const isCompact = btn.id === 'btn-codex-back';
        paintBmText(c, '入口', {
          scale: isCompact ? 0.54 : 0.68,
          color: hovered ? PANEL_INK.accent : PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `back:${btn.id}`,
          padX: isCompact ? 3 : undefined,
          padY: isCompact ? 1 : undefined,
        });
      }
    }

    for (const btn of basementBackBtns) {
      btn.addEventListener('mouseenter', paintBasementBackButtons);
      btn.addEventListener('mouseleave', paintBasementBackButtons);
    }

    function paintEntryRowLabels() {
      for (const roomKey of ['shop', 'treasure', 'dice']) {
        const canvas = entryLabelCanvases[roomKey];
        if (!canvas) continue;
        const hovered = hoveredEntryRoom === roomKey;
        paintBmText(canvas, ENTRY_ROOM_LABELS[roomKey], {
          scale: 0.92,
          color: hovered ? PANEL_INK.accent : PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `basement-entry:${roomKey}`,
        });
      }
    }

    for (const roomKey of ['shop', 'treasure', 'dice']) {
      const btn = roomBtns[roomKey];
      if (!btn) continue;
      btn.addEventListener('mouseenter', () => {
        hoveredEntryRoom = roomKey;
        paintEntryRowLabels();
      });
      btn.addEventListener('mouseleave', () => {
        if (hoveredEntryRoom === roomKey) {
          hoveredEntryRoom = null;
          paintEntryRowLabels();
        }
      });
    }

    function paintQuickRefreshLabel(b) {
      if (!bmQuickRefresh) return;
      const basementData = b || getBasementData();
      const cdMs = getLiveQuickRefreshCooldownMs(basementData);
      const inCooldown = cdMs > 0;
      const cdText = inCooldown ? formatCountdown(cdMs) : '';
      const labelText = inCooldown ? `一键刷新 ${cdText}` : '一键刷新';
      if (quickRefreshBtn) {
        quickRefreshBtn.disabled = quickRefreshBusy || inCooldown;
        quickRefreshBtn.title = inCooldown
          ? `一键刷新冷却中（剩余 ${cdText}，每 10 分钟可用 1 次）`
          : '一键刷新补货机与宝箱房（每 10 分钟可用 1 次）';
      }
      paintBmText(bmQuickRefresh, labelText, {
        scale: 0.56,
        color: inCooldown
          ? PANEL_INK.mutedOff
          : quickRefreshHovered
          ? PANEL_INK.accent
          : PANEL_INK.secondary,
        jitter: 'subtle',
        seed: inCooldown ? `basement-quick-refresh-cd:${cdText}` : 'basement-quick-refresh',
        padY: 1,
      });
    }

    if (quickRefreshBtn) {
      quickRefreshBtn.addEventListener('mouseenter', () => {
        quickRefreshHovered = true;
        paintQuickRefreshLabel();
      });
      quickRefreshBtn.addEventListener('mouseleave', () => {
        quickRefreshHovered = false;
        paintQuickRefreshLabel();
      });
    }

    paintBasementBackButtons();
    paintEntryRowLabels();
    paintQuickRefreshLabel();

    function getBasementData() {
      return state.basement && typeof state.basement === 'object'
        ? state.basement
        : {
            collectionStats: { total: 720, collected: 0, uncollected: 720 },
            quickRefresh: { cooldownMs: 600000, cooldownRemainingMs: 0, lastRefreshTs: 0 },
            shop: {
              unlockedToday: false,
              openKeyCost: 1,
              slots: [],
              restockCost: 5,
              restockMinCost: 1,
              restockMaxCost: 5,
              restockCount: 0,
              restockBroken: false,
              restockLastTs: 0,
              restockRefreshMs: 180000,
              restockRefreshRemainingMs: 0,
              restockDrops: [],
              nextRestockBreakChance: 0,
              pendingHalfPrice: false,
              shopkeeperVariant: 0,
            },
            treasure: { openKeyCost: 1, freeOpenAvailable: false, cooldownMs: 180000, cooldownRemainingMs: 0, lastOpenTs: 0, room: null },
            dice: { openKeyCost: 2, room: null, lastResult: null },
          };
    }

    function getBasementImages() {
      return spriteLoader && spriteLoader.images ? spriteLoader.images : {};
    }

    function applyBasementResponseState(res) {
      if (!res || typeof res !== 'object') return;
      if (res.economy && typeof res.economy === 'object') {
        state.economy = res.economy;
      }
      if (res.basement && typeof res.basement === 'object') {
        state.basement = res.basement;
      }
      if (Array.isArray(res.disabled_interactive_ids)) {
        state.disabled_interactive_ids = res.disabled_interactive_ids.slice();
      }
    }

    function setBasementStage(nextStage) {
      if (doorTransitionTimer !== null) {
        window.clearTimeout(doorTransitionTimer);
        doorTransitionTimer = null;
      }
      basementStage = basementStageEls[nextStage] ? nextStage : 'entry';
      if (basementStage !== 'dice') {
        diceFloorHovered = false;
      }
      for (const [key, el] of Object.entries(basementStageEls)) {
        if (el) el.classList.toggle('active', key === basementStage);
      }
      lastTreasureBobKey = '';
      paintBasementBackButtons();
      renderBasement();
    }

    function openDoorStage(roomType) {
      basementDoorRoom = roomType === 'treasure' || roomType === 'dice' ? roomType : 'shop';
      doorUnlockBusy = false;
      doorFeedback = { text: '', isError: false };
      setBasementStage('door');
    }

    function formatShortDiceResult(lastResult) {
      if (!lastResult || !Number.isFinite(lastResult.pips)) return '';
      const p = lastResult.pips;
      if (p === 1) return '1点 商店半价7¢';
      if (p === 2) {
        const k = Number.isFinite(lastResult.deltaKeys) ? lastResult.deltaKeys : 2;
        const c = Number.isFinite(lastResult.deltaCoins) ? lastResult.deltaCoins : 10;
        return `2点 +${k}钥匙 +${c}¢`;
      }
      if (p === 3) return '3点 补货修复+高品刷新';
      if (p === 4) return lastResult.grantedItemNameZh ? `4点 获得 ${lastResult.grantedItemNameZh}` : '4点 获得随机道具';
      if (p === 5) return '5点 修复+免钥匙宝箱';
      if (p === 6) {
        return lastResult.grantedItemNameZh ? `6点 ${lastResult.grantedItemNameZh}+半价` : '6点 修复+半价商店';
      }
      return `${p}点 生效`;
    }

    const SHOP_DROP_LABELS = Object.freeze({
      penny: '+1¢ 铜币',
      nickel: '+5¢ 镍币',
      dime: '+10¢ 银币',
    });

    function renderShopHoverLine() {
      if (!bmShopHover) return;
      const b = getBasementData();
      const slots = b.shop && Array.isArray(b.shop.slots) ? b.shop.slots : [];
      const drops = b.shop && Array.isArray(b.shop.restockDrops) ? b.shop.restockDrops : [];

      const showCollectAll = (visible) => {
        if (!collectAllDropsBtn) return;
        collectAllDropsBtn.classList.toggle('hidden', !visible);
        if (visible && bmCollectAllDrops) {
          paintBmText(bmCollectAllDrops, '拾取全部', {
            scale: 0.56,
            color: PANEL_INK.accent,
            jitter: 'handwritten',
            seed: 'shop-collect-all',
            padY: 1,
          });
        }
      };

      if (shopHoverIndex !== null && slots[shopHoverIndex]) {
        const slot = slots[shopHoverIndex];
        const isVacant = Boolean(slot.empty || slot.sold || (slot.kind === 'item' && slot.itemId === null));
        if (!isVacant) {
          showCollectAll(false);
          const name =
            slot.kind === 'key'
              ? '钥匙'
              : slot.item && slot.item.name_zh
              ? slot.item.name_zh
              : `#${slot.itemId}`;
          paintBmText(bmShopHover, name, {
            scale: 0.56,
            color: PANEL_INK.primary,
            jitter: 'subtle',
            seed: `shop-hover:${shopHoverIndex}:${name}`,
          });
          return;
        }
      }

      if (shopDropHoverKind && SHOP_DROP_LABELS[shopDropHoverKind]) {
        showCollectAll(false);
        const label = SHOP_DROP_LABELS[shopDropHoverKind];
        paintBmText(bmShopHover, label, {
          scale: 0.56,
          color: PANEL_INK.primary,
          jitter: 'subtle',
          seed: `shop-drop-hover:${shopDropHoverKind}`,
        });
        return;
      }

      if (shopNotice && shopNotice.isError && shopNotice.text) {
        showCollectAll(false);
        paintBmText(bmShopHover, shopNotice.text, {
          scale: 0.56,
          color: PANEL_INK.accent,
          jitter: 'subtle',
          seed: `shop-err:${shopNotice.text}`,
        });
        return;
      }

      clearBmCanvas(bmShopHover);
      showCollectAll(drops.length > 0);
    }

    function renderBasementEntryCountdowns(b) {
      const restockMs = getLiveRestockCooldownMs(b);
      const treasureMs = getLiveTreasureCooldownMs(b);
      const quickRefreshMs = getLiveQuickRefreshCooldownMs(b);

      if (bmEntryShopCd) {
        if (restockMs > 0) {
          const text = formatCountdown(restockMs);
          paintBmText(bmEntryShopCd, text, {
            scale: 0.56,
            color: PANEL_INK.accent,
            jitter: 'subtle',
            seed: `entry-shop-cd:${text}`,
            padY: 1,
          });
        } else {
          clearBmCanvas(bmEntryShopCd);
        }
      }

      if (bmEntryTreasureCd) {
        if (treasureMs > 0) {
          const text = formatCountdown(treasureMs);
          paintBmText(bmEntryTreasureCd, text, {
            scale: 0.56,
            color: PANEL_INK.accent,
            jitter: 'subtle',
            seed: `entry-treasure-cd:${text}`,
            padY: 1,
          });
        } else {
          clearBmCanvas(bmEntryTreasureCd);
        }
      }

      paintQuickRefreshLabel(b);

      const activeNow = restockMs > 0 || treasureMs > 0 || quickRefreshMs > 0;
      if (hadActiveBasementCooldown && !activeNow && bridge && typeof bridge.getBasementState === 'function') {
        hadActiveBasementCooldown = false;
        bridge
          .getBasementState()
          .then((snap) => {
            if (snap && typeof snap === 'object') {
              applyBasementResponseState(snap);
              renderState();
            }
          })
          .catch(() => {});
      } else {
        hadActiveBasementCooldown = activeNow;
      }
    }

    function renderBasementEntry(b, images) {
      if (basementUi) {
        basementUi.drawRoomEntryIcon(entryIconCanvases.shop, 'shop', images);
        basementUi.drawRoomEntryIcon(entryIconCanvases.treasure, 'treasure', images);
        basementUi.drawRoomEntryIcon(entryIconCanvases.dice, 'dice', images);
      }
      paintEntryRowLabels();
      paintQuickRefreshLabel(b);
      renderBasementEntryCountdowns(b);
    }

    function getLiveRestockCooldownMs(b) {
      const shop = b && b.shop ? b.shop : null;
      if (!shop || !shop.restockBroken) return 0;
      const cdMs = Number.isFinite(shop.restockRefreshMs) && shop.restockRefreshMs > 0 ? shop.restockRefreshMs : 180000;
      if (Number.isFinite(shop.restockLastTs) && shop.restockLastTs > 0) {
        const elapsed = Date.now() - shop.restockLastTs;
        if (elapsed >= 0 && elapsed < cdMs) return cdMs - elapsed;
        if (elapsed >= cdMs) return 0;
      }
      return Number.isFinite(shop.restockRefreshRemainingMs) && shop.restockRefreshRemainingMs > 0
        ? shop.restockRefreshRemainingMs
        : 0;
    }

    function getLiveQuickRefreshCooldownMs(b) {
      const qr = b && b.quickRefresh ? b.quickRefresh : null;
      if (!qr) return 0;
      const cdMs = Number.isFinite(qr.cooldownMs) && qr.cooldownMs > 0 ? qr.cooldownMs : 600000;
      if (Number.isFinite(qr.lastRefreshTs) && qr.lastRefreshTs > 0) {
        const elapsed = Date.now() - qr.lastRefreshTs;
        if (elapsed >= 0 && elapsed < cdMs) return cdMs - elapsed;
        if (elapsed >= cdMs) return 0;
      }
      return Number.isFinite(qr.cooldownRemainingMs) && qr.cooldownRemainingMs > 0
        ? qr.cooldownRemainingMs
        : 0;
    }

    function getLiveTreasureCooldownMs(b) {
      const tr = b && b.treasure ? b.treasure : null;
      if (!tr) return 0;
      if (tr.room && tr.room.unlocked && !tr.room.claimed) return 0;
      const cdMs = Number.isFinite(tr.cooldownMs) && tr.cooldownMs > 0 ? tr.cooldownMs : 180000;
      if (Number.isFinite(tr.lastOpenTs) && tr.lastOpenTs > 0) {
        const elapsed = Date.now() - tr.lastOpenTs;
        if (elapsed >= 0 && elapsed < cdMs) return cdMs - elapsed;
        if (elapsed >= cdMs) return 0;
      }
      return Number.isFinite(tr.cooldownRemainingMs) && tr.cooldownRemainingMs > 0 ? tr.cooldownRemainingMs : 0;
    }

    function formatTreasureCooldownText(ms) {
      return `冷却 ${formatCountdown(ms)}`;
    }

    function renderBasementDoor(b, images) {
      if (basementUi) {
        basementUi.drawLockedDoor(doorCanvasEl, basementDoorRoom, images);
      }
      if (doorCanvasBtn) doorCanvasBtn.disabled = doorUnlockBusy;

      if (bmDoorFeedback) {
        const treasureCooldownMs = basementDoorRoom === 'treasure' ? getLiveTreasureCooldownMs(b) : 0;
        if (doorFeedback && doorFeedback.text) {
          paintBmText(bmDoorFeedback, doorFeedback.text, {
            scale: 0.62,
            color: doorFeedback.isError ? PANEL_INK.accent : PANEL_INK.secondary,
            jitter: 'subtle',
            seed: `door-fb:${doorFeedback.text}`,
          });
        } else if (treasureCooldownMs > 0) {
          const cdText = formatTreasureCooldownText(treasureCooldownMs);
          paintBmText(bmDoorFeedback, cdText, {
            scale: 0.62,
            color: PANEL_INK.secondary,
            jitter: 'subtle',
            seed: `door-cd:${cdText}`,
          });
        } else {
          clearBmCanvas(bmDoorFeedback);
        }
      }
    }

    let lastShopShelfSig = '';
    const shopSlotNodes = new Map();

    function createShopSlotNode(slotIndex, isKeySlot) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'shop-slot-btn';
      btn.dataset.slotIndex = String(slotIndex);

      const iconWrap = document.createElement('div');
      iconWrap.className = 'shop-slot-icon-wrap';

      const iconCanvas = document.createElement('canvas');
      iconCanvas.className = isKeySlot ? 'shop-slot-canvas key-canvas' : 'shop-slot-canvas';
      iconCanvas.width = isKeySlot ? 32 : 40;
      iconCanvas.height = isKeySlot ? 32 : 40;
      iconWrap.appendChild(iconCanvas);

      const priceCanvas = document.createElement('canvas');
      priceCanvas.className = 'bm-canvas shop-slot-price-canvas';

      btn.appendChild(iconWrap);
      btn.appendChild(priceCanvas);

      btn.addEventListener('mouseenter', () => {
        shopHoverIndex = slotIndex;
        renderShopHoverLine();
      });
      btn.addEventListener('focus', () => {
        shopHoverIndex = slotIndex;
        renderShopHoverLine();
      });
      btn.addEventListener('mouseleave', () => {
        if (shopHoverIndex === slotIndex) {
          shopHoverIndex = null;
          renderShopHoverLine();
        }
      });
      btn.addEventListener('click', () => handleBuyShopSlot(slotIndex));

      return { btn, iconCanvas, priceCanvas };
    }

    function ensureShopSlotNodes() {
      if (!shopMidRowEl || !shopBotRowEl || shopSlotNodes.size === 6) return;
      shopMidRowEl.innerHTML = '';
      shopBotRowEl.innerHTML = '';
      shopSlotNodes.clear();

      // 中排 2 个商品位：左=槽 0（特殊池），右=槽 5（固定钥匙）
      const slot0Node = createShopSlotNode(0, false);
      const slot5Node = createShopSlotNode(5, true);
      shopMidRowEl.appendChild(slot0Node.btn);
      shopMidRowEl.appendChild(slot5Node.btn);
      shopSlotNodes.set(0, slot0Node);
      shopSlotNodes.set(5, slot5Node);

      // 下排 4 个商品位：槽 1–4（普通池随机道具）
      for (let i = 1; i <= 4; i += 1) {
        const node = createShopSlotNode(i, false);
        shopBotRowEl.appendChild(node.btn);
        shopSlotNodes.set(i, node);
      }
    }

    function renderBasementShop(b, images) {
      const shop = b.shop || {};
      const slots = Array.isArray(shop.slots) ? shop.slots : [];

      ensureShopSlotNodes();

      // 顶部中区：店长雕像（12 帧随机展示）
      if (basementUi && shopkeeperCanvasEl) {
        basementUi.drawShopkeeperStatue(shopkeeperCanvasEl, shop.shopkeeperVariant || 0, images);
      }

      // 顶部左区：补货机原图（炸毁后保留残骸图 [48,48,48,48] 不可点击；满 30 分钟自动刷新回完好态）
      const broken = Boolean(shop.restockBroken);
      if (!broken && restockExplosionStartMs > 0) {
        restockExplosionStartMs = 0;
        if (restockBtn) restockBtn.classList.remove('exploding');
      }
      if (restockBtn) {
        restockBtn.classList.remove('slot-vacant');
        restockBtn.classList.toggle('is-broken', broken);
        restockBtn.disabled = broken || shopActionBusy;
        restockBtn.title = broken ? '补货机已炸毁（满 3 分钟自动刷新）' : '补货机（随机投币 1–5¢ 刷新货架）';
      }
      if (restockExplosionStartMs <= 0 && basementUi && restockCanvasEl) {
        basementUi.drawRestockMachine(restockCanvasEl, broken, images);
      }

      // 地面散落硬币层（炸毁后散落铜/镍/银币，支持点击单枚或一键拾取；满 30 分钟自动清空）
      const drops = Array.isArray(shop.restockDrops) ? shop.restockDrops : [];
      const dropsSig = drops.map((d) => `${d.id}:${d.kind}:${d.x}:${d.y}`).join('|');
      if (shopDropsLayerEl && dropsSig !== lastShopDropsSig) {
        lastShopDropsSig = dropsSig;
        shopDropsLayerEl.innerHTML = '';
        shopDropHoverKind = null;
        for (let i = 0; i < drops.length; i += 1) {
          const drop = drops[i];
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = restockJustExplodedDrops ? 'shop-drop-coin-btn just-dropped' : 'shop-drop-coin-btn';
          btn.dataset.dropId = drop.id;
          btn.dataset.dropKind = drop.kind;
          btn.style.left = `${drop.x}px`;
          btn.style.top = `${drop.y}px`;
          btn.setAttribute('aria-label', SHOP_DROP_LABELS[drop.kind] || '散落硬币');
          btn.title = SHOP_DROP_LABELS[drop.kind] || '拾取硬币';

          const c = document.createElement('canvas');
          c.className = 'shop-drop-coin-canvas';
          c.width = 32;
          c.height = 16;
          if (basementUi && typeof basementUi.drawShopDropCoin === 'function') {
            basementUi.drawShopDropCoin(c, drop.kind, images);
          }
          btn.appendChild(c);

          btn.addEventListener('mouseenter', () => {
            shopDropHoverKind = drop.kind;
            renderShopHoverLine();
          });
          btn.addEventListener('mouseleave', () => {
            if (shopDropHoverKind === drop.kind) {
              shopDropHoverKind = null;
              renderShopHoverLine();
            }
          });
          btn.addEventListener('click', () => handleCollectShopDrop(drop.id));

          shopDropsLayerEl.appendChild(btn);
        }
        restockJustExplodedDrops = false;
      }

      const shelfSig = slots
        .map((s) =>
          s
            ? `${s.kind}:${s.empty ? 'E' : s.itemId}:${s.price}:${s.discounted ? 1 : 0}:${s.sold ? 1 : 0}`
            : 'empty'
        )
        .join('|');

      if (shelfSig !== lastShopShelfSig && shopSlotNodes.size === 6) {
        lastShopShelfSig = shelfSig;
        for (let i = 0; i < 6; i += 1) {
          const slot = slots[i] || null;
          const node = shopSlotNodes.get(i);
          if (!node) continue;

          const isVacant =
            !slot ||
            Boolean(slot.empty) ||
            Boolean(slot.sold) ||
            (slot.kind === 'item' && slot.itemId === null);

          node.btn.classList.toggle('slot-vacant', isVacant);
          node.btn.disabled = isVacant;

          if (isVacant) {
            node.btn.removeAttribute('title');
            const ictx = node.iconCanvas.getContext('2d');
            if (ictx) ictx.clearRect(0, 0, node.iconCanvas.width, node.iconCanvas.height);
            clearBmCanvas(node.priceCanvas);
            continue;
          }

          if (slot.kind === 'key') {
            node.btn.title = '钥匙';
            if (basementUi) basementUi.drawShopKeyIcon(node.iconCanvas, images);
          } else {
            const label = slot.item && slot.item.name_zh ? slot.item.name_zh : `#${slot.itemId}`;
            node.btn.title = label;
            if (basementUi) basementUi.drawItemIcon(node.iconCanvas, slot.item || { id: slot.itemId }, images);
          }

          paintBmText(node.priceCanvas, `${slot.price}¢`, {
            scale: 0.54,
            color: slot.discounted ? PANEL_INK.accent : PANEL_INK.primary,
            jitter: 'handwritten',
            seed: `shop-price:${i}:${slot.price}:${slot.discounted ? 1 : 0}`,
            padY: 1,
          });
        }
      }

      renderShopHoverLine();
    }

    function renderTreasureCanvas(bobLogicalPx) {
      if (!basementUi || !treasurePedestalCanvas) return;
      const b = getBasementData();
      const room = b.treasure && b.treasure.room ? b.treasure.room : null;
      const revealed = Boolean(room && room.revealed);
      const item = revealed && room.item ? room.item : null;
      const mysteryGiftSprite =
        b.treasure && b.treasure.mysteryGiftSprite ? b.treasure.mysteryGiftSprite : null;
      const giftSig = mysteryGiftSprite ? `${mysteryGiftSprite.atlas_x},${mysteryGiftSprite.atlas_y}` : 'def';
      const key = `${revealed ? item && item.id : `gift:${giftSig}`}|${bobLogicalPx}`;
      if (key === lastTreasureBobKey) return;
      lastTreasureBobKey = key;
      basementUi.drawTreasurePedestalScene(treasurePedestalCanvas, {
        images: getBasementImages(),
        revealed,
        item,
        mysteryGiftSprite,
        bobLogicalPx,
      });
    }

    function renderBasementTreasure(b) {
      const room = b.treasure && b.treasure.room ? b.treasure.room : null;
      const revealed = Boolean(room && room.revealed);
      const item = revealed && room.item ? room.item : null;

      if (treasurePedestalBtn) {
        treasurePedestalBtn.disabled = revealed || treasureActionBusy;
      }
      if (bmTreasureName) {
        if (revealed && item && item.name_zh) {
          paintBmText(bmTreasureName, item.name_zh, {
            scale: 0.72,
            color: item.id === 416 ? PANEL_INK.accent : PANEL_INK.primary,
            jitter: 'handwritten',
            seed: `treasure-item:${item.id}`,
          });
        } else {
          clearBmCanvas(bmTreasureName);
        }
      }

      lastTreasureBobKey = '';
      renderTreasureCanvas(0);
    }

    function renderBasementDice(b, images) {
      const room = b.dice && b.dice.room ? b.dice.room : null;
      const triggered = Boolean(room && room.triggered);
      const pips = room && Number.isFinite(room.pips) ? room.pips : 1;
      const lastResult = b.dice && b.dice.lastResult ? b.dice.lastResult : null;

      if (basementUi) {
        basementUi.drawDiceRoomFloor(diceFloorCanvas, pips, images);
      }
      if (diceFloorBtn) {
        diceFloorBtn.disabled = triggered || diceActionBusy;
      }
      if (bmDiceResult) {
        if (triggered && lastResult) {
          const text = formatShortDiceResult(lastResult);
          paintBmText(bmDiceResult, text, {
            scale: 0.62,
            color: PANEL_INK.accent,
            jitter: 'handwritten',
            seed: `dice-res:${pips}:${text}`,
          });
        } else if (!triggered && diceFloorHovered) {
          const hintMap =
            (basementUi && basementUi.DICE_FACE_EFFECT_HINTS) || DICE_EFFECT_HINT_FALLBACK;
          const hintText = hintMap[pips] || '';
          if (hintText) {
            paintBmText(bmDiceResult, hintText, {
              scale: 0.56,
              color: PANEL_INK.primary,
              jitter: 'subtle',
              seed: `dice-hover:${pips}:${hintText}`,
              padY: 1,
            });
          } else {
            clearBmCanvas(bmDiceResult);
          }
        } else {
          clearBmCanvas(bmDiceResult);
        }
      }
    }

    function measureBmTextWidth(text, scale) {
      if (!text) return 0;
      if (bmfont && typeof bmfont.measureText === 'function') {
        const m = bmfont.measureText(text, { scale, jitter: 'subtle', seed: text });
        if (m && Number.isFinite(m.width)) return m.width;
      }
      let approx = 0;
      for (let i = 0; i < text.length; i += 1) {
        approx += text.charCodeAt(i) < 128 ? 9 * scale : 16 * scale;
      }
      return approx;
    }

    function truncateBmSingleLine(text, maxWidthPx, scale) {
      const str = String(text || '').trim();
      if (!str) return '';
      if (measureBmTextWidth(str, scale) <= maxWidthPx) return str;
      const ellipsis = '...';
      let cut = str.length;
      while (cut > 1 && measureBmTextWidth(str.slice(0, cut) + ellipsis, scale) > maxWidthPx) {
        cut -= 1;
      }
      return str.slice(0, Math.max(1, cut)) + ellipsis;
    }

    function wrapCodexDescLines(text, maxWidthPx, maxLines, scale) {
      const clean = String(text || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!clean) return [];
      const lines = [];
      let cursor = 0;
      while (cursor < clean.length && lines.length < maxLines) {
        if (lines.length === maxLines - 1) {
          lines.push(truncateBmSingleLine(clean.slice(cursor), maxWidthPx, scale));
          break;
        }
        let end = cursor + 1;
        while (end <= clean.length && measureBmTextWidth(clean.slice(cursor, end), scale) <= maxWidthPx) {
          end += 1;
        }
        const splitAt = Math.max(cursor + 1, end - 1);
        lines.push(clean.slice(cursor, splitAt).trim());
        cursor = splitAt;
        while (cursor < clean.length && clean[cursor] === ' ') cursor += 1;
      }
      return lines.filter(Boolean);
    }

    function getCodexCurrentQuality() {
      return CODEX_QUALITY_CYCLE[codexQualityIdx] !== undefined ? CODEX_QUALITY_CYCLE[codexQualityIdx] : 'all';
    }

    function getInteractiveTearItemIds() {
      if (itemCatalogHelper && Array.isArray(itemCatalogHelper.INTERACTIVE_TEAR_ITEM_IDS)) {
        return itemCatalogHelper.INTERACTIVE_TEAR_ITEM_IDS;
      }
      return [3, 221, 104, 418, 330];
    }

    function getCurrentDisabledInteractiveIds() {
      return Array.isArray(state.disabled_interactive_ids) ? state.disabled_interactive_ids : [];
    }

    function computeCompatEntries(b) {
      const basementData = b || getBasementData();
      const collectedIds = Array.isArray(basementData && basementData.collected_item_ids)
        ? basementData.collected_item_ids
        : [];
      const disabledIds = getCurrentDisabledInteractiveIds();
      const ids = getInteractiveTearItemIds();
      if (basementUi && typeof basementUi.buildCompatCodexEntries === 'function') {
        return basementUi.buildCompatCodexEntries(ids, codexCatalogById, collectedIds, disabledIds);
      }
      const collectedSet = new Set(collectedIds);
      const disabledSet = new Set(disabledIds);
      return ids.map((id) => {
        const collected = collectedSet.has(id);
        const disabled = disabledSet.has(id);
        const switchState = !collected ? 'uncollected' : disabled ? 'disabled' : 'enabled';
        const base = codexCatalogById.get(id) || { id, quality: 2, name_zh: `#${id}`, description_zh: '' };
        return {
          id,
          item: Object.assign({}, base, { id, collected }),
          collected,
          enabled: switchState === 'enabled',
          switchState,
          interactive: collected,
        };
      });
    }

    function renderCodexTopbar() {
      const quality = getCodexCurrentQuality();
      const isCompat = codexFilterStatus === 'compatible';
      for (const btn of codexStatusBtns) {
        const st = btn.dataset.codexStatus;
        const active = st === codexFilterStatus;
        const hovered = btn.matches(':hover');
        btn.classList.toggle('active', active);
        const c = btn.querySelector('.codex-status-bm');
        const label = c ? c.getAttribute('data-label') || '' : '';
        paintBmText(c, label, {
          scale: 0.46,
          color: active || hovered ? PANEL_INK.accent : PANEL_INK.primary,
          jitter: 'subtle',
          seed: `codex-st:${st}`,
          padX: 2,
          padY: 1,
        });
      }

      if (codexQualityBtn) {
        codexQualityBtn.classList.toggle('hidden', isCompat);
        if (!isCompat && bmCodexQuality) {
          const qActive = quality !== 'all';
          const qHovered = codexQualityBtn.matches(':hover');
          const qLabel = qActive ? `Q${quality}` : '全品';
          codexQualityBtn.classList.toggle('active', qActive);
          paintBmText(bmCodexQuality, qLabel, {
            scale: 0.46,
            color: qActive || qHovered ? PANEL_INK.accent : PANEL_INK.primary,
            jitter: 'subtle',
            seed: `codex-q:${qLabel}`,
            padX: 2,
            padY: 1,
          });
        }
      }

      if (bmCodexCount) {
        let countText = '';
        if (isCompat) {
          const entries = computeCompatEntries();
          codexCompatEntries = entries;
          const collectedCompat = entries.filter((e) => e.collected).length;
          countText = `${collectedCompat}/${entries.length}`;
        } else {
          const total = Number.isFinite(codexStats.total) && codexStats.total > 0 ? codexStats.total : 720;
          const isFiltered = codexFilterStatus !== 'all' || quality !== 'all';
          const num = isFiltered ? codexFilteredItems.length : codexStats.collected || 0;
          countText = `${num}/${total}`;
        }
        paintBmText(bmCodexCount, countText, {
          scale: 0.46,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `codex-cnt:${countText}`,
          padX: 2,
          padY: 1,
        });
      }
    }

    function renderCodexDetail() {
      const isCompat = codexFilterStatus === 'compatible';
      let activeItem = null;
      let activeCompatEntry = null;

      if (isCompat) {
        const hoverEntry =
          codexCompatHoverId !== null
            ? codexCompatEntries.find((e) => e && e.id === codexCompatHoverId) || null
            : null;
        const selectedEntry =
          codexCompatSelectedId !== null
            ? codexCompatEntries.find((e) => e && e.id === codexCompatSelectedId) || null
            : null;
        activeCompatEntry = hoverEntry || selectedEntry;
        activeItem = activeCompatEntry ? activeCompatEntry.item : null;
      } else {
        const hoveredItem =
          codexHoverIndex >= 0 && codexHoverIndex < codexPageItems.length ? codexPageItems[codexHoverIndex] : null;
        activeItem = codexSelectedItem || hoveredItem;
      }

      if (!activeItem) {
        codexDetailTexts = { title: '', desc1: '', desc2: '' };
        clearBmCanvas(bmCodexDetailTitle);
        clearBmCanvas(bmCodexDetailDesc1);
        clearBmCanvas(bmCodexDetailDesc2);
        return;
      }

      const quality = Number.isFinite(activeItem.quality) ? activeItem.quality : 0;
      if (activeItem.collected) {
        const statusSuffix =
          isCompat && activeCompatEntry ? ` · ${activeCompatEntry.enabled ? '已开启' : '已关闭'}` : '';
        const rawTitle = `#${activeItem.id} ${activeItem.name_zh || activeItem.name_en || ''} · Q${quality}${statusSuffix}`;
        const titleText = truncateBmSingleLine(rawTitle, 266, 0.52);
        const rawDesc = activeItem.description_zh || activeItem.desc_zh || '';
        const descLines = wrapCodexDescLines(rawDesc, 266, 2, 0.46);
        const desc1 = descLines[0] || '';
        const desc2 = descLines[1] || '';

        codexDetailTexts = { title: titleText, desc1, desc2 };
        paintBmText(bmCodexDetailTitle, titleText, {
          scale: 0.52,
          color: PANEL_INK.primary,
          jitter: 'subtle',
          seed: `codex-dt:${activeItem.id}:${isCompat ? (activeCompatEntry && activeCompatEntry.enabled ? 'on' : 'off') : 'c'}`,
          padX: 3,
          padY: 1,
        });
        if (desc1) {
          paintBmText(bmCodexDetailDesc1, desc1, {
            scale: 0.46,
            color: PANEL_INK.secondary,
            jitter: 'subtle',
            seed: `codex-dd1:${activeItem.id}:${desc1}`,
            padX: 3,
            padY: 1,
          });
        } else {
          clearBmCanvas(bmCodexDetailDesc1);
        }
        if (desc2) {
          paintBmText(bmCodexDetailDesc2, desc2, {
            scale: 0.46,
            color: PANEL_INK.secondary,
            jitter: 'subtle',
            seed: `codex-dd2:${activeItem.id}:${desc2}`,
            padX: 3,
            padY: 1,
          });
        } else {
          clearBmCanvas(bmCodexDetailDesc2);
        }
      } else {
        const titleText = `#${activeItem.id} ??? · Q${quality}`;
        codexDetailTexts = { title: titleText, desc1: '', desc2: '' };
        paintBmText(bmCodexDetailTitle, titleText, {
          scale: 0.52,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `codex-dt:${activeItem.id}:u`,
          padX: 3,
          padY: 1,
        });
        clearBmCanvas(bmCodexDetailDesc1);
        clearBmCanvas(bmCodexDetailDesc2);
      }
    }

    async function handleToggleCompatItem(itemId) {
      const entry = codexCompatEntries.find((e) => e && e.id === itemId);
      if (!entry || !entry.collected) return;
      if (compatToggleBusyIds.has(itemId)) return;

      codexCompatSelectedId = itemId;
      const nextEnabled = !entry.enabled;

      if (!bridge || typeof bridge.setInteractiveItemEnabled !== 'function') {
        const nextSet = new Set(getCurrentDisabledInteractiveIds());
        if (nextEnabled) {
          nextSet.delete(itemId);
        } else {
          nextSet.add(itemId);
        }
        state.disabled_interactive_ids = Array.from(nextSet).sort((a, b) => a - b);
        playUiSfx('beep');
        renderCodexCanvasAndPager();
        return;
      }

      compatToggleBusyIds.add(itemId);
      renderCodexCompatView();
      try {
        const res = await bridge.setInteractiveItemEnabled(itemId, nextEnabled);
        if (res && Array.isArray(res.disabled_interactive_ids)) {
          state.disabled_interactive_ids = res.disabled_interactive_ids.slice();
        }
        if (res && res.ok) {
          playUiSfx('beep');
        }
      } catch (_err) {
        /* 静默降级，不播错误音 */
      } finally {
        compatToggleBusyIds.delete(itemId);
        if (isItemCodexActive()) {
          renderCodexTopbar();
          renderCodexCanvasAndPager();
        }
      }
    }

    function ensureCodexCompatNodes(entries) {
      if (!codexCompatRowEl) return;
      const sig = entries.map((e) => e.id).join(',');
      if (sig === codexCompatLayoutSig && codexCompatSlotNodes.size === entries.length) return;
      codexCompatLayoutSig = sig;
      codexCompatRowEl.innerHTML = '';
      codexCompatSlotNodes.clear();

      for (let i = 0; i < entries.length; i += 1) {
        const itemId = entries[i].id;
        const slotEl = document.createElement('div');
        slotEl.className = 'codex-compat-slot';
        slotEl.setAttribute('role', 'listitem');
        slotEl.dataset.compatItemId = String(itemId);

        const iconBtn = document.createElement('button');
        iconBtn.type = 'button';
        iconBtn.className = 'codex-compat-icon-btn';
        iconBtn.dataset.compatItemId = String(itemId);

        const iconCanvas = document.createElement('canvas');
        iconCanvas.className = 'codex-compat-icon';
        iconCanvas.width = 40;
        iconCanvas.height = 40;
        iconBtn.appendChild(iconCanvas);

        const switchBtn = document.createElement('button');
        switchBtn.type = 'button';
        switchBtn.className = 'codex-compat-switch';
        switchBtn.setAttribute('role', 'switch');
        switchBtn.dataset.compatSwitchId = String(itemId);

        const squareEl = document.createElement('span');
        squareEl.className = 'codex-compat-square';
        squareEl.setAttribute('aria-hidden', 'true');
        switchBtn.appendChild(squareEl);

        const setHover = () => {
          if (codexCompatHoverId !== itemId) {
            codexCompatHoverId = itemId;
            renderCodexCompatView();
          }
        };
        const clearHover = () => {
          if (codexCompatHoverId === itemId) {
            codexCompatHoverId = null;
            if (isItemCodexActive() && codexFilterStatus === 'compatible') {
              renderCodexCompatView();
            }
          }
        };

        slotEl.addEventListener('mouseenter', setHover);
        slotEl.addEventListener('mouseleave', clearHover);
        iconBtn.addEventListener('focus', setHover);
        iconBtn.addEventListener('blur', clearHover);
        switchBtn.addEventListener('focus', setHover);
        switchBtn.addEventListener('blur', clearHover);

        iconBtn.addEventListener('click', () => {
          codexCompatSelectedId = itemId;
          playUiSfx('beep');
          renderCodexCompatView();
        });

        switchBtn.addEventListener('click', () => {
          handleToggleCompatItem(itemId);
        });

        slotEl.appendChild(iconBtn);
        slotEl.appendChild(switchBtn);
        codexCompatRowEl.appendChild(slotEl);
        codexCompatSlotNodes.set(itemId, { slotEl, iconBtn, iconCanvas, switchBtn, squareEl });
      }
    }

    function renderCodexCompatView() {
      const entries = computeCompatEntries();
      codexCompatEntries = entries;
      ensureCodexCompatNodes(entries);

      const images = getBasementImages();
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        const node = codexCompatSlotNodes.get(entry.id);
        if (!node) continue;

        const isHovered = codexCompatHoverId === entry.id;
        const isSelected = codexCompatSelectedId === entry.id;

        if (basementUi && typeof basementUi.drawCodexCompatItemIcon === 'function') {
          basementUi.drawCodexCompatItemIcon(node.iconCanvas, entry.item, {
            collected: entry.collected,
            images,
            hovered: isHovered,
            selected: isSelected,
          });
        }

        const itemName = entry.collected ? entry.item.name_zh || `#${entry.id}` : `#${entry.id} 未收集`;
        node.iconBtn.setAttribute('aria-label', itemName);
        node.iconBtn.title = itemName;

        node.switchBtn.classList.toggle('is-enabled', entry.switchState === 'enabled');
        node.switchBtn.classList.toggle('is-disabled', entry.switchState === 'disabled');
        node.switchBtn.classList.toggle('is-uncollected', entry.switchState === 'uncollected');
        node.switchBtn.dataset.switchState = entry.switchState;
        node.switchBtn.disabled = !entry.collected || compatToggleBusyIds.has(entry.id);
        node.switchBtn.setAttribute('aria-checked', String(entry.enabled));
        node.switchBtn.setAttribute('aria-disabled', String(!entry.collected));
        const switchLabel = entry.collected
          ? `${itemName} ${entry.enabled ? '已开启' : '已关闭'}`
          : `${itemName}（不可切换）`;
        node.switchBtn.setAttribute('aria-label', switchLabel);
        node.switchBtn.title = entry.collected
          ? entry.enabled
            ? `${itemName}：已开启（点击关闭）`
            : `${itemName}：已关闭（点击开启）`
          : '未收集';
      }

      renderCodexDetail();
    }

    function renderCodexCanvasAndPager() {
      const isCompat = codexFilterStatus === 'compatible';
      if (codexGridWrapEl) codexGridWrapEl.classList.toggle('hidden', isCompat);
      if (codexPagerEl) codexPagerEl.classList.toggle('hidden', isCompat);
      if (codexCompatViewEl) codexCompatViewEl.classList.toggle('hidden', !isCompat);

      if (isCompat) {
        renderCodexCompatView();
        return;
      }

      const pageSize = basementUi && basementUi.CODEX_GRID_SPEC ? basementUi.CODEX_GRID_SPEC.pageSize : 45;
      const paged =
        basementUi && typeof basementUi.paginateCodexItems === 'function'
          ? basementUi.paginateCodexItems(codexFilteredItems, codexPage, pageSize)
          : {
              page: 1,
              totalPages: Math.max(1, Math.ceil(codexFilteredItems.length / pageSize)),
              items: codexFilteredItems.slice(0, pageSize),
            };
      codexPage = paged.page;
      codexTotalPages = paged.totalPages;
      codexPageItems = paged.items;

      if (codexHoverIndex >= codexPageItems.length) {
        codexHoverIndex = -1;
      }

      const selectedIndex = codexSelectedItem
        ? codexPageItems.findIndex((it) => it && it.id === codexSelectedItem.id)
        : -1;

      if (basementUi && typeof basementUi.drawCodexGridPage === 'function' && codexGridCanvas) {
        basementUi.drawCodexGridPage(codexGridCanvas, {
          items: codexPageItems,
          images: getBasementImages(),
          hoverIndex: codexHoverIndex,
          selectedIndex,
        });
      }

      const canPrev = codexPage > 1;
      const canNext = codexPage < codexTotalPages;
      if (codexPrevBtn) codexPrevBtn.disabled = !canPrev;
      if (codexNextBtn) codexNextBtn.disabled = !canNext;

      paintBmText(bmCodexPrev, '上页', {
        scale: 0.52,
        color: canPrev ? (codexPrevBtn && codexPrevBtn.matches(':hover') ? PANEL_INK.accent : PANEL_INK.primary) : PANEL_INK.mutedOff,
        jitter: 'subtle',
        seed: 'codex-prev',
        padX: 3,
        padY: 1,
      });
      paintBmText(bmCodexPage, `${codexPage}/${codexTotalPages}`, {
        scale: 0.52,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: `codex-page:${codexPage}/${codexTotalPages}`,
        padX: 3,
        padY: 1,
      });
      paintBmText(bmCodexNext, '下页', {
        scale: 0.52,
        color: canNext ? (codexNextBtn && codexNextBtn.matches(':hover') ? PANEL_INK.accent : PANEL_INK.primary) : PANEL_INK.mutedOff,
        jitter: 'subtle',
        seed: 'codex-next',
        padX: 3,
        padY: 1,
      });

      renderCodexDetail();
    }

    function renderBasementCodex(b) {
      const idsSig = Array.isArray(b && b.collected_item_ids) ? b.collected_item_ids.join(',') : '';
      const disabledSig = getCurrentDisabledInteractiveIds().join(',');
      if (b && b.collectionStats && typeof b.collectionStats === 'object') {
        codexStats = Object.assign({}, codexStats, b.collectionStats);
      }
      if (idsSig !== codexLastCollectedSig) {
        codexLastCollectedSig = idsSig;
        codexLastDisabledSig = disabledSig;
        loadCodexData({ resetPage: false, clearSelection: false });
      } else if (disabledSig !== codexLastDisabledSig) {
        codexLastDisabledSig = disabledSig;
      }
      renderCodexTopbar();
      renderCodexCanvasAndPager();
    }

    async function loadCodexData(options = {}) {
      if (options.resetPage) {
        codexPage = 1;
        codexHoverIndex = -1;
        codexCompatHoverId = null;
      }
      if (options.clearSelection) {
        codexSelectedItem = null;
        codexCompatSelectedId = null;
      }
      const curBasement = getBasementData();
      codexLastCollectedSig = Array.isArray(curBasement.collected_item_ids)
        ? curBasement.collected_item_ids.join(',')
        : '';
      codexLastDisabledSig = getCurrentDisabledInteractiveIds().join(',');
      renderCodexTopbar();

      if (!bridge || typeof bridge.queryBasementCollection !== 'function') {
        renderCodexCanvasAndPager();
        return;
      }

      const seq = (codexRequestSeq += 1);
      const isCompat = codexFilterStatus === 'compatible';
      const queryStatus = isCompat ? 'all' : codexFilterStatus;
      const queryQuality = isCompat ? 'all' : getCodexCurrentQuality();

      if (isCompat) {
        renderCodexCanvasAndPager();
      }

      try {
        const res = await bridge.queryBasementCollection({
          status: queryStatus,
          quality: queryQuality,
        });
        if (seq !== codexRequestSeq || !res || typeof res !== 'object') return;
        const items = Array.isArray(res.items) ? res.items : [];
        if (queryStatus === 'all' && queryQuality === 'all') {
          for (let i = 0; i < items.length; i += 1) {
            const it = items[i];
            if (it && Number.isSafeInteger(it.id)) {
              codexCatalogById.set(it.id, it);
            }
          }
        }
        if (!isCompat) {
          codexFilteredItems = items;
          if (codexSelectedItem) {
            const refreshed = codexFilteredItems.find((it) => it && it.id === codexSelectedItem.id) || null;
            codexSelectedItem = refreshed;
          }
        }
        if (res.stats && typeof res.stats === 'object') {
          codexStats = res.stats;
        }
        if (isItemCodexActive()) {
          renderCodexTopbar();
          renderCodexCanvasAndPager();
        }
      } catch (_err) {
        if (seq === codexRequestSeq && isItemCodexActive()) {
          renderCodexTopbar();
          renderCodexCanvasAndPager();
        }
      }
    }

    function stepCodexPage(delta) {
      const next = Math.min(codexTotalPages, Math.max(1, codexPage + delta));
      if (next === codexPage) return;
      codexPage = next;
      codexHoverIndex = -1;
      playUiSfx('book_page_turn');
      renderCodexCanvasAndPager();
    }

    function renderBasement() {
      const b = getBasementData();
      const images = getBasementImages();

      if (basementStage === 'entry') {
        renderBasementEntry(b, images);
      } else if (basementStage === 'door') {
        renderBasementDoor(b, images);
      } else if (basementStage === 'shop') {
        if (!b.shop || !b.shop.unlockedToday) {
          setBasementStage('entry');
          return;
        }
        renderBasementShop(b, images);
      } else if (basementStage === 'treasure') {
        if (!b.treasure || !b.treasure.room || !b.treasure.room.unlocked) {
          setBasementStage('entry');
          return;
        }
        renderBasementTreasure(b);
      } else if (basementStage === 'dice') {
        if (!b.dice || !b.dice.room || !b.dice.room.unlocked) {
          setBasementStage('entry');
          return;
        }
        renderBasementDice(b, images);
      }
    }

    // ==================== 独立「图鉴」一级页签控制器（目录 / 道具 / 卡牌 / 药丸） ====================
    let codexStage = 'hub'; // 'hub' | 'items' | 'cards' | 'pills'
    let cardCodexMode = 'upright'; // 'upright' | 'reverse'
    let cardCodexHoverIndex = -1;
    let cardCodexSelectedIndex = -1;
    let cardCodexDetailTexts = { title: '', desc1: '', desc2: '' };

    let pillCodexMode = 'appearance'; // 'appearance' | 'effect'
    let pillAppearanceHoverIndex = -1;
    let pillAppearanceSelectedIndex = -1;
    let pillEffectPage = 1;
    let pillEffectTotalPages = 2;
    let pillEffectHoverIndex = -1;
    let pillEffectSelectedIndex = -1;
    let pillCodexDetailTexts = { title: '', desc1: '', desc2: '' };
    let codexHubIconMeta = { items: null, cards: null, pills: null };

    function isItemCodexActive() {
      return activeTabId === 'codex' && codexStage === 'items';
    }

    function isPocketCatalogReady() {
      return Boolean(pocketCatalog && pocketCatalog.ready);
    }

    function getPocketCodexState() {
      if (pocketCatalogHelper && typeof pocketCatalogHelper.sanitizePocketCodex === 'function') {
        return pocketCatalogHelper.sanitizePocketCodex(state.pocket_codex);
      }
      const raw = state.pocket_codex && typeof state.pocket_codex === 'object' ? state.pocket_codex : {};
      return {
        collected_tarot_ids: Array.isArray(raw.collected_tarot_ids) ? raw.collected_tarot_ids : [],
        collected_reverse_tarot_ids: Array.isArray(raw.collected_reverse_tarot_ids) ? raw.collected_reverse_tarot_ids : [],
        collected_pill_color_ids: Array.isArray(raw.collected_pill_color_ids) ? raw.collected_pill_color_ids : [],
        collected_pill_effect_ids: Array.isArray(raw.collected_pill_effect_ids) ? raw.collected_pill_effect_ids : [],
      };
    }

    function getDeathCertificateSpriteMeta() {
      if (state.deathCertificateSprite && typeof state.deathCertificateSprite === 'object') {
        return state.deathCertificateSprite;
      }
      if (ns.itemCatalog && ns.itemCatalog.DEFAULT_DEATH_CERTIFICATE_SPRITE_META) {
        return ns.itemCatalog.DEFAULT_DEATH_CERTIFICATE_SPRITE_META;
      }
      return null;
    }

    function getAceOfSpadesCropMeta() {
      if (pocketCatalog && pocketCatalog.ace_of_spades_crop) {
        return pocketCatalog.ace_of_spades_crop;
      }
      if (
        pocketCatalog &&
        pocketCatalog.icons &&
        pocketCatalog.icons.ace_of_spades &&
        pocketCatalog.icons.ace_of_spades.crop
      ) {
        return pocketCatalog.icons.ace_of_spades.crop;
      }
      return null;
    }

    function getBluePillCropMeta() {
      if (!pocketCatalog || !Array.isArray(pocketCatalog.pill_colors)) return null;
      const blue =
        pocketCatalog.pill_colors.find((c) => c && c.color_id === 1) || pocketCatalog.pill_colors[0] || null;
      return blue && blue.pickup_crop ? blue.pickup_crop : null;
    }

    function setCodexStage(nextStage) {
      const target = codexStageEls[nextStage] ? nextStage : 'hub';
      if ((target === 'cards' || target === 'pills') && !isPocketCatalogReady()) {
        codexStage = 'hub';
      } else {
        codexStage = target;
      }
      for (const [key, el] of Object.entries(codexStageEls)) {
        if (el) el.classList.toggle('active', key === codexStage);
      }
      paintBasementBackButtons();
      renderCodex();
    }

    function renderCodexHub() {
      const b = getBasementData();
      const images = getBasementImages();
      const pocketReady = isPocketCatalogReady();
      const pCodex = getPocketCodexState();

      const itemStats = (b && b.collectionStats) || codexStats || { collected: 0, total: 720 };
      const itemTotal = Number.isFinite(itemStats.total) && itemStats.total > 0 ? itemStats.total : 720;
      const itemCollected = Number.isFinite(itemStats.collected) ? itemStats.collected : 0;
      const cardCollected = pCodex.collected_tarot_ids.length + pCodex.collected_reverse_tarot_ids.length;
      const pillCollected = pCodex.collected_pill_effect_ids.length;

      if (basementUi && typeof basementUi.drawCodexHubEntryIcon === 'function') {
        codexHubIconMeta.items = basementUi.drawCodexHubEntryIcon(codexHubIconCanvases.items, 'items', {
          images,
          deathCertificateSprite: getDeathCertificateSpriteMeta(),
          disabled: false,
        });
        codexHubIconMeta.cards = basementUi.drawCodexHubEntryIcon(codexHubIconCanvases.cards, 'cards', {
          images,
          aceOfSpadesCrop: getAceOfSpadesCropMeta(),
          disabled: !pocketReady,
        });
        codexHubIconMeta.pills = basementUi.drawCodexHubEntryIcon(codexHubIconCanvases.pills, 'pills', {
          images,
          bluePillCrop: getBluePillCropMeta(),
          disabled: !pocketReady,
        });
      }

      if (codexHubEntryBtns.cards) {
        codexHubEntryBtns.cards.classList.toggle('codex-entry-disabled', !pocketReady);
        codexHubEntryBtns.cards.setAttribute('aria-disabled', String(!pocketReady));
      }
      if (codexHubEntryBtns.pills) {
        codexHubEntryBtns.pills.classList.toggle('codex-entry-disabled', !pocketReady);
        codexHubEntryBtns.pills.setAttribute('aria-disabled', String(!pocketReady));
      }

      const defs = [
        { key: 'items', label: '道具图鉴', count: `${itemCollected}/${itemTotal}`, disabled: false },
        { key: 'cards', label: '卡牌图鉴', count: `${cardCollected}/44`, disabled: !pocketReady },
        { key: 'pills', label: '药丸图鉴', count: `${pillCollected}/50`, disabled: !pocketReady },
      ];
      for (const d of defs) {
        const labelEl = codexHubLabelCanvases[d.key];
        const countEl = codexHubCountCanvases[d.key];
        const btnEl = codexHubEntryBtns[d.key];
        const hovered = !d.disabled && Boolean(btnEl && btnEl.matches(':hover'));
        if (labelEl) {
          paintBmText(labelEl, d.label, {
            scale: 0.78,
            color: d.disabled ? PANEL_INK.mutedOff : hovered ? PANEL_INK.accent : PANEL_INK.primary,
            jitter: 'handwritten',
            seed: `codex-hub:${d.key}`,
          });
        }
        if (countEl) {
          paintBmText(countEl, d.count, {
            scale: 0.56,
            color: d.disabled ? PANEL_INK.mutedOff : hovered ? PANEL_INK.accent : PANEL_INK.secondary,
            jitter: 'subtle',
            seed: `codex-hub-cnt:${d.key}:${d.count}`,
          });
        }
      }

      if (bmCodexHubHint) {
        if (!pocketReady) {
          paintBmText(bmCodexHubHint, '补全扩展素材后可查看卡牌与药丸图鉴', {
            scale: 0.48,
            color: PANEL_INK.secondary,
            jitter: 'subtle',
            seed: 'codex-hub-hint-missing',
            padY: 1,
          });
        } else {
          clearBmCanvas(bmCodexHubHint);
        }
      }
    }

    function getCardCodexList(mode = cardCodexMode) {
      if (!pocketCatalog || !pocketCatalog.ready) return [];
      return mode === 'reverse'
        ? Array.isArray(pocketCatalog.reverse_tarot_cards)
          ? pocketCatalog.reverse_tarot_cards
          : []
        : Array.isArray(pocketCatalog.tarot_cards)
        ? pocketCatalog.tarot_cards
        : [];
    }

    function isReverseCardCodexUnlocked() {
      const pCodex = getPocketCodexState();
      if (pocketCatalogHelper && typeof pocketCatalogHelper.isReverseTarotUnlocked === 'function') {
        return pocketCatalogHelper.isReverseTarotUnlocked(pCodex);
      }
      return pCodex.collected_tarot_ids.length >= 22;
    }

    function renderCardsCodexDetail() {
      const pCodex = getPocketCodexState();
      const isRev = cardCodexMode === 'reverse';
      const unlocked = !isRev || isReverseCardCodexUnlocked();

      if (!unlocked) {
        cardCodexDetailTexts = { title: '', desc1: '', desc2: '' };
        clearBmCanvas(bmCardsDetailTitle);
        clearBmCanvas(bmCardsDetailDesc1);
        clearBmCanvas(bmCardsDetailDesc2);
        return;
      }

      const list = getCardCodexList(cardCodexMode);
      const activeIdx =
        cardCodexSelectedIndex >= 0 && cardCodexSelectedIndex < list.length
          ? cardCodexSelectedIndex
          : cardCodexHoverIndex >= 0 && cardCodexHoverIndex < list.length
          ? cardCodexHoverIndex
          : -1;
      const card = activeIdx >= 0 ? list[activeIdx] : null;

      if (!card) {
        const collectedCount = isRev
          ? pCodex.collected_reverse_tarot_ids.length
          : pCodex.collected_tarot_ids.length;
        const title = isRev ? `逆位塔罗 ${collectedCount}/22` : `正位塔罗 ${collectedCount}/22`;
        const desc1 = '点击已点亮卡面查看详情';
        cardCodexDetailTexts = { title, desc1, desc2: '' };
        paintBmText(bmCardsDetailTitle, title, {
          scale: 0.54,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `card-cdx-empty:${title}`,
          padY: 1,
        });
        paintBmText(bmCardsDetailDesc1, desc1, {
          scale: 0.44,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `card-cdx-empty-d1:${cardCodexMode}`,
          padY: 1,
        });
        clearBmCanvas(bmCardsDetailDesc2);
        return;
      }

      const collectedIds = isRev ? pCodex.collected_reverse_tarot_ids : pCodex.collected_tarot_ids;
      const collected = collectedIds.includes(Number(card.id));

      if (!collected) {
        const title = `#${card.order || card.id} 未收集`;
        const desc1 = '拾取桌面掉落的塔罗牌后点亮图鉴';
        cardCodexDetailTexts = { title, desc1, desc2: '' };
        paintBmText(bmCardsDetailTitle, title, {
          scale: 0.54,
          color: PANEL_INK.mutedOff,
          jitter: 'handwritten',
          seed: `card-cdx-unk:${card.id}`,
          padY: 1,
        });
        paintBmText(bmCardsDetailDesc1, desc1, {
          scale: 0.44,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `card-cdx-unk-d:${card.id}`,
          padY: 1,
        });
        clearBmCanvas(bmCardsDetailDesc2);
        return;
      }

      const title = `#${card.order || card.id} ${card.name_zh || card.name_en}`;
      const wrapped = wrapCodexDescLines(card.description_zh || card.description_en || '', 268, 2, 0.44);
      const desc1 = wrapped[0] || '';
      const desc2 = wrapped[1] || '';
      cardCodexDetailTexts = { title, desc1, desc2 };

      paintBmText(bmCardsDetailTitle, title, {
        scale: 0.54,
        color: isRev ? PANEL_INK.accent : PANEL_INK.primary,
        jitter: 'handwritten',
        seed: `card-cdx-t:${card.id}`,
        padY: 1,
      });
      if (desc1) {
        paintBmText(bmCardsDetailDesc1, desc1, {
          scale: 0.44,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `card-cdx-d1:${card.id}`,
          padY: 1,
        });
      } else {
        clearBmCanvas(bmCardsDetailDesc1);
      }
      if (desc2) {
        paintBmText(bmCardsDetailDesc2, desc2, {
          scale: 0.44,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `card-cdx-d2:${card.id}`,
          padY: 1,
        });
      } else {
        clearBmCanvas(bmCardsDetailDesc2);
      }
    }

    function renderCardsCodex() {
      const pCodex = getPocketCodexState();
      const isRev = cardCodexMode === 'reverse';
      const unlocked = !isRev || isReverseCardCodexUnlocked();

      for (const btn of cardCodexModeBtns) {
        const mode = btn.dataset.cardCodexMode;
        const active = mode === cardCodexMode;
        const hovered = btn.matches(':hover');
        btn.classList.toggle('active', active);
        const c = btn.querySelector('.card-codex-mode-bm');
        const label = c ? c.getAttribute('data-label') || '' : '';
        paintBmText(c, label, {
          scale: 0.48,
          color: active || hovered ? PANEL_INK.accent : PANEL_INK.primary,
          jitter: 'subtle',
          seed: `card-mode:${mode}`,
          padX: 2,
          padY: 1,
        });
      }

      const countNow = isRev ? pCodex.collected_reverse_tarot_ids.length : pCodex.collected_tarot_ids.length;
      if (bmCardsCodexCount) {
        paintBmText(bmCardsCodexCount, `${countNow}/22`, {
          scale: 0.48,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `card-cnt:${cardCodexMode}:${countNow}`,
          padY: 1,
        });
      }

      if (cardsCodexGridWrapEl) cardsCodexGridWrapEl.classList.toggle('hidden', !unlocked);
      if (cardsCodexLockViewEl) cardsCodexLockViewEl.classList.toggle('hidden', unlocked);

      if (!unlocked) {
        if (bmCardsLockTitle) {
          paintBmText(bmCardsLockTitle, '逆位塔罗牌尚未解锁', {
            scale: 0.68,
            color: PANEL_INK.accent,
            jitter: 'handwritten',
            seed: 'card-rev-lock-t',
            padY: 1,
          });
        }
        if (bmCardsLockSub) {
          paintBmText(bmCardsLockSub, `集齐全部正位塔罗牌解锁（当前 ${pCodex.collected_tarot_ids.length}/22）`, {
            scale: 0.48,
            color: PANEL_INK.secondary,
            jitter: 'subtle',
            seed: `card-rev-lock-s:${pCodex.collected_tarot_ids.length}`,
            padY: 1,
          });
        }
      } else if (basementUi && typeof basementUi.drawTarotCodexGridPage === 'function' && cardsCodexCanvas) {
        basementUi.drawTarotCodexGridPage(cardsCodexCanvas, {
          cards: getCardCodexList(cardCodexMode),
          collectedIds: isRev ? pCodex.collected_reverse_tarot_ids : pCodex.collected_tarot_ids,
          reversed: isRev,
          hoverIndex: cardCodexHoverIndex,
          selectedIndex: cardCodexSelectedIndex,
          images: getBasementImages(),
        });
      }

      renderCardsCodexDetail();
    }

    function getPillAppearanceSlots() {
      const colors = pocketCatalog && Array.isArray(pocketCatalog.pill_colors) ? pocketCatalog.pill_colors : [];
      if (basementUi && typeof basementUi.buildPillAppearanceSlots === 'function') {
        return basementUi.buildPillAppearanceSlots(colors);
      }
      return colors;
    }

    function getPillEffectsList() {
      const raw = pocketCatalog && Array.isArray(pocketCatalog.pill_effects) ? pocketCatalog.pill_effects : [];
      const pillEffectsHelper = ns.pillEffects || null;
      if (!pillEffectsHelper || typeof pillEffectsHelper.getPillEffect !== 'function') {
        return raw;
      }
      return raw.map((eff) => {
        if (!eff) return eff;
        const meta = pillEffectsHelper.getPillEffect(Number(eff.id));
        if (!meta) return eff;
        return Object.assign({}, eff, {
          polarity: meta.polarity || eff.polarity || 'neutral',
          feedbackText: meta.feedbackText || eff.description_zh || '',
        });
      });
    }

    function getPillEffectPageData() {
      const allEffects = getPillEffectsList();
      const pageInfo =
        basementUi && typeof basementUi.paginateCodexItems === 'function'
          ? basementUi.paginateCodexItems(allEffects, pillEffectPage)
          : { page: 1, totalPages: 1, items: allEffects.slice(0, 45) };
      pillEffectPage = pageInfo.page;
      pillEffectTotalPages = pageInfo.totalPages;
      return pageInfo;
    }

    function renderPillsCodexDetail() {
      const pCodex = getPocketCodexState();
      clearBmCanvas(bmPillsDetailDesc1);
      clearBmCanvas(bmPillsDetailDesc2);

      if (pillCodexMode === 'appearance') {
        const slots = getPillAppearanceSlots();
        const activeIdx =
          pillAppearanceSelectedIndex >= 0 && pillAppearanceSelectedIndex < slots.length
            ? pillAppearanceSelectedIndex
            : pillAppearanceHoverIndex >= 0 && pillAppearanceHoverIndex < slots.length
            ? pillAppearanceHoverIndex
            : -1;
        const slot = activeIdx >= 0 ? slots[activeIdx] : null;
        if (!slot) {
          const title = `已收集 ${pCodex.collected_pill_color_ids.length} / 15`;
          const desc1 = '点击格子查看 15 种药丸外形';
          pillCodexDetailTexts = { title, desc1, desc2: '' };
          paintBmText(bmPillsDetailTitle, title, {
            scale: 0.54,
            color: PANEL_INK.primary,
            jitter: 'handwritten',
            seed: `pill-app-empty:${title}`,
            padY: 1,
          });
          paintBmText(bmPillsDetailDesc1, desc1, {
            scale: 0.44,
            color: PANEL_INK.secondary,
            jitter: 'subtle',
            seed: 'pill-app-empty-d1',
            padY: 1,
          });
          return;
        }
        const cid = Number(slot.color_id);
        const collected = pCodex.collected_pill_color_ids.includes(cid);
        const title = collected ? `#${cid} ${slot.name_zh}` : `#${cid} ???`;
        const desc1 = collected
          ? cid === 14
            ? '金药丸 · 吞服自动连发 3–5 个随机效果'
            : cid === 15
            ? '大药丸 · 数值 2× 与强化音效演出'
            : '常规药丸外形 · 已收集'
          : '未收集 · 吞服对应外形药丸解锁';
        pillCodexDetailTexts = { title, desc1, desc2: '' };
        paintBmText(bmPillsDetailTitle, title, {
          scale: 0.54,
          color: collected ? PANEL_INK.primary : PANEL_INK.mutedOff,
          jitter: 'handwritten',
          seed: `pill-app-t:${cid}:${collected}`,
          padY: 1,
        });
        paintBmText(bmPillsDetailDesc1, desc1, {
          scale: 0.42,
          color: collected ? PANEL_INK.secondary : PANEL_INK.mutedOff,
          jitter: 'subtle',
          seed: `pill-app-d1:${cid}:${collected}`,
          padY: 1,
        });
        return;
      }

      const pageInfo = getPillEffectPageData();
      const pageItems = pageInfo.items;
      const activeIdx =
        pillEffectSelectedIndex >= 0 && pillEffectSelectedIndex < pageItems.length
          ? pillEffectSelectedIndex
          : pillEffectHoverIndex >= 0 && pillEffectHoverIndex < pageItems.length
          ? pillEffectHoverIndex
          : -1;
      const eff = activeIdx >= 0 ? pageItems[activeIdx] : null;

      if (!eff) {
        const title = `已收集 ${pCodex.collected_pill_effect_ids.length} / 50`;
        const desc1 = '绿[正] 红[负] 黄[中] · 点击查看效果';
        pillCodexDetailTexts = { title, desc1, desc2: '' };
        paintBmText(bmPillsDetailTitle, title, {
          scale: 0.54,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `pill-eff-empty:${title}`,
          padY: 1,
        });
        paintBmText(bmPillsDetailDesc1, desc1, {
          scale: 0.42,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: 'pill-eff-empty-d1',
          padY: 1,
        });
        return;
      }

      const collected = pCodex.collected_pill_effect_ids.includes(Number(eff.id));
      const polLabel =
        basementUi && typeof basementUi.formatPillPolarityLabel === 'function'
          ? basementUi.formatPillPolarityLabel(eff.polarity)
          : eff.polarity === 'positive'
          ? '正'
          : eff.polarity === 'negative'
          ? '负'
          : '中';
      const orderNum = eff.order || eff.id + 1;
      const title = collected
        ? `#${orderNum} ${eff.name_zh || eff.name_en} [${polLabel}]`
        : `#${orderNum} ??? [${polLabel}]`;
      const desc1 = collected
        ? eff.feedbackText || eff.description_zh || '已收集效果'
        : '未收集 · 吞服对应药丸解锁';
      pillCodexDetailTexts = { title, desc1, desc2: '' };
      paintBmText(bmPillsDetailTitle, title, {
        scale: 0.54,
        color: collected ? PANEL_INK.primary : PANEL_INK.mutedOff,
        jitter: 'handwritten',
        seed: `pill-eff-t:${eff.id}:${collected}`,
        padY: 1,
      });
      paintBmText(bmPillsDetailDesc1, desc1, {
        scale: 0.42,
        color: collected ? PANEL_INK.secondary : PANEL_INK.mutedOff,
        jitter: 'subtle',
        seed: `pill-eff-d1:${eff.id}:${collected}`,
        padY: 1,
      });
    }

    function renderPillsCodex() {
      const pCodex = getPocketCodexState();
      const isAppearance = pillCodexMode === 'appearance';

      for (const btn of pillCodexModeBtns) {
        const mode = btn.dataset.pillCodexMode;
        const active = mode === pillCodexMode;
        const hovered = btn.matches(':hover');
        btn.classList.toggle('active', active);
        const c = btn.querySelector('.pill-codex-mode-bm');
        const label = c ? c.getAttribute('data-label') || '' : '';
        paintBmText(c, label, {
          scale: 0.48,
          color: active || hovered ? PANEL_INK.accent : PANEL_INK.primary,
          jitter: 'subtle',
          seed: `pill-mode:${mode}`,
          padX: 2,
          padY: 1,
        });
      }

      if (bmPillsCodexCount) {
        const countStr = isAppearance
          ? `已收集 ${pCodex.collected_pill_color_ids.length} / 15`
          : `已收集 ${pCodex.collected_pill_effect_ids.length} / 50`;
        paintBmText(bmPillsCodexCount, countStr, {
          scale: 0.44,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `pill-cnt:${pillCodexMode}:${countStr}`,
          padY: 1,
        });
      }

      if (pillsAppearanceWrapEl) pillsAppearanceWrapEl.classList.toggle('hidden', !isAppearance);
      if (pillsEffectWrapEl) pillsEffectWrapEl.classList.toggle('hidden', isAppearance);
      if (pillsEffectPagerEl) pillsEffectPagerEl.classList.toggle('hidden', isAppearance);

      const images = getBasementImages();
      if (isAppearance) {
        if (basementUi && typeof basementUi.drawPillAppearanceGrid === 'function' && pillsAppearanceCanvas) {
          basementUi.drawPillAppearanceGrid(pillsAppearanceCanvas, {
            slots: getPillAppearanceSlots(),
            collectedColorIds: pCodex.collected_pill_color_ids,
            hoverIndex: pillAppearanceHoverIndex,
            selectedIndex: pillAppearanceSelectedIndex,
            images,
          });
        }
      } else {
        const pageInfo = getPillEffectPageData();
        if (basementUi && typeof basementUi.drawPillEffectsGridPage === 'function' && pillsEffectCanvas) {
          basementUi.drawPillEffectsGridPage(pillsEffectCanvas, {
            effects: pageInfo.items,
            pillColors: pocketCatalog && Array.isArray(pocketCatalog.pill_colors) ? pocketCatalog.pill_colors : [],
            collectedEffectIds: pCodex.collected_pill_effect_ids,
            getColorIndex:
              pocketCatalogHelper && typeof pocketCatalogHelper.getDeterministicPillColorIndexForEffect === 'function'
                ? pocketCatalogHelper.getDeterministicPillColorIndexForEffect
                : null,
            hoverIndex: pillEffectHoverIndex,
            selectedIndex: pillEffectSelectedIndex,
            images,
          });
        }
        if (pillsPrevBtn) pillsPrevBtn.disabled = pillEffectPage <= 1;
        if (pillsNextBtn) pillsNextBtn.disabled = pillEffectPage >= pillEffectTotalPages;
        if (bmPillsPrev) {
          paintBmText(bmPillsPrev, '上一页', {
            scale: 0.44,
            color:
              pillEffectPage <= 1
                ? PANEL_INK.mutedOff
                : pillsPrevBtn && pillsPrevBtn.matches(':hover')
                ? PANEL_INK.accent
                : PANEL_INK.primary,
            jitter: 'subtle',
            seed: 'pills-prev',
            padY: 1,
          });
        }
        if (bmPillsPage) {
          paintBmText(bmPillsPage, `${pillEffectPage}/${pillEffectTotalPages}`, {
            scale: 0.46,
            color: PANEL_INK.secondary,
            jitter: 'subtle',
            seed: `pills-pg:${pillEffectPage}/${pillEffectTotalPages}`,
            padY: 1,
          });
        }
        if (bmPillsNext) {
          paintBmText(bmPillsNext, '下一页', {
            scale: 0.44,
            color:
              pillEffectPage >= pillEffectTotalPages
                ? PANEL_INK.mutedOff
                : pillsNextBtn && pillsNextBtn.matches(':hover')
                ? PANEL_INK.accent
                : PANEL_INK.primary,
            jitter: 'subtle',
            seed: 'pills-next',
            padY: 1,
          });
        }
      }

      renderPillsCodexDetail();
    }

    function stepPillEffectPage(delta) {
      const next = Math.min(pillEffectTotalPages, Math.max(1, pillEffectPage + delta));
      if (next === pillEffectPage) return;
      pillEffectPage = next;
      pillEffectHoverIndex = -1;
      pillEffectSelectedIndex = -1;
      playUiSfx('book_page_turn');
      renderPillsCodex();
    }

    function renderCodex() {
      const b = getBasementData();
      if (codexStage === 'hub') {
        renderCodexHub();
      } else if (codexStage === 'items') {
        renderBasementCodex(b);
      } else if (codexStage === 'cards') {
        if (!isPocketCatalogReady()) {
          setCodexStage('hub');
          return;
        }
        renderCardsCodex();
      } else if (codexStage === 'pills') {
        if (!isPocketCatalogReady()) {
          setCodexStage('hub');
          return;
        }
        renderPillsCodex();
      }
    }

    async function handleDoorUnlock() {
      if (doorUnlockBusy || !bridge) return;
      doorUnlockBusy = true;
      doorFeedback = { text: '', isError: false };
      renderBasement();

      try {
        let res = null;
        if (basementDoorRoom === 'shop' && typeof bridge.openBasementShop === 'function') {
          res = await bridge.openBasementShop();
        } else if (basementDoorRoom === 'treasure' && typeof bridge.openTreasureRoom === 'function') {
          res = await bridge.openTreasureRoom();
        } else if (basementDoorRoom === 'dice' && typeof bridge.openDiceRoom === 'function') {
          res = await bridge.openDiceRoom();
        }

        if (!res || !res.ok) {
          doorUnlockBusy = false;
          applyBasementResponseState(res);
          let shortErr = '无法开锁';
          if (res && res.reason === 'cooldown') {
            shortErr = formatTreasureCooldownText(res.remainingMs);
          } else if (res && res.reason === 'insufficient_keys') {
            shortErr = '钥匙不足';
          }
          doorFeedback = { text: shortErr, isError: true };
          renderBasement();
          return;
        }

        applyBasementResponseState(res);
        playUiSfx('unlock');
        doorFeedback = { text: '', isError: false };
        renderState();

        const targetStage = basementDoorRoom;
        shopNotice = null;
        shopHoverIndex = null;
        lastShopShelfSig = '';
        doorTransitionTimer = window.setTimeout(() => {
          doorTransitionTimer = null;
          doorUnlockBusy = false;
          doorFeedback = { text: '', isError: false };
          setBasementStage(targetStage);
        }, 140);
      } catch (_err) {
        doorUnlockBusy = false;
        doorFeedback = { text: '开锁失败', isError: true };
        renderBasement();
      }
    }

    async function handleBuyShopSlot(slotIndex) {
      if (shopActionBusy || !bridge || typeof bridge.buyShopSlot !== 'function') return;
      shopActionBusy = true;
      if (restockBtn) restockBtn.disabled = true;
      try {
        const res = await bridge.buyShopSlot(slotIndex);
        applyBasementResponseState(res);
        if (res && res.ok) {
          playUiSfx('cash_register');
          shopNotice = null;
        } else {
          const errText =
            res && res.reason === 'insufficient_coins'
              ? '金币不足'
              : res && res.reason === 'key_cap_reached'
              ? '钥匙已满'
              : '';
          shopNotice = errText ? { text: errText, isError: true } : null;
        }
        shopHoverIndex = null;
      } catch (_err) {
        shopNotice = { text: '购买失败', isError: true };
      } finally {
        shopActionBusy = false;
        renderState();
      }
    }

    async function handleRestockShop() {
      if (shopActionBusy || !bridge || typeof bridge.restockBasementShop !== 'function') return;
      shopActionBusy = true;
      if (restockBtn) restockBtn.disabled = true;
      try {
        const res = await bridge.restockBasementShop();
        applyBasementResponseState(res);
        if (res && res.ok) {
          if (res.exploded) {
            playUiSfx('explosion_strong1');
            window.setTimeout(() => playUiSfx('smoke_01'), 130);
            window.setTimeout(() => playUiSfx('penny_drop'), 180);
            restockExplosionStartMs = performance.now();
            restockJustExplodedDrops = true;
            if (restockBtn) restockBtn.classList.add('exploding');
          } else {
            playUiSfx('coin_insert');
          }
          shopNotice = null;
          lastShopShelfSig = '';
          lastShopDropsSig = '';
        } else {
          const errText = res && res.reason === 'insufficient_coins' ? '金币不足' : '';
          shopNotice = errText ? { text: errText, isError: true } : null;
        }
        shopHoverIndex = null;
      } catch (_err) {
        shopNotice = { text: '补货失败', isError: true };
      } finally {
        shopActionBusy = false;
        renderState();
      }
    }

    async function handleCollectShopDrop(dropId) {
      if (shopActionBusy || !bridge || typeof bridge.collectShopRestockDrop !== 'function') return;
      shopActionBusy = true;
      try {
        const res = await bridge.collectShopRestockDrop(dropId);
        applyBasementResponseState(res);
        if (res && res.ok) {
          playUiSfx('penny_pickup');
          shopNotice = null;
          shopDropHoverKind = null;
          lastShopDropsSig = '';
        } else if (res && res.reason === 'coin_cap_reached') {
          shopNotice = { text: '金币已满', isError: true };
        }
      } catch (_err) {
        /* 静默降级 */
      } finally {
        shopActionBusy = false;
        renderState();
      }
    }

    async function handleClaimTreasure() {
      if (treasureActionBusy || !bridge || typeof bridge.claimTreasureItem !== 'function') return;
      const b = getBasementData();
      if (b.treasure && b.treasure.room && b.treasure.room.revealed) return;
      treasureActionBusy = true;
      try {
        const res = await bridge.claimTreasureItem();
        applyBasementResponseState(res);
        if (res && res.ok) {
          playUiSfx('powerup_1');
        }
        renderState();
      } catch (_err) {
        /* 静默降级 */
      } finally {
        treasureActionBusy = false;
        renderBasement();
      }
    }

    async function handleLeaveTreasure() {
      const b = getBasementData();
      if (b.treasure && b.treasure.room && b.treasure.room.claimed && bridge && typeof bridge.closeTreasureRoom === 'function') {
        try {
          const res = await bridge.closeTreasureRoom();
          applyBasementResponseState(res);
        } catch (_err) {
          /* ignore */
        }
      }
      setBasementStage('entry');
      renderState();
    }

    async function handleTriggerDice() {
      if (diceActionBusy || !bridge || typeof bridge.triggerDiceRoom !== 'function') return;
      const b = getBasementData();
      if (b.dice && b.dice.room && b.dice.room.triggered) return;
      diceFloorHovered = false;
      diceActionBusy = true;
      try {
        const res = await bridge.triggerDiceRoom();
        applyBasementResponseState(res);
        if (res && res.ok) {
          playUiSfx('d6_roll');
        }
        renderState();
      } catch (_err) {
        /* 静默降级 */
      } finally {
        diceActionBusy = false;
        renderBasement();
      }
    }

    async function handleLeaveDice() {
      const b = getBasementData();
      if (b.dice && b.dice.room && b.dice.room.triggered && bridge && typeof bridge.closeDiceRoom === 'function') {
        try {
          const res = await bridge.closeDiceRoom();
          applyBasementResponseState(res);
        } catch (_err) {
          /* ignore */
        }
      }
      setBasementStage('entry');
      renderState();
    }

    async function handleQuickRefreshBasement() {
      if (quickRefreshBusy || !bridge || typeof bridge.refreshBasementCooldowns !== 'function') return;
      if (getLiveQuickRefreshCooldownMs(getBasementData()) > 0) {
        playUiSfx('beep');
        return;
      }
      quickRefreshBusy = true;
      if (quickRefreshBtn) quickRefreshBtn.disabled = true;
      try {
        const res = await bridge.refreshBasementCooldowns();
        applyBasementResponseState(res);
        if (res && res.ok) {
          playUiSfx('paper_in');
          doorFeedback = { text: '', isError: false };
          shopNotice = null;
          lastShopDropsSig = '';
          restockExplosionStartMs = 0;
          if (restockBtn) restockBtn.classList.remove('exploding');
        } else if (res && res.reason === 'cooldown') {
          playUiSfx('beep');
        }
      } catch (_err) {
        /* 静默降级 */
      } finally {
        quickRefreshBusy = false;
        renderState();
      }
    }

    if (quickRefreshBtn) {
      quickRefreshBtn.addEventListener('click', handleQuickRefreshBasement);
    }

    if (roomBtns.shop) {
      roomBtns.shop.addEventListener('click', () => {
        const b = getBasementData();
        shopNotice = null;
        shopHoverIndex = null;
        if (b.shop && b.shop.unlockedToday) {
          setBasementStage('shop');
          if (bridge && typeof bridge.getBasementState === 'function') {
            bridge
              .getBasementState()
              .then((snap) => {
                if (snap && typeof snap === 'object') {
                  applyBasementResponseState(snap);
                  renderState();
                }
              })
              .catch(() => {});
          }
        } else {
          openDoorStage('shop');
        }
      });
    }
    if (roomBtns.treasure) {
      roomBtns.treasure.addEventListener('click', () => {
        const b = getBasementData();
        if (b.treasure && b.treasure.room && b.treasure.room.unlocked && !b.treasure.room.claimed) {
          setBasementStage('treasure');
        } else {
          openDoorStage('treasure');
        }
      });
    }
    if (roomBtns.dice) {
      roomBtns.dice.addEventListener('click', () => {
        const b = getBasementData();
        if (b.dice && b.dice.room && b.dice.room.unlocked && !b.dice.room.triggered) {
          setBasementStage('dice');
        } else {
          openDoorStage('dice');
        }
      });
    }

    if (doorBackBtn) doorBackBtn.addEventListener('click', () => setBasementStage('entry'));
    if (doorCanvasBtn) doorCanvasBtn.addEventListener('click', handleDoorUnlock);

    if (shopBackBtn) shopBackBtn.addEventListener('click', () => setBasementStage('entry'));
    if (restockBtn) restockBtn.addEventListener('click', handleRestockShop);
    if (collectAllDropsBtn) collectAllDropsBtn.addEventListener('click', () => handleCollectShopDrop('all'));

    if (treasureBackBtn) treasureBackBtn.addEventListener('click', handleLeaveTreasure);
    if (treasurePedestalBtn) treasurePedestalBtn.addEventListener('click', handleClaimTreasure);

    if (diceBackBtn) diceBackBtn.addEventListener('click', handleLeaveDice);
    if (diceFloorBtn) diceFloorBtn.addEventListener('click', handleTriggerDice);
    if (diceFloorCanvas) {
      diceFloorCanvas.addEventListener('mouseenter', () => {
        diceFloorHovered = true;
        if (basementStage === 'dice') {
          renderBasementDice(getBasementData(), getBasementImages());
        }
      });
      diceFloorCanvas.addEventListener('mouseleave', () => {
        diceFloorHovered = false;
        if (basementStage === 'dice') {
          renderBasementDice(getBasementData(), getBasementImages());
        }
      });
    }

    // 独立图鉴三入口目录交互绑定
    for (const [entryKey, btn] of Object.entries(codexHubEntryBtns)) {
      if (!btn) continue;
      btn.addEventListener('mouseenter', () => {
        if (btn.classList.contains('codex-entry-disabled')) return;
        playUiSfx('menu_scroll');
        renderCodexHub();
      });
      btn.addEventListener('mouseleave', () => {
        renderCodexHub();
      });
      btn.addEventListener('click', () => {
        if ((entryKey === 'cards' || entryKey === 'pills') && !isPocketCatalogReady()) {
          playUiSfx('beep');
          renderCodexHub();
          return;
        }
        playUiSfx('book_page_turn');
        if (entryKey === 'items') {
          codexPage = 1;
          codexHoverIndex = -1;
          codexSelectedItem = null;
          codexCompatHoverId = null;
          codexCompatSelectedId = null;
          codexLastCollectedSig = null;
          codexLastDisabledSig = null;
        } else if (entryKey === 'cards') {
          cardCodexHoverIndex = -1;
          cardCodexSelectedIndex = -1;
        } else if (entryKey === 'pills') {
          pillAppearanceHoverIndex = -1;
          pillAppearanceSelectedIndex = -1;
          pillEffectHoverIndex = -1;
          pillEffectSelectedIndex = -1;
        }
        setCodexStage(entryKey);
      });
    }

    // 道具图鉴子页交互绑定：返回图鉴三入口目录、状态/品质筛选、滚轮与按钮翻页、单 Canvas 格子悬停与点击锁定
    if (codexBackBtn) {
      codexBackBtn.addEventListener('click', () => {
        playUiSfx('book_page_turn');
        setCodexStage('hub');
      });
    }
    for (const btn of codexStatusBtns) {
      btn.addEventListener('mouseenter', renderCodexTopbar);
      btn.addEventListener('mouseleave', renderCodexTopbar);
      btn.addEventListener('click', () => {
        const nextStatus = btn.dataset.codexStatus;
        if (!nextStatus || nextStatus === codexFilterStatus) return;
        codexFilterStatus = nextStatus;
        playUiSfx('menu_scroll');
        loadCodexData({ resetPage: true, clearSelection: true });
      });
    }
    if (codexQualityBtn) {
      codexQualityBtn.addEventListener('mouseenter', renderCodexTopbar);
      codexQualityBtn.addEventListener('mouseleave', renderCodexTopbar);
      codexQualityBtn.addEventListener('click', () => {
        codexQualityIdx = (codexQualityIdx + 1) % CODEX_QUALITY_CYCLE.length;
        playUiSfx('menu_scroll');
        loadCodexData({ resetPage: true, clearSelection: true });
      });
    }
    if (codexPrevBtn) {
      codexPrevBtn.addEventListener('mouseenter', renderCodexCanvasAndPager);
      codexPrevBtn.addEventListener('mouseleave', renderCodexCanvasAndPager);
      codexPrevBtn.addEventListener('click', () => stepCodexPage(-1));
    }
    if (codexNextBtn) {
      codexNextBtn.addEventListener('mouseenter', renderCodexCanvasAndPager);
      codexNextBtn.addEventListener('mouseleave', renderCodexCanvasAndPager);
      codexNextBtn.addEventListener('click', () => stepCodexPage(1));
    }
    if (codexGridCanvas) {
      const hitTestCodexEvent = (event) => {
        if (!basementUi || typeof basementUi.getCodexCellIndexFromPoint !== 'function') return -1;
        const rect = codexGridCanvas.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return -1;
        return basementUi.getCodexCellIndexFromPoint(
          event.clientX - rect.left,
          event.clientY - rect.top,
          rect.width,
          rect.height,
          codexPageItems.length
        );
      };

      codexGridCanvas.addEventListener('mousemove', (event) => {
        if (!isItemCodexActive()) return;
        const idx = hitTestCodexEvent(event);
        if (idx !== codexHoverIndex) {
          codexHoverIndex = idx;
          renderCodexCanvasAndPager();
        }
      });

      codexGridCanvas.addEventListener('mouseleave', () => {
        if (codexHoverIndex !== -1) {
          codexHoverIndex = -1;
          if (isItemCodexActive()) {
            renderCodexCanvasAndPager();
          }
        }
      });

      codexGridCanvas.addEventListener('click', (event) => {
        if (!isItemCodexActive()) return;
        const idx = hitTestCodexEvent(event);
        if (idx >= 0 && codexPageItems[idx]) {
          codexSelectedItem = codexPageItems[idx];
          playUiSfx('beep');
          renderCodexCanvasAndPager();
        }
      });

      codexGridCanvas.addEventListener(
        'wheel',
        (event) => {
          if (!isItemCodexActive()) return;
          event.preventDefault();
          if (event.deltaY > 0) {
            stepCodexPage(1);
          } else if (event.deltaY < 0) {
            stepCodexPage(-1);
          }
        },
        { passive: false }
      );
    }

    // 卡牌图鉴子页交互绑定
    if (cardsCodexBackBtn) {
      cardsCodexBackBtn.addEventListener('click', () => {
        playUiSfx('book_page_turn');
        setCodexStage('hub');
      });
    }
    for (const btn of cardCodexModeBtns) {
      btn.addEventListener('mouseenter', renderCardsCodex);
      btn.addEventListener('mouseleave', renderCardsCodex);
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.cardCodexMode === 'reverse' ? 'reverse' : 'upright';
        if (nextMode === cardCodexMode) return;
        cardCodexMode = nextMode;
        cardCodexHoverIndex = -1;
        cardCodexSelectedIndex = -1;
        playUiSfx('menu_scroll');
        renderCardsCodex();
      });
    }
    if (cardsCodexCanvas) {
      const hitTestCardEvent = (event) => {
        if (!basementUi || typeof basementUi.getTarotCodexCellIndexFromPoint !== 'function') return -1;
        const rect = cardsCodexCanvas.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return -1;
        return basementUi.getTarotCodexCellIndexFromPoint(
          event.clientX - rect.left,
          event.clientY - rect.top,
          rect.width,
          rect.height,
          getCardCodexList(cardCodexMode).length
        );
      };
      cardsCodexCanvas.addEventListener('mousemove', (event) => {
        if (activeTabId !== 'codex' || codexStage !== 'cards') return;
        const idx = hitTestCardEvent(event);
        if (idx !== cardCodexHoverIndex) {
          cardCodexHoverIndex = idx;
          renderCardsCodex();
        }
      });
      cardsCodexCanvas.addEventListener('mouseleave', () => {
        if (cardCodexHoverIndex !== -1) {
          cardCodexHoverIndex = -1;
          if (activeTabId === 'codex' && codexStage === 'cards') renderCardsCodex();
        }
      });
      cardsCodexCanvas.addEventListener('click', (event) => {
        if (activeTabId !== 'codex' || codexStage !== 'cards') return;
        const idx = hitTestCardEvent(event);
        if (idx >= 0) {
          cardCodexSelectedIndex = idx;
          playUiSfx('beep');
          renderCardsCodex();
        }
      });
    }

    // 药丸图鉴子页交互绑定
    if (pillsCodexBackBtn) {
      pillsCodexBackBtn.addEventListener('click', () => {
        playUiSfx('book_page_turn');
        setCodexStage('hub');
      });
    }
    for (const btn of pillCodexModeBtns) {
      btn.addEventListener('mouseenter', renderPillsCodex);
      btn.addEventListener('mouseleave', renderPillsCodex);
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.pillCodexMode === 'effect' ? 'effect' : 'appearance';
        if (nextMode === pillCodexMode) return;
        pillCodexMode = nextMode;
        pillAppearanceHoverIndex = -1;
        pillEffectHoverIndex = -1;
        playUiSfx('menu_scroll');
        renderPillsCodex();
      });
    }
    if (pillsPrevBtn) {
      pillsPrevBtn.addEventListener('mouseenter', renderPillsCodex);
      pillsPrevBtn.addEventListener('mouseleave', renderPillsCodex);
      pillsPrevBtn.addEventListener('click', () => stepPillEffectPage(-1));
    }
    if (pillsNextBtn) {
      pillsNextBtn.addEventListener('mouseenter', renderPillsCodex);
      pillsNextBtn.addEventListener('mouseleave', renderPillsCodex);
      pillsNextBtn.addEventListener('click', () => stepPillEffectPage(1));
    }
    if (pillsAppearanceCanvas) {
      const hitTestPillApp = (event) => {
        if (!basementUi || typeof basementUi.getPillAppearanceCellIndexFromPoint !== 'function') return -1;
        const rect = pillsAppearanceCanvas.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return -1;
        return basementUi.getPillAppearanceCellIndexFromPoint(
          event.clientX - rect.left,
          event.clientY - rect.top,
          rect.width,
          rect.height,
          15
        );
      };
      pillsAppearanceCanvas.addEventListener('mousemove', (event) => {
        if (activeTabId !== 'codex' || codexStage !== 'pills' || pillCodexMode !== 'appearance') return;
        const idx = hitTestPillApp(event);
        if (idx !== pillAppearanceHoverIndex) {
          pillAppearanceHoverIndex = idx;
          renderPillsCodex();
        }
      });
      pillsAppearanceCanvas.addEventListener('mouseleave', () => {
        if (pillAppearanceHoverIndex !== -1) {
          pillAppearanceHoverIndex = -1;
          if (activeTabId === 'codex' && codexStage === 'pills' && pillCodexMode === 'appearance') {
            renderPillsCodex();
          }
        }
      });
      pillsAppearanceCanvas.addEventListener('click', (event) => {
        if (activeTabId !== 'codex' || codexStage !== 'pills' || pillCodexMode !== 'appearance') return;
        const idx = hitTestPillApp(event);
        if (idx >= 0) {
          pillAppearanceSelectedIndex = idx;
          playUiSfx('beep');
          renderPillsCodex();
        }
      });
    }
    if (pillsEffectCanvas) {
      const hitTestPillEff = (event) => {
        if (!basementUi || typeof basementUi.getCodexCellIndexFromPoint !== 'function') return -1;
        const rect = pillsEffectCanvas.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return -1;
        const pageInfo = getPillEffectPageData();
        return basementUi.getCodexCellIndexFromPoint(
          event.clientX - rect.left,
          event.clientY - rect.top,
          rect.width,
          rect.height,
          pageInfo.items.length
        );
      };
      pillsEffectCanvas.addEventListener('mousemove', (event) => {
        if (activeTabId !== 'codex' || codexStage !== 'pills' || pillCodexMode !== 'effect') return;
        const idx = hitTestPillEff(event);
        if (idx !== pillEffectHoverIndex) {
          pillEffectHoverIndex = idx;
          renderPillsCodex();
        }
      });
      pillsEffectCanvas.addEventListener('mouseleave', () => {
        if (pillEffectHoverIndex !== -1) {
          pillEffectHoverIndex = -1;
          if (activeTabId === 'codex' && codexStage === 'pills' && pillCodexMode === 'effect') {
            renderPillsCodex();
          }
        }
      });
      pillsEffectCanvas.addEventListener('click', (event) => {
        if (activeTabId !== 'codex' || codexStage !== 'pills' || pillCodexMode !== 'effect') return;
        const idx = hitTestPillEff(event);
        if (idx >= 0) {
          pillEffectSelectedIndex = idx;
          playUiSfx('beep');
          renderPillsCodex();
        }
      });
      pillsEffectCanvas.addEventListener(
        'wheel',
        (event) => {
          if (activeTabId !== 'codex' || codexStage !== 'pills' || pillCodexMode !== 'effect') return;
          event.preventDefault();
          if (event.deltaY > 0) {
            stepPillEffectPage(1);
          } else if (event.deltaY < 0) {
            stepPillEffectPage(-1);
          }
        },
        { passive: false }
      );
    }

    // 6. 动态像素小头像（30 FPS）
    let avatarTick = 0;
    let lastAvatarTime = performance.now();

    function drawAvatarFrame(now) {
      const dtMs = Math.min(50, Math.max(0, now - lastAvatarTime));
      lastAvatarTime = now;

      if (!document.hidden && avatarCtx && avatarCanvas) {
        avatarTick += (dtMs / 1000) * 30;
        const w = avatarCanvas.width;
        const h = avatarCanvas.height;
        avatarCtx.clearRect(0, 0, w, h);
        avatarCtx.imageSmoothingEnabled = false;

        const skinId = state.effectiveSkin || state.skin || 'classic';
        const frame =
          spriteLoader && typeof spriteLoader.sampleSkinFrame === 'function'
            ? spriteLoader.sampleSkinFrame(skinId, 'Idle', avatarTick)
            : null;
        const img =
          spriteLoader && typeof spriteLoader.getSkinImage === 'function'
            ? spriteLoader.getSkinImage(skinId)
            : null;

        if (frame && img) {
          const isFamiliar = frame.width <= 32;
          const baseScale = isFamiliar ? 1.04 : 0.58;
          const bobY = Number.isFinite(frame.centerRelY) ? (frame.centerRelY - -28) * 0.45 : 0;
          avatarCtx.save();
          avatarCtx.imageSmoothingEnabled = false;
          avatarCtx.translate(w / 2, h / 2 + bobY + (isFamiliar ? 0 : 1));
          avatarCtx.scale((frame.xScale / 100) * baseScale, (frame.yScale / 100) * baseScale);
          avatarCtx.drawImage(
            img,
            frame.xCrop,
            frame.yCrop,
            frame.width,
            frame.height,
            -frame.width / 2,
            -frame.height / 2,
            frame.width,
            frame.height
          );
          avatarCtx.restore();
        } else {
          avatarCtx.fillStyle = '#941f24';
          avatarCtx.fillRect(8, 8, 20, 20);
        }
      }

      if (!document.hidden && activeTabId === 'basement' && basementStage === 'treasure') {
        const bobPx = Math.round(Math.sin(now * 0.0038));
        renderTreasureCanvas(bobPx);
      }

      if (
        !document.hidden &&
        restockExplosionStartMs > 0 &&
        activeTabId === 'basement' &&
        basementStage === 'shop' &&
        basementUi &&
        typeof basementUi.drawRestockExplosionFrame === 'function' &&
        restockCanvasEl
      ) {
        const progress = (now - restockExplosionStartMs) / RESTOCK_EXPLOSION_DURATION_MS;
        basementUi.drawRestockExplosionFrame(restockCanvasEl, progress, getBasementImages());
        if (progress >= 1) {
          restockExplosionStartMs = 0;
          if (restockBtn) restockBtn.classList.remove('exploding');
        }
      }

      window.requestAnimationFrame(drawAvatarFrame);
    }

    // 7. 绑定交互与纸张/菜单音效
    function switchTab(tabId) {
      if (tabId === activeTabId) return;
      activeTabId = tabId;
      clearSkinHoverState();
      playUiSfx('book_page_turn');
      for (const btn of tabBtns) {
        const active = btn.dataset.tab === tabId;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      }
      for (const pane of tabPanes) {
        pane.classList.toggle('active', pane.id === `tab-${tabId}`);
      }
      renderTabLabels();
      if (tabId === 'basement') {
        renderBasement();
        if (bridge && typeof bridge.getBasementState === 'function') {
          bridge
            .getBasementState()
            .then((snap) => {
              if (snap && typeof snap === 'object') {
                applyBasementResponseState(snap);
                renderState();
              }
            })
            .catch(() => {});
        }
      } else if (tabId === 'codex') {
        renderCodex();
        if (bridge && typeof bridge.getPocketCatalog === 'function' && !isPocketCatalogReady()) {
          bridge
            .getPocketCatalog()
            .then((cat) => {
              if (cat && cat.ready) {
                pocketCatalog = cat;
                renderCodex();
              }
            })
            .catch(() => {});
        }
      }
    }

    for (const btn of tabBtns) {
      btn.addEventListener('mouseenter', () => {
        if (btn.dataset.tab !== activeTabId) {
          playUiSfx('menu_scroll');
        }
      });
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        clearReleaseNoticeAutoShowTimer();
        if (releaseNoticeCtrl.isVisible()) {
          dismissReleaseNotice({ silent: true });
        }
        if (bridge) bridge.hidePanel();
      });
    }

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (releaseNoticeCtrl.isVisible()) {
          dismissReleaseNotice();
          return;
        }
        if (bridge) bridge.hidePanel();
      } else if (event.key === 'F9') {
        event.preventDefault();
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('hud:toggle', !state.hudVisible);
      }
    });

    if (dailyCheckinBtn) {
      dailyCheckinBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('care:checkin', null);
      });
    }

    for (const btn of skillBtns) {
      btn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('skill:trigger', btn.dataset.skill);
      });
    }

    if (fluteToggleBtn) {
      fluteToggleBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (!bridge) return;
        const collapsing = !state.isSpared;
        bridge.sendCommand(collapsing ? 'flute:collapse' : 'flute:summon', null);
        if (collapsing && typeof bridge.hidePanel === 'function') {
          bridge.hidePanel();
        }
      });
    }

    if (resetPosBtn) {
      resetPosBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('reset-position', null);
      });
    }

    for (const btn of scaleBtns) {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.scale);
        const cur = Number(state.scale) || 2;
        playUiSfx(val < cur ? 'character_select_left' : 'character_select_right');
        if (bridge && Number.isFinite(val)) bridge.sendCommand('scale:set', val);
      });
    }

    if (panelSizeCycleBtn) {
      panelSizeCycleBtn.addEventListener('click', () => {
        const curSize = normalizePanelSizeChoice(state.panelSize || state.panel_size);
        const nextSize = cyclePanelSize(curSize);
        playUiSfx('beep');
        state = Object.assign({}, state, { panelSize: nextSize, panel_size: nextSize });
        renderState();
        panelSizeRepaintCoord.onUserSelectSize(nextSize);
        if (bridge) bridge.sendCommand('panel-size:set', nextSize);
      });
    }

    for (const btn of timerPresetBtns) {
      btn.addEventListener('click', () => {
        playUiSfx('beep');
        if (customTimerErrorEl) customTimerErrorEl.classList.add('hidden');
        if (bridge) bridge.sendCommand('pomodoro:start', btn.dataset.mode);
      });
    }

    function submitCustomTimer() {
      const check = validateMinutes(customMinutesInput ? customMinutesInput.value : '');
      if (!check.valid) {
        if (customTimerErrorEl) {
          paintBmText(bmCustomError, check.error, {
            scale: 0.66,
            color: PANEL_INK.accent,
            jitter: 'subtle',
            seed: 'custom-err',
          });
          customTimerErrorEl.classList.remove('hidden');
        }
        return;
      }
      playUiSfx('beep');
      if (customTimerErrorEl) customTimerErrorEl.classList.add('hidden');
      if (bridge) bridge.sendCommand('pomodoro:start-custom', check.minutes);
    }

    if (startCustomTimerBtn) {
      startCustomTimerBtn.addEventListener('click', submitCustomTimer);
    }

    if (customMinutesInput) {
      customMinutesInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submitCustomTimer();
        }
      });
      customMinutesInput.addEventListener('input', () => {
        if (customTimerErrorEl) customTimerErrorEl.classList.add('hidden');
        updateCustomRewardPreview();
      });
    }

    if (cancelTimerBtn) {
      cancelTimerBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('pomodoro:cancel', null);
      });
    }

    if (muteSwitchBtn) {
      muteSwitchBtn.addEventListener('click', () => {
        const nextMuted = !state.muted;
        if (!nextMuted && uiAudio) {
          uiAudio.setMuted(false);
          playUiSfx('beep');
        }
        if (bridge) bridge.sendCommand('mute:set', nextMuted);
      });
    }

    if (autoStartSwitchBtn) {
      autoStartSwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        const nextAutoStart = !(state.autoStart !== false);
        state.autoStart = nextAutoStart;
        state.startupFluteEnabled = nextAutoStart;
        applyBareToggleUi(autoStartSwitchBtn, bmToggleAutoStart, nextAutoStart, 'autostart');
        if (bridge) {
          if (typeof bridge.setAutoStart === 'function') {
            bridge.setAutoStart(nextAutoStart).catch(() => {});
          } else {
            bridge.sendCommand('autostart:set', nextAutoStart);
          }
        }
      });
    }

    if (hourlyChimeSwitchBtn) {
      hourlyChimeSwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        const nextVal = !(state.hourlyChimeEnabled !== false);
        state.hourlyChimeEnabled = nextVal;
        applyBareToggleUi(hourlyChimeSwitchBtn, bmToggleHourlyChime, nextVal, 'hourly-chime');
        if (bridge) bridge.sendCommand('hourly-chime:set', nextVal);
      });
    }

    if (sedentarySwitchBtn) {
      sedentarySwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        const nextVal = !(state.sedentaryReminderEnabled !== false);
        state.sedentaryReminderEnabled = nextVal;
        applyBareToggleUi(sedentarySwitchBtn, bmToggleSedentary, nextVal, 'sedentary-reminder');
        if (bridge) bridge.sendCommand('sedentary-reminder:set', nextVal);
      });
    }

    // 原版 11 帧 Adjustor1 点击/拖拽/键盘调节 0–10 档
    if (adjustorCanvas) {
      let draggingAdjustor = false;

      const computeLevelFromClientX = (clientX) => {
        const rect = adjustorCanvas.getBoundingClientRect();
        if (!rect || rect.width <= 0) return state.sfxVolume;
        const rel = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        return Math.round(rel * 10);
      };

      const applyVolumeLevel = (nextVol, shouldBeep) => {
        const clamped = Math.min(10, Math.max(0, Math.round(nextVol)));
        const changed = clamped !== state.sfxVolume;
        state.sfxVolume = clamped;
        renderVolumeAdjustor(clamped);
        if (uiAudio) {
          uiAudio.setVolume(clamped);
          if (shouldBeep && !state.muted && clamped > 0) {
            playUiSfx('beep');
          }
        }
        if (changed && bridge) {
          bridge.sendCommand('volume:set', clamped);
        }
      };

      adjustorCanvas.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        draggingAdjustor = true;
        try {
          adjustorCanvas.setPointerCapture(event.pointerId);
        } catch (_err) {
          /* ignore */
        }
        applyVolumeLevel(computeLevelFromClientX(event.clientX), true);
      });

      adjustorCanvas.addEventListener('pointermove', (event) => {
        if (!draggingAdjustor) return;
        const nextVol = computeLevelFromClientX(event.clientX);
        if (nextVol !== state.sfxVolume) {
          applyVolumeLevel(nextVol, false);
        }
      });

      const stopDrag = (event) => {
        if (!draggingAdjustor) return;
        draggingAdjustor = false;
        try {
          if (adjustorCanvas.hasPointerCapture(event.pointerId)) {
            adjustorCanvas.releasePointerCapture(event.pointerId);
          }
        } catch (_err) {
          /* ignore */
        }
        if (!state.muted && state.sfxVolume > 0) {
          playUiSfx('beep');
        }
      };

      adjustorCanvas.addEventListener('pointerup', stopDrag);
      adjustorCanvas.addEventListener('pointercancel', stopDrag);

      adjustorCanvas.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          applyVolumeLevel(state.sfxVolume - 1, true);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          applyVolumeLevel(state.sfxVolume + 1, true);
        } else if (event.key === 'Home') {
          event.preventDefault();
          applyVolumeLevel(0, false);
        } else if (event.key === 'End') {
          event.preventDefault();
          applyVolumeLevel(10, true);
        }
      });
    }

    if (tearsSwitchBtn) {
      tearsSwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('tears:set', !(state.tearsEnabled !== false));
      });
    }

    if (coinDropSwitchBtn) {
      coinDropSwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('coin-drop:set', !(state.coinDropEnabled !== false));
      });
    }

    if (hudSwitchBtn) {
      hudSwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('hud:toggle', !state.hudVisible);
      });
    }

    if (updateActionBtn) {
      updateActionBtn.addEventListener('click', () => {
        if (updateActionBtn.disabled || !bridge) return;
        const upd = state.updateState && typeof state.updateState === 'object' ? state.updateState : {};
        const curStatus = typeof upd.status === 'string' ? upd.status : 'idle';
        if (curStatus === 'checking' || curStatus === 'downloading') return;
        playUiSfx('beep');
        const shouldTriggerAction =
          curStatus === 'available' ||
          curStatus === 'downloaded' ||
          (curStatus === 'error' && Boolean(upd.hasUpdate));
        const promise = shouldTriggerAction
          ? typeof bridge.triggerUpdateAction === 'function'
            ? bridge.triggerUpdateAction()
            : Promise.resolve(null)
          : typeof bridge.checkForUpdates === 'function'
          ? bridge.checkForUpdates()
          : Promise.resolve(null);
        promise
          .then((res) => {
            if (!res || typeof res !== 'object') return;
            const nextUpd = res.state && typeof res.state === 'object' ? res.state : res;
            if (typeof nextUpd.status === 'string') {
              state.updateState = Object.assign({}, state.updateState, nextUpd);
              renderUpdateUi();
            }
          })
          .catch(() => {});
      });
    }

    if (importAssetsBtn) {
      importAssetsBtn.addEventListener('click', () => {
        if (importAssetsBtn.disabled || !bridge || typeof bridge.startAssetImport !== 'function') return;
        const imp = state.importState && typeof state.importState === 'object' ? state.importState : {};
        if (imp.running) return;
        playUiSfx('beep');
        state.importState = Object.assign({}, imp, {
          status: 'detecting',
          running: true,
          message: IMPORT_STAGE_LABELS.detecting,
          error: '',
        });
        renderImportUi();
        bridge
          .startAssetImport()
          .then((res) => {
            if (res && res.state && typeof res.state === 'object') {
              state.importState = Object.assign({}, state.importState, res.state);
              renderImportUi();
            }
          })
          .catch(() => {
            state.importState = Object.assign({}, state.importState, {
              status: 'idle',
              running: false,
              message: '',
            });
            renderImportUi();
          });
      });
    }

    if (safeQuitBtn) {
      safeQuitBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (!bridge) return;
        bridge.hidePanel();
        bridge.sendCommand('quit', null);
      });
    }

    // ======================== Batch 7B-UI: 隐藏彩蛋「糖梅调试台 · Debug Console」交互控制器 ========================
    const debugBridge =
      (bridge && typeof bridge.invokeDebugConsole === 'function' ? bridge : null) ||
      (root.babyPlum && typeof root.babyPlum.invokeDebugConsole === 'function' ? root.babyPlum : null);
    const debugEasterEgg = createDebugConsoleEasterEggController();
    const pillEffectsHelper = ns.pillEffects || null;
    let debugUnlockHintTimer = null;
    let debugCatalogLoaded = false;
    let debugCardsCatalog = [];
    let debugPillsCatalog = [];
    let debugIntervalMs = 5000;
    let debugPillHorseEnabled = false;
    let debugStatusText = '待命 · 彩蛋指令直接作用于当前存档';

    function setDebugStatusText(text, isWarn = false) {
      const clean =
        typeof text === 'string' && text.trim().length > 0 ? text.trim() : '待命 · 彩蛋指令直接作用于当前存档';
      debugStatusText = clean;
      if (debugStatusBarEl) {
        debugStatusBarEl.dataset.statusText = clean;
        debugStatusBarEl.title = clean;
      }
      if (bmDebugStatus) {
        paintBmText(bmDebugStatus, clean, {
          scale: 0.54,
          color: isWarn ? DEBUG_INK.accent : DEBUG_INK.secondary,
          jitter: 'subtle',
          seed: `dbg-status:${clean}`,
          padY: 1,
        });
      }
    }

    function renderDebugIntervalUi() {
      const sec = Math.round(debugIntervalMs / 1000);
      if (debugIntervalBtn) {
        debugIntervalBtn.dataset.intervalMs = String(debugIntervalMs);
        debugIntervalBtn.setAttribute('aria-label', `巡演间隔 ${sec}秒（点击切换）`);
      }
      if (bmDebugInterval) {
        paintBmText(bmDebugInterval, `${sec}s`, {
          scale: 0.62,
          color: DEBUG_INK.primary,
          jitter: 'handwritten',
          seed: `dbg-interval:${sec}`,
          padY: 1,
        });
      }
    }

    function renderDebugHorseToggleUi() {
      const on = Boolean(debugPillHorseEnabled);
      if (debugPillHorseBtn) {
        debugPillHorseBtn.classList.toggle('on', on);
        debugPillHorseBtn.setAttribute('aria-checked', String(on));
      }
      if (bmToggleDebugPillHorse) {
        paintBmText(bmToggleDebugPillHorse, on ? '开' : '关', {
          scale: 0.64,
          color: on ? DEBUG_INK.primary : DEBUG_INK.mutedOff,
          jitter: 'handwritten',
          seed: `dbg-horse:${on ? 'on' : 'off'}`,
          padY: 1,
        });
      }
    }

    function renderDebugCardPreview() {
      const resolved = resolveDebugCardInput(debugCardInput ? debugCardInput.value : '1', debugCardsCatalog);
      if (debugCardPreviewEl) {
        debugCardPreviewEl.dataset.previewText = resolved.displayText;
        debugCardPreviewEl.title = resolved.displayText;
      }
      if (bmDebugCardPreview) {
        paintBmText(bmDebugCardPreview, resolved.displayText, {
          scale: 0.6,
          color: resolved.valid ? DEBUG_INK.preview : DEBUG_INK.accent,
          jitter: 'subtle',
          seed: `dbg-card:${resolved.displayText}`,
          padY: 1,
        });
      }
      return resolved;
    }

    function renderDebugPillPreview() {
      const fallbackFn =
        pillEffectsHelper && typeof pillEffectsHelper.getPillDisplayName === 'function'
          ? (id) => pillEffectsHelper.getPillDisplayName(id)
          : null;
      const resolved = resolveDebugPillInput(
        debugPillInput ? debugPillInput.value : '0',
        debugPillsCatalog,
        fallbackFn
      );
      if (debugPillPreviewEl) {
        debugPillPreviewEl.dataset.previewText = resolved.displayText;
        debugPillPreviewEl.title = resolved.displayText;
      }
      if (bmDebugPillPreview) {
        paintBmText(bmDebugPillPreview, resolved.displayText, {
          scale: 0.58,
          color: resolved.valid ? DEBUG_INK.preview : DEBUG_INK.accent,
          jitter: 'subtle',
          seed: `dbg-pill:${resolved.displayText}`,
          padY: 1,
        });
      }
      return resolved;
    }

    function renderDebugConsoleDynamicUi() {
      paintDebugStaticBmLabels();
      renderDebugIntervalUi();
      renderDebugHorseToggleUi();
      renderDebugCardPreview();
      renderDebugPillPreview();
      setDebugStatusText(debugStatusText);
    }

    function clearDebugUnlockHint() {
      if (debugUnlockHintTimer) {
        window.clearTimeout(debugUnlockHintTimer);
        debugUnlockHintTimer = null;
      }
      if (bmDebugUnlockHint) {
        clearBmCanvas(bmDebugUnlockHint);
      }
      if (debugUnlockHintEl) {
        debugUnlockHintEl.classList.add('hidden');
      }
    }

    function populateDebugCatalogLists(cards, pills) {
      if (Array.isArray(cards) && cards.length > 0) {
        debugCardsCatalog = cards.slice();
      }
      if (Array.isArray(pills) && pills.length > 0) {
        debugPillsCatalog = pills.slice();
      }
      renderDebugCardPreview();
      renderDebugPillPreview();
    }

    async function ensureDebugConsoleCatalogLoaded() {
      if (!debugBridge || typeof debugBridge.invokeDebugConsole !== 'function') return;
      if (debugCatalogLoaded) return;
      try {
        const res = await debugBridge.invokeDebugConsole({ action: 'get_catalog' });
        if (res && res.ok) {
          populateDebugCatalogLists(res.cards, res.pills);
          debugCatalogLoaded = true;
          if (res.status && res.status.progressText) {
            setDebugStatusText(res.status.progressText);
          }
        }
      } catch (_err) {
        /* 保持安全静默 */
      }
    }

    function showDebugConsoleDrawer() {
      if (!debugDrawerEl) return;
      if (panelShellEl) panelShellEl.classList.add('debug-open');
      debugDrawerEl.classList.remove('hidden');
      debugDrawerEl.setAttribute('aria-hidden', 'false');
      renderDebugConsoleDynamicUi();
      ensureDebugConsoleCatalogLoaded();
    }

    function collapseAndLockDebugConsole() {
      debugEasterEgg.lock();
      clearDebugUnlockHint();
      if (panelShellEl) panelShellEl.classList.remove('debug-open');
      if (debugDrawerEl) {
        debugDrawerEl.classList.add('hidden');
        debugDrawerEl.setAttribute('aria-hidden', 'true');
      }
    }

    async function invokeDebugAction(payload, fallbackOkText = '') {
      playUiSfx('beep');
      if (!debugBridge || typeof debugBridge.invokeDebugConsole !== 'function') return null;
      try {
        const res = await debugBridge.invokeDebugConsole(payload);
        if (!res || !res.ok) {
          const reason = res && res.reason ? res.reason : 'failed';
          setDebugStatusText(`指令未执行：${reason}`, true);
          return res;
        }
        if (fallbackOkText) {
          setDebugStatusText(fallbackOkText);
        }
        return res;
      } catch (_err) {
        setDebugStatusText('指令调用异常', true);
        return null;
      }
    }

    function readDebugIntervalMs() {
      return Number.isSafeInteger(debugIntervalMs) && debugIntervalMs >= 1000 && debugIntervalMs <= 30000
        ? debugIntervalMs
        : 5000;
    }

    function readDebugStartNumber(maxVal) {
      const raw = debugStartInput ? Number(debugStartInput.value) : 0;
      if (!Number.isFinite(raw)) return 0;
      return Math.min(maxVal, Math.max(0, Math.floor(raw)));
    }

    renderDebugConsoleDynamicUi();

    if (versionEasterBtn) {
      versionEasterBtn.addEventListener('click', () => {
        const step = debugEasterEgg.click(Date.now());
        if (step.justUnlocked) {
          clearDebugUnlockHint();
          playUiSfx('paper_in');
          showDebugConsoleDrawer();
          return;
        }
        if (step.hintText && debugUnlockHintEl) {
          playUiSfx('beep');
          if (bmDebugUnlockHint) {
            paintBmText(bmDebugUnlockHint, step.hintText, {
              scale: 0.48,
              color: PANEL_INK.accent,
              jitter: 'subtle',
              seed: `dbg-hint:${step.hintText}`,
              padY: 1,
            });
          } else {
            debugUnlockHintEl.textContent = step.hintText;
          }
          debugUnlockHintEl.classList.remove('hidden');
          if (debugUnlockHintTimer) window.clearTimeout(debugUnlockHintTimer);
          debugUnlockHintTimer = window.setTimeout(() => {
            clearDebugUnlockHint();
          }, DEBUG_EASTER_EGG_WINDOW_MS + 80);
        }
      });
    }

    if (debugCollapseBtn) {
      debugCollapseBtn.addEventListener('click', () => {
        playUiSfx('paper_out');
        collapseAndLockDebugConsole();
      });
    }

    if (debugIntervalBtn) {
      debugIntervalBtn.addEventListener('click', () => {
        playUiSfx('beep');
        debugIntervalMs = cycleDebugShowcaseInterval(debugIntervalMs);
        renderDebugIntervalUi();
      });
    }

    if (debugCardInput) {
      debugCardInput.addEventListener('input', renderDebugCardPreview);
      debugCardInput.addEventListener('change', renderDebugCardPreview);
    }

    if (debugPillInput) {
      debugPillInput.addEventListener('input', renderDebugPillPreview);
      debugPillInput.addEventListener('change', renderDebugPillPreview);
    }

    if (debugPillHorseBtn) {
      debugPillHorseBtn.addEventListener('click', () => {
        playUiSfx('beep');
        debugPillHorseEnabled = !debugPillHorseEnabled;
        renderDebugHorseToggleUi();
      });
    }

    if (debugPillHorseCell && debugPillHorseBtn) {
      debugPillHorseCell.addEventListener('click', (event) => {
        if (event.target === debugPillHorseBtn || debugPillHorseBtn.contains(event.target)) return;
        debugPillHorseBtn.click();
      });
    }

    if (debugCardShowcaseBtn) {
      debugCardShowcaseBtn.addEventListener('click', () => {
        const intervalMs = readDebugIntervalMs();
        const startIndex = readDebugStartNumber(43);
        invokeDebugAction({ action: 'card_showcase', intervalMs, startIndex });
      });
    }

    if (debugPillShowcaseBtn) {
      debugPillShowcaseBtn.addEventListener('click', () => {
        const intervalMs = readDebugIntervalMs();
        const start = readDebugStartNumber(49);
        invokeDebugAction({ action: 'pill_showcase', intervalMs, start, horse: 0 });
      });
    }

    if (debugHorseShowcaseBtn) {
      debugHorseShowcaseBtn.addEventListener('click', () => {
        const intervalMs = readDebugIntervalMs();
        const start = readDebugStartNumber(49);
        invokeDebugAction({ action: 'pill_showcase', intervalMs, start, horse: 1 });
      });
    }

    if (debugShowcaseStopBtn) {
      debugShowcaseStopBtn.addEventListener('click', () => {
        invokeDebugAction({ action: 'showcase_stop' }, '已停止并清场');
      });
    }

    if (debugCardDirectBtn) {
      debugCardDirectBtn.addEventListener('click', () => {
        const resolved = renderDebugCardPreview();
        if (!resolved.valid) {
          playUiSfx('beep');
          setDebugStatusText(resolved.error || '卡牌编号无效（1~44 或 56~77）', true);
          return;
        }
        invokeDebugAction({ action: 'card_direct', cardId: resolved.cardId }, `发动卡牌：${resolved.displayText}`);
      });
    }

    if (debugCardDropBtn) {
      debugCardDropBtn.addEventListener('click', () => {
        const resolved = renderDebugCardPreview();
        if (!resolved.valid) {
          playUiSfx('beep');
          setDebugStatusText(resolved.error || '卡牌编号无效（1~44 或 56~77）', true);
          return;
        }
        invokeDebugAction({ action: 'card_drop', cardId: resolved.cardId }, `掉落卡牌：${resolved.displayText}`);
      });
    }

    if (debugPillDirectBtn) {
      debugPillDirectBtn.addEventListener('click', () => {
        const resolved = renderDebugPillPreview();
        if (!resolved.valid) {
          playUiSfx('beep');
          setDebugStatusText(resolved.error || '药丸编号无效（0~49）', true);
          return;
        }
        const horse = debugPillHorseEnabled ? 1 : 0;
        invokeDebugAction(
          { action: 'pill_direct', pillId: resolved.pillId, horse },
          `发动${horse ? '大药丸' : '药丸'}：${resolved.displayText}`
        );
      });
    }

    if (debugPillDropBtn) {
      debugPillDropBtn.addEventListener('click', () => {
        const resolved = renderDebugPillPreview();
        if (!resolved.valid) {
          playUiSfx('beep');
          setDebugStatusText(resolved.error || '药丸编号无效（0~49）', true);
          return;
        }
        const horse = debugPillHorseEnabled ? 1 : 0;
        invokeDebugAction(
          { action: 'pill_drop', pillId: resolved.pillId, horse },
          `掉落${horse ? '大药丸' : '药丸'}：${resolved.displayText}`
        );
      });
    }

    for (let i = 0; i < debugSpawnBtns.length; i += 1) {
      const btn = debugSpawnBtns[i];
      btn.addEventListener('click', () => {
        const action = btn.dataset.debugAction || '';
        const kind = btn.dataset.debugKind || '';
        const label = btn.dataset.debugLabel || btn.getAttribute('aria-label') || action;
        const payload = kind ? { action, kind } : { action };
        invokeDebugAction(payload, `已刷出：${label}`);
      });
    }

    if (debugGrantCoinsBtn) {
      debugGrantCoinsBtn.addEventListener('click', () => {
        invokeDebugAction({ action: 'grant_coins', amount: 50 }, '补给：+50 金币（已按上限夹紧）');
      });
    }

    if (debugGrantKeysBtn) {
      debugGrantKeysBtn.addEventListener('click', () => {
        invokeDebugAction({ action: 'grant_keys', amount: 10 }, '补给：+10 钥匙（已按上限夹紧）');
      });
    }

    if (debugStatsFullBtn) {
      debugStatsFullBtn.addEventListener('click', () => {
        invokeDebugAction({ action: 'set_stats_preset', preset: 'full' }, '状态预设：三项已拉满 (100)');
      });
    }

    if (debugStatsLowBtn) {
      debugStatsLowBtn.addEventListener('click', () => {
        invokeDebugAction({ action: 'set_stats_preset', preset: 'low' }, '状态预设：三项已设为低状态 (20)');
      });
    }

    if (debugBridge && typeof debugBridge.onDebugConsoleStatus === 'function') {
      debugBridge.onDebugConsoleStatus((statusObj) => {
        if (!statusObj || typeof statusObj !== 'object') return;
        if (typeof statusObj.progressText === 'string' && statusObj.progressText.trim().length > 0) {
          // Batch 3-补：渲染进程业务拦截回推（reason === 'dev_blocked'）以醒目警示色显示，杜绝无声失效
          setDebugStatusText(statusObj.progressText, statusObj.reason === 'dev_blocked');
        }
      });
    }

    function invalidateBmCacheAndRepaint() {
      bmCache = new WeakMap();
      lastRenderedDpr = getCurrentPanelDpr();
      if (typeof panelSizeRepaintCoord !== 'undefined' && panelSizeRepaintCoord) {
        panelSizeRepaintCoord.markDprPainted(lastRenderedDpr);
      }
      paintStaticBmLabels();
      renderTabLabels();
      renderState();
      if (typeof renderDebugConsoleDynamicUi === 'function') {
        renderDebugConsoleDynamicUi();
      }
    }

    const panelSizeRepaintCoord = createPanelSizeRepaintCoordinator({
      initialSize: state.panelSize || state.panel_size || 'small',
      getDpr: getCurrentPanelDpr,
      onInvalidate: () => invalidateBmCacheAndRepaint(),
      onRenderOnly: () => renderState(),
      recheckDelayMs: PANEL_SIZE_REPAINT_RECHECK_MS,
    });

    function checkDprChangeAndRepaint() {
      panelSizeRepaintCoord.checkDprAndRepaint(false);
    }

    window.addEventListener('resize', () => {
      checkDprChangeAndRepaint();
    });

    if (bridge && typeof bridge.onStateUpdate === 'function') {
      bridge.onStateUpdate((nextState) => {
        if (nextState && typeof nextState === 'object') {
          const prevPanelSize = state.panelSize || state.panel_size || 'small';
          state = Object.assign({}, state, nextState);
          const nextPanelSize = state.panelSize || state.panel_size || 'small';
          panelSizeRepaintCoord.onStateUpdate(nextPanelSize, prevPanelSize);
        }
      });
      // 防启动竞态：若用户在 initPanel 异步加载素材期间就已首次点开面板，补拉一次最新状态确保首开公告绝不漏弹
      if (
        typeof bridge.getState === 'function' &&
        !releaseNoticeCtrl.isVisible() &&
        state &&
        state.releaseNotice &&
        state.releaseNotice.shouldAutoShow &&
        !state.releaseNotice.panelOpened
      ) {
        bridge
          .getState()
          .then((latest) => {
            if (latest && typeof latest === 'object') {
              state = Object.assign({}, state, latest);
              renderState();
            }
          })
          .catch(() => {});
      }
    }

    if (bridge && typeof bridge.onAssetsReloaded === 'function') {
      bridge.onAssetsReloaded(() => {
        if (typeof bridge.getAssetBundle !== 'function') return;
        bridge
          .getAssetBundle()
          .then(async (nextBundle) => {
            if (!nextBundle || typeof nextBundle !== 'object') return;
            injectRawBackgroundCssVars(nextBundle);
            if (uiAudio && nextBundle.sfx) {
              await uiAudio.preloadFromBundle(nextBundle.sfx);
            }
            if (spriteLoader) {
              await spriteLoader.loadFromBundle(nextBundle);
              if (spriteLoader.images) {
                injectIsaacUiSprites(spriteLoader.images);
                uiHeartsImg = spriteLoader.images.uiHearts || null;
                hudPickupsImg = spriteLoader.images.hudPickups || null;
                uiOptionsMenuImg = spriteLoader.images.uiOptionsMenu || null;
                drawPickupCoinIcon(pickupCoinCanvas, hudPickupsImg);
                drawPickupKeyIcon(pickupKeyCanvas, hudPickupsImg);
                drawPickupCoinIcon(checkinCoinIconCanvas, hudPickupsImg);
                drawPickupKeyIcon(checkinKeyIconCanvas, hudPickupsImg);
              }
            }
            if (bmfont && typeof bmfont.getStatus === 'function') {
              const st = bmfont.getStatus();
              if (!st || !st.ready) {
                await bmfont.load().catch(() => null);
              }
            }
            if (bridge && typeof bridge.getPocketCatalog === 'function') {
              const refreshedPocket = await bridge.getPocketCatalog().catch(() => null);
              pocketCatalog = refreshedPocket && refreshedPocket.ready ? refreshedPocket : null;
            }
            renderState();
            paintStaticBmLabels();
            renderDebugConsoleDynamicUi();
          })
          .catch(() => {});
      });
    }

    // 暴露轻量只读状态查询（便于端到端核验 BMFont 加载状态、Tab 切换、地下室三段式与单图集图鉴界面）
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.panelInspect = {
      getBmFontStatus: () => (bmfont ? bmfont.getStatus() : null),
      getActiveTab: () => activeTabId,
      getReleaseNoticeState: () =>
        Object.assign({}, releaseNoticeCtrl.getState(), {
          domVisible: Boolean(
            releaseNoticeOverlayEl &&
              !releaseNoticeOverlayEl.classList.contains('hidden') &&
              !releaseNoticeOverlayEl.classList.contains('is-leaving')
          ),
          autoShowPending: releaseNoticeAutoShowTimer !== null,
          autoShowDelayMs: RELEASE_NOTICE_AUTO_SHOW_DELAY_MS,
        }),
      openReleaseNoticeManual,
      dismissReleaseNotice,
      getDebugConsoleState: () => ({
        unlocked: debugEasterEgg.isUnlocked(),
        visible: Boolean(debugDrawerEl && !debugDrawerEl.classList.contains('hidden')),
        statusText: debugStatusText,
        cardCount: debugCardsCatalog.length,
        pillCount: debugPillsCatalog.length,
        intervalMs: debugIntervalMs,
        pillHorse: debugPillHorseEnabled,
        cardPreview: debugCardPreviewEl ? debugCardPreviewEl.dataset.previewText || '' : '',
        pillPreview: debugPillPreviewEl ? debugPillPreviewEl.dataset.previewText || '' : '',
      }),
      switchTab,
      getSettingsState: () => ({
        muted: Boolean(state.muted),
        sfxVolume: state.sfxVolume,
        panelSize: state.panelSize || state.panel_size || 'small',
        dpr: getCurrentPanelDpr(),
        tearsEnabled: state.tearsEnabled !== false,
        coinDropEnabled: state.coinDropEnabled !== false,
        autoStart: state.autoStart !== false,
        startupFluteEnabled: state.startupFluteEnabled !== false,
        hourlyChimeEnabled: state.hourlyChimeEnabled !== false,
        sedentaryReminderEnabled: state.sedentaryReminderEnabled !== false,
        hudVisible: Boolean(state.hudVisible),
      }),
      setAutoStart: (enabled) =>
        bridge && typeof bridge.setAutoStart === 'function'
          ? bridge.setAutoStart(Boolean(enabled))
          : Promise.resolve(null),
      getUpdateState: () => Object.assign({}, state.updateState),
      getUpdateUi: () => ({
        dotVisible: settingsUpdateDotEl ? !settingsUpdateDotEl.classList.contains('hidden') : false,
        buttonText: lastUpdateBtnText,
        buttonDisabled: updateActionBtn ? Boolean(updateActionBtn.disabled) : false,
      }),
      getImportState: () => Object.assign({}, state.importState),
      getImportUi: () => ({
        dotVisible: importAssetsDotEl ? !importAssetsDotEl.classList.contains('hidden') : false,
        buttonText: lastImportBtnText,
        buttonDisabled: importAssetsBtn ? Boolean(importAssetsBtn.disabled) : false,
      }),
      checkForUpdates: () =>
        bridge && typeof bridge.checkForUpdates === 'function' ? bridge.checkForUpdates() : Promise.resolve(null),
      triggerUpdateAction: () =>
        bridge && typeof bridge.triggerUpdateAction === 'function' ? bridge.triggerUpdateAction() : Promise.resolve(null),
      getBasementStage: () => basementStage,
      getBasementDoorRoom: () => basementDoorRoom,
      getCodexStage: () => codexStage,
      setCodexStage: (stage) => {
        setCodexStage(stage);
        return codexStage;
      },
      getCodexHubState: () => ({
        stage: codexStage,
        pocketCatalogReady: isPocketCatalogReady(),
        pocketCodex: getPocketCodexState(),
        icons: Object.assign({}, codexHubIconMeta),
        cardsDisabled: Boolean(codexHubEntryBtns.cards && codexHubEntryBtns.cards.classList.contains('codex-entry-disabled')),
        pillsDisabled: Boolean(codexHubEntryBtns.pills && codexHubEntryBtns.pills.classList.contains('codex-entry-disabled')),
      }),
      getCardCodexState: () => ({
        mode: cardCodexMode,
        reverseUnlocked: isReverseCardCodexUnlocked(),
        uprightCollected: getPocketCodexState().collected_tarot_ids.length,
        reverseCollected: getPocketCodexState().collected_reverse_tarot_ids.length,
        detailTitle: cardCodexDetailTexts.title,
        detailDesc1: cardCodexDetailTexts.desc1,
        detailDesc2: cardCodexDetailTexts.desc2,
      }),
      setCardCodexMode: (mode) => {
        cardCodexMode = mode === 'reverse' ? 'reverse' : 'upright';
        cardCodexHoverIndex = -1;
        cardCodexSelectedIndex = -1;
        renderCardsCodex();
        return cardCodexMode;
      },
      getPillCodexState: () => ({
        mode: pillCodexMode,
        appearanceCollected: getPocketCodexState().collected_pill_color_ids.length,
        effectCollected: getPocketCodexState().collected_pill_effect_ids.length,
        effectPage: pillEffectPage,
        effectTotalPages: pillEffectTotalPages,
        detailTitle: pillCodexDetailTexts.title,
        detailDesc1: pillCodexDetailTexts.desc1,
        detailDesc2: pillCodexDetailTexts.desc2,
      }),
      setPillCodexMode: (mode) => {
        pillCodexMode = mode === 'effect' ? 'effect' : 'appearance';
        pillAppearanceHoverIndex = -1;
        pillEffectHoverIndex = -1;
        renderPillsCodex();
        return pillCodexMode;
      },
      setPillEffectPage: (p) => {
        pillEffectPage = Math.min(pillEffectTotalPages, Math.max(1, Number(p) || 1));
        pillEffectHoverIndex = -1;
        pillEffectSelectedIndex = -1;
        renderPillsCodex();
        return pillEffectPage;
      },
      getCodexState: () => ({
        status: codexFilterStatus,
        quality: getCodexCurrentQuality(),
        page: codexPage,
        totalPages: codexTotalPages,
        filteredCount: codexFilteredItems.length,
        pageItemCount: codexPageItems.length,
        stats: Object.assign({}, codexStats),
        selectedItemId:
          codexFilterStatus === 'compatible'
            ? codexCompatSelectedId
            : codexSelectedItem
            ? codexSelectedItem.id
            : null,
        selectedCollected:
          codexFilterStatus === 'compatible'
            ? (() => {
                const entry = codexCompatEntries.find((e) => e && e.id === codexCompatSelectedId);
                return entry ? Boolean(entry.collected) : null;
              })()
            : codexSelectedItem
            ? Boolean(codexSelectedItem.collected)
            : null,
        disabledInteractiveIds: getCurrentDisabledInteractiveIds().slice(),
        compatItems: codexCompatEntries.map((e) => ({
          id: e.id,
          collected: Boolean(e.collected),
          enabled: Boolean(e.enabled),
          switchState: e.switchState,
        })),
        detailTitle: codexDetailTexts.title,
        detailDesc1: codexDetailTexts.desc1,
        detailDesc2: codexDetailTexts.desc2,
      }),
    };

    function tickBasementCooldowns() {
      if (activeTabId !== 'basement') return;
      const b = getBasementData();
      if (basementStage === 'entry') {
        renderBasementEntryCountdowns(b);
      } else if (basementStage === 'door' && basementDoorRoom === 'treasure') {
        const cdMs = getLiveTreasureCooldownMs(b);
        if (cdMs > 0) {
          if (doorFeedback && doorFeedback.text && doorFeedback.text.startsWith('冷却 ')) {
            doorFeedback.text = formatTreasureCooldownText(cdMs);
          }
          if (bmDoorFeedback) {
            const text = formatTreasureCooldownText(cdMs);
            paintBmText(bmDoorFeedback, text, {
              scale: 0.62,
              color: doorFeedback && doorFeedback.isError ? PANEL_INK.accent : PANEL_INK.secondary,
              jitter: 'subtle',
              seed: `door-cd:${text}`,
            });
          }
        } else if (bmDoorFeedback && (!doorFeedback || !doorFeedback.text || doorFeedback.text.startsWith('冷却 '))) {
          doorFeedback = { text: '', isError: false };
          clearBmCanvas(bmDoorFeedback);
        }
      }
    }

    window.setInterval(() => {
      renderTimerDisplay();
      tickBasementCooldowns();
    }, 250);
    updateCustomRewardPreview();
    renderState();
    window.requestAnimationFrame(drawAvatarFrame);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      resolveUpdateActionUi,
      resolveImportActionUi,
      createDebugConsoleEasterEggController,
      createReleaseNoticeController,
      createPanelSizeRepaintCoordinator,
      cyclePanelSize,
      PANEL_SIZE_CYCLE_ORDER,
      PANEL_SIZE_LABELS,
      RELEASE_NOTICE_VERSION,
      RELEASE_NOTICE_AUTO_SHOW_DELAY_MS,
      RELEASE_NOTICE_HIDE_ANIM_MS,
      PANEL_SIZE_REPAINT_RECHECK_MS,
      resolveDebugCardInput,
      resolveDebugPillInput,
      cycleDebugShowcaseInterval,
      DEBUG_SHOWCASE_INTERVAL_CHOICES,
      DEBUG_EASTER_EGG_THRESHOLD,
      DEBUG_EASTER_EGG_HINT_START,
      DEBUG_EASTER_EGG_WINDOW_MS,
    };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initPanel);
    } else {
      initPanel();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
