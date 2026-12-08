// Run: node --test tests/
const test = require("node:test"), assert = require("node:assert");
const H = require("../nudge_trace_extension/history_core.js");
const D = 86400000, MIN = 60000;
const T0 = new Date(2026, 10, 10, 10, 0, 0).getTime();   // local time, so calendar-day maths is stable in any timezone
const F = (pattern, text, extra) => Object.assign({ pattern: pattern, rule: pattern.toLowerCase().replace(/ /g, "_"), severity: "MEDIUM", confidence: 70 }, H.claimInfo(text), extra || {});
const scan = (store, now, finds, path) => H.recordScan(store, { domain: "shop.in", path: path || "/p/shoe-1", now: now, findings: finds });
const only = (store) => store.pages[Object.keys(store.pages)[0]];

test("claim identity ignores numbers and timers, but not wording", () => {
  assert.strictEqual(H.claimInfo("Only 2 left in stock!").ck, H.claimInfo("Only 5 left in stock!").ck);
  assert.deepStrictEqual(H.claimInfo("Only 2 left").nums, [2]);
  assert.notStrictEqual(H.claimInfo("Only 2 left").ck, H.claimInfo("Hurry, 2 sold").ck);
  assert.deepStrictEqual(H.claimInfo("Sale ends in 09:59, 70% off").nums, [70]);   // timer is not a value
  assert.strictEqual(H.claimInfo("").ck, "-");
});

test("visits: same visit is not double counted; a gap over 30 minutes starts a new visit", () => {
  let s = H.newStore();
  const f = [F("Fake Scarcity", "Only 2 left")];
  s = scan(s, T0, f).store; s = scan(s, T0 + 10 * 1000, f.concat([F("Nagging", "Subscribe now")])).store; s = scan(s, T0 + 20 * MIN, f).store;
  assert.strictEqual(H.visitCount(only(s).obs["Fake Scarcity|" + f[0].ck]), 1);
  s = scan(s, T0 + 20 * MIN + 31 * MIN, f).store;
  assert.strictEqual(H.visitCount(only(s).obs["Fake Scarcity|" + f[0].ck]), 2);
  assert.strictEqual(only(s).visits.length, 2);
});

test("duplicate scans within 5 s are skipped, and no-domain / empty scans do not crash", () => {
  let r = scan(H.newStore(), T0, [F("Nagging", "Subscribe now")]);
  const r2 = scan(r.store, T0 + 1000, [F("Nagging", "Subscribe now")]);
  assert.strictEqual(r2.skipped, "duplicate");
  assert.strictEqual(H.recordScan(r.store, { domain: "", path: "/", now: T0, findings: [] }).skipped, "no-domain");
  assert.doesNotThrow(() => H.recordScan(null, { domain: "a.in", path: "/", now: T0, findings: null }));
  assert.doesNotThrow(() => H.recordScan({ garbage: true }, { domain: "a.in", path: "/", now: T0, findings: [{}, null, { pattern: "X" }] }));
});

test("7-day persistence: 'seen on N visits over D days', persistent needs 7+ days and 3+ visits; identical values raise confidence more", () => {
  let s = H.newStore(); const f = F("Fake Scarcity", "Only 2 left", { confidence: 70 });
  [0, 2, 4, 6].forEach(d => { s = scan(s, T0 + d * D, [f]).store; });
  const o = only(s).obs["Fake Scarcity|" + f.ck], now = T0 + 6 * D;
  assert.strictEqual(H.evidenceLine(o, now), "Seen on 4 visits over 7 days; same value every visit");
  assert.strictEqual(H.level(o, now), "persistent");
  assert.strictEqual(H.adjustedConfidence(o, now), 85);
  // 4 visits in 3 days is only "repeated"
  let s2 = H.newStore(); [0, 1, 2, 3].forEach(d => { s2 = scan(s2, T0 + d * D, [f]).store; });
  assert.strictEqual(H.level(only(s2).obs["Fake Scarcity|" + f.ck], T0 + 3 * D), "repeated");
  // varying values: not "same value every visit"
  let s3 = H.newStore(); [2, 3, 4].forEach((n, i) => { s3 = scan(s3, T0 + i * D, [F("Fake Scarcity", "Only " + n + " left")]).store; });
  assert.ok(!/same value/.test(H.evidenceLine(only(s3).obs[Object.keys(only(s3).obs)[0]], T0)));
});

