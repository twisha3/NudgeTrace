# 🛡️ Nudge Trace: Real-Time Dark Pattern Detector (Hybrid DOM + NLP)

An interpretable, real-time dark pattern detection engine that pairs a lightweight Chrome Extension with a hybrid Machine Learning & Rule-Based backend. It audits live e-commerce websites (Amazon, Myntra, Flipkart, etc.) in your active, logged-in browser without getting blocked by bot-detection or CAPTCHAs.

---

## 📂 Project Structure

```text
nudge_trace/
├── nudge_trace_demo.py        # Core Engine: ML model, heuristic rules & local API server
├── requirements.txt           # Python dependencies
├── README.md                  # Complete setup and architecture guide
└── nudge_trace_extension/     # Manifest V3 Chrome Extension
    ├── manifest.json          # Extension configuration & permissions
    ├── background.js          # Service worker listening for browser action clicks
    └── content.js             # In-page DOM extractor & Shadow-DOM UI injector

🚀 60-Second Quick Start

1. Open in VS Code

1.  Open VS Code.
2.  Go to File ➔ Open Folder... and select the nudge_trace folder.
3.  Open a terminal inside VS Code by pressing Ctrl + `  (backtick).

2. Install Python Dependencies

Run the following commands in the terminal:

pip install -r requirements.txt
playwright install chromium

3. Start the Backend API Server

Start the local model engine:

python nudge_trace_demo.py --serve

You will see:

================================================================================
 🛡️ NUDGE TRACE CHROME EXTENSION BACKEND ACTIVE
================================================================================
 Listening on http://127.0.0.1:8765
 Keep this running in this terminal while browsing Amazon, Myntra, etc.

⚠️ Keep this terminal window running. The Chrome extension communicates with
this local server to compute NLP classifications and heuristic scores.

4. Load the Extension into Google Chrome

1.  Open Google Chrome and go to: chrome://extensions
2.  Turn on Developer mode using the toggle switch in the top-right corner.
3.  Click the Load unpacked button in the top-left corner.
4.  Select the nudge_trace_extension folder inside this project directory.
5.  Click the puzzle icon in Chrome's toolbar and pin the Nudge Trace extension.

5. Test Live on Any Shopping Site

1.  Go to any product or checkout page on Myntra, Amazon, or Flipkart.
2.  Click the Nudge Trace icon in your Chrome toolbar.
3.  The floating dashboard will slide in on the top-right showing:
      - Overall Page Risk Level (0–100%)
      - Categorized Patterns (Urgency, Scarcity, Confirmshaming, Sneaking, etc.)
      - Interactive Navigation: Click any detected finding to smoothly scroll
        the page right to the deceptive element.

🧠 How the Hybrid Pipeline Works

┌──────────────────────────────────────────────────────────┐
│                   Active Webpage (DOM)                   │
│         (e.g., Logged-in session on Amazon/Myntra)       │
└────────────────────────────┬─────────────────────────────┘
                             │ 
                             │ 1. content.js runs in-browser extraction
                             ▼
┌──────────────────────────────────────────────────────────┐
│                 Candidate Extraction                     │
│  - Harvests interactive controls (buttons, links, inputs)│
│  - Computes computed CSS (colors, opacity, font size)    │
│  - Captures bounding client rects & visibility status    │
└────────────────────────────┬─────────────────────────────┘
                             │ 
                             │ 2. HTTP POST http://127.0.0.1:8765/scan
                             ▼
┌──────────────────────────────────────────────────────────┐
│           Python Core Engine (nudge_trace_demo.py)       │
├──────────────────────────────────────────────────────────┤
│ • NLP Branch:                                            │
│   - Text cleaning & entity masking                       │
│   - TF-IDF unigram/bigram tokenization                   │
│   - Multi-class Logistic Regression inference            │
│                                                          │
│ • Heuristic / DOM Branch:                                │
│   - WCAG Luminance Contrast Ratio calculation            │
│   - Visual Asymmetry check (Accept vs. Decline styling)  │
│   - Strike-through discount verification arithmetic      │
│   - Pre-selected subscription/checkbox check             │
│                                                          │
│ • Decision Fusion:                                       │
│   - Rule score + NLP probability + DOM weight            │
│   - Severity computation (0–100 scale & Level Cutoffs)   │
│   - Plain-English explanation generation                 │
└────────────────────────────┬─────────────────────────────┘
                             │ 
                             │ 3. JSON Payload (Findings + Scores + Risk %)
                             ▼
