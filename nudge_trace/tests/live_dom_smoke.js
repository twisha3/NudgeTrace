// Smoke test of live.js in jsdom with a mocked chrome.* API and a fake engine. Run from a folder where `jsdom` is installed:
//   NODE_PATH=/path/to/node_modules node tests/live_dom_smoke.js
const { JSDOM } = require("jsdom"), fs = require("fs"), path = require("path"), assert = require("assert");
const ext = p => fs.readFileSync(path.join(__dirname, "..", "nudge_trace_extension", p), "utf8");
const dom = new JSDOM(`<!DOCTYPE html><body><div id="app"><p>Welcome</p><span id="t">Flash sale ends in 00:09:59</span></div></body>`, { url: "https://shop.test/", runScripts: "outside-only", pretendToBeVisual: true });
const w = dom.window;
w.HTMLElement.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 }; };
const sent = [], badges = []; let scans = [];
const store = { nt_consent: { accepted: true, termsVersion: "2026-11-29", ts: 1 } };
w.chrome = {
  storage: { local: { get: async k => { const o = {}; [].concat(k).forEach(x => { if (x in store) o[x] = store[x]; }); return o; }, set: async o => Object.assign(store, o) }, onChanged: { addListener() {} } },
  runtime: { sendMessage: async m => {
    sent.push(m.type);
    if (m.type === "nt-live-state") badges.push(m.state);
    if (m.type === "nt-scan") {
      scans.push(m.body.records.map(r => r.text));
      const findings = m.body.records.filter(r => /ends in|only \d+ left/i.test(r.text)).map(r => ({ idx: r.idx, pattern: "Fake Urgency", severity: "MEDIUM", confidence: 82, score: 70, text: r.text, short: "Deadline wording.", selector: "" }));
      return { payload: { findings, risk: { pct: 70, level: "MEDIUM" }, patterns: [{ pattern: "Fake Urgency", description: "d" }] } };
    }
  } }
};
let panelCfg = null; w.__ntPanel = { setCfg: c => { panelCfg = c; } };
["nt_shared.js", "nt_extract.js", "live_core.js", "live.js"].forEach(f => w.eval(ext(f)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  await sleep(1500);
  assert.strictEqual(scans.length, 1, "first full scan"); assert.ok(scans[0].some(t => /Flash sale/.test(t)));
  assert.ok(panelCfg && panelCfg.findings.length === 1 && panelCfg.live, "panel updated through setCfg");
  assert.strictEqual(w.__ntEls[0].id, "t", "row-click target array points at the real node");
  console.log("1 first scan OK; badge:", JSON.stringify(badges.at(-1)));

  // countdown tick: must NOT trigger a re-scan
  w.document.getElementById("t").firstChild.data = "Flash sale ends in 00:09:58";
  await sleep(3500);
  assert.strictEqual(scans.length, 1, "timer tick caused a rescan");
  console.log("2 timer tick ignored OK");

  // new lazy-loaded node: only the NEW text is sent (cache hit for the rest)
  const p = w.document.createElement("p"); p.textContent = "Only 2 left in stock!"; w.document.getElementById("app").appendChild(p);
  await sleep(3500);
  assert.strictEqual(scans.length, 2, "incremental scan fired"); 
  const texts = scans[1]; assert.ok(texts.some(t => /Only 2 left/.test(t)), "new node sent");
  assert.ok(!texts.includes("Welcome"), "unchanged node NOT re-sent: " + JSON.stringify(texts));
  assert.strictEqual(panelCfg.findings.length, 2); console.log("3 incremental scan OK, sent:", JSON.stringify(texts));

  // removed node disappears from findings (selector/resolve fallback)
  const old = w.document.getElementById("t"); const clone = old.cloneNode(true); old.replaceWith(clone);
  await sleep(3500);
  const idx = panelCfg.findings.findIndex(f => /Flash sale/.test(f.text));
  assert.ok(idx >= 0); assert.ok(w.__ntResolve(idx), "replaced node re-found by text");
  console.log("4 replaced node re-found OK");
  console.log("ALL SMOKE CHECKS PASSED; scans sent:", scans.length, "records per scan:", scans.map(s => s.length));
  process.exit(0);
})().catch(e => { console.error("FAIL", e.message); process.exit(1); });
