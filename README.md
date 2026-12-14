# Token Radar v3 (`radar-3.0`)

An offline pre-token protocol valuation radar, uncertainty-range model, leave-one-out validator, and archetype farming terminal built for the make.fun `token-radar-01` competition (Node 22+ standard library only, zero external runtime dependencies, zero network access).

## What Changed vs v1 (`radar-2.0`)

1. **Stronger shrinkage + empirical `p90` cap + comp-count-capped confidence grades**:
   - Category multiple shrinkage strengthened from `n / (n + 4)` to `n / (n + 6)` toward the global empirical median (`0.082x` across `n = 44` live `$50M+` comparables), and every category multiple is dynamically capped at the 90th percentile of winsorized live comp ratios (`0.991x`). This prevents thin `n = 1` outlier categories (such as a single high-multiple DEX comparable) from dominating rank #1.
   - Confidence grades (`A` / `B` / `C`) weight live comparable count `n` heavily (`42/100` points max) and enforce hard caps by comp count: **`n = 0` caps at Grade C (`evidence_score <= 64`)**, **`n = 1..3` caps at Grade B**, and **Grade A requires `n >= 4` and score `>= 82`** (`10` Grade A, `66` Grade B, `102` Grade C). Comp count `n` is displayed beside every multiple and confidence chip.
2. **Uncertainty ranges (`low` / `base` / `high`) + conditional value + sensitivity**:
   - Every row reports `value_low_usd`, `implied_value_usd` (base), `value_high_usd` (derived from shrunk category `p25`/`p75` multiples, widened with global `p25` `0.032x` / `p75` `0.312x` when `n < 3`), `conditional_value_usd` (`base / launch_likelihood`, i.e. implied value if a token launches), and a 4-scenario sensitivity table (`prior -20pp`, `prior +20pp`, `multiple p25`, `multiple p75`).
3. **Leave-one-out backtest on live comparables**:
   - Out-of-sample LOO cross-validation across all `n = 44` qualifying `$50M+` live comparables (no launch-likelihood discount, same shrinkage and `p90` cap) is computed at runtime and surfaced in telemetry, the Methodology view, and below.
4. **Archetype-specific farm plans with capital tiers, time budgets, exit triggers, and sybil hygiene**:
   - Protocols map by category group to 7 distinct archetypes (`Curator & Vault`, `DEX & Spot LP`, `Lending & Money Market`, `Restaking & Yield`, `Derivatives & Perps`, `Chain & L2 Network`, `RWA, Payments & Other`). Non-DEX protocols never receive nonsensical LP steps; every plan ships 6 concrete steps with explicit costs and times, `$100` / `$500` / `$2,000` capital tiers, weekly time estimate, deterministic review-by date (`as_of + hold_days`), 3 exit triggers, and sybil hygiene guidance.
5. **Clean early discovery pool**:
   - Watchlist exclusion rules (no versioned names, no `Bridge` / `Canonical Bridge` / `Liquid Staking` / `Liquid Restaking` / `Restaked BTC` / `CEX` categories, no whole word `wrapped`/`staked`/`staking`, no exchange-prefixed names) are applied to the below-`$50M` early pool as well. Out of `210` pre-token protocols below `$50M`, `72` wrapped/staked/versioned/CEX/bridge rows are excluded, leaving **`138` clean early protocols** plus all **`40 / 40` watchlist protocols** = **`178` ranked rows**.
6. **Data-derived evidence bullets, structured risk flags, side-by-side compare, and CSV export**:
   - Each row carries 4 protocol-specific evidence bullets, up to 5 nearest-TVL live category comparables, structured risk flags (`huge_tvl_low_prior`, `tvl_drawdown_20`, `thin_comps`, `low_launch_prior`, `missing_age`, `young_protocol`, `single_chain`, `missing_growth`), 3-row side-by-side comparison, interactive farm checklist, deep-link routing (`#/p/<slug>`), and offline CSV export.

## Valuation Model Formula

No protocol name or slug is hardcoded anywhere in the model or dashboard; every row is scored from the snapshot's own figures:

```text
base (implied_value_usd) = max(1, round(
  tvl_usd
  * shrunk_category_multiple  // winsorized [0.01x, 1.00x] median, shrunk n/(n+6) -> 0.082x global, capped at p90 (0.991x)
  * launch_likelihood         // category business-model prior (15%..85%)
  * growth_multiplier         // 1 + 0.25 * tanh(clamp(change_7d, -60, 150) / 40)
  * maturity_multiplier       // 0.65->1.10 (<180d), 1.10 (180..730d peak), decay->0.75 (>730d), 0.90 unknown
  * breadth_multiplier        // min(1.15, 1 + 0.05 * log2(max(1, chains.length)))
))
value_low_usd         = same formula using shrunk p25 multiple (widened with global p25 when n < 3)
value_high_usd        = same formula using shrunk p75 multiple (widened with global p75 when n < 3)
conditional_value_usd = max(base, round(base / launch_likelihood))
```