┌──────────────────────────────────────────────────────────┐
│                 Isolated Shadow-DOM UI                   │
│  - Injected directly into the document root              │
│  - Completely isolated from host CSS and site CSP rules  │
│  - Allows frictionless scrolling without altering DOM    │
└──────────────────────────────────────────────────────────┘

🔍 Supported Dark Pattern Types

| Pattern                 | Detection Signal                                           | Real-World Example                                     |
| :---------------------- | :--------------------------------------------------------- | :----------------------------------------------------- |
| **Fake Urgency**        | Countdown timers + high visual prominence + deadline text  | *"Sale ends in 00:09:59 - hurry\!"*                    |
| **Fake Scarcity**       | Low-stock assertions + attention-grabbing warm colors      | *"Only 2 items left in stock\!"*                       |
| **Fake Social Proof**   | Unverifiable live activity toasts & viewer counters        | *"37 people are viewing this right now"*               |
| **Confirmshaming**      | Emotionally manipulative decline wording                   | *"No thanks, I hate saving money"*                     |
| **Visual Interference** | High visual asymmetry between accept & reject options      | Tiny, low-contrast gray decline button                 |
| **Sneaking**            | Pre-checked add-on checkboxes + recurring billing phrasing | Auto-selected insurance or recurring membership        |
| **Drip Pricing**        | Camouflaged or late-revealed mandatory fees                | *"Convenience fee will be added at final payment"*     |
| **Fake Discount**       | Advertised % savings mismatches arithmetic of prices       | Claims 70% off, but math calculates to 45%             |
| **Obstruction**         | Complex cancellation terms hidden in small fine print      | *"To cancel, call between 10am-12pm or mail a letter"* |
| **Forced Action**       | Blocking modals mandating app downloads or sign-ups        | *"You must install the app to complete this order"*    |

🛠️ CLI Modes (Without Chrome Extension)

The script can also run standalone without the browser extension:

  - Built-in Offline Demo Page (ShopEase sample):
    python nudge_trace_demo.py
  - Direct URL Scan (Automated Playwright Chromium):
    python nudge_trace_demo.py --url "https://example.com"
  - Offline Saved HTML File Scan:
    python nudge_trace_demo.py --file saved_page.html
  - Model Benchmark & Self-Test (Precision, Recall, F1):
    python nudge_trace_demo.py --selftest

⚠️ Academic Disclaimer

  - Heuristic Analysis: Detections are probabilistic and may produce false
    positives or false negatives (e.g., genuine low stock messages flagged due
    to unverifiable webpage state).
  - Awareness Tool: This project is intended as a consumer awareness aid and
    educational tool. Findings do not constitute formal legal determinations.

---

## v1.1 additions (consent, live mode, extra rules, local report)

Additive only; see `docs/NUDGE_TRACE_PLAN.md` for the full design, test checklist and known limitations.

- **First-use consent card + Terms page** (`consent.js`, `terms.html`). Scanning stays disabled until the current terms version is accepted.
- **Live mode (opt-in, per site)**: open the panel -> *Live mode* link -> Settings -> turn on for the site. Still needs `python nudge_trace_demo.py --serve`.
- **3 extra detectors** in `nudge_trace_rules_extra.py` (Subscription Trap, Disguised Advertisement, Unverifiable Popularity Badge). Delete that file to return to the original 13 rules.
- **My Shopping Report** (`report.html`): local history is OFF by default; export CSV/JSON; delete all data.
- Do **not** run `--export-extension` after upgrading: it regenerates the v1.0 extension files and would overwrite v1.1.

