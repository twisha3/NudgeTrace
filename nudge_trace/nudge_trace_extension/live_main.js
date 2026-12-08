/* Nudge Trace - live mode, MAIN-world shim (registered with world: "MAIN").
 * Single-page apps change the URL with history.pushState / replaceState, which fire no event the extension
 * (isolated world) can see. This wraps both and dispatches a payload-free "nt-urlchange" event on window.
 * It reads nothing from the page and sends nothing anywhere.
 */
(function () {
  "use strict";
  if (window.__ntMain) return;
  window.__ntMain = true;
  const fire = function () { try { window.dispatchEvent(new Event("nt-urlchange")); } catch (e) {} };
  ["pushState", "replaceState"].forEach(function (name) {
    const orig = history[name];
    if (typeof orig !== "function") return;
    history[name] = function () { const r = orig.apply(this, arguments); fire(); return r; };
  });
})();
