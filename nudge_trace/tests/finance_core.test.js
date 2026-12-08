// Unit tests for time / expenses / savings logic (finance_core.js).  node --test tests/finance_core.test.js
const test = require("node:test"), assert = require("node:assert");
const F = require("../nudge_trace_extension/finance_core.js");
const D = 86400000, NOW = new Date(2026, 10, 29, 15, 0).getTime();

test("website names are normalised, page addresses are never kept", () => {
  assert.strictEqual(F.cleanDomain("https://www.Amazon.in/dp/B0?tag=x#y"), "amazon.in");
  assert.strictEqual(F.cleanDomain("myntra.com:8080/x"), "myntra.com");
  assert.strictEqual(F.cleanDomain("not a site"), ""); assert.strictEqual(F.cleanDomain("<script>"), ""); assert.strictEqual(F.cleanDomain(""), "");
  assert.strictEqual(F.domainOfUrl("https://www.flipkart.com/cart?x=1"), "flipkart.com");
  assert.strictEqual(F.domainOfUrl("chrome://extensions"), ""); assert.strictEqual(F.domainOfUrl("chrome-extension://abc/report.html"), ""); assert.strictEqual(F.domainOfUrl("about:blank"), "");
});

test("time: accumulates per website and day, one segment is capped, junk is dropped", () => {
  const s = F.normaliseTime(null);
  F.addTime(s, "a.com", 60000, NOW); F.addTime(s, "a.com", 30000, NOW); F.addTime(s, "b.com", 5 * 3600 * 1000, NOW);   // 5 h gap (sleep) must count as at most MAX_GAP_MS
  assert.strictEqual(s.days[F.dayKey(NOW)]["a.com"], 90000); assert.strictEqual(s.days[F.dayKey(NOW)]["b.com"], F.MAX_GAP_MS);
  F.addTime(s, "bad domain", 1000, NOW); F.addTime(s, "c.com", -5, NOW); F.addTime(s, "c.com", NaN, NOW);
  assert.deepStrictEqual(Object.keys(s.days[F.dayKey(NOW)]).sort(), ["a.com", "b.com"]);
  const n = F.normaliseTime({ days: { "2026-11-29": { "x.com": 1000, "y y": 5, "z.com": -1 }, "junk": { "q.com": 5 } } });
  assert.deepStrictEqual(n.days, { "2026-11-29": { "x.com": 1000 } });
});

test("time: range, ordering, retention", () => {
  const s = F.normaliseTime(null);
  F.addTime(s, "a.com", 60000, NOW); F.addTime(s, "b.com", 90000, NOW - 3 * D); F.addTime(s, "a.com", 60000, NOW - 40 * D);
  assert.deepStrictEqual(Array.from(F.timeByDomain(s, NOW).keys()), ["a.com"]);
  const w = F.timeByDomain(s, NOW - 6 * D); assert.deepStrictEqual(Array.from(w.keys()), ["b.com", "a.com"]); assert.strictEqual(w.get("a.com").ms, 60000);
  assert.strictEqual(F.timeByDomain(s, 0).get("a.com").ms, 120000);
  F.pruneTime(s, NOW, 30); assert.strictEqual(F.timeByDomain(s, 0).get("a.com").ms, 60000);
  assert.strictEqual(F.fmtDuration(0), "0m"); assert.strictEqual(F.fmtDuration(20000), "<1m"); assert.strictEqual(F.fmtDuration(125 * 60000), "2h 05m"); assert.strictEqual(F.fmtDuration(59 * 60000), "59m");
});

