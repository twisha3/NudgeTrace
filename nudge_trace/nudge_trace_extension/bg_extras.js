/* Nudge Trace - service worker extras (loaded by background.js via importScripts).
 * Everything here is additive: background.js still owns the toolbar-click -> inject flow.
 *
 * Responsibilities
 *  - ntConsentOk(): has the user accepted the CURRENT terms version?
 *  - message router for the new content scripts / pages
 *  - proxy to the local engine (127.0.0.1) so live mode never depends on page CSP / CORS / mixed-content rules
 *  - toolbar badge (count + colour by risk)
 *  - per-site live mode: optional host permission + dynamically registered content scripts
 *  - minimal local event log (only if the user opted in)
 */
"use strict";

const NT_PANEL_FILES = ["nt_shared.js", "history_core.js", "logger.js", "nt_extract.js", "content.js", "purchase_core.js", "purchase.js"];
const NT_CONSENT_FILES = ["nt_shared.js", "consent.js"];
const NT_LIVE_ISO = ["nt_shared.js", "history_core.js", "logger.js", "nt_extract.js", "live_core.js", "live.js", "purchase_core.js", "purchase.js"];
const NT_LIVE_MAIN = ["live_main.js"];

async function ntConsentOk() {
  try {
    const c = (await chrome.storage.local.get(NT.KEYS.consent))[NT.KEYS.consent];
    return !!(c && c.accepted === true && c.termsVersion === NT.TERMS_VERSION);
  } catch (e) { return false; }
}

// ---------- engine proxy ----------
const NT_REC_KEYS = ["idx","tag","text","depth","pid","x","y","w","h","vw","vh","font_px","font_weight","color","bg","opacity","position","z_index","checked","input_type","aria_label","role","interactive","in_overlay","cue_hint","has_strike","selected","offscreen","frame","shadow"];
const NT_MAX_RECORDS = 2600, NT_MAX_BODY = 4 * 1024 * 1024;
// Strict allow-list: only known fields, bounded sizes, text capped. Nothing the page supplies can add a URL, header or unknown field.
function ntSanitizeBody(body) {
  if (!body || !Array.isArray(body.records) || body.records.length > NT_MAX_RECORDS) return null;
  const recs = [];
  for (const r of body.records) {
    if (!r || typeof r !== "object" || typeof r.text !== "string" || r.text.length > 300) return null;
    const o = {};
    for (const k of NT_REC_KEYS) if (k in r) { const v = r[k], t = typeof v; if (t === "string") o[k] = v.slice(0, 200); else if (t === "number" || t === "boolean") o[k] = v; }
    o.text = r.text; recs.push(o);
  }
  const out = { records: recs, vw: +body.vw || 0, vh: +body.vh || 0 };
  return JSON.stringify(out).length > NT_MAX_BODY ? null : out;
}
// ---------- engine proxy (the ONLY code that talks to 127.0.0.1) ----------
async function ntScanViaEngine(body) {
  if (!(await ntConsentOk())) return { error: "consent" };
  const clean = ntSanitizeBody(body);
  if (!clean) return { error: "bad-request" };
  let token = "";
  try { token = (await chrome.storage.local.get(NT.KEYS.engineToken))[NT.KEYS.engineToken] || ""; } catch (e) {}
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(NT.SERVER_SCAN_URL, {
      method: "POST", headers: { "Content-Type": "application/json", "X-NT-Token": token }, body: JSON.stringify(clean),
      signal: ctl.signal, credentials: "omit", cache: "no-store", redirect: "error"
    });
    if (r.status === 401) return { error: "auth" };
    if (r.status === 403) return { error: "origin" };
    if (!r.ok) return { error: "http " + r.status };
    const p = await r.json();
    if (!p || !Array.isArray(p.findings)) return { error: "bad-response" };
    return { payload: { findings: p.findings, risk: p.risk, patterns: p.patterns } };   // only the fields the UI uses
  } catch (e) { return { error: "offline" }; }
  finally { clearTimeout(t); }
}

