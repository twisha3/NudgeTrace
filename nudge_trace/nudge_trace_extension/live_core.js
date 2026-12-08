/* Nudge Trace - live scanning core (pure logic, no DOM, no chrome.* calls).
 * Loaded in the content script before live.js, and by tests/ under Node.
 *
 * MIRRORED FORMULAS (must equal nudge_trace_demo.py; parity is enforced by tests/live_core.test.js):
 *   compute_severity : score = round(100 * (0.40*conf + 0.40*weight + 0.20*clamp(prominence)))   cutoffs HIGH>=75, MEDIUM>=60
 *   compute_risk     : pct = round(clamp(0.60*top + 0.40*mean(top5) + 1.0*distinct_types))       cutoffs HIGH>=75, MEDIUM>=60
 */
(function (g) {
  "use strict";
  const C = {};

  // ---------- hashing / fingerprints ----------
  C.hash = function (s) {
    s = String(s);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(36) + "." + s.length;
  };
  const RX_TIMER_G = /\b\d{1,2}:\d{2}(?::\d{2})?\b/g;
  // Countdown digits change every second; the classifier masks them too, so they must not defeat the cache.
  C.maskTimers = function (s) { return String(s || "").replace(RX_TIMER_G, "#:##"); };

  // Same record fields the existing extractor sends. Position (x/y) is excluded on purpose: scrolling must not invalidate the cache.
  C.fingerprint = function (r) {
    return C.hash([r.tag, C.maskTimers(r.text), r.checked ? 1 : 0, r.has_strike ? 1 : 0, r.input_type || "", r.interactive ? 1 : 0,
      Math.round(r.font_px || 0), (r.font_weight || 0) >= 600 ? 1 : 0, r.color || "", r.bg || "", Math.round((r.opacity == null ? 1 : r.opacity) * 10),
      r.position || "", (r.z_index || 0) >= 1000 ? 1 : 0].join("|"));
  };

  // ---------- scheduler: debounce + max-wait + min-interval + per-minute cap ----------
  C.createScheduler = function (run, o) {
    const opt = Object.assign({ delay: 700, maxWait: 3000, minInterval: 2500, perMinute: 12 }, o || {});
    const now = opt.now || Date.now, st = opt.setTimeout || setTimeout, ct = opt.clearTimeout || clearTimeout;
    let timer = null, firstReq = 0, lastRun = -1e12, runs = [];
    function fire() {
      timer = null; firstReq = 0;
      const t = now();
      runs = runs.filter(x => t - x < 60000);
      if (runs.length >= opt.perMinute) { timer = st(fire, Math.max(1000, 60000 - (t - runs[0]))); return; }
      runs.push(t); lastRun = t;
      run();
    }
    return {
      request() {
        const t = now();
        if (!firstReq) firstReq = t;
        let wait = opt.delay;
        wait = Math.min(wait, Math.max(0, firstReq + opt.maxWait - t));    // never starve under constant churn
        wait = Math.max(wait, Math.max(0, opt.minInterval - (t - lastRun))); // never exceed the scan frequency cap
        if (timer) ct(timer);
        timer = st(fire, wait);
      },
      cancel() { if (timer) { ct(timer); timer = null; } firstReq = 0; },
      pending() { return !!timer; }
    };
  };

  // ---------- severity / risk mirrors ----------
  C.HIGH_CUTOFF = 75; C.MEDIUM_CUTOFF = 60;
  C.level = s => (s >= C.HIGH_CUTOFF ? "HIGH" : (s >= C.MEDIUM_CUTOFF ? "MEDIUM" : "LOW"));
  C.severityScore = function (conf, weight, prominence) {
    const p = Math.max(0, Math.min(1, prominence));
    return Math.max(0, Math.min(100, Math.round(100 * (0.40 * conf + 0.40 * weight + 0.20 * p))));
  };
  C.risk = function (findings) {
    if (!findings.length) return { pct: 0, level: "LOW" };
    const scores = findings.map(f => f.score).sort((a, b) => b - a);
    const top5 = scores.slice(0, 5);
    const types = new Set(findings.map(f => f.pattern)).size;
    let pct = 0.60 * scores[0] + 0.40 * (top5.reduce((a, b) => a + b, 0) / top5.length) + 1.0 * types;
    pct = Math.round(Math.max(0, Math.min(100, pct)));
    return { pct: pct, level: C.level(pct) };
  };
  const SEV_ORDER = { HIGH: 3, MEDIUM: 2, LOW: 1 };
  C.summarizePatterns = function (findings, descByPattern) {
    const groups = new Map();
    findings.forEach(f => {
      let g2 = groups.get(f.pattern);
      if (!g2) { g2 = { pattern: f.pattern, description: (descByPattern && descByPattern[f.pattern]) || "", severity: f.severity, confidence: f.confidence, count: 0, selectors: [] }; groups.set(f.pattern, g2); }
      g2.count++;
      g2.confidence = Math.max(g2.confidence, f.confidence);
      if (SEV_ORDER[f.severity] > SEV_ORDER[g2.severity]) g2.severity = f.severity;
      if (f.selector && g2.selectors.indexOf(f.selector) < 0) g2.selectors.push(f.selector);
    });
    return Array.from(groups.values()).map(x => { x.selectors = x.selectors.slice(0, 5); return x; });
  };

  // ---------- merge cached per-element findings into one page-level list ----------
  // Same de-duplication idea as analyze_records(): same pattern + equal/contained text => keep the strongest.
  // Temporal findings (source === "temporal") are evidence about change over time and are never de-duplicated against text matches.
  C.mergeFindings = function (list, maxFindings) {
    maxFindings = maxFindings || 60;
    const base = list.filter(f => f.source !== "temporal").slice().sort((a, b) => (b.confidence - a.confidence) || (b.score - a.score));
    const kept = [];
    base.forEach(f => {
      const a = String(f.text || "").toLowerCase();
      const dup = kept.some(k => {
        if (k.pattern !== f.pattern) return false;
        const b = String(k.text || "").toLowerCase();
        return a === b || a.indexOf(b) >= 0 || b.indexOf(a) >= 0;
      });
      if (!dup) kept.push(f);
    });
    const temporal = list.filter(f => f.source === "temporal");
    return kept.concat(temporal).sort((a, b) => (b.score - a.score) || (b.confidence - a.confidence)).slice(0, maxFindings);
  };

  // ---------- timers ----------
  // Returns seconds remaining for the first countdown-looking value in text, or null. "10:30 AM" style clock times are ignored.
  C.timerSeconds = function (text) {
    const t = String(text || "");
    let m = /\b(\d{1,2}):([0-5]\d):([0-5]\d)\b(?!\s*[ap]\.?m)/i.exec(t);
    if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
    m = /\b(\d{1,2}):([0-5]\d)\b(?!\s*[ap]\.?m)/i.exec(t);
    if (m) return (+m[1]) * 60 + (+m[2]);
    return null;
  };
  C.fmtSeconds = function (s) {
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60, p = n => (n < 10 ? "0" : "") + n;
    return (h ? p(h) + ":" : "") + p(m) + ":" + p(sec);
  };

  // In-page behaviour of ONE countdown element (it jumps back up / it never moves).
  C.TimerTracker = function () { this.keys = new Map(); };
  C.TimerTracker.prototype.sample = function (key, seconds, nowMs) {
    let st = this.keys.get(key);
    if (!st) { st = { samples: [], jumps: 0, firstT: nowMs, firstS: seconds }; this.keys.set(key, st); }
    const last = st.samples[st.samples.length - 1];
    if (last && seconds > last.s + 5 && nowMs - last.t >= 1000) st.jumps++;
    st.samples.push({ t: nowMs, s: seconds });
    if (st.samples.length > 40) st.samples.shift();
    return st;
  };
  C.TimerTracker.prototype.verdict = function (key) {
    const st = this.keys.get(key);
    if (!st) return null;
    if (st.jumps >= 1) return { kind: "jump_up", level: "MEDIUM", reason: "the countdown went back up while you were on the page" };
    const n = st.samples.length;
    if (n >= 3 && st.samples[n - 1].t - st.samples[0].t >= 30000 && st.samples.every(x => x.s === st.samples[0].s)) {
      return { kind: "static", level: "LOW", reason: "the countdown did not change for " + Math.round((st.samples[n - 1].t - st.samples[0].t) / 1000) + " seconds" };
    }
    return null;
  };

  // Across reloads: was the value consistent with a real deadline? mem = { lastS, lastT, resets } (or null on first sighting).
  // A real countdown to a fixed deadline satisfies expected = lastS - elapsed. A timer that restarts on every load does not.
  C.compareWithMemory = function (mem, seconds, nowMs, opts) {
    const tol = (opts && opts.tolerance) || 30, minGap = (opts && opts.minGapSec) || 60;
    if (!mem || mem.lastS == null) return { status: "first", resets: 0 };
    const elapsed = (nowMs - mem.lastT) / 1000;
    if (elapsed < minGap) return { status: "too_soon", resets: mem.resets || 0 };
    const expected = mem.lastS - elapsed;
    if (expected <= 0) return seconds > 60 ? { status: "restarted", resets: (mem.resets || 0) + 1, expected: 0, elapsed: elapsed } : { status: "consistent", resets: 0 };
    if (seconds >= expected + tol) return { status: "restarted", resets: (mem.resets || 0) + 1, expected: expected, elapsed: elapsed };
    if (Math.abs(seconds - expected) <= tol) return { status: "consistent", resets: 0 };
    return { status: "other", resets: mem.resets || 0 };
  };

  // Build the synthetic finding for a timer. Wording stays cautious ("looks like", "possible").
  C.timerFinding = function (info) {
    // info: { text, selector, level: "LOW"|"MEDIUM", reason, source }
    const conf = info.level === "MEDIUM" ? 0.85 : 0.45;
    const score = Math.min(info.level === "MEDIUM" ? 100 : 59, C.severityScore(conf, 0.70, 0.5));
    return {
      pattern: "Fake Urgency", severity: C.level(score), confidence: Math.round(conf * 100), score: score, source: "temporal",
      rule: "temporal.timer_" + (info.kind || "check"), text: info.text,
      short: "Possible fake urgency: " + info.reason + ". The page cannot prove the deadline is real, and there can be innocent reasons.",
      selector: info.selector || ""
    };
  };

  // ---------- prices (change after a click) ----------
  const RX_PRICE = /(?:\u20b9|rs\.?|inr|\$|usd|\u20ac|\u00a3)\s?([\d,]+(?:\.\d+)?)/i;   // same family as RX_PRICE in nudge_trace_demo.py
  C.parsePrice = function (text) {
    const m = RX_PRICE.exec(String(text || ""));
    if (!m) return null;
    const v = parseFloat(m[1].replace(/,/g, ""));   // Indian grouping (1,23,456) and western (123,456) both reduce to digits
    return isFinite(v) ? v : null;
  };
  C.PriceWatcher = function (windowMs) { this.windowMs = windowMs || 8000; this.armed = null; };
  C.PriceWatcher.prototype.arm = function (label, snapshot, nowMs) { this.armed = { label: label, t: nowMs, before: Object.assign({}, snapshot), reported: new Set() }; };
  C.PriceWatcher.prototype.check = function (current, nowMs) {
    const a = this.armed;
    if (!a) return [];
    if (nowMs - a.t > this.windowMs) { this.armed = null; return []; }
    const out = [];
    Object.keys(current).forEach(k => {
      if (a.reported.has(k) || !(k in a.before)) return;
      const b = a.before[k], n = current[k];
      if (b > 0 && Math.abs(n - b) >= 1 && Math.abs(n - b) / b >= 0.01) { a.reported.add(k); out.push({ key: k, before: b, after: n, label: a.label }); }
    });
    return out;
  };
  C.priceFinding = function (ch, text, selector) {
    const f = function (v) { return "\u20b9" + Math.round(v).toLocaleString("en-IN"); };
    const score = Math.min(59, C.severityScore(0.40, 0.95, 0.5));   // capped at LOW: many innocent reasons (quantity, size, delivery, tax)
    return {
      pattern: "Sneaking", severity: C.level(score), confidence: 40, score: score, source: "temporal", rule: "temporal.price_change",
      text: text, short: "Possible price change after you clicked \u201c" + String(ch.label).slice(0, 30) + "\u201d: " + f(ch.before) + " \u2192 " + f(ch.after) + ". Quantity, size or delivery can explain this; check the total before paying.",
      selector: selector || ""
    };
  };

  // ---------- LRU cache for classification results ----------
  C.LRU = function (cap) { this.cap = cap || 3000; this.m = new Map(); };
  C.LRU.prototype.has = function (k) { return this.m.has(k); };
  C.LRU.prototype.get = function (k) { if (!this.m.has(k)) return undefined; const v = this.m.get(k); this.m.delete(k); this.m.set(k, v); return v; };
  C.LRU.prototype.set = function (k, v) { this.m.delete(k); this.m.set(k, v); if (this.m.size > this.cap) this.m.delete(this.m.keys().next().value); };
  C.LRU.prototype.clear = function () { this.m.clear(); };
  Object.defineProperty(C.LRU.prototype, "size", { get: function () { return this.m.size; } });

  g.NTLive = C;
  if (typeof module !== "undefined" && module.exports) module.exports = C;
})(typeof self !== "undefined" ? self : this);