test("entries are validated; nothing is accepted that the user did not type", () => {
  const ok = { domain: "https://www.Amazon.in/x", kind: "expense", amount: "1,299.50", cur: "INR", date: "2026-11-29", note: "  shoes   ", basis: "entered" };
  const r = F.addEntry(F.normaliseMoney(null), ok, NOW); assert.ok(r.entry);
  assert.deepStrictEqual([r.entry.domain, r.entry.amount, r.entry.note, r.entry.basis], ["amazon.in", 1299.5, "shoes", "entered"]);
  const bad = o => F.cleanEntry(Object.assign({}, ok, o), NOW).error;
  assert.ok(bad({ domain: "" })); assert.ok(bad({ kind: "refund" })); assert.ok(bad({ amount: "0" })); assert.ok(bad({ amount: "-5" })); assert.ok(bad({ amount: "abc" }));
  assert.ok(bad({ amount: "1e12" })); assert.ok(bad({ cur: "XXX" })); assert.ok(bad({ date: "2026-12-30" }), "future date"); assert.ok(bad({ date: "yesterday" }));
  assert.strictEqual(F.cleanEntry(Object.assign({}, ok, { basis: "whatever" }), NOW).entry.basis, "entered", "only an explicit estimate flag makes it an estimate");
  assert.strictEqual(F.cleanEntry(Object.assign({}, ok, { basis: "estimate", note: "x".repeat(500) }), NOW).entry.note.length, 120);
  assert.strictEqual(F.normaliseMoney({ entries: [r.entry, { domain: "bad", kind: "x" }, null] }).entries.length, 1);
});

test("expenses and savings per website: entered and estimated are never mixed, currencies are never mixed", () => {
  let st = F.normaliseMoney(null);
  const add = o => { const r = F.addEntry(st, Object.assign({ domain: "a.com", kind: "expense", cur: "INR", date: "2026-11-29", basis: "entered" }, o), NOW); assert.ok(r.entry, r.error); };
  add({ amount: 100 }); add({ amount: 50.25 }); add({ amount: 40, basis: "estimate" }); add({ amount: 10, cur: "USD" }); add({ amount: 70, domain: "b.com", kind: "saving" }); add({ amount: 5, domain: "b.com", kind: "saving", basis: "estimate" });
  add({ amount: 999, date: "2026-09-01" });   // outside a 7-day window
  const e = F.moneyByDomain(st.entries, "expense", NOW - 6 * D), s = F.moneyByDomain(st.entries, "saving", NOW - 6 * D);
  assert.deepStrictEqual(e.get("a.com"), { detected: {}, entered: { INR: 150.25, USD: 10 }, estimate: { INR: 40 }, n: 4 });
  assert.strictEqual(e.has("b.com"), false, "savings are not expenses"); assert.deepStrictEqual(s.get("b.com"), { detected: {}, entered: { INR: 70 }, estimate: { INR: 5 }, n: 2 });
  const tot = F.moneyTotal(st.entries, "expense", NOW - 6 * D); assert.deepStrictEqual(tot.entered, { INR: 150.25, USD: 10 }); assert.strictEqual(F.moneyTotal(st.entries, "expense", 0).entered.INR, 1149.25);
  assert.strictEqual(F.fmtMoney({ INR: 1200, USD: 10 }), "\u20b91,200.00 + $10.00"); assert.strictEqual(F.fmtMoney({}), "-");
  st = F.removeEntry(st, st.entries[0].id); assert.strictEqual(st.entries.length, 6);
});

test("each profile has its own storage key", () => { assert.strictEqual(F.keyFor("nt_time", null), "nt_time"); assert.strictEqual(F.keyFor("nt_time", "u1"), "nt_time:u1"); });