## Leave-One-Out Backtest (`snapshot.json`, `as_of 2026-11-14`)

Evaluated across all `n = 44` qualifying `$50M+` non-CEX, non-versioned live comparables (predicting each protocol's market cap from the remaining 43 comps with no launch-likelihood discount):

| Metric | Value |
| --- | --- |
| Live comparables tested (`n`) | `44` |
| Median absolute percentage error (APE) | `81.4%` (`3.4x` median factor error) |
| Within `2x` of actual market cap | `34.1%` (`15 / 44`) |
| Within `3x` of actual market cap | `47.7%` (`21 / 44`) |
| Actual mcap inside `p25`–`p75` range | `50.0%` (`22 / 44`) |

**Honest interpretation:** Real crypto `MCap / TVL` ratios span orders of magnitude (from `<0.005x` on staking pools to `>3x` on DEXs and L2 canonical bridges). The `p25`–`p75` uncertainty interval achieves exact `50.0%` out-of-sample coverage, while point estimates carry an `81.4%` median APE. Treat Token Radar as an **order-of-magnitude ranking and range-sizing screen**, not a point-precision valuation oracle.

## Top 5 Ranked Protocols (`as_of 2026-11-14`)

| Rank | Protocol | Category | TVL | Base EV | p25–p75 Range | If Launch | Prior | Conf (`n`) | Archetype |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `#1` | Veda | Onchain Capital Allocator | `$1.56B` | `$61.1M` | `$25.2M–$292.5M` | `$122.2M` | `50%` | `B (n=2)` | Curator & Vault |
| `#2` | Bittensor dTAO | Dexs | `$376.0M` | `$48.6M` | `$7.3M–$93.5M` | `$60.7M` | `80%` | `B (n=1)` | DEX & Spot LP |
| `#3` | USDD | CDP | `$1.06B` | `$48.6M` | `$19.4M–$211.1M` | `$88.3M` | `55%` | `B (n=1)` | Lending & Money Market |
| `#4` | Steakhouse Financial | Risk Curators | `$2.75B` | `$42.3M` | `$16.4M–$160.7M` | `$281.8M` | `15%` | `C (n=0)` | Curator & Vault |
| `#5` | Gauntlet | Risk Curators | `$1.58B` | `$25.4M` | `$9.9M–$96.6M` | `$169.4M` | `15%` | `C (n=0)` | Curator & Vault |

## How to Run

Requires Node.js 22.18 or later (runs TypeScript natively, standard library only):

```bash
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
```

Deterministic outputs written to `out/`:
- `out/board.json` — canonical ranked board (`178` rows: `40/40` watchlist + `138` eligible early)
- `out/data.js` — offline `window.RADAR` dataset read by the static dashboard
- `out/dashboard/` — `index.html`, `app.css`, `app.js` (`61,688` bytes total, zero external URLs)
- `out/screenshots/` — 4 rendered `1440x900` PNG screenshots (`1-board.png`, `2-detail.png`, `3-filtered.png`, `4-methodology.png`)
- `out/dossier.json` — canonical dossier generated by `vendor/makefun-board.ts` (`1,482,486` bytes, zero source truncation)

Open `out/dashboard/index.html` directly in any browser (offline). Deep-link to any protocol with `#/p/<slug>`, or pass `?shot=board|detail|filtered|methodology` for deterministic view states.

## Limitations

- **Circulating MCap, not FDV:** DefiLlama live comparables carry circulating `mcap_usd`, not fully diluted valuation; low-float launches can trade at higher FDV/TVL than circulating MCap/TVL.
- **Subjective category priors:** Launch-likelihood priors (`15%`–`85%`) encode category business-model judgment rather than empirically fitted launch rates.
- **Frozen snapshot:** All data is frozen as of `2026-11-14`; DefiLlama "records no token" (`gecko_id === null && symbol === null`) is not proof that no token exists or will be issued.
- **TVL-only signal:** Snapshot fields do not include protocol revenue, fees, active users, or venture funding, which materially influence real TGE valuations.

## License

MIT — see [LICENSE](LICENSE).
