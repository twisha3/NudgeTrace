/* Nudge Trace - pattern tracking over time (pure logic: no DOM writes, no chrome.* calls; browser, service worker and Node).
 *
 * WHAT IT DOES (all local, opt-in via "Keep a local history"):
 *  - one OBSERVATION per (page, pattern, claim). Claim = the flagged wording with numbers masked, so "Only 2 left" and "Only 5 left" are the same claim.
 *  - a VISIT = a run of scans of the same page with gaps <= VISIT_GAP_MS. A new visit starts after a longer gap.
 *  - per observation: visits, distinct days, first/last seen, the values seen (one per visit) and an optional claim verification.
 *  - persistence is EVIDENCE, not a verdict: "persistent" needs >= 7 days span AND >= 3 visits. Nothing is ever hidden because it is new.
 *  - comparison with the previous visit of the same page, and events: persists / changed / new / disappeared.
 *  - every record expires RETENTION_DAYS (30) after it was seen; clear() removes everything.
 * Time: all timestamps are epoch milliseconds (Date.now()); "days" are local calendar days.
 */
(function (g) {
  "use strict";
  const H = {};
  const DAY = 86400000;
  H.RETENTION_DAYS = 30; H.PERSIST_DAYS = 7; H.PERSIST_VISITS = 3;
  H.VISIT_GAP_MS = 30 * 60 * 1000;   // > 30 min without a scan of the page = a new visit
  H.SETTLE_MS = 20000;               // "disappeared" is only reported after the page has been scanned for this long in the visit
  H.DEDUPE_MS = 5000;                // identical scan within 5 s of the previous one is ignored (duplicate scans)
  H.MAX_PAGES = 200; H.MAX_VISITS = 10; H.MAX_TIMES = 60; H.MAX_VALUES = 10; H.MAX_OBS = 80;

  // ---------- claim identity ----------
  H.hash = function (s) { s = String(s); let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36) + "." + s.length; };
  const RX_TIME = /\b\d{1,2}:\d{2}(?::\d{2})?\b/g, RX_NUM = /\d[\d,]*(?:\.\d+)?/g;
  H.maskClaim = function (text) { return String(text || "").toLowerCase().replace(RX_TIME, "#:##").replace(RX_NUM, "#").replace(/\s+/g, " ").trim(); };
  // { ck: claim hash (numbers masked), nums: up to 4 numbers found in the claim (timers excluded) }
  H.claimInfo = function (text) {
    const t = String(text || "").trim();
    if (!t) return { ck: "-", nums: [] };
    const nums = (t.replace(RX_TIME, " ").match(RX_NUM) || []).map(x => parseFloat(x.replace(/,/g, ""))).filter(isFinite).slice(0, 4);
    return { ck: H.hash(H.maskClaim(t)), nums: nums };
  };
  H.dayStart = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
  H.spanDays = (first, last) => Math.round((H.dayStart(last) - H.dayStart(first)) / DAY) + 1;
  H.pageId = (domain, path) => String(domain || "") + String(path || "/");
  H.cleanPath = function (p) { p = String(p || "/").split(/[?#]/)[0].replace(/\d{6,}/g, "#").slice(0, 120); return p || "/"; };   // no query/fragment; long digit runs (ids, phone-like) masked

  // ---------- claim verification: stock vs quantity selector ----------
  H.stockClaim = function (text) {
    const t = String(text || "");
    let m = /\b(\d{1,4})\s*(?:items?|units?|pieces?|pcs)?\s*(?:left|remaining|in stock|available)\b/i.exec(t) || /\bonly\s+(\d{1,4})\b/i.exec(t);
    return m ? parseInt(m[1], 10) : null;
  };
  // doc: anything with querySelectorAll (document, or a test double). Reads only the max of a quantity control, never typed values.
  H.readQtyMax = function (doc) {
    try {
      const els = doc.querySelectorAll("select, input[type=number]");
      for (let i = 0; i < els.length; i++) {
        const el = els[i], gt = n => (el.getAttribute ? el.getAttribute(n) : "") || "";
        const label = [el.id, el.name, gt("aria-label"), typeof el.className === "string" ? el.className : ""].join(" ").toLowerCase();
        if (!/qty|quantity/.test(label)) continue;
        if (String(el.tagName).toUpperCase() === "SELECT") {
          const nums = Array.from(el.options || []).map(o => parseInt(o.value || o.textContent, 10)).filter(n => isFinite(n) && n > 0);
          if (nums.length) return Math.max.apply(null, nums);
        } else { const m = parseInt(gt("max"), 10); if (isFinite(m) && m > 0) return m; }
      }
    } catch (e) {}
    return null;
  };
  H.verifyStock = function (claimed, max) {
    if (!isFinite(claimed) || claimed == null || !isFinite(max) || max == null) return null;   // cannot be tested: stays "possible"
    return { kind: "stock", status: max > claimed ? "inconsistent" : "consistent", claimed: claimed, max: max };
  };
  H.stockFinding = function (v, text) {
    return { pattern: "Fake Scarcity", severity: "MEDIUM", confidence: 70, score: 66, source: "temporal", rule: "temporal.stock_check", text: String(text || "").slice(0, 90),
      short: "Possible false scarcity (checked): the page says " + v.claimed + " left, but its quantity selector allows up to " + v.max + ". Stock can differ by size or variant, so treat this as a signal, not proof." };
  };

  // ---------- store ----------
  H.newStore = () => ({ v: 1, pages: {} });
  H.normalise = function (s) { return (s && typeof s === "object" && s.pages && typeof s.pages === "object") ? s : H.newStore(); };   // tolerates missing / corrupt storage

  H.prune = function (store, now) {
    store = H.normalise(store);
    const cut = now - H.RETENTION_DAYS * DAY;
    Object.keys(store.pages).forEach(id => {
      const p = store.pages[id];
      if (!p || !p.obs) { delete store.pages[id]; return; }
      p.visits = (p.visits || []).filter(v => v.end >= cut);
      Object.keys(p.obs).forEach(k => {
        const o = p.obs[k];
        o.times = (o.times || []).filter(t => t >= cut); o.days = (o.days || []).filter(t => t >= H.dayStart(cut));
        o.values = (o.values || []).filter(x => x.t >= cut);
        if (!o.times.length || o.last < cut) delete p.obs[k];
      });
      if (!Object.keys(p.obs).length && !p.visits.length) delete store.pages[id]; else p.last = Math.max.apply(null, [0].concat(p.visits.map(v => v.end), Object.keys(p.obs).map(k => p.obs[k].last)));
    });
    const ids = Object.keys(store.pages);
    if (ids.length > H.MAX_PAGES) ids.sort((a, b) => store.pages[a].last - store.pages[b].last).slice(0, ids.length - H.MAX_PAGES).forEach(id => delete store.pages[id]);
    return store;
  };

  // ---------- recording one scan ----------
  // scan: { domain, path, now, findings: [{ pattern, rule, severity, confidence, ck, nums, text?, verify? }] }
  // returns { store, events, skipped }
  H.recordScan = function (store, scan) {
    store = H.prune(store, scan.now);
    const now = scan.now, id = H.pageId(scan.domain, H.cleanPath(scan.path));
    const events = [];
    if (!scan.domain) return { store: store, events: events, skipped: "no-domain" };
    const finds = (scan.findings || []).filter(f => f && f.pattern).slice(0, H.MAX_OBS);
    const cur = {};   // key -> finding (first wins; duplicates inside one scan collapse)
    finds.forEach(f => { const k = f.pattern + "|" + (f.ck || "-"); if (!cur[k]) cur[k] = f; });
    const digest = Object.keys(cur).sort().join(",") + "|" + Object.keys(cur).sort().map(k => (cur[k].nums || []).join(".")).join(",");

    let page = store.pages[id];
    if (!page) page = store.pages[id] = { domain: scan.domain, path: H.cleanPath(scan.path), first: now, last: now, visits: [], obs: {} };
    let visit = page.visits[page.visits.length - 1];
    const newVisit = !visit || now - visit.end > H.VISIT_GAP_MS || now < visit.start;   // now < start: clock moved back, treat as a new visit
    if (!newVisit && visit.digest === digest && now - visit.end < H.DEDUPE_MS) return { store: store, events: events, skipped: "duplicate" };
    if (newVisit) { visit = { start: now, end: now, scans: 0, keys: {}, notified: {} }; page.visits.push(visit); if (page.visits.length > H.MAX_VISITS) page.visits.shift(); }
    const prev = page.visits.length >= 2 ? page.visits[page.visits.length - 2] : null;
    visit.end = now; visit.scans++; visit.digest = digest; page.last = now;
    const day = H.dayStart(now);

    Object.keys(cur).forEach(k => {
      const f = cur[k], nv = (f.nums || []).join(",");
      let o = page.obs[k];
      if (!o) o = page.obs[k] = { pattern: f.pattern, rule: f.rule || "", first: now, last: now, times: [], days: [], values: [] };
      if (o.times[o.times.length - 1] !== visit.start && o.times.indexOf(visit.start) < 0) { o.times.push(visit.start); if (o.times.length > H.MAX_TIMES) o.times.shift(); }
      o.last = now; o.severity = f.severity; o.confidence = f.confidence;
      if (o.days.indexOf(day) < 0) { o.days.push(day); if (o.days.length > 40) o.days.shift(); }
      const lastV = o.values[o.values.length - 1];
      if (nv && (!lastV || lastV.v !== nv || lastV.visit !== visit.start)) { if (!lastV || lastV.visit !== visit.start) o.values.push({ t: now, v: nv, visit: visit.start }); else lastV.v = nv; if (o.values.length > H.MAX_VALUES) o.values.shift(); }
      if (f.text) o.text = String(f.text).slice(0, 90);
      if (f.verify) o.verify = f.verify;
      visit.keys[k] = nv;
    });

    // events compare this visit with the previous visit of the same page. No previous visit = baseline, nothing to report.
    if (prev) {
      const note = (k, type) => { if (visit.notified[k] === type) return; visit.notified[k] = type; events.push({ type: type, pattern: (page.obs[k] || {}).pattern || k.split("|")[0], key: k, page: id, domain: page.domain, path: page.path, line: page.obs[k] ? H.evidenceLine(page.obs[k], now) : "" }); };
      Object.keys(cur).forEach(k => {
        if (!(k in prev.keys)) { note(k, "new"); return; }
        const a = prev.keys[k], b = visit.keys[k];
        if (a && b && a !== b) note(k, "changed"); else note(k, "persists");
      });
      if (now - visit.start >= H.SETTLE_MS && visit.scans >= 2) Object.keys(prev.keys).forEach(k => { if (!(k in visit.keys)) note(k, "disappeared"); });
      // persistence threshold crossed (reported once per observation)
      Object.keys(cur).forEach(k => { const o = page.obs[k]; if (H.level(o, now) === "persistent" && !o.persistNotified) { o.persistNotified = now; events.push({ type: "persistent", pattern: o.pattern, key: k, page: id, domain: page.domain, path: page.path, line: H.evidenceLine(o, now) }); } });
    }
    H.prune(store, now);   // enforce the page cap after adding this page
    return { store: store, events: events, skipped: null };
  };

  // ---------- evidence ----------
  H.visitCount = o => (o.times || []).length;
  H.daysSpan = o => (o.times && o.times.length ? H.spanDays(Math.min.apply(null, o.times.concat(o.days || [])), o.last) : 0);
  H.unchanged = o => (o.values || []).length >= 3 && o.values.every(x => x.v === o.values[0].v);
  H.level = function (o, now) {
    const v = H.visitCount(o), d = H.daysSpan(o);
    if (d >= H.PERSIST_DAYS && v >= H.PERSIST_VISITS) return "persistent";
    return v >= 2 ? "repeated" : "new";
  };
  H.evidenceLine = function (o, now) {
    const v = H.visitCount(o), d = H.daysSpan(o);
    let s = "Seen on " + v + " visit" + (v === 1 ? "" : "s") + " over " + d + " day" + (d === 1 ? "" : "s");
    if (H.unchanged(o)) s += "; same value every visit";
    return s;
  };
  H.adjustedConfidence = function (o, now) {   // raises the tool's own confidence for persistent claims, never lowers or hides
    let c = +o.confidence || 0; const lv = H.level(o, now);
    if (lv === "persistent") c += 10; if (lv === "persistent" && H.unchanged(o)) c += 5;
    return Math.min(100, Math.round(c));
  };

  // ---------- comparison ----------
  // a, b: visit.keys objects (key -> value string). Returns arrays of keys.
  H.compareKeys = function (prevKeys, curKeys) {
    const out = { persisting: [], new: [], gone: [], changed: [] };
    Object.keys(curKeys).forEach(k => { if (!(k in prevKeys)) out.new.push(k); else if (prevKeys[k] && curKeys[k] && prevKeys[k] !== curKeys[k]) out.changed.push(k); else out.persisting.push(k); });
    Object.keys(prevKeys).forEach(k => { if (!(k in curKeys)) out.gone.push(k); });
    return out;
  };
  H.compareLatest = function (page) {
    const vs = page.visits || [];
    if (vs.length < 2) return null;
    const r = H.compareKeys(vs[vs.length - 2].keys, vs[vs.length - 1].keys);
    r.prevStart = vs[vs.length - 2].start; r.curStart = vs[vs.length - 1].start; return r;
  };

  // ---------- summary for the report page ----------
  H.summarize = function (store, now) {
    store = H.prune(H.normalise(store), now);
    return Object.keys(store.pages).map(id => {
      const p = store.pages[id], cmp = H.compareLatest(p);
      const nameOf = k => (p.obs[k] || { pattern: k.split("|")[0] }).pattern;
      const rows = Object.keys(p.obs).map(k => {
        const o = p.obs[k], d7 = (o.days || []).filter(t => t > now - 7 * DAY).length;
        let trend = "first visit";
        if (cmp) trend = cmp.changed.indexOf(k) >= 0 ? "value changed" : cmp.persisting.indexOf(k) >= 0 ? "persists" : cmp.new.indexOf(k) >= 0 ? "new this visit" : "not in latest visit";
        return { key: k, pattern: o.pattern, rule: o.rule, text: o.text || "", visits: H.visitCount(o), days: H.daysSpan(o), days_last7: d7, first: Math.min.apply(null, o.times), last: o.last, level: H.level(o, now), line: H.evidenceLine(o, now),
          confidence: H.adjustedConfidence(o, now), unchanged: H.unchanged(o), values: (o.values || []).map(x => x.v), verify: o.verify || null, trend: trend };
      }).sort((a, b) => b.last - a.last);
      return { id: id, domain: p.domain, path: p.path, visits: p.visits.length, last: p.last, rows: rows,
        comparison: cmp ? { persisting: cmp.persisting.map(nameOf), new: cmp.new.map(nameOf), gone: cmp.gone.map(nameOf), changed: cmp.changed.map(nameOf), prevStart: cmp.prevStart, curStart: cmp.curStart } : null };
    }).sort((a, b) => b.last - a.last);
  };

  // ---------- notification text ----------
  H.notificationText = function (events) {
    if (!events || !events.length) return null;
    const order = { new: 0, changed: 1, persistent: 2, persists: 3, disappeared: 4 };
    const label = { new: "New", changed: "Changed", persistent: "Persisting 7+ days", persists: "Still present", disappeared: "No longer seen" };
    const ev = events.slice().sort((a, b) => order[a.type] - order[b.type]);
    const first = ev[0];
    const title = "Nudge Trace: " + (ev.length === 1 ? label[first.type] + " on " + first.domain : ev.length + " changes on " + first.domain);
    const msg = ev.slice(0, 3).map(e => label[e.type] + ": possible " + e.pattern.toLowerCase() + (e.line ? " (" + e.line + ")" : "")).join("\n") + (ev.length > 3 ? "\n+" + (ev.length - 3) + " more" : "");
    return { title: title, message: msg };
  };

  g.NTHistory = H;
  if (typeof module !== "undefined" && module.exports) module.exports = H;
})(typeof self !== "undefined" ? self : this);
