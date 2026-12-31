/**
 * Calcul unique des positions, plus-values et liquidités.
 *
 * Tous les écrans passent par ce module : ne jamais recopier ces formules dans
 * un composant. Aucune dépendance à React ni à Supabase, pour rester testable.
 *
 * Conventions :
 *  - `unitPrice` est en devise du titre ; `conversionRate` = 1 devise du titre → devise du portefeuille ;
 *  - `fees`, `tff` et `tax` sont saisis en devise du portefeuille : ils ne sont jamais reconvertis ;
 *  - dépôts, retraits, frais et intérêts portent leur montant dans `unitPrice`, dans leur propre devise
 *    (`currency`), et `conversionRate` le ramène en devise du portefeuille, comme pour un titre ;
 *  - un change est un retrait et un dépôt de même code (« CHANGE-… »), enregistrés ensemble.
 */

import type { Transaction } from "../components/TransactionForm";
import type { Position } from "../components/CurrentPositions";
import type { ClosedPosition } from "../components/ClosedPositions";
import { normalizeCurrency, pairRate } from "./fx";

/** Tolérance sur les quantités : 0,1 + 0,2 - 0,3 doit solder une position fractionnée. */
export const QUANTITY_TOLERANCE = 1e-6;

type Amounts = Pick<Transaction, "type" | "quantity" | "unitPrice"> &
  Partial<Pick<Transaction, "conversionRate" | "fees" | "tff" | "tax">>;

export function normalizeCode(code: string | undefined | null): string {
  return (code || "").trim().toUpperCase();
}

