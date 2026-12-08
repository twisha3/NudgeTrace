# Nudge Trace v1.1 - analysis, plan and delivery notes

Sections follow the order requested in the brief. All code is in this folder (see section 5 for the file index); existing files were changed only by the diffs in `docs/patches/`.

---

## 0. Read this first: three findings that change the brief's assumptions

| # | Finding | Consequence in this delivery |
|---|---|---|
| A | **Analysis is not purely inside the extension.** `content.js` POSTs page text to a Python engine at `http://127.0.0.1:8765/scan` (`nudge_trace_demo.py --serve`). All detectors, the NLP model and the scoring live in Python. | "On your device" is true (the engine runs on the user's own computer) but the product **requires Python running**. The consent text says so honestly. Live mode reuses the same engine and scoring (no JS port, per "same detectors, same scoring"). A JS/ONNX port is idea #1 below. |
| B | **The reference image 1 is not what the code renders.** The code draws a floating shadow-DOM panel ("Dark pattern scan - click a row to jump to it", blue *Scan Current Page*, "Analysis Results" cards, no "Why this was flagged" box, pattern names like "Fake Urgency", not "Possible fake urgency"; it is not a Chrome side panel). | The consent card copies the **look in the reference** (white card, shield, icon rows, outlined *Decline*, black *I understand*) using the **palette, fonts, width, radius and shadow of the existing panel**, so both look like one product. I did not restyle the existing panel. |
| C | **The extension's extractor is a reduced copy of the Python/Playwright extractor.** It hard-codes `in_overlay:false`, `pid:1`, `depth:3`, never reads checkbox labels, and skips `<div>` text. | Several detectors cannot fire in the extension (details in section 2). The brief says "do not fix unless asked", so live mode **mirrors** the extractor exactly (identical scores to a manual scan) and the gaps are listed. |

Assumptions I made (change them if wrong): (1) Chrome 120+; (2) the Python engine stays the analysis path; (3) the "side panel" in the brief means the existing injected panel; (4) acceptance is not remembered per profile beyond `chrome.storage.local`; (5) "site" = hostname without `www.` (no public-suffix list bundled, so `shop.example.co.in` is not folded to `example.co.in`).

---

## 1. Current State Summary

**Architecture.** MV3 extension of 3 files + a 2,142-line Python engine.
`background.js` (service worker): listens for `action.onClicked`, injects `content.js` into the active tab. `content.js`: an IIFE that (1) extracts up to 2,500 candidate elements (interactive + leaf tags, text 2-300 chars, visible) with computed style/geometry, (2) POSTs `{records, vw, vh}` to the engine, (3) renders a Shadow-DOM panel (`#nudge-trace-popup`) from the JSON response. `nudge_trace_demo.py`: also has CLI modes (offline sample, Playwright `--url`, `--file`, `--selftest`) and an HTTP handler (`ThreadingHTTPServer` is **not** used; single-threaded `HTTPServer`).

**Scan trigger.** Only the toolbar click (re-injects the script, which re-extracts and re-scans), or the panel's *Scan Current Page* button (see bug R4: it re-sends the old snapshot).

**Detector structure.** `RULES` dict (13 rules: fake_urgency, fake_scarcity, fake_social_proof, confirmshaming, misdirection, sneaking, preselection, drip_pricing, fake_discount, obstruction, forced_action, nagging, visual_interference). Each rule = `weight`, optional `nlp_label`, `regex[]`, `dom_requires[]` / `dom_requires_any[]`, weighted `dom_support[]`, `explain`. Pipeline per element: DOM features (`enrich_dom`: contrast, prominence, camouflage, timer, price, discount arithmetic, strike) + NLP (TF-IDF 1-2-grams + logistic regression, 12 classes, 199 training sentences) -> `rule_engine` -> `classify` -> top 2 patterns/element -> de-dup -> sort.

**Confidence.** Rule score `r` = 0.60 + 0.12 x (extra regex hits) (max 0.95; 0.55-0.90 for regex-optional). `conf = 0.45 r + 0.30 p_nlp + 0.25 dom (+0.10 if r>=0.55 and p>=0.50)`, capped 0.98; regex-free rules: `0.70 r + 0.30 dom`; NLP-only: `min(0.70, 0.65 p + 0.25 dom)`. Reported if `conf >= 0.45`.
**Severity score** = `100 x (0.40 conf + 0.40 rule weight + 0.20 prominence)`; HIGH >= 75, MEDIUM >= 60, else LOW.
**Risk %** = `0.60 x strongest score + 0.40 x mean(top-5 scores) + 1.0 x (number of distinct pattern types)`, clamped 0-100, same cut-offs.

**Stored.** Nothing. No `chrome.storage`, cookies, IndexedDB or files written by the extension (v1.0).
**Permissions (v1.0).** `activeTab`, `scripting`; host `http://127.0.0.1/*`, `http://localhost/*`. No remote hosts.
**Measured quality (`--selftest`, run in this sandbox).** NLP held-out (43 sentences): accuracy 0.884, macro-F1 0.864; **5-fold CV on all 242: accuracy 0.715, macro-F1 0.721** (the held-out number is optimistic). Weakest classes: sneaking recall 0.33, forced_action precision 0.60. End-to-end on the built-in sample page: P 1.00 / R 0.92 on **13 labels from the same author** (not an independent benchmark).

---

## 2. Risks and bugs found (not fixed, as instructed)

| ID | Where | Issue | Impact |
|---|---|---|---|
| R1 | `content.js` | `in_overlay` is always `false`. Nagging has `dom_requires overlay_like == True`, so **Nagging can never fire**; Forced Action / Fake Urgency lose overlay evidence. | Missed detections |
| R2 | `content.js` | `pid` is always `1`, so decline-vs-accept asymmetry compares every interactive element on the page against every other (Python/Playwright groups by parent). | Wrong Confirmshaming/Visual-interference scores |
| R3 | `content.js` | `INPUT` elements have empty `textContent` and are skipped; the `<label>` is read but `checked` is read from the label (always false). **Preselection cannot fire in the extension** (it does in the Playwright path; the reference screenshot shows it). `<div>` text is skipped (`LEAF` lacks DIV); no `cue_hint`/`offscreen`/effective opacity/ancestor background. | Missed detections; extension and CLI disagree |
| R4 | `content.js` | *Scan Current Page* re-POSTs the `out` array captured once at injection (stale), and has no `.catch`: if the engine is down the button stays on "Scanning...". Failure path uses `alert()`. | Stale results; poor error UX |
| R5 | `nudge_trace_demo.py` handler | `Access-Control-Allow-Origin: *`, no token, no request-size cap, single-threaded. **Any website you visit can POST to your local engine**; a large body can stall it. | Local attack surface, DoS |
| R6 | `content.js` | `buildSelector` = `tag.class1.class2` (not unique, no `nth-of-type`, no escaping); pattern-card jump uses the first selector. Row jump uses the element array and breaks if the node is replaced. | Jumps to wrong/no element |
| R7 | `content.js` / `background.js` | `tab.url.startsWith` throws when `url` is undefined (outside the `try`); text >300 chars, shadow DOM and iframes are never read. | Silent gaps |
| R8 | Direct fetch from page context | Fetching `http://127.0.0.1` from an https page can be affected by Chrome's local-network/private-network access rules. *I could not verify current behaviour here; check on your Chrome version.* | Possible blocked/prompted requests. Live mode avoids it by calling the engine from the service worker. |
| R9 | `nudge_trace_demo.py --export-extension` | Regenerates v1.0 extension files from embedded templates. **Running it after upgrading overwrites v1.1.** | Lost changes |
| R10 | Evaluation | Confidence is uncalibrated; CV (0.72) is far below the held-out figure (0.88); the end-to-end benchmark is 13 same-author labels. | Over-claiming risk; the T&C says "tool's own score" for this reason |
| R11 | `manifest.json` | Description says "Real-time" but v1.0 is manual only. | Cosmetic |

---

## 3. Prioritised idea table

| # | Idea | User value | Effort | Impact | Fits existing architecture? | Privacy impact |
|---|---|---|---|---|---|---|
| 1 | **Extractor parity**: port `EXTRACT_JS` features (overlay, parent id, checkbox labels, DIV cues, effective opacity/background) into `content.js` + `live.js` | Nagging, Preselection, correct asymmetry start working in the extension; closes R1-R3 | S | **High** | Yes (JS copy of existing Python-string JS) | None |
| 2 | **Engine hardening**: shared-secret header, restrict CORS to the extension origin, body cap, threaded server | Stops web pages calling the local engine (R5) | S | High | Small edit to the handler | Positive |
| 3 | **Remove the Python dependency**: port rules + LR weights to JS (or ONNX) running in the extension | One-click install; true "nothing leaves the browser" | L | **High** | Parallel engine; same RULES data can be exported to JSON | Positive |
| 4 | "What should I do?" tip + "Why this matters" line per pattern | Turns a flag into an action | S | High | Add fields next to `explain` in RULES | None |
| 5 | Severity filter, "ignore this finding", copy-summary for a consumer helpline | Less noise; shareable evidence | S | Med | Panel + `chrome.storage` (ignore list = hashes) | Ignore list is local |
| 6 | **Fixtures + labelled set + P/R per rule, CI** (extend `--selftest`) | Trustworthy numbers; stops regressions | M | **High** | Yes (`SAMPLE_GROUND_TRUTH` pattern) | None |
| 7 | Confidence calibration (Platt/isotonic on the labelled set) so "82%" means something | Honest percentages | M | High | Post-processing step in `classify` | None |
| 8 | **INR price logic**: lakh grouping, `Rs`/`INR`/`MRP` variants, unit price (per 100 g / per unit), total-cost check, local price history for inflated-MRP detection | Core of Indian fake-discount cases | M | High | Extends `enrich_dom` / `RX_PRICE` | History is local, domain+price only, opt-in |
| 9 | Basket-sneaking via cart diff (items/total change without a click) and late-fee detection by checkout step | Strongest legal-category match | M | High | Builds on the live price watcher | Local, minimal |
| 10 | Fake-review / social-proof heuristics (rating vs count, review burst wording) | Covers a common complaint | M | Med | New rules | None |
| 11 | Per-site rule config (JSON: selectors, ignored containers, weights, currency) for e-commerce, food delivery, ticketing, travel | Fewer false alarms on known sites | M | High | Config file read by the engine; no hard-coding in detectors | None |
| 12 | Accessibility + dark mode + colour-blind-safe risk colours (icons/text, not colour alone) + keyboard shortcut | Usable by everyone | S | Med | Panel CSS | None |
| 13 | Hindi/Marathi UI strings and Hinglish regex variants ("sirf 2 bache hain") | Reach | M | Med | `_locales` + extra regex | None |
| 14 | Onboarding tour (3 steps) after consent | Understanding of limits | S | Med | Reuses the card styling | None |
| 15 | "Last scanned" timestamp + scan-history diff in panel | Trust, reproducibility | S | Med | Already known in live mode | None |

---

## 4. Implementation plan (milestones)

**M1 - Terms, consent, disclaimers** (done in this delivery)
Add: `nt_shared.js`, `consent.js`, `terms.html`, `terms.js`, `bg_extras.js`, `logger.js`. Edit (diffs): `manifest.json` (+`storage`), `background.js` (import + 1-line gate), `content.js` (footer disclaimer + Terms link).
*Acceptance:* fresh install -> toolbar click shows the card and **no scan, no network call**; *Decline* stores nothing and shows the "off / Reconsider" state; *I understand* writes `{accepted:true, termsVersion, ts}` and the normal scan starts in the same panel position; bumping `TERMS_VERSION` shows the card again with "Our terms have changed"; the panel footer always shows "Awareness aid, not a legal ruling" and a working Terms link; `terms.html` marks every lawyer-review clause.

**M2 - Live scanning** (done)
Add: `live_core.js`, `live.js`, `live_main.js`, `settings.html/js`; edits: `manifest.json` (+`optional_host_permissions`, `options_page`), `content.js` (hooks: strip, scroll-preserve, resolver, panel handle).
*Acceptance:* live mode needs an explicit per-site grant; no scan while the tab is hidden; <=12 scans/min and >=2.5 s apart; countdown ticks cause **no** engine call; a new lazy node sends only itself; SPA route change re-scans without reload; badge shows count + colour + number; pause/resume and *Off for this site* work; password/card inputs never read; rows still jump after the node is replaced (outline flash).

**M3 - New detectors** (done)
Add: `nudge_trace_rules_extra.py` (Subscription Trap, Disguised Advertisement, Unverifiable Popularity Badge), `fixtures/extra_rules.html`, `tests/test_extra_rules.py`; edit: 6 lines in `nudge_trace_demo.py`.
*Acceptance:* all original findings on the sample page are byte-identical (test asserts it); the three fixture items are flagged, honest copy is not; deleting the file returns v1.0 behaviour. Not yet benchmarked on a labelled set (idea #6).

**M4 - Dataset and report** (done)
Add: `eventlog.js`, `analytics.js`, `report.html/js`, `vendor/chart.umd.js` (Chart.js 4.4.7, MIT, local), `docs/company_report_template.md`.
*Acceptance:* history is OFF by default; with it on, scans (manual + live) appear in the report; CSV/JSON export open correctly; aggregate preview shows only suppressed/rounded data; *Delete all my data* leaves 0 rows.

**Next (not built):** idea #1, #2, #6 first - they fix the issues that most limit trust.

---

## 5. Code: where everything is

All paths relative to this folder. Complete code is in the files; edits to existing files are the unified diffs in `docs/patches/`.

| Path | Status | Purpose |
|---|---|---|
| `nudge_trace_extension/nt_shared.js` | new | version/terms constants, storage keys, pattern-name -> rule-id map |
| `nudge_trace_extension/consent.js` | new | first-use card, decline/reconsider states |
| `nudge_trace_extension/terms.html`, `terms.js` | new | full Terms & Disclaimers (lawyer-review flags) |
| `nudge_trace_extension/bg_extras.js` | new | consent check, engine proxy, badge, live registration, event log writer |
| `nudge_trace_extension/live_core.js` | new | pure logic: hashing, scheduler, merge, risk mirror, timer/price checks |
| `nudge_trace_extension/live.js`, `live_main.js` | new | DOM glue; MAIN-world `pushState` shim |
| `nudge_trace_extension/settings.html`, `settings.js` | new | per-site live permission, history opt-in, consent withdrawal |
| `nudge_trace_extension/logger.js`, `eventlog.js` | new | minimal local event log (IndexedDB) |
| `nudge_trace_extension/analytics.js`, `report.html`, `report.js` | new | formulas, dashboard, export, delete |
| `nudge_trace_extension/vendor/` | new | Chart.js 4.4.7 + its MIT licence |
| `nudge_trace_rules_extra.py` | new | 3 extra rules |
| `fixtures/spa_shop.html`, `fixtures/extra_rules.html` | new | manual + automated test pages |
| `tests/*` | new | 16 unit tests, 2 jsdom smoke tests, Python regression test |
| `manifest.json`, `background.js`, `content.js`, `nudge_trace_demo.py`, `README.md` | **edited** | see `docs/patches/*.diff` (26 added lines across the four code files, 9 in the README) |

**Permissions added and why.** `storage`: consent record, settings, timer memory. `optional_host_permissions` (`https://*/*`, `http://*/*`): *requested one site at a time, only when the user turns live mode on for it*; nothing is granted at install. Not added: `tabs`, `webNavigation` (SPA changes are caught with a small MAIN-world shim + URL poll instead), `sidePanel`, `history`, `cookies`, `unlimitedStorage`.

**Privacy statement that is now true.** No network calls other than to `127.0.0.1`; no analytics; no remote code (Chart.js is bundled); password/card inputs and all input values are never read; the event log is off by default, stores hostname-only + pattern + scores, and no page text unless separately enabled.

---

## 6. Byproduct: dataset and company report

**6.1 Local event log (IndexedDB `nudge_trace_log`)**

| Store | Fields |
|---|---|
| `scans` | `scan_id`, `ts`, `domain` (hostname, no `www.`), `mode` (`manual`/`live`), `risk_pct`, `risk_level`, `n_findings`, `ext_version` |
| `findings` | `id`, `scan_id`, `ts`, `domain`, `mode`, `rule_id`, `pattern`, `severity`, `confidence`, `score`, `ext_version`, optional `text` (<=90 chars, only if the user enabled snippets) |

Never stored: URLs/paths/queries, page text (default), personal or payment data. Retention helper `prune(365 days, 20,000 scans)`. A scan is logged when a live finding-set changes (>=10 s apart) and on every manual scan, **including scans with zero findings** (needed as the denominator).

**6.2 Metrics** (implemented in `analytics.js`, tested)
- Scan pressure = sum over distinct rules in a scan of (max score / 100).
- **Domain dark-pattern score (DPS)** = `100 x (1 - PRODUCT_k (1 - f_k x m_k))`, `f_k` = share of the domain's scans in which rule k fired, `m_k` = mean per-scan max score of k / 100. Noisy-OR: bounded, monotone, repeated banners in one scan count once.
- Share of scans with a MEDIUM+ finding, with a **Wilson 95% interval**; domains with <3 scans flagged "few scans".
- **Pressure tactics this week** = distinct (domain, rule, calendar day) with severity >= MEDIUM in the last 7 days, compared with the previous 7.
- Weekly trend = mean page risk and scan count per Monday-start week.
*Limitations:* depends on pages visited (checkout inflates); false alarms are counted; DPS is a relative indicator, not comparable across users or detector versions (`ext_version` is stored for that reason); not calibrated.

**6.3 Dashboard** `report.html`: KPIs, sites bar chart (colour-blind-safe palette, low-sample bars greyed), pattern frequency, weekly trend, per-site table; all local, charts from bundled Chart.js.

**6.4 Export / delete.** CSV (scans, findings; cells starting `= + - @` are neutralised against spreadsheet formula injection), JSON, **Delete all my data** (history + timer memory). Anonymised aggregate `nudge_trace_aggregate_v1`: only domains with >=5 scans, only rule cells with >=5 observations, scores rounded to 5, shares to 5%, ISO week only, no ids. **No upload exists**; per-device suppression is not a substitute for k-anonymity across users, so a future collector must enforce `k` on pooled data.

**6.5 Company report template:** `docs/company_report_template.md` (method, sample, rules and limits, findings table, disclaimer, right-of-reply).

**6.6 Ethics and compliance notes**
- *Consent and minimisation:* acceptance recorded locally; history opt-in; hostname only; snippets separately opt-in; deletion at any time.
- *Naming and shaming:* findings are **indicators, not proof**. Before naming a business: manual verification of every cited example, right of reply, dated screenshots, legal review.
- *Do not* present DPS rankings as a league table of "worst companies"; sample is self-selected.
- **Regulatory context (verify with current official text):** India's *Consumer Protection (E-Commerce) Rules, 2020* and the CCPA's *Guidelines for Prevention and Regulation of Dark Patterns, 2023*, which (as I recall) list 13 named patterns: false urgency, basket sneaking, confirm shaming, forced action, subscription trap, interface interference, bait and switch, drip pricing, disguised advertisement, nagging, trick question, SaaS billing, rogue malwares. *Verify the list, scope and current status against the official gazette text before relying on any of this.* The extension does not assess compliance. Informal mapping for orientation only:

| Nudge Trace rule | Closest named category (verify) |
|---|---|
| fake_urgency, fake_scarcity | false urgency |
| sneaking, preselection | basket sneaking |
| confirmshaming | confirm shaming |
| forced_action | forced action |
| forced_continuity (new) | subscription trap |
| visual_interference | interface interference |
| drip_pricing | drip pricing |
| disguised_ad (new) | disguised advertisement |
| nagging | nagging |
| misdirection | trick question |
| obstruction | subscription trap (cancellation) |
| fake_discount, fake_social_proof, misleading_badge | no direct named equivalent (may relate to misleading advertising generally) |
| *not covered* | bait and switch, SaaS billing, rogue malwares |

---

## 7. Test checklist

Setup: `pip install -r requirements.txt`; `python nudge_trace_demo.py --serve`; chrome://extensions -> Developer mode -> Load unpacked -> `nudge_trace_extension`. For fixtures: `python -m http.server 8000 --directory fixtures`, open `http://localhost:8000/spa_shop.html`.

**Automated (run here, all passing):** `node --test tests/*.test.js` (16: severity/risk parity with Python on 120 golden vectors, scheduler, fingerprint, timers, prices, merge, analytics, CSV, aggregate); `python tests/test_extra_rules.py` (regression + behaviour); `NODE_PATH=<jsdom> node tests/live_dom_smoke.js` and `consent_dom_smoke.js`.
*Not run (needs a real Chrome):* everything below.

1. **Consent flow.** Fresh profile -> click icon: card with 5 rows, *Read the full terms* opens `terms.html`; check DevTools Network: no request to 127.0.0.1 yet. *Decline* -> "Nudge Trace is off"; click icon again -> card again; *Reconsider* -> card. *I understand* -> panel + results; `chrome.storage.local` shows `nt_consent`. Edit `TERMS_VERSION`, reload extension -> card shows "Our terms have changed". Settings -> *Withdraw consent* -> icon shows the card again.
2. **Existing behaviour.** On the sample page (`python nudge_trace_demo.py --no-open`, open `nudge_trace_sample_page.html`) scan manually: same findings/risk as v1.0 (plus footer line and links).
3. **Live mode on a SPA.** Panel -> *Live mode* -> Settings opens with the site -> *Turn on* -> browser permission prompt -> grant. On `spa_shop.html`: badge shows a number; click Product (URL changes, no reload): new findings appear within ~1-3 s and the list scroll does not jump; after 2.5 s the lazy "Only 2 left" appears; *Pause* -> badge "II", no engine requests; *Resume*; switch tab -> no requests while hidden; *Off for this site* -> badge clears, permission removed.
4. **Temporal.** Reload `spa_shop.html` 3 times, each >60 s apart: a "Fake Urgency - possible restart" row appears (LOW after 1 restart, MEDIUM after 2). On Product click *Add to cart*: after ~1 s a LOW "Possible price change" row. A genuine countdown (hard-code a deadline) must **not** be flagged.
5. **Engine offline.** Stop the engine: strip shows "Live: engine offline", badge "!"; restart -> recovers within 60 s.
6. **Payment fields.** On a checkout page, DevTools -> Network/Messages: no value from `input`/`textarea`/`select` appears in any `nt-scan` body.
7. **New detectors.** Scan `fixtures/extra_rules.html` through the engine: Subscription Trap, Disguised Advertisement, Unverifiable Popularity Badge appear; the honest lines do not.
8. **Report/export/delete.** Settings -> turn on history; scan 5+ times on 2 sites; open My Shopping Report: KPIs/charts render; export CSV and JSON and open them; *Preview aggregate* shows suppression; *Delete all my data* -> report shows the empty state; IndexedDB has 0 rows; with history off nothing is written.
9. **Performance.** On a heavy page, Performance panel: no long task >100 ms per cycle attributable to `live.js`; scans <=12/min.

---

## 8. What I did not change

- Detector rules, weights, thresholds, NLP model, training data, severity and risk formulas (the 13 original rules are untouched; extras are in a separate file and covered by a regression test).
- The panel's look, CSS, copy, button names, layout, `Dismiss`/`Scan Current Page` behaviour, row-click behaviour (only a fallback was added when a node has been replaced), the engine URL and port, the file layout and naming style.
- The known gaps R1-R11 above: left as-is, but live mode copies the same extractor so manual and live results agree.
- `requirements.txt`, the CLI modes, the sample page, the screenshot, the report template.
- Edits to existing files (all additive, 26 lines in code files): `manifest.json` (version, +`storage`, +optional hosts, +`options_page`), `background.js` (1 import, 1 changed `files:` line), `content.js` (log hooks, strip hook, scroll preservation, resolver fallback, footer line + 3 link buttons, panel handle), `nudge_trace_demo.py` (6-line optional import before regexes compile), `README.md` (appended section).

**Open items needing your decision or a lawyer:** wording of the legal-review clauses in `terms.html`; contact address placeholder; governing law/entity name; whether "website name only" history counts as personal data for your distribution; Chrome Web Store privacy disclosures.
