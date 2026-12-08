const test = require("node:test"), assert = require("node:assert");
const A = require("../nudge_trace_extension/analytics.js");
const T0 = new Date(2026, 10, 18, 12).getTime(), D = 86400000;
const scan = (id, dom, ts, risk) => ({ scan_id: id, domain: dom, ts: ts, mode: "live", risk_pct: risk, risk_level: "LOW", n_findings: 0, ext_version: "1.1" });
const fnd = (sid, dom, ts, rule, score, sev) => ({ scan_id: sid, domain: dom, ts: ts, rule_id: rule, score: score, severity: sev, confidence: 80, pattern: rule });

test("domain score: noisy-OR, repeated banner in one scan counts once, clean domain scores 0", () => {
  const scans = [scan("a", "shop.in", T0, 60), scan("b", "shop.in", T0 + 1, 10), scan("c", "shop.in", T0 + 2, 10), scan("d", "ok.in", T0, 0)];
  const fs = [fnd("a", "shop.in", T0, "fake_urgency", 70, "MEDIUM"), fnd("a", "shop.in", T0, "fake_urgency", 90, "HIGH"), fnd("b", "shop.in", T0 + 1, "fake_urgency", 70, "MEDIUM")];
  const r = A.domainScores(scans, fs);
  const s = r.find(x => x.domain === "shop.in");
  // rule share = 2/3, mean of per-scan max = (0.9+0.7)/2 = 0.8  -> DPS = 100*(1-(1-0.6667*0.8)) = 53
  assert.strictEqual(s.dps, 53); assert.strictEqual(s.n_scans, 3); assert.strictEqual(s.low_sample, false);
  assert.strictEqual(r.find(x => x.domain === "ok.in").dps, 0); assert.strictEqual(r.find(x => x.domain === "ok.in").low_sample, true);
});
test("pressure tactics counts distinct domain/rule/day with MEDIUM+ only", () => {
  const fs = [fnd("a", "x", T0 - D, "fake_urgency", 70, "MEDIUM"), fnd("b", "x", T0 - D + 5, "fake_urgency", 70, "MEDIUM"), fnd("c", "x", T0 - 2 * D, "fake_urgency", 70, "MEDIUM"), fnd("d", "x", T0 - D, "nagging", 40, "LOW"), fnd("e", "y", T0 - 10 * D, "sneaking", 80, "HIGH")];
  const p = A.pressureTactics(fs, T0);
  assert.strictEqual(p.current, 2); assert.strictEqual(p.previous, 1);
});
test("wilson interval sane; weekly trend buckets", () => {
  const [lo, hi] = A.wilson(3, 10); assert.ok(lo < 0.3 && hi > 0.3 && lo >= 0 && hi <= 1);
  assert.deepStrictEqual(A.wilson(0, 0), [0, 0]);
  const t = A.weeklyTrend([scan("a", "x", T0, 40), scan("b", "x", T0 + 1000, 20), scan("c", "x", T0 + 8 * D, 10)]);
  assert.strictEqual(t.length, 2); assert.strictEqual(t[0].mean_risk, 30);
});
test("CSV neutralises formula injection and quotes", () => {
  const csv = A.toCSV([{ a: "=HYPERLINK(1)", b: 'he said "hi", ok' }], ["a", "b"]);
  assert.match(csv, /'=HYPERLINK/); assert.match(csv, /"he said ""hi"", ok"/);
});
test("aggregate export: suppresses small cells, no ids, no urls, coarse time", () => {
  const scans = [], fs = [];
  for (let i = 0; i < 6; i++) { scans.push(scan("s" + i, "big.in", T0 + i, 50)); if (i < 5) fs.push(fnd("s" + i, "big.in", T0 + i, "fake_urgency", 72, "MEDIUM")); if (i < 2) fs.push(fnd("s" + i, "big.in", T0 + i, "nagging", 50, "LOW")); }
  for (let i = 0; i < 3; i++) scans.push(scan("t" + i, "small.in", T0, 10));
  const out = A.aggregateExport(scans, fs, T0);
  assert.strictEqual(out.domains.length, 1); assert.strictEqual(out.domains[0].domain, "big.in");
  assert.ok(out.domains[0].rules.fake_urgency); assert.ok(!out.domains[0].rules.nagging);          // 2 < k=5 suppressed
  const j = JSON.stringify(out); assert.ok(!/scan_id|ts"|http/.test(j)); assert.match(out.week, /^\d{4}-W\d{2}$/);
});
