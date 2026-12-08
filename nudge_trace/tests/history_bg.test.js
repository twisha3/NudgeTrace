// Integration test: loads the REAL service-worker files (nt_shared, history_core, bg_extras) in a sandbox with a mocked chrome API.
// Proves: scans flow message -> history store -> notification, across "browser sessions" (store survives a worker restart), 30-day expiry, clear.
const test = require("node:test"), assert = require("node:assert"), vm = require("node:vm"), fs = require("node:fs"), path = require("node:path");
const EXT = path.join(__dirname, "..", "nudge_trace_extension");
const D = 86400000;

const clock = { t: Date.now() };
class FakeDate extends Date { static now() { return clock.t; } }
function boot(storage) {
  const notes = [], listeners = {}, alarms = [], log = { scans: [] };
  const api = (name) => ({ addListener: fn => { listeners[name] = fn; } });
  const chrome = {
    runtime: { id: "x", getURL: p => "chrome-extension://x/" + p, onMessage: api("msg"), onInstalled: api("inst"), onStartup: api("start") },
    storage: { local: {
      get: async k => { const o = {}; (Array.isArray(k) ? k : [k]).forEach(n => { if (n in storage) o[n] = JSON.parse(JSON.stringify(storage[n])); }); return o; },
      set: async o => { Object.keys(o).forEach(n => { storage[n] = JSON.parse(JSON.stringify(o[n])); }); },
      remove: async k => { (Array.isArray(k) ? k : [k]).forEach(n => delete storage[n]); } } },
    notifications: { create: async (id, o) => { notes.push(o); }, onClicked: api("click"), clear: () => {} },
    alarms: { create: (n, o) => alarms.push(Object.assign({ name: n }, o)), onAlarm: api("alarm") },
    tabs: { onUpdated: api("tabs"), create: () => {} }, action: {}, scripting: {}, permissions: {}
  };
  const ctx = { chrome, console, URL, Date: FakeDate, Math, JSON, Promise, setTimeout, clearTimeout, AbortController, fetch: async () => { throw new Error("no net"); } };
  ctx.self = ctx; vm.createContext(ctx);
  ctx.NTLog = { addScan: async (s, f) => { log.scans.push(s); }, prune: async d => { log.pruned = d; }, clearAll: async () => { log.scans.length = 0; log.cleared = true; } };
  ["nt_shared.js", "history_core.js", "bg_extras.js"].forEach(f => vm.runInContext(fs.readFileSync(path.join(EXT, f), "utf8"), ctx, { filename: f }));
  const send = (msg, url) => new Promise(res => { const r = listeners.msg(msg, { id: "x", url: url, tab: { id: 1 } }, res); if (r !== true) setTimeout(res, 30); });
  return { ctx, notes, alarms, log, send, listeners };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const scanMsg = (findings) => ({ type: "nt-log-scan", mode: "live", payload: { findings: findings, risk: { pct: 40, level: "MEDIUM" } } });
const fnd = (pattern, rule, text, extra) => Object.assign({ pattern, rule, severity: "MEDIUM", confidence: 70, score: 66 }, require("../nudge_trace_extension/history_core.js").claimInfo(text), extra || {});
const consent = () => ({ nt_consent: { accepted: true, termsVersion: "2026-11-29", ts: 1 }, nt_settings: { logHistory: true, logText: false } });

test("history is off by default and without consent nothing is stored", async () => {
  const st = { nt_settings: { logHistory: true } };   // no consent
  const b = boot(st); await b.send(scanMsg([fnd("Fake Scarcity", "fake_scarcity", "Only 2 left")]), "https://shop.in/p/1");
  assert.strictEqual(st.nt_history, undefined);
  const st2 = { nt_consent: consent().nt_consent };   // consent, history off
  const b2 = boot(st2); await b2.send(scanMsg([fnd("Fake Scarcity", "fake_scarcity", "Only 2 left")]), "https://shop.in/p/1");
  assert.strictEqual(st2.nt_history, undefined);
});

test("scan -> stored observation (no page text, no query string), visit counted across worker restarts, notification on change", async () => {
  const st = consent(); let b = boot(st);
  const base = new Date(2026, 10, 10, 10).getTime();
  clock.t = base;
  await b.send(scanMsg([fnd("Fake Scarcity", "fake_scarcity", "Only 2 left")]), "https://www.shop.in/p/shoe?utm=abc#frag");
  assert.ok(st.nt_history, "history stored");
  assert.ok(!JSON.stringify(st.nt_history).includes("utm=abc") && !/Only 2 left/.test(JSON.stringify(st.nt_history)), "no query string, no page text");
  assert.strictEqual(b.notes.length, 0, "first visit is a baseline: no notification");
  // 2 days later, new browser session (fresh worker, same storage): value changed -> notification
  clock.t = base + 2 * D;
  b = boot(st);
  await b.send(scanMsg([fnd("Fake Scarcity", "fake_scarcity", "Only 5 left")]), "https://shop.in/p/shoe");
  const sum = b.ctx.NTHistory.summarize(st.nt_history, base + 2 * D);
  assert.strictEqual(sum.length, 1); assert.strictEqual(sum[0].domain, "shop.in"); assert.strictEqual(sum[0].rows[0].visits, 2); assert.strictEqual(sum[0].rows[0].days, 3);
  assert.strictEqual(b.notes.length, 1); assert.match(b.notes[0].title, /Changed on shop\.in/); assert.match(b.notes[0].iconUrl, /icons\/icon128\.png$/);
  assert.ok(require("fs").existsSync(path.join(EXT, "icons", "icon128.png")), "icon file exists");
});

test("notifications can be switched off and are rate limited", async () => {
  const st = consent(); st.nt_settings.notify = false;
  clock.t = Date.now(); const b = boot(st); const base = clock.t - 3 * D;
  const H = b.ctx.NTHistory; st.nt_history = H.recordScan(H.newStore(), { domain: "shop.in", path: "/p/1", now: base, findings: [Object.assign({ pattern: "Nagging", rule: "nagging", severity: "LOW", confidence: 50 }, H.claimInfo("Subscribe"))] }).store;
  await b.send(scanMsg([fnd("Fake Urgency", "fake_urgency", "Offer ends soon")]), "https://shop.in/p/1");
  assert.strictEqual(b.notes.length, 0, "notify=false");
  st.nt_settings.notify = true;
  await b.send(scanMsg([fnd("Fake Urgency", "fake_urgency", "Offer ends soon"), fnd("Misdirection", "misdirection", "Skip")]), "https://shop.in/p/1");
  await b.send(scanMsg([fnd("Fake Urgency", "fake_urgency", "Offer ends soon"), fnd("Misdirection", "misdirection", "Skip"), fnd("Sneaking", "sneaking", "fee")]), "https://shop.in/p/1");
  assert.strictEqual(b.notes.length, 1, "second notification within 30 s is suppressed");
});

test("expiry: old records are removed by the expire message / alarm; Clear History removes everything", async () => {
  const st = consent(); const b = boot(st); const H = b.ctx.NTHistory;
  clock.t = Date.now(); const old = clock.t - 40 * D;
  st.nt_history = H.recordScan(H.newStore(), { domain: "old.in", path: "/", now: old, findings: [Object.assign({ pattern: "Nagging", rule: "nagging", severity: "LOW", confidence: 50 }, H.claimInfo("Subscribe"))] }).store;
  st.nt_history.pages["old.in/"].obs[Object.keys(st.nt_history.pages["old.in/"].obs)[0]].last = old;   // force-store an old record, bypassing the prune inside recordScan
  assert.ok(Object.keys(st.nt_history.pages).length === 1);
  await b.send({ type: "nt-history-expire" });
  assert.deepStrictEqual(st.nt_history.pages, {}); assert.strictEqual(b.log.pruned, 30);
  assert.ok(b.alarms.length === 0);   // alarm is created on install/startup:
  b.listeners.start(); await wait(20);
  assert.strictEqual(b.alarms[0].name, "nt-expire");
  await b.send(scanMsg([fnd("Nagging", "nagging", "Subscribe")]), "https://a.in/x");
  assert.ok(st.nt_history && Object.keys(st.nt_history.pages).length === 1);
  st.nt_timer_memory = { x: 1 };
  const r = await b.send({ type: "nt-history-clear" });
  assert.strictEqual(r.ok, true); assert.strictEqual(st.nt_history, undefined); assert.strictEqual(st.nt_timer_memory, undefined); assert.strictEqual(b.log.cleared, true);
});

test("overlapping live scans do not lose updates (serialised read-modify-write)", async () => {
  const st = consent(); const b = boot(st);
  await Promise.all([1, 2, 3, 4, 5].map(i => b.send(scanMsg([fnd("Nagging", "nagging", "Subscribe " + "x".repeat(i))]), "https://shop.in/p/" + i)));
  assert.strictEqual(Object.keys(st.nt_history.pages).length, 5);
});

test("malformed messages and corrupt stored history do not throw", async () => {
  const st = consent(); st.nt_history = "corrupt"; const b = boot(st);
  await b.send({ type: "nt-log-scan", mode: "live", payload: null }, "https://shop.in/");
  await b.send(scanMsg([{ pattern: "X", severity: "HIGH", confidence: "NaN", ck: { evil: 1 }, nums: ["a", 3, Infinity], verify: { kind: "stock", claimed: "x" } }]), "https://shop.in/");
  await b.send(scanMsg([fnd("Nagging", "nagging", "Subscribe")]), "not a url");
  assert.ok(st.nt_history.pages);
});