// ---------- badge ----------
function ntSetBadge(tabId, state) {
  if (tabId == null) return;
  let text = "", bg = "#667085", fg = "#ffffff", title = "Nudge Trace - live mode";
  if (state.clear) { text = ""; title = "Scan this page with Nudge Trace"; }
  else if (state.offline) { text = "!"; title = "Nudge Trace live: engine not running (python nudge_trace_demo.py --serve)"; }
  else if (state.paused) { text = "II"; title = "Nudge Trace live: paused"; }
  else {
    const n = state.count || 0;
    text = n > 99 ? "99+" : String(n);
    if (n > 0) {
      if (state.level === "HIGH") bg = "#d93025";
      else if (state.level === "MEDIUM") { bg = "#e09b00"; fg = "#101828"; }
      else bg = "#1e8e3e";
      title = "Nudge Trace live: " + n + " possible pattern" + (n === 1 ? "" : "s") + " (" + (state.level || "LOW").toLowerCase() + " risk)";
    } else title = "Nudge Trace live: nothing found in this scan (that is not proof the page is clean)";
  }
  try {
    chrome.action.setBadgeText({ tabId: tabId, text: text });
    chrome.action.setBadgeBackgroundColor({ tabId: tabId, color: bg });
    if (chrome.action.setBadgeTextColor) chrome.action.setBadgeTextColor({ tabId: tabId, color: fg });
    chrome.action.setTitle({ tabId: tabId, title: title });
  } catch (e) {}
}
// Per-tab badge is not reset on navigation by Chrome; clear it when a new page starts loading.
try {
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === "loading") { try { chrome.action.setBadgeText({ tabId: tabId, text: "" }); } catch (e) {} }
  });
} catch (e) {}

// ---------- live mode: registration ----------
function ntHash(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); }
function ntPattern(origin) { return new URL(origin).origin.replace(/:\d+$/, "") + "/*"; }   // match patterns ignore ports
function ntRegIds(origin) { const id = "nt-live-" + ntHash(origin); return [id + "-iso", id + "-main"]; }

async function ntLiveRegister(origin) {
  const pattern = ntPattern(origin);
  if (!(await chrome.permissions.contains({ origins: [pattern] }))) return { ok: false, error: "no-permission" };
  const ids = ntRegIds(origin);
  try { await chrome.scripting.unregisterContentScripts({ ids: ids }); } catch (e) {}
  await chrome.scripting.registerContentScripts([
    { id: ids[0], matches: [pattern], js: NT_LIVE_ISO, runAt: "document_idle", persistAcrossSessions: true },
    { id: ids[1], matches: [pattern], js: NT_LIVE_MAIN, runAt: "document_start", world: "MAIN", persistAcrossSessions: true }
  ]);
  const sites = (await chrome.storage.local.get(NT.KEYS.sites))[NT.KEYS.sites] || {};
  sites[origin] = { since: Date.now() };
  await chrome.storage.local.set({ [NT.KEYS.sites]: sites });
  // Start immediately in already-open tabs of this site (host permission was just granted).
  try {
    const tabs = await chrome.tabs.query({ url: [pattern] });
    for (const t of tabs) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: t.id }, files: NT_LIVE_MAIN, world: "MAIN" });
        await chrome.scripting.executeScript({ target: { tabId: t.id }, files: NT_LIVE_ISO });
      } catch (e) {}
    }
  } catch (e) {}
  return { ok: true };
}
async function ntLiveUnregister(origin) {
  try { await chrome.scripting.unregisterContentScripts({ ids: ntRegIds(origin) }); } catch (e) {}
  const sites = (await chrome.storage.local.get(NT.KEYS.sites))[NT.KEYS.sites] || {};
  delete sites[origin];
  await chrome.storage.local.set({ [NT.KEYS.sites]: sites });
  try { await chrome.permissions.remove({ origins: [ntPattern(origin)] }); } catch (e) {}   // fails harmlessly for required hosts (localhost)
  return { ok: true };
}
// Registered scripts normally persist; re-assert them on start-up / update in case Chrome dropped them.
async function ntEnsureRegistrations(force) {
  try {
    const sites = (await chrome.storage.local.get(NT.KEYS.sites))[NT.KEYS.sites] || {};
    const have = new Set((await chrome.scripting.getRegisteredContentScripts()).map(s => s.id));
    for (const origin of Object.keys(sites)) {
      if (force === true || !ntRegIds(origin).every(id => have.has(id))) await ntLiveRegister(origin);   // force: file list changed in an update
    }
  } catch (e) {}
}
// v1.4: the NudgeTrace account system was removed; delete any leftover account, session and account-scoped data.
async function ntRemoveLegacyAccounts() {
  try {
    const g = await chrome.storage.local.get(null);
    const old = Object.keys(g).filter(k => k === "nt_accounts" || k === "nt_session" || k.indexOf("nt_time:") === 0 || k.indexOf("nt_finance:") === 0);
    if (old.length) await chrome.storage.local.remove(old);
  } catch (e) {}
}
chrome.runtime.onInstalled.addListener(() => { ntRemoveLegacyAccounts(); ntEnsureRegistrations(true); ntSetupExpiry(); });
chrome.runtime.onStartup.addListener(() => { ntEnsureRegistrations(false); ntSetupExpiry(); });

