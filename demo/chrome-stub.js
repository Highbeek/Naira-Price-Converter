// Minimal stand-in for the chrome.* APIs so dist/content.js and dist/popup.js
// can run in a normal tab for previews and store screenshots. Not shipped.
(() => {
  const now = Date.now();
  const official = { USD: 1366.83, GBP: 1790.74, EUR: 1497.97, CAD: 956.4, AUD: 906.83, CNY: 191.6 };
  const parallel = Object.fromEntries(Object.entries(official).map(([k, v]) => [k, v * 1.02]));
  const data = {
    'npc:settings': { mode: 'official', parallelSource: 'premium', parallelPremiumPct: 2, parallelManualUsd: null, disabledSites: [] },
    'npc:rates': {
      official: { ngnPer: official, fetchedAt: now - 12 * 60e3, providerUpdatedAt: now - 3 * 3600e3, source: 'open.er-api.com' },
      parallel: { ngnPer: parallel, label: 'Parallel (estimate)', detail: 'Estimate: official rate + 2%', isEstimate: true },
      lastAttemptAt: now - 12 * 60e3,
      lastError: null,
    },
  };
  const listeners = [];
  window.chrome = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries([].concat(keys).map((k) => [k, structuredClone(data[k])])),
        set: async (obj) => {
          const changes = {};
          for (const [k, v] of Object.entries(obj)) {
            changes[k] = { oldValue: data[k], newValue: structuredClone(v) };
            data[k] = structuredClone(v);
          }
          listeners.forEach((l) => l(changes, 'local'));
        },
      },
      onChanged: { addListener: (l) => listeners.push(l) },
    },
    runtime: { sendMessage: async () => ({ ok: true }), onMessage: { addListener: () => {} } },
    tabs: {
      query: async () => [{ id: 1 }],
      sendMessage: async () => ({ host: 'www.amazon.com', enabled: true, converted: 14 }),
    },
  };
})();
