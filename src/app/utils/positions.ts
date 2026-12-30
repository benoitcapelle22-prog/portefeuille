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
const QUANTITY_TOLERANCE = 1e-6;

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

export interface Replay {
  positions: Position[];
  closedPositions: ClosedPosition[];
  /** Ventes sans quantité suffisante en face : elles ne modifient aucune position. */
  ignoredSales: Transaction[];
}

/**
 * Rejoue les transactions d'UN portefeuille (PRU moyen pondéré).
 * Pour un mélange de portefeuilles, utiliser `replayByPortfolio`.
 */
export function replayTransactions(transactions: readonly Transaction[], upTo?: string): Replay {
  const open = new Map<string, Position>();
  const closedPositions: ClosedPosition[] = [];
  const ignoredSales: Transaction[] = [];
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
        ignoredSales.push(t);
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

/** Ventes qui manquent de quantité après une modification, mais pas avant. */
export function newlyIgnoredSales(before: readonly Transaction[], after: readonly Transaction[]): Transaction[] {
  const known = new Set(replayTransactions(before).ignoredSales.map(t => t.id));
  return replayTransactions(after).ignoredSales.filter(t => !known.has(t.id));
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
