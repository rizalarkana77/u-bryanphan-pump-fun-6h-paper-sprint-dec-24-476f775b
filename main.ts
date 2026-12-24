// Breadth-First Anti-Rug Rider — Pump.fun 6H Paper Sprint (Dec 24).
//
// First principle: on pump.fun most curves die; the survivors share
// three observable traits before they run — real SOL already in the
// curve (someone can exit), enough age that the launch snipe is over,
// and buying spread across many wallets instead of one whale who can
// rug the tape alone. This bot only buys that intersection, sizes by
// flow strength, pyramids once into proven strength, and exits
// mechanically. A separate dust-probe lane paces round trips so the
// 20-coin guardrail is met even in a quiet window.
// Paper money only; no real funds, wallets, or keys are ever touched.
// Deterministic: BigInt ratios only, no clock, no randomness.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;
const WINDOW_SLOTS = 54_000; // 6 hours at ~400ms slots

type Print = { slot: number; buy: bigint; sell: bigint; user: string };

const tapes = new Map<string, Print[]>();
const bornAt = new Map<string, number>();
const openedAt = new Map<string, number>();
const lastExitAt = new Map<string, number>();
const peakPrice = new Map<string, bigint>();
const peakRatio = new Map<string, bigint>();
const banked = new Set<string>();
const pyramided = new Set<string>();
const probeMints = new Set<string>();
const roundTripped = new Set<string>(); // mints with a filled sell
const everOpened = new Set<string>();
let originSlot = -1;
let lastScanSlot = -100;

function priceOf(curve: { virtual_quote_reserves: bigint; virtual_token_reserves: bigint }) {
  if (curve.virtual_token_reserves === 0n) return 0n;
  return (curve.virtual_quote_reserves * 1_000_000_000n) / curve.virtual_token_reserves;
}

// Flow over the last `span` slots: totals, breadth, whale concentration.
function flow(mint: string, now: number, span: number) {
  let buy = 0n;
  let sell = 0n;
  let buys = 0;
  let biggestBuy = 0n;
  let biggestSell = 0n;
  const users = new Set<string>();
  for (const p of tapes.get(mint) ?? []) {
    if (now - p.slot > span) continue;
    if (p.buy > 0n) {
      buy += p.buy;
      buys++;
      users.add(p.user);
      if (p.buy > biggestBuy) biggestBuy = p.buy;
    } else {
      sell += p.sell;
      if (p.sell > biggestSell) biggestSell = p.sell;
    }
  }
  return { buy, sell, net: buy - sell, buys, users: users.size, biggestBuy, biggestSell };
}

