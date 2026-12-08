// Breakout-pop scalper for the pump.fun bonding-curve replay.
//
// Two tiers, one exit discipline. The main tier buys a curve that just popped — its price
// is up sharply over the last few trades, on the back of several distinct buyers and
// positive net SOL flow — after the curve is old enough that the launch burst is over.
// The buy is small and one-shot. Every position is a scalp: half comes off at the first
// take-profit, the rest rides a trailing stop on price, and a hard stop, a flow fade, a
// single big sell, or a time limit closes it whole. A second, looser tier ("fillers")
// opens only when the run's own fills or coins lag the guardrail pace, so the 20-coin
// bar is met by real momentum trades instead of instant round trips that only pay fees.
//
// Everything is deterministic: decisions use only the batch stream (slot, block time,
// trade tape), iteration is over insertion-ordered maps, and there is no clock or
// randomness.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Rise measured over this many recent trades (trade-count window, not slots). */
  upTicks: number;
  /** Flow / buyer window in recent trades. */
  flowTicks: number;
  /** Longer lookback in trades for the overextension check. */
  longTicks: number;
  /** Net buy SOL (buys minus sells) over the flow window. */
  minNetSol: number;
  /** Buy trades in the flow window. */
  minBuys: number;
  /** Distinct buying wallets in the flow window. */
  minBuyers: number;
  /** Largest single wallet's share of the window's buy SOL. */
  maxBuyerShare: number;
  /** Price now over price upTicks trades ago, minus 1 (lower / upper bound). */
  minPriceUp: number;
  maxPriceUp: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since CreateEvent before an entry is allowed (and the latest age allowed). */
  minAge: number;
  maxAge: number;
  /** Total SOL to put into one main position at most. */
  stakeSol: number;
  /** First buy of a main position (SOL). */
  initialSol: number;
  /** Each add-on buy (SOL). 0 = one-shot, no pyramid. */
  addSol: number;
  /** Add only once the price is this much above the last buy's decision price. */
  addStep: number;
  /** Add only while the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Slot window for the pyramid-add flow check. */
  addWindow: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits, as fractions of cost / peak price. */
  stopLoss: number;
  trail: number;
  /** The trailing stop arms once the price is up this much from the entry price. */
  trailArm: number;
  /** Sell this share of the tokens at the first take-profit. */
  tp1: number;
  tp1Share: number;
  /** Exit when net SOL over the fade window (slots) falls below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held (unless up at least holdIfUp). */
  maxHold: number;
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most main positions open at once. */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Filler tier: looser pop that only fires while the guardrail pace lags. */
  tier2MinUp: number;
  tier2UpTicks: number;
  tier2MinBuyers: number;
  tier2RqMin: number;
  tier2RqMax: number;
  tier2Stake: number;
  maxTier2: number;
  /** Guardrail pacing: target fills / coins over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
}

export const DEFAULT_PARAMS: Params = {
  upTicks: 3,
  flowTicks: 10,
  longTicks: 10,
  minNetSol: 0.3,
  minBuys: 4,
  minBuyers: 4,
  maxBuyerShare: 0.6,
  minPriceUp: 0.3,
  maxPriceUp: 0.6,
  minRqSol: 1,
  maxRqSol: 40,
  minAge: 100,
  maxAge: 3000,
  stakeSol: 0.05,
  initialSol: 0.01,
  addSol: 0,
  addStep: 0.05,
  addIfUp: 0,
  addNetSol: 0.1,
  addWindow: 60,
  minBuySol: 0.01,
  buySlipBps: 200,
  stopLoss: 0.08,
  trail: 0.1,
  trailArm: 0.08,
  tp1: 0.12,
  tp1Share: 0.5,
  fadeWindow: 30,
  fadeNetSol: 0.5,
  bigSellSol: 2,
  maxHold: 600,
  holdIfUp: 0.1,
  cooldown: 300,
  maxEntries: 2,
  maxMain: 4,
  maxExposureSol: 3,
  tier2MinUp: 0.1,
  tier2UpTicks: 3,
  tier2MinBuyers: 3,
  tier2RqMin: 1,
  tier2RqMax: 20,
  tier2Stake: 0.01,
  maxTier2: 2,
  targetCoins: 22,
  targetFills: 44,
  paceSecs: 21600,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Tick {
  slot: number;
  price: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface CurveRec {
  created: number | null;
  ticks: Tick[];
  entries: number;
  tier2Entries: number;
  lastExit: number;
}

interface Pos {
  kind: 'main' | 'tier2';
  opened: number;
  entryPrice: number;
  peakPrice: number;
  invested: number;
  tpTaken: boolean;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const curves = new Map<Pubkey, CurveRec>();
  const held = new Map<Pubkey, Pos>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keepSlots = Math.max(p.fadeWindow, 60) + 5;
  const keepTicks = Math.max(p.upTicks, p.flowTicks, p.longTicks, p.tier2UpTicks) + 20;

  const recOf = (mint: Pubkey): CurveRec => {
    let r = curves.get(mint);
    if (r === undefined) {
      r = { created: null, ticks: [], entries: 0, tier2Entries: 0, lastExit: -1e12 };
      curves.set(mint, r);
    }
    return r;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (r: CurveRec, now: number, w: number): number => {
    let net = 0;
    for (let i = r.ticks.length - 1; i >= 0; i--) {
      const t = r.ticks[i]!;
      if (t.slot <= now - w) break;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  };

  /** Entry signal: a fresh pop — price up sharply over the last few trades, on broad,
   * positive flow — without having already run away over the longer lookback. Trade-count
   * windows adapt to how fast a curve actually trades; slot windows do not. */
  const entrySignal = (r: CurveRec, now: number, rqSol: number, price: number): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (r.created === null) return false;
    const age = now - r.created;
    if (age < p.minAge || age > p.maxAge) return false;
    const n = r.ticks.length;
    if (n <= p.upTicks) return false;
    const pBack = r.ticks[n - 1 - p.upTicks]!.price;
    if (pBack <= 0) return false;
    const up = price / pBack - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    const lb = Math.min(p.longTicks, n - 1);
    const pLong = r.ticks[n - 1 - lb]!.price;
    if (pLong > 0 && price / pLong - 1 > p.maxPriceUp) return false;
    const from = Math.max(0, n - p.flowTicks);
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    const byUser = new Map<string, number>();
    for (let i = from; i < n; i++) {
      const t = r.ticks[i]!;
      if (t.buy) {
        buySol += t.sol;
        buys++;
        byUser.set(t.user, (byUser.get(t.user) ?? 0) + t.sol);
      } else {
        sellSol += t.sol;
      }
    }
    if (!r.ticks[n - 1]!.buy) return false;
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (buySol > 0 && top > p.maxBuyerShare * buySol) return false;
    return true;
  };

  /** Filler signal: a smaller pop on a young-enough curve, for guardrail pace only. */
  const tier2Signal = (r: CurveRec, now: number, rqSol: number, price: number): boolean => {
    if (rqSol < p.tier2RqMin || rqSol > p.tier2RqMax) return false;
    if (r.created === null || now - r.created > p.maxAge) return false;
    if (r.tier2Entries > 0) return false;
    const n = r.ticks.length;
    if (n <= p.tier2UpTicks) return false;
    const pBack = r.ticks[n - 1 - p.tier2UpTicks]!.price;
    if (pBack <= 0 || price / pBack - 1 < p.tier2MinUp) return false;
    if (!r.ticks[n - 1]!.buy) return false;
    const from = Math.max(0, n - p.flowTicks);
    let net = 0;
    const byUser = new Set<string>();
    for (let i = from; i < n; i++) {
      const t = r.ticks[i]!;
      net += t.buy ? t.sol : -t.sol;
      if (t.buy) byUser.add(t.user);
    }
    if (net <= 0 || byUser.size < p.tier2MinBuyers) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          recOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const r = recOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          r.ticks.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const r = curves.get(mint)!;
        // Prune old ticks, but always keep enough for the trade-count lookbacks.
        let cut = 0;
        while (cut < r.ticks.length - keepTicks && r.ticks[cut]!.slot <= now - keepSlots) cut++;
        if (cut > 0) r.ticks.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      const priceOf = (mint: Pubkey): number => {
        const curve = state.curves.get(mint)!;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        return vq / vt;
      };
      const valueOf = (mint: Pubkey, tokens: number): number => {
        const curve = state.curves.get(mint)!;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        return ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
      };

      // Exits first: stop, trailing stop on price, take-profit half, fade, big sell, time.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const r = recOf(mint);
            if (h.filled) r.lastExit = now;
            else r.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const price = priceOf(mint);
        if (price > h.peakPrice) h.peakPrice = price;
        const tokens = Number(pos.token_amount);
        const value = valueOf(mint, tokens);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        h.lastValue = value;
        const r = recOf(mint);
        // Take half off at the first take-profit; the rest rides the trailing stop.
        if (!h.tpTaken && !h.exiting && value >= cost * (1 + p.tp1)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (!sellPending && orders.length < cap) {
            const half = (BigInt(pos.token_amount) / 2n).toString();
            if (half !== '0') {
              orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10_000 });
              h.tpTaken = true;
              continue;
            }
          }
        }

        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakPrice >= h.entryPrice * (1 + p.trailArm) && price < h.peakPrice * (1 - p.trail)) exit = true;
        if (!exit && flow(r, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and pyramid adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainCount = 0;
      let tier2Count = 0;
      for (const h of held.values()) {
        if (h.kind === 'main') mainCount++;
        else tier2Count++;
      }
      let mainLeft = p.maxMain - mainCount;
      let tier2Left = p.maxTier2 - tier2Count;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);

      // Does the guardrail pace lag? Fillers only fire while it does.
      let paceLag = false;
      if (firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        paceLag = myCoins.size < Math.ceil(p.targetCoins * pace) || myFills < Math.ceil(p.targetFills * pace);
      }

      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint)) continue;
        const r = curves.get(mint)!;
        const h = held.get(mint);
        const price = priceOf(mint);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        let kind: 'main' | 'tier2' = 'main';
        if (h === undefined) {
          if (slotsLeft <= 0) continue;
          if (now - r.lastExit < p.cooldown) continue;
          const main = mainLeft > 0 && r.entries < p.maxEntries && entrySignal(r, now, rqSol, price);
          const fill = !main && paceLag && tier2Left > 0 && tier2Signal(r, now, rqSol, price);
          if (main) {
            want = Math.min(p.initialSol, p.stakeSol);
          } else if (fill) {
            kind = 'tier2';
            want = p.tier2Stake;
          } else {
            continue;
          }
        } else {
          // Pyramid into fresh strength, main positions only, and only when enabled.
          if (h.kind !== 'main' || p.addSol <= 0) continue;
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (h.lastValue < Number(pos.cost_lamports) / LAMPORTS * (1 + p.addIfUp)) continue;
          if (flow(r, now, p.addWindow) < p.addNetSol) continue;
          if (rqSol > p.maxRqSol) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, { kind, opened: now, entryPrice: price, peakPrice: price, invested: amount, tpTaken: false, exiting: false, filled: false, lastAddPrice: price, lastValue: 0 });
          if (kind === 'main') {
            r.entries++;
            mainLeft--;
          } else {
            r.tier2Entries++;
            tier2Left--;
          }
          slotsLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }
      return orders;
    },
  };
}
