import { describe, expect, it } from "vitest";
import type { Transaction } from "../components/TransactionForm";
import {
  addDays, annualize, benchmarkReturn, closeOn, computePerformance, externalFlows, findPriceIssues, maxDrawdown, neededPrices, periodStart,
  type PerformanceAccount, type PerformanceContext, type PriceSeries,
} from "./performance";

let nextId = 0;
function tx(type: Transaction["type"], date: string, quantity: number, unitPrice: number, extra: Partial<Transaction> = {}): Transaction {
  return {
    id: String(nextId++), type, date, quantity, unitPrice,
    code: type === "achat" || type === "vente" || type === "dividende" ? "AAA" : "CASH",
    name: "", fees: 0, tff: 0, currency: "EUR", conversionRate: 1, ...extra,
  };
}
const series = (currency: string, ...prices: [string, number][]): PriceSeries => ({ currency, prices: prices.map(([date, close]) => ({ date, close })) });
const account = (transactions: Transaction[], extra: Partial<PerformanceAccount> = {}): PerformanceAccount =>
  ({ id: "a", name: "Compte", settings: { currency: "EUR" }, transactions, positions: [], ...extra });
const context = (extra: Partial<PerformanceContext> = {}): PerformanceContext => ({
  currency: "EUR", today: "2024-12-31", getRateAt: () => () => 1,
  series: { AAA: series("EUR", ["2024-01-02", 100], ["2024-06-03", 110], ["2024-09-02", 121]) }, ...extra,
});

describe("computePerformance", () => {
  const buy = [tx("depot", "2024-01-02", 1, 1000), tx("achat", "2024-01-02", 10, 100)];

  it("suit le cours quand tout est investi", () => {
    expect(computePerformance([account(buy)], context())!.total).toBeCloseTo(0.21);
  });

  it("ne compte ni un dépôt comme un gain, ni un retrait comme une perte", () => {
    const perf = computePerformance([account([
      ...buy,
      tx("depot", "2024-07-01", 1, 11000), tx("achat", "2024-07-01", 100, 110),
      tx("vente", "2024-10-01", 50, 121), tx("retrait", "2024-10-01", 1, 6050),
    ])], context())!;
    expect(perf.total).toBeCloseTo(0.21);
    expect(perf.missingDeposits).toEqual([]);
  });

  it("supporte un retrait complet puis un nouveau départ", () => {
    const perf = computePerformance([account([
      ...buy, tx("vente", "2024-06-03", 10, 110), tx("retrait", "2024-06-03", 1, 1100),
      tx("depot", "2024-09-02", 1, 1210), tx("achat", "2024-09-02", 10, 121),
    ])], context())!;
    expect(perf.total).toBeCloseTo(0.1);
  });

  it("compte dividendes, frais et liquidités dormantes", () => {
    const perf = computePerformance([account([
      tx("depot", "2024-01-02", 1, 2000), tx("achat", "2024-01-02", 10, 100, { fees: 10 }),
      tx("dividende", "2024-05-02", 10, 2, { tax: 5 }), tx("frais", "2024-05-03", 1, 5),
    ])], context())!;
    expect(perf.total).toBeCloseTo((210 - 10 + 15 - 5) / 2000);
  });

  it("suppose les dépôts manquants et les signale", () => {
    const perf = computePerformance([account([tx("achat", "2024-01-02", 10, 100)])], context())!;
    expect(perf.total).toBeCloseTo(0.21);
    expect(perf.missingDeposits).toEqual([{ account: "Compte", amount: 1000, currency: "EUR" }]);
  });

  it("neutralise un virement entre deux comptes", () => {
    const perf = computePerformance([
      account([...buy, tx("vente", "2024-06-03", 10, 110), tx("retrait", "2024-06-03", 1, 1100)]),
      account([tx("depot", "2024-06-03", 1, 1100), tx("achat", "2024-06-03", 10, 110)], { id: "b" }),
    ], context())!;
    expect(perf.total).toBeCloseTo(0.21);
  });

  it("comprend l'effet du change, sans inventer de dépôt", () => {
    const rate = (date: string) => (date < "2024-06-01" ? 1 : 1.25);
    const ctx = context({ getRateAt: date => c => (c === "USD" ? rate(date) : 1), series: { AAA: series("USD", ["2024-01-02", 100]) } });
    const usd = { currency: "USD" as const };
    const perf = computePerformance([account(
      [tx("depot", "2024-01-02", 1, 1000, usd), tx("achat", "2024-07-01", 10, 100, usd)], { settings: { currency: "USD" } },
    )], ctx)!;
    expect(perf.total).toBeCloseTo(-0.2);
    expect(perf.missingDeposits).toEqual([]);
  });

  it("découpe par année et prend le cours du jour pour finir", () => {
    const ctx = context({ today: "2025-02-03" });
    const live = { code: "AAA", name: "", quantity: 10, totalCost: 1000, pru: 100, currency: "EUR" as const, currentPrice: 133.1 };
    const perf = computePerformance([account(buy, { positions: [live] })], ctx)!;
    expect(perf.years.map(y => [y.year, y.from, y.to])).toEqual([[2025, "2024-12-31", "2025-02-03"], [2024, "2024-01-01", "2024-12-31"]]);
    expect(perf.years[0].value).toBeCloseTo(0.1);
    expect(perf.years[1].value).toBeCloseTo(0.21);
  });

  it("ignore un dividende reçu sur un compte vidé", () => {
    const perf = computePerformance([account([
      ...buy, tx("vente", "2024-06-03", 10, 110), tx("retrait", "2024-06-03", 1, 1099.5), tx("dividende", "2024-07-01", 10, 3),
    ])], context())!;
    expect(perf.total).toBeCloseTo(0.1);
  });

  it("part de la valeur détenue quand la mesure commence plus tard", () => {
    const perf = computePerformance([account([tx("achat", "2023-05-02", 10, 10), ...buy.map(t => ({ ...t, date: "2024-01-03" }))])],
      context({ since: "2024-06-03", series: { AAA: series("EUR", ["2023-05-02", 10], ["2024-01-02", 100], ["2024-06-03", 110], ["2024-09-02", 121]) } }))!;
    expect(perf.points[0]).toEqual({ date: "2024-06-02", growth: 1 });
    expect(perf.total).toBeCloseTo(0.21);
    expect(perf.missingDeposits).toEqual([]);
  });

  it("ignore un compte vidé avant le début de la mesure", () => {
    const closed = [...buy, tx("vente", "2024-06-03", 10, 110), tx("retrait", "2024-06-03", 1, 1100)];
    expect(computePerformance([account(closed)], context({ since: "2024-09-01" }))).toBeNull();
    expect(neededPrices([{ transactions: closed }], "2024-12-31", "2024-09-01")).toEqual([]);
  });

  it("n'a rien à mesurer sans opération", () => {
    expect(computePerformance([account([])], context())).toBeNull();
  });
});

