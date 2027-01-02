/**
 * Performance réelle d'un ou plusieurs portefeuilles, pondérée par le temps (TWR) :
 * un dépôt n'est pas un gain, un retrait n'est pas une perte. Sans React ni réseau, pour rester testable.
 *
 * Le portefeuille est valorisé chaque vendredi, chaque fin de mois, et la veille et le jour de chaque
 * mouvement d'argent. Les rendements entre ces dates sont ensuite enchaînés. Un dépôt compte dès le
 * début de sa journée, un retrait à la fin de la sienne.
 *
 * Les calculs de positions et de liquidités restent dans positions.ts.
 */
import type { Position } from "../components/CurrentPositions";
import type { Transaction } from "../components/TransactionForm";
import { normalizeCurrency, pairRate, type GetRate } from "./fx";
import {
  cashBalances, cashImpact, convertCurrency, isExchange, marketValue, normalizeCode, replayTransactions,
  toIsoDate, totalCash, valuePositionsAt, type CashSettings,
} from "./positions";

/** Cours de clôture dans l'ordre des dates, et leur devise (« GBp » à Londres). */
export interface PriceSeries {
  prices: { date: string; close: number }[];
  currency: string | null;
}

export interface PerformanceAccount {
  id: string;
  name: string;
  settings: CashSettings;
  /** Transactions telles qu'enregistrées, en devise du compte. */
  transactions: readonly Transaction[];
  /** Positions du jour déjà valorisées (cours en ligne ou saisi à la main). */
  positions: readonly Position[];
}

export interface PerformanceContext {
  /** Devise du résultat. */
  currency: string;
  today: string;
  /** Premier jour mesuré : ce qui est détenu la veille sert de valeur de départ. */
  since?: string;
  /** « 1 EUR = ? devise » à une date. */
  getRateAt: (date: string) => GetRate;
  /** Cours passés, par code normalisé. */
  series: Record<string, PriceSeries | undefined>;
}

/** Valeur atteinte par 1 investi au départ. */
export interface GrowthPoint { date: string; growth: number }

export interface Performance {
  points: GrowthPoint[];
  /** Années où de l'argent était investi, la plus récente d'abord ; rendement en fraction (0,1 = 10 %). */
  years: { year: number; from: string; to: string; value: number }[];
  total: number;
  /** Dépôts supposés pendant la période, faute d'être saisis, par compte, au plus fort et dans la devise du compte. */
  missingDeposits: { account: string; amount: number; currency: string }[];
}

const DAY = 86_400_000;
export const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

/** Premier jour mesuré pour une durée en années, ou depuis le 1er janvier (0). */
export function periodStart(years: number, today: string): string {
  if (years === 0) return `${today.slice(0, 4)}-01-01`;
  const start = new Date(today);
  start.setUTCFullYear(start.getUTCFullYear() - years);
  return addDays(start.toISOString().slice(0, 10), 1); // la veille donne la valeur de départ
}

/** Dernier cours connu à cette date. */
export function closeOn(series: PriceSeries | undefined, date: string): number | undefined {
  const prices = series?.prices ?? [];
  let low = 0, high = prices.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (prices[middle].date <= date) low = middle + 1; else high = middle;
  }
  return prices[low - 1]?.close;
}

interface Flow { date: string; amount: number; /** Dépôts encore supposés après ce jour. */ assumed: number }

/**
 * Argent entré (+) ou sorti (-) du compte, jour par jour. Si les liquidités deviennent négatives, un dépôt
 * n'a pas été saisi : il est supposé ce jour-là, et le prochain dépôt saisi vient d'abord le remplacer.
 */
export function externalFlows(transactions: readonly Transaction[]): Flow[] {
  const days = new Map<string, { cash: number; external: number }>();
  for (const t of transactions) {
    const date = toIsoDate(t.date);
    const day = days.get(date) ?? { cash: 0, external: 0 };
    const impact = cashImpact(t);
    day.cash += impact;
    if ((t.type === "depot" || t.type === "retrait") && !isExchange(t)) day.external += impact;
    days.set(date, day);
  }
  const flows: Flow[] = [];
  let cash = 0, assumed = 0;
  for (const [date, day] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    const before = assumed;
    let amount = day.external;
    cash += day.cash;
    const replaced = Math.min(assumed, Math.max(amount, 0));
    assumed -= replaced;
    amount -= replaced;
    const shortfall = -(cash + assumed);
    if (shortfall > 0.005) {
      assumed += shortfall;
      amount += shortfall;
    }
    if (Math.abs(amount) > 0.005 || assumed !== before) flows.push({ date, amount, assumed });
  }
  return flows;
}

