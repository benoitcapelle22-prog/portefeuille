/**
 * importPlan.ts — Calcule ce qu'un import CSV doit écrire, sans rien écrire.
 *
 * Les positions sont rejouées depuis les transactions pour les titres du fichier.
 * Relancer un import interrompu termine donc le travail au lieu de le doubler.
 */
import type { DBTransaction, DBPosition, DBClosedPosition } from "../db";

// Tolérance d'arrondi sur les quantités fractionnées (0,7 + 0,1 = 0,7999… en calcul flottant)
export const QUANTITY_TOLERANCE = 1e-6;

export const normalizeCode = (code?: string): string => (code || "").trim().toUpperCase();

// Date DD/MM/YYYY ou YYYY-MM-DD
const parseDate = (d: string): number => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d);
  return new Date(m ? `${m[3]}-${m[2]}-${m[1]}` : d).getTime();
};

type NewTransaction = Omit<DBTransaction, "id" | "portfolioId">;
type Movement = Omit<DBTransaction, "portfolioId">;

// Deux lignes identiques sur ces champs décrivent la même opération
const contentKey = (t: NewTransaction): string => [
  parseDate(t.date), normalizeCode(t.code), t.type,
  (t.quantity || 0).toFixed(4), (t.unitPrice || 0).toFixed(4), (t.fees || 0).toFixed(2),
].join("|");

/** Retire les lignes déjà enregistrées. Deux lignes identiques du fichier comptent pour deux opérations. */
export function splitAlreadyImported<T extends NewTransaction>(rows: T[], existing: NewTransaction[]) {
  const remaining = new Map<string, number>();
  existing.forEach(t => remaining.set(contentKey(t), (remaining.get(contentKey(t)) ?? 0) + 1));

  const toAdd: T[] = [];
  let skipped = 0;
  for (const row of rows) {
    const key = contentKey(row);
    const count = remaining.get(key) ?? 0;
    if (count > 0) { remaining.set(key, count - 1); skipped++; }
    else toAdd.push(row);
  }
  return { toAdd, skipped };
}

export interface OversizedSale { transaction: Movement; held: number }

/** Rejoue achats et ventes. Une vente supérieure à la quantité détenue est signalée et ignorée. */
function replay(transactions: Movement[], portfolioId: string) {
  const positions = new Map<string, DBPosition>();
  const closed: DBClosedPosition[] = [];
  const oversized: OversizedSale[] = [];
  const firstPurchase = new Map<string, string>();

  const movements = transactions
    .filter(t => (t.type === "achat" || t.type === "vente") && t.quantity > 0)
    .sort((a, b) => parseDate(a.date) - parseDate(b.date)
      || Number(a.type === "vente") - Number(b.type === "vente"));

  for (const t of movements) {
    const code = normalizeCode(t.code);
    const amount = t.quantity * t.unitPrice * (t.conversionRate || 1);
    const costs = (t.fees || 0) + (t.tff || 0);
    const pos = positions.get(code);

    if (t.type === "achat") {
      if (!firstPurchase.has(code)) firstPurchase.set(code, t.date);
      const quantity = (pos?.quantity ?? 0) + t.quantity;
      const totalCost = (pos?.totalCost ?? 0) + amount + costs;
      positions.set(code, {
        ...(pos ?? { portfolioId, code: t.code, name: t.name, currency: t.currency, sector: t.sector }),
        quantity, totalCost, pru: totalCost / quantity,
      } as DBPosition);
      continue;
    }

    if (!pos || t.quantity - pos.quantity > QUANTITY_TOLERANCE) {
      oversized.push({ transaction: t, held: pos?.quantity ?? 0 });
      continue;
    }

    const totalSale = amount - costs;
    const totalPurchase = t.quantity * pos.pru;
    const gainLoss = totalSale - totalPurchase;
    const purchaseDate = firstPurchase.get(code)!;
    const dividends = transactions
      .filter(d => d.type === "dividende" && normalizeCode(d.code) === code
        && parseDate(d.date) >= parseDate(purchaseDate) && parseDate(d.date) <= parseDate(t.date))
      .reduce((sum, d) => sum + d.unitPrice * d.quantity * (d.conversionRate || 1) - (d.tax || 0), 0);
    closed.push({
      portfolioId, code: t.code, name: t.name, purchaseDate, saleDate: t.date,
      quantity: t.quantity, pru: pos.pru, averageSalePrice: totalSale / t.quantity,
      totalPurchase, totalSale, gainLoss, gainLossPercent: (gainLoss / totalPurchase) * 100,
      dividends, sector: pos.sector,
    });

    const quantity = pos.quantity - t.quantity;
    if (quantity <= QUANTITY_TOLERANCE) positions.delete(code);
    else positions.set(code, { ...pos, quantity, totalCost: pos.totalCost - totalPurchase });
  }

  return { positions, closed, oversized };
}