Tests: `node --test tests/*.test.js` and `python tests/test_extra_rules.py` (jsdom smoke tests: `tests/*_smoke.js`).

---

## v1.2 additions: pattern tracking, comparison, notifications, claim verification

All of this is **local and opt-in** (Settings -> "Keep a local history on this device"). Nothing is uploaded. New files: `nudge_trace_extension/history_core.js` (logic), `icons/icon128.png`, tests `tests/history_core.test.js` and `tests/history_bg.test.js`. Existing UI, engine and detectors are unchanged.

### Setup (unchanged)
1. `pip install -r requirements.txt` (scikit-learn, BeautifulSoup, Playwright; `playwright install chromium` only for `--url`).
2. `python nudge_trace_demo.py --serve` (engine on `127.0.0.1:8765`; keep it running).
3. Chrome -> `chrome://extensions` -> Developer mode -> **Load unpacked** -> `nudge_trace_extension/`. If it was already loaded, press **Reload**. v1.2 adds the `notifications` and `alarms` permissions, so Chrome may ask you to approve them, and the **terms version changed (2026-11-25)**, so the consent card appears once more.
4. Node 18+ is only needed to run the JavaScript tests. No new dependencies were added.

### How to use the new features
1. Open the extension **Settings** page, tick **Keep a local history**. "Notify me..." is on by default once history is on. Optional: turn on **Live mode** for a shopping site (automatic rescans as the page changes).
2. Browse or scan a product page (toolbar icon, or live mode). Come back later: a **visit** = scans of the same page with no gap longer than 30 minutes; a new visit starts after a longer gap. The page is identified by domain + path (query string and fragment are removed, long digit runs masked).
3. Open **My Shopping Report** -> **Pattern tracking (last 30 days)**. For each pattern: "Seen on N visits over D days", how many of the last 7 days it appeared, the tool's own concern score (raised for claims that persist 7+ days across 3+ visits; raised a little more when the value is identical every visit), the claim-check result, and its state against your previous visit (*persists / value changed / new this visit / not in latest visit*). Above the table the previous and latest visits of the page are compared.
4. **Notifications**: when a scan on a page you visited before differs from the previous visit, a browser notification says the pattern is *new*, *changed* (same claim, different number, e.g. "Only 2 left" -> "Only 5 left"), *still present*, *no longer seen* (reported only after 20 s of scanning in the visit), or *persisting 7+ days*. Events are batched, at most one notification per 30 s, and the first visit of a page is a baseline (no notification). Clicking it opens the report.
5. **Claim verification**: (a) countdown timers that restart on reload or jump up (already in v1.1); (b) NEW: a "Only N left" claim is compared with the maximum of the page's quantity selector (`select`/`input[type=number]` whose name/id mentions qty/quantity). If the selector allows more than N, the panel shows "Possible false scarcity (checked)" and the report shows the check. If no selector is found, it stays "possible"; nothing is guessed.
6. **Expiry and clearing**: everything older than 30 days is removed automatically (on every scan, at start-up and every 6 hours). **Clear history** (Settings or report page) removes the scan log, the tracking store and timer memory. "Delete all my data" does the same.

Wording stays cautious: "possible", "signals", "seen on"; never "definite" or "illegal".

### How to test
```bash
node --test tests/*.test.js            # 34 tests: severity/risk parity, live core, analytics, history_core, service worker with a mocked chrome API
python tests/test_extra_rules.py       # extra rules
python nudge_trace_demo.py --selftest  # classifier benchmark (unchanged)
npm i jsdom && node tests/live_dom_smoke.js && node tests/consent_dom_smoke.js   # optional DOM smoke tests (need jsdom)
```
Manual check: tick history, scan ShopEase (`python nudge_trace_demo.py`, open the generated page or `fixtures/spa_shop.html` with live mode on), wait over 30 minutes or change the page text (e.g. "Only 2 left" to "Only 5 left"), scan again and watch for the notification and the report row.