test("a new pattern is never hidden and the first visit raises no events (baseline)", () => {
  const r = scan(H.newStore(), T0, [F("Fake Urgency", "Sale ends in 09:59")]);
  assert.strictEqual(r.events.length, 0);
  const rows = H.summarize(r.store, T0)[0].rows;
  assert.strictEqual(rows.length, 1); assert.strictEqual(rows[0].level, "new"); assert.strictEqual(rows[0].trend, "first visit");
});

test("scan comparison and events: persists / changed / new / disappeared on the next visit", () => {
  const A = F("Fake Scarcity", "Only 2 left"), B = F("Nagging", "Subscribe to our newsletter"), C = F("Fake Urgency", "Offer ends soon");
  let s = scan(H.newStore(), T0, [A, B]).store;
  const t1 = T0 + 2 * D;
  let r = scan(s, t1, [F("Fake Scarcity", "Only 5 left"), C]);            // A changed value, C new, B not yet seen
  const types = r.events.map(e => e.type + ":" + e.pattern).sort();
  assert.deepStrictEqual(types, ["changed:Fake Scarcity", "new:Fake Urgency"]);
  // B is only reported as disappeared once the page has been scanned for a while in this visit
  r = scan(r.store, t1 + 30 * 1000, [F("Fake Scarcity", "Only 5 left"), C, F("Visual Interference", "tiny decline")]);
  assert.deepStrictEqual(r.events.map(e => e.type + ":" + e.pattern).sort(), ["disappeared:Nagging", "new:Visual Interference"]);
  // events are not repeated on the next scan of the same visit
  r = scan(r.store, t1 + 60 * 1000, [F("Fake Scarcity", "Only 5 left"), C, F("Visual Interference", "tiny decline"), F("Misdirection", "x")]);
  assert.deepStrictEqual(r.events.map(e => e.type), ["new"]);
  const cmp = H.summarize(r.store, t1 + 60000)[0].comparison;
  assert.deepStrictEqual(cmp.gone, ["Nagging"]); assert.ok(cmp.changed.includes("Fake Scarcity")); assert.ok(cmp.new.includes("Fake Urgency"));
});

test("persists event fires on the next visit, once per visit, and 'persistent' fires once when thresholds are crossed", () => {
  const f = F("Fake Scarcity", "Only 2 left"); let s = H.newStore(), all = [];
  [0, 2, 4, 7].forEach(d => { const r = scan(s, T0 + d * D, [f]); s = r.store; all = all.concat(r.events.map(e => e.type)); });
  assert.deepStrictEqual(all, ["persists", "persists", "persists", "persistent"]);
  assert.strictEqual(all.filter(x => x === "persistent").length, 1);
  assert.strictEqual(all.filter(x => x === "persists").length, 3);
  const r = scan(s, T0 + 7 * D + 40 * 1000, [f]);                       // same visit again: nothing new to say
  assert.strictEqual(r.events.length, 0);
});

test("30-day expiry removes old observations, visits and pages; recent ones stay", () => {
  const f = F("Fake Scarcity", "Only 2 left"), g = F("Nagging", "Subscribe");
  let s = scan(H.newStore(), T0, [f]).store;
  s = H.recordScan(s, { domain: "other.in", path: "/x", now: T0 + 29 * D, findings: [g] }).store;
  s = H.prune(s, T0 + 31 * D);
  assert.strictEqual(Object.keys(s.pages).length, 1); assert.ok(s.pages["other.in/x"]);
  s = H.prune(s, T0 + 29 * D + 31 * D);
  assert.deepStrictEqual(s.pages, {});
  // an old visit of a page that is still being seen is dropped from the visit count
  let p = H.newStore(); [0, 10, 35].forEach(d => { p = scan(p, T0 + d * D, [f]).store; });
  const o = only(p).obs["Fake Scarcity|" + f.ck];
  assert.strictEqual(H.visitCount(o), 2); assert.strictEqual(H.daysSpan(o), 26);
});

