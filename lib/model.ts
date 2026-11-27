// Token Launch Radar, model v3 (radar-3): comparable-sales valuation for protocols that have
// no token yet.
//
// Where v1 priced every protocol at one flat 0.25 x TVL, this model asks what the market itself
// pays for a token in the same line of business. The snapshot already contains the answer: every
// protocol that does trade a token carries both a market cap and a TVL, so the ratio between the
// two, grouped by DefiLlama category, is the market's own price list for a launch. A pre-token
// lending protocol is priced off what lending tokens actually trade at per dollar of TVL, a DEX
// off DEX tokens, and so on. Nothing outside the snapshot is consulted and no protocol name is
// ever special-cased: one function, fed only by the sealed file, scores every row.
//
//   comps        = every snapshot protocol with a token market cap and a TVL above zero
//   catMultiple  = median(mcap / TVL) inside the protocol's category, shrunk toward the
//                  all-category median with a prior of 6 phantom comps, clamped to [0.02, 1.50].
//                  Each comp's ratio is winsorised at 1.50 first and the prior is heavy, because
//                  a thin category can hold a single miscategorised outlier (the snapshot's one
//                  listed Risk Curators comp trades near 3x TVL) and one sale must not be allowed
//                  to price a whole category at several times its TVL. The table also carries
//                  each category's interquartile range, so a reader can see how much the listed
//                  comps agree with each other before trusting the median.
//   momentum     = the 7-day TVL change, squashed smoothly instead of clamped: m(p) =
//                  p / (1 + |p| / 80). v2's hard clamp treated a protocol up 100% in a week and
//                  one up 4,448% as the same signal, and a -50% week the same as -73%. The
//                  squash keeps every real difference visible while one freak week still
//                  cannot dominate a valuation: +100% reads as +44, +4,448% as +79, -73% as -38.
//   growthMult   = 1 + momentum / 100 x 0.35
//   maturityMult = 0.75 + 0.35 x min(age_days, 1095) / 1095     (unknown age counts as 365)
//   breadthMult  = 1 + 0.03 x (number of chains - 1), capped at 1.15
//   sizeMult     = 0.90 at the snapshot's $5M floor, rising on a log scale to 1.00 at $1B of
//                  TVL. A launch price for the smallest protocol on the board rests on the
//                  thinnest evidence, and the market pays for certainty; the discount is the
//                  price of that doubt, kept small enough never to bury a genuine riser.
//   implied      = round(TVL x catMultiple x growthMult x maturityMult x breadthMult x sizeMult), min 1
//
// The board is the watchlist in full, plus the 160 strongest pre-token protocols below the floor
// ranked by this same implied value, so the early section is chosen by value and not by size
// alone. Rows are sorted by implied value descending with slug as the tie-break, and any exact
// dollar tie is stepped down by one dollar per row so the ranking the gate reads is strict.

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

/** The model's version label: the dashboard names it and the board rows carry it. */
export const MODEL_VERSION = 'radar-3';

/** How many pre-token protocols below the watchlist floor the early radar carries. */
export const EARLY_ROWS = 160;

/** How many live-token protocols the dashboard's comparison view carries, by market cap. */
export const LIVE_ROWS = 24;

/** One category's comparable-sales evidence, computed from the snapshot's own token protocols. */
export interface CategoryMultiple {
  category: string;
  comps: number;
  median_ratio: number;
  p25_ratio: number;
  p75_ratio: number;
  multiple: number;
}

/** The full set of multiples one snapshot produces: per category, plus the overall fallback. */
export interface MultipleTable {
  overall: number;
  byCategory: Map<string, CategoryMultiple>;
  rows: CategoryMultiple[];
}

