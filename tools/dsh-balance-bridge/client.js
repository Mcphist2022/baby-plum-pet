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
    const VISIBILITY_MIN_GAP_MS = 60 * 1000;
    const CLIENT_VERSION = '0.2.1-rc.3';
    const MAX_WALLETS = 16;
    const CURRENCY_RE = /^[A-Za-z]{2,8}$/;
    const BALANCE_STR_RE = /^\d+(?:\.\d{1,6})?$/;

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

        let balance = null;
        if (typeof item.balance === 'string') {
          const trimmed = item.balance.trim();
          if (BALANCE_STR_RE.test(trimmed)) {
            const num = Number(trimmed);
            if (Number.isFinite(num) && num >= 0) {
              balance = trimmed;
            }
          }
        } else if (typeof item.balance === 'number' && Number.isFinite(item.balance) && item.balance >= 0) {
          balance = item.balance.toFixed(2);
        }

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

      const detail =
        balanceValue.value &&
        typeof balanceValue.value === 'object' &&
        (Array.isArray(balanceValue.value.wallets) || Array.isArray(balanceValue.value.bonusWallets))
          ? balanceValue.value
          : balanceValue;

      const ts =
        typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0
          ? Math.floor(nowMs)
          : Date.now();

      return {
        schema: 1,
        ts,
        status: 'ready',
        wallets: sanitizeWallets(detail.wallets),
        bonusWallets: sanitizeWallets(detail.bonusWallets),
      };
    }

    const plugin = {
      inject: ['remote', 'locale'],
      apply(ctx) {
        let disposed = false;
        let running = false;
        let lastSuccessAt = 0;
        let lastState = 'init';

        const logStateChange = (nextState, detail) => {
          if (nextState === lastState) return;
          lastState = nextState;
          if (typeof console !== 'undefined' && typeof console.debug === 'function') {
            const suffix = detail ? ` (${detail})` : '';
            console.debug(`[baby-plum-balance-bridge] state -> ${nextState}${suffix}`);
          }
        };

        const syncOnce = async () => {
          if (disposed || running) return;
          if (!ctx || !ctx.remote || !ctx.remote.account) return;
          running = true;
          try {
            let accountState;
            try {
              accountState = await ctx.remote.account.getState();
            } catch (_err) {
              logStateChange('read-failed', 'account state unavailable');
              return;
            }
            if (!accountState || !accountState.ok) {
              logStateChange('read-failed', 'account state not ok');
              return;
            }
            if (!accountState.value || accountState.value.status !== 'credential-stored') {
              logStateChange('signed-out');
              return;
            }

            const localeSnap =
              ctx.locale && typeof ctx.locale.getSnapshot === 'function'
                ? ctx.locale.getSnapshot()
                : null;
            const meta = {
              version: CLIENT_VERSION,
              locale: (localeSnap && localeSnap.active) || 'zh-CN',
              timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
            };

            let balanceRes;
            try {
              balanceRes = await ctx.remote.account.getBalance(meta);
            } catch (_err) {
              logStateChange('read-failed', 'balance fetch unavailable');
              return;
            }
            if (!balanceRes || !balanceRes.ok || !balanceRes.value || balanceRes.value.status !== 'ready') {
              logStateChange('read-failed', 'balance not ready');
              return;
            }

            const payload = buildSanitizedPushPayload(balanceRes.value, Date.now());
            if (!payload || disposed) return;

            try {
              const response = await fetch(PUSH_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              });
              if (response && response.ok) {
                lastSuccessAt = Date.now();
                logStateChange('ok');
              } else {
                logStateChange('offline', response ? `HTTP ${response.status}` : 'no response');
              }
            } catch (_err) {
              logStateChange('offline', 'pet loopback unreachable');
            }
          } finally {
            running = false;
          }
        };

        ctx.effect(() => {
          disposed = false;
          const initialTimer = setTimeout(() => {
            void syncOnce();
          }, INITIAL_DELAY_MS);
          const pollTimer = setInterval(() => {
            void syncOnce();
          }, POLL_MS);

          const onVisibilityChange = () => {
            if (disposed) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
              if (Date.now() - lastSuccessAt >= VISIBILITY_MIN_GAP_MS) {
                void syncOnce();
              }
            }
          };

          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange);
          }

          return () => {
            disposed = true;
            clearTimeout(initialTimer);
            clearInterval(pollTimer);
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange);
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
