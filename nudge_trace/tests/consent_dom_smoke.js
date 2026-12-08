// jsdom smoke test of the consent card. NODE_PATH=/path/to/node_modules node tests/consent_dom_smoke.js
const { JSDOM } = require("jsdom"), fs = require("fs"), path = require("path"), assert = require("assert");
const ext = p => fs.readFileSync(path.join(__dirname, "..", "nudge_trace_extension", p), "utf8");
const w = new JSDOM(`<!DOCTYPE html><body><p>page</p></body>`, { url: "https://shop.test/", runScripts: "outside-only" }).window;
const store = {}, msgs = [];
w.chrome = { storage: { local: { get: async () => ({ ...store }), set: async o => Object.assign(store, o) } }, runtime: { sendMessage: m => msgs.push(m.type) } };
w.eval(ext("nt_shared.js")); w.eval(ext("consent.js"));
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  await sleep(50);
  const root = w.document.getElementById("nudge-trace-popup").shadowRoot;
  assert.match(root.textContent, /Before your first scan/); assert.strictEqual(root.querySelectorAll(".pt").length, 5);
  assert.ok(root.getElementById("nt-decline") && root.getElementById("nt-accept") && root.getElementById("nt-terms"));
  assert.ok(!store.nt_consent, "nothing stored before the user acts");
  root.getElementById("nt-decline").click();
  assert.match(root.textContent, /Nudge Trace is off/); assert.ok(!store.nt_consent && !msgs.includes("nt-consent-accepted"), "decline must store nothing and not start scanning");
  root.getElementById("nt-reconsider").click(); assert.match(root.textContent, /Before your first scan/);
  root.getElementById("nt-terms").click(); assert.ok(msgs.includes("nt-open-terms"));
  root.getElementById("nt-accept").click(); await sleep(20);
  assert.strictEqual(store.nt_consent.accepted, true); assert.strictEqual(store.nt_consent.termsVersion, w.NT.TERMS_VERSION); assert.ok(store.nt_consent.ts > 0);
  assert.ok(msgs.includes("nt-consent-accepted"));
  console.log("CONSENT SMOKE PASSED:", JSON.stringify(store.nt_consent));
  process.exit(0);
})().catch(e => { console.error("FAIL", e.message); process.exit(1); });
