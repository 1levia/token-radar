// Token Radar v3 (radar-3.0) valuation model, leave-one-out backtest, and archetype farm-plan engine.
//
// Reads the sealed DefiLlama snapshot, separates live-token protocols from pre-token protocols,
// derives shrunk empirical category multiples with p25/p75 uncertainty bands and p90 empirical caps,
// runs a leave-one-out backtest on live comparables, and ranks all watchlist protocols plus eligible
// early pre-token protocols below the TVL floor (applying the watchlist exclusion rules to the early
// pool so wrapped/staked/versioned/CEX/bridge products do not pollute early discovery).
//
// Full expected-value formula (never per-protocol-name hardcoded):
//
//   1. Empirical Category Multiples (median, p25, p75):
//      From live-token protocols with mcap_usd > 0, tvl_usd >= floor_usd ($50M), category !== 'CEX',
//      and non-versioned names:
//        ratio_i     = clamp(mcap_usd / tvl_usd, 0.01, 1.00)     (winsorize extreme outliers)
//        global_med  = median(ratio_i), global_p25 = p25(ratio_i), global_p75 = p75(ratio_i)
//        global_p90  = p90(ratio_i)                              (dynamic empirical cap)
//        w           = n / (n + 6)                               (stronger shrinkage for thin cats)
//        shrunk_med  = clamp(w * cat_med + (1 - w) * global_med, 0.01, global_p90)
//        shrunk_p25  = n < 3 ? w * min(cat_p25, global_p25) + (1 - w) * global_p25
//                            : w * cat_p25 + (1 - w) * global_p25  (widened when n < 3, <= shrunk_med)
//        shrunk_p75  = n < 3 ? w * max(cat_p75, global_p75) + (1 - w) * global_p75
//                            : w * cat_p75 + (1 - w) * global_p75  (widened when n < 3, >= shrunk_med, <= global_p90)
//
//   2. Launch-Likelihood Factor (launch_likelihood):
//      Category-level business-model prior in [0.15, 0.85].
//
//   3. Damped 7d Growth Adjustment (growth_multiplier):
//        g           = clamp(change_7d, -60, 150)   (null -> 0, flagged 'missing_growth')
//        growth_mult = 1 + 0.25 * tanh(g / 40)      (smoothly bounded ~[0.77, 1.25])
//
//   4. Maturity Window Adjustment (maturity_multiplier):
//      Age in days from listed_at to snapshot.as_of:
//        age === null    -> 0.90 (flagged 'missing_age')
//        age < 180d      -> 0.65 + (age / 180) * 0.45         (unproven ramp 0.65 -> 1.10)
//        180d..730d      -> 1.10                              (6-24m peak TGE window)
//        age > 730d      -> max(0.75, 1.10 - ((age - 730) / 1095) * 0.35)
//
//   5. Chain Breadth Bonus (breadth_multiplier):
//        breadth_mult = min(1.15, 1 + 0.05 * log2(max(1, chains.length)))
//
//   Expected Implied Value (base) & Uncertainty Band (low / high) & Conditional Value:
//        implied_value_usd     = max(1, round(tvl_usd * shrunk_med * launch_likelihood * growth * maturity * breadth))
//        value_low_usd         = max(1, min(base, round(tvl_usd * shrunk_p25 * launch_likelihood * growth * maturity * breadth)))
//        value_high_usd        = max(base, round(tvl_usd * shrunk_p75 * launch_likelihood * growth * maturity * breadth))
//        conditional_value_usd = max(base, round(implied_value_usd / launch_likelihood))

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Category launch-likelihood prior entry. */
export interface LaunchPrior {
  category: string;
  likelihood: number;
  tier: 'High' | 'Moderate' | 'Low';
  rationale: string;
}

/** Empirical valuation multiple derived from snapshot live comparables. */
export interface EmpiricalCategoryStat {
  category: string;
  comp_count: number;
  raw_median: number | null;
  raw_p25: number | null;
  raw_p75: number | null;
  shrunk_multiple: number;
  shrunk_p25: number;
  shrunk_p75: number;
  launch_likelihood: number;
  launch_tier: 'High' | 'Moderate' | 'Low';
  launch_rationale: string;
  board_count: number;
  board_tvl_usd: number;
  board_implied_usd: number;
}

/** Leave-one-out backtest metrics over live comparables (no launch-likelihood discount). */
export interface BacktestSummary {
  n: number;
  median_ape_pct: number;
  within_2x_pct: number;
  within_2x_count: number;
  within_3x_pct: number;
  within_3x_count: number;
  range_coverage_pct: number;
  range_coverage_count: number;
  median_factor_error: number;
  interpretation: string;
}

/** Nearest live comparable in the same category. */
export interface PeerComp {
  slug: string;
  name: string;
  symbol: string | null;
  tvl_usd: number;
  mcap_usd: number;
  mcap_tvl_ratio: number;
  winsorized_ratio: number;
}

/** Structured risk flag per protocol. */
export interface RiskFlag {
  code: string;
  label: string;
  severity: 'high' | 'med';
  detail: string;
}

/** Capital tier guidance for an archetype farm plan. */
export interface FarmCapitalTier {
  tier_usd: number;
  label: string;
  buys: string;
}

/** Structured farm step. */
export interface FarmStep {
  phase: string;
  action: string;
  cost: string;
  time: string;
}

/** Structured archetype farm plan metadata. */
export interface FarmPlan {
  archetype: string;
  recommended_capital_usd: number;
  capital_tiers: FarmCapitalTier[];
  est_weekly_time: string;
  hold_days: number;
  review_by_date: string;
  exit_triggers: string[];
  sybil_hygiene: string;
  steps: FarmStep[];
}

/** Sensitivity scenarios around base implied value. */
export interface SensitivitySummary {
  likelihood_minus_20pp: number;
  likelihood_minus_20pp_pct: number;
  likelihood_plus_20pp: number;
  likelihood_plus_20pp_pct: number;
  multiple_p25: number;
  multiple_p75: number;
}

/** Model parameters exposed to the dashboard and its live Model Sandbox. */
export interface ModelConstants {
  base_multiple: number;
  base_scale: number;
  shrinkage_prior_n: number;
  comp_ratio_floor: number;
  comp_ratio_cap: number;
  cat_multiple_floor: number;
  cat_multiple_cap: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  growth_scale: number;
  maturity_young_floor: number;
  maturity_peak: number;
  maturity_peak_start_days: number;
  maturity_peak_end_days: number;
  maturity_old_floor: number;
  maturity_decay_span_days: number;
  maturity_unknown: number;
  breadth_step: number;
  breadth_cap: number;
  default_launch_likelihood: number;
}

export const MODEL_VERSION = 'radar-3.0';
export const EARLY_ROWS = 160;

export const MODEL: ModelConstants = {
  base_multiple: 0.082,
  base_scale: 1.0,
  shrinkage_prior_n: 6,
  comp_ratio_floor: 0.01,
  comp_ratio_cap: 1.0,
  cat_multiple_floor: 0.01,
  cat_multiple_cap: 0.9907,
  growth_weight: 0.25,
  growth_floor: -60,
  growth_cap: 150,
  growth_scale: 40,
  maturity_young_floor: 0.65,
  maturity_peak: 1.1,
  maturity_peak_start_days: 180,
  maturity_peak_end_days: 730,
  maturity_old_floor: 0.75,
  maturity_decay_span_days: 1095,
  maturity_unknown: 0.9,
  breadth_step: 0.05,
  breadth_cap: 1.15,
  default_launch_likelihood: 0.5,
};