// ---------- tracking history: 30-day expiry, serialised storage access, notifications ----------
let ntHistQueue = Promise.resolve();
function ntHistLock(fn) { const r = ntHistQueue.then(fn, fn); ntHistQueue = r.catch(() => {}); return r; }   // one read-modify-write at a time (live scans can overlap)
async function ntHistLoad() { return NTHistory.normalise((await chrome.storage.local.get(NT.KEYS.history))[NT.KEYS.history]); }
async function ntExpireAll() {   // drops everything older than the retention window: tracking store + IndexedDB scan log
  await ntHistLock(async () => { const s = NTHistory.prune(await ntHistLoad(), Date.now()); await chrome.storage.local.set({ [NT.KEYS.history]: s }); });
  try { await NTLog.prune(NT.RETENTION_DAYS); } catch (e) {}
  if (typeof ntTimePrune === "function") await ntTimePrune().catch(() => {});   // v1.3: same 30-day retention for time data
}
async function ntClearHistory() {
  await ntHistLock(async () => { await chrome.storage.local.remove(NT.KEYS.history); });
  try { await NTLog.clearAll(); } catch (e) {}
  await chrome.storage.local.remove(NT.KEYS.timers);
  if (typeof ntTimeClear === "function") await ntTimeClear();   // v1.3: time-per-website data is history too
}
function ntSetupExpiry() {
  try { chrome.alarms.create("nt-expire", { delayInMinutes: 1, periodInMinutes: 360 }); } catch (e) {}
  ntExpireAll().catch(() => {});
}
try { chrome.alarms.onAlarm.addListener(a => { if (a && a.name === "nt-expire") ntExpireAll().catch(() => {}); }); } catch (e) {}

let ntLastNotify = 0;
async function ntNotify(events, settings) {
  if (!events.length || settings.notify === false) return false;
  const now = Date.now();
  if (now - ntLastNotify < 30000) return false;   // at most one notification per 30 s, events are batched into it
  const txt = NTHistory.notificationText(events);
  if (!txt) return false;
  ntLastNotify = now;
  try { await chrome.notifications.create("nt-" + now, { type: "basic", iconUrl: chrome.runtime.getURL("icons/icon128.png"), title: txt.title, message: txt.message, priority: 0 }); return true; }
  catch (e) { return false; }
}
try { chrome.notifications.onClicked.addListener(id => { if (String(id).indexOf("nt-") === 0) { chrome.tabs.create({ url: chrome.runtime.getURL("report.html") }); chrome.notifications.clear(id); } }); } catch (e) {}