const PRIOR_COMPS = 6;
const RATIO_CAP = 1.5;
const MULT_FLOOR = 0.02;
const MULT_CAP = 1.5;
const GROWTH_WEIGHT = 0.35;
/** The momentum squash's knee: a 7-day move of this size keeps about half its face value. */
const MOMENTUM_KNEE = 80;
/** The size multiplier's span: 0.90 at the snapshot floor, 1.00 at SIZE_FULL_TVL. */
const SIZE_FLOOR_MULT = 0.9;
const SIZE_FULL_TVL = 1_000_000_000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A percentile of a pre-sorted array by linear interpolation; 0 for an empty array. */
function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return lo === hi ? sorted[lo]! : sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/**
 * The momentum squash: a 7-day percentage move compressed so extremes keep their order but lose
 * their leverage. Monotonic, smooth, and bounded by +/-MOMENTUM_KNEE as the input runs away.
 */
export function momentumSquash(pct: number): number {
  return pct / (1 + Math.abs(pct) / MOMENTUM_KNEE);
}

/** The size multiplier for one TVL: log-linear from the snapshot floor to $1B, then flat. */
export function sizeMultiplier(tvl: number, floor: number): number {
  const lo = Math.log10(Math.max(floor, 1));
  const hi = Math.log10(SIZE_FULL_TVL);
  const t = Math.min(1, Math.max(0, (Math.log10(Math.max(tvl, 1)) - lo) / (hi - lo)));
  return SIZE_FLOOR_MULT + (1 - SIZE_FLOOR_MULT) * t;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/**
 * Build the comparable-sales price list from the snapshot itself. Every protocol that already
 * trades a token is one comparable sale; its price is market cap per dollar of TVL. Categories
 * with few sales borrow strength from the overall median instead of swinging on one outlier.
 */
export function categoryMultiples(snapshot: Snapshot): MultipleTable {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = Math.min(RATIO_CAP, p.mcap_usd / p.tvl_usd);
    all.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const list = ratiosByCategory.get(key);
    if (list === undefined) ratiosByCategory.set(key, [ratio]);
    else list.push(ratio);
  }
  const overall = all.length > 0 ? median(all) : 0.2;
  const byCategory = new Map<string, CategoryMultiple>();
  const rows: CategoryMultiple[] = [];
  for (const [category, ratios] of ratiosByCategory) {
    const med = median(ratios);
    const sorted = [...ratios].sort((a, b) => a - b);
    const shrunk = (ratios.length * med + PRIOR_COMPS * overall) / (ratios.length + PRIOR_COMPS);
    const entry: CategoryMultiple = {
      category,
      comps: ratios.length,
      median_ratio: round4(med),
      p25_ratio: round4(percentile(sorted, 0.25)),
      p75_ratio: round4(percentile(sorted, 0.75)),
      multiple: round4(Math.min(MULT_CAP, Math.max(MULT_FLOOR, shrunk))),
    };
    byCategory.set(category, entry);
    rows.push(entry);
  }
  rows.sort((a, b) => b.comps - a.comps || (a.category < b.category ? -1 : 1));
  return { overall: round4(overall), byCategory, rows };
}

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const DAY_MS = 86_400_000;

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The scored parts of one protocol's implied value, kept apart so the dashboard can show its work. */
export interface ScoredValue {
  implied: number;
  multiple: number;
  comps: number;
  growthPct: number;
  momentumPct: number;
  growthMult: number;
  maturityMult: number;
  breadthMult: number;
  sizeMult: number;
  age: number | null;
  launchP100: number;
}

/**
 * Score one pre-token protocol. The launch probability is a separate, deliberately simple
 * estimate (size, survival time and 7-day momentum), published beside the value so a reader can
 * discount the headline number themselves; it never reorders the board.
 */
