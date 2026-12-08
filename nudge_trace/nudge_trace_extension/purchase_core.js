/* Nudge Trace - purchase detection (pure functions; page script, service worker and Node; no chrome.* calls, no DOM).
 *
 * Reads the VISIBLE TEXT of an order-confirmation page (never form fields, so never card numbers or passwords) and returns
 * the order total and any discount / savings the page itself states. It never guesses: if the page does not look like a
 * confirmation, or no readable total is found, it says so ({ ok:false, reason }) and nothing is recorded as money.
 */
(function (g) {
  "use strict";
  const P = {};
  const CUR = { "\u20b9": "INR", "rs": "INR", "rs.": "INR", "inr": "INR", "$": "USD", "us$": "USD", "usd": "USD", "\u20ac": "EUR", "eur": "EUR", "\u00a3": "GBP", "gbp": "GBP" };
  const RX_URL = /order[-_ \/]*(confirm|success|placed|complete|receipt|thank)|thank[-_]?you|payment[-_]?(success|complete)|checkout[-_\/]?(complete|success)|receipt|gp\/buy\/thankyou|order_?success|booking[-_]?confirm/i;   // v1.5: also common shop / food-delivery URL shapes
  const RX_TEXT = /(thank you for (your|the) (order|purchase)|your order (has been|is|was) (placed|confirmed|received|successful)|order (placed|confirmed|successful|received)\b|payment (successful|received|complete)|purchase complete|booking confirmed|your order is on the way|order successful(ly)?)/i;
  const MONEY = /(?:(\u20b9|rs\.?|inr|us\$|\$|usd|\u20ac|eur|\u00a3|gbp)\s*(-?\s*\d[\d.,]*))|(?:(\d[\d.,]*)\s*(inr|usd|eur|gbp)\b)/i;
  const RX_TOTAL_STRONG = /(order total|grand total|total paid|amount paid|total amount|amount payable|total payable|you paid|order value|total charged|bill total|total bill|to pay|paid via)/i;
  const RX_TOTAL_PLAIN = /^\s*total\b(?!\s*(savings?|discounts?|items?|qty|quantity|before))/i;
  const RX_SAVED_STRONG = /(you (saved|save)|total (savings?|discounts?)|savings? (on this order|today)|you('| a)re saving)/i;
  const RX_SAVED_LINE = /(discount|coupon|promo|voucher|offer applied|gift card applied|cashback|delivery savings)/i;
  const RX_RECURRING = /(free trial|auto-?renew|renews? (on|every|monthly|annually|yearly|automatically)|recurring (payment|billing|charge)|next billing|subscription (starts|will renew|renews))/i;

  P.hash = function (s) { let h = 0x811c9dc5; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); };

  // "1,299.50" / "1.299,50" / "1299" / "-\u20b9 100" -> number (positive), or NaN
  P.parseAmount = function (str) {
    let s = String(str || "").replace(/[^\d.,]/g, "");
    if (!s) return NaN;
    const lc = s.lastIndexOf(","), ld = s.lastIndexOf(".");
    if (lc >= 0 && ld >= 0) s = lc > ld ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
    else if (lc >= 0) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
    else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, "");
    const n = Math.round(parseFloat(s) * 100) / 100;
    return isFinite(n) && n > 0 && n <= 1e9 ? n : NaN;
  };
  P.findMoney = function (text) {
    const m = MONEY.exec(text || ""); if (!m) return null;
    const cur = CUR[String(m[1] || m[4]).toLowerCase()], amt = P.parseAmount(m[2] || m[3]);
    return cur && isFinite(amt) ? { cur: cur, amount: amt } : null;
  };
  // money on the label's own line, or on the next two lines (tables put the value in the next cell / line)
  const moneyNear = (lines, i) => P.findMoney(lines[i]) || P.findMoney(lines[i + 1]) || P.findMoney(lines[i + 2]);

  P.looksLikeConfirmation = function (url, title, text) {
    let path = ""; try { path = new URL(url).pathname; } catch (e) {}
    return RX_URL.test(path) || RX_TEXT.test(String(title || "")) || RX_TEXT.test(String(text || "").slice(0, 6000));
  };

  // -> { ok:true, total, cur, discount, ref } | { ok:false, reason:"not-confirmation" | "amount-unavailable" }
  P.extract = function (page) {
    const url = (page && page.url) || "", text = String((page && page.text) || "").slice(0, 200000), title = (page && page.title) || "";
    if (!P.looksLikeConfirmation(url, title, text)) return { ok: false, reason: "not-confirmation" };
    const lines = text.split(/\n+/).map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 4000);
    let total = null;
    for (let i = 0; i < lines.length && !total; i++) if (lines[i].length < 140 && RX_TOTAL_STRONG.test(lines[i]) && !/sav(e|ed|ing)/i.test(lines[i])) total = moneyNear(lines, i);
    for (let i = 0; i < lines.length && !total; i++) if (lines[i].length < 60 && RX_TOTAL_PLAIN.test(lines[i])) total = moneyNear(lines, i);
    if (!total) return { ok: false, reason: "amount-unavailable" };
    let strong = 0, sum = 0, n = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]; if (l.length > 140) continue;
      if (RX_SAVED_STRONG.test(l)) { const m = moneyNear(lines, i); if (m && m.cur === total.cur && m.amount > strong) strong = m.amount; }
      else if (RX_SAVED_LINE.test(l) && n < 6 && !/%\s*off|\bcode\b\s*[:?]?\s*$/i.test(l)) { const m = P.findMoney(l); if (m && m.cur === total.cur) { sum += m.amount; n++; } }
    }
    const discount = Math.round((strong || sum) * 100) / 100;
    const rx = /order\s*(?:id|number|no\.?|#)\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-]{4,29})/i.exec(text), ref = rx && /\d/.test(rx[1]) ? rx[1].toUpperCase() : "";
    let path = ""; try { path = new URL(url).pathname; } catch (e) {}
    return { ok: true, recurring: RX_RECURRING.test(text), total: total.amount, cur: total.cur, discount: discount, ref: ref || ("t" + total.amount + total.cur + path) };
  };

  g.NTPurchase = P;
  if (typeof module !== "undefined" && module.exports) module.exports = P;
})(typeof self !== "undefined" ? self : this);