### Known limits (v1.2)
- Visit/day tracking only records pages scanned while history is on; there is no background crawling.
- "Disappeared" can be a false signal when a page is only partly scanned or served differently to you; it is reported as "no longer seen", not as proof.
- Persistence is evidence, not a verdict: genuinely scarce items can show the same claim for a week.
- Not implemented: the "Re-check" reload button, rupee price journey across product/cart/checkout, CCPA tags/audit report, local-server origin restriction + shared token, PII masking of text before it is sent to the engine, evaluation rebuild (see the roadmap, packages 4 (partly), 6, 7, 8, 9).

## v1.3 additions (all optional, all local)

- **No account needed (v1.4)**: the separate NudgeTrace login/sign-up was removed; install and use the extension directly.
- **Automatic purchases, expenses and savings (v1.4)**: on an order-confirmation page, on sites where Nudge Trace already runs (pages you scan, or sites with live mode on), `purchase_core.js` / `purchase.js` read the visible order total and any stated discount and the worker (`bg_extras.js`) stores them locally per website (`finance_core.js` `recordPurchase`). Nothing is typed in; typed-in fields are never read; pages with no readable amount are shown as "not available". Switch off in Settings. The report shows each website separately plus an overall summary. The terms version changed (2026-11-29), so the consent card appears once more.
- **v1.5 additions**: wider order-page wording (common shop / food-delivery pages), optional monthly budget with one notification, spending charts, "possible pressure" and "subscription / trial" labels on detected orders, purchases CSV export (report page, Settings).
- **Time spent per website** (off by default): turn it on in Settings or on the report page. The browser then asks for the optional `tabs` permission. Only the website name and seconds are stored (30 days), never page addresses.
- **Expenses and savings per website**: typed in by you on the report page and labelled *Entered by you* or *Your estimate*. Nothing is read from shopping pages, entered and estimated amounts are never added together, and different currencies are never added together.
- **My Shopping Report** now has: 1 Individual website report, 2 Time spent, 3 Expenses, 4 Savings, 5 Overall summary, followed by the existing dark-pattern sections.
- **Readability**: larger text, higher-contrast secondary text and severity colours, clearer labels and keyboard focus outlines in the panel, report, settings and terms pages.
- Tests: `node --test tests/finance_core.test.js tests/timetrack_bg.test.js` and `NODE_PATH=<node_modules> node tests/money_dom_smoke.js` (needs `jsdom`).


---

## v1.5 changes (backend security, Indian formats, shared extractor)

- **API security**: `--serve` prints a random **session token** on every start. Paste it into the extension *Settings -> Local engine*. The server only accepts `chrome-extension://` origins (pin one with `--ext-id <id>`), checks the `Host` header (DNS-rebinding guard), caps the body at 5 MB, and no longer sends `Access-Control-Allow-Origin: *`. `--token` fixes the token; `--no-auth` disables it (not recommended). Page scripts can no longer call the engine: `content.js` now goes through the background proxy, which allow-lists record fields and attaches the token.
- **Discounts**: role-aware arithmetic (MRP/was vs current vs "you save"/EMI amounts); a text listing several variants is flagged only if a claim matches no price pair; GST percentages are not discounts; selected-variant sibling prices are used when the claim is in a separate element.
- **India**: `1,23,456`, `1.5 lakh`, `2 Cr`, Devanagari digits; GST-extra and convenience/platform-fee drip pricing; Hindi/Hinglish urgency, scarcity, social proof, confirmshaming and discount rules (`nudge_trace_rules_extra.py`).
- **Extension**: one shared extractor `nt_extract.js` (overlay flags, parent ids, checkbox state, nested open shadow DOM, same-origin iframes) used by manual and live scans; repeated findings are grouped into `xN` badges.
- **Tests**: `python tests/test_backend_v15.py`, `python tests/test_extractor_parity.py`, `python tests/test_agreement.py`, `python tests/test_extra_rules.py`, `node tests/*.test.js`. Evaluation: see `eval/README.md`.
- Known limits: cross-origin iframes and closed shadow roots cannot be read; live-mode mutation observation does not look inside shadow roots.
