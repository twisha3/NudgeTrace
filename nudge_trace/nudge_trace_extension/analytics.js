/* Nudge Trace - analytics for "My Shopping Report" (pure functions; browser + Node).
 * Inputs are the local event-log rows (see eventlog.js). All formulas are documented in docs/NUDGE_TRACE_PLAN.md section 6.
 *
 *  scanPressure(scan)   = sum over DISTINCT rule_id in the scan of ( max score of that rule / 100 )
 *  domain score (DPS)   = 100 * ( 1 - PRODUCT_k ( 1 - f_k * m_k ) )          noisy-OR, bounded 0..100
 *       f_k = share of this domain's scans in which rule k appeared,  m_k = mean over those scans of (max score of k)/100
 *  pressure tactics     = number of distinct (domain, rule_id, calendar day) with severity >= MEDIUM in the last 7 days   (an ESTIMATE of possible tactics)
 * LIMITS: depends on which pages the user visits (checkout pages inflate it); detector precision is unknown (false alarms count);
 *         not comparable between users; small samples are flagged, and a Wilson interval is given for "share of scans with a MEDIUM+ finding".
 */
(function (g) {
  "use strict";
  const A = {};
  const DAY = 86400000;
  const r2 = x => Math.round(x * 100) / 100;

  A.dayKey = ts => { const d = new Date(ts); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  A.weekStart = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };   // Monday, local time
  A.isoWeek = ts => { const d = new Date(Date.UTC(new Date(ts).getFullYear(), new Date(ts).getMonth(), new Date(ts).getDate())); const day = d.getUTCDay() || 7; d.setUTCDate(d.getUTCDate() + 4 - day); const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 1)); return d.getUTCFullYear() + "-W" + String(Math.ceil(((d - y) / DAY + 1) / 7)).padStart(2, "0"); };

  A.wilson = function (k, n, z) {
    if (!n) return [0, 0];
    z = z || 1.96; const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return [r2(Math.max(0, (c - m) / d)), r2(Math.min(1, (c + m) / d))];
  };

  // group findings by scan, keeping the max score per rule
  A.byScan = function (scans, findings) {
    const m = new Map();
    scans.forEach(s => m.set(s.scan_id, { scan: s, rules: new Map() }));
    findings.forEach(f => { const e = m.get(f.scan_id); if (!e) return; const cur = e.rules.get(f.rule_id); if (!cur || f.score > cur.score) e.rules.set(f.rule_id, f); });
    return m;
  };
  A.scanPressure = function (entry) { let s = 0; entry.rules.forEach(f => { s += f.score / 100; }); return r2(s); };

  A.domainScores = function (scans, findings, opts) {
    const minScans = (opts && opts.minScans) || 3, groups = new Map();
    A.byScan(scans, findings).forEach(e => { const d = e.scan.domain; if (!groups.has(d)) groups.set(d, []); groups.get(d).push(e); });
    const out = [];
    groups.forEach((es, domain) => {
      const n = es.length, perRule = new Map();
      es.forEach(e => e.rules.forEach((f, k) => { const r = perRule.get(k) || { scans: 0, sum: 0 }; r.scans++; r.sum += f.score / 100; perRule.set(k, r); }));
      let prod = 1; const rules = {};
      perRule.forEach((r, k) => { const fk = r.scans / n, mk = r.sum / r.scans; prod *= (1 - fk * mk); rules[k] = { scans_with: r.scans, share: r2(fk), mean_score: Math.round(mk * 100) }; });
      const medPlus = es.filter(e => Array.from(e.rules.values()).some(f => f.severity === "HIGH" || f.severity === "MEDIUM")).length;
      out.push({
        domain: domain, n_scans: n, dps: Math.round(100 * (1 - prod)), rules: rules, low_sample: n < minScans,
        mean_risk: Math.round(es.reduce((a, e) => a + e.scan.risk_pct, 0) / n), share_medium_plus: r2(medPlus / n), share_ci95: A.wilson(medPlus, n),
        last_ts: Math.max.apply(null, es.map(e => e.scan.ts))
      });
    });
    return out.sort((a, b) => (b.dps - a.dps) || (b.n_scans - a.n_scans));
  };

  A.patternFrequency = function (findings) {   // distinct (domain, rule, day) so one banner scanned 40 times counts once a day
    const seen = new Set(), counts = {};
    findings.forEach(f => { const key = f.domain + "|" + f.rule_id + "|" + A.dayKey(f.ts); if (seen.has(key)) return; seen.add(key); counts[f.rule_id] = (counts[f.rule_id] || 0) + 1; });
    return Object.keys(counts).map(k => ({ rule_id: k, count: counts[k] })).sort((a, b) => b.count - a.count);
  };

  A.pressureTactics = function (findings, nowMs, days) {
    days = days || 7;
    const inWin = (lo, hi) => { const seen = new Set(); findings.forEach(f => { if ((f.severity === "HIGH" || f.severity === "MEDIUM") && f.ts > lo && f.ts <= hi) seen.add(f.domain + "|" + f.rule_id + "|" + A.dayKey(f.ts)); }); return seen.size; };
    return { current: inWin(nowMs - days * DAY, nowMs), previous: inWin(nowMs - 2 * days * DAY, nowMs - days * DAY) };
  };

  A.weeklyTrend = function (scans) {
    const m = new Map();
    scans.forEach(s => { const w = A.weekStart(s.ts); const e = m.get(w) || { week: w, n: 0, sum: 0 }; e.n++; e.sum += s.risk_pct; m.set(w, e); });
    return Array.from(m.values()).sort((a, b) => a.week - b.week).map(e => ({ week: e.week, label: A.dayKey(e.week), scans: e.n, mean_risk: Math.round(e.sum / e.n) }));
  };

  const csvCell = v => { if (v == null) return ""; v = String(v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };   // also neutralises spreadsheet formula injection
  A.toCSV = function (rows, cols) { return [cols.join(",")].concat(rows.map(r => cols.map(c => csvCell(r[c])).join(","))).join("\r\n") + "\r\n"; };
  A.SCAN_COLS = ["scan_id", "ts", "domain", "mode", "risk_pct", "risk_level", "n_findings", "ext_version"];
  A.FINDING_COLS = ["id", "scan_id", "ts", "domain", "mode", "rule_id", "pattern", "severity", "confidence", "score", "ext_version", "text"];

  // Opt-in, anonymised aggregate. SPECIFICATION ONLY: the extension never uploads it. Cells below k are suppressed, scores are rounded to 5,
  // time is reduced to an ISO week, and there is no user/installation id. k applies per device; a collector must enforce k across users as well.
  A.aggregateExport = function (scans, findings, nowMs, k) {
    k = k || 5;
    const ds = A.domainScores(scans, findings, { minScans: k }).filter(d => d.n_scans >= k);
    const r5 = x => Math.round(x / 5) * 5;
    return {
      format: "nudge_trace_aggregate_v1", week: A.isoWeek(nowMs), min_cell: k, ext_versions: Array.from(new Set(scans.map(s => s.ext_version))).sort(),
      note: "Indicators of possible dark patterns from automated, unverified checks; not proof of wrongdoing.",
      domains: ds.map(d => ({
        domain: d.domain, scans_bucket: d.n_scans >= 50 ? "50+" : d.n_scans >= 20 ? "20-49" : d.n_scans >= 10 ? "10-19" : "5-9", dps: r5(d.dps), mean_risk: r5(d.mean_risk),
        rules: Object.keys(d.rules).filter(r => d.rules[r].scans_with >= k).reduce((o, r) => { o[r] = { share: Math.round(d.rules[r].share * 20) / 20, mean_score: r5(d.rules[r].mean_score) }; return o; }, {})
      }))
    };
  };

  g.NTAnalytics = A;
  if (typeof module !== "undefined" && module.exports) module.exports = A;
})(typeof self !== "undefined" ? self : this);
