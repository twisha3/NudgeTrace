/* Nudge Trace - LIVE MODE (content script, runs only on sites the user turned live mode on for).
 *
 * Adds to the manual "Scan current page" flow; does not replace it.
 *  - MutationObserver (debounced + throttled, see live_core.js) -> re-extracts ONLY changed subtrees
 *  - cache by fingerprint -> only new/changed nodes go to the local engine (127.0.0.1), the same engine and scoring as manual scans
 *  - SPA navigation: pushState/replaceState (via live_main.js), popstate, hashchange, URL poll fallback
 *  - temporal checks: countdown that restarts (in page / across reloads), price that changes after "Add to cart"
 *  - pauses when the tab is hidden; never reads input / textarea / select values (so never passwords or card fields)
 *
 * v1.5: extraction is the SHARED nt_extract.js (same module as content.js), so live and manual scans send identical records
 * (overlay flags, parent ids, checkbox state, shadow DOM, same-origin iframes).
 */
(function () {
  "use strict";
  if (window.__ntLive) return;
  window.__ntLive = true;
  if (!/^https?:$/.test(location.protocol)) return;
  const NT = window.NT, C = window.NTLive;
  if (!NT || !C) return;

  const HOST_ID = "nudge-trace-popup";
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PATH", "IFRAME", "TEMPLATE", "HEAD", "META", "LINK", "INPUT", "TEXTAREA", "SELECT"]);
  const INTERACTIVE = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);
  const LEAF = new Set(["P", "SPAN", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "STRONG", "B", "EM", "I", "SMALL", "TD", "TH", "LABEL"]);
  const BLOCK = new Set(["DIV", "SECTION", "ARTICLE", "ASIDE", "LI", "UL", "OL", "FORM", "TABLE", "TR", "MAIN", "HEADER", "FOOTER", "DIALOG", "FIELDSET", "NAV"]);
  const RX_TIMER_CUE = /(end|expire|left|remaining|hurry|sale|offer|deal|reserved|hold|closes|valid|timer|countdown)/i;
  const RX_PRICE_HINT = /(price|amount|total|payable|grand|subtotal)/i;
  const RX_CART_CLICK = /(add to (cart|bag|basket)|buy now|proceed|checkout|check out|place order|continue|go to (cart|bag))/i;
  const MAX_CANDIDATES = 2500;
  const clean = s => (s || "").replace(/\s+/g, " ").trim();
  const domain = location.hostname.toLowerCase().replace(/^www\./, "");

  // ---------- state ----------
  const elState = new Map();                 // Element -> { el, rec, fp, price?, timerSig? }
  const cache = new C.LRU(4000);             // fingerprint -> findings[] returned by the engine for that node
  const patternMeta = {};                    // pattern name -> description (from engine responses)
  const tracker = new C.TimerTracker();
  const priceW = new C.PriceWatcher(8000);
  const timerEls = new Map();                // sig -> Element
  const timerFindings = new Map();           // sig -> finding
  const loadStatus = new Map();              // sig -> cross-reload comparison (computed once per document load)
  const tempFindings = new Map();            // key -> finding (price changes), cleared on navigation
  const noisy = new WeakMap();
  let timerMem = {}, memDirty = false, lastMemWrite = 0;
  let dirty = new Set(), needFull = true, running = false, started = false, paused = false, consentOK = false;
  let online = true, fails = 0, backoffUntil = 0;
  let observer = null, samplerId = null, lastHref = location.href;
  let lastPayload = null, lastEls = [], lastMeta = [], lastScanTs = 0, lastKeys = null, newCount = 0, newUntil = 0;
  let lastLogDigest = null, lastLogTs = 0, lastBadge = "";

  const send = async function (msg) { try { return await chrome.runtime.sendMessage(msg); } catch (e) { if (/invalidated/i.test(String(e))) shutdown(true); return null; } };

  // ---------- extraction (mirrors content.js) ----------
  function isOurs(el) { return !!(el.closest && el.closest("#" + HOST_ID)); }
  const EXCTX = { ctx: null };
  function toRecord(el, off, meta) {   // shared extractor => live and manual scans send identical record shapes (overlay, pid, checkbox, selected, ...)
    if (!window.NTExtract) return null;
    if (!EXCTX.ctx) EXCTX.ctx = window.NTExtract.newContext();
    return window.NTExtract.recordOf(el, EXCTX.ctx, off, meta);
  }
  function hintOf(el) { return ((el.id || "") + " " + (typeof el.className === "string" ? el.className : "") + " " + (el.getAttribute("itemprop") || "")).slice(0, 160); }
  function extractInto(root, budget) {
    let count = 0;
    if (!EXCTX.ctx) EXCTX.ctx = window.NTExtract.newContext();
    EXCTX.ctx.ov = new WeakMap();                    // overlay cache is per pass (classes change); parent ids stay unique for the whole page
    const visit = (el, off, meta) => {
      const rec = toRecord(el, off, meta);
      if (!rec) return false;
      const s = { el: el, rec: rec, fp: C.fingerprint(rec) };
      const hint = hintOf(el);
      if (rec.text.length <= 120 && C.timerSeconds(rec.text) != null && (RX_TIMER_CUE.test(rec.text) || /(timer|countdown|clock)/i.test(hint))) s.timerSig = C.hash(C.maskTimers(rec.text) + "|" + rec.tag + "|" + hint.split(/\s+/).slice(0, 2).join("."));
      if (rec.text.length <= 40 && RX_PRICE_HINT.test(hint) && C.parsePrice(rec.text) != null) s.price = C.hash(hint.replace(/\d+/g, "#"));
      elState.set(el, s);
      count++;
      return true;
    };
    if (root !== document.body) visit(root, { x: 0, y: 0 }, {});
    window.NTExtract.walk(root, (el, off, meta) => (count < budget ? visit(el, off, meta) : false), { max: budget });
    return count;
  }
  function rootFor(el) {
    let cur = el;
    for (let i = 0; i < 4 && cur && cur !== document.body && cur !== document.documentElement; i++) { if (BLOCK.has(cur.tagName)) return cur; cur = cur.parentElement; }
    return el;
  }
  function collapse(roots) { return roots.filter(a => !roots.some(b => b !== a && b.contains(a))); }

  // ---------- selectors (same strategy as SELECTOR_JS in the engine: unique, nth-of-type aware) ----------
  function stableSelector(el) {
    const ok = c => /^[A-Za-z_][\w-]*$/.test(c);
    const seg = e => {
      let s = e.tagName.toLowerCase();
      const cls = Array.from(e.classList || []).filter(ok).slice(0, 2);
      if (cls.length) s += "." + cls.join(".");
      const p = e.parentElement;
      if (p) { const same = Array.from(p.children).filter(c => c.tagName === e.tagName); if (same.length > 1) s += ":nth-of-type(" + (same.indexOf(e) + 1) + ")"; }
      return s;
    };
    const uniq = (sel, e) => { try { const f = document.querySelectorAll(sel); return f.length === 1 && f[0] === e; } catch (x) { return false; } };
    try {
      if (el.id && /^[A-Za-z][\w-]*$/.test(el.id) && uniq("#" + el.id, el)) return "#" + el.id;
      const parts = [seg(el)];
      let cur = el.parentElement;
      while (cur && cur !== document.documentElement) {
        if (uniq(parts.join(" > "), el)) return parts.join(" > ");
        if (cur.id && /^[A-Za-z][\w-]*$/.test(cur.id) && uniq("#" + cur.id, cur)) { parts.unshift("#" + cur.id); return parts.join(" > "); }
        parts.unshift(seg(cur)); cur = cur.parentElement;
      }
      return parts.join(" > ");
    } catch (e) { return ""; }
  }

  // ---------- the scan cycle ----------
  function priceSnapshot() {
    const out = {}, seen = {};
    elState.forEach(s => {
      if (!s.price || !s.el.isConnected) return;
      seen[s.price] = (seen[s.price] || 0) + 1;
      const v = C.parsePrice(clean(s.el.textContent));
      if (v != null) out[s.price + "#" + seen[s.price]] = v;
    });
    return out;
  }

  async function runCycle(force) {
    if (running) { if (!force) sched.request(); return; }
    if (!consentOK || (!force && (paused || document.hidden))) return;
    const wait = backoffUntil - Date.now();
    if (!force && wait > 0) { setTimeout(() => sched.request(), wait + 50); return; }
    running = true;
    try {
      // 1. re-extract only what changed (or everything after navigation / many changes / forced rescan)
      let roots = null;
      if (!(needFull || dirty.size > 40)) roots = collapse(Array.from(dirty).filter(e => e.isConnected));
      dirty = new Set();
      if (roots === null || roots.some(r => r === document.body || r === document.documentElement)) {
        needFull = false; elState.clear();
        if (document.body) extractInto(document.body, MAX_CANDIDATES);
      } else {
        roots.forEach(r => {
          Array.from(elState.keys()).forEach(el => { if (r.contains(el)) elState.delete(el); });
          extractInto(r, MAX_CANDIDATES);
        });
      }
      elState.forEach((s, el) => { if (!el.isConnected) elState.delete(el); });
      elState.forEach(s => { if (s.timerSig && !timerEls.has(s.timerSig)) timerEls.set(s.timerSig, s.el); });

      // 2. classify only fingerprints the engine has not seen
      const need = [], inBatch = new Set();
      elState.forEach(s => { if (!cache.has(s.fp) && !inBatch.has(s.fp)) { inBatch.add(s.fp); need.push(s); } });
      if (need.length) {
        const batch = need.map((s, i) => Object.assign({}, s.rec, { idx: i }));
        let ctx = 0;   // decline-vs-accept comparison needs the page's interactive controls as context (results for them are discarded)
        elState.forEach(s => { if (ctx < 60 && s.rec.interactive && s.rec.text.length <= 60 && !inBatch.has(s.fp)) { inBatch.add(s.fp); batch.push(Object.assign({}, s.rec, { idx: batch.length })); ctx++; } });
        const resp = await send({ type: "nt-scan", body: { records: batch, vw: innerWidth, vh: innerHeight } });
        if (!resp || resp.error) {
          if (resp && resp.error === "consent") { consentOK = false; stopObserving(); }
          else { fails++; online = false; backoffUntil = Date.now() + Math.min(60000, 5000 * Math.pow(2, fails - 1)); }
          reportState(); rerender(); return;
        }
        fails = 0; online = true;
        const byIdx = {};
        (resp.payload.findings || []).forEach(f => { if (f.idx < need.length) (byIdx[f.idx] = byIdx[f.idx] || []).push({ pattern: f.pattern, severity: f.severity, confidence: f.confidence, score: f.score, text: f.text, short: f.short }); });
        (resp.payload.patterns || []).forEach(p => { patternMeta[p.pattern] = p.description; });
        need.forEach((s, i) => cache.set(s.fp, byIdx[i] || []));   // negative results are cached too
      }

      // 3. change-over-time checks
      const now = Date.now();
      const changes = priceW.check(priceSnapshot(), now);
      changes.forEach(ch => {
        const s = Array.from(elState.values()).find(x => x.price && ch.key.indexOf(x.price + "#") === 0);
        tempFindings.set("price:" + ch.key, Object.assign(C.priceFinding(ch, s ? s.rec.text : "", s ? stableSelector(s.el) : ""), { _el: s ? s.el : null }));
      });
      sampleTimers(true);
      verifyStockClaims();

      // 4. merge cached per-node findings + temporal findings into one page-level payload
      const list = [];
      elState.forEach(s => { const fs = cache.get(s.fp); if (fs && fs.length) fs.forEach(f => list.push(Object.assign({}, f, { _el: s.el }))); });
      timerFindings.forEach((f, sig) => { const el = timerEls.get(sig); if (el && el.isConnected) list.push(Object.assign({}, f, { _el: el })); });
      tempFindings.forEach(f => { list.push(f); });
      const merged = C.mergeFindings(list, 60);
      const els = [], meta = [];
      const findings = merged.map((f, i) => {
        const el = f._el || null;
        const selector = f.selector || (el ? stableSelector(el) : "");
        els[i] = el; meta[i] = { selector: selector, sig: clean(f.text).slice(0, 40) };
        return { idx: i, pattern: f.pattern, severity: f.severity, confidence: f.confidence, score: f.score, text: String(f.text || "").slice(0, 90), short: f.short, selector: selector, rule: f.rule, source: f.source };
      });
      const payload = { findings: findings, risk: C.risk(findings), patterns: C.summarizePatterns(findings, patternMeta), live: true };
      lastPayload = payload; lastEls = els; lastMeta = meta; lastScanTs = now;
      const keys = new Set(findings.map(f => f.pattern + "|" + C.hash(f.text)));
      if (lastKeys) { newCount = Array.from(keys).filter(k => !lastKeys.has(k)).length; if (newCount) { newUntil = now + 10000; setTimeout(rerender, 10200); } }
      lastKeys = keys;
      deliver();
      logIfChanged(payload, keys);
    } catch (e) {
      if (/invalidated/i.test(String(e))) shutdown(true);
    } finally { running = false; }
  }

  function deliver() {
    if (!lastPayload) return;
    window.__ntEls = lastEls;                       // keeps the existing "click a row to jump" handler working
    if (window.__ntPanel) window.__ntPanel.setCfg(lastPayload);
    reportState();
  }
  function rerender() { if (window.__ntPanel && lastPayload) window.__ntPanel.setCfg(lastPayload); }
  function reportState() {
    const st = paused ? { paused: true } : (!online ? { offline: true } : { count: lastPayload ? lastPayload.findings.length : 0, level: lastPayload ? lastPayload.risk.level : "LOW" });
    const sig = JSON.stringify(st);
    if (sig === lastBadge) return;
    lastBadge = sig; send({ type: "nt-live-state", state: st });
  }
  function logIfChanged(payload, keys) {
    const digest = Array.from(keys).sort().join(",");
    const now = Date.now();
    if (digest === lastLogDigest || now - lastLogTs < 10000) return;
    lastLogDigest = digest; lastLogTs = now;
    if (window.__ntOnScan) window.__ntOnScan(payload, "live");
  }

  // Claimed stock vs the quantity selector's maximum (roadmap package 4). Only tests what the page lets us test; otherwise stays "possible".
  function verifyStockClaims() {
    const H = window.NTHistory;
    if (!H) return;
    tempFindings.forEach((f, k) => { if (k.indexOf("stock:") === 0 && f._el && !f._el.isConnected) tempFindings.delete(k); });
    let max = null, read = false;
    elState.forEach(s => {
      const fs = cache.get(s.fp);
      if (!fs || !fs.some(f => f.pattern === "Fake Scarcity")) return;
      const claimed = H.stockClaim(s.rec.text);
      if (claimed == null) return;
      if (!read) { max = H.readQtyMax(document); read = true; }
      const v = H.verifyStock(claimed, max), key = "stock:" + C.hash(s.rec.text);
      if (v && v.status === "inconsistent") tempFindings.set(key, Object.assign(H.stockFinding(v, s.rec.text), { _el: s.el, selector: stableSelector(s.el) }));
      else tempFindings.delete(key);
    });
  }

  // ---------- timers: sampling + cross-reload memory ----------
  function sampleTimers(quiet) {
    const now = Date.now();
    timerEls.forEach((el, sig) => {
      if (!el.isConnected) { timerEls.delete(sig); timerFindings.delete(sig); return; }
      const secs = C.timerSeconds(clean(el.textContent));
      if (secs == null) return;
      const first = !tracker.keys.has(sig);
      tracker.sample(sig, secs, now);
      if (first && !loadStatus.has(sig)) {   // first sighting in this document load -> compare with what the same timer showed last time
        const dm = timerMem[domain] || (timerMem[domain] = {});
        const cmp = C.compareWithMemory(dm[sig], secs, now);
        loadStatus.set(sig, Object.assign({ firstS: secs, lastS: dm[sig] ? dm[sig].lastS : null }, cmp));
      }
      const ls = loadStatus.get(sig);
      const dm2 = timerMem[domain] || (timerMem[domain] = {});
      dm2[sig] = { lastS: secs, lastT: now, resets: ls ? ls.resets : 0, ts: now }; memDirty = true;

      let verdict = tracker.verdict(sig), text = clean(el.textContent).slice(0, 90);
      if (ls && ls.status === "restarted") {
        const lvl = ls.resets >= 2 ? "MEDIUM" : "LOW";
        const v2 = { kind: "reload", level: lvl, reason: "it showed " + C.fmtSeconds(ls.firstS) + " again about " + Math.max(1, Math.round(ls.elapsed / 60)) + " min after you last saw " + C.fmtSeconds(ls.lastS) + " (a real deadline would be near " + C.fmtSeconds(ls.expected) + ")" };
        if (!verdict || (v2.level === "MEDIUM" && verdict.level !== "MEDIUM")) verdict = v2;
      }
      if (verdict) {
        const f = C.timerFinding({ text: text, level: verdict.level, reason: verdict.reason, kind: verdict.kind, selector: "" });
        const prev = timerFindings.get(sig);
        timerFindings.set(sig, f);
        if ((!prev || prev.short !== f.short) && !quiet) sched.request();
      }
    });
    flushMemory(false);
  }
  function loadTimerMemory(raw) {
    timerMem = {};
    const cutoff = Date.now() - 24 * 3600 * 1000;
    Object.keys(raw || {}).forEach(d => {
      const keep = {};
      Object.keys(raw[d] || {}).forEach(k => { if (raw[d][k] && raw[d][k].ts >= cutoff) keep[k] = raw[d][k]; });
      if (Object.keys(keep).length) timerMem[d] = keep;
    });
  }
  function flushMemory(force) {
    const now = Date.now();
    if (!memDirty || (!force && now - lastMemWrite < 10000)) return;
    memDirty = false; lastMemWrite = now;
    Object.keys(timerMem).forEach(d => { const ks = Object.keys(timerMem[d]); if (ks.length > 20) ks.sort((a, b) => timerMem[d][a].ts - timerMem[d][b].ts).slice(0, ks.length - 20).forEach(k => delete timerMem[d][k]); });
    const ds = Object.keys(timerMem);
    if (ds.length > 50) ds.sort((a, b) => Math.max(...Object.values(timerMem[a]).map(x => x.ts)) - Math.max(...Object.values(timerMem[b]).map(x => x.ts))).slice(0, ds.length - 50).forEach(d => delete timerMem[d]);
    try { chrome.storage.local.set({ [NT.KEYS.timers]: timerMem }); } catch (e) {}
  }

  // ---------- scheduler + observer ----------
  const sched = C.createScheduler(() => runCycle(false), { delay: 700, maxWait: 3000, minInterval: 2500, perMinute: 12 });

  function onMutations(muts) {
    if (paused || !consentOK || document.hidden) return;
    let relevant = false;
    const now = Date.now();
    for (const m of muts) {
      const tgt = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!tgt || SKIP_TAGS.has(tgt.tagName) || isOurs(tgt)) continue;
      if (m.type === "characterData" && C.maskTimers(m.target.data) === C.maskTimers(m.oldValue || "")) continue;   // countdown tick: sampled separately
      let n = noisy.get(tgt);
      if (!n || now - n.t > 5000) n = { n: 0, t: now };
      n.n++; noisy.set(tgt, n);
      if (n.n > 20) continue;                                                                                           // animation / ticker: ignore
      if (m.type === "childList" && !m.addedNodes.length && !m.removedNodes.length) continue;
      dirty.add(rootFor(tgt)); relevant = true;
      if (dirty.size > 150) { needFull = true; dirty = new Set(); }
    }
    if (relevant) sched.request();
  }
  function startObserving() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, characterDataOldValue: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-hidden", "open"] });
    if (!samplerId) samplerId = setInterval(() => sampleTimers(false), 5000);
  }
  function stopObserving() {
    if (observer) { observer.disconnect(); observer = null; }
    if (samplerId) { clearInterval(samplerId); samplerId = null; }
    sched.cancel();
  }
  function onVisibility() {
    if (document.hidden) { stopObserving(); flushMemory(true); }
    else if (started && consentOK && !paused) { startObserving(); needFull = true; sched.request(); }
  }
  function onUrl() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    tempFindings.clear(); priceW.armed = null; lastKeys = null; lastLogDigest = null; newCount = 0;
    needFull = true; sched.request();
  }
  function onClick(e) {
    const b = e.target && e.target.closest ? e.target.closest("button,a,[role=button],input[type=submit],input[type=button]") : null;
    if (!b || isOurs(b)) return;
    const label = clean(b.tagName === "INPUT" ? (b.value || "") : b.textContent) || b.getAttribute("aria-label") || "";   // button caption only; never a text field value
    if (RX_CART_CLICK.test(label)) {
      priceW.arm(label, priceSnapshot(), Date.now());
      setTimeout(() => sched.request(), 1500); setTimeout(() => sched.request(), 4500);
    }
  }

  // ---------- panel integration (hooks defined in the small diff to content.js) ----------
  function hhmmss(ts) { const d = new Date(ts), p = n => (n < 10 ? "0" : "") + n; return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds()); }
  function stripHtml() {
    const dot = paused ? "#98a2b3" : (!online ? "#d93025" : "#1e8e3e");
    const label = paused ? "Live paused" : (!online ? "Live: engine offline" : "Live");
    let meta = "";
    if (paused) meta = "Press Resume to keep checking as you shop";
    else if (!online) meta = "Start it with: python nudge_trace_demo.py --serve";
    else if (lastScanTs) meta = "Last checked " + hhmmss(lastScanTs) + (newCount && Date.now() < newUntil ? " \u00b7 +" + newCount + " new" : "");
    else meta = "Checking\u2026";
    return '<style>.ntl{display:flex;align-items:center;gap:8px;padding:6px 14px;background:#f9fafb;border-bottom:1px solid #eaecf0;font-size:12.5px;color:#475467}' +
      '.ntl .d{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:' + dot + '}.ntl b{color:#101828}.ntl .m{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.ntl button{background:none;border:0;color:#1d4ed8;font-weight:600;font-size:12.5px;cursor:pointer;padding:2px 0;font-family:inherit}.ntl button:hover{text-decoration:underline}' +
      '.ntl button:focus-visible{outline:2px solid #2563eb;outline-offset:2px}</style>' +
      '<div class="ntl" role="status" aria-live="polite"><span class="d" aria-hidden="true"></span><b>' + label + '</b><span class="m">' + meta + '</span>' +
      '<button id="ntl-pause" aria-pressed="' + paused + '">' + (paused ? "Resume" : "Pause") + '</button><button id="ntl-off">Off for this site</button></div>';
  }
  function afterRender(root) {
    const p = root.getElementById("ntl-pause");
    if (p) p.onclick = () => { try { chrome.storage.local.set({ [NT.KEYS.paused]: !paused }); } catch (e) {} };
    const off = root.getElementById("ntl-off");
    if (off) off.onclick = async () => { await send({ type: "nt-live-unregister", origin: location.origin }); shutdown(false); };
    const rs = root.getElementById("nt-rescan");   // live mode: "Scan current page" re-reads the page itself (full, fresh)
    if (rs) rs.onclick = () => { rs.textContent = "Scanning\u2026"; needFull = true; cache.clear(); runCycle(true); };
  }
  function flash(el) {
    try { const old = el.style.outline; el.style.outline = "3px solid #2563eb"; setTimeout(() => { el.style.outline = old; }, 1600); } catch (e) {}
  }
  function findByText(sig) {
    if (!sig) return null;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n, i = 0;
    while ((n = w.nextNode()) && i++ < 20000) { if (clean(n.data).indexOf(sig) >= 0 && n.parentElement && !isOurs(n.parentElement)) return n.parentElement; }
    return null;
  }
  // Used by the row-click handler. If the original node was replaced (framework re-render) we re-find it and highlight it.
  window.__ntResolve = function (idx) {
    const i = +idx, el = lastEls[i];
    if (el && el.isConnected) return el;
    const m = lastMeta[i];
    if (!m) return null;
    let found = null;
    try { if (m.selector) { const c = document.querySelector(m.selector); if (c && clean(c.textContent).indexOf(m.sig) >= 0) found = c; } } catch (e) {}
    if (!found) found = findByText(m.sig);
    if (found) { lastEls[i] = found; flash(found); }
    return found;
  };

  // ---------- lifecycle ----------
  function start() {
    if (started || !consentOK) return;
    started = true;
    window.__ntLiveStrip = stripHtml; window.__ntAfterRender = afterRender;
    if (!paused) startObserving();
    needFull = true; sched.request(); reportState(); rerender();
  }
  function shutdown(contextGone) {
    stopObserving(); started = false; consentOK = false;
    window.__ntLiveStrip = null; window.__ntAfterRender = null; window.__ntResolve = undefined;
    if (!contextGone) send({ type: "nt-live-state", state: { clear: true } });
    if (window.__ntPanel && lastPayload) { try { window.__ntPanel.setCfg(lastPayload); } catch (e) {} }
  }
  function onStorage(changes, area) {
    if (area !== "local") return;
    if (changes[NT.KEYS.paused]) {
      paused = !!changes[NT.KEYS.paused].newValue;
      if (paused) { stopObserving(); } else if (started) { startObserving(); needFull = true; sched.request(); }
      reportState(); rerender();
    }
    if (changes[NT.KEYS.consent]) {
      const c = changes[NT.KEYS.consent].newValue;
      consentOK = !!(c && c.accepted === true && c.termsVersion === NT.TERMS_VERSION);
      if (consentOK) start(); else if (started) { stopObserving(); started = false; }
    }
  }
  window.addEventListener("nt-panel-ready", () => { if (started) deliver(); });   // keep the panel and click targets in one index space
  window.addEventListener("nt-urlchange", onUrl);
  window.addEventListener("popstate", onUrl);
  window.addEventListener("hashchange", onUrl);
  window.addEventListener("pagehide", () => flushMemory(true));
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("click", onClick, true);
  setInterval(() => { if (!document.hidden && location.href !== lastHref) onUrl(); }, 1000);   // fallback when no event fires

  (async function init() {
    try {
      const st = await chrome.storage.local.get([NT.KEYS.consent, NT.KEYS.paused, NT.KEYS.timers]);
      const c = st[NT.KEYS.consent];
      consentOK = !!(c && c.accepted === true && c.termsVersion === NT.TERMS_VERSION);
      paused = !!st[NT.KEYS.paused];
      loadTimerMemory(st[NT.KEYS.timers]);
      chrome.storage.onChanged.addListener(onStorage);
      if (consentOK) start();
    } catch (e) {}
  })();
})();
