// Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const C = require("../nudge_trace_extension/live_core.js");
const golden = require("./golden_python.json");

test("severity formula matches Python compute_severity (60 golden vectors)", () => {
  golden.severity.forEach(v => {
    const s = C.severityScore(v.conf, v.weight, v.prom);
    assert.strictEqual(s, v.score, JSON.stringify(v));
    assert.strictEqual(C.level(s), v.level);
  });
});

test("risk formula matches Python compute_risk (60 golden vectors)", () => {
  golden.risk.forEach(v => {
    const r = C.risk(v.findings);
    assert.strictEqual(r.pct, v.pct, JSON.stringify(v));
    assert.strictEqual(r.level, v.level);
  });
});

test("fingerprint ignores ticking timers and scroll position, but not real text changes", () => {
  const base = { tag: "span", text: "Flash sale ends in 00:09:59", font_px: 16, font_weight: 700, color: "rgb(220,38,38)", bg: "rgb(255,255,255)", opacity: 1, position: "static", z_index: 0, x: 10, y: 500 };
  const tick = Object.assign({}, base, { text: "Flash sale ends in 00:09:58", y: 120 });
  assert.strictEqual(C.fingerprint(base), C.fingerprint(tick));
  const disc = Object.assign({}, base, { text: "\u20b91,999 \u20b94,999 70% OFF" });
  const disc2 = Object.assign({}, disc, { text: "\u20b91,999 \u20b94,999 60% OFF" });
  assert.notStrictEqual(C.fingerprint(disc), C.fingerprint(disc2));      // digits outside timers MUST matter (arithmetic check)
  assert.notStrictEqual(C.fingerprint(base), C.fingerprint(Object.assign({}, base, { checked: true })));
});

test("scheduler: debounce, max-wait, min-interval and per-minute cap", () => {
  let t = 0, nextId = 1; const timers = new Map(); let runs = 0;
  const api = { now: () => t, setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: t + ms }); return id; }, clearTimeout: id => timers.delete(id) };
  const advance = ms => { const end = t + ms; for (;;) { const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; t = due[1].at; timers.delete(due[0]); due[1].fn(); } t = end; };
  const s = C.createScheduler(() => runs++, Object.assign({ delay: 700, maxWait: 3000, minInterval: 2500, perMinute: 3 }, api));
  s.request(); advance(500); s.request(); advance(500); s.request();    // bursts collapse
  advance(699); assert.strictEqual(runs, 0); advance(2); assert.strictEqual(runs, 1);
  // constant churn: still runs at least every maxWait (but never faster than minInterval)
  for (let i = 0; i < 20; i++) { s.request(); advance(400); }
  assert.ok(runs >= 2 && runs <= 4, "runs=" + runs);
  // per-minute cap: no more than 3 runs inside any 60 s window
  const before = runs; t = 100000; for (let i = 0; i < 40; i++) { s.request(); advance(1000); }
  assert.ok(runs - before <= 3 + 1, "cap exceeded: " + (runs - before));
});

test("timerSeconds ignores clock times and parses countdowns", () => {
  assert.strictEqual(C.timerSeconds("Flash sale ends in 00:09:59"), 599);
  assert.strictEqual(C.timerSeconds("Offer ends in 09:59"), 599);
  assert.strictEqual(C.timerSeconds("Delivery by 10:30 AM"), null);
  assert.strictEqual(C.timerSeconds("No timer here"), null);
  assert.strictEqual(C.fmtSeconds(599), "09:59");
});

test("in-page timer tracker: jump-up and static", () => {
  const tr = new C.TimerTracker();
  [[0, 599], [30000, 569], [60000, 539]].forEach(([t, s]) => tr.sample("a", s, t));
  assert.strictEqual(tr.verdict("a"), null);                 // a normal countdown is NOT flagged
  tr.sample("a", 599, 61000);                                // restarts at the top again
  assert.strictEqual(tr.verdict("a").kind, "jump_up");
  const st = new C.TimerTracker();
  [0, 15000, 31000, 45000].forEach(t => st.sample("b", 300, t));
  assert.strictEqual(st.verdict("b").kind, "static");
});

test("cross-reload comparison: real deadline vs restart-on-load", () => {
  const mem = { lastS: 599, lastT: 0, resets: 0 };
  assert.strictEqual(C.compareWithMemory(null, 599, 1000).status, "first");
  assert.strictEqual(C.compareWithMemory(mem, 599, 20000).status, "too_soon");
  assert.strictEqual(C.compareWithMemory(mem, 599 - 180, 180000).status, "consistent");   // 3 min later it shows 3 min less: honest
  const r = C.compareWithMemory(mem, 598, 180000);                                          // 3 min later it shows ~the same: restarted
  assert.strictEqual(r.status, "restarted"); assert.strictEqual(r.resets, 1);
  assert.strictEqual(C.compareWithMemory({ lastS: 100, lastT: 0, resets: 1 }, 599, 300000).resets, 2);  // expired, yet it is back
});

test("timer findings are cautious and capped", () => {
  const low = C.timerFinding({ text: "Ends in 09:58", level: "LOW", reason: "it showed about the same time again after a reload", kind: "reload" });
  const med = C.timerFinding({ text: "Ends in 09:58", level: "MEDIUM", reason: "x", kind: "jump_up" });
  assert.strictEqual(low.severity, "LOW"); assert.ok(low.score <= 59); assert.match(low.short, /^Possible/);
  assert.strictEqual(med.severity, "MEDIUM"); assert.strictEqual(med.source, "temporal");
});

test("price watcher: only reports a real change inside the arm window, once", () => {
  assert.strictEqual(C.parsePrice("\u20b9 1,23,456.50 incl. taxes"), 123456.5);
  assert.strictEqual(C.parsePrice("Rs. 999"), 999);
  const w = new C.PriceWatcher(8000);
  w.arm("Add to cart", { p1: 1299, p2: 50 }, 0);
  assert.deepStrictEqual(w.check({ p1: 1299, p2: 50 }, 1000), []);
  const ch = w.check({ p1: 1499, p2: 50 }, 2000);
  assert.strictEqual(ch.length, 1); assert.strictEqual(ch[0].before, 1299);
  assert.strictEqual(w.check({ p1: 1599 }, 3000).length, 0);            // each key reported once per click
  assert.strictEqual(w.check({ p1: 9999 }, 9000).length, 0);            // outside the window
  const f = C.priceFinding(ch[0], "\u20b91,499", "#p1");
  assert.strictEqual(f.severity, "LOW"); assert.match(f.short, /^Possible price change/);
});

test("mergeFindings dedupes text matches, keeps temporal rows, sorts by score", () => {
  const L = [
    { pattern: "Fake Urgency", text: "Flash sale ends in 00:09:59", confidence: 82, score: 70, severity: "MEDIUM" },
    { pattern: "Fake Urgency", text: "Flash sale ends in 00:09:59 - hurry", confidence: 70, score: 68, severity: "MEDIUM" },
    { pattern: "Fake Urgency", text: "Flash sale ends in 00:09:59", confidence: 85, score: 72, severity: "MEDIUM", source: "temporal" },
    { pattern: "Sneaking", text: "Convenience fee", confidence: 60, score: 80, severity: "HIGH" }
  ];
  const m = C.mergeFindings(L);
  assert.strictEqual(m.length, 3);
  assert.strictEqual(m[0].pattern, "Sneaking");
});

test("LRU evicts oldest", () => {
  const c = new C.LRU(2); c.set("a", 1); c.set("b", 2); c.get("a"); c.set("c", 3);
  assert.ok(c.has("a") && c.has("c") && !c.has("b"));
});
