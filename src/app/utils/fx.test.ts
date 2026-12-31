import { describe, expect, it } from "vitest";
import { normalizeCurrency, pairRate, rateOn, rateToInput } from "./fx";
import { portfolioToEur, replayTransactions, valueCurrentPositions, valuePositionsAt, withFxDetails, buildPortfolioState } from "./positions";
import { completeImportedRows, datesNeedingRates } from "./importPlan";

const table = { "2024-03-08": { USD: 1.1, GBP: 0.85 }, "2024-12-31": { USD: 1.25, GBP: 0.8 } };
const today: Record<string, number> = { EUR: 1, USD: 1.25, GBP: 0.8, GBX: 80 };
const ctx = { portfolioCurrency: "EUR", getRate: (c: string) => today[c] };
const buy = (extra: any = {}) => ({
  id: crypto.randomUUID(), date: "2024-03-08", code: "AAPL", name: "Apple", type: "achat", quantity: 10, unitPrice: 100,
  fees: 0, tff: 0, currency: "USD", conversionRate: 1 / 1.1, ...extra,
}) as any;

describe("taux de change", () => {
  it("distingue les pence de Yahoo (GBp) des livres (GBP)", () => {
    expect(["GBp", "GBX", "GBP", "usd", "HKD", null].map(normalizeCurrency)).toEqual(["GBX", "GBX", "GBP", "USD", null, null]);
  });
  it("reprend le dernier taux publié avant un week-end, jamais un taux postérieur ou trop ancien", () => {
    expect(rateOn(table, "2024-03-10", "USD")).toBe(1.1);
    expect(rateOn(table, "2024-03-07", "USD")).toBeUndefined();
    expect(rateOn(table, "2024-03-30", "USD")).toBeUndefined();
    expect(rateOn(table, "2024-03-08", "GBX")).toBeCloseTo(85);
    expect(rateOn(table, "1990-01-01", "EUR")).toBe(1);
  });
  it("reste précis pour les petites valeurs", () => {
    expect(pairRate("USD", "GBP", ctx.getRate)).toBeCloseTo(0.64);
    expect(rateToInput(1 / 162.37)).toBe("0.00615877");
  });
});

describe("part du change", () => {
  it("sépare le gain du titre et celui du change", () => {
    const { positions } = replayTransactions([buy()]);
    const [p] = valueCurrentPositions(positions, { AAPL: { price: 120, currency: "USD" } }, ctx);
    expect(p.totalValue).toBeCloseTo(960);
    expect(p.latentGainLoss).toBeCloseTo(50.91, 2);
    expect(p.fxGain).toBeCloseTo(-130.91, 2);
  });
  it("suit le taux moyen après une vente partielle et un rachat", () => {
    const { positions, closedPositions } = replayTransactions([
      buy({ conversionRate: 0.9 }),
      buy({ id: "v", type: "vente", date: "2024-04-01", quantity: 5, unitPrice: 110, conversionRate: 0.8 }),
      buy({ id: "b", date: "2024-05-01", quantity: 5, conversionRate: 0.7 }),
    ]);
    expect(closedPositions[0].fxGain).toBeCloseTo(5 * 110 * -0.1);
    expect(positions[0].purchaseRate).toBeCloseTo(0.8);
  });
  it("ne donne rien si les achats mélangent deux devises", () => {
    expect(replayTransactions([buy(), buy({ currency: "EUR", conversionRate: 1 })]).positions[0].purchaseRate).toBeUndefined();
  });
  it("retrouve le détail pour les données lues en base, et en EUR dans la vue consolidée", () => {
    const transactions = [buy({ conversionRate: 1, portfolioToEurRate: 0.9 })];
    const stored = { ...buildPortfolioState(transactions, { positions: [], closedPositions: [] }).positions[0], purchaseRate: undefined };
    const data = { transactions, positions: [stored], closedPositions: [] };
    expect(withFxDetails(data).positions[0].purchaseRate).toBe(1);
    const [p] = valueCurrentPositions(portfolioToEur(data, 1.25).positions, { AAPL: { price: 100 } }, ctx);
    expect(p.fxGain).toBeCloseTo(-100);
  });
});

describe("cours de Londres et dates passées", () => {
  it("convertit un cours en pence pour un titre suivi en livres", () => {
    const { positions } = replayTransactions([buy({ code: "VOD.L", unitPrice: 5, currency: "GBP", conversionRate: 1.25 })]);
    const [p] = valueCurrentPositions(positions, { "VOD.L": { price: 500, currency: "GBp" } }, ctx);
    expect(p.currentPrice).toBe(5);
    expect(p.totalValue).toBeCloseTo(62.5);
  });
  it("valorise une date passée au taux de cette date", () => {
    const at = { ...ctx, getRate: (c: string) => rateOn(table, "2024-03-08", c)! };
    const [p] = valuePositionsAt([buy()], [], "2024-03-08", "2024-12-31", { AAPL: 110 }, at);
    expect(p.totalValue).toBeCloseTo(1000);
    expect(p.fxGain).toBeCloseTo(0);
  });
});

describe("import CSV", () => {
  const row = (extra: any = {}) => { const { id, ...r } = buy({ conversionRate: undefined, ...extra }); return r; };
  it("complète le taux absent, ou laissé à 1, avec celui de la date", () => {
    const rows = [row(), row({ conversionRate: 1 }), row({ conversionRate: 0.92 }), row({ currency: undefined })];
    expect(datesNeedingRates(rows, "EUR")).toEqual(["2024-03-08", "2024-03-08"]);
    const { transactions, ratesFilled } = completeImportedRows(rows, "EUR", table);
    expect(transactions.map(t => t.conversionRate)).toEqual([1 / 1.1, 1 / 1.1, 0.92, 1]);
    expect(transactions[3].currency).toBe("EUR");
    expect(ratesFilled).toBe(2);
  });
  it("sans colonne devise, prend celle du portefeuille", () => {
    const { transactions } = completeImportedRows([row({ currency: undefined })], "USD", table);
    expect([transactions[0].currency, transactions[0].conversionRate]).toEqual(["USD", 1]);
    expect(transactions[0].portfolioToEurRate).toBeCloseTo(1 / 1.1);
  });
  it("refuse une devise inconnue ou un taux introuvable", () => {
    expect(() => completeImportedRows([row({ currency: "HKD" })], "EUR", table)).toThrow(/HKD/);
    expect(() => completeImportedRows([row({ date: "2020-01-02" })], "EUR", table)).toThrow(/USD du 2020-01-02/);
  });
});
