/* Nudge Trace - settings page. Per-site live mode needs a user click HERE (permissions.request needs a gesture). */
(function () {
  "use strict";
  const NT = window.NT, K = NT.KEYS;
  const $ = id => document.getElementById(id);
  const say = (id, t) => { $(id).textContent = t; };
  const patternOf = o => new URL(o).origin.replace(/:\d+$/, "") + "/*";

  document.addEventListener("DOMContentLoaded", () => {
    const b = document.getElementById("tokenSave");
    const inp = document.getElementById("engineToken"), st = document.getElementById("token-status");
    chrome.storage.local.get(NT.KEYS.engineToken).then(v => { if (v && v[NT.KEYS.engineToken]) { inp.placeholder = "(token saved)"; } }).catch(() => {});
    // Extension pages can write storage directly, so saving does not depend on the background worker being up to date.
    if (b) b.onclick = async () => {
      try { await chrome.storage.local.set({ [NT.KEYS.engineToken]: inp.value.trim().slice(0, 200) }); st.textContent = "Saved."; inp.value = ""; inp.placeholder = "(token saved)"; }
      catch (e) { st.textContent = "Could not save: " + (e && e.message || e); }
    };
  });

  async function refresh() {
    const st = await chrome.storage.local.get([K.sites, K.paused, K.settings, K.consent]);
    const sites = st[K.sites] || {}, s = st[K.settings] || {}, c = st[K.consent];
    $("paused").checked = !!st[K.paused];
    $("logHistory").checked = !!s.logHistory; $("logText").checked = !!s.logText; $("logText").disabled = !s.logHistory;
    $("notify").checked = s.notify !== false; $("notify").disabled = !s.logHistory;
    let perm = false; try { perm = await chrome.permissions.contains({ permissions: ["tabs"] }); } catch (e) {}
    $("trackTime").checked = s.trackTime === true && perm;   // v1.3: opt-in; needs the optional "tabs" permission
    $("autoPurchases").checked = s.autoPurchases !== false;
    if (s.budget && !document.activeElement.id.startsWith("budget")) { $("budgetAmt").value = s.budget.amount || ""; $("budgetCur").value = s.budget.cur || "INR"; }   // v1.4: automatic purchase detection, on unless switched off
    $("consent-line").textContent = c && c.accepted ? "Accepted terms version " + c.termsVersion + " on " + new Date(c.ts).toLocaleString() + (c.termsVersion !== NT.TERMS_VERSION ? " (a newer version exists; you will be asked again)" : ".") : "Not accepted. Nudge Trace will not scan until you accept (click the toolbar icon).";
    const ul = $("sites"); ul.textContent = "";
    Object.keys(sites).forEach(o => {
      const li = document.createElement("li"), b = document.createElement("button");
      li.appendChild(Object.assign(document.createElement("span"), { textContent: o }));
      b.textContent = "Turn off"; b.onclick = async () => { await chrome.runtime.sendMessage({ type: "nt-live-unregister", origin: o }); refresh(); };
      li.appendChild(b); ul.appendChild(li);
    });
    if (!Object.keys(sites).length) { const li = document.createElement("li"); li.textContent = "None yet."; ul.appendChild(li); }
  }

  const site = new URLSearchParams(location.search).get("site");
  if (site && /^https?:\/\//.test(site)) {
    $("site-box").hidden = false; $("site-name").textContent = site;
    $("site-enable").onclick = async () => {
      try {
        const ok = await chrome.permissions.request({ origins: [patternOf(site)] });
        if (!ok) return say("live-status", "Permission was not granted, so live mode stays off for this site.");
        const r = await chrome.runtime.sendMessage({ type: "nt-live-register", origin: site });
        say("live-status", r && r.ok ? "Live mode is on for " + site + ". Open tabs of that site start checking now." : "Could not start live mode: " + (r && r.error));
        refresh();
      } catch (e) { say("live-status", "Could not start live mode: " + e); }
    };
  }
  $("paused").onchange = e => chrome.storage.local.set({ [K.paused]: e.target.checked });
  async function saveSettings() { const cur = (await chrome.storage.local.get(K.settings))[K.settings] || {}; await chrome.storage.local.set({ [K.settings]: Object.assign({}, cur, { logHistory: $("logHistory").checked, logText: $("logHistory").checked && $("logText").checked, notify: $("notify").checked }) }); refresh(); }   // v1.3: merge, so trackTime is kept
  $("logHistory").onchange = saveSettings; $("logText").onchange = saveSettings; $("notify").onchange = saveSettings;
  $("trackTime").onchange = async e => {   // permissions.request must be called straight from the click
    const want = e.target.checked;
    try {
      if (want && !(await chrome.permissions.request({ permissions: ["tabs"] }))) { say("time-status", "Permission was not granted, so time tracking stays off."); return refresh(); }
      const cur = (await chrome.storage.local.get(K.settings))[K.settings] || {};
      await chrome.storage.local.set({ [K.settings]: Object.assign({}, cur, { trackTime: want }) });
      say("time-status", want ? "On. Times appear in the report within a minute of browsing." : "Off. Time already saved stays until you clear history.");
    } catch (err) { say("time-status", "Could not change this setting: " + err); }
    refresh();
  };
  $("autoPurchases").onchange = async e => { const cur = (await chrome.storage.local.get(K.settings))[K.settings] || {}; await chrome.storage.local.set({ [K.settings]: Object.assign({}, cur, { autoPurchases: e.target.checked }) }); refresh(); };
  $("budgetSave").onclick = async () => {
    const amt = parseFloat($("budgetAmt").value), cur = (await chrome.storage.local.get(K.settings))[K.settings] || {};
    const budget = amt > 0 ? { amount: Math.round(amt * 100) / 100, cur: $("budgetCur").value } : null;
    await chrome.storage.local.set({ [K.settings]: Object.assign({}, cur, { budget: budget, budgetAlerted: null }) });
    say("budget-status", budget ? "Budget saved." : "Budget removed.");
  };
  $("clear-history").onclick = async () => {
    if (!confirm("Clear all Nudge Trace history (scan log, pattern tracking and timer memory) stored on this device?")) return;
    const r = await chrome.runtime.sendMessage({ type: "nt-history-clear" });
    say("hist-status", r && r.ok ? "History cleared." : "Could not clear history: " + (r && r.error));
  };
  $("withdraw").onclick = async () => { await chrome.storage.local.remove(K.consent); refresh(); };
  $("clear-timers").onclick = async () => { await chrome.storage.local.remove(K.timers); say("data-status", "Cleared."); };
  refresh();
})();