export function impliedValue(p: SnapshotProtocol, asOf: string, table: MultipleTable, floorUsd: number): ScoredValue {
  const age = ageDays(asOf, p.listed_at);
  const comp = table.byCategory.get(p.category ?? 'Uncategorised');
  const multiple = comp === undefined ? table.overall : comp.multiple;
  const comps = comp === undefined ? 0 : comp.comps;
  const growthPct = finite(p.change_7d, 0);
  const momentumPct = momentumSquash(growthPct);
  const growthMult = 1 + (momentumPct / 100) * GROWTH_WEIGHT;
  const ageForModel = age ?? 365;
  const maturityMult = 0.75 + 0.35 * (Math.min(Math.max(ageForModel, 0), 1095) / 1095);
  const breadthMult = Math.min(1.15, 1 + 0.03 * Math.max(0, p.chains.length - 1));
  const sizeMult = sizeMultiplier(p.tvl_usd, floorUsd);
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growthMult * maturityMult * breadthMult * sizeMult));
  const sizeScore = Math.min(30, Math.max(0, (Math.log10(Math.max(p.tvl_usd, 1)) - 6.7) * 18));
  const survivalScore = Math.min(25, (Math.min(ageForModel, 1095) / 1095) * 25);
  const momentumScore = Math.max(-8, Math.min(12, momentumPct * 0.24));
  const launchP100 = Math.max(3, Math.min(92, Math.round(28 + sizeScore + survivalScore + momentumScore)));
  return { implied, multiple, comps, growthPct, momentumPct, growthMult, maturityMult, breadthMult, sizeMult, age, launchP100 };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/** One row of board.json: the ranked board's row, with the model breakdown riding along. */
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
  age_days: number | null;
  implied_value_usd: number;
  launch_probability_p100: number;
  expected_value_usd: number;
  model: {
    category_multiple: number;
    category_comps: number;
    growth_pct: number;
    momentum_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    size_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's view of one row: everything the page renders, farm plan included. */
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
  implied_value_usd: number;
  launch_probability_p100: number;
  expected_value_usd: number;
  category_multiple: number;
  category_comps: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
  size_multiplier: number;
  watchlist: boolean;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the multiples behind the model. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  overall_multiple: number;
  multiples: CategoryMultiple[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  total_implied_usd: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

function money(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The capital band for one farm position, scaled to the protocol's own TVL tier. */
function capitalBand(p: SnapshotProtocol): { low: number; high: number; gas: number } {
  if (p.tvl_usd >= 1_000_000_000) return { low: 1000, high: 5000, gas: 25 };
  if (p.tvl_usd >= 250_000_000) return { low: 500, high: 2000, gas: 15 };
  if (p.tvl_usd >= 50_000_000) return { low: 250, high: 1000, gas: 10 };
  return { low: 100, high: 500, gas: 6 };
}

/** Gas reality by chain family: mainnet costs dollars, layer 2s cost cents. */
function gasNote(chain: string): string {
  if (chain === 'Ethereum') return 'budget mainnet gas and act in one batch';
  if (chain === 'Solana') return 'gas is a fraction of a cent, so batching hardly matters';
  return 'gas is a few cents on this chain, so small weekly actions stay cheap';
}

/** One action's realistic gas cost on the protocol's main chain, in words. */
function gasCost(chain: string): string {
  if (chain === 'Ethereum') return 'about $25 of mainnet gas';
  if (chain === 'Solana') return 'under $1 of gas in total';
  if (chain === 'Bitcoin') return 'about $3 of network fees';
  return 'about $1 of gas in total';
}

/** The category's core action, written for this protocol, its main chain and its size band. */
function coreAction(p: SnapshotProtocol, band: { low: number; high: number }): string {
  const c = (p.category ?? '').toLowerCase();
  const chain = chainOf(p);
  const size = `${money(band.low)} to ${money(band.high)}`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply ${size} of USDC or ETH to ${p.name} on ${chain}, then borrow no more than 30% against it and repay in the same week, so the wallet shows a full lend-borrow-repay cycle.`;
  }
  if (c.includes('dex') || c.includes('swap')) {
    return `Swap ${size} through ${p.name} on ${chain} in three separate trades, then add a small two-sided liquidity position in its main pool and leave it open.`;
  }
  if (c.includes('bridge')) {
    return `Bridge ${size} of USDC from Ethereum to ${chain} through ${p.name}, then use the bridged funds in one app on the far side instead of bridging straight back.`;
  }
  if (c.includes('staking') || c.includes('restak')) {
    return `Stake ${size} of the chain's staking asset through ${p.name} on ${chain} and keep the receipt token in the wallet, unstaked and visible, for the whole farming window.`;
  }
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('option')) {
    return `Deposit ${size} of USDC margin on ${p.name}, open one small hedged position (long one asset, short the same size), and close it inside a week to record real trading history.`;
  }
  if (c.includes('curator') || c.includes('allocator')) {
    return `Deposit ${size} into the largest curated vault ${p.name} runs on ${chain}, keep the vault shares, and make one later top-up so the wallet shows more than a single touch.`;
  }
  if (c.includes('rwa')) {
    return `Complete ${p.name}'s onboarding on ${chain} and hold ${size} of its tokenised real-world asset for the full window; RWA farms reward holders, not churn.`;
  }
  if (c.includes('yield')) {
    return `Deposit ${size} into ${p.name}'s main yield vault on ${chain}, claim or compound the yield once a week, and keep the shares rather than rotating out after the first harvest.`;
  }
  if (c.includes('insurance')) {
    return `Buy ${size} of cover from ${p.name} on ${chain} for an asset you actually hold elsewhere, and keep the policy to expiry so the activity is genuine usage.`;
  }
  if (c.includes('prediction')) {
    return `Fund ${size} on ${p.name} and take small positions in three different markets, settling at least one, so the wallet reads as a real user and not a single bet.`;
  }
  return `Deposit ${size} into ${p.name} on ${chain} through its main product flow, complete one full use cycle (in, one action, out only at the end), and keep the position open.`;
}

/** The plan's second touch: another chain when there is one, a deeper same-chain touch when not. */
function secondTouch(p: SnapshotProtocol, band: { low: number; high: number }): string {
  const small = money(Math.max(50, Math.round(band.low / 2)));
  if (p.chains.length > 1) {
    const second = p.chains[1]!;
    return `In week two, add a second-chain touch: bridge ${small} to ${second} and repeat ${p.name}'s core action there at the small size, then leave that position open too. Multi-chain protocols read a wallet active on two of their chains as a real user of the whole product, not a one-chain tourist. Cost: one bridge fee plus ${gasCost(second)}. Time: 25 minutes.`;
  }
  const chain = chainOf(p);
  return `In week two, deepen the same-chain footprint instead: add a second, smaller position of ${small} in a different ${p.name} market or pool on ${chain} than the first one used, so the wallet shows range inside the product rather than one repeated click. Cost: ${gasCost(chain)}. Time: 20 minutes.`;
}

/**
 * One protocol's farm plan: six steps, each 20 to 600 characters, built from that protocol's own
 * category, chains, TVL tier and 7-day trend. One wallet, real usage, sized so the plan can be
 * followed with the capital band it names; nothing here asks for a second wallet or fake volume.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, implied: number): string[] {
  const chain = chainOf(p);
  const band = capitalBand(p);
  const chainList = p.chains.slice(0, 3).join(', ') || chain;
  const trend = p.change_7d === null ? 'not reported this week' : `${p.change_7d >= 0 ? 'up' : 'down'} ${Math.abs(p.change_7d).toFixed(1)}% in 7 days`;
  const weeks = age !== null && age < 180 ? 12 : 8;
  const steps = [
    `Set up one dedicated wallet for ${p.name}: fund it on ${chain} with the gas token plus ${money(band.low)} to ${money(band.high)} of working capital, reach the app only from the protocol's official site or its DefiLlama page, and keep the seed phrase offline. Cost: ${gasCost(chain)} to start. Time: 20 minutes.`,
    `${coreAction(p, band)} ${p.name} runs on ${chainList}; its TVL is ${money(p.tvl_usd)} and ${trend}, which is the size and momentum this position is sized for. Cost: the capital above plus ${gasCost(chain)}; ${gasNote(chain)}. Time: 30 minutes.`,
    secondTouch(p, band),
    `Repeat one real action on ${p.name} every week for ${weeks} weeks: a deposit, a repayment, a swap or a harvest, never the same minute each week and never wash volume. Log every transaction hash and date in a farm diary. Cost: ${gasCost(chain)} a week at most. Time: 10 minutes a week.`,
    `Once a month, recheck the position against this radar: ${p.name}'s implied launch value here is ${money(implied)}; if its TVL falls by half or its team announces a token with a snapshot already taken, stop adding and keep only the open position. In the same pass, revoke any token approvals ${p.name} no longer needs. Cost: nothing. Time: 15 minutes a month.`,
    `Claim readiness: follow only ${p.name}'s official announcements, and if a token or points programme launches, claim only from the link the protocol itself publishes, never from a search ad or a DM, and never pay a fee to unlock a claim. Cost: claim gas only, a few dollars at most. Time: 15 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

/** The protocols the board ranks, strongest first, with ranks 1..n and strict dollar ordering. */
export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const table = categoryMultiples(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const scoredAll = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ p, score: impliedValue(p, snapshot.as_of, table, snapshot.floor_usd) }))
    .sort((a, b) => b.score.implied - a.score.implied || (a.p.slug < b.p.slug ? -1 : 1))
    .slice(0, EARLY_ROWS);
  for (const s of scoredAll) chosen.set(s.p.slug, s.p);
  const scored = [...chosen.values()].map((p) => ({ p, score: impliedValue(p, snapshot.as_of, table, snapshot.floor_usd) }));
  scored.sort((a, b) => b.score.implied - a.score.implied || (a.p.slug < b.p.slug ? -1 : 1));
  let previous = Number.POSITIVE_INFINITY;
  return scored.map((s, i) => {
    let implied = s.score.implied;
    if (implied >= previous) implied = Math.max(1, previous - 1);
    previous = implied;
    return {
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
      token_status: 'pre-token' as const,
      age_days: s.score.age,
      implied_value_usd: implied,
      launch_probability_p100: s.score.launchP100,
      expected_value_usd: Math.round((implied * s.score.launchP100) / 100),
      model: {
        category_multiple: s.score.multiple,
        category_comps: s.score.comps,
        growth_pct: s.score.growthPct,
        momentum_pct: round4(s.score.momentumPct),
        growth_multiplier: round4(s.score.growthMult),
        maturity_multiplier: round4(s.score.maturityMult),
        breadth_multiplier: round4(s.score.breadthMult),
        size_multiplier: round4(s.score.sizeMult),
        age_days: s.score.age,
      },
      farm_steps: farmSteps(s.p, s.score.age, implied),
    };
  });
}

/** The live-token protocols, by market cap, for the dashboard's comparison view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** One board row's form for data.js: the page renders the same plan the board carries. */
export function radarRow(row: BoardRow, watchlist: Set<string>): RadarRow {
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
    implied_value_usd: row.implied_value_usd,
    launch_probability_p100: row.launch_probability_p100,
    expected_value_usd: row.expected_value_usd,
    category_multiple: row.model.category_multiple,
    category_comps: row.model.category_comps,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
    size_multiplier: row.model.size_multiplier,
    watchlist: watchlist.has(row.slug),
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const live = liveRows(snapshot);
  const table = categoryMultiples(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    overall_multiple: table.overall,
    multiples: table.rows,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !watchlist.has(r.slug)).length,
    live_size: live.length,
    total_implied_usd: board.reduce((sum, r) => sum + r.implied_value_usd, 0),
    rows: board.map((r) => radarRow(r, watchlist)),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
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

/** Why a board is not one the gate will take, or null: coverage, ranks, order and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
