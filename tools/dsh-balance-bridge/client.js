/**
 * Client half of the baby-plum-balance-bridge bundle: a headless, zero-UI background bridge
 * that reads account balance via the existing Host Remote namespace and pushes a strictly
 * whitelisted, sanitized JSON snapshot to the local Baby Plum desktop pet loopback server.
 */
window.__ModuleLoader__.load({
  id: '@local/baby-plum-balance-bridge',
  factory() {
    const PUSH_URL = 'http://127.0.0.1:17821/api/v1/quota/deepseek-harness';
    const INITIAL_DELAY_MS = 3000;
    const POLL_MS = 3 * 60 * 1000;
    const RETRY_POLL_MS = 18 * 1000;
    const VISIBILITY_MIN_GAP_MS = 60 * 1000;
    const CLIENT_VERSION = '0.2.1-rc.3';
    const MAX_WALLETS = 16;
    const CURRENCY_RE = /^[A-Za-z]{2,8}$/;
    const BALANCE_STR_RE = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
    const MAX_BALANCE_VALUE = 1e15;

    function normalizeBalanceValue(rawBalance) {
      let num = Number.NaN;
      if (typeof rawBalance === 'string') {
        const trimmed = rawBalance.trim();
        if (!BALANCE_STR_RE.test(trimmed)) return null;
        num = Number(trimmed);
      } else if (typeof rawBalance === 'number') {
        num = rawBalance;
      } else {
        return null;
      }

      if (!Number.isFinite(num) || num < 0 || num >= MAX_BALANCE_VALUE) {
        return null;
      }
      return num < 1e-9 ? '0.00' : num.toFixed(2);
    }

    function sanitizeWallets(rawList) {
      if (!Array.isArray(rawList)) return [];
      const result = [];
      const limit = Math.min(rawList.length, MAX_WALLETS);
      for (let i = 0; i < limit; i += 1) {
        const item = rawList[i];
        if (!item || typeof item !== 'object') continue;
        if (typeof item.currency !== 'string') continue;
        const currency = item.currency.trim().toUpperCase();
        if (!CURRENCY_RE.test(currency)) continue;

        const balance = normalizeBalanceValue(item.balance);
        if (balance === null) continue;
        result.push({ currency, balance });
      }
      return result;
    }

    /**
     * Pure whitelist serializer: outputs ONLY { schema, ts, status, wallets, bonusWallets }.
     * Strips every unrecognised field so no sensitive metadata can ever leave DSH.
     */
    function buildSanitizedPushPayload(balanceValue, nowMs) {
      if (!balanceValue || typeof balanceValue !== 'object') return null;
      if (typeof balanceValue.status === 'string' && balanceValue.status !== 'ready') {
        return null;
      }

      let rawWallets = null;
      let rawBonusWallets = null;

      if (Array.isArray(balanceValue.value)) {
        rawWallets = balanceValue.value;
        rawBonusWallets = balanceValue.bonusWallets || balanceValue.bonus_wallets;
      } else if (
        balanceValue.value &&
        typeof balanceValue.value === 'object' &&
        (Array.isArray(balanceValue.value.wallets) ||
          Array.isArray(balanceValue.value.bonusWallets) ||
          Array.isArray(balanceValue.value.normal_wallets) ||
          Array.isArray(balanceValue.value.bonus_wallets))
      ) {
        const detail = balanceValue.value;
        rawWallets = detail.wallets || detail.normal_wallets;
        rawBonusWallets = detail.bonusWallets || detail.bonus_wallets;
      } else {
        rawWallets = balanceValue.wallets || balanceValue.normal_wallets;
        rawBonusWallets = balanceValue.bonusWallets || balanceValue.bonus_wallets;
      }

      const wallets = sanitizeWallets(rawWallets);
      const bonusWallets = sanitizeWallets(rawBonusWallets);
      if (wallets.length === 0 && bonusWallets.length === 0) {
        return null;
      }

      const ts =
        typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0
          ? Math.floor(nowMs)
          : Date.now();

      return {
        schema: 1,
        ts,
        status: 'ready',
        wallets,
        bonusWallets,
      };
    }

    const plugin = {
      inject: ['remote', 'remote.account', 'locale'],
      apply(ctx) {
        let disposed = false;
        let running = false;
        let lastSuccessAt = 0;
        let lastState = 'init';
        let nextTimer = null;

        const clearScheduledTimer = () => {
          if (nextTimer !== null) {
            clearTimeout(nextTimer);
            nextTimer = null;
          }
        };

        const scheduleNext = (delayMs) => {
          clearScheduledTimer();
          if (disposed) return;
          nextTimer = setTimeout(() => {
            nextTimer = null;
            void syncOnce();
          }, delayMs);
        };

        const logStateChange = (nextState, detail, isWarning) => {
          if (nextState === lastState) return;
          lastState = nextState;
          if (typeof console === 'undefined') return;
          const suffix = detail ? ` (${detail})` : '';
          if (isWarning && typeof console.warn === 'function') {
            console.warn(`[baby-plum-balance-bridge] state -> ${nextState}${suffix}`);
          } else if (typeof console.debug === 'function') {
            console.debug(`[baby-plum-balance-bridge] state -> ${nextState}${suffix}`);
          }
        };

        const syncOnce = async () => {
          if (disposed || running) return;
          running = true;
          let shouldRetrySoon = false;
          try {
            let accountApi = null;
            try {
              accountApi = ctx && ctx.remote ? ctx.remote.account : null;
            } catch (err) {
              shouldRetrySoon = true;
              logStateChange('read-failed', err && err.message ? err.message : 'remote.account access error', true);
              return;
            }
            if (!accountApi) {
              shouldRetrySoon = true;
              logStateChange('read-failed', 'remote.account unavailable', true);
              return;
            }

            let accountState;
            try {
              accountState = await accountApi.getState();
            } catch (err) {
              shouldRetrySoon = true;
              logStateChange('read-failed', err && err.message ? err.message : 'account state unavailable', true);
              return;
            }
            if (!accountState || !accountState.ok) {
              shouldRetrySoon = true;
              logStateChange('read-failed', 'account state not ok', true);
              return;
            }
            if (!accountState.value || accountState.value.status !== 'credential-stored') {
              logStateChange('signed-out', '', false);
              return;
            }

            let localeSnap = null;
            try {
              localeSnap =
                ctx && ctx.locale && typeof ctx.locale.getSnapshot === 'function'
                  ? ctx.locale.getSnapshot()
                  : null;
            } catch (_err) {
              localeSnap = null;
            }
            const meta = {
              version: CLIENT_VERSION,
              locale: (localeSnap && localeSnap.active) || 'zh-CN',
              timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
            };

            let balanceRes;
            try {
              balanceRes = await accountApi.getBalance(meta);
            } catch (err) {
              shouldRetrySoon = true;
              logStateChange('read-failed', err && err.message ? err.message : 'balance fetch unavailable', true);
              return;
            }
            if (!balanceRes || !balanceRes.ok || !balanceRes.value || balanceRes.value.status !== 'ready') {
              shouldRetrySoon = true;
              logStateChange('read-failed', 'balance not ready', true);
              return;
            }

            const payload = buildSanitizedPushPayload(balanceRes.value, Date.now());
            if (!payload) {
              shouldRetrySoon = true;
              logStateChange('empty-wallets', 'sanitized wallets empty; skip push', true);
              return;
            }
            if (disposed) return;

            try {
              const response = await fetch(PUSH_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              });
              if (response && response.ok) {
                lastSuccessAt = Date.now();
                logStateChange('ok', '', false);
              } else {
                shouldRetrySoon = true;
                logStateChange('offline', response ? `HTTP ${response.status}` : 'no response', true);
              }
            } catch (_err) {
              shouldRetrySoon = true;
              logStateChange('offline', 'pet loopback unreachable', true);
            }
          } finally {
            running = false;
            if (!disposed) {
              scheduleNext(shouldRetrySoon ? RETRY_POLL_MS : POLL_MS);
            }
          }
        };

        ctx.effect(() => {
          disposed = false;
          scheduleNext(INITIAL_DELAY_MS);

          const triggerImmediateIfNeeded = () => {
            if (disposed) return;
            if (lastState !== 'ok' || Date.now() - lastSuccessAt >= VISIBILITY_MIN_GAP_MS) {
              void syncOnce();
            }
          };

          const onVisibilityChange = () => {
            if (disposed) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
              triggerImmediateIfNeeded();
            }
          };

          const onWindowFocus = () => {
            if (disposed) return;
            triggerImmediateIfNeeded();
          };

          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange);
          }
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('focus', onWindowFocus);
          }

          return () => {
            disposed = true;
            clearScheduledTimer();
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange);
            }
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
              window.removeEventListener('focus', onWindowFocus);
            }
          };
        }, 'baby-plum-balance-bridge: sync');
      },
    };

    Object.defineProperty(plugin, 'buildSanitizedPushPayload', {
      value: buildSanitizedPushPayload,
      enumerable: false,
      configurable: false,
      writable: false,
    });

    return plugin;
  },
});
