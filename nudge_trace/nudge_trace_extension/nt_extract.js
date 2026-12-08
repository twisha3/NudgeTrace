/* Nudge Trace - SHARED DOM extractor (v1.5). Used by content.js (manual scan) AND live.js (live mode) so both send the same record shape.
 * Mirrors EXTRACT_JS in nudge_trace_demo.py, plus:
 *   - overlay flags (fixed/sticky/dialog/aria-modal/class cues), real parent-container ids (pid) and DOM depth
 *   - checkbox / radio state read from the real <input> (checked + label text), so Preselection has evidence
 *   - open shadow roots, nested to any depth; same-origin iframes (cross-origin frames cannot be read and are skipped)
 *   - selected-variant flag (aria-selected / aria-checked / :checked / .selected) for discount arithmetic
 * Privacy: input VALUES are never read (only labels, placeholders, aria-labels; button-type inputs use their caption). Password fields are skipped.
 */
(function (g) {
  "use strict";
  const X = {};
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "PATH", "META", "LINK", "HEAD", "BR", "HR", "CANVAS", "VIDEO", "AUDIO", "OPTION", "HTML", "BODY", "IMG", "PICTURE", "SOURCE"]);
  const INTERACTIVE = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);
  const LEAF = new Set(["P", "SPAN", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "STRONG", "B", "EM", "I", "SMALL", "TD", "TH", "LEGEND", "FIGCAPTION", "DT", "DD", "S", "DEL", "MARK", "U", "FONT", "LABEL"]);
  const CONTAINER = new Set(["DIV", "SECTION", "ASIDE", "DIALOG", "FORM", "HEADER", "FOOTER", "NAV", "ARTICLE", "MAIN", "UL", "OL", "TABLE", "TR", "TBODY", "FIELDSET"]);
  const OVERLAY_CUE = /(modal|popup|pop-up|dialog|overlay|banner|toast|snackbar|lightbox|drawer|interstitial)/i;
  const CONTAINER_CUE = /(modal|popup|pop-up|dialog|overlay|banner|toast|snackbar|lightbox|offer|price|pricing|coupon|discount|countdown|timer|stock|badge|promo|cookie|consent|newsletter|notification|member|addon|add-on|deal|alert)/i;
  const SELECTED = "[aria-selected=true],[aria-checked=true],[aria-current=true],.selected,.active,.is-selected";
  const OURS = "#nudge-trace-popup, #nudge-trace-report";
  const clean = s => (s || "").replace(/\s+/g, " ").trim();
  X.MAX_TEXT = 300;

  const winOf = el => (el.ownerDocument && el.ownerDocument.defaultView) || window;
  const parentOf = el => el.parentElement || (el.parentNode && el.parentNode.host) || null;   // crosses shadow-root boundaries

  X.newContext = function () { return { pids: new WeakMap(), nextPid: 1, ov: new WeakMap(), vw: innerWidth, vh: innerHeight }; };

  function csOf(el) { return winOf(el).getComputedStyle(el); }
  function isOurs(el) { try { return !!(el.closest && el.closest(OURS)); } catch (e) { return false; } }

  function inOverlay(el, ctx) {
    let cur = el, depth = 0; const chain = [];
    while (cur && cur.nodeType === 1 && cur.tagName !== "BODY" && depth < 12) {
      if (ctx.ov.has(cur)) { const r = ctx.ov.get(cur); chain.forEach(c => ctx.ov.set(c, r)); return r; }
      chain.push(cur);
      const cs = csOf(cur), z = parseInt(cs.zIndex, 10);
      const role = (cur.getAttribute("role") || "").toLowerCase();
      const hint = ((cur.id || "") + " " + (typeof cur.className === "string" ? cur.className : "")).slice(0, 160);
      if (cs.position === "fixed" || (cs.position === "sticky" && z > 0) || role === "dialog" || role === "alertdialog" ||
          cur.getAttribute("aria-modal") === "true" || cur.tagName === "DIALOG" || OVERLAY_CUE.test(hint)) { chain.forEach(c => ctx.ov.set(c, true)); return true; }
      cur = parentOf(cur); depth++;
    }
    chain.forEach(c => ctx.ov.set(c, false)); return false;
  }
  function bgOf(el) {
    let cur = el, n = 0;
    while (cur && n < 8) {
      const b = csOf(cur).backgroundColor, m = b && b.match(/rgba?\(([^)]+)\)/);
      if (m) { const p = m[1].split(",").map(Number); if (p.length < 4 || p[3] > 0.5) return b; }
      cur = parentOf(cur); n++;
    }
    return "rgb(255, 255, 255)";
  }
  function effOpacity(el) { let o = 1, cur = el, n = 0; while (cur && n < 6) { o *= parseFloat(csOf(cur).opacity || "1"); cur = parentOf(cur); n++; } return o; }
  function labelText(el) {
    let t = "";
    if (el.labels && el.labels.length) t = Array.from(el.labels).map(l => l.textContent).join(" ");
    if (!t) { const nx = el.nextElementSibling; if (nx && nx.tagName === "LABEL") t = nx.textContent; else if (el.nextSibling && el.nextSibling.nodeType === 3) t = el.nextSibling.textContent; }
    if (!t && el.parentElement) t = el.parentElement.textContent;
    if (!t) t = el.getAttribute("aria-label") || "";
    return clean(t);
  }
  function hasDirectText(el) { for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim().length > 1) return true; return false; }
  X.hintOf = el => ((el.id || "") + " " + (typeof el.className === "string" ? el.className : "")).slice(0, 160);

  /* One element -> one record (or null). off = {x,y} offset of the iframe this element lives in; frameDepth/shadowDepth are informational. */
  X.recordOf = function (el, ctx, off, meta) {
    ctx = ctx || X.newContext(); off = off || { x: 0, y: 0 }; meta = meta || {};
    const tag = el.tagName;
    if (!tag || SKIP.has(tag) || el.isContentEditable || isOurs(el)) return null;
    const role = (el.getAttribute("role") || "").toLowerCase();
    const isInt = INTERACTIVE.has(tag) || role === "button" || el.hasAttribute("onclick");
    const isLeaf = LEAF.has(tag), isCont = CONTAINER.has(tag);
    if (!isInt && !isLeaf && !isCont) return null;
    const hint = X.hintOf(el);
    const cue = CONTAINER_CUE.test(hint) || role === "dialog" || role === "alertdialog" || el.getAttribute("aria-modal") === "true";
    if (isCont && !isInt && !cue && !hasDirectText(el)) return null;
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (tag === "INPUT" && (type === "hidden" || type === "password")) return null;
    const isCheck = tag === "INPUT" && (type === "checkbox" || type === "radio");
    if (tag === "LABEL" && (el.control && (el.control.type === "checkbox" || el.control.type === "radio") || el.querySelector("input[type=checkbox],input[type=radio]"))) return null;
    if (!isInt && el.parentElement && el.parentElement.closest("a,button,[role=button],label,summary")) return null;
    let text;
    if (isCheck) text = labelText(el);
    else if (tag === "INPUT") text = clean((type === "button" || type === "submit" || type === "reset") ? (el.value || "") : (el.placeholder || el.getAttribute("aria-label") || ""));
    else if (tag === "TEXTAREA" || tag === "SELECT") text = clean(el.getAttribute("aria-label") || el.placeholder || "");
    else text = clean(el.textContent);
    if (!text || text.length < 2 || text.length > X.MAX_TEXT) return null;
    const cs = csOf(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return null;
    const r = el.getBoundingClientRect();
    if (r.width < 1 && r.height < 1 && !isCheck) return null;
    if (!isInt && !cue) {
      for (const ch of el.children) { if (SKIP.has(ch.tagName)) continue; if ((ch.textContent || "").trim().length >= 0.8 * text.length) return null; }
    }
    const par = parentOf(el) || el.ownerDocument;
    if (!ctx.pids.has(par)) ctx.pids.set(par, ctx.nextPid++);
    let depth = 0; for (let c = el; c && c.tagName !== "BODY" && depth < 80; c = parentOf(c)) depth++;
    const fs = parseFloat(cs.fontSize) || 16;
    const w = winOf(el);
    return {
      idx: 0, tag: tag.toLowerCase(), text: text, depth: depth + (meta.frameDepth || 0), pid: ctx.pids.get(par),
      x: r.left + (w.scrollX || 0) + off.x, y: r.top + (w.scrollY || 0) + off.y, w: r.width, h: r.height, vw: ctx.vw, vh: ctx.vh,
      font_px: fs, font_weight: parseInt(cs.fontWeight, 10) || (cs.fontWeight === "bold" ? 700 : 400),
      color: cs.color, bg: bgOf(el), opacity: effOpacity(el), position: cs.position, z_index: parseInt(cs.zIndex, 10) || 0,
      checked: isCheck ? !!el.checked : false, input_type: type, aria_label: el.getAttribute("aria-label") || "", role: role,
      interactive: isInt, in_overlay: inOverlay(el, ctx), cue_hint: hint.toLowerCase(),
      has_strike: !!(el.querySelector && el.querySelector("s,del,strike")) || /line-through/.test(cs.textDecorationLine || cs.textDecoration || "") || ["S", "DEL", "STRIKE"].includes(tag),
      selected: isCheck ? !!el.checked : !!(el.matches && el.matches(SELECTED)),
      offscreen: (r.right + off.x < 0 || r.bottom + off.y < 0 || r.left + off.x > document.documentElement.scrollWidth + 50),
      frame: meta.frameDepth || 0, shadow: meta.shadowDepth || 0
    };
  };

  /* Depth-first walk of a root (Document, ShadowRoot or Element), entering open shadow roots and same-origin iframes. */
  X.walk = function (root, visit, opt) {
    opt = opt || {};
    const state = { n: 0, max: opt.max || 2500 };
    (function go(node, off, frameDepth, shadowDepth) {
      if (shadowDepth > 12 || frameDepth > 4) return;
      const list = node.querySelectorAll ? node.querySelectorAll("*") : [];
      for (let i = 0; i < list.length && state.n < state.max; i++) {
        const el = list[i];
        if (visit(el, off, { frameDepth: frameDepth, shadowDepth: shadowDepth }) === true) state.n++;
        if (el.shadowRoot) go(el.shadowRoot, off, frameDepth, shadowDepth + 1);                 // open shadow roots only (closed ones are unreadable by design)
        if (el.tagName === "IFRAME") {
          let d = null; try { d = el.contentDocument; } catch (e) { d = null; }                  // cross-origin frames throw/return null: skipped
          if (d && d.body) { const b = el.getBoundingClientRect(); go(d.body, { x: off.x + b.left, y: off.y + b.top }, frameDepth + 1, shadowDepth); }
        }
      }
    })(root, { x: 0, y: 0 }, 0, 0);
    return state.n;
  };

  X.extract = function (opt) {
    opt = opt || {};
    const ctx = X.newContext(), records = [], els = [];
    const t0 = performance.now();
    if (document.body) {
      X.walk(document.body, function (el, off, meta) {
        if (records.length >= (opt.max || 2500)) return false;
        const rec = X.recordOf(el, ctx, off, meta);
        if (!rec) return false;
        rec.idx = els.length; els.push(el); records.push(rec); return true;
      }, opt);
    }
    return { records: records, els: els, ms: Math.round(performance.now() - t0) };
  };

  /* Group repetitive detections: same pattern + same wording (digits masked) collapse to one row with a count badge (x7). */
  const norm = t => String(t || "").toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 60);
  X.groupFindings = function (findings) {
    const by = new Map(), order = [];
    (findings || []).forEach(f => {
      const k = f.pattern + "|" + norm(f.text);
      const g0 = by.get(k);
      if (!g0) { const c = Object.assign({}, f, { count: 1, members: [f.idx], selectors: f.selector ? [f.selector] : [] }); by.set(k, c); order.push(c); return; }
      g0.count++; g0.members.push(f.idx);
      if (f.selector && g0.selectors.indexOf(f.selector) < 0 && g0.selectors.length < 5) g0.selectors.push(f.selector);
      if (f.score > g0.score) { const keep = { count: g0.count, members: g0.members, selectors: g0.selectors }; Object.assign(g0, f, keep); }
    });
    order.forEach(o => { o.badge = o.count > 1 ? "×" + o.count : ""; });
    return order;
  };

  g.NTExtract = X;
  if (typeof module !== "undefined" && module.exports) module.exports = X;
})(typeof self !== "undefined" ? self : this);
