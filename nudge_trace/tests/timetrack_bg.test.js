// Integration test: loads the REAL service-worker files (nt_shared, history_core, bg_extras, finance_core, timetrack) with a mocked chrome API.
// Proves: tracking is opt-in (setting + consent + "tabs" permission), counts only the active focused tab while not idle, never stores page addresses,
// caps gaps, skips private windows / non-web pages, and "Clear history" removes it.
const test = require("node:test"), assert = require("node:assert"), vm = require("node:vm"), fs = require("node:fs"), path = require("node:path");
const EXT = path.join(__dirname, "..", "nudge_trace_extension");
const clock = { t: new Date(2026, 10, 29, 10).getTime() };
class FakeDate extends Date { static now() { return clock.t; } }
function boot(storage, env) {
  const api = () => ({ addListener: () => {} });
  const chrome = {
    runtime: { id: "x", getURL: p => p, onMessage: api(), onInstalled: api(), onStartup: api() },
    storage: { local: {
      get: async k => { const o = {}; if (k == null) Object.keys(storage).forEach(n => { o[n] = JSON.parse(JSON.stringify(storage[n])); }); else (Array.isArray(k) ? k : [k]).forEach(n => { if (n in storage) o[n] = JSON.parse(JSON.stringify(storage[n])); }); return o; },
      set: async o => { Object.keys(o).forEach(n => { storage[n] = JSON.parse(JSON.stringify(o[n])); }); },
      remove: async k => { (Array.isArray(k) ? k : [k]).forEach(n => delete storage[n]); } }, onChanged: api() },
    notifications: { onClicked: api() }, alarms: { create: () => {}, get: cb => cb(undefined), onAlarm: api() },
    tabs: { onUpdated: api(), onActivated: api(), onRemoved: api(), create: () => {} }, action: {}, scripting: {},
    windows: { onFocusChanged: api(), getLastFocused: async () => env.win },
    idle: { setDetectionInterval: () => {}, onStateChanged: api(), queryState: async () => env.idle },
    permissions: { contains: async () => env.perm, onAdded: api(), onRemoved: api() }
  };
  const ctx = { chrome, console, URL, Date: FakeDate, Math, JSON, Promise, setTimeout, clearTimeout, AbortController, Object, Array, Set, Map, isFinite, parseFloat, String, Number, RegExp };
  ctx.self = ctx; vm.createContext(ctx);
  ["nt_shared.js", "history_core.js", "bg_extras.js", "finance_core.js", "timetrack.js"].forEach(f => vm.runInContext(fs.readFileSync(path.join(EXT, f), "utf8"), ctx, { filename: f }));
  return ctx;
}
const on = () => ({ nt_consent: { accepted: true, termsVersion: "2026-11-29", ts: 1 }, nt_settings: { trackTime: true } });
const winAt = url => ({ focused: true, incognito: false, type: "normal", tabs: [{ active: false, url: "https://bg.example/" }, { active: true, url: url }] });
const KEY = "nt_time", day = () => { const d = new Date(clock.t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };

test("counts the active tab, switches site, never stores the page address", async () => {
  const st = on(), env = { win: winAt("https://www.shop.in/p/shoe?id=77#x"), idle: "active", perm: true }, c = boot(st, env);
  await c.ntTimeTick();                                   // start
  clock.t += 60000; await c.ntTimeTick();                 // +60 s on shop.in
  env.win = winAt("https://news.example/story"); clock.t += 30000; await c.ntTimeTick();   // +30 s on shop.in, then switch
  clock.t += 45000; await c.ntTimeTick();                 // +45 s on news.example
  assert.deepStrictEqual(st[KEY].days[day()], { "shop.in": 90000, "news.example": 45000 });
  assert.ok(!JSON.stringify(st).includes("/p/shoe") && !JSON.stringify(st).includes("id=77"), "no page address or query stored");
});

test("opt-in: nothing without the setting, the consent or the tabs permission", async () => {
  for (const mutate of [s => { s.nt_settings = {}; }, s => { delete s.nt_consent; }, (s, e) => { e.perm = false; }]) {
    const st = on(), env = { win: winAt("https://a.example/"), idle: "active", perm: true }; mutate(st, env);
    const c = boot(st, env); await c.ntTimeTick(); clock.t += 60000; await c.ntTimeTick();
    assert.strictEqual(st[KEY], undefined); assert.strictEqual(st.nt_time_active, undefined);
  }
});

test("idle, unfocused, private and non-web windows are not counted; long gaps are capped", async () => {
  const st = on(), env = { win: winAt("https://a.example/"), idle: "active", perm: true }, c = boot(st, env);
  await c.ntTimeTick();
  env.idle = "idle"; clock.t += 60000; await c.ntTimeTick();                   // the 60 s before going idle are counted, then nothing runs
  clock.t += 600000; await c.ntTimeTick(); assert.strictEqual(st[KEY].days[day()]["a.example"], 60000);
  env.idle = "active"; env.win = Object.assign(winAt("https://b.example/"), { focused: false }); await c.ntTimeTick(); clock.t += 60000; await c.ntTimeTick();
  env.win = Object.assign(winAt("https://b.example/"), { incognito: true }); await c.ntTimeTick(); clock.t += 60000; await c.ntTimeTick();
  env.win = winAt("chrome://extensions"); await c.ntTimeTick(); clock.t += 60000; await c.ntTimeTick();
  assert.deepStrictEqual(Object.keys(st[KEY].days[day()]), ["a.example"]);
  env.win = winAt("https://c.example/"); await c.ntTimeTick(); clock.t += 3 * 3600000; await c.ntTimeTick();   // laptop slept for 3 h
  assert.strictEqual(st[KEY].days[day()]["c.example"], 120000);
});

test("clear history removes time data", async () => {
  const st = on(), env = { win: winAt("https://a.example/"), idle: "active", perm: true }, c = boot(st, env);
  await c.ntTimeTick(); clock.t += 60000; await c.ntTimeTick();                 
  assert.strictEqual(st[KEY].days[day()]["a.example"], 60000);
  await c.ntClearHistory(); assert.strictEqual(st[KEY], undefined);
});

test("retention: day buckets older than 30 days are pruned", async () => {
  const st = on(); st[KEY] = { days: { "2026-09-01": { "old.example": 1000 }, [day()]: { "new.example": 1000 } } };
  const c = boot(st, { win: null, idle: "active", perm: true }); await c.ntTimePrune();
  assert.deepStrictEqual(Object.keys(st[KEY].days), [day()]);
});