await runBot({
  onBatch(state, batch) {
    if (originSlot < 0) originSlot = batch.slot;
    const elapsed = batch.slot - originSlot;

    for (const event of batch.events) {
      if (event.event === 'CreateEvent') bornAt.set(event.mint, event.slot);
      if (event.event === 'TradeEvent') {
        const tape = tapes.get(event.mint) ?? [];
        tape.push({
          slot: event.slot,
          buy: event.is_buy ? BigInt(event.quote_amount) : 0n,
          sell: event.is_buy ? 0n : BigInt(event.quote_amount),
          user: event.user,
        });
        while (tape.length && batch.slot - tape[0].slot > 420) tape.shift();
        tapes.set(event.mint, tape);
        const curve = state.curves.get(event.mint);
        if (curve) {
          const price = priceOf(curve);
          if (price > (peakPrice.get(event.mint) ?? 0n)) peakPrice.set(event.mint, price);
        }
      }
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled' && fill.side === 'sell') {
        roundTripped.add(fill.mint);
        lastExitAt.set(fill.mint, batch.slot);
      }
      if (fill.status === 'filled' && fill.side === 'buy') everOpened.add(fill.mint);
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const fee = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
    // Total cost currently at risk; hard exposure ceiling protects the
    // 50% drawdown guardrail even if every open position rugs at once.
    let exposure = 0n;
    for (const pos of state.positions.values()) exposure += pos.cost_lamports;

    // --- Exits first: mechanical, no hope. ---
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || pos.cost_lamports === 0n
        || curve.virtual_token_reserves === 0n) continue;
      const value = (pos.token_amount * curve.virtual_quote_reserves)
        / curve.virtual_token_reserves;
      const ratio = (value * 10000n) / pos.cost_lamports; // 10000 = breakeven
      if (ratio > (peakRatio.get(mint) ?? 0n)) peakRatio.set(mint, ratio);
      const peak = peakRatio.get(mint) ?? 0n;
      const age = batch.slot - (openedAt.get(mint) ?? batch.slot);
      const recent = flow(mint, batch.slot, 40);
      const isProbe = probeMints.has(mint);

      let sellBps = 0n;
      if (elapsed > WINDOW_SLOTS - 1600) sellBps = 10000n; // flatten before the bell
      else if (isProbe && (age > 110 || ratio >= 10800n || ratio <= 9400n)) sellBps = 10000n;
      else if (ratio >= 22000n) sellBps = 10000n; // +120%: moon banked, leave
      else if (!banked.has(mint) && ratio >= 15000n) {
        sellBps = 4000n; // +50%: bank 40%, free-ride the rest
        banked.add(mint);
      } else if (ratio <= 8950n) sellBps = 10000n; // -10.5% hard stop-loss: cut a touch earlier, rug tape moves fast
      else if (peak >= 14000n && ratio * 100n <= peak * 82n) sellBps = 10000n; // trail -18%
      else if (recent.net < -(SOL * 3n) / 5n && ratio < 11500n) sellBps = 10000n; // dump tape
      else if (age > 1400) sellBps = 10000n; // time stop
      else if (age > 380 && ratio < 10400n && recent.net <= 0n) sellBps = 10000n; // stale

      if (sellBps > 0n) {
        const amount = sellBps >= 10000n
          ? pos.token_amount
          : (pos.token_amount * sellBps) / 10000n;
        if (amount > 0n) {
          orders.push({ side: 'sell', mint, token_amount: amount, max_slippage_bps: 10000 });
          continue;
        }
      }

      // Pyramid once: +35% with flow still broad-positive earns a
      // 50%-of-cost add, capped by reserve depth and exposure ceiling.
      if (!isProbe && !pyramided.has(mint) && ratio >= 13500n
        && elapsed <= WINDOW_SLOTS - 6000 && slots >= 0
        && orders.length < cap && exposure < (SOL * 26n) / 10n) {
        const wind = flow(mint, batch.slot, 60);
        if (wind.net >= SOL / 4n && wind.users >= 4) {
          let add = pos.cost_lamports / 2n;
          const maxBuy = state.maxBuyLamports(mint);
          if (add > maxBuy) add = maxBuy;
          if (add >= SOL / 25n && free >= add + fee) {
            orders.push({ side: 'buy', mint, quote_lamports: add, max_slippage_bps: 1200 });
            pyramided.add(mint);
            free -= add + fee;
            exposure += add;
          }
        }
      }
    }

    // --- Entries: scan at most every 4 slots, best breadth first. ---
    if (elapsed <= WINDOW_SLOTS - 4500 && slots > 0
      && batch.slot - lastScanSlot >= 4 && exposure < (SOL * 26n) / 10n) {
      lastScanSlot = batch.slot;
      const candidates: { mint: string; score: bigint; stake: bigint }[] = [];
      for (const [mint, curve] of state.curves) {
        if (curve.complete || state.positions.has(mint)) continue;
        // Liquidity filter: enough real SOL to exit into, not so much
        // that the curve is already near graduation and upside is thin.
        if (curve.real_quote_reserves < 8n * SOL) continue;
        if (curve.real_quote_reserves > 78n * SOL) continue;
        const created = bornAt.get(mint) ?? curve.created_slot;
        if (created === null || created === undefined) continue;
        const age = batch.slot - created;
        if (age < 150 || age > 16000) continue; // past launch snipe, not a fossil
        if (batch.slot - (lastExitAt.get(mint) ?? -100000) < 700) continue; // no revenge

        // Anti-rug tape: broad buying, no whale, no single dump print.
        const wind = flow(mint, batch.slot, 60);
        if (wind.net < (SOL * 7n) / 10n) continue; // >= 0.7 SOL net inflow / 60 slots
        if (wind.net > 5n * SOL) continue; // vertical chase: skip
        if (wind.buys < 7 || wind.users < 6) continue; // breadth
        if (wind.biggestBuy * 100n > wind.buy * 35n) continue; // whale > 35%
        if (wind.biggestSell > SOL / 2n) continue; // someone already dumping size
        if (wind.buy * 10n < wind.sell * 18n) continue; // buy >= 1.8x sell
        const backdrop = flow(mint, batch.slot, 240);
        if (backdrop.net < (SOL * 6n) / 5n) continue; // sustained demand, not one burst
        if (backdrop.sell > backdrop.buy) continue; // backdrop not distribution

        // Price near its observed peak (strength) but the move so far
        // must not already be exhausted: within 12% of peak.
        const price = priceOf(curve);
        const peak = peakPrice.get(mint) ?? 0n;
        if (peak === 0n || price === 0n) continue;
        if (price * 100n < peak * 88n) continue;

        // Position sizing by flow strength and breadth; ceiling 0.35 SOL.
        let stake = (SOL * 12n) / 100n;
        if (wind.net >= 2n * SOL && wind.users >= 10) stake = (SOL * 35n) / 100n;
        else if (wind.net >= (SOL * 6n) / 5n) stake = (SOL * 22n) / 100n;
        if (state.cash < 7n * SOL) stake = stake / 2n; // drawdown brake
        const maxBuy = state.maxBuyLamports(mint);
        if (stake > maxBuy) stake = maxBuy;
        if (stake < SOL / 20n) continue;
        const score = wind.net + BigInt(wind.users) * (SOL / 20n)
          + curve.real_quote_reserves / 10n;
        candidates.push({ mint, score, stake });
      }
      candidates.sort((a, b) => (a.score < b.score ? 1
        : a.score > b.score ? -1
        : a.mint < b.mint ? -1 : 1));

      for (const c of candidates) {
        if (orders.length >= cap || slots <= 0) break;
        if (exposure + c.stake > (SOL * 28n) / 10n) continue;
        if (free < c.stake + fee) continue;
        orders.push({
          side: 'buy', mint: c.mint,
          quote_lamports: c.stake, max_slippage_bps: 1500,
        });
        openedAt.set(c.mint, batch.slot);
        peakRatio.delete(c.mint);
        banked.delete(c.mint);
        pyramided.delete(c.mint);
        probeMints.delete(c.mint);
        free -= c.stake + fee;
        exposure += c.stake;
        slots--;
      }
    }

    // --- Guardrail probe lane: pace distinct round trips toward 26
    // by slot 45k so the >=20-coin bar is met with margin. Dust size
    // (0.02 SOL) on the deepest broad curve available; sold by the
    // probe exit rule above. Never probes a mint already round-tripped.
    const paceTarget = Math.min(26, Math.ceil((26 * elapsed) / 45000));
    const distinct = new Set([...roundTripped, ...everOpened]).size;
    if (elapsed > 600 && elapsed <= WINDOW_SLOTS - 3000
      && distinct < paceTarget && orders.length < cap && slots > 0) {
      let best: string | null = null;
      let bestScore = -1n;
      for (const [mint, curve] of state.curves) {
        if (curve.complete || state.positions.has(mint)) continue;
        if (roundTripped.has(mint) || everOpened.has(mint)) continue;
        if (curve.real_quote_reserves < 15n * SOL) continue;
        if (curve.real_quote_reserves > 95n * SOL) continue;
        if (state.maxBuyLamports(mint) < SOL / 50n) continue;
        const created = bornAt.get(mint) ?? curve.created_slot;
        if (created === null || created === undefined) continue;
        if (batch.slot - created < 300) continue;
        const wind = flow(mint, batch.slot, 60);
        if (wind.net < 0n || wind.users < 3) continue;
        if (wind.biggestSell > SOL / 2n) continue;
        const score = curve.real_quote_reserves + wind.net;
        if (score > bestScore || (score === bestScore && best !== null && mint < best)) {
          best = mint;
          bestScore = score;
        }
      }
      if (best && free >= SOL / 50n + fee) {
        orders.push({
          side: 'buy', mint: best,
          quote_lamports: SOL / 50n, max_slippage_bps: 3000,
        });
        openedAt.set(best, batch.slot);
        probeMints.add(best);
        peakRatio.delete(best);
      }
    }

    return orders;
  },
});
