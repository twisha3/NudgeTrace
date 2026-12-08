# Dark-Pattern Indicators Report - TEMPLATE

> **Draft template. Not legal advice. Have a lawyer review before any publication that names a business.**
> Replace every `[PLACEHOLDER]`. Delete this box when finished.

## 0. Status and disclaimer (keep on page 1)

This report summarises **automated indicators** of possible dark patterns on shopping pages, collected with the Nudge Trace extension (version `[EXT_VERSION]`).
An indicator means *a piece of a page looked like a known pattern*. It is **not proof**, not a finding of unlawful conduct, and not a legal opinion. Results include false alarms and misses (section 4).
Businesses named here were `[NOT / ALREADY]` given the chance to respond before publication: `[RIGHT-OF-REPLY NOTE]`.

## 1. Summary
- Period: `[START]` to `[END]` (ISO weeks `[W1]`-`[W2]`)
- Sites with enough data (>= `[k=5]` scans): `[N]`; contributing devices: `[N_DEVICES]`; total scans: `[N_SCANS]`
- Headline (cautious wording only): "On `[N]` sites, checks flagged *possible* `[pattern]` in `[x]`% of scans."

## 2. Method and sample
| Item | Value |
|---|---|
| Data source | Opt-in aggregate files in format `nudge_trace_aggregate_v1`, produced on participants' own devices |
| Collection | Participants browse normally; live/manual scans are analysed locally; no page text or personal data is collected |
| Unit of analysis | Scan (a page state at a moment), grouped by site name (hostname without `www.`) |
| Inclusion | Site >= 5 scans per device; pattern cell >= 5 observations (suppressed otherwise) |
| Sample size and bias | `[N_DEVICES]` devices; **self-selected, not representative**; checkout/cart pages are over-represented |
| Time | Reduced to ISO week |

## 3. Metrics (definitions)
- **Share(k)**: fraction of a site's scans where rule *k* fired. **Mean score(k)**: mean of the per-scan maximum score of rule *k* (0-100).
- **Dark-pattern score (DPS)** = 100 x (1 - PRODUCT_k (1 - Share(k) x MeanScore(k)/100)). Bounded 0-100; many weak signals can add up; one strong, frequent signal dominates.
- **Mean risk**: mean of the per-scan page risk % (0.60 x strongest + 0.40 x mean of top-5 + 1 per distinct pattern type, capped at 100).
- Scores are rounded to the nearest 5 and shares to the nearest 5% in the aggregate files.

## 4. Detection rules and their limits
| Rule id | What it looks for | Known limits |
|---|---|---|
| fake_urgency | deadline/countdown wording; timers that restart (live mode) | cannot verify the deadline; genuine sales get flagged; restarting daily deals are legitimate |
| fake_scarcity | "only N left" wording | cannot verify stock |
| fake_social_proof | viewer/purchase counts | cannot verify counts |
| fake_discount | claimed % vs prices shown (arithmetic) | only when both prices are in one text node |
| sneaking / drip_pricing | add-ons, auto-renew, late fees wording | wording-based; may flag clearly disclosed fees |
| confirmshaming, visual_interference, nagging, forced_action, obstruction, misdirection | wording + visual prominence | extractor limits (see plan); overlay detection incomplete in v1.1 |
| forced_continuity, disguised_ad, misleading_badge | trial-to-paid wording, faint "Sponsored" labels, unverifiable badges | new in v1.1; not yet benchmarked on a labelled set |

Published precision/recall: `[INSERT FROM LABELLED EVALUATION - do not publish figures that were not measured on a labelled, independent set]`.

## 5. Findings per site (indicators only)
| Site | Scans bucket | DPS | Mean risk | Rules with Share >= 5 scans (share, mean score) | Reviewer note |
|---|---|---|---|---|---|
| `[domain]` | `[10-19]` | `[45]` | `[40]` | `[fake_urgency (0.45, 70)]` | `[manual check done? yes/no]` |

For every site named: manual verification status `[VERIFIED / NOT VERIFIED]`, date, reviewer.

## 6. Limitations
Self-selected sample; automated checks; false positives/negatives; pages seen only as rendered for the participant (personalisation, A/B tests, location); single-point-in-time; no price history beyond what participants saw.

## 7. Ethics and responsible naming
Indicators, not proof; right of reply offered; no personal data; findings re-checked by a human before naming any business; correction/take-down contact: `[CONTACT]`.

## 8. Regulatory context *(verify with current official text; this is background, not an assessment of any business)*
India: Consumer Protection (E-Commerce) Rules, 2020; Guidelines for Prevention and Regulation of Dark Patterns, 2023 (CCPA). `[LAWYER: confirm applicability, wording and current status]`.
