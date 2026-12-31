import { test } from "vitest";
import assert from "node:assert/strict";
import { buildImportPlan, findNewOversizedSales } from "../src/app/utils/importPlan";
import { buildPortfolioState } from "../src/app/utils/positions";

const row = (date: string, type: string, quantity: number, unitPrice: number, code = "AAA") =>
  ({ date, type, quantity, unitPrice, code, name: code, fees: 0, tff: 0, currency: "EUR", conversionRate: 1 }) as any;
const empty = { transactions: [], positions: [], closedPositions: [] };
const file = [row("2024-01-01", "achat", 10, 100), row("2024-02-01", "vente", 4, 120)];

test("importe les lignes et calcule positions et clôtures", () => {
  const plan = buildImportPlan("p", file, empty);
  assert.equal(plan.toAdd.length, 2);
  assert.equal(plan.positions[0].quantity, 6);
  assert.equal(plan.positions[0].totalCost, 600);
  assert.equal(plan.closedToAdd[0].gainLoss, 80);
});

test("un nouvel essai après interruption n'ajoute rien et termine les positions", () => {
  const first = buildImportPlan("p", file, empty);
  const retry = buildImportPlan("p", file, { ...empty, transactions: first.toAdd });
  assert.equal(retry.toAdd.length, 0);
  assert.equal(retry.skipped, 2);
  assert.equal(retry.positions[0].quantity, 6);
  assert.equal(retry.closedToAdd.length, 1);
});

test("deux lignes identiques du fichier restent deux opérations", () => {
  const twice = [file[0], file[0]];
  const first = buildImportPlan("p", twice, empty);
  assert.equal(first.toAdd.length, 2);
  assert.equal(buildImportPlan("p", twice, { ...empty, transactions: first.toAdd }).toAdd.length, 0);
  assert.equal(buildImportPlan("p", twice, { ...empty, transactions: [first.toAdd[0]] }).toAdd.length, 1);
});

test("refuse une vente supérieure à la quantité détenue", () => {
  assert.throws(() => buildImportPlan("p", [file[0], row("2024-02-01", "vente", 15, 120)], empty), /vente de 15 AAA/);
  assert.throws(() => buildImportPlan("p", [row("2024-02-01", "vente", 1, 120)], empty), /0 détenue/);
});

test("une vente trop grande déjà en base ne bloque pas un import sans rapport", () => {
  const old = { ...row("2024-02-01", "vente", 15, 1, "OLD"), id: "old", portfolioId: "p" };
  assert.equal(buildImportPlan("p", file, { ...empty, transactions: [old] }).toAdd.length, 2);
  assert.deepEqual(findNewOversizedSales([old], [old]), []);
});

test("garde le stop loss et ne touche pas aux autres titres", () => {
  const buy = { ...row("2023-01-01", "achat", 5, 100), id: "t", portfolioId: "p" };
  const pos = (code: string) => ({ id: code, portfolioId: "p", code, name: code, quantity: 5, totalCost: 500, pru: 100, currency: "EUR", stopLoss: 80 }) as any;
  const plan = buildImportPlan("p", file, { ...empty, transactions: [buy], positions: [pos("AAA"), pos("BBB")] });
  assert.equal(plan.positions.length, 1);
  assert.deepEqual([plan.positions[0].id, plan.positions[0].stopLoss, plan.positions[0].quantity], ["AAA", 80, 11]);
  assert.deepEqual(plan.positionCodesToDelete, []);
});

test("vendre toutes les fractions clôt la position", () => {
  const plan = buildImportPlan("p", [row("2024-01-01", "achat", 0.7, 10), row("2024-01-02", "achat", 0.1, 10), row("2024-02-01", "vente", 0.8, 10)], empty);
  assert.equal(plan.positions.length, 0);
  assert.equal(plan.closedToAdd.length, 1);
});

test("une vente antidatée est contrôlée à sa date, et protège les ventes suivantes", () => {
  const db = (r: any, id: string) => ({ ...r, id, portfolioId: "p" });
  const before = [db(row("2024-03-01", "achat", 10, 100), "a"), db(row("2024-06-01", "vente", 8, 120), "v")];
  const early = findNewOversizedSales(before, [...before, db(row("2024-02-01", "vente", 1, 100), "x")]);
  assert.deepEqual(early.map(t => [t.id, t.held]), [["x", 0]]);
  const middle = findNewOversizedSales(before, [...before, db(row("2024-04-01", "vente", 5, 100), "y")]);
  assert.deepEqual(middle.map(t => [t.id, t.held]), [["v", 5]]);
});

test("l'import et le recalcul complet donnent les mêmes montants, dividendes nets compris", () => {
  const rows = [
    { ...row("2024-01-01", "achat", 10, 100), fees: 5, tff: 3, conversionRate: 0.9 },
    { ...row("2024-01-15", "dividende", 10, 2), tax: 4, conversionRate: 0.9 },
    { ...row("2024-02-01", "vente", 4, 120), fees: 5, conversionRate: 0.95 },
  ];
  const plan = buildImportPlan("p", rows, empty);
  const state = buildPortfolioState(plan.allTransactions, { positions: [], closedPositions: [] });
  assert.equal(plan.positions[0].totalCost, state.positions[0].totalCost);
  assert.equal(plan.closedToAdd[0].gainLoss, state.closedPositions[0].gainLoss);
  assert.equal(plan.closedToAdd[0].dividends, 14);
});
