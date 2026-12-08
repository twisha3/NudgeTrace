(function () {
  "use strict";

  const HOST_ID = "nudge-trace-popup";

  // 1. EXTRACT DOM CANDIDATES - shared extractor (nt_extract.js): overlay flags, parent ids, checkbox state, shadow DOM, same-origin iframes
  const EX = window.NTExtract.extract({ max: 2500 });
  const out = EX.records;
  const els = EX.els;
  window.__ntEls = els;

  function buildSelector(el) {
    if (!el || !el.isConnected) return "";
    if (el.id) return '#' + el.id;
    let s = el.tagName.toLowerCase();
    if (el.className && typeof el.className === 'string') {
      const cls = el.className.trim().split(/\s+/).slice(0, 2).filter(c => /^[A-Za-z_][\w-]*$/.test(c));
      if (cls.length) s += '.' + cls.join('.');
    }
    return s;
  }

  // The page never talks to the engine: the request goes to the extension's background proxy (adds the session token, checks consent).
  function doScan() {
    return chrome.runtime.sendMessage({ type: "nt-scan", body: { records: out, vw: innerWidth, vh: innerHeight } })
    .then(res => {
      if (!res || res.error) { const e = new Error((res && res.error) || "offline"); throw e; }
      const payload = res.payload;
      if (payload.findings && window.__ntEls) {
        payload.findings.forEach(f => {
          const el = window.__ntEls[f.idx];
          if (el) f.selector = buildSelector(el);
        });
        (payload.patterns || []).forEach(p => {
          p.selectors = payload.findings.filter(f => f.pattern === p.pattern).map(f => f.selector).filter(Boolean).slice(0, 5);
        });
      }
      return payload;
    });
  }

  doScan().then(payload => {
    renderPopup(payload);
    if (window.__ntOnScan) window.__ntOnScan(payload, "manual");
  }).catch(err => {
    const m = String(err && err.message || "");
    alert(/^(auth|origin)$/.test(m)
      ? "Nudge Trace: the engine refused this request.\nCopy the SESSION TOKEN printed by 'python nudge_trace_demo.py --serve' into the extension Settings (Engine session token)."
      : "Nudge Trace: Cannot connect to backend server.\nMake sure 'python nudge_trace_demo.py --serve' is running.");
  });

  // 2. THE RICH POPUP UI
  function renderPopup(CFG) {
    let host = document.getElementById(HOST_ID);
    if (host) host.remove();

    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "all:initial;position:fixed;top:0;right:0;width:0;height:0;overflow:visible;z-index:2147483647;";
    const root = host.attachShadow({ mode: "open" });

    const SEV = {
      HIGH:   { fg: "#d93025", bg: "#fef3f2", border: "#fda29b", solid: "#d93025" },
      MEDIUM: { fg: "#a15c07", bg: "#fffaeb", border: "#fedf89", solid: "#e09b00" },
      LOW:    { fg: "#16692f", bg: "#ecfdf3", border: "#a6f4c5", solid: "#1e8e3e" }
    };

    let state = { open: true, expanded: false, scanning: false };

    const CSS = `
      :host { all: initial; }
      * { box-sizing: border-box; }
      .panel { position: fixed; top: 75px; right: 16px; width: 360px; max-width: calc(100vw - 32px); max-height: 82vh;
               display: flex; flex-direction: column; background: #ffffff; color: #101828; border-radius: 12px;
               box-shadow: 0 12px 32px rgba(16,24,40,.22), 0 2px 6px rgba(16,24,40,.12); overflow: hidden;
               font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
               font-size: 14px; line-height: 1.5; z-index: 2147483647; }
      button:focus-visible { outline: 3px solid #2563eb; outline-offset: 2px; }
      .head { flex: 0 0 auto; display: flex; align-items: center; gap: 10px; padding: 12px 14px; background: #fff; border-bottom: 1px solid #eaecf0; }
      .head svg { width: 24px; height: 24px; flex: 0 0 auto; }
      .titles { flex: 1 1 auto; min-width: 0; }
      .title { font-size: 16px; font-weight: 700; color: #101828; }
      .sub { font-size: 12.5px; color: #475467; }
      .bdg { display:inline-block; margin-left:6px; padding:0 7px; border-radius:999px; background:#eef4ff; color:#1d4ed8; font-size:11.5px; font-weight:700; }
      .x { background: transparent; border: 0; font-size: 24px; color: #475467; cursor: pointer; border-radius: 6px; padding: 0 4px; line-height: 1; }
      .x:hover { background: #f2f4f7; }
      .scroll { flex: 1 1 auto; overflow-y: auto; overscroll-behavior: contain; }
      .banner { margin: 12px 12px 8px; padding: 12px 12px; border-radius: 10px; font-weight: 700; font-size: 15px; border: 1px solid; text-align: center; }
      .chips { display: flex; gap: 6px; padding: 0 12px 12px; }
      .chip { flex: 1; text-align: center; padding: 5px 6px; border-radius: 999px; font-size: 13px; font-weight: 700; border: 1px solid; }
      .risk { margin: 0 12px 10px; padding: 10px 12px; border: 1px solid #eaecf0; border-radius: 10px; background: #fff; }
      .riskrow { display: flex; align-items: center; gap: 10px; }
      .rlabel { flex: 0 0 auto; font-size: 13px; font-weight: 600; color: #475467; }
      .track { flex: 1 1 auto; height: 8px; border-radius: 999px; background: #eaecf0; overflow: hidden; }
      .fill { height: 100%; border-radius: 999px; }
      .rpct { flex: 0 0 auto; min-width: 42px; text-align: right; font-size: 16px; font-weight: 800; }
      .sect { display: flex; justify-content: space-between; align-items: baseline; padding: 10px 14px 6px; }
      .sect h3 { margin: 0; font-size: 15px; font-weight: 700; color: #101828; }
      .sect span { font-size: 12.5px; color: #475467; }
      .pcards { display: flex; flex-direction: column; gap: 8px; padding: 0 12px 8px; }
      .pcard { border: 1px solid #eaecf0; border-left: 4px solid #d0d5dd; border-radius: 8px; padding: 8px 10px; background: #f9fafb; cursor: pointer; }
      .pcard:hover { background: #f2f4f7; }
      .pname { font-weight: 700; color: #101828; }
      .pdesc { color: #344054; font-size: 13px; margin-top: 2px; }
      .pmeta { display: flex; justify-content: space-between; gap: 8px; margin-top: 6px; font-size: 12.5px; color: #475467; }
      ol.list { list-style: none; margin: 0; padding: 0 8px; }
      .row { display: flex; gap: 8px; padding: 8px 6px; border-top: 1px solid #f2f4f7; cursor: pointer; border-radius: 6px; }
      .row:hover { background: #f9fafb; }
      .num { flex: 0 0 22px; height: 22px; border-radius: 50%; background: #eef2ff; color: #3538cd; font-size: 12px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
      .rb { flex: 1 1 auto; min-width: 0; }
      .l1 { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
      .sevl { font-size: 12.5px; font-weight: 800; }
      .quote { color: #344054; font-style: italic; overflow-wrap: anywhere; margin-top: 2px; font-size: 13px; }
      .why { color: #344054; font-size: 12.5px; margin-top: 2px; }
      .more { display: block; margin: 6px 14px 4px; color: #1d4ed8; font-weight: 600; background: none; border: 0; padding: 4px 0; cursor: pointer; font-size: 13.5px; }
      .more:hover { text-decoration: underline; }
      .foot { padding: 10px 12px 12px; border-top: 1px solid #eaecf0; margin-top: 6px; }
      .btns { display: flex; gap: 8px; }
      .btn { flex: 1; border: 0; border-radius: 8px; padding: 11px 10px; font-weight: 700; font-size: 14px; cursor: pointer; }
      .scan { background: #2563eb; color: #fff; } .scan:hover { background: #1d4ed8; }
      .dismiss { background: #e4e7ec; color: #1d2939; } .dismiss:hover { background: #d0d5dd; }
      .note { margin-top: 8px; color: #475467; font-size: 12.5px; line-height: 1.5; }
      .lnk { background: none; border: 0; padding: 2px 0; color: #1d4ed8; font: inherit; text-decoration: underline; cursor: pointer; }
      .fab { position: fixed; bottom: 16px; right: 16px; width: 44px; height: 44px; border-radius: 50%; border: 0; background: #fff; cursor: pointer; box-shadow: 0 4px 14px rgba(16,24,40,.28); display: flex; align-items: center; justify-content: center; padding: 0; z-index: 2147483647; }
    `;

    const SHIELD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3z" fill="#2563eb"/><path d="M8.5 12.2l2.5 2.5 4.5-5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    function esc(s) {
      return String(s || "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
    }

    function render() {
      const c = { HIGH: 0, MEDIUM: 0, LOW: 0 };
      CFG.findings.forEach(f => { c[f.severity]++; });
      const topSev = c.HIGH ? "HIGH" : c.MEDIUM ? "MEDIUM" : c.LOW ? "LOW" : null;
      const col = topSev ? SEV[topSev] : SEV.LOW;
      const n = CFG.findings.length;
      const banner = n ? `${n} potential dark pattern${n === 1 ? '' : 's'} found` : "No dark patterns detected";

      const risk = CFG.risk || { pct: 0, level: "LOW" };
      const rc = SEV[risk.level] || SEV.LOW;
      const pct = Math.max(0, Math.min(100, risk.pct || 0));
      const grad = `linear-gradient(90deg, ${SEV.LOW.solid} 0%, ${SEV.MEDIUM.solid} 60%, ${SEV.HIGH.solid} 75%, ${SEV.HIGH.solid} 100%)`;

      const pats = CFG.patterns || [];
      const grouped = window.NTExtract.groupFindings(CFG.findings);   // v1.5: repeated findings -> one row with a x N badge
      const shown = state.expanded ? grouped : grouped.slice(0, 5);

      let h = `
        <style>${CSS}</style>
        <div class="panel" style="display: ${state.open ? 'flex' : 'none'}">
          <div class="head">
            ${SHIELD}
            <div class="titles">
              <div class="title">Nudge Trace</div>
              <div class="sub">Dark pattern scan · click a row to jump to it</div>
            </div>
            <button class="x" id="nt-close" aria-label="Close Nudge Trace panel" title="Close">×</button>
          </div>
          ${window.__ntLiveStrip ? window.__ntLiveStrip() : ''}
          <div class="scroll">
            <div class="banner" style="background:${col.bg}; color:${col.fg}; border-color:${col.border}">${esc(banner)}</div>
            <div class="chips">
              ${['HIGH', 'MEDIUM', 'LOW'].map(k => `
                <div class="chip" style="background:${SEV[k].bg}; color:${SEV[k].fg}; border-color:${SEV[k].border}">
                  ${c[k]} ${k.charAt(0) + k.slice(1).toLowerCase()}
                </div>
              `).join('')}
            </div>
            <div class="risk">
              <div class="riskrow">
                <span class="rlabel">Page risk level</span>
                <div class="track">
                  <div class="fill" style="width:${pct}%; background-image:${grad}"></div>
                </div>
                <span class="rpct" style="color:${rc.fg}">${pct}%</span>
              </div>
            </div>
            <div class="sect">
              <h3>Analysis results</h3>
              <span>${pats.length} pattern type${pats.length === 1 ? '' : 's'}</span>
            </div>
            <div class="pcards">
              ${pats.map((p, i) => {
                const s = SEV[p.severity];
                return `
                  <div class="pcard" data-p="${i}" style="border-left-color:${s.solid}">
                    <div class="pname">${esc(p.pattern)}</div>
                    <div class="pdesc">${esc(p.description)}</div>
                    <div class="pmeta">
                      <span>Severity: <b style="color:${s.fg}">${p.severity.charAt(0) + p.severity.slice(1).toLowerCase()}</b></span>
                      <span>Confidence: <b>${p.confidence}%</b></span>
                      <span>Count: <b>${p.count}</b></span>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
            ${n ? `
              <div class="sect">
                <h3>Detailed findings</h3>
                <span>${n} total${grouped.length !== n ? ` · ${grouped.length} grouped` : ''}</span>
              </div>
              <ol class="list">
                ${shown.map((f, i) => {
                  const s = SEV[f.severity];
                  return `
                    <li class="row" data-idx="${f.idx}">
                      <div class="num">${i + 1}</div>
                      <div class="rb">
                        <div class="l1">
                          <span class="pname">${esc(f.pattern)}${f.badge ? ` <span class="bdg">${esc(f.badge)}</span>` : ''}</span>
                          <span class="sevl" style="color:${s.fg}">${f.severity} ${f.confidence}%</span>
                        </div>
                        <div class="quote">“${esc(f.text)}”</div>
                        <div class="why">${esc(f.short)}</div>
                      </div>
                    </li>
                  `;
                }).join('')}
              </ol>
              ${grouped.length > 5 ? `<button class="more" id="nt-more">${state.expanded ? 'Show less' : `Show ${grouped.length - 5} more`}</button>` : ''}
            ` : ''}
            <div class="foot">
              <div class="btns">
                <button class="btn scan" id="nt-rescan">${state.scanning ? 'Scanning…' : 'Scan Current Page'}</button>
                <button class="btn dismiss" id="nt-dismiss">Dismiss</button>
              </div>
              <div class="note">Nudge Trace analyses webpage content and warns you about potentially manipulative interface patterns.</div>
              <div class="note">Awareness aid, not a legal ruling. · <button type="button" class="lnk" id="nt-terms">Terms</button> · <button type="button" class="lnk" id="nt-live-link">Live mode</button> · <button type="button" class="lnk" id="nt-report-link">My report</button></div>
              <div class="note">Time, expenses &amp; savings are in <b>My report</b>.</div>
            </div>
          </div>
        </div>
        <button class="fab" id="nt-fab" aria-label="Open Nudge Trace panel" title="Open Nudge Trace" style="display:${state.open ? 'none' : 'flex'}">${SHIELD}</button>
      `;

      const prevScroll = (root.querySelector(".scroll") || {}).scrollTop || 0;
      root.innerHTML = h;
      const sc = root.querySelector(".scroll"); if (sc && prevScroll) sc.scrollTop = prevScroll;

      // Event Listeners
      root.getElementById("nt-close").onclick = () => { state.open = false; render(); };
      root.getElementById("nt-dismiss").onclick = () => { state.open = false; render(); };
      root.getElementById("nt-fab").onclick = () => { state.open = true; render(); };

      const moreBtn = root.getElementById("nt-more");
      if (moreBtn) {
        moreBtn.onclick = () => { state.expanded = !state.expanded; render(); };
      }

      root.getElementById("nt-rescan").onclick = () => {
        state.scanning = true;
        render();
        doScan().then(newPayload => {
          CFG = newPayload;
          state.scanning = false;
          render();
          if (window.__ntOnScan) window.__ntOnScan(newPayload, "manual");
        });
      };

      root.querySelectorAll(".row").forEach(el => {
        el.onclick = () => {
          const _i = el.getAttribute("data-idx");
          const target = (window.__ntResolve && window.__ntResolve(_i)) || window.__ntEls[_i];
          if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
        };
      });

      root.querySelectorAll(".pcard").forEach(el => {
        el.onclick = () => {
          const p = CFG.patterns[el.getAttribute("data-p")];
          if (p && p.selectors && p.selectors.length) {
            try {
              const target = document.querySelector(p.selectors[0]);
              if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
            } catch (e) {}
          }
        };
      });

      const _bind = (id, type) => { const b = root.getElementById(id); if (b) b.onclick = () => chrome.runtime.sendMessage({ type: type }); };
      _bind("nt-terms", "nt-open-terms"); _bind("nt-live-link", "nt-open-settings"); _bind("nt-report-link", "nt-open-report");
      if (window.__ntAfterRender) window.__ntAfterRender(root);
    }

    render();
    window.__ntPanel = { setCfg: (c) => { CFG = c; render(); } };
    document.documentElement.appendChild(host);
    window.dispatchEvent(new Event("nt-panel-ready"));
  }
})();