/** DD/MM/YYYY, YYYY/MM/DD ou ISO → YYYY-MM-DD (comparable comme une chaîne). */
export function toIsoDate(date: string): string {
  if (!date) return "";
  const fr = date.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (fr) return `${fr[3]}-${fr[2]}-${fr[1]}`;
  return date.substring(0, 10).replace(/\//g, "-");
}

// ── Montants d'une transaction ───────────────────────────────────────────────

/** Quantité × prix, converti en devise du portefeuille, hors frais et taxes. */
export function grossAmount(t: Amounts): number {
  return t.quantity * t.unitPrice * (t.conversionRate || 1);
}

/** Coût d'un achat, frais et TFF inclus. */
export function purchaseCost(t: Amounts): number {
  return grossAmount(t) + (t.fees || 0) + (t.tff || 0);
}

/** Produit net d'une vente : frais et, si elle est renseignée, TFF déduits. */
export function saleProceeds(t: Amounts): number {
  return grossAmount(t) - (t.fees || 0) - (t.tff || 0);
}

/** Dividende net d'impôt. */
export function netDividend(t: Amounts): number {
  return grossAmount(t) - (t.tax || 0);
}

/** Montant total affiché pour une transaction (toujours non signé). */
export function transactionTotal(t: Amounts): number {
  switch (t.type) {
    case "achat":     return purchaseCost(t);
    case "vente":     return saleProceeds(t);
    case "dividende": return netDividend(t);
    default:          return t.unitPrice * (t.conversionRate || 1);
  }
}

/** Effet d'une transaction sur les liquidités. */
export function cashImpact(t: Amounts): number {
  switch (t.type) {
    case "achat":
    case "retrait":
    case "frais":
      return -transactionTotal(t);
    case "vente":
    case "dividende":
    case "depot":
    case "interets":
      return transactionTotal(t);
    default:
      return 0;
  }
}

/** Liquidités issues des transactions, éventuellement arrêtées à une date incluse. */
export function computeCash(transactions: readonly Transaction[], upTo?: string): number {
  return transactions.reduce(
    (cash, t) => (upTo && toIsoDate(t.date) > upTo ? cash : cash + cashImpact(t)),
    0
  );
}

/** Réglages d'un portefeuille utiles aux liquidités. */
export interface CashSettings {
  currency: string;
  /** Date (YYYY-MM-DD) à partir de laquelle le compte garde un solde par devise ; absente : tout est converti. */
  cashByCurrencySince?: string;
}

/** Le compte règle-t-il cette opération dans sa propre devise, sans la convertir ? */
export function settlesInOwnCurrency(date: string, settings: CashSettings): boolean {
  return !!settings.cashByCurrencySince && toIsoDate(date) >= settings.cashByCurrencySince;
}

/** Devise du solde où une opération est réglée : les pence sont tenus en livres. */
export function settlementCurrency(t: Pick<Transaction, "date" | "currency">, settings: CashSettings): string {
  if (!settlesInOwnCurrency(t.date, settings)) return settings.currency;
  const currency = normalizeCurrency(t.currency) ?? settings.currency;
  return currency === "GBX" ? "GBP" : currency;
}

/** Solde de chaque devise d'UN portefeuille, éventuellement arrêté à une date incluse. */
export function cashBalances(
  transactions: readonly Transaction[], settings: CashSettings, upTo?: string
): { currency: string; cash: number }[] {
  const balances = new Map<string, number>([[settings.currency, 0]]);
  for (const t of transactions) {
    if (upTo && toIsoDate(t.date) > upTo) continue;
    const currency = settlementCurrency(t, settings);
    // Frais et impôt sont saisis en devise du portefeuille : ils repassent par le même taux
    const toOwn = currency === settings.currency ? 1 : 1 / (t.conversionRate || 1) / (normalizeCurrency(t.currency) === "GBX" ? 100 : 1);
    balances.set(currency, (balances.get(currency) ?? 0) + cashImpact(t) * toOwn);
  }
  return [...balances]
    .filter(([currency, cash]) => currency === settings.currency || Math.abs(cash) >= 0.005)
    .map(([currency, cash]) => ({ currency, cash }));
}

const EXCHANGE_PREFIX = "CHANGE-";

/** Opération de change : ses deux lignes portent le même code et ne se modifient pas séparément. */
export function isExchange(t: Pick<Transaction, "code">): boolean {
  return (t.code || "").startsWith(EXCHANGE_PREFIX);
}

/**
 * Les deux lignes d'un change. Leur valeur en devise du portefeuille est la même : le taux retenu
 * est celui réellement obtenu, marge du courtier comprise.
 * @param soldRate 1 devise vendue = ? devise du portefeuille ; ignoré si une des devises est celle du portefeuille
 */
export function exchangeTransactions(
  e: { date: string; from: string; sold: number; to: string; bought: number },
  portfolioCurrency: string,
  soldRate: number
): Omit<Transaction, "id">[] {
  const value = e.from === portfolioCurrency ? e.sold : e.to === portfolioCurrency ? e.bought : e.sold * soldRate;
  const common = {
    date: e.date,
    code: EXCHANGE_PREFIX + crypto.randomUUID().slice(0, 8).toUpperCase(),
    name: `Change ${e.from} → ${e.to}`,
    quantity: 1, fees: 0, tff: 0,
  };
  return [
    { ...common, type: "retrait", unitPrice: e.sold, currency: e.from as Transaction["currency"], conversionRate: value / e.sold },
    { ...common, type: "depot", unitPrice: e.bought, currency: e.to as Transaction["currency"], conversionRate: value / e.bought },
  ];
}

// ── Rejeu des transactions ───────────────────────────────────────────────────

const TYPE_RANK: Partial<Record<Transaction["type"], number>> = { achat: 0, vente: 2 };

/** Ordre chronologique ; le même jour, les achats passent avant les ventes. */
export function compareTransactions(
  a: Pick<Transaction, "date" | "type">,
  b: Pick<Transaction, "date" | "type">
): number {
  return toIsoDate(a.date).localeCompare(toIsoDate(b.date))
    || (TYPE_RANK[a.type] ?? 1) - (TYPE_RANK[b.type] ?? 1);
}

/** Vente refusée au rejeu, avec la quantité détenue à cette date. */
export type IgnoredSale = Transaction & { held: number };

export interface Replay {
  positions: Position[];
  closedPositions: ClosedPosition[];
  /** Ventes sans quantité suffisante en face : elles ne modifient aucune position. */
  ignoredSales: IgnoredSale[];
}

/**
 * Rejoue les transactions d'UN portefeuille (PRU moyen pondéré).
 * Pour un mélange de portefeuilles, utiliser `replayByPortfolio`.
 */
export function replayTransactions(transactions: readonly Transaction[], upTo?: string): Replay {
  const open = new Map<string, Position>();
  const closedPositions: ClosedPosition[] = [];
  const ignoredSales: IgnoredSale[] = [];
  const firstPurchaseDate = new Map<string, string>();
  const dividends = new Map<string, Transaction[]>();
  // Coût hors frais, en devise du titre et converti : leur rapport est le taux d'achat moyen
  const grossCosts = new Map<string, { native: number; converted: number; currency: string }>();

  const sorted = transactions
    .filter(t => !upTo || toIsoDate(t.date) <= upTo)
    .sort(compareTransactions);

  for (const t of sorted) {
    if (t.type !== "dividende") continue;
    const code = normalizeCode(t.code);
    dividends.set(code, [...(dividends.get(code) ?? []), t]);
  }

  for (const t of sorted) {
    const code = normalizeCode(t.code);
    const position = open.get(code);
    // Une quantité nulle ne change rien et donnerait un PRU indéfini
    if ((t.type === "achat" || t.type === "vente") && !(t.quantity > 0)) continue;

    if (t.type === "achat") {
      const cost = purchaseCost(t);
      if (!firstPurchaseDate.has(code)) firstPurchaseDate.set(code, t.date);
      if (position) {
        position.quantity += t.quantity;
        position.totalCost += cost;
        position.pru = position.totalCost / position.quantity;
      } else {
        open.set(code, {
          code: t.code,
          name: t.name,
          quantity: t.quantity,
          totalCost: cost,
          pru: cost / t.quantity,
          currency: t.currency,
          sector: t.sector,
        });
        grossCosts.set(code, { native: 0, converted: 0, currency: t.currency });
      }
      const gross = grossCosts.get(code);
      if (gross && gross.currency === t.currency) {
        gross.native += t.quantity * t.unitPrice;
        gross.converted += grossAmount(t);
        open.get(code)!.purchaseRate = gross.native > 0 ? gross.converted / gross.native : undefined;
      } else {
        // Achats dans plusieurs devises : pas de taux moyen qui ait un sens
        grossCosts.delete(code);
        open.get(code)!.purchaseRate = undefined;
      }
    } else if (t.type === "vente") {
      if (!position || position.quantity + QUANTITY_TOLERANCE < t.quantity) {
        ignoredSales.push({ ...t, held: position?.quantity ?? 0 });
        continue;
      }
      const totalSale = saleProceeds(t);
      const totalPurchase = t.quantity * position.pru;
      const gainLoss = totalSale - totalPurchase;
      const purchaseDate = firstPurchaseDate.get(code) ?? t.date;
      const from = toIsoDate(purchaseDate);
      const to = toIsoDate(t.date);

      closedPositions.push({
        code: t.code,
        name: t.name,
        purchaseDate,
        saleDate: t.date,
        quantity: t.quantity,
        pru: position.pru,
        averageSalePrice: totalSale / t.quantity,
        totalPurchase,
        totalSale,
        gainLoss,
        gainLossPercent: totalPurchase > 0 ? (gainLoss / totalPurchase) * 100 : 0,
        dividends: (dividends.get(code) ?? [])
          .filter(d => toIsoDate(d.date) >= from && toIsoDate(d.date) <= to)
          .reduce((sum, d) => sum + netDividend(d), 0),
        sector: position.sector,
        fxGain: position.purchaseRate !== undefined && t.currency === position.currency
          ? t.quantity * t.unitPrice * ((t.conversionRate || 1) - position.purchaseRate)
          : undefined,
      });

      // Une vente ne change pas le taux d'achat moyen des titres restants
      const gross = grossCosts.get(code);
      if (gross) {
        const kept = 1 - t.quantity / position.quantity;
        gross.native *= kept;
        gross.converted *= kept;
      }

      position.quantity -= t.quantity;
      position.totalCost -= totalPurchase;
      if (position.quantity <= QUANTITY_TOLERANCE) open.delete(code);
    }
  }

  return { positions: [...open.values()], closedPositions, ignoredSales };
}

/**
 * Rejoue séparément chaque portefeuille présent dans la liste (vue consolidée) :
 * un même titre détenu dans deux portefeuilles garde deux PRU distincts.
 */
export function replayByPortfolio(transactions: readonly Transaction[], upTo?: string): Replay {
  const groups = new Map<string, Transaction[]>();
  for (const t of transactions) {
    const key = t.portfolioId ?? "";
    const group = groups.get(key);
    if (group) group.push(t);
    else groups.set(key, [t]);
  }

  const result: Replay = { positions: [], closedPositions: [], ignoredSales: [] };
  for (const group of groups.values()) {
    const { portfolioId, portfolioCode } = group[0];
    const replay = replayTransactions(group, upTo);
    result.positions.push(...replay.positions.map(p => ({ ...p, portfolioId, portfolioCode })));
    result.closedPositions.push(...replay.closedPositions.map(p => ({ ...p, portfolioCode })));
    result.ignoredSales.push(...replay.ignoredSales);
  }
  return result;
}

// ── État complet d'un portefeuille ───────────────────────────────────────────

export interface PortfolioState extends Replay {
  cash: number;
}

/**
 * Positions, clôtures et liquidités d'un portefeuille à partir de ses transactions.
 * Les réglages saisis à la main (stop loss, cours manuel, secteur) sont repris
 * de l'état existant, car ils ne figurent pas dans les transactions.
 */
export function buildPortfolioState(
  transactions: readonly Transaction[],
  existing: { positions: readonly Position[]; closedPositions: readonly ClosedPosition[] }
): PortfolioState {
  const replay = replayTransactions(transactions);

  const sectors = new Map<string, string>();
  for (const p of [...existing.closedPositions, ...existing.positions]) {
    if (p.sector) sectors.set(normalizeCode(p.code), p.sector);
  }
  const saved = new Map(existing.positions.map(p => [normalizeCode(p.code), p]));

  return {
    positions: replay.positions.map(p => {
      const code = normalizeCode(p.code);
      const previous = saved.get(code);
      return {
        ...p,
        sector: sectors.get(code) ?? p.sector,
        stopLoss: previous?.stopLoss,
        manualCurrentPrice: previous?.manualCurrentPrice,
      };
    }),
    closedPositions: replay.closedPositions.map(p => ({
      ...p,
      sector: sectors.get(normalizeCode(p.code)) ?? p.sector,
    })),
    ignoredSales: replay.ignoredSales,
    cash: computeCash(transactions),
  };
}

// ── Plans de swing trading ───────────────────────────────────────────────────

/** Gain d'un plan soldé, hors frais ; `null` tant qu'il n'y a pas de prix de vente. */
export function swingGain(
  plan: { quantity: number; limitPrice: number; salePrice?: number | null }
): { gain: number; percent: number | null } | null {
  if (plan.salePrice === undefined || plan.salePrice === null) return null;
  const perShare = plan.salePrice - plan.limitPrice;
  return { gain: perShare * plan.quantity, percent: plan.limitPrice > 0 ? (perShare / plan.limitPrice) * 100 : null };
}

// ── Devises ──────────────────────────────────────────────────────────────────

/** Convertit un montant ; `getRate` renvoie « 1 EUR = ? devise ». */
export function convertCurrency(
  amount: number,
  from: string,
  to: string,
  getRate: (currency: string) => number
): number {
  return from === to ? amount : (amount / getRate(from)) * getRate(to);
}

/**
 * Liquidités de plusieurs portefeuilles, exprimées dans une même devise au taux du jour.
 * Chaque solde est calculé dans sa devise puis converti : additionner des mouvements
 * convertis à leurs taux historiques ne donnerait pas la valeur du solde.
 */
export function totalCash(
  portfolios: readonly { currency: string; cash: number }[],
  to: string,
  getRate: (currency: string) => number
): number {
  return portfolios.reduce((sum, p) => sum + convertCurrency(p.cash, p.currency || "EUR", to, getRate), 0);
}

// ── Valorisation ─────────────────────────────────────────────────────────────

interface ValuationContext {
  portfolioCurrency: string;
  /** « 1 EUR = ? devise », au taux du jour. */
  getRate: (currency: string) => number;
  /** Devise du cours en ligne d'un titre, si elle est connue (« GBp » à Londres). */
  quoteCurrency?: (code: string) => string | null | undefined;
}

/** Cours en ligne ramené dans la devise du titre : 500 pence pour un titre suivi en livres donnent 5. */
function quoteInPositionCurrency(p: Position, price: number, quoted: string | null | undefined, ctx: ValuationContext): number {
  const from = normalizeCurrency(quoted);
  const to = normalizeCurrency(p.currency || ctx.portfolioCurrency);
  if (!from || !to || from === to) return price;
  return Number((price * pairRate(from, to, ctx.getRate)).toFixed(6));
}

/**
 * Valorise une position au cours donné (en devise du titre).
 * `totalValue` et les plus-values latentes sont en devise du portefeuille ;
 * sans cours connu, elles restent indéfinies.
 */
export function valuePosition(p: Position, price: number | null | undefined, ctx: ValuationContext): Position {
  if (price === undefined || price === null || !Number.isFinite(price)) {
    return { ...p, currentPrice: undefined, totalValue: undefined, latentGainLoss: undefined, latentGainLossPercent: undefined, fxGain: undefined };
  }
  const currency = p.currency || ctx.portfolioCurrency;
  const totalValue = convertCurrency(p.quantity * price, currency, ctx.portfolioCurrency, ctx.getRate);
  const latentGainLoss = totalValue - p.totalCost;
  return {
    ...p,
    currentPrice: price,
    totalValue,
    latentGainLoss,
    latentGainLossPercent: p.totalCost > 0 ? (latentGainLoss / p.totalCost) * 100 : 0,
    fxGain: p.purchaseRate !== undefined && currency !== ctx.portfolioCurrency
      ? totalValue - p.quantity * price * p.purchaseRate
      : undefined,
  };
}

/** Positions au cours du jour : le cours saisi à la main prime sur le cours en ligne. */
export function valueCurrentPositions(
  positions: readonly Position[],
  quotes: Record<string, { price: number | null; currency?: string | null } | undefined>,
  ctx: ValuationContext
): Position[] {
  return positions.map(p => {
    const quote = quotes[normalizeCode(p.code)];
    const online = quote?.price != null ? quoteInPositionCurrency(p, quote.price, quote.currency, ctx) : undefined;
    return valuePosition(p, p.manualCurrentPrice ?? online ?? p.currentPrice, ctx);
  });
}

/**
 * Positions détenues à une date, valorisées au cours de cette date.
 * À une date passée, à défaut de cours enregistré, on prend le cours saisi à la main,
 * jamais le cours en ligne du jour. À partir d'aujourd'hui, le cours du jour s'applique.
 * @param ctx son `getRate` doit donner les taux de cette même date
 * @param current positions du jour déjà valorisées par `valueCurrentPositions`
 */
export function valuePositionsAt(
  transactions: readonly Transaction[],
  current: readonly Position[],
  date: string,
  today: string,
  historicalPrices: Record<string, number>,
  ctx: ValuationContext
): Position[] {
  return replayByPortfolio(transactions, date).positions.map(p => {
    const code = normalizeCode(p.code);
    const existing = current.find(c => normalizeCode(c.code) === code && c.portfolioId === p.portfolioId);
    const recorded = historicalPrices[code];
    const historical = recorded === undefined
      ? undefined
      : quoteInPositionCurrency(p, recorded, ctx.quoteCurrency?.(code), ctx);
    const price = date >= today
      ? existing?.currentPrice ?? historical
      : historical ?? existing?.manualCurrentPrice;
    const held = existing ? { ...existing, quantity: p.quantity, totalCost: p.totalCost, pru: p.pru, purchaseRate: p.purchaseRate } : p;
    return valuePosition(held, price, ctx);
  });
}

/** Valeur d'une position dans les totaux : sans cours connu, elle compte pour son coût, pas pour zéro. */
export function marketValue(p: Pick<Position, "totalValue" | "totalCost">): number {
  return p.totalValue ?? p.totalCost;
}

export interface PortfolioTotals {
  invested: number;
  marketValue: number;
  latentGainLoss: number;
  latentGainLossPercent: number;
  /** Titres + liquidités. */
  total: number;
}

export function portfolioTotals(positions: readonly Position[], cash: number): PortfolioTotals {
  const invested = positions.reduce((sum, p) => sum + p.totalCost, 0);
  const value = positions.reduce((sum, p) => sum + marketValue(p), 0);
  return {
    invested,
    marketValue: value,
    latentGainLoss: value - invested,
    latentGainLossPercent: invested > 0 ? ((value - invested) / invested) * 100 : 0,
    total: value + cash,
  };
}

// Les positions en base ne gardent pas les taux : on les retrouve en rejouant les transactions.

const saleKey = (p: ClosedPosition) => `${normalizeCode(p.code)}|${toIsoDate(p.saleDate)}|${p.quantity}`;

/** Associe chaque clôture à celle du rejeu. File par clé : deux ventes du même titre le même jour restent distinctes. */
function saleMatcher(replayed: readonly ClosedPosition[]): (p: ClosedPosition) => ClosedPosition | undefined {
  const sales = new Map<string, ClosedPosition[]>();
  for (const p of replayed) sales.set(saleKey(p), [...(sales.get(saleKey(p)) ?? []), p]);
  return p => sales.get(saleKey(p))?.shift();
}

/** Ajoute aux données d'UN portefeuille le taux d'achat moyen et la part du change dans les gains réalisés. */
export function withFxDetails<T extends { transactions: Transaction[]; positions: Position[]; closedPositions: ClosedPosition[] }>(data: T): T {
  const replay = replayTransactions(data.transactions);
  const rates = new Map(replay.positions.map(p => [normalizeCode(p.code), p.purchaseRate]));
  const matchSale = saleMatcher(replay.closedPositions);
  return {
    ...data,
    positions: data.positions.map(p => ({ ...p, purchaseRate: rates.get(normalizeCode(p.code)) })),
    closedPositions: data.closedPositions.map(p => ({ ...p, fxGain: matchSale(p)?.fxGain })),
  };
}

/** Exprime en EUR une transaction d'un portefeuille en devise, au taux donné. */
export function transactionToEur<T extends Transaction>(t: T, toEur: number): T {
  return {
    ...t,
    conversionRate: (t.conversionRate || 1) * toEur,
    fees: (t.fees || 0) * toEur,
    tff: (t.tff || 0) * toEur,
    ...(t.tax !== undefined ? { tax: t.tax * toEur } : {}),
    ...(t.foreignTax != null ? { foreignTax: t.foreignTax * toEur } : {}),
  };
}

/**
 * Exprime en EUR les données d'un portefeuille en devise.
 * Coûts et plus-values : taux historique de chaque transaction (`portfolioToEurRate`).
 * Stop loss, et lignes sans transaction correspondante : taux du jour.
 * @param rate 1 EUR = ? devise du portefeuille
 */
export function portfolioToEur(
  data: { transactions: Transaction[]; positions: Position[]; closedPositions: ClosedPosition[] },
  rate: number
): { transactions: Transaction[]; positions: Position[]; closedPositions: ClosedPosition[] } {
  const transactions = data.transactions.map(t => transactionToEur(t, t.portfolioToEurRate ?? 1 / rate));
  const replay = replayTransactions(transactions);

  const replayed = new Map(replay.positions.map(p => [normalizeCode(p.code), p]));
  const positions = data.positions.map(p => {
    const converted = replayed.get(normalizeCode(p.code));
    const totalCost = converted?.totalCost ?? p.totalCost / rate;
    return {
      ...p,
      totalCost,
      purchaseRate: converted?.purchaseRate,
      pru: p.quantity > 0 ? totalCost / p.quantity : p.pru / rate,
      ...(p.stopLoss !== undefined ? { stopLoss: p.stopLoss / rate } : {}),
    };
  });

  const matchSale = saleMatcher(replay.closedPositions);
  const closedPositions = data.closedPositions.map(p => {
    const converted = matchSale(p);
    if (converted) return { ...converted, name: p.name, sector: p.sector };
    return {
      ...p,
      pru: p.pru / rate,
      averageSalePrice: p.averageSalePrice / rate,
      totalPurchase: p.totalPurchase / rate,
      totalSale: p.totalSale / rate,
      gainLoss: p.gainLoss / rate,
      dividends: (p.dividends || 0) / rate,
      fxGain: undefined,
    };
  });

  return { transactions, positions, closedPositions };
}