/** Category launch-likelihood rules (general business-model priors, never per-name). */
export const LAUNCH_PRIORS: readonly LaunchPrior[] = [
  { category: 'Chain', likelihood: 0.85, tier: 'High', rationale: 'L1/L2 networks almost universally launch a native gas and staking token.' },
  { category: 'Perpetuals', likelihood: 0.85, tier: 'High', rationale: 'Perp venues rely heavily on points seasons, fee rebates, and liquidity tokens.' },
  { category: 'Derivatives', likelihood: 0.85, tier: 'High', rationale: 'Onchain derivatives platforms have top-tier points-to-airdrop precedent.' },
  { category: 'Interest Rate Derivatives', likelihood: 0.8, tier: 'High', rationale: 'Rate-swap and fixed-yield derivatives follow the DeFi points-to-token playbook.' },
  { category: 'Dexs', likelihood: 0.8, tier: 'High', rationale: 'Spot AMMs and orderbooks routinely issue governance and liquidity-mining tokens.' },
  { category: 'Lending', likelihood: 0.8, tier: 'High', rationale: 'Money markets have deep precedent for governance and safety-module tokens.' },
  { category: 'Uncollateralized Lending', likelihood: 0.8, tier: 'High', rationale: 'Credit protocols commonly launch underwriting and governance tokens.' },
  { category: 'Restaking', likelihood: 0.8, tier: 'High', rationale: 'Shared-security networks center growth around points programs and staking tokens.' },
  { category: 'Collateral Markets', likelihood: 0.8, tier: 'High', rationale: 'Modular restaking and collateral layers follow the shared-security token playbook.' },
  { category: 'Basis Trading', likelihood: 0.75, tier: 'High', rationale: 'Delta-neutral synthetic dollar protocols frequently convert points into governance tokens.' },
  { category: 'Prediction Market', likelihood: 0.75, tier: 'High', rationale: 'Prediction venues have strong volume-incentive and market-resolution token precedent.' },
  { category: 'Yield', likelihood: 0.7, tier: 'High', rationale: 'Yield-splitting and boosted-yield apps widely adopt ve-tokenomics.' },
  { category: 'Yield Aggregator', likelihood: 0.7, tier: 'High', rationale: 'Vault aggregators frequently tokenize fee share and gauge weights.' },
  { category: 'Leveraged Farming', likelihood: 0.7, tier: 'High', rationale: 'Leveraged yield apps typically bootstrap liquidity via points and token emissions.' },
  { category: 'Farm', likelihood: 0.7, tier: 'High', rationale: 'Farming hubs are built around incentive distribution and token launches.' },
  { category: 'Governance Incentives', likelihood: 0.7, tier: 'High', rationale: 'Bribe and vote-escrow marketplaces commonly issue coordination tokens.' },
  { category: 'CDP', likelihood: 0.55, tier: 'Moderate', rationale: 'CDP issuers sometimes pair with a governance token, though some stay collateral-only.' },
  { category: 'Dual-Token Stablecoin', likelihood: 0.55, tier: 'Moderate', rationale: 'Stablecoin protocols split between tokenized governance and fee-only wrappers.' },
  { category: 'Liquid Restaking', likelihood: 0.55, tier: 'Moderate', rationale: 'Many LRTs run points campaigns, though some are ecosystem-bundled wrappers.' },
  { category: 'Liquid Staking', likelihood: 0.55, tier: 'Moderate', rationale: 'Independent LSTs often launch tokens, whereas exchange/chain LSTs rarely do.' },
  { category: 'Liquidity Manager', likelihood: 0.55, tier: 'Moderate', rationale: 'Active LP managers occasionally launch fee-sharing tokens alongside partner incentives.' },
  { category: 'Indexes', likelihood: 0.55, tier: 'Moderate', rationale: 'Onchain index protocols show mixed token issuance vs management-fee models.' },
  { category: 'Privacy', likelihood: 0.55, tier: 'Moderate', rationale: 'Privacy networks sometimes launch relayer/governance tokens, subject to regulatory risk.' },
  { category: 'Launchpad', likelihood: 0.55, tier: 'Moderate', rationale: 'Launchpads frequently use staking tiers, though fee-only models exist.' },
  { category: 'Onchain Capital Allocator', likelihood: 0.5, tier: 'Moderate', rationale: 'Allocator vaults straddle DeFi yield protocols and B2B asset-management mandates.' },
  { category: 'Bridge', likelihood: 0.5, tier: 'Moderate', rationale: 'Third-party bridges often tokenize validator security, while app bridges do not.' },
  { category: 'Cross Chain Bridge', likelihood: 0.5, tier: 'Moderate', rationale: 'Messaging and cross-chain routers show mixed standalone token issuance.' },
  { category: 'Decentralized BTC', likelihood: 0.45, tier: 'Moderate', rationale: 'BTC wrapper ecosystems often monetize mint/redeem spreads before considering a token.' },
  { category: 'Anchor BTC', likelihood: 0.45, tier: 'Moderate', rationale: 'BTC peg infrastructure frequently stays embedded inside a parent chain or custodian.' },
  { category: 'RWA', likelihood: 0.35, tier: 'Low', rationale: 'Regulated real-world asset issuers face securities friction and mostly earn management fees.' },
  { category: 'Staking Pool', likelihood: 0.3, tier: 'Low', rationale: 'Validator staking pools typically monetize staking commission without a token.' },
  { category: 'CeDeFi', likelihood: 0.3, tier: 'Low', rationale: 'Custodial/hybrid yield desks face compliance constraints that limit retail airdrops.' },
  { category: 'Insurance', likelihood: 0.3, tier: 'Low', rationale: 'Cover underwriting venues rarely run wide retail token airdrops.' },
  { category: 'Canonical Bridge', likelihood: 0.25, tier: 'Low', rationale: 'Rollup canonical bridges belong to the host chain and rarely launch a separate token.' },
  { category: 'Stablecoin Wrapper', likelihood: 0.25, tier: 'Low', rationale: 'Thin stablecoin wrappers rarely justify a standalone governance token.' },
  { category: 'Crypto Card Issuer', likelihood: 0.25, tier: 'Low', rationale: 'Card fintechs monetize interchange fees rather than speculative token emissions.' },
  { category: 'Risk Curators', likelihood: 0.15, tier: 'Low', rationale: 'Advisory and vault-curation firms monetize performance fees on third-party markets and rarely issue tokens.' },
  { category: 'Payments', likelihood: 0.15, tier: 'Low', rationale: 'Open settlement and payment rails operate on routing fees without a speculative token.' },
];

const LAUNCH_PRIOR_MAP = new Map<string, LaunchPrior>(LAUNCH_PRIORS.map((p) => [p.category, p]));

export interface RowModelBreakdown {
  base_multiple: number;
  category_multiple: number;
  multiple_p25: number;
  multiple_p75: number;
  category_comp_count: number;
  category_raw_median: number | null;
  launch_likelihood: number;
  growth_pct: number | null;
  growth_clamped_pct: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
  effective_multiple: number;
  age_days: number | null;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  value_low_usd: number;
  value_high_usd: number;
  conditional_value_usd: number;
  implied_multiple: number;
  launch_likelihood: number;
  comp_count: number;
  comp_names: PeerComp[];
  confidence: 'A' | 'B' | 'C';
  evidence_score: number;
  thesis: string;
  evidence: string[];
  flags: string[];
  risks: RiskFlag[];
  farm_archetype: string;
  farm_plan: FarmPlan;
  sensitivity: SensitivitySummary;
  model: RowModelBreakdown;
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  value_low_usd: number;
  value_high_usd: number;
  conditional_value_usd: number;
  implied_multiple: number;
  launch_likelihood: number;
  comp_count: number;
  comp_names: PeerComp[];
  confidence: 'A' | 'B' | 'C';
  evidence_score: number;
  thesis: string;
  evidence: string[];
  flags: string[];
  risks: RiskFlag[];
  farm_archetype: string;
  farm_plan: FarmPlan;
  sensitivity: SensitivitySummary;
  model: RowModelBreakdown;
  farm_steps: string[];
}

