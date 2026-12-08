/* Nudge Trace - automatic purchase detection (content script).
 * Runs only where Nudge Trace already runs: pages you scan with the toolbar icon (activeTab) and sites you turned live mode on for.
 * Reads visible text only (document.body.innerText, which excludes typed-in fields) and, on an order-confirmation page, sends the
 * order total / discount to the background worker, which stores them locally. Nothing is sent anywhere else. Page text is not stored.
 */
(function () {
  "use strict";
  if (window.__ntPurchase) return;
  window.__ntPurchase = true;
  if (!/^https?:$/.test(location.protocol)) return;
  const NT = window.NT, P = window.NTPurchase;
  if (!NT || !P || !chrome.storage) return;
  const sent = new Set(); let checks = 0, busy = false;

  async function allowed() {
    try {
      const g = await chrome.storage.local.get([NT.KEYS.settings, NT.KEYS.paused]);
      if ((g[NT.KEYS.settings] || {}).autoPurchases === false) return false;
      if (g[NT.KEYS.paused] && window.__ntLive) return false;   // live mode paused by the user
      return true;
    } catch (e) { return false; }
  }
  async function check() {
    if (busy || checks >= 12) return; busy = true; checks++;
    try {
      if (!(await allowed())) return;
      const key = location.origin + location.pathname;
      if (sent.has(key) || !document.body) return;
      const r = P.extract({ url: location.href, title: document.title, text: document.body.innerText });
      if (r.reason === "not-confirmation") return;
      if (r.ok) { sent.add(key); chrome.runtime.sendMessage({ type: "nt-purchase", total: r.total, cur: r.cur, discount: r.discount, ref: r.ref, recurring: r.recurring === true }); }
      else if (r.reason === "amount-unavailable" && checks >= 3) { sent.add(key); chrome.runtime.sendMessage({ type: "nt-purchase", unread: true }); }   // confirmation page seen, but no readable total
    } catch (e) {} finally { busy = false; }
  }
  [0, 2500, 6000].forEach(ms => setTimeout(check, ms));   // confirmation pages often render their totals a moment after load
  window.addEventListener("nt-urlchange", () => { checks = Math.min(checks, 8); setTimeout(check, 1500); });
  window.addEventListener("popstate", () => setTimeout(check, 1500));
})();
