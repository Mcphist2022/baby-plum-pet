/**
 * 糖梅宝宝桌宠 · 调试透视 HUD（M1 基础诊断 + M2 手势事件滚动日志）
 *
 * 单一职责：
 *   - 订阅 event_bus 的 hud:toggle 切换显隐；
 *   - 订阅 6 个手势冻结事件（pet:single_click / pet:triple_click / pet:long_press /
 *     pet:drag_start / pet:drag_end / pet:flick），滚动记录最近 6 条触发日志及关键参数；
 *   - 在画布最上层只读绘制碰撞边界圈、状态名、穿透状态、鼠标坐标、锚点坐标、FPS、DPI 与手势日志。
 *
 * 禁止：
 *   - 不修改游戏状态、不触发招式、不参与命中判定、不读写配置、不修改传入的帧快照。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.DebugHud = api.DebugHud;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PANEL_X = 16;
  const PANEL_Y = 16;
  const PANEL_WIDTH = 388;
  const LINE_HEIGHT = 18;
  const PANEL_PADDING_X = 12;
  const PANEL_PADDING_Y = 10;

  const COLOR_THROUGH = '#4ade80';
  const COLOR_CAPTURE = '#fb7185';
  const COLOR_ANCHOR = '#38bdf8';
  const COLOR_MOUSE = '#facc15';

  const STATE_COLORS = Object.freeze({
    IDLE: '#e2e8f0',
    DRAGGING: '#60a5fa',
    SLAM: '#fb7185',
    SPIN: '#c084fc',
    BOUNCE: '#fbbf24',
    LEAVING: '#f472b6',
    SPARED: '#f472b6',
    SUMMONING: '#34d399',
    DEFEATED: '#ef4444',
    HIDDEN: '#94a3b8',
  });

  const LOG_COLORS = Object.freeze({
    'pet:single_click': '#fda4af',
    'pet:double_click': '#f5d0a9',
    'pet:triple_click': '#d8b4fe',
    'pet:long_press': '#fcd34d',
    'pet:drag_start': '#93c5fd',
    'pet:drag_end': '#60a5fa',
    'pet:flick': '#38bdf8',
    'egg:defeat': '#f87171',
    'pomodoro:finish': '#34d399',
    'coin:collect': '#fde047',
  });

  function formatCoord(point) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return '(--, --)';
    }
    return `(${Math.round(point.x)}, ${Math.round(point.y)})`;
  }

  function formatTimestamp(ts) {
    if (!Number.isFinite(ts)) return '[--.--s]';
    const sec = Math.max(0, ts / 1000);
    return `[${sec.toFixed(2)}s]`;
  }

  function formatGestureLog(eventName, payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const prefix = formatTimestamp(p.timestamp);

    switch (eventName) {
      case 'pet:single_click':
        return `${prefix} SINGLE_CLICK ${formatCoord(p)}`;
      case 'pet:double_click':
        return `${prefix} DOUBLE_CLICK ${formatCoord(p)}`;
      case 'pet:triple_click': {
        const count = Number.isFinite(p.clickCount) ? p.clickCount : 3;
        return `${prefix} TRIPLE_CLICK x${count} ${formatCoord(p)}`;
      }
      case 'pet:long_press': {
        const ms = Number.isFinite(p.durationMs) ? `${Math.round(p.durationMs)}ms` : '500ms';
        return `${prefix} LONG_PRESS ${ms} ${formatCoord(p)}`;
      }
      case 'pet:drag_start':
        return `${prefix} DRAG_START ${formatCoord(p)}`;
      case 'pet:drag_end':
        return `${prefix} DRAG_END ${formatCoord(p)}`;
      case 'pet:flick': {
        const speed = Number.isFinite(p.speed) ? Math.round(p.speed) : 0;
        const vx = Number.isFinite(p.vx) ? Math.round(p.vx) : 0;
        const vy = Number.isFinite(p.vy) ? Math.round(p.vy) : 0;
        return `${prefix} FLICK speed=${speed}px/s (${vx}, ${vy})`;
      }
      case 'egg:defeat':
        return `${prefix} EGG_DEFEAT x${p.count || 20} ${formatCoord(p)}`;
      case 'pomodoro:finish':
        return `${prefix} TIMER_FINISH (${p.mode || 'done'})`;
      case 'coin:collect':
        return `${prefix} COIN_COLLECT +${p.value || 1}c (${p.kind || 'penny'})`;
      default:
        return `${prefix} ${eventName}`;
    }
  }

  function drawCrosshair(ctx, x, y, size, color) {
    const px = Math.round(x) + 0.5;
    const py = Math.round(y) + 0.5;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px - size, py);
    ctx.lineTo(px + size, py);
    ctx.moveTo(px, py - size);
    ctx.lineTo(px, py + size);
    ctx.stroke();
  }

  class DebugHud {
    /**
     * @param {{ eventBus?: { on: Function }, initialVisible?: boolean, maxLogs?: number }} [options]
     */
    constructor(options = {}) {
      const { eventBus = null, initialVisible = false, maxLogs = 6 } = options;

      this._visible = Boolean(initialVisible);
      this._maxLogs = Number.isFinite(maxLogs) && maxLogs > 0 ? Math.floor(maxLogs) : 6;
      /** @type {Array<{ text: string, color: string }>} */
      this._logs = [];
      /** @type {Array<() => void>} */
      this._unsubscribers = [];

      if (eventBus && typeof eventBus.on === 'function') {
        this._unsubscribers.push(
          eventBus.on('hud:toggle', (payload) => {
            if (payload && typeof payload.visible === 'boolean') {
              this._visible = payload.visible;
            } else {
              this._visible = !this._visible;
            }
          })
        );

        const gestureEvents = [
          'pet:single_click',
          'pet:double_click',
          'pet:triple_click',
          'pet:long_press',
          'pet:drag_start',
          'pet:drag_end',
          'pet:flick',
          'egg:defeat',
          'pomodoro:finish',
          'coin:collect',
        ];
        for (const eventName of gestureEvents) {
          this._unsubscribers.push(
            eventBus.on(eventName, (payload) => {
              this.pushLog(formatGestureLog(eventName, payload), LOG_COLORS[eventName] || '#cbd5e1');
            })
          );
        }
      }
    }

    isVisible() {
      return this._visible;
    }

    setVisible(visible) {
      this._visible = Boolean(visible);
      return this._visible;
    }

    toggle() {
      this._visible = !this._visible;
      return this._visible;
    }

    /**
     * 写入一条手势日志（保留最近 maxLogs 条）。
     * @param {string} line
     * @param {string} [color='#cbd5e1']
     */
    pushLog(line, color = '#cbd5e1') {
      if (typeof line !== 'string' || line.length === 0) return;
      this._logs.push({ text: line, color: typeof color === 'string' ? color : '#cbd5e1' });
      if (this._logs.length > this._maxLogs) {
        this._logs.splice(0, this._logs.length - this._maxLogs);
      }
    }

    /**
     * 返回纯文本日志列表（只读副本）。
     * @returns {string[]}
     */
    getLogs() {
      return this._logs.map((entry) => entry.text);
    }

    destroy() {
      for (const unsub of this._unsubscribers) {
        try {
          unsub();
        } catch (_error) {
          /* 忽略清理异常 */
        }
      }
      this._unsubscribers = [];
    }

    /**
     * 只读绘制碰撞圈与左上角半透明黑色调试面板（含最近 6 条手势事件日志）。
     * @param {CanvasRenderingContext2D} ctx
     * @param {object} snapshot
     */
    render(ctx, snapshot) {
      if (!this._visible || !ctx || !snapshot || typeof snapshot !== 'object') return;

      const pet = snapshot.pet || null;
      const anchor = snapshot.anchor || null;
      const mouse = snapshot.mouse || null;
      const mode = snapshot.passThroughMode === 'CAPTURE' ? 'CAPTURE' : 'THROUGH';
      const isCapture = mode === 'CAPTURE';
      const modeColor = isCapture ? COLOR_CAPTURE : COLOR_THROUGH;
      const stateName = typeof snapshot.state === 'string' && snapshot.state.length > 0 ? snapshot.state : 'IDLE';
      const fps = Number.isFinite(snapshot.fps) ? snapshot.fps : 0;
      const dpr = Number.isFinite(snapshot.dpr) && snapshot.dpr > 0 ? snapshot.dpr : 1;

      // 1. 绘制碰撞边界圈（溜溜笛收起态时绘制在右下角溜溜笛处，其余状态绘制在宠物本体处）
      const flute = snapshot.flute && snapshot.flute.visible ? snapshot.flute : null;
      const activeTarget = flute
        ? { x: flute.x, y: flute.y, hitRadius: flute.hitRadius, bodyRadius: flute.size / 2 }
        : pet && pet.visible !== false
        ? pet
        : null;

      if (!flute && anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)) {
        if (Number.isFinite(anchor.orbitRadius) && anchor.orbitRadius > 0) {
          ctx.save();
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(anchor.x, anchor.y, anchor.orbitRadius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        drawCrosshair(ctx, anchor.x, anchor.y, 4, COLOR_ANCHOR);
      }

      let distanceText = '--';
      if (activeTarget && Number.isFinite(activeTarget.x) && Number.isFinite(activeTarget.y)) {
        const hitRadius =
          Number.isFinite(activeTarget.hitRadius) && activeTarget.hitRadius > 0 ? activeTarget.hitRadius : 0;
        const bodyRadius =
          Number.isFinite(activeTarget.bodyRadius) && activeTarget.bodyRadius > 0 ? activeTarget.bodyRadius : 0;

        if (hitRadius > 0) {
          ctx.save();
          ctx.fillStyle = isCapture ? 'rgba(251, 113, 133, 0.14)' : 'rgba(74, 222, 128, 0.08)';
          ctx.strokeStyle = modeColor;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(activeTarget.x, activeTarget.y, hitRadius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fill();
          ctx.restore();
        }

        if (bodyRadius > 0) {
          ctx.save();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.arc(activeTarget.x, activeTarget.y, bodyRadius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        drawCrosshair(ctx, activeTarget.x, activeTarget.y, 5, '#ffffff');

        if (mouse && mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y)) {
          const dist = Math.hypot(mouse.x - activeTarget.x, mouse.y - activeTarget.y);
          distanceText = `${dist.toFixed(1)} / ${Math.round(hitRadius)}px`;

          ctx.save();
          ctx.strokeStyle = isCapture ? 'rgba(251, 113, 133, 0.7)' : 'rgba(250, 204, 21, 0.5)';
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(activeTarget.x, activeTarget.y);
          ctx.lineTo(mouse.x, mouse.y);
          ctx.stroke();
          ctx.restore();

          drawCrosshair(ctx, mouse.x, mouse.y, 6, COLOR_MOUSE);
        }
      }

      // 1B. 绘制活跃硬币拾取碰撞圈（仅 F9 调试态）
      if (Array.isArray(snapshot.coinTargets) && snapshot.coinTargets.length > 0) {
        ctx.save();
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.72)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 2]);
        for (let i = 0; i < snapshot.coinTargets.length; i += 1) {
          const ct = snapshot.coinTargets[i];
          if (!ct || !Number.isFinite(ct.x) || !Number.isFinite(ct.y) || !Number.isFinite(ct.hitRadius)) continue;
          ctx.beginPath();
          ctx.arc(ct.x, ct.y, ct.hitRadius, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. 绘制左上角半透明黑色调试面板 + 弹幕/水迹计数 + 最近 6 条手势日志
      const fx = snapshot.fx && typeof snapshot.fx === 'object' ? snapshot.fx : null;
      const activeBullets = fx && Number.isFinite(fx.activeBullets) ? fx.activeBullets : 0;
      const maxBullets = fx && Number.isFinite(fx.maxBullets) ? fx.maxBullets : 180;
      const activeStains = fx && Number.isFinite(fx.activeStains) ? fx.activeStains : 0;
      const bulletAtCap = maxBullets > 0 && activeBullets >= maxBullets;

      const animSuffix =
        typeof snapshot.animName === 'string' && snapshot.animName.length > 0 ? ` [${snapshot.animName}]` : '';

      const pomo = snapshot.pomodoro && typeof snapshot.pomodoro === 'object' ? snapshot.pomodoro : null;
      const petScale = pet && Number.isFinite(pet.scale) ? pet.scale : 2;
      const petSkin = typeof snapshot.skin === 'string' && snapshot.skin.length > 0 ? snapshot.skin : 'classic';
      const mutedVal = typeof snapshot.muted === 'boolean' ? snapshot.muted : false;
      const mutedText = mutedVal ? 'ON' : 'OFF';
      const sfxVol =
        typeof snapshot.sfxVolume === 'number' && Number.isFinite(snapshot.sfxVolume)
          ? Math.min(10, Math.max(0, Math.round(snapshot.sfxVolume)))
          : 3;
      const tearsVal = typeof snapshot.tearsEnabled === 'boolean' ? snapshot.tearsEnabled : true;
      const tearsText = tearsVal ? 'ON' : 'OFF';
      const coinDropVal = typeof snapshot.coinDropEnabled === 'boolean' ? snapshot.coinDropEnabled : true;
      const coinDropText = coinDropVal ? 'DROP' : 'AUTO';

      const headerLines = [
        { text: 'BABY PLUM DEBUG HUD [F9]', color: '#f8fafc', bold: true },
        {
          text: `STATE   : ${stateName}${animSuffix}`,
          color: STATE_COLORS[stateName] || '#e2e8f0',
          bold: stateName !== 'IDLE',
        },
        { text: `PASS    : ${mode}`, color: modeColor, bold: true },
        { text: `MOUSE   : ${formatCoord(mouse && mouse.inside ? mouse : null)}  d=${distanceText}`, color: '#fde68a' },
        { text: `ANCHOR  : ${formatCoord(anchor)}  PET: ${formatCoord(pet)}`, color: '#bae6fd' },
        {
          text: `BULLETS : ${activeBullets} / ${maxBullets}${bulletAtCap ? ' [CAP]' : ''}`,
          color: bulletAtCap ? '#fb7185' : '#fda4af',
          bold: bulletAtCap,
        },
        { text: `STAINS  : ${activeStains}   SCALE: ${petScale}x   MUTE: ${mutedText} (${sfxVol}/10)`, color: '#fca5a5' },
        { text: `SKIN    : ${petSkin}   TEARS: ${tearsText}`, color: tearsVal ? '#d8b4fe' : '#94a3b8' },
        {
          text: `COINS   : ${Number.isFinite(snapshot.walletCoins) ? snapshot.walletCoins : 0}c  GROUND: ${Array.isArray(snapshot.coinTargets) ? snapshot.coinTargets.length : 0}`,
          color: '#fde047',
        },
        {
          text: `COINS: ${coinDropText}`,
          color: coinDropVal ? '#fde047' : '#38bdf8',
        },
        { text: `FPS     : ${fps.toFixed(1)}`, color: '#e2e8f0' },
        { text: `DPR     : ${dpr.toFixed(2)} (${Math.round(dpr * 100)}%)`, color: '#e2e8f0' },
      ];
      if (pomo && pomo.running && pomo.formatted) {
        headerLines.push({
          text: `TIMER   : ${pomo.formatted} [${pomo.mode || ''}]`,
          color: '#34d399',
          bold: true,
        });
      }

      const logHeader = { text: `GESTURE LOG (last ${this._maxLogs}):`, color: '#94a3b8', bold: true };
      const logLines =
        this._logs.length > 0
          ? this._logs.map((entry, idx) => ({
              text: entry.text,
              color: entry.color,
              bold: idx === this._logs.length - 1,
            }))
          : [{ text: '(waiting for gestures...)', color: '#64748b', bold: false }];

      const dividerGap = 8;
      const totalLines = headerLines.length + 1 + logLines.length;
      const panelHeight = PANEL_PADDING_Y * 2 + totalLines * LINE_HEIGHT + dividerGap;

      ctx.save();
      ctx.fillStyle = 'rgba(10, 12, 18, 0.84)';
      ctx.strokeStyle = modeColor;
      ctx.lineWidth = 1;
      ctx.fillRect(PANEL_X, PANEL_Y, PANEL_WIDTH, panelHeight);
      ctx.strokeRect(PANEL_X + 0.5, PANEL_Y + 0.5, PANEL_WIDTH - 1, panelHeight - 1);

      ctx.textBaseline = 'top';
      let cursorY = PANEL_Y + PANEL_PADDING_Y;

      for (let i = 0; i < headerLines.length; i += 1) {
        const item = headerLines[i];
        ctx.font = item.bold
          ? 'bold 12px Consolas, "Courier New", monospace'
          : '12px Consolas, "Courier New", monospace';
        ctx.fillStyle = item.color;
        ctx.fillText(item.text, PANEL_X + PANEL_PADDING_X, cursorY);
        cursorY += LINE_HEIGHT;
      }

      // 分隔线
      const dividerY = Math.round(cursorY + dividerGap / 2 - 2) + 0.5;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.beginPath();
      ctx.moveTo(PANEL_X + PANEL_PADDING_X, dividerY);
      ctx.lineTo(PANEL_X + PANEL_WIDTH - PANEL_PADDING_X, dividerY);
      ctx.stroke();
      cursorY += dividerGap;

      // 日志标题
      ctx.font = 'bold 12px Consolas, "Courier New", monospace';
      ctx.fillStyle = logHeader.color;
      ctx.fillText(logHeader.text, PANEL_X + PANEL_PADDING_X, cursorY);
      cursorY += LINE_HEIGHT;

      // 最近 6 条滚动手势日志
      for (let i = 0; i < logLines.length; i += 1) {
        const item = logLines[i];
        ctx.font = item.bold
          ? 'bold 11px Consolas, "Courier New", monospace'
          : '11px Consolas, "Courier New", monospace';
        ctx.fillStyle = item.color;
        ctx.fillText(item.text, PANEL_X + PANEL_PADDING_X, cursorY);
        cursorY += LINE_HEIGHT;
      }

      ctx.restore();
    }
  }

  return { DebugHud, formatGestureLog };
});