export interface LiveComparableRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  mcap_tvl_ratio: number;
  winsorized_ratio: number;
  change_7d: number | null;
  symbol: string | null;
  listed_at: string | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  total_protocols_scanned: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  early_pool_total: number;
  early_excluded_count: number;
  live_total_size: number;
  live_size: number;
  top10_implied_usd: number;
  total_implied_usd: number;
  global_median_multiple: number;
  global_p25_multiple: number;
  global_p75_multiple: number;
  global_p90_multiple: number;
  backtest: BacktestSummary;
  empirical_multiples: EmpiricalCategoryStat[];
  launch_priors: LaunchPrior[];
  rows: RadarRow[];
  live: LiveComparableRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_EARLY_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const WRAPPED_STAKED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round1 = (n: number): number => Math.round(n * 10) / 10;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function quantile(values: number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

function addDaysUtc(isoDate: string, days: number): string {
  const baseMs = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(baseMs)) return isoDate;
  return new Date(baseMs + days * DAY_MS).toISOString().slice(0, 10);
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Watchlist-aligned eligibility for the below-floor early discovery pool. */
export function isEligibleEarly(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (p.category !== null && EXCLUDED_EARLY_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_STAKED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

export function priorForCategory(category: string | null): LaunchPrior {
  const key = category ?? 'Other';
  const found = LAUNCH_PRIOR_MAP.get(key);
  if (found) return found;
  return {
    category: key,
    likelihood: MODEL.default_launch_likelihood,
    tier: 'Moderate',
    rationale: 'Unclassified or niche category uses the neutral 50% prior.',
  };
}

/** Extract the qualifying $50M+ non-CEX non-versioned live comparables from the snapshot. */
export function liveComparables(snapshot: Snapshot, model: ModelConstants = MODEL): LiveComparableRow[] {
  return snapshot.protocols
    .filter(
      (p) =>
        p.mcap_usd !== null &&
        p.mcap_usd > 0 &&
        p.tvl_usd >= snapshot.floor_usd &&
        p.category !== 'CEX' &&
        !VERSIONED.test(p.name),
    )
    .map((p) => {
      const mcap = p.mcap_usd!;
      const raw = mcap / p.tvl_usd;
      return {
        slug: p.slug,
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvl_usd: p.tvl_usd,
        mcap_usd: mcap,
        mcap_tvl_ratio: round4(raw),
        winsorized_ratio: round4(clamp(raw, model.comp_ratio_floor, model.comp_ratio_cap)),
        change_7d: p.change_7d,
        symbol: p.symbol,
        listed_at: p.listed_at,
      };
    })
    .sort((a, b) => b.mcap_usd - a.mcap_usd || byCodeUnit(a.slug, b.slug));
}

interface CatMultEntry {
  comp_count: number;
  raw_median: number | null;
  raw_p25: number | null;
  raw_p75: number | null;
  shrunk_multiple: number;
  shrunk_p25: number;
  shrunk_p75: number;
}

/**
 * Empirical category multiples (median + p25/p75 bands) computed purely from live comparables.
 * Shrinks category medians toward the global median with weight n/(n+6), caps every category
 * multiple at the empirical 90th percentile of all winsorized comp ratios (preventing thin or
 * outlier categories from dominating rankings), and widens p25/p75 with global quartiles when n<3.
 */
export function buildEmpiricalMultiples(
  live: LiveComparableRow[],
  model: ModelConstants = MODEL,
): {
  globalMedian: number;
  globalP25: number;
  globalP75: number;
  globalP90: number;
  byCategory: Map<string, CatMultEntry>;
} {
  const ratios = live.map((p) => p.winsorized_ratio);
  const rawGlobalMed = ratios.length > 0 ? quantile(ratios, 0.5) : model.base_multiple;
  const rawGlobalP25 = ratios.length > 0 ? quantile(ratios, 0.25) : model.cat_multiple_floor;
  const rawGlobalP75 = ratios.length > 0 ? quantile(ratios, 0.75) : rawGlobalMed;
  const rawGlobalP90 = ratios.length > 0 ? quantile(ratios, 0.9) : model.comp_ratio_cap;

  const capP90 = Math.max(model.cat_multiple_floor, rawGlobalP90);
  const globalMedian = clamp(rawGlobalMed, model.cat_multiple_floor, capP90);
  const globalP25 = Math.min(globalMedian, clamp(rawGlobalP25, model.cat_multiple_floor, capP90));
  const globalP75 = Math.max(globalMedian, clamp(rawGlobalP75, model.cat_multiple_floor, capP90));

  const grouped = new Map<string, number[]>();
  for (const p of live) {
    const c = p.category ?? 'Other';
    const arr = grouped.get(c);
    if (arr) arr.push(p.winsorized_ratio);
    else grouped.set(c, [p.winsorized_ratio]);
  }

  const byCategory = new Map<string, CatMultEntry>();
  for (const [cat, vals] of grouped.entries()) {
    const n = vals.length;
    const rawMed = quantile(vals, 0.5);
    const rawP25 = quantile(vals, 0.25);
    const rawP75 = quantile(vals, 0.75);
    const w = n / (n + model.shrinkage_prior_n);

    const shrunkMed = clamp(w * rawMed + (1 - w) * globalMedian, model.cat_multiple_floor, capP90);
    // When n < 3, category quartiles collapse toward a point or narrow pair; widen toward global p25/p75.
    const baseP25 = n < 3 ? Math.min(rawP25, globalP25) : rawP25;
    const baseP75 = n < 3 ? Math.max(rawP75, globalP75) : rawP75;
    const shrunkP25 = Math.min(shrunkMed, clamp(w * baseP25 + (1 - w) * globalP25, model.cat_multiple_floor, capP90));
    const shrunkP75 = Math.max(shrunkMed, clamp(w * baseP75 + (1 - w) * globalP75, model.cat_multiple_floor, capP90));

    byCategory.set(cat, {
      comp_count: n,
      raw_median: round4(rawMed),
      raw_p25: round4(rawP25),
      raw_p75: round4(rawP75),
      shrunk_multiple: round4(shrunkMed),
      shrunk_p25: round4(shrunkP25),
      shrunk_p75: round4(shrunkP75),
    });
  }

  return {
    globalMedian: round4(globalMedian),
    globalP25: round4(globalP25),
    globalP75: round4(globalP75),
    globalP90: round4(capP90),
    byCategory,
  };
}

/**
 * Leave-one-out cross-validation over all live comparables.
 * Predicts each live comp's market cap purely from TVL * shrunk category multiple of the remaining
 * n-1 comps (same shrinkage n/(n+6), same p90 cap, same p25/p75 band widening; NO launch-likelihood
 * discount because every live comp already launched a token).
 */
export function runBacktest(live: LiveComparableRow[], model: ModelConstants = MODEL): BacktestSummary {
  const n = live.length;
  if (n < 2) {
    return {
      n,
      median_ape_pct: 0,
      within_2x_pct: 0,
      within_2x_count: 0,
      within_3x_pct: 0,
      within_3x_count: 0,
      range_coverage_pct: 0,
      range_coverage_count: 0,
      median_factor_error: 1,
      interpretation: 'Insufficient live comparables for leave-one-out validation.',
    };
  }

  const apes: number[] = [];
  const factors: number[] = [];
  let within2 = 0;
  let within3 = 0;
  let covered = 0;

  for (let i = 0; i < n; i++) {
    const target = live[i]!;
    const others = live.filter((_, j) => j !== i);
    const { globalMedian, globalP25, globalP75, byCategory } = buildEmpiricalMultiples(others, model);
    const cat = target.category ?? 'Other';
    const emp = byCategory.get(cat);
    const medMult = emp ? emp.shrunk_multiple : globalMedian;
    const loMult = emp ? emp.shrunk_p25 : globalP25;
    const hiMult = emp ? emp.shrunk_p75 : globalP75;

    const pred = target.tvl_usd * medMult;
    const lo = target.tvl_usd * loMult;
    const hi = target.tvl_usd * hiMult;
    const actual = target.mcap_usd;

    const ape = (Math.abs(pred - actual) / actual) * 100;
    const ratio = pred / actual;
    apes.push(ape);
    factors.push(Math.max(ratio, 1 / ratio));
    if (ratio >= 0.5 && ratio <= 2.0) within2++;
    if (ratio >= 1 / 3 && ratio <= 3.0) within3++;
    if (actual >= lo && actual <= hi) covered++;
  }

  const medApe = round1(quantile(apes, 0.5));
  const w2Pct = round1((within2 / n) * 100);
  const w3Pct = round1((within3 / n) * 100);
  const covPct = round1((covered / n) * 100);
  const medFactor = round1(quantile(factors, 0.5));

  return {
    n,
    median_ape_pct: medApe,
    within_2x_pct: w2Pct,
    within_2x_count: within2,
    within_3x_pct: w3Pct,
    within_3x_count: within3,
    range_coverage_pct: covPct,
    range_coverage_count: covered,
    median_factor_error: medFactor,
    interpretation:
      `Leave-one-out across ${n} live comps yields ${medApe}% median APE (${medFactor}x median factor error), ` +
      `${w2Pct}% within 2x, ${w3Pct}% within 3x, and ${covPct}% actual mcap inside the p25-p75 range. ` +
      `Because real MCap/TVL spans orders of magnitude across protocols, treat outputs as an order-of-magnitude ` +
      `ranking and range-sizing screen rather than a point-precision valuation forecast.`,
  };
}

export function growthMultiplier(change7d: number | null, model: ModelConstants = MODEL): { clamped: number; mult: number } {
  if (change7d === null || !Number.isFinite(change7d)) return { clamped: 0, mult: 1.0 };
  const clamped = clamp(change7d, model.growth_floor, model.growth_cap);
  const mult = 1 + model.growth_weight * Math.tanh(clamped / model.growth_scale);
  return { clamped: round4(clamped), mult };
}

export function maturityMultiplier(age: number | null, model: ModelConstants = MODEL): number {
  if (age === null) return model.maturity_unknown;
  if (age < model.maturity_peak_start_days) {
    const frac = Math.max(0, age) / model.maturity_peak_start_days;
    return model.maturity_young_floor + frac * (model.maturity_peak - model.maturity_young_floor);
  }
  if (age <= model.maturity_peak_end_days) return model.maturity_peak;
  const past = age - model.maturity_peak_end_days;
  const decay = (past / model.maturity_decay_span_days) * (model.maturity_peak - model.maturity_old_floor);
  return Math.max(model.maturity_old_floor, model.maturity_peak - decay);
}

export function breadthMultiplier(chains: string[], model: ModelConstants = MODEL): number {
  const count = Math.max(1, chains.length);
  return Math.min(model.breadth_cap, 1 + model.breadth_step * Math.log2(count));
}

function fmtUsdCompact(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

function fmtAgeCompact(days: number | null): string {
  if (days === null) return 'unknown age';
  if (days >= 730) return `${(days / 365).toFixed(1)}y`;
  if (days >= 60) return `${Math.round(days / 30.4)}m`;
  return `${days}d`;
}

/**
 * Evidence score (0..100) and confidence grade (A / B / C).
 * Heavy weight on live comparable count n, with hard grade caps by comp count:
 *   n = 0     => Grade C maximum (evidence_score capped at 64)
 *   n = 1..3  => Grade B maximum
 *   n >= 4    => Grade A eligible (requires score >= 82)
 */
function computeEvidence(
  p: SnapshotProtocol,
  floorUsd: number,
  compCount: number,
  age: number | null,
): { score: number; grade: 'A' | 'B' | 'C' } {
  let score = 0;
  // Comp count (42 pts max) — heavy weight; n=0 caps at C (<=64), n=1..3 caps at B, n>=4 allows A.
  score += compCount >= 4 ? 42 : compCount === 3 ? 22 : compCount === 2 ? 14 : compCount === 1 ? 7 : 0;
  // TVL size (22 pts max)
  score += p.tvl_usd >= floorUsd ? 22 : p.tvl_usd >= 20_000_000 ? 15 : p.tvl_usd >= 10_000_000 ? 10 : 5;
  // Age known & maturity window (14 pts max)
  score += age === null ? 0 : age >= 180 && age <= 730 ? 14 : 10;
  // 7d TVL change present (12 pts max)
  score += p.change_7d !== null ? 12 : 0;
  // Chain breadth (10 pts max)
  score += p.chains.length >= 4 ? 10 : p.chains.length >= 2 ? 7 : p.chains.length === 1 ? 4 : 0;

  if (compCount === 0) {
    return { score: Math.min(score, 64), grade: 'C' };
  }
  const grade: 'A' | 'B' | 'C' = compCount >= 4 && score >= 82 ? 'A' : score >= 50 ? 'B' : 'C';
  return { score, grade };
}

/** Build structured data-derived risk flags for a protocol. */
function buildRisks(
  p: SnapshotProtocol,
  compCount: number,
  age: number | null,
  launchLikelihood: number,
): RiskFlag[] {
  const risks: RiskFlag[] = [];
  if (p.tvl_usd >= 250_000_000 && launchLikelihood <= 0.35) {
    risks.push({
      code: 'huge_tvl_low_prior',
      label: 'Large TVL / Low Prior',
      severity: 'high',
      detail: `${fmtUsdCompact(p.tvl_usd)} TVL sits in a ${Math.round(launchLikelihood * 100)}% launch-prior category; large TVL inflates raw scale even if no token ever launches.`,
    });
  }
  if (p.change_7d !== null && p.change_7d <= -20) {
    risks.push({
      code: 'tvl_drawdown_20',
      label: 'TVL -20%+ (7d)',
      severity: 'high',
      detail: `TVL fell ${p.change_7d.toFixed(1)}% in 7 days; verify capital outflows and protocol health before deploying.`,
    });
  }
  if (compCount < 3) {
    risks.push({
      code: 'thin_comps',
      label: `Thin Comps (n=${compCount})`,
      severity: compCount === 0 ? 'high' : 'med',
      detail:
        compCount === 0
          ? `Zero $50M+ live comparables in ${p.category ?? 'Other'}; multiple falls back to global median with widened p25-p75 range.`
          : `Only n=${compCount} $50M+ live comparable${compCount === 1 ? '' : 's'} in ${p.category ?? 'Other'}; heavily shrunk (n/(n+6)) and range widened with global quartiles.`,
    });
  }
  if (launchLikelihood <= 0.35) {
    risks.push({
      code: 'low_launch_prior',
      label: `Low Prior (${Math.round(launchLikelihood * 100)}%)`,
      severity: 'med',
      detail: `${p.category ?? 'Other'} carries a ${Math.round(launchLikelihood * 100)}% business-model launch prior; protocol may remain fee-only.`,
    });
  }
  if (age === null) {
    risks.push({
      code: 'missing_age',
      label: 'Missing listed_at',
      severity: 'med',
      detail: 'DefiLlama reports no listing date; maturity multiplier defaults to 0.90x.',
    });
  } else if (age < 180) {
    risks.push({
      code: 'young_protocol',
      label: `Young (${age}d)`,
      severity: 'med',
      detail: `Tracked for only ${age} days (<180d); smart-contract battle-testing is limited and TGE window is early.`,
    });
  }
  if (p.chains.length <= 1) {
    risks.push({
      code: 'single_chain',
      label: 'Single Chain',
      severity: 'med',
      detail: `TVL is concentrated on ${p.chains[0] ?? 'one unspecified chain'}, increasing single-ecosystem liquidity and bridge dependency.`,
    });
  }
  if (p.change_7d === null) {
    risks.push({
      code: 'missing_growth',
      label: 'Missing 7d Δ',
      severity: 'med',
      detail: 'Snapshot has no 7d TVL change figure; growth factor held neutral at 1.00x.',
    });
  }
  return risks;
}

/** Build 3-5 concise, protocol-specific data-derived evidence bullets (and a tight summary thesis). */
function buildEvidenceAndThesis(
  p: SnapshotProtocol,
  watchlist: boolean,
  floorUsd: number,
  breakdown: RowModelBreakdown,
  valueLow: number,
  valueBase: number,
  valueHigh: number,
  conditionalUsd: number,
  peers: PeerComp[],
  globalMedian: number,
): { evidence: string[]; thesis: string } {
  const cat = p.category ?? 'Other';
  const lpPct = Math.round(breakdown.launch_likelihood * 100);
  const floorRatio = p.tvl_usd / floorUsd;
  const tvlScale = watchlist
    ? `${fmtUsdCompact(p.tvl_usd)} TVL (${floorRatio.toFixed(1)}x the ${fmtUsdCompact(floorUsd)} watchlist floor)`
    : `${fmtUsdCompact(p.tvl_usd)} TVL (${Math.round(floorRatio * 100)}% of the ${fmtUsdCompact(floorUsd)} floor, early pool)`;

  const bullet1 = `${tvlScale} implies ${fmtUsdCompact(valueBase)} base (${fmtUsdCompact(valueLow)}–${fmtUsdCompact(valueHigh)} p25–p75 range; ${fmtUsdCompact(conditionalUsd)} if a token launches).`;

  let bullet2: string;
  if (breakdown.category_comp_count > 0 && peers.length > 0) {
    const nearest = peers[0]!;
    bullet2 = `${cat} shrunk multiple ${breakdown.category_multiple.toFixed(3)}x from n=${breakdown.category_comp_count} live comp${breakdown.category_comp_count === 1 ? '' : 's'} (raw med ${breakdown.category_raw_median?.toFixed(3)}x, global ${globalMedian.toFixed(3)}x); nearest TVL peer ${nearest.name} trades at ${nearest.mcap_tvl_ratio.toFixed(3)}x.`;
  } else {
    bullet2 = `No $50M+ live comps in ${cat} (n=0); uses global empirical median ${globalMedian.toFixed(3)}x with full global p25–p75 uncertainty band.`;
  }

  let bullet3: string;
  if (p.change_7d === null) {
    bullet3 = `7d TVL momentum unreported (1.00x neutral); launch prior ${lpPct}% reflects ${cat} token-issuance precedent.`;
  } else if (p.change_7d >= 10) {
    bullet3 = `Strong +${p.change_7d.toFixed(1)}% 7d TVL inflow lifts growth factor to ${breakdown.growth_multiplier.toFixed(2)}x alongside ${lpPct}% ${cat} launch prior.`;
  } else if (p.change_7d >= 2) {
    bullet3 = `Positive +${p.change_7d.toFixed(1)}% 7d TVL inflow nudges growth factor to ${breakdown.growth_multiplier.toFixed(2)}x with ${lpPct}% ${cat} launch prior.`;
  } else if (p.change_7d > -2) {
    bullet3 = `Flat ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% 7d TVL keeps growth near neutral (${breakdown.growth_multiplier.toFixed(2)}x) with ${lpPct}% ${cat} launch prior.`;
  } else if (p.change_7d > -10) {
    bullet3 = `Modest ${p.change_7d.toFixed(1)}% 7d TVL pullback trims growth factor to ${breakdown.growth_multiplier.toFixed(2)}x with ${lpPct}% ${cat} launch prior.`;
  } else {
    bullet3 = `Sharp ${p.change_7d.toFixed(1)}% 7d TVL contraction cuts growth factor to ${breakdown.growth_multiplier.toFixed(2)}x alongside ${lpPct}% ${cat} launch prior.`;
  }

  let bullet4: string;
  const chCount = p.chains.length;
  const chDesc = chCount >= 4
    ? `deployed across ${chCount} chains (${p.chains.slice(0, 3).join(', ')} +${chCount - 3}, ${breakdown.breadth_multiplier.toFixed(2)}x breadth)`
    : chCount > 1
      ? `active on ${p.chains.join(' & ')} (${breakdown.breadth_multiplier.toFixed(2)}x breadth)`
      : `concentrated on ${p.chains[0] ?? 'one chain'} (1.00x breadth)`;

  if (breakdown.age_days === null) {
    bullet4 = `Listing date unreported (0.90x maturity discount) and ${chDesc}.`;
  } else if (breakdown.age_days >= 180 && breakdown.age_days <= 730) {
    bullet4 = `Tracked ${fmtAgeCompact(breakdown.age_days)} (in 6–24m peak TGE window, 1.10x maturity) and ${chDesc}.`;
  } else if (breakdown.age_days < 180) {
    bullet4 = `Early-stage ${breakdown.age_days}d history (${breakdown.maturity_multiplier.toFixed(2)}x maturity ramp) and ${chDesc}.`;
  } else {
    bullet4 = `Mature ${fmtAgeCompact(breakdown.age_days)} pre-token tenure (${breakdown.maturity_multiplier.toFixed(2)}x decay) and ${chDesc}.`;
  }

  const evidence = [bullet1, bullet2, bullet3, bullet4];

  // Tight one-line headline derived directly from the strongest protocol drivers (not templated filler)
  const headlineParts: string[] = [
    `${fmtUsdCompact(p.tvl_usd)} TVL`,
    `${breakdown.category_multiple.toFixed(3)}x (n=${breakdown.category_comp_count})`,
    `${lpPct}% prior`,
  ];
  if (p.change_7d !== null && Math.abs(p.change_7d) >= 5) {
    headlineParts.push(`${p.change_7d > 0 ? '+' : ''}${p.change_7d.toFixed(1)}% 7d`);
  }
  if (breakdown.age_days === null) headlineParts.push('age n/a');
  else if (breakdown.age_days < 180) headlineParts.push(`${breakdown.age_days}d young`);
  else if (breakdown.age_days <= 730) headlineParts.push(`${fmtAgeCompact(breakdown.age_days)} peak`);
  else headlineParts.push(`${fmtAgeCompact(breakdown.age_days)} mature`);
  if (chCount >= 4) headlineParts.push(`${chCount} chains`);

  const thesis = `${headlineParts.join(' · ')} → ${fmtUsdCompact(valueBase)} (${fmtUsdCompact(valueLow)}–${fmtUsdCompact(valueHigh)}).`;
  return { evidence, thesis };
}

// ---------------------------------------------------------------- Archetype Farm Plan Engine

type ArchetypeKey = 'dex' | 'lending' | 'restaking' | 'derivatives' | 'chain' | 'curator' | 'rwa_other';

function classifyArchetype(category: string | null): { key: ArchetypeKey; label: string } {
  const c = (category ?? '').toLowerCase();
  if (c === 'dexs' || c.includes('liquidity manager')) {
    return { key: 'dex', label: 'DEX & Spot LP' };
  }
  if (c.includes('lending') || c.includes('cdp') || c.includes('dual-token stablecoin')) {
    return { key: 'lending', label: 'Lending & Money Market' };
  }
  if (
    c.includes('restak') ||
    c.includes('collateral market') ||
    c.includes('yield') ||
    c.includes('farm') ||
    c.includes('basis') ||
    c.includes('governance incentives') ||
    c.includes('staking')
  ) {
    return { key: 'restaking', label: 'Restaking & Yield' };
  }
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('prediction')) {
    return { key: 'derivatives', label: 'Derivatives & Perps' };
  }
  if (c === 'chain') {
    return { key: 'chain', label: 'Chain & L2 Network' };
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('index')) {
    return { key: 'curator', label: 'Curator & Vault' };
  }
  return { key: 'rwa_other', label: 'RWA, Payments & Other' };
}

export function stepText(step: FarmStep): string {
  let s = `${step.action} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Verify position and points on the official protocol app.`;
  return s;
}

function primaryChainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its primary chain';
}

function isHighGasChain(chain: string): boolean {
  return chain === 'Ethereum' || chain === 'Bitcoin';
}

function recommendedCapitalFor(tvlUsd: number): number {
  if (tvlUsd >= 1_000_000_000) return 500;
  if (tvlUsd >= 250_000_000) return 300;
  if (tvlUsd >= 50_000_000) return 200;
  if (tvlUsd >= 15_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 75;
  if (age <= 730) return 50;
  return 35;
}

export function buildFarmPlan(
  p: SnapshotProtocol,
  asOf: string,
  age: number | null,
  launchLikelihood: number,
  risks: RiskFlag[],
): FarmPlan {
  const { key, label } = classifyArchetype(p.category);
  const n = p.name;
  const chain = primaryChainOf(p);
  const secondaryChain = p.chains.length > 1 ? p.chains[1]! : null;
  const highGas = isHighGasChain(chain);
  const setupGas = highGas ? '$15-$25' : '$1-$4';
  const weeklyGas = highGas ? '$6-$12/wk' : '$0.50-$2/wk';
  const capital = recommendedCapitalFor(p.tvl_usd);
  const holdDays = holdDaysFor(age);
  const reviewByDate = addDaysUtc(asOf, holdDays);
  const lpPct = Math.round(launchLikelihood * 100);
  const multiNote = secondaryChain
    ? ` Keep ~80% on ${chain} and log one small qualifying action on ${secondaryChain} if points track multi-chain TVL.`
    : '';
  const dataCaveats = risks
    .filter((r) => r.code === 'tvl_drawdown_20' || r.code === 'huge_tvl_low_prior' || r.code === 'young_protocol')
    .map((r) => r.label);
  const caveatLine = dataCaveats.length > 0 ? ` Active flags: ${dataCaveats.join(', ')}.` : '';

  const sybilHygiene = `Fund one dedicated ${chain} wallet directly from a primary CEX or aged wallet (never fan out identical transfers across sibling addresses), vary interaction days/sizes, and keep a native gas reserve.`;

  const exitTriggers = [
    `TVL drops >30% over 7-14d from current ${fmtUsdCompact(p.tvl_usd)} baseline (capital flight or incentive expiry).`,
    `No confirmed points season, token docs, or ecosystem campaign by ${reviewByDate} (+${holdDays}d from ${asOf}).`,
    `Any contract pause, oracle incident, stable/receipt depeg >1.5%, or credible exploit disclosure.`,
  ];

  let capitalTiers: FarmCapitalTier[];
  let estWeeklyTime: string;
  let steps: FarmStep[];

  if (key === 'dex') {
    estWeeklyTime = '15-20 min/wk';
    capitalTiers = [
      { tier_usd: 100, label: '$100', buys: `Spot swap volume across 3+ pairs on ${chain} + narrow-fee probe (skip tiny mainnet LP if gas >3%).` },
      { tier_usd: 500, label: '$500', buys: `50/50 flagship major-pair LP position plus steady weekly organic swaps to qualify for both LP and trader tiers.` },
      { tier_usd: 2000, label: '$2,000', buys: `Split across 2 deep blue-chip LP pools + regular routing swaps to capture top-quartile LP duration & volume points.` },
    ];
    steps = [
      {
        phase: 'Wallet & Gas Prep',
        action: `Fund a clean dedicated wallet on ${chain} with $${capital} split 50/50 in major pool assets plus native gas for ${n}.`,
        cost: `${setupGas} gas + <$2 funding fee`,
        time: '10 min setup',
      },
      {
        phase: 'Initial Organic Swaps',
        action: `Execute 2-3 real spot swaps ($25-$60 each) across deep major pairs on ${n} (${chain}) before LPing so the wallet records active trader history.`,
        cost: `$1-$3 swap fees + ${setupGas} gas`,
        time: '10 min',
      },
      {
        phase: 'Flagship LP Deployment',
        action: `Provide $${capital} into ${n}'s deepest audited major-pair LP pool on ${chain} (wide range if CLMM to limit rebalancing churn).${multiNote}`,
        cost: `$${capital} deployed + ${setupGas} entry gas`,
        time: '15 min',
      },
      {
        phase: 'Weekly Swap & Fee Cadence',
        action: `Run 1-2 varied spot swaps ($25-$75) and harvest or compound LP fees on ${n} on irregular weekdays to accumulate active-week streaks.`,
        cost: `${weeklyGas} gas + 0.05-0.30% swap fee`,
        time: '15 min/week',
      },
      {
        phase: 'Epoch Hold & Points Check',
        action: `Hold LP depth for ${holdDays} days (through ${reviewByDate}), checking LP share rank and any fee-tier or points dashboard weekly.`,
        cost: `$${capital} capital tied up + impermanent loss risk`,
        time: `${holdDays}d window`,
      },
      {
        phase: 'LP Risk & Exit Audit',
        action: `Monitor pool TVL, range utilization, and contract alerts on ${n}; exit and revoke router approvals if TVL falls >30% or IL exceeds fee yield.${caveatLine}`,
        cost: `${highGas ? '$4-$8' : '<$1'} exit & revoke gas`,
        time: '5 min/week',
      },
    ];
  } else if (key === 'lending') {
    estWeeklyTime = '10-15 min/wk';
    capitalTiers = [
      { tier_usd: 100, label: '$100', buys: `Simple blue-chip collateral supply (skip leveraged borrow loops where gas eats net APY).` },
      { tier_usd: 500, label: '$500', buys: `Supply blue-chip collateral + single conservative 30-35% LTV borrow in a correlated asset (HF > 2.2) to earn both sides.` },
      { tier_usd: 2000, label: '$2,000', buys: `Diversified supply across 2 isolated markets + low-LTV correlated borrow loop with automated health-factor alerts.` },
    ];
    steps = [
      {
        phase: 'Wallet & Collateral Prep',
        action: `Stage $${capital} of USDC or blue-chip collateral plus gas on ${chain} in a dedicated farming wallet for ${n}.`,
        cost: `${setupGas} gas buffer`,
        time: '10 min setup',
      },
      {
        phase: 'Core Collateral Supply',
        action: `Supply $${capital} into ${n}'s highest-liquidity audited money market or CDP vault on ${chain} and confirm receipt tokens stay in-wallet.${multiNote}`,
        cost: `$${capital} principal + ${setupGas} gas`,
        time: '10 min',
      },
      {
        phase: 'Conservative Borrow Loop',
        action: `Borrow ~30-35% LTV in a correlated asset on ${n} only if borrow incentives exist and net borrow APR is tolerable; keep health factor strictly above 2.0 (avoid aggressive looping).`,
        cost: `Net borrow spread (est. 1-4% APR) + ${setupGas} gas`,
        time: '10 min',
      },
      {
        phase: 'Weekly Health & Rebalance',
        action: `Check utilization rate, liquidation buffer, and accrued points on ${n} weekly; repay or add $10-$25 on irregular days to keep borrower activity fresh.`,
        cost: `${weeklyGas} gas`,
        time: '10 min/week',
      },
      {
        phase: 'Duration Window',
        action: `Maintain uninterrupted collateral balance for ${holdDays} days (review ${reviewByDate}) since lending points overwhelmingly weight time-weighted TVL.`,
        cost: `$${capital} tied up (~4-7% opportunity cost)`,
        time: `${holdDays}d window`,
      },
      {
        phase: 'Oracle & Bad-Debt Check',
        action: `Audit collateral caps, oracle feed type, and withdrawal liquidity on ${n}; unwind immediately if utilization pins >95% or TVL drops >30%.${caveatLine}`,
        cost: `${highGas ? '$5-$10' : '<$1'} unwind & revoke gas`,
        time: '5 min/week',
      },
    ];
  } else if (key === 'restaking') {
    estWeeklyTime = '10 min/wk';
    capitalTiers = [
      { tier_usd: 100, label: '$100', buys: `Single flagship vault/staking deposit on ${chain} to lock in early depositor timestamp.` },
      { tier_usd: 500, label: '$500', buys: `Core deposit in primary restaking/yield vault + delegation to an active operator for stacked base yield & points.` },
      { tier_usd: 2000, label: '$2,000', buys: `Split across 2 non-overlapping vaults/operators to stack ecosystem partner multipliers while capping single-strategy risk.` },
    ];
    steps = [
      {
        phase: 'Wallet & Base Asset Prep',
        action: `Fund a dedicated ${chain} wallet with $${capital} of the required staking/yield asset (ETH, LST, or USDC) plus gas for ${n}.`,
        cost: `${setupGas} gas buffer`,
        time: '10 min setup',
      },
      {
        phase: 'Vault / Operator Deposit',
        action: `Deposit $${capital} into ${n}'s flagship audited restaking, basis, or yield vault on ${chain} and delegate to an active operator if required.${multiNote}`,
        cost: `$${capital} principal + ${setupGas} gas`,
        time: '15 min',
      },
      {
        phase: 'Multiplier & Lockup Check',
        action: `Verify receipt shares accrue points on ${n}'s dashboard; skip fixed-term lockups >60d unless the point multiplier clearly offsets illiquidity.`,
        cost: '$0 verification',
        time: '10 min',
      },
      {
        phase: 'Bi-Weekly Accrual Review',
        action: `Check operator uptime, yield carry/funding rate, and epoch point updates on ${n} weekly; claim or add a small top-up every 2 weeks rather than churning deposits.`,
        cost: `${weeklyGas} when claiming/topping up`,
        time: '10 min/week',
      },
      {
        phase: 'Multi-Epoch Hold',
        action: `Hold receipt shares undisturbed in the same wallet for ${holdDays} days (review ${reviewByDate}) to span multiple snapshot epochs.`,
        cost: `$${capital} capital tied up`,
        time: `${holdDays}d window`,
      },
      {
        phase: 'Slashing & Unbond Exit Rule',
        action: `Track withdrawal queue length (often 7-14d unbonding) and secondary-market receipt peg on ${n}; initiate exit if TVL falls >30% or peg breaks >1.5%.${caveatLine}`,
        cost: `${highGas ? '$6-$12' : '<$1'} unstake & revoke gas`,
        time: '5 min/week',
      },
    ];
  } else if (key === 'derivatives') {
    estWeeklyTime = '20-30 min/wk';
    capitalTiers = [
      { tier_usd: 100, label: '$100', buys: `Small cross-margin account for 1-2x weekly maker limit trades ($50-$150 notional) to hit active-week thresholds.` },
      { tier_usd: 500, label: '$500', buys: `Sustained low-leverage OI + maker limit volume across 2-3 major pairs (or 5+ liquid prediction markets) to enter mid volume tiers.` },
      { tier_usd: 2000, label: '$2,000', buys: `Delta-neutral or hedged pair margin plus vault/liquidity-backstop share (if offered) to stack volume and OI points together.` },
    ];
    steps = [
      {
        phase: 'Margin Account Setup',
        action: `Deposit $${capital} USDC as cross-margin on ${n} (${chain}) from a dedicated wallet and review maker/taker fee schedule and liquidation rules.`,
        cost: `${setupGas} deposit gas`,
        time: '10 min setup',
      },
      {
        phase: 'Disciplined First Trades',
        action: `Place 2-3 small maker limit orders ($40-$120 notional at <=2x leverage on majors, or hedged limit orders on liquid markets) on ${n} to register organic volume without reckless leverage.`,
        cost: `$1-$4 trading fees & spread`,
        time: '15 min',
      },
      {
        phase: 'Controlled Open Interest',
        action: `Hold a modest 1-2x hedged or delta-neutral position (or balanced limit exposure) on ${n} so you accrue OI hours without liquidation risk from sharp wicks.${multiNote}`,
        cost: `Funding carry (~$1-$5/wk depending on skew)`,
        time: '10 min',
      },
      {
        phase: 'Weekly Volume Tier Cadence',
        action: `Open and close 2-3 real maker limit trades on ${n} each week across distinct weekdays to maintain active-trader streaks and climb fee/volume tiers.`,
        cost: `$2-$6/wk fees + ${weeklyGas}`,
        time: '20 min/week',
      },
      {
        phase: 'Leaderboard & Epoch Audit',
        action: `Verify volume, OI, and fee-rebate points on ${n}'s leaderboard weekly through ${reviewByDate} (${holdDays}d); stop if net trading fees exceed expected airdrop EV.`,
        cost: `$${capital} margin balance`,
        time: `${holdDays}d window`,
      },
      {
        phase: 'Liquidation & ADL Safeguard',
        action: `Keep leverage capped at <=2x, avoid thin illiquid perps/markets, and withdraw excess margin if TVL drops >30% or insurance-fund/oracle issues surface.${caveatLine}`,
        cost: `${setupGas} withdrawal gas`,
        time: '5 min/week',
      },
    ];
  } else if (key === 'chain') {
    estWeeklyTime = '20 min/wk';
    capitalTiers = [
      { tier_usd: 100, label: '$100', buys: `Canonical bridge deposit + 3-4 native dApp interactions (swap, domain/NFT/lend) to build baseline onchain history.` },
      { tier_usd: 500, label: '$500', buys: `Meaningful bridged liquidity parked in 2 native DeFi apps + weekly multi-contract activity across 8+ distinct contracts.` },
      { tier_usd: 2000, label: '$2,000', buys: `Top-decile bridged TVL held across native DEX/lending apps + sustained multi-month transaction cadence & governance participation.` },
    ];
    steps = [
      {
        phase: 'Official Bridge Onboarding',
        action: `Bridge $${capital} USDC plus native gas onto ${n} (${chain}) via the canonical or primary ecosystem bridge from an aged wallet (avoid circular ping-pong bridging).`,
        cost: `${setupGas} L1/bridge gas + $1-$4 bridge fee`,
        time: '15 min setup',
      },
      {
        phase: 'Native Ecosystem Core Usage',
        action: `Interact with 3 distinct audited native apps on ${n} (one spot swap, one lending supply, one native app action) so your wallet builds real contract diversity.`,
        cost: `$1-$3 native gas + swap spread`,
        time: '20 min',
      },
      {
        phase: 'Sticky Onchain Balance',
        action: `Leave a portion of bridged liquidity resting in a liquid native protocol on ${n} rather than bridging out same-day, since chain airdrops heavily filter mercenary TVL.`,
        cost: `$${capital} bridged capital`,
        time: '5 min',
      },
      {
        phase: 'Weekly Active-Week Streak',
        action: `Send 2-3 varied transactions across distinct native contracts on ${n} on irregular weekdays each week to build active-week and active-month streaks.`,
        cost: `$0.50-$2/wk native gas`,
        time: '15 min/week',
      },
      {
        phase: 'Campaign & Testnet/Quest Check',
        action: `Check ${n}'s official ecosystem portal weekly through ${reviewByDate} (${holdDays}d) for verified points quests, badges, or governance votes.`,
        cost: '$0-$3 optional mint/claim gas',
        time: `${holdDays}d window`,
      },
      {
        phase: 'Sequencer & Bridge Risk Rule',
        action: `Cap exposure to planned farm size only; unwind back to mainnet if ecosystem TVL drops >30%, sequencer halts repeat, or bridge security concerns arise.${caveatLine}`,
        cost: `${setupGas} exit bridge gas`,
        time: '5 min/week',
      },
    ];
  } else if (key === 'curator') {
    estWeeklyTime = '10 min/wk';
    capitalTiers = [
      { tier_usd: 100, label: '$100', buys: `Single curated USDC vault deposit to capture base lending yield + any host-protocol incentives.` },
      { tier_usd: 500, label: '$500', buys: `Core deposit in flagship curated vault (prioritize vaults earning base APY + partner points since standalone token odds are ${lpPct}%).` },
      { tier_usd: 2000, label: '$2,000', buys: `Split across 2 curated vaults on distinct underlying markets/chains to harvest real organic yield while keeping optionality.` },
    ];
    steps = [
      {
        phase: 'Wallet & Yield-First Filter',
        action: `Before funding ${n} on ${chain}, verify the vault's net base APY covers gas on its own — ${p.category ?? 'Curator'} carries a ${lpPct}% launch prior and may never issue a standalone token.`,
        cost: '$0 pre-deposit check',
        time: '10 min research',
      },
      {
        phase: 'Flagship Curated Vault Deposit',
        action: `Deposit $${capital} USDC or ETH into ${n}'s highest-TVL audited vault on ${chain}, keeping the ERC-4626 receipt shares in the same wallet.${multiNote}`,
        cost: `$${capital} principal + ${setupGas} gas`,
        time: '10 min',
      },
      {
        phase: 'Partner Points Stacking',
        action: `Verify whether the ${n} vault simultaneously earns underlying lending-market or ecosystem points so farming EV does not depend solely on a ${n} token.`,
        cost: '$0 dashboard check',
        time: '5 min',
      },
      {
        phase: 'Weekly Allocation & Cap Audit',
        action: `Review curated collateral whitelist, market utilization, and curator performance fees on ${n} weekly; avoid churning deposits unnecessarily.`,
        cost: '$0 monitoring (gas only on rebalance)',
        time: '10 min/week',
      },
      {
        phase: 'Passive Carry Hold',
        action: `Hold the vault shares through ${reviewByDate} (${holdDays}d) only while net base yield remains competitive versus direct blue-chip lending.`,
        cost: `$${capital} capital deployed (earns base APY)`,
        time: `${holdDays}d window`,
      },
      {
        phase: 'Bad-Debt & Dilution Exit Rule',
        action: `Exit immediately if ${n} adds illiquid/unproven collateral, underlying market utilization stays >95%, or vault TVL drops >30%.${caveatLine}`,
        cost: `${highGas ? '$5-$10' : '<$1'} redeem & revoke gas`,
        time: '5 min/week',
      },
    ];
  } else {
    estWeeklyTime = '5-10 min/wk';
    capitalTiers = [
      { tier_usd: 100, label: '$100', buys: `Minimal organic usage test (hold receipt or execute 2-3 genuine transactions) — low capital risk given ${lpPct}% launch prior.` },
      { tier_usd: 500, label: '$500', buys: `Yield-bearing RWA/product hold where underlying Treasury or service utility justifies capital even with zero airdrop.` },
      { tier_usd: 2000, label: '$2,000', buys: `Only allocate $2K if organic yield/utility stands on its own (never oversize purely for airdrop speculation in a ${lpPct}% prior category).` },
    ];
    steps = [
      {
        phase: 'Utility & Eligibility Gate',
        action: `Confirm jurisdiction, KYC/allowlist rules, and standalone base yield on ${n} (${chain}) first — ${p.category ?? 'this category'} has a ${lpPct}% launch prior and often remains fee-only.`,
        cost: '$0 pre-check',
        time: '10 min research',
      },
      {
        phase: 'Core Product Usage',
        action: `Deploy $${capital} into ${n}'s primary audited product on ${chain} (acquire/hold the yield-bearing receipt or complete genuine organic usage rather than circular wash activity).${multiNote}`,
        cost: `$${capital} principal + ${setupGas} gas/mint fee`,
        time: '15 min',
      },
      {
        phase: 'Onchain Custody Hygiene',
        action: `Keep receipt assets or product activity linked to one clean non-custodial wallet on ${chain} so any retroactive snapshot captures holding duration.`,
        cost: '$0 custody',
        time: '5 min',
      },
      {
        phase: 'Weekly NAV & Liquidity Check',
        action: `Verify reserve attestations, NAV accrual, secondary exit liquidity, and any announced partner incentives on ${n} once per week without pointless fee churn.`,
        cost: '$0 monitoring',
        time: '5-10 min/week',
      },
      {
        phase: 'Opportunity-Cost Hold',
        action: `Maintain exposure through ${reviewByDate} (${holdDays}d) strictly while organic yield or product utility justifies holding; do not pay negative EV fees chasing an unlikely token.`,
        cost: `$${capital} deployed capital`,
        time: `${holdDays}d window`,
      },
      {
        phase: 'Issuer & Redemption Risk Rule',
        action: `Monitor issuer custody disclosures, redemption queues, and TVL flow on ${n}; exit if TVL drops >30%, redemption windows stall, or peg/NAV deviates.${caveatLine}`,
        cost: `${setupGas} redemption gas/fee`,
        time: '5 min/week',
      },
    ];
  }

  return {
    archetype: label,
    recommended_capital_usd: capital,
    capital_tiers: capitalTiers,
    est_weekly_time: estWeeklyTime,
    hold_days: holdDays,
    review_by_date: reviewByDate,
    exit_triggers: exitTriggers,
    sybil_hygiene: sybilHygiene,
    steps,
  };
}

// ---------------------------------------------------------------- Board Builder

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

export function buildBoard(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
): {
  board: BoardRow[];
  live: LiveComparableRow[];
  globalMedian: number;
  globalP25: number;
  globalP75: number;
  globalP90: number;
  earlyPoolTotal: number;
  earlyExcludedCount: number;
  backtest: BacktestSummary;
  empirical: EmpiricalCategoryStat[];
} {
  const index = bySlug(snapshot.protocols);
  const wlSet = new Set(snapshot.watchlist);
  const live = liveComparables(snapshot, model);
  const { globalMedian, globalP25, globalP75, globalP90, byCategory } = buildEmpiricalMultiples(live, model);
  const backtest = runBacktest(live, model);

  // Group live comps by category for nearest-TVL peer lookup
  const liveByCat = new Map<string, LiveComparableRow[]>();
  for (const l of live) {
    const c = l.category ?? 'Other';
    const arr = liveByCat.get(c);
    if (arr) arr.push(l);
    else liveByCat.set(c, [l]);
  }

  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }

  const allEarlyPreToken = snapshot.protocols.filter((p) => !chosen.has(p.slug) && isPreToken(p) && p.tvl_usd < snapshot.floor_usd);
  const eligibleEarlyAll = allEarlyPreToken.filter(isEligibleEarly);
  const earlyExcludedCount = allEarlyPreToken.length - eligibleEarlyAll.length;
  const early = eligibleEarlyAll
    .sort((a, b) => b.tvl_usd - a.tvl_usd || byCodeUnit(a.slug, b.slug))
    .slice(0, EARLY_ROWS);

  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const catKey = p.category ?? 'Other';
    const emp = byCategory.get(catKey);
    const catMult = emp ? emp.shrunk_multiple : globalMedian;
    const multP25 = emp ? emp.shrunk_p25 : globalP25;
    const multP75 = emp ? emp.shrunk_p75 : globalP75;
    const compCount = emp ? emp.comp_count : 0;
    const rawMed = emp ? emp.raw_median : null;
    const prior = priorForCategory(p.category);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const g = growthMultiplier(p.change_7d, model);
    const mm = maturityMultiplier(age, model);
    const bm = breadthMultiplier(p.chains, model);

    const commonFactor = p.tvl_usd * model.base_scale * g.mult * mm * bm;
    const implied = Math.max(1, Math.round(commonFactor * catMult * prior.likelihood));
    const valueLow = Math.max(1, Math.min(implied, Math.round(commonFactor * multP25 * prior.likelihood)));
    const valueHigh = Math.max(implied, Math.round(commonFactor * multP75 * prior.likelihood));
    const conditionalValue = Math.max(implied, Math.round(implied / prior.likelihood));

    const lpMinus = clamp(prior.likelihood - 0.2, 0.05, 0.95);
    const lpPlus = clamp(prior.likelihood + 0.2, 0.05, 0.95);
    const sensitivity: SensitivitySummary = {
      likelihood_minus_20pp: Math.max(1, Math.round(commonFactor * catMult * lpMinus)),
      likelihood_minus_20pp_pct: Math.round(lpMinus * 100),
      likelihood_plus_20pp: Math.max(1, Math.round(commonFactor * catMult * lpPlus)),
      likelihood_plus_20pp_pct: Math.round(lpPlus * 100),
      multiple_p25: valueLow,
      multiple_p75: valueHigh,
    };

    const watchlist = wlSet.has(p.slug);
    const peers: PeerComp[] = (liveByCat.get(catKey) ?? [])
      .slice()
      .sort((a, b) => Math.abs(a.tvl_usd - p.tvl_usd) - Math.abs(b.tvl_usd - p.tvl_usd) || byCodeUnit(a.slug, b.slug))
      .slice(0, 5)
      .map((c) => ({
        slug: c.slug,
        name: c.name,
        symbol: c.symbol,
        tvl_usd: c.tvl_usd,
        mcap_usd: c.mcap_usd,
        mcap_tvl_ratio: c.mcap_tvl_ratio,
        winsorized_ratio: c.winsorized_ratio,
      }));

    const breakdown: RowModelBreakdown = {
      base_multiple: round4(catMult),
      category_multiple: round4(catMult),
      multiple_p25: round4(multP25),
      multiple_p75: round4(multP75),
      category_comp_count: compCount,
      category_raw_median: rawMed,
      launch_likelihood: prior.likelihood,
      growth_pct: p.change_7d,
      growth_clamped_pct: g.clamped,
      growth_multiplier: round4(g.mult),
      maturity_multiplier: round4(mm),
      breadth_multiplier: round4(bm),
      effective_multiple: round4(implied / p.tvl_usd),
      age_days: age,
    };

    const ev = computeEvidence(p, snapshot.floor_usd, compCount, age);
    const risks = buildRisks(p, compCount, age, prior.likelihood);
    const flags = risks.map((r) => r.code);
    const { evidence, thesis } = buildEvidenceAndThesis(
      p,
      watchlist,
      snapshot.floor_usd,
      breakdown,
      valueLow,
      implied,
      valueHigh,
      conditionalValue,
      peers,
      globalMedian,
    );
    const farmPlan = buildFarmPlan(p, snapshot.as_of, age, prior.likelihood, risks);
    const steps = farmPlan.steps.map(stepText);

    return {
      p,
      watchlist,
      implied,
      valueLow,
      valueHigh,
      conditionalValue,
      compCount,
      peers,
      breakdown,
      ev,
      thesis,
      evidence,
      flags,
      risks,
      farmPlan,
      sensitivity,
      steps,
    };
  });

  scored.sort((a, b) => b.implied - a.implied || byCodeUnit(a.p.slug, b.p.slug));

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    watchlist: s.watchlist,
    age_days: s.breakdown.age_days,
    implied_value_usd: s.implied,
    value_low_usd: s.valueLow,
    value_high_usd: s.valueHigh,
    conditional_value_usd: s.conditionalValue,
    implied_multiple: s.breakdown.effective_multiple,
    launch_likelihood: s.breakdown.launch_likelihood,
    comp_count: s.compCount,
    comp_names: s.peers,
    confidence: s.ev.grade,
    evidence_score: s.ev.score,
    thesis: s.thesis,
    evidence: s.evidence,
    flags: s.flags,
    risks: s.risks,
    farm_archetype: s.farmPlan.archetype,
    farm_plan: s.farmPlan,
    sensitivity: s.sensitivity,
    model: s.breakdown,
    farm_steps: s.steps,
  }));

  const allCats = new Set<string>();
  for (const r of board) allCats.add(r.category ?? 'Other');
  for (const c of byCategory.keys()) allCats.add(c);

  const empirical: EmpiricalCategoryStat[] = [...allCats]
    .map((cat) => {
      const emp = byCategory.get(cat);
      const prior = priorForCategory(cat);
      const boardInCat = board.filter((r) => (r.category ?? 'Other') === cat);
      return {
        category: cat,
        comp_count: emp ? emp.comp_count : 0,
        raw_median: emp ? emp.raw_median : null,
        raw_p25: emp ? emp.raw_p25 : null,
        raw_p75: emp ? emp.raw_p75 : null,
        shrunk_multiple: emp ? emp.shrunk_multiple : globalMedian,
        shrunk_p25: emp ? emp.shrunk_p25 : globalP25,
        shrunk_p75: emp ? emp.shrunk_p75 : globalP75,
        launch_likelihood: prior.likelihood,
        launch_tier: prior.tier,
        launch_rationale: prior.rationale,
        board_count: boardInCat.length,
        board_tvl_usd: boardInCat.reduce((sum, r) => sum + r.tvl_usd, 0),
        board_implied_usd: boardInCat.reduce((sum, r) => sum + r.implied_value_usd, 0),
      };
    })
    .sort((a, b) => b.board_implied_usd - a.board_implied_usd || b.comp_count - a.comp_count || byCodeUnit(a.category, b.category));

  return {
    board,
    live,
    globalMedian,
    globalP25,
    globalP75,
    globalP90,
    earlyPoolTotal: allEarlyPreToken.length,
    earlyExcludedCount,
    backtest,
    empirical,
  };
}

