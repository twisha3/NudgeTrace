/* Nudge Trace - report sections for time, expenses and savings (extension page; reads/writes only chrome.storage.local, no network).
 * Called by report.js render(). Sections: 1 individual website report, 2 time per website, 3 expenses per website,
 * 4 savings per website, 5 overall summary. Every number is labelled: MEASURED (counted by the extension), DETECTED (read from an
 * order-confirmation page), ENTERED (typed by the user) or ESTIMATE (typed and marked as an estimate). Nothing is invented or inferred.
 */
(function () {
  "use strict";
  const NT = window.NT, F = window.NTFinance, A = window.NTAnalytics, K = NT.KEYS, DAY = 86400000;
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  const BADGES = { detected: ["Detected by Nudge Trace", "b-m"], measured: ["Measured by Nudge Trace", "b-m"], entered: ["Entered by you", "b-e"], estimate: ["Your estimate", "b-s"], detector: ["Automated check", "b-d"] };
  const badge = k => el("span", BADGES[k][0], "badge " + BADGES[k][1]);
  let charts = [], last = { scans: [], findings: [] }, S = null, prefilled = false;

  const days = () => +$("range").value || 30;
  const sinceMs = () => Date.now() - (days() - 1) * DAY;
  const rangeLabel = () => days() === 1 ? "today" : "the last " + days() + " days";
  const say = (id, t, ok) => { const m = $(id); if (!m) return; m.textContent = t || ""; m.className = "mmsg" + (t ? (ok ? " ok" : " bad") : ""); };

  async function load() {
    const g = await chrome.storage.local.get([K.settings, K.consent, K.sites]);
    const tk = F.keyFor(K.time, null), fk = F.keyFor(K.finance, null), d = await chrome.storage.local.get([tk, fk]);
    const live = new Set(Object.keys(g[K.sites] || {}).map(o => F.domainOfUrl(o)).filter(Boolean));   // sites where live mode (so purchase detection) is on
    let perm = false; try { perm = await chrome.permissions.contains({ permissions: ["tabs"] }); } catch (e) {}
    const c = g[K.consent];
    return { live: live, tk: tk, fk: fk, settings: g[K.settings] || {}, perm: perm, consent: !!(c && c.accepted === true && c.termsVersion === NT.TERMS_VERSION),
      time: F.normaliseTime(d[tk]), money: F.normaliseMoney(d[fk]) };
  }
  function table(heads, rows, numFrom) {
    const t = el("table"), thead = el("thead"), hr = el("tr"), tb = el("tbody");
    heads.forEach((h, i) => { const th = el("th", h); th.scope = "col"; if (numFrom != null && i >= numFrom) th.className = "num"; hr.appendChild(th); });
    thead.appendChild(hr); t.appendChild(thead);
    rows.forEach(r => { const tr = el("tr"); r.forEach((v, i) => { const td = el("td"); if (v && v.nodeType) td.appendChild(v); else td.textContent = v == null ? "" : v; if (numFrom != null && i >= numFrom) td.className = "num"; tr.appendChild(td); }); tb.appendChild(tr); });
    t.appendChild(tb); const w = el("div"); w.style.overflowX = "auto"; w.appendChild(t); return w;
  }
  const empty = (body, msg) => { body.appendChild(el("p", msg, "note")); };

  function status() {
    const b = $("time-status"); b.textContent = "";
    const on = S.settings.trackTime === true && S.perm;
    if (!S.consent) { b.appendChild(el("p", "Time tracking is waiting for you to accept the terms: click the Nudge Trace toolbar icon on any web page.", "note")); return; }
    if (on) {
      b.appendChild(el("p", "Time tracking is ON. Nudge Trace counts the seconds each website is your active tab (not when you are away from the computer) and saves only the website name and the time. Totals update about once a minute.", "note"));
      const off = el("button", "Turn time tracking off"); off.onclick = async () => { await chrome.storage.local.set({ [K.settings]: Object.assign({}, S.settings, { trackTime: false }) }); say("t-msg", "Time tracking is off. Time already saved stays until you clear history.", true); refresh(); };
      b.appendChild(off);
    } else {
      b.appendChild(el("p", "Time tracking is OFF, so no time has been counted yet. If you turn it on, your browser will ask to let Nudge Trace see the address of your active tab. Only the website name and time are saved on this device, never the page address.", "note"));
      const bt = el("button", "Turn on time tracking", "solid");
      bt.onclick = async () => {
        try {
          const ok = await chrome.permissions.request({ permissions: ["tabs"] });
          if (!ok) return say("t-msg", "Permission was not granted, so time tracking stays off.", false);
          await chrome.storage.local.set({ [K.settings]: Object.assign({}, (await chrome.storage.local.get(K.settings))[K.settings] || {}, { trackTime: true }) });
          say("t-msg", "Time tracking is on. Browse as usual; times appear here within a minute.", true); refresh();
        } catch (e) { say("t-msg", "Could not turn on time tracking: " + e, false); }
      };
      b.appendChild(bt);
    }
  }

  function moneyCell(b) { return b.n ? F.fmtMoney(b.entered) : "-"; }
  function siteCards(body, doms, tmap, exp, sav, dps) {
    if (!doms.length) return empty(body, "No websites yet. Scan a page, turn on live mode for a shopping site, or turn on time tracking. Purchases appear here automatically.");
    const grid = el("div", null, "sites");
    doms.forEach(d => {
      const t = tmap.get(d), e = exp.get(d), s = sav.get(d), p = dps.get(d), card = el("div", null, "site");
      card.appendChild(el("h4", d));
      const dl = el("dl");
      const row = (label, valueNodes, b) => { dl.appendChild(el("dt", label)); const dd = el("dd"); valueNodes.forEach(n => dd.appendChild(typeof n === "string" ? document.createTextNode(n) : n)); if (b) { dd.appendChild(document.createTextNode(" ")); dd.appendChild(badge(b)); } dl.appendChild(dd); };
      row("Time spent", [t ? F.fmtDuration(t.ms) + " on " + t.days + " day" + (t.days === 1 ? "" : "s") : "Not tracked"], "measured");
      const money = b => b ? ["Detected: " + F.fmtMoney(b.detected), el("br"), "Entered: " + F.fmtMoney(b.entered), el("br"), "Estimated: " + F.fmtMoney(b.estimate)] : ["No purchase data"];
      row("Expenses", money(e), e && Object.keys(e.detected).length ? "detected" : null);
      row("Savings", money(s), s && Object.keys(s.detected).length ? "detected" : null);
      const nOrders = ((e && Object.keys(e.detected).length) ? S.money.entries.filter(x => x.domain === d && x.kind === "expense" && x.basis === "detected" && x.date >= F.dayKey(sinceMs())).length : 0), unread = S.money.unread[d] || 0;
      row("Purchases", [nOrders ? nOrders + " order" + (nOrders === 1 ? "" : "s") + " detected" + (unread ? "; " + unread + " order page" + (unread === 1 ? "" : "s") + " with no readable amount" : "")
        : unread ? "Order page seen, but its amount could not be read"
        : S.live.has(d) ? "No purchase detected yet (live mode is on for this site)"
        : "Not available: Nudge Trace only reads order pages on sites with live mode on or pages you scan"], null);
      row("Dark-pattern score", [p ? p.dps + " / 100 from " + p.n_scans + " scan" + (p.n_scans === 1 ? "" : "s") : "Not scanned in this period"], p ? "detector" : null);
      const tagged = t => S.money.entries.filter(x => x.domain === d && x.kind === "expense" && (x.tags || []).indexOf(t) >= 0 && x.date >= F.dayKey(sinceMs())).length;
      if (nOrders) row("Flags on detected orders", [tagged("pressure") + " bought soon after a possible urgency/scarcity flag, " + tagged("subscription") + " with a trial or renewal"], "detector");
      card.appendChild(dl);
      const add = el("button", "Add expense or saving for this site"); add.onclick = () => { $("f-domain").value = d; $("f-amount").focus(); $("add-form").scrollIntoView({ behavior: "smooth", block: "center" }); };
      card.appendChild(add); grid.appendChild(card);
    });
    body.appendChild(grid);
  }
  function entriesTable(kind, entries, label) {
    const rows = entries.filter(e => e.kind === kind && e.date >= F.dayKey(sinceMs())).sort((a, b) => (a.date < b.date ? 1 : -1)).map(e => {
      const del = el("button", "Delete", "danger"); del.setAttribute("aria-label", "Delete " + label + " of " + F.fmtMoney({ [e.cur]: e.amount }) + " on " + e.domain + ", " + e.date);
      del.onclick = async () => { const st = F.removeEntry(F.normaliseMoney((await chrome.storage.local.get(S.fk))[S.fk]), e.id); await chrome.storage.local.set({ [S.fk]: st }); refresh(); };
      return [e.date, e.domain, F.fmtMoney({ [e.cur]: e.amount }), badge(e.basis), [e.note || ""].concat((e.tags || []).map(t => t === "pressure" ? "[possible pressure]" : "[subscription / trial]")).join(" ").trim(), del];
    });
    const box = el("div"); box.appendChild(el("h4", "Individual " + label + " entries (" + rangeLabel() + ")"));
    if (!rows.length) box.appendChild(el("p", "No " + label + " entries in this period.", "note")); else box.appendChild(table(["Date", "Website", "Amount", "Type", "Note", ""], rows));
    return box;
  }
  function moneySection(body, kind, label, byDom, tot) {
    if (!byDom.size) { empty(body, "No " + label + " recorded for " + rangeLabel() + ". They are detected automatically from order-confirmation pages on sites where Nudge Trace is running; if none appear, no readable purchase data was available."); }
    else {
      const rows = Array.from(byDom.entries()).sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1)).map(([d, b]) => [d, String(b.n), F.fmtMoney(b.detected), F.fmtMoney(b.entered), F.fmtMoney(b.estimate)]);
      rows.push([el("b", "All websites"), String(tot.n), F.fmtMoney(tot.detected), F.fmtMoney(tot.entered), F.fmtMoney(tot.estimate)]);
      body.appendChild(table(["Website", "Entries", "Detected automatically", "Entered by you", "Your estimates"], rows, 1));
      body.appendChild(el("p", "Detected, entered and estimated amounts are kept apart and are never added together. Different currencies are never added together.", "note"));
    }
    body.appendChild(entriesTable(kind, S.money.entries, label));
  }

  // v1.5: budget, pressure purchases, subscriptions and spending charts (all from the detected / entered entries; nothing guessed)
  function extras(b, since) {
    const all = S.money.entries, inR = all.filter(e => e.date >= F.dayKey(since)), exps = inR.filter(e => e.kind === "expense" && e.basis !== "estimate");
    const bs = F.budgetStatus(all, S.settings.budget, Date.now());
    b.appendChild(el("h4", "Monthly budget"));
    b.appendChild(el("p", bs ? "This month: " + F.fmtMoney({ [bs.cur]: bs.spent }) + " of " + F.fmtMoney({ [bs.cur]: bs.limit }) + (bs.over ? " (budget reached)." : ".") + " Detected and entered expenses only." : "No budget set. You can set one in Settings.", "note"));
    const det = inR.filter(e => e.kind === "expense" && e.basis === "detected"), pr = det.filter(e => (e.tags || []).indexOf("pressure") >= 0);
    b.appendChild(el("h4", "Purchases after a possible pressure tactic"));
    b.appendChild(el("p", det.length ? pr.length + " of " + det.length + " detected order" + (det.length === 1 ? "" : "s") + " followed a MEDIUM/HIGH urgency or scarcity flag on the same site within 24 hours" + (pr.length ? " (" + Array.from(pr.reduce((m, e) => m.set(e.cur, Math.round(((m.get(e.cur) || 0) + e.amount) * 100) / 100), new Map()).entries()).map(([c, a]) => F.fmtMoney({ [c]: a })).join(" + ") + ")" : "") + ". An indicator, not proof the flag caused the purchase. Needs \"Keep a local history\" on in Settings." : "No detected orders in this period.", "note"));
    const subs = all.filter(e => e.kind === "expense" && (e.tags || []).indexOf("subscription") >= 0).sort((a, b) => (a.date < b.date ? 1 : -1));
    b.appendChild(el("h4", "Possible subscriptions and trials"));
    if (subs.length) { b.appendChild(table(["Date", "Website", "Amount"], subs.slice(0, 20).map(e => [e.date, e.domain, F.fmtMoney({ [e.cur]: e.amount })]))); b.appendChild(el("p", "The order page mentioned a trial, renewal or recurring payment. Check the renewal date on the website; Nudge Trace does not know it.", "note")); }
    else b.appendChild(el("p", "None detected.", "note"));
    const cur = F.mainCurrency(exps, since);
    if (cur && typeof Chart !== "undefined") {
      const byDom = new Map(); exps.filter(e => e.cur === cur).forEach(e => byDom.set(e.domain, Math.round(((byDom.get(e.domain) || 0) + e.amount) * 100) / 100));
      const sites = Array.from(byDom.entries()).sort((x, y) => y[1] - x[1]).slice(0, 10), dayE = F.byDay(all, "expense", cur, since), dayS = F.byDay(all, "saving", cur, since), keys = Array.from(new Set(Object.keys(dayE).concat(Object.keys(dayS)))).sort();
      b.appendChild(el("h4", "Spending charts (" + cur + " only; estimates excluded)"));
      const c1 = el("canvas"); c1.setAttribute("role", "img"); c1.setAttribute("aria-label", "Bar chart of spending per website"); b.appendChild(c1);
      charts.push(new Chart(c1, { type: "bar", data: { labels: sites.map(x => x[0]), datasets: [{ label: "Spent (" + cur + ")", data: sites.map(x => x[1]), backgroundColor: "#D55E00" }] }, options: { indexAxis: "y", plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true } }, animation: false } }));
      const c2 = el("canvas"); c2.setAttribute("role", "img"); c2.setAttribute("aria-label", "Bar chart of spending and savings per day"); b.appendChild(c2);
      charts.push(new Chart(c2, { type: "bar", data: { labels: keys, datasets: [{ label: "Spent", data: keys.map(k => dayE[k] || 0), backgroundColor: "#D55E00" }, { label: "Saved", data: keys.map(k => dayS[k] || 0), backgroundColor: "#009E73" }] }, options: { scales: { y: { beginAtZero: true } }, animation: false } }));
    }
  }

  async function render(data) {
    if (data) last = data;
    charts.splice(0).forEach(c => { try { c.destroy(); } catch (e) {} });
    S = await load();
    const since = sinceMs(), sinceDay = F.dayKey(since);
    status();
    const tmap = F.timeByDomain(S.time, since), exp = F.moneyByDomain(S.money.entries, "expense", since), sav = F.moneyByDomain(S.money.entries, "saving", since);
    const scans = last.scans.filter(s => F.dayKey(s.ts) >= sinceDay), scanIds = new Set(scans.map(s => s.scan_id));
    const dps = new Map(A.domainScores(scans, last.findings.filter(f => scanIds.has(f.scan_id))).map(d => [d.domain, d]));
    const doms = Array.from(new Set([].concat(Array.from(tmap.keys()), Array.from(exp.keys()), Array.from(sav.keys()), Array.from(dps.keys()))))
      .sort((a, b) => ((tmap.get(b) || { ms: 0 }).ms - (tmap.get(a) || { ms: 0 }).ms) || (a < b ? -1 : 1));
    const dl = $("domains"); dl.textContent = ""; doms.forEach(d => { const o = document.createElement("option"); o.value = d; dl.appendChild(o); });
    if (!prefilled) { prefilled = true; const q = new URLSearchParams(location.search).get("site"); const d = q && F.cleanDomain(q); if (d) { $("f-domain").value = d; setTimeout(() => $("f-amount").focus(), 0); } }

    // 1. individual website report
    let b = $("b-sites"); b.textContent = ""; siteCards(b, doms.slice(0, 60), tmap, exp, sav, dps);
    if (doms.length > 60) b.appendChild(el("p", "Showing the first 60 of " + doms.length + " websites.", "note"));
    // 2. time per website
    b = $("b-time"); b.textContent = "";
    const totalMs = Array.from(tmap.values()).reduce((a, x) => a + x.ms, 0);
    if (!tmap.size) empty(b, "No time recorded for " + rangeLabel() + (S.settings.trackTime === true && S.perm ? " yet. It appears here within a minute of browsing." : ". Turn on time tracking above to start counting."));
    else {
      const top = Array.from(tmap.entries()).slice(0, 10);
      const cv = el("canvas"); cv.setAttribute("role", "img"); cv.setAttribute("aria-label", "Bar chart of minutes spent per website"); b.appendChild(cv);
      if (typeof Chart !== "undefined") charts.push(new Chart(cv, { type: "bar", data: { labels: top.map(x => x[0]), datasets: [{ label: "Minutes", data: top.map(x => Math.round(x[1].ms / 600) / 100), backgroundColor: "#0072B2" }] },
        options: { indexAxis: "y", plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, title: { display: true, text: "Minutes" } } }, animation: false } }));
      const rows = Array.from(tmap.entries()).map(([d, t]) => [d, F.fmtDuration(t.ms), Math.round(100 * t.ms / totalMs) + "%", String(t.days)]);
      rows.push([el("b", "All websites"), F.fmtDuration(totalMs), "100%", ""]);
      b.appendChild(table(["Website", "Time spent", "Share of total", "Days active"], rows, 1));
      b.appendChild(el("p", "Time is the active tab of the focused window while you were at the computer. Audio or video playing in a background tab is not counted.", "note"));
    }
    // 3 + 4. expenses and savings
    const et = F.moneyTotal(S.money.entries, "expense", since), st = F.moneyTotal(S.money.entries, "saving", since);
    b = $("b-exp"); b.textContent = ""; moneySection(b, "expense", "expense", exp, et);
    b = $("b-sav"); b.textContent = ""; moneySection(b, "saving", "saving", sav, st);
    // 5. overall summary
    b = $("b-all"); b.textContent = "";
    const kp = (value, label, bd) => { const c = el("div", null, "card kp"); c.appendChild(el("div", value, "kpi")); c.appendChild(el("div", label)); if (bd) c.appendChild(badge(bd)); return c; };
    const g = el("div", null, "grid");
    g.appendChild(kp(String(doms.length), "Websites in this report")); g.appendChild(kp(F.fmtDuration(totalMs), "Total time on all websites", "measured"));
    g.appendChild(kp(F.fmtMoney(et.detected), "Total expenses detected", "detected")); g.appendChild(kp(F.fmtMoney(st.detected), "Total savings detected", "detected"));
    g.appendChild(kp(F.fmtMoney(et.entered), "Total expenses you entered", "entered")); g.appendChild(kp(F.fmtMoney(et.estimate), "Total expenses you estimated", "estimate"));
    g.appendChild(kp(F.fmtMoney(st.entered), "Total savings you entered", "entered")); g.appendChild(kp(F.fmtMoney(st.estimate), "Total savings you estimated", "estimate"));
    b.appendChild(g);
    if (doms.length) {
      const rows = doms.map(d => { const t = tmap.get(d), e = exp.get(d), s = sav.get(d); return [d, t ? F.fmtDuration(t.ms) : "-", e ? F.fmtMoney(e.detected) : "-", s ? F.fmtMoney(s.detected) : "-", e ? F.fmtMoney(e.entered) : "-", e ? F.fmtMoney(e.estimate) : "-", s ? F.fmtMoney(s.entered) : "-", s ? F.fmtMoney(s.estimate) : "-"]; });
      rows.push([el("b", "All websites"), F.fmtDuration(totalMs), F.fmtMoney(et.detected), F.fmtMoney(st.detected), F.fmtMoney(et.entered), F.fmtMoney(et.estimate), F.fmtMoney(st.entered), F.fmtMoney(st.estimate)]);
      b.appendChild(table(["Website", "Time", "Expenses (detected)", "Savings (detected)", "Expenses (entered)", "Expenses (estimate)", "Savings (entered)", "Savings (estimate)"], rows, 1));
    }
    extras(b, since);
    b.appendChild(el("p", "Period: " + rangeLabel() + ". Only measured time, amounts read from order pages and amounts you typed are shown; nothing is guessed. Sites where Nudge Trace is not running show no purchase data.", "note"));
  }
  const refresh = () => render().catch(e => say("add-msg", "Could not load: " + e, false));

  $("range").onchange = refresh;
  $("x-csv-buy").onclick = async () => { const st = F.normaliseMoney((await chrome.storage.local.get(F.keyFor(K.finance, null)))[F.keyFor(K.finance, null)]), a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([F.entriesCSV(st.entries)], { type: "text/csv" })); a.download = "nudge_trace_purchases_" + F.dayKey(Date.now()) + ".csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  $("f-date").value = F.dayKey(Date.now()); $("f-date").max = F.dayKey(Date.now());
  $("add-form").onsubmit = async ev => {
    ev.preventDefault();
    const raw = { domain: $("f-domain").value, kind: $("f-kind").value, amount: $("f-amount").value, cur: $("f-cur").value, date: $("f-date").value, basis: $("f-est").checked ? "estimate" : "entered", note: $("f-note").value };
    const cur = await load(), r = F.addEntry(cur.money, raw, Date.now());
    if (r.error) return say("add-msg", r.error, false);
    await chrome.storage.local.set({ [cur.fk]: r.store });
    $("f-amount").value = ""; $("f-note").value = ""; $("f-est").checked = false;
    say("add-msg", "Saved " + r.entry.kind + " of " + F.fmtMoney({ [r.entry.cur]: r.entry.amount }) + " for " + r.entry.domain + (r.entry.basis === "estimate" ? " (marked as an estimate)." : "."), true);
    refresh();
  };
  let tmr = null;   // keep the report live while open: time ticks, new detected purchases, other tabs
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local") return;
    if (Object.keys(ch).some(k => k === K.sites || k === K.settings || k === K.time || k === K.finance || k.indexOf(K.time + ":") === 0 || k.indexOf(K.finance + ":") === 0)) { clearTimeout(tmr); tmr = setTimeout(refresh, 600); }
  });
  window.NTReportMoney = { render: render, current: () => S };
})();
