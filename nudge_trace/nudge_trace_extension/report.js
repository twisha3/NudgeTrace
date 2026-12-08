/* Nudge Trace - My Shopping Report. Reads only the local IndexedDB log; no network. */
(function () {
  "use strict";
  const A = window.NTAnalytics, NT = window.NT, $ = id => document.getElementById(id);
  const PAL = ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#56B4E9", "#D55E00", "#F0E442", "#6c6c6c"];   // colour-blind-safe (Okabe-Ito); bars are also labelled
  const charts = [];
  const NAMES = { fake_urgency: "Fake urgency", fake_scarcity: "Fake scarcity", fake_social_proof: "Fake social proof", confirmshaming: "Confirmshaming", misdirection: "Misdirection", sneaking: "Sneaking", preselection: "Preselection", drip_pricing: "Drip pricing", fake_discount: "Fake discount", obstruction: "Hard to cancel", forced_action: "Forced action", nagging: "Nagging", visual_interference: "Visual interference", forced_continuity: "Subscription trap", disguised_ad: "Disguised ad", misleading_badge: "Popularity badge" };
  const nm = k => NAMES[k] || String(k).replace(/^temporal\./, "").replace(/_/g, " ");
  const say = t => { $("msg").textContent = t; };
  const save = (name, text, type) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  let data = { scans: [], findings: [] };
  const fmt = ts => new Date(ts).toLocaleString();
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  async function renderTracking() {
    const body = $("track-body"); body.textContent = "";
    const raw = (await chrome.storage.local.get(NT.KEYS.history))[NT.KEYS.history];
    const pages = NTHistory.summarize(raw, Date.now());
    if (!pages.length) { body.appendChild(el("p", "No tracked patterns yet. Turn on local history in Settings and visit a page more than once.", "note")); return; }
    pages.forEach(p => {
      const box = el("div"); box.style.marginBottom = "14px";
      box.appendChild(el("b", p.domain + p.path)); box.appendChild(el("span", "  " + p.visits + " visit" + (p.visits === 1 ? "" : "s") + ", last " + fmt(p.last), "note"));
      if (p.comparison) {
        const c = p.comparison, part = (n, a) => (a.length ? n + ": " + a.join(", ") : null);
        const s = [part("New since last visit", c.new), part("Still present", c.persisting), part("Value changed", c.changed), part("No longer seen", c.gone)].filter(Boolean).join(" \u00b7 ") || "Nothing flagged in either visit";
        box.appendChild(el("div", "Compared with your previous visit (" + fmt(c.prevStart) + "): " + s, "note"));
      } else box.appendChild(el("div", "First visit recorded: nothing to compare with yet.", "note"));
      const t = el("table"), hd = el("tr");
      ["Possible pattern", "Evidence", "Last 7 days", "Concern", "Check", "Latest vs previous visit"].forEach(h => hd.appendChild(el("th", h)));
      t.appendChild(hd);
      p.rows.forEach(r => {
        const tr = el("tr");
        const chk = r.verify ? (r.verify.status === "inconsistent" ? "Checked: page says " + r.verify.claimed + " left, quantity selector allows " + r.verify.max : "Checked: consistent with quantity selector") : "Cannot be tested (stays possible)";
        [r.pattern, r.line + (r.level === "persistent" ? " (persistent)" : ""), r.days_last7 + " of 7 days", r.confidence + "% (tool's own score)", chk, r.trend].forEach(v => tr.appendChild(el("td", v)));
        t.appendChild(tr);
      });
      const w = el("div"); w.style.overflowX = "auto"; w.appendChild(t); box.appendChild(w); body.appendChild(box);
    });
  }

  function bar(id, labels, values, colors, horizontal) {
    charts.push(new Chart($(id), { type: "bar", data: { labels: labels, datasets: [{ data: values, backgroundColor: colors }] },
      options: { indexAxis: horizontal ? "y" : "x", plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, ticks: { precision: 0 } }, y: { beginAtZero: true } }, animation: false } }));
  }
  async function render() {
    charts.splice(0).forEach(c => c.destroy());
    data = await NTLog.getAll();
    await renderTracking();
    if (window.NTReportMoney) await window.NTReportMoney.render(data);   // v1.3: time / expenses / savings sections
    const has = data.scans.length > 0;
    $("empty").style.display = has ? "none" : "block"; $("content").style.display = has ? "block" : "none";
    $("track").style.display = "block";
    if (!has) { $("content").style.display = "block"; document.querySelectorAll("#content > .grid, #content > .card:not(#track)").forEach(n => { n.style.display = "none"; }); return; }
    document.querySelectorAll("#content > .grid, #content > .card:not(#track)").forEach(n => { n.style.display = ""; });
    const now = Date.now(), pt = A.pressureTactics(data.findings, now);
    $("k-tactics").textContent = pt.current;
    $("k-delta").textContent = pt.current === pt.previous ? "same as last week" : (pt.current > pt.previous ? "up from " : "down from ") + pt.previous + " last week";
    const doms = A.domainScores(data.scans, data.findings);
    $("k-scans").textContent = data.scans.length; $("k-sites").textContent = "on " + doms.length + " site" + (doms.length === 1 ? "" : "s");
    const ts = data.scans.map(s => s.ts); $("k-range").textContent = new Date(Math.min.apply(null, ts)).toLocaleDateString() + " to " + new Date(Math.max.apply(null, ts)).toLocaleDateString();
    const top = doms.slice(0, 10);
    bar("c-sites", top.map(d => d.domain + (d.low_sample ? " (few scans)" : "")), top.map(d => d.dps), top.map(d => d.low_sample ? "#b8bcc6" : "#0072B2"), true);
    const pf = A.patternFrequency(data.findings).slice(0, 8);
    bar("c-patterns", pf.map(p => nm(p.rule_id)), pf.map(p => p.count), pf.map((p, i) => PAL[i % PAL.length]), true);
    const tr = A.weeklyTrend(data.scans);
    charts.push(new Chart($("c-trend"), { type: "line", data: { labels: tr.map(t => "Week of " + t.label), datasets: [{ label: "Average risk %", data: tr.map(t => t.mean_risk), borderColor: "#D55E00", backgroundColor: "#D55E00", tension: .25 }, { label: "Scans", data: tr.map(t => t.scans), borderColor: "#0072B2", backgroundColor: "#0072B2", borderDash: [5, 4], tension: .25 }] }, options: { scales: { y: { beginAtZero: true } }, animation: false } }));
    const tb = $("t-sites").querySelector("tbody"); tb.textContent = "";
    doms.forEach(d => {
      const tr2 = document.createElement("tr");
      [d.domain, d.n_scans, d.dps, d.mean_risk + "%", Math.round(d.share_medium_plus * 100) + "% (" + Math.round(d.share_ci95[0] * 100) + "-" + Math.round(d.share_ci95[1] * 100) + "%)" + (d.low_sample ? " - few scans" : "")].forEach((v, i) => {
        const td = document.createElement("td"); td.textContent = v; if (i > 0 && i < 4) td.className = "num"; tr2.appendChild(td);
      }); tb.appendChild(tr2);
    });
  }
  const stamp = () => new Date().toISOString().slice(0, 10);
  $("x-csv-scans").onclick = () => save("nudge_trace_scans_" + stamp() + ".csv", A.toCSV(data.scans, A.SCAN_COLS), "text/csv");
  $("x-csv-find").onclick = () => save("nudge_trace_findings_" + stamp() + ".csv", A.toCSV(data.findings, A.FINDING_COLS), "text/csv");
  $("x-json").onclick = async () => {
    const M = window.NTReportMoney && window.NTReportMoney.current(), extra = M ? { profile: M.acc ? { name: M.acc.name, email: M.acc.email } : "guest", time_ms_per_day: M.time.days, expenses_and_savings: M.money.entries } : {};
    save("nudge_trace_export_" + stamp() + ".json", JSON.stringify(Object.assign({ format: "nudge_trace_local_export_v1", exported: new Date().toISOString(), ext_version: NT.EXT_VERSION, scans: data.scans, findings: data.findings }, extra), null, 1), "application/json");
  };
  $("x-agg").onclick = () => {
    const out = A.aggregateExport(data.scans, data.findings, Date.now(), 5);
    $("agg").textContent = out.domains.length ? JSON.stringify(out, null, 1) : "Not enough data yet: a site needs at least 5 scans (and a pattern at least 5 observations) before it can appear in an aggregate.";
    $("agg-save").disabled = !out.domains.length; $("agg-save").onclick = () => save("nudge_trace_aggregate_" + out.week + ".json", JSON.stringify(out, null, 1), "application/json");
    $("dlg").showModal();
  };
  $("agg-close").onclick = () => $("dlg").close();
  $("clear-tracking").onclick = async () => {
    if (!confirm("Clear all Nudge Trace history (scan log, pattern tracking, timer memory and time spent per website) on this device? Expenses and savings you entered are kept; delete them from sections 3 and 4.")) return;
    const r = await chrome.runtime.sendMessage({ type: "nt-history-clear" });
    say(r && r.ok ? "History cleared." : "Could not clear history: " + (r && r.error)); render();
  };
  $("del").onclick = async () => {
    if (!confirm("Delete ALL Nudge Trace history, timer memory and the time, expenses and savings of this profile stored on this device? This cannot be undone. (Your acceptance of the terms is kept; withdraw it in Settings.)")) return;
    await NTLog.clearAll();
    const M = window.NTReportMoney && window.NTReportMoney.current();   // v1.3: also this profile's time, expenses and savings
    await chrome.storage.local.remove([NT.KEYS.timers, NT.KEYS.history, NT.KEYS.timeActive].concat(M ? [M.tk, M.fk] : []));
    say("Deleted. Nothing remains in the local history."); render();
  };
  render().catch(e => say("Could not read local history: " + e));
})();