export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    watchlist: row.watchlist,
    implied_value_usd: row.implied_value_usd,
    value_low_usd: row.value_low_usd,
    value_high_usd: row.value_high_usd,
    conditional_value_usd: row.conditional_value_usd,
    implied_multiple: row.implied_multiple,
    launch_likelihood: row.launch_likelihood,
    comp_count: row.comp_count,
    comp_names: row.comp_names,
    confidence: row.confidence,
    evidence_score: row.evidence_score,
    thesis: row.thesis,
    evidence: row.evidence,
    flags: row.flags,
    risks: row.risks,
    farm_archetype: row.farm_archetype,
    farm_plan: row.farm_plan,
    sensitivity: row.sensitivity,
    model: row.model,
    farm_steps: row.farm_steps,
  };
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const {
    board,
    live,
    globalMedian,
    globalP25,
    globalP75,
    globalP90,
    earlyPoolTotal,
    earlyExcludedCount,
    backtest,
    empirical,
  } = buildBoard(snapshot, model);
  const early = board.filter((r) => !r.watchlist).length;
  const liveTotal = snapshot.protocols.filter((p) => !isPreToken(p)).length;
  const top10Implied = board.slice(0, 10).reduce((sum, r) => sum + r.implied_value_usd, 0);
  const totalImplied = board.reduce((sum, r) => sum + r.implied_value_usd, 0);

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: { ...model, base_multiple: globalMedian, cat_multiple_cap: globalP90 },
    model_version: MODEL_VERSION,
    total_protocols_scanned: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    early_pool_total: earlyPoolTotal,
    early_excluded_count: earlyExcludedCount,
    live_total_size: liveTotal,
    live_size: live.length,
    top10_implied_usd: top10Implied,
    total_implied_usd: totalImplied,
    global_median_multiple: globalMedian,
    global_p25_multiple: globalP25,
    global_p75_multiple: globalP75,
    global_p90_multiple: globalP90,
    backtest,
    empirical_multiples: empirical,
    launch_priors: [...LAUNCH_PRIORS],
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'board contains duplicate slugs';
  const snapSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!snapSlugs.has(r.slug)) return `unknown slug ${r.slug}`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has invalid implied value ${r.implied_value_usd}`;
    }
    if (!Number.isSafeInteger(r.value_low_usd) || !Number.isSafeInteger(r.value_high_usd) || r.value_low_usd <= 0) {
      return `${r.slug} has invalid range [${r.value_low_usd}, ${r.value_high_usd}]`;
    }
    if (r.value_low_usd > r.implied_value_usd || r.implied_value_usd > r.value_high_usd) {
      return `${r.slug} violates low<=base<=high: ${r.value_low_usd} <= ${r.implied_value_usd} <= ${r.value_high_usd}`;
    }
    if (!Number.isSafeInteger(r.conditional_value_usd) || r.conditional_value_usd < r.implied_value_usd) {
      return `${r.slug} has invalid conditional value ${r.conditional_value_usd}`;
    }
    if (r.confidence === 'A' && r.comp_count < 4) {
      return `${r.slug} received grade A with comp_count=${r.comp_count} (<4)`;
    }
    if (r.comp_count === 0 && (r.confidence !== 'C' || r.evidence_score > 64)) {
      return `${r.slug} has comp_count=0 but grade ${r.confidence} (score ${r.evidence_score}); must be grade C with score <=64`;
    }
    if (!Array.isArray(r.evidence) || r.evidence.length < 3 || r.evidence.length > 5) {
      return `${r.slug} has ${r.evidence?.length ?? 0} evidence bullets (expected 3..5)`;
    }
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
