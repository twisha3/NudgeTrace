/* Nudge Trace - time, expenses and savings (pure functions; browser, service worker and Node; no chrome.* calls, no DOM).
 *
 * WHERE THE NUMBERS COME FROM (the report labels each one):
 *   MEASURED   time spent  = seconds the website was the active tab of the focused window while you were not idle. Counted by the extension.
 *   DETECTED   expenses / savings read automatically from an order-confirmation page (purchase_core.js / purchase.js), exactly as the page states them.
 *   ENTERED    expenses / savings you typed in (optional), exactly as you typed them.
 *   ESTIMATE   expenses / savings you typed in and ticked "this is an estimate".
 * Nothing here ever guesses a price. Detected, entered and estimated amounts are never added together, and amounts in different currencies are never added together.
 *
 * Time store   { days: { "YYYY-MM-DD": { "example.com": milliseconds } } }      (kept RETENTION_DAYS, like the rest of the history)
 * Money store  { entries: [ { id, domain, kind: "expense"|"saving", amount, cur, basis: "detected"|"entered"|"estimate", date: "YYYY-MM-DD", note, created } ] }
 */
(function (g) {
  "use strict";
  const F = {};
  const DAY = 86400000;
  F.RETENTION_DAYS = 30;
  F.MAX_GAP_MS = 120000;                  // one counted segment never exceeds 2 minutes (sleep / missed events cannot inflate the time)
  F.MAX_ENTRIES = 2000; F.MAX_DOMAINS_PER_DAY = 300;
  F.CURRENCIES = { INR: "\u20b9", USD: "$", EUR: "\u20ac", GBP: "\u00a3" };
  F.KINDS = ["expense", "saving"];
  F.BASES = ["detected", "entered", "estimate"];
  F.TAGS = ["pressure", "subscription"];   // v1.5: "pressure" = site showed a possible urgency/scarcity flag recently; "subscription" = page mentions a trial / renewal

  const pad = n => (n < 10 ? "0" : "") + n;
  F.dayKey = ts => { const d = new Date(ts); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  F.keyFor = (base, uid) => (uid ? base + ":" + uid : base);   // plain key (the optional-parameter form is kept only so older callers keep working)

  // "https://www.Example.com/path?q=1" or "example.com" -> "example.com"; anything that is not a plausible host name -> ""
  F.cleanDomain = function (s) {
    s = String(s == null ? "" : s).trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").split(/[\/?#]/)[0].replace(/:\d+$/, "").replace(/^www\./, "");
    return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(s) ? s : "";
  };
  F.domainOfUrl = function (url) {   // only http(s) pages count as "websites"
    try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? F.cleanDomain(u.hostname) : ""; } catch (e) { return ""; }
  };

  // ---------- time ----------
  F.normaliseTime = function (raw) {
    const out = { days: {} };
    if (raw && typeof raw === "object" && raw.days && typeof raw.days === "object") {
      Object.keys(raw.days).forEach(k => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !raw.days[k] || typeof raw.days[k] !== "object") return;
        const d = {};
        Object.keys(raw.days[k]).forEach(dom => { const v = raw.days[k][dom]; if (F.cleanDomain(dom) === dom && isFinite(v) && v > 0) d[dom] = Math.round(v); });
        if (Object.keys(d).length) out.days[k] = d;
      });
    }
    return out;
  };
  F.addTime = function (store, domain, ms, now) {
    domain = F.cleanDomain(domain); ms = Math.round(Math.min(Math.max(+ms || 0, 0), F.MAX_GAP_MS));
    if (!domain || !ms) return store;
    const k = F.dayKey(now), day = store.days[k] || (store.days[k] = {});
    if (!(domain in day) && Object.keys(day).length >= F.MAX_DOMAINS_PER_DAY) return store;
    day[domain] = (day[domain] || 0) + ms;
    return store;
  };
  F.pruneTime = function (store, now, days) {
    const cutoff = F.dayKey(now - (days || F.RETENTION_DAYS) * DAY);
    Object.keys(store.days).forEach(k => { if (k < cutoff) delete store.days[k]; });
    return store;
  };
  // sinceMs = 0 means everything stored. Returns Map domain -> { ms, days } sorted by time, largest first.
  F.timeByDomain = function (store, sinceMs) {
    const from = sinceMs ? F.dayKey(sinceMs) : "0000-00-00", m = new Map();
    Object.keys(store.days).sort().forEach(k => {
      if (k < from) return;
      Object.keys(store.days[k]).forEach(dom => { const e = m.get(dom) || { ms: 0, days: 0 }; e.ms += store.days[k][dom]; e.days++; m.set(dom, e); });
    });
    return new Map(Array.from(m.entries()).sort((a, b) => b[1].ms - a[1].ms));
  };
  F.fmtDuration = function (ms) {
    const m = Math.round((ms || 0) / 60000);
    if (!ms) return "0m";
    if (m < 1) return "<1m";
    const h = Math.floor(m / 60);
    return h ? h + "h " + pad(m % 60) + "m" : m + "m";
  };

  // ---------- money (user entered) ----------
  F.normaliseMoney = function (raw) {
    const out = { entries: [], unread: {} };   // unread: { domain: n } order pages seen whose total could not be read
    if (raw && raw.unread && typeof raw.unread === "object") Object.keys(raw.unread).forEach(d => { const n = Math.round(+raw.unread[d]); if (F.cleanDomain(d) === d && n > 0) out.unread[d] = Math.min(n, 9999); });
    if (raw && Array.isArray(raw.entries)) raw.entries.forEach(e => { const c = F.cleanEntry(e, null); if (c.entry) out.entries.push(c.entry); });
    out.entries = out.entries.slice(-F.MAX_ENTRIES);
    return out;
  };
  // Validates one entry. now = null skips the "not in the future" check (used when re-reading stored entries).
  F.cleanEntry = function (raw, now) {
    raw = raw || {};
    const domain = F.cleanDomain(raw.domain);
    if (!domain) return { error: "Enter the website name, for example amazon.in" };
    if (F.KINDS.indexOf(raw.kind) < 0) return { error: "Choose expense or saving" };
    const amount = Math.round(parseFloat(String(raw.amount).replace(/,/g, "")) * 100) / 100;
    if (!isFinite(amount) || amount <= 0 || amount > 1e9) return { error: "Enter an amount greater than 0" };
    if (!F.CURRENCIES[raw.cur]) return { error: "Choose a currency" };
    const basis = raw.basis === "estimate" ? "estimate" : raw.basis === "detected" ? "detected" : "entered";
    let date = String(raw.date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date + "T12:00:00").getTime())) return { error: "Enter a valid date" };
    if (now != null && date > F.dayKey(now)) return { error: "The date cannot be in the future" };
    const tags = (Array.isArray(raw.tags) ? raw.tags : []).filter((t, i, a) => F.TAGS.indexOf(t) >= 0 && a.indexOf(t) === i);
    const note = String(raw.note || "").replace(/\s+/g, " ").trim().slice(0, 120);
    return { entry: { id: String(raw.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 8))).slice(0, 40), domain: domain, kind: raw.kind, amount: amount, cur: raw.cur, basis: basis, date: date, note: note, tags: tags, created: +raw.created || (now || Date.now()) } };
  };
  F.addEntry = function (store, raw, now) {
    const c = F.cleanEntry(raw, now);
    if (c.error) return { store: store, error: c.error };
    store.entries.push(c.entry);
    if (store.entries.length > F.MAX_ENTRIES) store.entries = store.entries.slice(-F.MAX_ENTRIES);
    return { store: store, entry: c.entry };
  };
  // Automatic purchase detection. p = { domain, total, cur, discount, ref, unread }. Same order seen again (reload, revisit) is recorded once.
  F.recordPurchase = function (store, p, now) {
    const domain = F.cleanDomain(p && p.domain); if (!domain) return { store: store, error: "no-domain" };
    const tags = (Array.isArray(p.tags) ? p.tags : []);
    if (p.unread) { store.unread = store.unread || {}; store.unread[domain] = Math.min((store.unread[domain] || 0) + 1, 9999); return { store: store, unread: true }; }
    const ref = String(p.ref || "").slice(0, 80), id = "auto-" + F.hashId(domain + "|" + ref);
    if (store.entries.some(e => e.id === id + "-x")) return { store: store, duplicate: true };
    const date = F.dayKey(now), base = { domain: domain, cur: p.cur, date: date, basis: "detected", note: "Detected on the order page", created: now };
    base.tags = tags;
    const a = F.addEntry(store, Object.assign({ id: id + "-x", kind: "expense", amount: p.total }, base), now);
    if (a.error) return { store: store, error: a.error };
    const added = [a.entry];
    if (+p.discount > 0) { const b = F.addEntry(store, Object.assign({ id: id + "-s", kind: "saving", amount: p.discount }, base), now); if (b.entry) added.push(b.entry); }
    return { store: store, added: added };
  };
  // v1.5 read-only look at the pattern-tracking store (history_core.js): was a MEDIUM/HIGH urgency or scarcity flag seen on this site in the last 24 h?
  // An indicator only: needs "Keep a local history" on, otherwise there is simply no data and nothing is flagged.
  F.pressureTags = function (hist, domain, now) {
    domain = F.cleanDomain(domain); let hit = false;
    const pages = (hist && hist.pages) || {};
    Object.keys(pages).forEach(id => { const p = pages[id]; if (!p || p.domain !== domain) return; Object.keys(p.obs || {}).forEach(k => { const o = p.obs[k];
      if (o && /urgency|scarcity|timer/.test(String(o.rule || o.pattern || "").toLowerCase()) && (o.severity === "HIGH" || o.severity === "MEDIUM") && now - (o.last || 0) <= DAY) hit = true; }); });
    return hit ? ["pressure"] : [];
  };
  // Monthly budget: detected + entered expenses (estimates excluded) in the budget's currency, this calendar month.
  F.budgetStatus = function (entries, budget, now) {
    if (!budget || !(+budget.amount > 0) || !F.CURRENCIES[budget.cur]) return null;
    const month = F.dayKey(now).slice(0, 7); let spent = 0;
    entries.forEach(e => { if (e.kind === "expense" && e.basis !== "estimate" && e.cur === budget.cur && e.date.slice(0, 7) === month) spent += e.amount; });
    spent = Math.round(spent * 100) / 100;
    return { month: month, spent: spent, limit: +budget.amount, cur: budget.cur, over: spent >= +budget.amount };
  };
  // Spending / savings per day for one currency (chart data). Estimates excluded.
  F.byDay = function (entries, kind, cur, sinceMs) {
    const m = {}; entries.forEach(e => { if (e.kind === kind && e.cur === cur && e.basis !== "estimate" && (!sinceMs || e.date >= F.dayKey(sinceMs))) m[e.date] = Math.round(((m[e.date] || 0) + e.amount) * 100) / 100; }); return m;
  };
  F.mainCurrency = function (entries, sinceMs) {
    const c = {}; entries.forEach(e => { if (!sinceMs || e.date >= F.dayKey(sinceMs)) c[e.cur] = (c[e.cur] || 0) + 1; });
    return Object.keys(c).sort((a, b) => c[b] - c[a])[0] || null;
  };
  F.entriesCSV = function (entries) {
    const q = v => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const cols = ["date", "domain", "kind", "amount", "cur", "basis", "tags", "note"];
    return [cols.join(",")].concat(entries.slice().sort((a, b) => (a.date < b.date ? 1 : -1)).map(e => cols.map(c => q(c === "tags" ? (e.tags || []).join(" ") : e[c])).join(","))).join("\r\n");
  };
  F.hashId = function (s) { let h = 0x811c9dc5; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); };
  F.removeEntry = function (store, id) { store.entries = store.entries.filter(e => e.id !== id); return store; };

  const inRange = (e, sinceMs) => !sinceMs || e.date >= F.dayKey(sinceMs);
  const emptyBucket = () => ({ detected: {}, entered: {}, estimate: {}, n: 0 });
  const addTo = (b, e) => { b[e.basis][e.cur] = Math.round(((b[e.basis][e.cur] || 0) + e.amount) * 100) / 100; b.n++; };
  // kind = "expense" | "saving". Returns Map domain -> { entered: {INR: 1200}, estimate: {INR: 300}, n }
  F.moneyByDomain = function (entries, kind, sinceMs) {
    const m = new Map();
    entries.forEach(e => { if (e.kind !== kind || !inRange(e, sinceMs)) return; if (!m.has(e.domain)) m.set(e.domain, emptyBucket()); addTo(m.get(e.domain), e); });
    return m;
  };
  F.moneyTotal = function (entries, kind, sinceMs) {
    const b = emptyBucket();
    entries.forEach(e => { if (e.kind === kind && inRange(e, sinceMs)) addTo(b, e); });
    return b;
  };
  // { INR: 1200, USD: 10 } -> "\u20b91,200.00 + $10.00"; empty -> "-"
  F.fmtMoney = function (byCur) {
    const parts = Object.keys(byCur || {}).sort().map(c => (F.CURRENCIES[c] || c + " ") + byCur[c].toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    return parts.length ? parts.join(" + ") : "-";
  };

  g.NTFinance = F;
  if (typeof module !== "undefined" && module.exports) module.exports = F;
})(typeof self !== "undefined" ? self : this);
