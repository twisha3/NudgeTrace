# NudgeTrace

*Real-time, interpretable dark pattern detection for online shopping.**

NudgeTrace is a Chrome extension (Manifest V3) backed by a local Python engine. It combines DOM analysis, a TF-IDF / logistic-regression NLP classifier and a rule engine to flag dark patterns on live e-commerce pages, such as fake urgency, drip pricing and fake discounts. Every detection comes with a plain-English explanation, a severity and a confidence score, and the page receives an overall risk score.

Everything runs locally. Page content is not sent to any third-party server.

# Features

- **Hybrid detection:** DOM/visual signals (contrast, prominence, pre-selected options, strike-through price arithmetic) fused with an NLP branch.
- **16 pattern types:** Fake Urgency, Fake Scarcity, Fake Social Proof, Fake Discount, Confirmshaming, Sneaking, Drip Pricing, Forced Action, Obstruction (Hard to Cancel), Misdirection, Nagging, Preselection, Visual Interference, Disguised Advertisement, Unverifiable Popularity Badge, Subscription Trap.
- **Explainable output:** each finding shows the matched text, pattern, severity, confidence and why it was flagged. Clicking a finding scrolls to the element.
- **Live mode:** re-scans on DOM changes and single-page-app route changes (rate-limited, debounced), with a toolbar badge for the issue count.
- **Wider page coverage:** open shadow roots and same-origin iframes are read.
- **India-specific rules:** Indian price formats (₹ / Rs.), GST and fee rules, and Hindi/Hinglish text rules.
- **My Shopping Report:** optional local history, notifications and analytics, all stored in the browser.
- **Privacy by design:** consent screen, local-only processing, history can be switched off or cleared

# Project Structure

nudge_trace/
├── nudge_trace_demo.py          # Core engine: NLP model, rules, fusion, local API server, CLI
├── nudge_trace_rules_extra.py   # Additional detectors (subscription trap, disguised ad, popularity badge)
├── nudge_trace_india.py         # Indian-format, GST/fee and Hindi/Hinglish rules
├── requirements.txt             # Python dependencies
├── nudge_trace_extension/       # Manifest V3 Chrome extension (content scripts, live mode, report, settings)
├── fixtures/                    # Test pages (extra rules, SPA shop, extractor parity)
├── tests/                       # Python and JavaScript tests
├── eval/                        # Evaluation scripts and data (public-dataset text eval, calibration, agreement)
├── docs/                        # Project notes and templates
└── nudge_trace_sample_page.html # Offline "ShopEase" demo page

# Quick Start

 1. Requirements
- Python 3.10+
- Google Chrome (or a Chromium browser)
- Node.js 18+ (only for the JavaScript tests)

 2. Install

```bash
git clone https://github.com/twisha3/NudgeTrace.git
cd NudgeTrace
pip install -r requirements.txt
playwright install chromium
```

 3. Start the local engine

```bash
python nudge_trace_demo.py --serve
```

The engine listens on `http://127.0.0.1:8765` (change with `--port`). Keep this terminal open while browsing.

 4. Load the extension

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `nudge_trace_extension` folder.
4. Pin NudgeTrace in the toolbar.

 5. Scan a page

1. Open a product, listing or checkout page on a shopping site.
2. Click the NudgeTrace icon and accept the consent prompt on first use.
3. Read the panel: page risk, detected patterns, explanations. Enable **Live mode** in Settings to re-scan automatically.

> If the extension asks for an engine token, copy it from the engine's terminal output and save it on the extension's Settings page.

---

# Command-Line Use

```bash
python nudge_trace_demo.py                       # offline ShopEase sample page
python nudge_trace_demo.py --url "https://..."   # live page via Playwright
python nudge_trace_demo.py --file saved_page.html
python nudge_trace_demo.py --selftest            # precision / recall / F1 on the built-in data
python nudge_trace_demo.py --export-extension    # regenerate the extension files
```

Other flags: `--headless`, `--render`, `--no-open`, `--shield-left`, `--port`.

# How It Works

```text
Web page DOM
   │  content script extracts elements (text, CSS, position, visibility)
   ▼
POST /scan  →  local Python engine
   ├─ NLP branch: text cleaning → TF-IDF (uni/bi-grams) → logistic regression
   ├─ Rule / DOM branch: contrast, asymmetry, price arithmetic, pre-selection, regex rules
   └─ Fusion: score = rule + NLP + DOM weight → severity (Low / Medium / High)
   ▼
JSON findings + page risk %  →  isolated Shadow-DOM panel on the page
```

Severity and page risk are model scores and are not a measured rate of deceptive design.

# Evaluation Summary

Full methods, tables and limitations are in the accompanying research paper.

- **Controlled tests:** ShopEase sample page, fixture pages and a public-dataset text evaluation (see `eval/` and `tests/`).
- **Live-site audit:** 22 logged scans on Myntra, Amazon India, Flipkart and Savana produced 660 automated detections. **These are unverified detections, not confirmed dark patterns.** No finding was manually verified, and some detections, especially Fake Social Proof, appear to over-trigger. Counts include repeated Manual and Live scans of the same pages, and the log is capped at 60 findings per scan.

# Running the Tests

```bash
# Python tests
python -m pytest tests/ -v

# JavaScript unit tests (example)
node tests/live_core.test.js
```

Some tests (extractor parity, DOM smoke tests) need Playwright's Chromium installed.

# Limitations

- Detections are automated and can be false positives; always judge the page yourself.
- Closed shadow roots and cross-origin iframes cannot be read.
- The NLP model is trained on a small dataset, and live-site precision and recall have not been measured.
- Compatibility has been observed on a limited set of sites and in Chromium only.
- Page content such as prices and stock messages changes over time.

# Privacy

Scanning is done by the engine running on your own machine (`127.0.0.1`). Scan history is stored locally in the browser and can be exported or cleared in Settings.

# Roadmap

- Human-label field for findings and per-rule precision reporting
- Page URL and scroll-state logging for reproducible audits
- Broader site coverage and more browsers
- Reduced false positives for review text and page metadata
- 
# Citation

If you use NudgeTrace in academic work, please cite the accompanying paper:

> NudgeTrace: Real-Time, Interpretable Dark Pattern Detection in Shopping.

# License

Add a license of your choice (for example MIT) in a `LICENSE` file.

# Author

[twisha3](https://github.com/twisha3)
