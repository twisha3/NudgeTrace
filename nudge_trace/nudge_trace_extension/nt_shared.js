/* Nudge Trace - shared constants.
 * Classic script (no modules) so it can be used by: content scripts, the service worker
 * (importScripts) and extension pages. Keep this file tiny and free of logic.
 */
(function (g) {
  "use strict";
  g.NT = {
    EXT_VERSION: "1.5",
    // Bump TERMS_VERSION whenever terms.html changes in a way a user should re-read.
    // Changing it makes the first-use card appear again (see consent.js / bg_extras.js).
    TERMS_VERSION: "2026-11-29",
    RETENTION_DAYS: 30,
    SERVER_SCAN_URL: "http://127.0.0.1:8765/scan", // same local engine the extension already uses
    KEYS: {
      engineToken: "nt_engine_token", // v1.5: session token printed by `--serve`; attached by the background proxy only
      consent: "nt_consent",          // { accepted: true, termsVersion, ts }
      settings: "nt_settings",        // { logHistory: false, logText: false }
      paused: "nt_live_paused",       // boolean, global pause for live mode
      sites: "nt_live_sites",         // { "https://example.com": { since: ts } }
      timers: "nt_timer_memory",      // { domain: { sig: { lastS, lastT, resets, ts } } }
      history: "nt_history",          // pattern tracking store, see history_core.js (30-day expiry)
      // v1.3/1.4 (all local): time per website, automatically detected purchases (plus optional user-entered amounts). See finance_core.js / purchase_core.js.
      time: "nt_time",                // { days: { "YYYY-MM-DD": { domain: ms } } }   plain key
      timeActive: "nt_time_active",   // { domain, since, uid }  segment being counted right now
      finance: "nt_finance"           // { entries: [...] }   
    },
    // Server returns the display name only; this maps it back to the RULES key (rule id).
    PATTERN_KEYS: {
      "Fake Urgency": "fake_urgency", "Fake Scarcity": "fake_scarcity", "Fake Social Proof": "fake_social_proof",
      "Confirmshaming": "confirmshaming", "Misdirection": "misdirection", "Sneaking": "sneaking",
      "Preselection": "preselection", "Drip Pricing": "drip_pricing", "Fake Discount": "fake_discount",
      "Obstruction (Hard to Cancel)": "obstruction", "Forced Action": "forced_action", "Nagging": "nagging",
      "Visual Interference": "visual_interference",
      "Subscription Trap": "forced_continuity", "Disguised Advertisement": "disguised_ad",
      "Unverifiable Popularity Badge": "misleading_badge"
    }
  };
})(typeof self !== "undefined" ? self : window);
