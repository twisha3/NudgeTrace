// jsdom smoke test of purchase.js: an order-confirmation page sends its total/discount; a cart page sends nothing; typed-in fields are never read.
// NODE_PATH=/path/to/node_modules node tests/purchase_dom_smoke.js
const assert = require("assert"), fs = require("fs"), path = require("path"), { JSDOM } = require("jsdom");
const EXT = path.join(__dirname, "..", "nudge_trace_extension"), sleep = ms => new Promise(r => setTimeout(r, ms));
async function run(url, html, settings) {
  const sent = [], dom = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true }), w = dom.window;
  Object.defineProperty(w.HTMLElement.prototype, "innerText", { get() { return this.textContent.replace(/>\s*</g, "\n"); } });
  w.chrome = { runtime: { sendMessage: m => sent.push(m) }, storage: { local: { get: async () => ({ nt_settings: settings || {} }) } } };
  ["nt_shared.js", "purchase_core.js", "purchase.js"].forEach(f => w.eval(fs.readFileSync(path.join(EXT, f), "utf8")));
  await sleep(150); return sent;
}
(async () => {
  const conf = '<title>Thank you for your order</title><body><h1>Thank you for your order</h1><p>Order ID: AB12345</p>\n<p>Discount -$10.00</p>\n<p>Order Total $90.00</p><input value="4111111111111111"></body>';
  let s = await run("https://shop.example/order/confirmation", conf);
  assert.strictEqual(s.length, 1); assert.deepStrictEqual([s[0].type, s[0].total, s[0].cur, s[0].discount], ["nt-purchase", 90, "USD", 10]);
  assert.ok(!JSON.stringify(s).includes("4111"), "typed-in fields are never read");
  assert.strictEqual((await run("https://shop.example/cart", "<title>Cart</title><body><p>Total $90.00</p></body>")).length, 0);
  assert.strictEqual((await run("https://shop.example/order/confirmation", conf, { autoPurchases: false })).length, 0, "switched off in settings");
  console.log("PURCHASE DETECTION SMOKE PASSED");
})().catch(e => { console.error(e); process.exit(1); });
