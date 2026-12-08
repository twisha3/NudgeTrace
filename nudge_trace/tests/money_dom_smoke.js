// jsdom smoke test of the new report sections. NODE_PATH=/path/to/node_modules node tests/money_dom_smoke.js
const { JSDOM } = require("jsdom"), fs = require("fs"), path = require("path"), assert = require("assert");
const EXT = path.join(__dirname, "..", "nudge_trace_extension"), ext = p => fs.readFileSync(path.join(EXT, p), "utf8");
const sleep = ms => new Promise(r => setTimeout(r, ms));
function page(file, store, scripts) {
  const dom = new JSDOM(ext(file).replace(/<script[^>]*src=[^>]*><\/script>/g, ""), { url: "chrome-extension://x/" + file + "?site=amazon.in", runScripts: "outside-only", pretendToBeVisual: true }), w = dom.window;
  const listeners = [];
  w.chrome = { storage: { local: {
    get: async k => { const o = {}; (Array.isArray(k) ? k : [k]).forEach(n => { if (n in store) o[n] = JSON.parse(JSON.stringify(store[n])); }); return o; },
    set: async o => { Object.keys(o).forEach(n => { store[n] = JSON.parse(JSON.stringify(o[n])); }); }, remove: async k => { (Array.isArray(k) ? k : [k]).forEach(n => delete store[n]); } }, onChanged: { addListener: f => listeners.push(f) } },
    permissions: { contains: async () => true, request: async () => true }, runtime: { sendMessage: async () => ({ ok: true }) } };
  w.confirm = () => true; w.Chart = function () { this.destroy = () => {}; };
  // jsdom has no crypto.subtle / TextEncoder (real extension pages do); lend it Node's WebCrypto so the password hashing runs for real.
  const nodeCrypto = require("crypto").webcrypto;
  Object.defineProperty(w, "crypto", { value: { subtle: nodeCrypto.subtle, getRandomValues: a => nodeCrypto.getRandomValues(a) }, configurable: true });
  w.TextEncoder = TextEncoder; w.Uint8Array = Uint8Array;
  scripts.forEach(s => w.eval(ext(s)));
  return w;
}
const D = 86400000, today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
(async () => {
  // ---------- report ----------
  const store = { nt_consent: { accepted: true, termsVersion: "2026-11-29", ts: 1 }, nt_settings: { trackTime: true },
    nt_time: { days: { [today()]: { "amazon.in": 3600000 * 1.5, "myntra.com": 600000 } } } };
  const w = page("report.html", store, ["nt_shared.js", "finance_core.js", "analytics.js", "report_money.js"]), $ = id => w.document.getElementById(id);
  await w.NTReportMoney.render({ scans: [{ scan_id: "s1", ts: Date.now(), domain: "amazon.in", mode: "manual", risk_pct: 60, risk_level: "HIGH", n_findings: 1, ext_version: "1.3" }], findings: [{ scan_id: "s1", ts: Date.now(), domain: "amazon.in", rule_id: "fake_urgency", severity: "HIGH", score: 80 }] });
  assert.strictEqual($("f-domain").value, "amazon.in", "?site= pre-fills the form");
  assert.match($("b-time").textContent, /amazon\.in\s*1h 30m/); assert.match($("b-time").textContent, /All websites\s*1h 40m/);
  assert.match($("b-exp").textContent, /No expense recorded/); assert.match($("b-sav").textContent, /detected automatically from order-confirmation/);
  assert.match($("time-status").textContent, /Time tracking is ON/); assert.match($("b-sites").textContent, /Dark-pattern score\s*80 \/ 100 from 1 scan/);
  const submit = (o) => { $("f-domain").value = o.domain; $("f-kind").value = o.kind; $("f-amount").value = o.amount; $("f-cur").value = o.cur || "INR"; $("f-est").checked = !!o.est; $("add-form").dispatchEvent(new w.Event("submit", { cancelable: true })); return sleep(60); };
  await submit({ domain: "amazon.in", kind: "expense", amount: "1,200" }); await submit({ domain: "amazon.in", kind: "expense", amount: "300", est: true });
  await submit({ domain: "myntra.com", kind: "saving", amount: "150" }); await submit({ domain: "amazon.in", kind: "expense", amount: "-3" });
  assert.match($("add-msg").textContent, /greater than 0/); assert.strictEqual(store.nt_finance.entries.length, 3, "invalid entry rejected");
  const exp = $("b-exp").textContent; assert.match(exp, /amazon\.in\s*2\s*-\s*₹1,200\.00\s*₹300\.00/); assert.match(exp, /Entered by you/); assert.match(exp, /Your estimate/);
  assert.match($("b-sav").textContent, /myntra\.com\s*1\s*-\s*₹150\.00\s*-/);
  const all = $("b-all").textContent; assert.match(all, /₹1,200\.00Total expenses you entered/); assert.match(all, /₹300\.00Total expenses you estimated/); assert.match(all, /₹150\.00Total savings you entered/);
  assert.ok(!/NaN|undefined|Infinity/.test(w.document.body.textContent), "no NaN/undefined in the page");
  assert.strictEqual($("b-sites").querySelectorAll(".site").length, 2);
  w.document.querySelector("#b-exp table:last-of-type button.danger") ; // delete the first expense entry
  const del = Array.from($("b-exp").querySelectorAll("button.danger"))[0]; del.click(); await sleep(60); assert.strictEqual(store.nt_finance.entries.length, 2, "delete works");
  // automatic detection: a purchase recorded by the worker shows up per site and in the overall summary, labelled "detected"
  store.nt_finance.entries.push({ id: "auto-1-x", domain: "flipkart.com", kind: "expense", amount: 1699, cur: "INR", basis: "detected", date: w.NTFinance.dayKey(Date.now()), note: "", created: 1 }, { id: "auto-1-s", domain: "flipkart.com", kind: "saving", amount: 300, cur: "INR", basis: "detected", date: w.NTFinance.dayKey(Date.now()), note: "", created: 1 });
  store.nt_finance.unread = { "myntra.com": 1 }; await w.NTReportMoney.render();
  assert.match($("b-exp").textContent, /flipkart\.com\s*1\s*₹1,699\.00/); assert.match($("b-sav").textContent, /flipkart\.com\s*1\s*₹300\.00/);
  assert.match($("b-all").textContent, /₹1,699\.00Total expenses detected/); assert.match($("b-all").textContent, /₹300\.00Total savings detected/);
  assert.match($("b-sites").textContent, /1 order detected/); assert.match($("b-sites").textContent, /amount could not be read/); assert.match($("b-sites").textContent, /Not available: Nudge Trace only reads order pages/);
  assert.ok(!/NaN|undefined|Infinity/.test(w.document.body.textContent), "no NaN/undefined after detection");
  console.log("REPORT SECTIONS OK");

  console.log("ALL MONEY SMOKE CHECKS PASSED");
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