test("storage cap evicts the least recently seen pages", () => {
  let s = H.newStore();
  for (let i = 0; i < H.MAX_PAGES + 5; i++) s = H.recordScan(s, { domain: "d" + i + ".in", path: "/", now: T0 + i * 1000, findings: [F("Nagging", "Subscribe")] }).store;
  assert.strictEqual(Object.keys(s.pages).length, H.MAX_PAGES); assert.ok(!s.pages["d0.in/"]);
});

test("page id strips query/fragment and masks long digit runs", () => {
  assert.strictEqual(H.cleanPath("/p/shoe?utm=1#x"), "/p/shoe");
  assert.strictEqual(H.cleanPath("/order/123456789/pay"), "/order/#/pay");
  let s = H.recordScan(H.newStore(), { domain: "a.in", path: "/p/1?token=secret", now: T0, findings: [F("Nagging", "Subscribe")] }).store;
  assert.ok(!JSON.stringify(s).includes("secret"));
  s = H.recordScan(s, { domain: "a.in", path: "/p/1?other=2", now: T0 + 40 * MIN, findings: [F("Nagging", "Subscribe")] }).store;
  assert.strictEqual(Object.keys(s.pages).length, 1);   // same product page, different query = same page
});

test("claim verification: stock vs quantity selector", () => {
  assert.strictEqual(H.stockClaim("Only 2 left in stock!"), 2); assert.strictEqual(H.stockClaim("Hurry, only 7 pieces remaining"), 7); assert.strictEqual(H.stockClaim("Free delivery"), null);
  const mk = (tag, attrs, opts) => ({ tagName: tag, id: attrs.id || "", name: attrs.name || "", className: "", options: opts, getAttribute: n => attrs[n] || "" });
  const doc = els => ({ querySelectorAll: () => els });
  assert.strictEqual(H.readQtyMax(doc([mk("SELECT", { name: "quantity" }, [{ value: "1" }, { value: "2" }, { value: "10" }])])), 10);
  assert.strictEqual(H.readQtyMax(doc([mk("INPUT", { id: "qty", max: "6" })])), 6);
  assert.strictEqual(H.readQtyMax(doc([mk("SELECT", { name: "size" }, [{ value: "9" }])])), null);   // not a quantity control
  assert.strictEqual(H.readQtyMax({ querySelectorAll: () => { throw new Error("x"); } }), null);
  assert.deepStrictEqual(H.verifyStock(2, 10), { kind: "stock", status: "inconsistent", claimed: 2, max: 10 });
  assert.strictEqual(H.verifyStock(5, 5).status, "consistent");
  assert.strictEqual(H.verifyStock(2, null), null);          // cannot be tested: no verdict
  assert.match(H.stockFinding(H.verifyStock(2, 10), "Only 2 left").short, /Possible false scarcity/);
  const s = scan(H.newStore(), T0, [F("Fake Scarcity", "Only 2 left", { verify: H.verifyStock(2, 10) })]).store;
  assert.strictEqual(H.summarize(s, T0)[0].rows[0].verify.status, "inconsistent");
});

test("notification text batches events and uses cautious wording", () => {
  assert.strictEqual(H.notificationText([]), null);
  const t = H.notificationText([{ type: "disappeared", pattern: "Nagging", domain: "a.in", line: "" }, { type: "new", pattern: "Fake Urgency", domain: "a.in", line: "Seen on 1 visit over 1 day" }]);
  assert.match(t.title, /2 changes on a\.in/); assert.match(t.message, /New: possible fake urgency/); assert.doesNotMatch(t.message, /illegal|definite|scam/i);
});