function valuationDates(first: string, today: string, flowDates: Iterable<string>): string[] {
  const start = addDays(first, -1);
  const dates = new Set([start, today]);
  for (let d = start; d < today; d = addDays(d, 1)) {
    if (new Date(d).getUTCDay() === 5 || addDays(d, 1).endsWith("-01")) dates.add(d);
  }
  for (const d of flowDates) { dates.add(addDays(d, -1)); dates.add(d); }
  return [...dates].filter(d => d >= start && d <= today).sort();
}

/** Performance de l'ensemble des comptes ; null s'il n'y a rien à mesurer. */
export function computePerformance(accounts: readonly PerformanceAccount[], ctx: PerformanceContext): Performance | null {
  const { today } = ctx;
  const prepared = accounts.map(a => {
    const transactions = a.transactions
      .map(t => ({ ...t, date: toIsoDate(t.date), portfolioId: a.id }))
      .filter(t => t.date && t.date <= today)
      .sort((x, y) => x.date.localeCompare(y.date));
    return {
      ...a, transactions,
      positions: a.positions.map(p => ({ ...p, portfolioId: a.id })),
      flows: externalFlows(transactions),
    };
  }).filter(a => a.transactions.length > 0);
  if (prepared.length === 0) return null;

  const first = prepared.map(a => a.transactions[0].date).sort()[0];
  const since = ctx.since && ctx.since > first ? ctx.since : first;
  const dates = valuationDates(since, today, prepared.flatMap(a => a.flows.map(f => f.date)));
  const codes = [...new Set(prepared.flatMap(a => a.transactions.map(t => normalizeCode(t.code))))].filter(c => ctx.series[c]);
  const quoteCurrency = (code: string) => ctx.series[code]?.currency;

  const flowOn = new Map<string, number>();
  for (const a of prepared) {
    for (const f of a.flows) {
      flowOn.set(f.date, (flowOn.get(f.date) ?? 0) + convertCurrency(f.amount, a.settings.currency, ctx.currency, ctx.getRateAt(f.date)));
    }
  }

  const valueOn = (date: string): number => {
    const getRate = ctx.getRateAt(date);
    const closes: Record<string, number> = {};
    for (const code of codes) {
      const close = closeOn(ctx.series[code], date);
      if (close !== undefined) closes[code] = close;
    }
    return prepared.reduce((total, a) => {
      const { currency } = a.settings;
      // Dans le passé, sans cours connu, un titre compte pour son coût et non pour le cours saisi aujourd'hui
      const held = valuePositionsAt(a.transactions, date >= today ? a.positions : [], date, today, closes,
        { portfolioCurrency: currency, getRate, quoteCurrency });
      const assumed = a.flows.filter(f => f.date <= date).at(-1)?.assumed ?? 0;
      const value = held.reduce((sum, p) => sum + marketValue(p), 0)
        + totalCash(cashBalances(a.transactions, a.settings, date), currency, getRate) + assumed;
      return total + convertCurrency(value, currency, ctx.currency, getRate);
    }, 0);
  };

  const values = dates.map(valueOn);
  // Un compte presque vide ne mesure rien : un dividende tardif y donnerait des milliers de %
  const minimum = Math.max(...values) * 0.001;
  const points: GrowthPoint[] = [{ date: dates[0], growth: 1 }];
  const investedYears = new Set<number>();
  for (let i = 1; i < dates.length; i++) {
    const flow = flowOn.get(dates[i]) ?? 0;
    const base = values[i - 1] + Math.max(flow, 0);
    const end = values[i] + Math.max(-flow, 0);
    const invested = base > 0 && base > minimum;
    if (invested) investedYears.add(Number(dates[i].slice(0, 4)));
    points.push({ date: dates[i], growth: points[i - 1].growth * (invested ? Math.max(end / base, 0) : 1) });
  }
  if (investedYears.size === 0) return null;

  const years = [...investedYears].sort((a, b) => b - a).map(year => {
    const from = points.filter(p => p.date < `${year}-01-01`).at(-1) ?? points[0];
    const to = points.filter(p => p.date <= `${year}-12-31`).at(-1)!;
    return { year, from: from.date, to: to.date, value: from.growth > 0 ? to.growth / from.growth - 1 : 0 };
  });
  const growth = points[points.length - 1].growth;

  return {
    points, years,
    total: growth - 1,
    missingDeposits: prepared.map(a => ({
      account: a.name, currency: a.settings.currency, amount: Math.max(0, ...a.flows
        .filter((f, i) => f.date >= since && f.assumed > (a.flows[i - 1]?.assumed ?? 0)).map(f => f.assumed)),
    })).filter(m => m.amount >= 1),
  };
}