it("remplace un dépôt supposé par le dépôt saisi plus tard", () => {
  expect(externalFlows([tx("achat", "2024-01-02", 10, 100), tx("depot", "2024-01-04", 1, 1500)])).toEqual([
    { date: "2024-01-02", amount: 1000, assumed: 1000 }, { date: "2024-01-04", amount: 500, assumed: 0 },
  ]);
});

it("ne prend pas un change pour un dépôt", () => {
  expect(externalFlows([
    tx("depot", "2024-01-02", 1, 1000),
    tx("retrait", "2024-01-03", 1, 500, { code: "CHANGE-1" }), tx("depot", "2024-01-03", 1, 550, { code: "CHANGE-1", currency: "USD", conversionRate: 500 / 550 }),
  ])).toHaveLength(1);
});

it("prend le dernier cours connu", () => {
  const s = series("EUR", ["2024-01-02", 1], ["2024-01-05", 2]);
  expect(["2024-01-01", "2024-01-02", "2024-01-04", "2024-02-01"].map(d => closeOn(s, d))).toEqual([undefined, 1, 1, 2]);
});

it("mesure la plus forte baisse, même si un sommet plus haut suit", () => {
  const points = [1, 2, 1, 3, 2].map((growth, i) => ({ date: `2024-01-0${i + 1}`, growth }));
  expect(maxDrawdown(points)).toEqual({ value: -0.5, from: "2024-01-02", to: "2024-01-03" });
  expect(maxDrawdown(points.slice(0, 2))).toBeNull();
});

it("annualise à partir d'un an", () => {
  expect(annualize(0.21, "2022-01-01", "2024-01-01")).toBeCloseTo(0.1, 3);
  expect(annualize(0.21, "2024-01-01", "2024-06-01")).toBeUndefined();
});

it("convertit l'indice, et ne l'invente pas avant sa cotation", () => {
  const index = series("EUR", ["2024-01-02", 100], ["2024-06-03", 110]);
  const ctx = { currency: "USD", getRateAt: (date: string) => (c: string) => (c === "USD" && date > "2024-03-01" ? 2 : 1) };
  expect(benchmarkReturn(index, "2024-01-02", "2024-06-03", ctx)).toBeCloseTo(1.2);
  expect(benchmarkReturn(index, "2023-01-02", "2024-06-03", ctx)).toBeUndefined();
});

it("repère les titres sans cours et les divisions d'action, pas les pence", () => {
  const ctx = context({ getRateAt: () => c => (c === "GBX" ? 80 : c === "GBP" ? 0.8 : 1), series: { AAA: series("EUR", ["2024-01-02", 25]), LON: series("GBp", ["2024-01-02", 500]) } });
  expect(findPriceIssues([
    tx("achat", "2024-01-02", 1, 100), tx("achat", "2024-01-02", 1, 5, { code: "LON", currency: "GBP" }), tx("achat", "2024-01-02", 1, 5, { code: "ZZZ" }),
  ], ctx)).toEqual({ missing: ["ZZZ"], inconsistent: ["AAA"] });
});

it("ne demande les cours d'un titre vendu que jusqu'à sa vente", () => {
  expect(neededPrices([{ transactions: [
    tx("achat", "2024-01-15", 1, 1), tx("vente", "2024-02-01", 1, 1), tx("achat", "2024-03-15", 1, 1, { code: "BBB" }), tx("depot", "2023-01-01", 1, 1),
  ] }], "2024-12-31")).toEqual([
    { code: "AAA", from: "2024-01-05", to: "2024-02-01" }, { code: "BBB", from: "2024-03-05", to: "2024-12-31" },
  ]);
});

it("fait partir chaque durée du bon jour", () => {
  expect([5, 3, 1, 0].map(y => periodStart(y, "2027-01-02"))).toEqual(["2022-01-03", "2024-01-03", "2026-01-03", "2027-01-01"]);
  expect(annualize(0.1, addDays(periodStart(1, "2027-01-02"), -1), "2027-01-02")).toBeCloseTo(0.1, 3);
});
