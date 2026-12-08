/* Nudge Trace - first-use consent card.
 * Injected by background.js INSTEAD of content.js while the current terms version has not been accepted.
 * Nothing on the page is read here. Reuses the host id of the results panel so that, once the user
 * accepts and content.js is injected, the card is replaced by the normal panel in the same place.
 */
(function () {
  "use strict";
  const NT = window.NT;
  const HOST_ID = "nudge-trace-popup";

  const SHIELD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3z" fill="#2563eb"/><path d="M8.5 12.2l2.5 2.5 4.5-5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ico = p => '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="#475467" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
  const ICONS = {
    lock: ico('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
    scale: ico('<path d="M12 4v16M7 20h10M5 7h14"/><path d="M5 7l-3 6a3 3 0 0 0 6 0L5 7zM19 7l-3 6a3 3 0 0 0 6 0l-3-6z"/>'),
    warn: ico('<path d="M12 4 3 20h18L12 4z"/><path d="M12 10v4M12 17.3v.2"/>'),
    pct: ico('<path d="M19 5 5 19"/><circle cx="7" cy="7" r="2"/><circle cx="17" cy="17" r="2"/>'),
    clock: ico('<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>')
  };

  // Wording: polished from the brief, same meaning. Point 1 says "your device" and names the local engine
  // honestly, because the Python engine runs on the user's own computer (see plan, "assumptions").
  const POINTS = [
    ["lock", "Page text is read and analysed on your device, by the Nudge Trace engine running on your own computer. Nothing is sent anywhere else."],
    ["scale", "This is an awareness aid, not a legal ruling. A flag means a page looks like a known pattern."],
    ["warn", "It can be wrong both ways. \u201cNothing found\u201d means this scan found nothing, not that the page is clean."],
    ["pct", "Confidence is the tool\u2019s own score, not a guaranteed probability."],
    ["clock", "Timers, stock counts and viewer counts can\u2019t be verified from the page, so they\u2019re worded as \u201cpossible\u201d."]
  ];

  // CSS mirrors the palette, font stack, width, radius and shadow of the existing results panel (content.js).
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .panel { position: fixed; top: 75px; right: 16px; width: 345px; max-width: calc(100vw - 32px); max-height: 88vh;
             display: flex; flex-direction: column; background: #ffffff; color: #101828; border-radius: 12px;
             box-shadow: 0 12px 32px rgba(16,24,40,.22), 0 2px 6px rgba(16,24,40,.12); overflow: hidden;
             font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
             font-size: 14px; line-height: 1.5; z-index: 2147483647; }
    .head { flex: 0 0 auto; display: flex; align-items: center; gap: 10px; padding: 12px 14px; background: #fff; border-bottom: 1px solid #eaecf0; }
    .head svg { width: 24px; height: 24px; flex: 0 0 auto; }
    .title { font-size: 14.5px; font-weight: 700; color: #101828; }
    .sub { font-size: 12.5px; color: #475467; }
    .body { flex: 1 1 auto; overflow-y: auto; padding: 12px 14px 4px; }
    .pt { display: flex; gap: 10px; padding: 6px 0; align-items: flex-start; }
    .ic { width: 18px; height: 18px; flex: 0 0 auto; margin-top: 1px; }
    .pt span { color: #101828; }
    .link { display: inline-block; margin: 8px 0 10px 28px; color: #1d4ed8; font-weight: 600; background: none; border: 0; padding: 0; cursor: pointer; font-size: 12.5px; text-decoration: underline; font-family: inherit; }
    .foot { flex: 0 0 auto; display: flex; gap: 8px; padding: 12px 14px 14px; border-top: 1px solid #eaecf0; }
    .btn { flex: 1; border-radius: 8px; padding: 10px 10px; font-weight: 700; font-size: 14px; cursor: pointer; font-family: inherit; }
    .ghost { background: #fff; color: #101828; border: 1px solid #d0d5dd; } .ghost:hover { background: #f9fafb; }
    .solid { background: #101010; color: #fff; border: 1px solid #101010; } .solid:hover { background: #000; }
    button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    .msg { color: #344054; margin: 4px 0 8px; }
    .small { color: #475467; font-size: 12.5px; }
  `;

  function el(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; }
  function openTerms() { chrome.runtime.sendMessage({ type: "nt-open-terms" }); }

  async function build() {
    const old = document.getElementById(HOST_ID);
    if (old) old.remove();
    const host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "all:initial;position:fixed;top:0;right:0;width:0;height:0;overflow:visible;z-index:2147483647;";
    const root = host.attachShadow({ mode: "open" });
    document.documentElement.appendChild(host);

    // Was an older version accepted before? Then this is a "terms changed" prompt, not a first use.
    let changed = false;
    try {
      const st = await chrome.storage.local.get(NT.KEYS.consent);
      const c = st[NT.KEYS.consent];
      changed = !!(c && c.accepted && c.termsVersion !== NT.TERMS_VERSION);
    } catch (e) {}

    function showCard() {
      root.innerHTML = "<style>" + CSS + "</style>";
      const card = el(`
        <div class="panel" role="dialog" aria-modal="false" aria-labelledby="nt-c-title">
          <div class="head">${SHIELD}<div><div class="title" id="nt-c-title">Nudge Trace</div>
            <div class="sub">${changed ? "Our terms have changed" : "Before your first scan"}</div></div></div>
          <div class="body">
            ${POINTS.map(p => `<div class="pt">${ICONS[p[0]]}<span>${p[1]}</span></div>`).join("")}
            <button class="link" id="nt-terms">Read the full terms</button>
          </div>
          <div class="foot">
            <button class="btn ghost" id="nt-decline">Decline</button>
            <button class="btn solid" id="nt-accept">I understand</button>
          </div>
        </div>`);
      root.appendChild(card);
      root.getElementById("nt-terms").onclick = openTerms;
      root.getElementById("nt-decline").onclick = showDeclined;
      root.getElementById("nt-accept").onclick = async () => {
        try {
          await chrome.storage.local.set({ [NT.KEYS.consent]: { accepted: true, termsVersion: NT.TERMS_VERSION, ts: Date.now() } });
          chrome.runtime.sendMessage({ type: "nt-consent-accepted" });   // background now injects content.js
        } catch (e) { /* storage unavailable: stay inactive rather than scan without a record of consent */ }
      };
      const first = root.getElementById("nt-accept"); if (first) first.focus({ preventScroll: true });
    }

    function showDeclined() {
      root.innerHTML = "<style>" + CSS + "</style>";
      const card = el(`
        <div class="panel" role="dialog" aria-labelledby="nt-d-title">
          <div class="head">${SHIELD}<div><div class="title" id="nt-d-title">Nudge Trace is off</div>
            <div class="sub">You declined the terms</div></div></div>
          <div class="body">
            <p class="msg">No pages will be scanned and nothing has been read or stored. Nudge Trace stays inactive until you accept.</p>
            <p class="small">You can change your mind any time: press \u201cReconsider\u201d, or click the Nudge Trace icon again.</p>
            <button class="link" id="nt-terms2" style="margin-left:0">Read the full terms</button>
          </div>
          <div class="foot">
            <button class="btn ghost" id="nt-close">Close</button>
            <button class="btn solid" id="nt-reconsider">Reconsider</button>
          </div>
        </div>`);
      root.appendChild(card);
      root.getElementById("nt-terms2").onclick = openTerms;
      root.getElementById("nt-close").onclick = () => host.remove();
      root.getElementById("nt-reconsider").onclick = showCard;
      root.getElementById("nt-reconsider").focus({ preventScroll: true });
    }
    showCard();
  }
  build();
})();