async function ntTrack(msg, sender, st, findings, now) {
  let u; try { u = new URL(sender.url); } catch (e) { return; }
  const domain = u.hostname.toLowerCase().replace(/^www\./, "");
  return ntHistLock(async () => {
    const r = NTHistory.recordScan(await ntHistLoad(), { domain: domain, path: u.pathname, now: now, findings: findings });
    if (r.skipped !== "no-domain") await chrome.storage.local.set({ [NT.KEYS.history]: r.store });
    await ntNotify(r.events, st);
    return r;
  });
}

// ---------- v1.4: automatic purchase detection (record only; the page text is parsed in purchase.js on the page) ----------
let ntPurchaseQueue = Promise.resolve();
async function ntPurchaseRecord(msg, sender) {
  const st = (await chrome.storage.local.get(NT.KEYS.settings))[NT.KEYS.settings] || {};
  if (st.autoPurchases === false) return;                       // user switched automatic detection off
  if (sender.tab && sender.tab.incognito) return;               // never record private windows
  const domain = NTFinance.domainOfUrl(sender.url); if (!domain) return;
  const run = async () => {
    const key = NTFinance.keyFor(NT.KEYS.finance, null);
    const store = NTFinance.normaliseMoney((await chrome.storage.local.get(key))[key]);
    const hist = (await chrome.storage.local.get(NT.KEYS.history))[NT.KEYS.history];
    const tags = NTFinance.pressureTags(hist, domain, Date.now()).concat(msg.recurring === true ? ["subscription"] : []);
    const r = NTFinance.recordPurchase(store, { domain: domain, total: msg.total, cur: msg.cur, discount: msg.discount, ref: msg.ref, unread: msg.unread === true, tags: tags }, Date.now());
    if (!r.error && !r.duplicate) { await chrome.storage.local.set({ [key]: r.store }); if (r.added) await ntBudgetCheck(r.store, st).catch(() => {}); }
  };
  const p = ntPurchaseQueue.then(run, run); ntPurchaseQueue = p.catch(() => {}); return p;
}

// v1.5: optional monthly budget (Settings). One notification per month when detected + entered expenses reach the limit.
async function ntBudgetCheck(store, st) {
  const b = NTFinance.budgetStatus(store.entries, st.budget, Date.now());
  if (!b || !b.over || st.budgetAlerted === b.month || st.notify === false) return;
  try { await chrome.notifications.create("nt-budget-" + b.month, { type: "basic", iconUrl: chrome.runtime.getURL("icons/icon128.png"), title: "Nudge Trace: monthly budget reached", message: "Spending detected this month is " + NTFinance.fmtMoney({ [b.cur]: b.spent }) + " of your " + NTFinance.fmtMoney({ [b.cur]: b.limit }) + " budget.", priority: 0 }); } catch (e) { return; }
  const cur = (await chrome.storage.local.get(NT.KEYS.settings))[NT.KEYS.settings] || {};
  await chrome.storage.local.set({ [NT.KEYS.settings]: Object.assign({}, cur, { budgetAlerted: b.month }) });
}

