import { describe, expect, it } from "vitest";
import { normalizeCurrency, pairRate, rateOn, rateToInput } from "./fx";
import { cashBalances, computeCash, exchangeTransactions, isExchange, transactionToEur, transactionTotal, portfolioToEur, replayTransactions, valueCurrentPositions, valuePositionsAt, withFxDetails, buildPortfolioState } from "./positions";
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

describe("soldes par devise", () => {
  const settings = { currency: "EUR", cashByCurrencySince: "2024-01-01" };
  const cash = (type: string, amount: number, currency: string, conversionRate = 1, date = "2024-02-01") =>
    buy({ type, code: "CASH", quantity: 1, unitPrice: amount, currency, conversionRate, date });
  const rounded = (txs: any[], s: any = settings, upTo?: string) =>
    Object.fromEntries(cashBalances(txs, s, upTo).map(b => [b.currency, Math.round(b.cash * 100) / 100]));

  it("règle achats, ventes et dividendes dans la devise du titre, frais et impôt compris", () => {
    const change = exchangeTransactions({ date: "2024-02-02", from: "EUR", sold: 1000, to: "USD", bought: 1100 }, "EUR", 1);
    const txs = [cash("depot", 5000, "EUR"), ...change, buy({ fees: 10 }),
      buy({ type: "dividende", quantity: 10, unitPrice: 1, tax: 2, date: "2024-05-01", conversionRate: 0.8 })] as any[];
    // 1100 - (1000 + 10 € à 1,10) + (10 - 2 € à 1,25)
    expect(rounded(txs)).toEqual({ EUR: 4000, USD: 96.5 });
    expect(rounded(txs, settings, "2024-02-02")).toEqual({ EUR: 4000, USD: 1100 });
  });
  it("convertit tout quand le compte n'a pas de soldes par devise, et avant leur activation", () => {
    const txs = [cash("depot", 5000, "EUR"), buy()];
    expect(rounded(txs, { currency: "EUR" })).toEqual({ EUR: 4090.91 });
    expect(rounded(txs, { currency: "EUR", cashByCurrencySince: "2024-06-01" })).toEqual({ EUR: 4090.91 });
    expect(rounded([buy()], { currency: "EUR" }).EUR).toBeCloseTo(computeCash([buy()]), 2);
  });
  it("tient les pence de Londres dans le solde en livres", () => {
    expect(rounded([buy({ quantity: 100, unitPrice: 75, currency: "GBX", conversionRate: 0.0125 })])).toEqual({ EUR: 0, GBP: -75 });
  });
  it("un change garde la même valeur des deux côtés, au taux obtenu", () => {
    const rows = exchangeTransactions({ date: "2024-02-02", from: "USD", sold: 100, to: "GBP", bought: 78 }, "EUR", 0.9) as any[];
    expect(rows.every(isExchange)).toBe(true);
    expect(rows[0].code).toBe(rows[1].code);
    expect(computeCash(rows)).toBeCloseTo(0);
    expect(rounded(rows)).toEqual({ EUR: 0, USD: -100, GBP: 78 });
  });
  it("un dépôt en devise vaut son montant converti, y compris en vue consolidée", () => {
    const deposit = cash("depot", 100, "USD", 0.8);
    expect(computeCash([deposit])).toBeCloseTo(80);
    expect(transactionTotal(transactionToEur(cash("depot", 100, "USD"), 0.8))).toBeCloseTo(80);
  });
});