/** Rendement annuel moyen ; absent sur moins d'un an, où il n'aurait pas de sens. */
export function annualize(total: number, from: string, to: string): number | undefined {
  const years = (Date.parse(to) - Date.parse(from)) / DAY / 365.25;
  return years >= 0.999 ? (1 + total) ** (1 / years) - 1 : undefined;
}

/** Plus forte baisse depuis un sommet, en fraction négative. */
export function maxDrawdown(points: readonly GrowthPoint[]): { value: number; from: string; to: string } | null {
  let peak = points[0];
  let worst: { value: number; from: string; to: string } | null = null;
  for (const p of points) {
    if (p.growth >= peak.growth) peak = p;
    else if (!worst || p.growth / peak.growth - 1 < worst.value) worst = { value: p.growth / peak.growth - 1, from: peak.date, to: p.date };
  }
  return worst;
}

/** Cours d'un indice converti dans la devise du résultat. */
function benchmarkPrice(series: PriceSeries | undefined, date: string, ctx: Pick<PerformanceContext, "currency" | "getRateAt">): number | undefined {
  const close = closeOn(series, date);
  const currency = normalizeCurrency(series?.currency);
  return close === undefined || !currency ? undefined : close * pairRate(currency, ctx.currency, ctx.getRateAt(date));
}

/** Rendement de l'indice entre deux dates ; undefined s'il n'était pas encore coté. */
export function benchmarkReturn(
  series: PriceSeries | undefined, from: string, to: string, ctx: Pick<PerformanceContext, "currency" | "getRateAt">
): number | undefined {
  const start = benchmarkPrice(series, from, ctx);
  const end = benchmarkPrice(series, to, ctx);
  return start && end ? end / start - 1 : undefined;
}

/** Courbe de l'indice aux mêmes dates ; vide s'il n'était pas coté au départ. */
export function benchmarkGrowth(
  series: PriceSeries | undefined, dates: readonly string[], ctx: Pick<PerformanceContext, "currency" | "getRateAt">
): GrowthPoint[] {
  if (benchmarkReturn(series, dates[0], dates[0], ctx) === undefined) return [];
  return dates.map(date => ({ date, growth: 1 + (benchmarkReturn(series, dates[0], date, ctx) ?? 0) }));
}

export interface PriceIssues {
  /** Titres sans aucun cours passé : ils comptent pour leur coût. */
  missing: string[];
  /** Cours passé sans rapport avec le prix payé : division d'action ou devise à corriger. */
  inconsistent: string[];
}

/** Écart entre prix payé et cours du jour que la séance n'explique pas. */
const MAX_PRICE_RATIO = 1.5;

export function findPriceIssues(transactions: readonly Transaction[], ctx: Pick<PerformanceContext, "series" | "getRateAt">): PriceIssues {
  const missing = new Set<string>();
  const inconsistent = new Set<string>();
  for (const t of transactions) {
    if ((t.type !== "achat" && t.type !== "vente") || !(t.quantity > 0)) continue;
    const code = normalizeCode(t.code);
    const date = toIsoDate(t.date);
    const series = ctx.series[code];
    const close = closeOn(series, date);
    if (close === undefined) { missing.add(code); continue; }
    const from = normalizeCurrency(series?.currency), to = normalizeCurrency(t.currency);
    const ratio = t.unitPrice / (from && to ? close * pairRate(from, to, ctx.getRateAt(date)) : close);
    if (t.unitPrice > 0 && (ratio > MAX_PRICE_RATIO || ratio < 1 / MAX_PRICE_RATIO)) inconsistent.add(code);
  }
  return { missing: [...missing].sort(), inconsistent: [...inconsistent].sort() };
}

/**
 * Période de cours utile à chaque titre : de sa première opération à sa vente complète, sinon à aujourd'hui.
 * Un titre entièrement vendu avant `since` est laissé de côté.
 */
export function neededPrices(accounts: readonly { transactions: readonly Transaction[] }[], today: string, since = ""): { code: string; from: string; to: string }[] {
  const needed = new Map<string, { code: string; from: string; to: string }>();
  for (const { transactions } of accounts) {
    const open = new Set(replayTransactions(transactions, today).positions.map(p => normalizeCode(p.code)));
    for (const t of transactions) {
      const date = toIsoDate(t.date);
      if ((t.type !== "achat" && t.type !== "vente") || !date || date > today) continue;
      const code = normalizeCode(t.code);
      const end = open.has(code) ? today : date;
      const known = needed.get(code);
      needed.set(code, {
        code,
        from: known && known.from < date ? known.from : date,
        to: known && known.to > end ? known.to : end,
      });
    }
  }
  // Quelques jours de marge au début : le premier jour peut être férié
  return [...needed.values()].filter(n => n.to >= since).map(n => ({ ...n, from: addDays(n.from, -10) }));
}
