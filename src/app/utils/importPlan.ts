/**
 * importPlan.ts — Calcule ce qu'un import CSV doit écrire, sans rien écrire.
 *
 * Les positions sont rejouées depuis les transactions pour les titres du fichier.
 * Relancer un import interrompu termine donc le travail au lieu de le doubler.
 */
import type { DBTransaction, DBPosition, DBClosedPosition } from "../db";
import type { Transaction } from "../components/TransactionForm";
import { buildPortfolioState, normalizeCode, replayTransactions, type IgnoredSale } from "./positions";

// Date DD/MM/YYYY ou YYYY-MM-DD
const parseDate = (d: string): number => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d);
  return new Date(m ? `${m[3]}-${m[2]}-${m[1]}` : d).getTime();
};

type NewTransaction = Omit<DBTransaction, "id" | "portfolioId">;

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

/** Ventes qui dépassent la quantité détenue dans `after` alors qu'elles passaient, ou n'existaient pas, dans `before`. */
export function findNewOversizedSales(before: readonly Transaction[], after: readonly Transaction[]): IgnoredSale[] {
  const known = new Set(replayTransactions(before).ignoredSales.map(t => t.id));
  return replayTransactions(after).ignoredSales.filter(t => !known.has(t.id));
}

export const describeOversizedSale = (t: IgnoredSale): string =>
  `vente de ${t.quantity} ${normalizeCode(t.code)} le ${t.date}, ${t.held} détenue(s) à cette date`;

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
  const currentPositions = existing.positions.filter(inFile);
  const currentClosed = existing.closedPositions.filter(inFile);
  const result = buildPortfolioState(allTransactions.filter(inFile), {
    positions: currentPositions, closedPositions: currentClosed,
  });
  const openCodes = new Set(result.positions.map(p => normalizeCode(p.code)));

  // On reprend l'identité de la position existante, son stop loss et son cours manuel
  const current = new Map(currentPositions.map(p => [normalizeCode(p.code), p]));
  const positions: DBPosition[] = result.positions.map(p => {
    const old = current.get(normalizeCode(p.code));
    return old
      ? { ...old, quantity: p.quantity, totalCost: p.totalCost, pru: p.pru, sector: p.sector }
      : { ...p, id: crypto.randomUUID(), portfolioId };
  });

  return {
    toAdd, skipped, allTransactions, positions,
    // Une position sans aucun achat enregistré ne peut pas être rejouée : on la garde
    positionCodesToDelete: [...current]
      .filter(([code]) => !openCodes.has(code)
        && allTransactions.some(t => t.type === "achat" && normalizeCode(t.code) === code))
      .map(([, p]) => p.code),
    closedToAdd: result.closedPositions.map(c => ({ ...c, id: crypto.randomUUID(), portfolioId })),
    closedIdsToDelete: currentClosed.map(c => c.id!),
  };
}