const P = require("../nudge_trace_extension/purchase_core.js");
test("purchase detection: order total, discount, currency, order ref; not a confirmation page -> nothing", () => {
  const page = { url: "https://shop.example/order/confirmation", title: "Thank you for your order", text: "Thank you for your order\nOrder ID: OD123456789\nItems total\t₹1,999.00\nDiscount\t-₹300.00\nDelivery\tFree\nOrder Total\t₹1,699.00\nYou saved ₹300.00 on this order" };
  const r = P.extract(page); assert.strictEqual(r.ok, true); assert.deepStrictEqual([r.total, r.cur, r.discount, r.ref], [1699, "INR", 300, "OD123456789"]);
  assert.strictEqual(P.extract({ url: "https://shop.example/cart", title: "Cart", text: "Cart\nTotal ₹500" }).reason, "not-confirmation");
  assert.strictEqual(P.extract({ url: "https://shop.example/order/success", title: "", text: "Order placed. We will email you." }).reason, "amount-unavailable");
  assert.deepStrictEqual(P.findMoney("Total $1,234.50"), { cur: "USD", amount: 1234.5 }); assert.deepStrictEqual(P.findMoney("Total €1.234,50"), { cur: "EUR", amount: 1234.5 });
  assert.strictEqual(P.extract({ url: "https://s.example/thank-you", title: "", text: "Thank you for your order\nTotal savings £5.00\nSubtotal £50.00\nTotal £45.00" }).discount, 5);
});
test("recordPurchase: expense + saving recorded once, labelled detected; unreadable pages counted; no duplicates", () => {
  const NOW = new Date(2026, 10, 29, 12).getTime(), st = F.normaliseMoney(null), p = { domain: "https://www.shop.example/x", total: 1699, cur: "INR", discount: 300, ref: "OD1" };
  const r = F.recordPurchase(st, p, NOW); assert.strictEqual(r.added.length, 2); assert.ok(st.entries.every(e => e.basis === "detected" && e.domain === "shop.example"));
  assert.strictEqual(F.recordPurchase(st, p, NOW).duplicate, true); assert.strictEqual(st.entries.length, 2);
  assert.deepStrictEqual(F.moneyByDomain(st.entries, "expense", 0).get("shop.example"), { detected: { INR: 1699 }, entered: {}, estimate: {}, n: 1 });
  F.recordPurchase(st, { domain: "other.example", unread: true }, NOW); assert.strictEqual(F.normaliseMoney(JSON.parse(JSON.stringify(st))).unread["other.example"], 1);
  assert.ok(F.recordPurchase(st, { domain: "a.example", total: -5, cur: "INR" }, NOW).error, "invalid amount is not recorded");
});

test("v1.5: pressure tag from history, subscription wording, budget status, CSV, chart data", () => {
  const NOW = new Date(2026, 10, 29, 12).getTime(), hist = { pages: { "s.example/x": { domain: "s.example", obs: { k: { rule: "fake_urgency", severity: "HIGH", last: NOW - 3600000 } } } } };
  assert.deepStrictEqual(F.pressureTags(hist, "s.example", NOW), ["pressure"]); assert.deepStrictEqual(F.pressureTags(hist, "other.example", NOW), []);
  assert.deepStrictEqual(F.pressureTags(hist, "s.example", NOW + 2 * 86400000), [], "old flags do not count");
  assert.strictEqual(require("../nudge_trace_extension/purchase_core.js").extract({ url: "https://s.example/order/success", title: "", text: "Thank you for your order\nYour free trial ends soon and renews monthly\nOrder Total $9.99" }).recurring, true);
  const st = F.normaliseMoney(null); F.recordPurchase(st, { domain: "s.example", total: 500, cur: "INR", discount: 50, ref: "A1", tags: ["pressure", "subscription", "bogus"] }, NOW);
  assert.deepStrictEqual(st.entries[0].tags, ["pressure", "subscription"]);
  assert.deepStrictEqual([F.budgetStatus(st.entries, { amount: 400, cur: "INR" }, NOW).over, F.budgetStatus(st.entries, { amount: 900, cur: "INR" }, NOW).over, F.budgetStatus(st.entries, null, NOW)], [true, false, null]);
  assert.strictEqual(F.mainCurrency(st.entries, 0), "INR"); assert.deepStrictEqual(F.byDay(st.entries, "expense", "INR", 0), { "2026-11-29": 500 });
  assert.match(F.entriesCSV(st.entries), /^date,domain,kind,amount,cur,basis,tags,note\r\n"2026-11-29","s\.example"/);
});