// ---------- local event log ----------
async function ntLogScan(msg, sender) {
  const st = (await chrome.storage.local.get(NT.KEYS.settings))[NT.KEYS.settings] || {};
  if (!st.logHistory) return;
  let domain = "";
  try { domain = new URL(sender.url).hostname.toLowerCase().replace(/^www\./, ""); } catch (e) { return; }
  const p = msg.payload || {};
  const rank = { HIGH: 1, MEDIUM: 1, LOW: 1 };
  const findings = (p.findings || []).slice(0, 60).filter(f => f && rank[f.severity]).map(f => {
    const o = {
      rule_id: f.rule || NT.PATTERN_KEYS[f.pattern] || "unknown",
      pattern: String(f.pattern || "").slice(0, 60), severity: f.severity,
      confidence: Math.max(0, Math.min(100, +f.confidence || 0)), score: Math.max(0, Math.min(100, +f.score || 0))
    };
    if (st.logText && f.text) o.text = String(f.text).slice(0, 90);
    o.ck = typeof f.ck === "string" ? f.ck.slice(0, 40) : "-";   // claim hash (numbers masked); not reversible to page text
    o.nums = Array.isArray(f.nums) ? f.nums.filter(n => typeof n === "number" && isFinite(n)).slice(0, 4) : [];
    const v = f.verify;
    if (v && v.kind === "stock" && isFinite(v.claimed) && isFinite(v.max) && (v.status === "inconsistent" || v.status === "consistent")) o.verify = { kind: "stock", status: v.status, claimed: +v.claimed, max: +v.max };
    return o;
  });
  const risk = p.risk || {};
  await NTLog.addScan({
    scan_id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), ts: Date.now(), domain: domain,
    mode: msg.mode === "live" ? "live" : "manual", risk_pct: Math.max(0, Math.min(100, +risk.pct || 0)),
    risk_level: rank[risk.level] ? risk.level : "LOW", n_findings: findings.length, ext_version: NT.EXT_VERSION
  }, findings.map(f => ({ rule_id: f.rule_id, pattern: f.pattern, severity: f.severity, confidence: f.confidence, score: f.score, text: f.text })));
  await ntTrack(msg, sender, st, findings.map(f => ({ pattern: f.pattern, rule: f.rule_id, severity: f.severity, confidence: f.confidence, ck: f.ck, nums: f.nums, verify: f.verify, text: f.text })), Date.now());
}

// ---------- message router ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string" || sender.id !== chrome.runtime.id) return;
  const tabId = sender.tab ? sender.tab.id : null;
  switch (msg.type) {
    case "nt-open-terms": chrome.tabs.create({ url: chrome.runtime.getURL("terms.html") }); return;
    case "nt-open-report": {   // v1.3: pass the current site so the "add expense / saving" form can be pre-filled
      let q = "";
      try { const d = NTFinance.domainOfUrl(sender.url); if (d) q = "?site=" + encodeURIComponent(d); } catch (e) {}
      chrome.tabs.create({ url: chrome.runtime.getURL("report.html") + q }); return;
    }
    case "nt-open-settings": {
      let q = "";
      try { q = "?site=" + encodeURIComponent(new URL(sender.url).origin); } catch (e) {}
      chrome.tabs.create({ url: chrome.runtime.getURL("settings.html") + q }); return;
    }
    case "nt-consent-accepted":
      if (tabId != null) {
        ntConsentOk().then(ok => { if (ok) chrome.scripting.executeScript({ target: { tabId: tabId }, files: NT_PANEL_FILES }).catch(() => {}); });
      }
      return;
    case "nt-scan": if (tabId == null) { sendResponse({ error: "bad-sender" }); return; } ntScanViaEngine(msg.body).then(sendResponse); return true;
    case "nt-set-token": if (tabId != null) return; chrome.storage.local.set({ [NT.KEYS.engineToken]: String(msg.token || "").slice(0, 200) }).then(() => sendResponse({ ok: true })); return true;
    case "nt-purchase": ntConsentOk().then(ok => { if (ok) ntPurchaseRecord(msg, sender).catch(() => {}); }); return;
    case "nt-live-state": ntSetBadge(tabId, msg.state || {}); return;
    case "nt-log-scan": ntConsentOk().then(ok => { if (ok) ntLogScan(msg, sender).catch(() => {}); }); return;
    case "nt-history-clear": ntClearHistory().then(() => sendResponse({ ok: true })).catch(e => sendResponse({ ok: false, error: String(e) })); return true;
    case "nt-history-expire": ntExpireAll().then(() => sendResponse({ ok: true })).catch(e => sendResponse({ ok: false, error: String(e) })); return true;
    case "nt-live-register": ntLiveRegister(msg.origin).then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e) })); return true;
    case "nt-live-unregister": ntLiveUnregister(msg.origin).then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e) })); return true;
  }
});
