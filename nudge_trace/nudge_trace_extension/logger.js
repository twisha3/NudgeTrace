/* Nudge Trace - scan logger hook (content-script side).
 * Defines window.__ntOnScan(payload, mode), called by content.js (manual) and live.js (live).
 * Sends a MINIMAL record to the service worker, and only if the user switched "local history" on.
 * No page text is included unless the user separately switched on "short text snippets".
 */
(function () {
  "use strict";
  if (window.__ntOnScan) return;
  window.__ntOnScan = async function (payload, mode) {
    try {
      const NT = window.NT;
      const st = (await chrome.storage.local.get(NT.KEYS.settings))[NT.KEYS.settings] || {};
      if (!st.logHistory || !payload) return;
      const findings = (payload.findings || []).slice(0, 60).map(f => {
        const o = { pattern: f.pattern, severity: f.severity, confidence: f.confidence, score: f.score, rule: f.rule };
        const H = window.NTHistory;
        if (H) {   // claim key (numbers masked, hashed) + numbers seen + stock check; the claim text itself is only sent if "snippets" is on
          const ci = H.claimInfo(f.text); o.ck = ci.ck; o.nums = ci.nums;
          const claimed = /scarcity/i.test(f.pattern || "") ? H.stockClaim(f.text) : null;
          if (claimed != null) { const v = H.verifyStock(claimed, H.readQtyMax(document)); if (v) o.verify = v; }
        }
        if (st.logText) o.text = String(f.text || "").slice(0, 90);
        return o;
      });
      chrome.runtime.sendMessage({ type: "nt-log-scan", mode: mode === "live" ? "live" : "manual",
        payload: { findings: findings, risk: payload.risk || { pct: 0, level: "LOW" } } });
    } catch (e) { /* logging must never break scanning */ }
  };
})();
