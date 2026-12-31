/**
 * Calcul unique des positions, plus-values et liquidités.
 *
 * Tous les écrans passent par ce module : ne jamais recopier ces formules dans
 * un composant. Aucune dépendance à React ni à Supabase, pour rester testable.
 *
 * Conventions :
 *  - `unitPrice` est en devise du titre ; `conversionRate` = 1 devise du titre → devise du portefeuille ;
 *  - `fees`, `tff` et `tax` sont saisis en devise du portefeuille : ils ne sont jamais reconvertis ;
 *  - dépôts, retraits, frais et intérêts portent leur montant dans `unitPrice`, en devise du portefeuille.
 */

import type { Transaction } from "../components/TransactionForm";
import type { Position } from "../components/CurrentPositions";
import type { ClosedPosition } from "../components/ClosedPositions";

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
    default:          return t.unitPrice;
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
      });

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
}

/**
 * Valorise une position au cours donné (en devise du titre).
 * `totalValue` et les plus-values latentes sont en devise du portefeuille ;
 * sans cours connu, elles restent indéfinies.
 */
export function valuePosition(p: Position, price: number | null | undefined, ctx: ValuationContext): Position {
  if (price === undefined || price === null || !Number.isFinite(price)) {
    return { ...p, currentPrice: undefined, totalValue: undefined, latentGainLoss: undefined, latentGainLossPercent: undefined };
  }
  const totalValue = convertCurrency(p.quantity * price, p.currency || ctx.portfolioCurrency, ctx.portfolioCurrency, ctx.getRate);
  const latentGainLoss = totalValue - p.totalCost;
  return {
    ...p,
    currentPrice: price,
    totalValue,
    latentGainLoss,
    latentGainLossPercent: p.totalCost > 0 ? (latentGainLoss / p.totalCost) * 100 : 0,
  };
}

/** Positions au cours du jour : le cours saisi à la main prime sur le cours en ligne. */
export function valueCurrentPositions(
  positions: readonly Position[],
  quotes: Record<string, { price: number | null } | undefined>,
  ctx: ValuationContext
): Position[] {
  return positions.map(p =>
    valuePosition(p, p.manualCurrentPrice ?? quotes[normalizeCode(p.code)]?.price ?? p.currentPrice, ctx)
  );
}

/**
 * Positions détenues à une date, valorisées au cours de cette date.
 * À une date passée, à défaut de cours enregistré, on prend le cours saisi à la main,
 * jamais le cours en ligne du jour. À partir d'aujourd'hui, le cours du jour s'applique.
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
    const historical = historicalPrices[code];
    const price = date >= today
      ? existing?.currentPrice ?? historical
      : historical ?? existing?.manualCurrentPrice;
    const held = existing ? { ...existing, quantity: p.quantity, totalCost: p.totalCost, pru: p.pru } : p;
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

/** Exprime en EUR une transaction d'un portefeuille en devise, au taux donné. */
export function transactionToEur<T extends Transaction>(t: T, toEur: number): T {
  if (t.type === "depot" || t.type === "retrait" || t.type === "frais" || t.type === "interets") {
    return { ...t, unitPrice: t.unitPrice * toEur };
  }
  return {
    ...t,
    conversionRate: (t.conversionRate || 1) * toEur,
    fees: (t.fees || 0) * toEur,
    tff: (t.tff || 0) * toEur,
    ...(t.tax !== undefined ? { tax: t.tax * toEur } : {}),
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

  const costs = new Map(replay.positions.map(p => [normalizeCode(p.code), p.totalCost]));
  const positions = data.positions.map(p => {
    const totalCost = costs.get(normalizeCode(p.code)) ?? p.totalCost / rate;
    return {
      ...p,
      totalCost,
      pru: p.quantity > 0 ? totalCost / p.quantity : p.pru / rate,
      ...(p.stopLoss !== undefined ? { stopLoss: p.stopLoss / rate } : {}),
    };
  });

  // File par clé : deux ventes du même titre le même jour restent distinctes.
  const saleKey = (p: ClosedPosition) => `${normalizeCode(p.code)}|${toIsoDate(p.saleDate)}|${p.quantity}`;
  const sales = new Map<string, ClosedPosition[]>();
  for (const p of replay.closedPositions) {
    sales.set(saleKey(p), [...(sales.get(saleKey(p)) ?? []), p]);
  }
  const closedPositions = data.closedPositions.map(p => {
    const converted = sales.get(saleKey(p))?.shift();
    if (converted) return { ...converted, name: p.name, sector: p.sector };
    return {
      ...p,
      pru: p.pru / rate,
      averageSalePrice: p.averageSalePrice / rate,
      totalPurchase: p.totalPurchase / rate,
      totalSale: p.totalSale / rate,
      gainLoss: p.gainLoss / rate,
      dividends: (p.dividends || 0) / rate,
    };
  });

  return { transactions, positions, closedPositions };
}