/** Ventes qui dépassent la quantité détenue dans `after` alors qu'elles passaient, ou n'existaient pas, dans `before`. */
export function findNewOversizedSales(before: Movement[], after: Movement[]): OversizedSale[] {
  const known = new Set(replay(before, "").oversized.map(o => o.transaction.id));
  return replay(after, "").oversized.filter(o => !known.has(o.transaction.id));
}

export const describeOversizedSale = ({ transaction: t, held }: OversizedSale): string =>
  `vente de ${t.quantity} ${normalizeCode(t.code)} le ${t.date}, ${held} détenue(s) à cette date`;

export interface ImportPlan {
  toAdd: DBTransaction[];
  skipped: number;
  allTransactions: DBTransaction[];
  positions: DBPosition[];
  positionCodesToDelete: string[];
  closedToAdd: DBClosedPosition[];
  closedIdsToDelete: string[];
}

export function buildImportPlan(
  portfolioId: string,
  rows: NewTransaction[],
  existing: { transactions: DBTransaction[]; positions: DBPosition[]; closedPositions: DBClosedPosition[] },
): ImportPlan {
  const { toAdd: newRows, skipped } = splitAlreadyImported(rows, existing.transactions);
  const toAdd: DBTransaction[] = newRows.map(r => ({ ...r, id: crypto.randomUUID(), portfolioId }));
  const allTransactions = [...existing.transactions, ...toAdd];

  const oversized = findNewOversizedSales(existing.transactions, allTransactions);
  if (oversized.length > 0) {
    throw new Error(
      "vente supérieure à la quantité détenue. Rien n'a été enregistré.\n"
      + oversized.map(o => `- ${describeOversizedSale(o)}`).join("\n"));
  }

  // Seuls les titres présents dans le fichier sont recalculés
  const codes = new Set(rows.map(r => normalizeCode(r.code)));
  const inFile = (x: { code: string }) => codes.has(normalizeCode(x.code));
  const result = replay(allTransactions.filter(inFile), portfolioId);

  // On reprend l'identité de la position existante, son stop loss et son cours manuel
  const current = new Map(existing.positions.filter(inFile).map(p => [normalizeCode(p.code), p]));
  const positions = [...result.positions].map(([code, p]) => {
    const old = current.get(code);
    return old
      ? { ...old, quantity: p.quantity, totalCost: p.totalCost, pru: p.pru }
      : { ...p, id: crypto.randomUUID() };
  });

  return {
    toAdd, skipped, allTransactions, positions,
    // Une position sans aucun achat enregistré ne peut pas être rejouée : on la garde
    positionCodesToDelete: [...current]
      .filter(([code]) => !result.positions.has(code)
        && allTransactions.some(t => t.type === "achat" && normalizeCode(t.code) === code))
      .map(([, p]) => p.code),
    closedToAdd: result.closed.map(c => ({ ...c, id: crypto.randomUUID() })),
    closedIdsToDelete: existing.closedPositions.filter(inFile).map(c => c.id!),
  };
}
