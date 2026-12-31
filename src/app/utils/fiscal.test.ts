import { describe, expect, it } from "vitest";
import type { Portfolio } from "../components/PortfolioSelector";
import type { Transaction } from "../components/TransactionForm";
import { computeFiscalYear, countriesByCode, dividendsByCountry, doubtfulRates, fiscalYears, guessCountry, taxRegimeOf } from "./fiscal";

let nextId = 0;
const tx = (type: Transaction["type"], date: string, quantity: number, unitPrice: number, extra: Partial<Transaction> = {}): Transaction => ({
  id: String(nextId++), type, date, quantity, unitPrice, code: "AAPL", name: "Apple", fees: 0, tff: 0, currency: "USD", conversionRate: 1, ...extra,
});
const account = (transactions: Transaction[], extra: Partial<Portfolio> = {}) => ({
  portfolio: { id: "p", name: "CTO", category: "LT", currency: "EUR", fees: { defaultFeesPercent: 0, defaultFeesMin: 0, defaultTFF: 0 }, ...extra } as Portfolio,
  transactions,
});
// 1 USD = 0,90 € en février, 0,80 € en septembre
const table = { "2026-02-10": { USD: 1 / 0.9 }, "2026-09-15": { USD: 1.25 } };
const buy = (extra = {}) => tx("achat", "2026-02-10", 10, 100, { conversionRate: 0.9, fees: 4.5, ...extra });
const sell = (extra = {}) => tx("vente", "2026-09-15", 10, 120, { conversionRate: 0.8, fees: 4, ...extra });

describe("plus-values", () => {
  it("convertit l'achat et la vente chacun au taux de sa date", () => {
    const r = computeFiscalYear([account([buy(), sell()])], 2026, table);
    expect(r.net).toBeCloseTo(51.5);
    expect(r.sales[0]).toMatchObject({ doubtful: [] });
  });

  it("donne le même résultat pour un compte en dollars, même si son ancien taux vers l'euro est faux", () => {
    const usd = [buy({ conversionRate: 1, fees: 5, portfolioToEurRate: 0.7 }), sell({ conversionRate: 1, fees: 5 })];
    expect(computeFiscalYear([account(usd, { currency: "USD" })], 2026, table).net).toBeCloseTo(51.5);
  });

  it("écarte une vente dont un achat a un taux douteux, jusqu'à ce qu'un choix soit fait", () => {
    const wrong = buy({ conversionRate: 1 });
    const accounts = [account([wrong, sell()])];
    const before = computeFiscalYear(accounts, 2026, table);
    expect(before.net).toBe(0);
    expect(doubtfulRates(before)).toMatchObject([{ stored: 1, ecb: expect.closeTo(0.9) }]);
    expect(computeFiscalYear(accounts, 2026, table, { [wrong.id]: { stored: 1, use: "ecb" } }).net).toBeCloseTo(51.5);
    expect(computeFiscalYear(accounts, 2026, table, { [wrong.id]: { stored: 1, use: "stored" } }).net).toBeCloseTo(956 - 1004.5);
    // Taux modifié depuis : l'ancien choix ne vaut plus
    expect(computeFiscalYear(accounts, 2026, table, { [wrong.id]: { stored: 0.5, use: "stored" } }).sales[0].doubtful).toHaveLength(1);
  });

  it("ne garde pas le doute après une position soldée", () => {
    const r = computeFiscalYear([account([buy({ conversionRate: 1 }), sell(), tx("achat", "2026-09-15", 1, 10, { conversionRate: 0.8 }), sell({ quantity: 1, date: "2026-09-16" })])], 2026, table);
    // Le même jour, l'achat passe avant la vente : le doute reste, puis la dernière vente solde la position
    expect(r.sales.map(s => s.doubtful.length)).toEqual([1, 1]);
    const later = computeFiscalYear([account([buy({ conversionRate: 1 }), sell(), tx("achat", "2026-09-17", 1, 10, { conversionRate: 0.8 }), sell({ quantity: 1, date: "2026-09-18" })])], 2026, table);
    expect(later.sales.map(s => s.doubtful.length)).toEqual([0, 1]);
  });

  it("sans taux BCE, signale au lieu de compter", () => {
    const r = computeFiscalYear([account([buy(), sell()])], 2026, {});
    expect(r.net).toBe(0);
    expect(doubtfulRates(r).every(d => d.ecb === undefined)).toBe(true);
  });

  it("sépare gains et pertes, garde un prix moyen par compte et ne compte que l'année", () => {
    const eur = { currency: "EUR" as const, conversionRate: 1, fees: 0 };
    const a = account([buy(eur), sell({ ...eur, unitPrice: 130 })]);
    const b = account([buy({ ...eur, unitPrice: 200 }), sell({ ...eur, unitPrice: 180 }), ...[tx("achat", "2025-01-02", 1, 1, eur), tx("vente", "2025-01-03", 1, 9, eur)]]);
    const r = computeFiscalYear([a, b], 2026, {});
    expect([r.gains, r.losses, r.net]).toEqual([300, 200, 100]);
    expect(fiscalYears([a, b])).toEqual([2026, 2025]);
  });

  it("signale une vente sans titres en face, sans décaler les suivantes", () => {
    const eur = { currency: "EUR" as const, conversionRate: 1, fees: 0 };
    const r = computeFiscalYear([account([sell({ ...eur, code: "ZZZ", date: "2026-01-05" }), buy(eur), sell(eur)])], 2026, {});
    expect(r.ignoredSales.map(t => t.code)).toEqual(["ZZZ"]);
    expect(r.sales.map(s => [s.code, s.gain])).toEqual([["AAPL", 200]]);
  });
});

describe("type fiscal", () => {
  it("se déduit du nom, sauf choix explicite, et exclut PEA et crypto", () => {
    const p = (extra: Partial<Portfolio>) => account([], extra).portfolio;
    expect(taxRegimeOf(p({ name: "PEA Bourso" }))).toBe("pea");
    expect(taxRegimeOf(p({ name: "Binance", category: "Crypto" }))).toBe("none");
    expect(taxRegimeOf(p({ name: "PEA", fees: { defaultFeesPercent: 0, defaultFeesMin: 0, defaultTFF: 0, taxRegime: "cto" } }))).toBe("cto");
    expect(computeFiscalYear([account([buy(), sell()], { name: "PEA" })], 2026, table).sales).toEqual([]);
  });
});

describe("dividendes", () => {
  const dividend = (extra = {}) => tx("dividende", "2026-02-10", 100, 1, { conversionRate: 0.9, tax: 13.5, ...extra });

  it("convertit brut et retenue au taux du jour d'encaissement", () => {
    const eur = computeFiscalYear([account([dividend({ taxCountry: "US", foreignTax: 13.5 })])], 2026, table);
    const usd = computeFiscalYear([account([dividend({ conversionRate: 1, tax: 15, taxCountry: "US", foreignTax: 15 })], { currency: "USD" })], 2026, table);
    for (const r of [eur, usd]) {
      expect(r.grossDividends).toBeCloseTo(90);
      expect(r.withheld).toBeCloseTo(13.5);
      expect(r.incompleteDividends).toBe(0);
      expect(r.net).toBe(0);
    }
  });

  it("reprend le pays du titre et distingue une retenue inconnue d'une retenue nulle", () => {
    const list = [dividend({ taxCountry: "US", foreignTax: 0 }), dividend({ taxCountry: null, foreignTax: null, tax: 0 })];
    const r = computeFiscalYear([account(list)], 2026, table);
    expect(countriesByCode(list).get("AAPL")).toBe("US");
    expect(r.dividends.map(d => [d.country, d.withheld])).toEqual([["US", 0], ["US", undefined]]);
    expect(r.incompleteDividends).toBe(1);
  });

  it("reprend l'impôt saisi quand la retenue n'est pas indiquée, sauf pour une société française", () => {
    const run = (extra: Partial<Transaction>, currency: "EUR" | "USD" = "EUR") =>
      computeFiscalYear([account([dividend(extra)], { currency })], 2026, table).dividends[0];
    expect(run({ conversionRate: 1, tax: 15 }, "USD")).toMatchObject({ withheld: expect.closeTo(13.5), withheldGuessed: true });
    expect(run({ taxCountry: "US", foreignTax: 5 })).toMatchObject({ withheld: 5, withheldGuessed: false });
    expect(run({ taxCountry: "US", foreignTax: 0 })).toMatchObject({ withheld: 0, withheldGuessed: false });
    expect(run({ taxCountry: "FR" })).toMatchObject({ withheld: 0, withheldGuessed: false });
    // 45 € sur 90 € : l'impôt français est sans doute compris
    expect(computeFiscalYear([account([dividend({ tax: 45 })])], 2026, table).incompleteDividends).toBe(1);
  });

  it("totalise le brut et la retenue par pays, sans les taux douteux", () => {
    const list = [
      dividend({ code: "MC.PA", taxCountry: "FR" }), dividend({ taxCountry: "US", foreignTax: 13.5 }), dividend({ taxCountry: "US", foreignTax: 5 }),
      dividend({ taxCountry: "US", foreignTax: 5, conversionRate: 0.5 }), dividend({ code: "APC.F", tax: 0, foreignTax: null }),
    ];
    const r = computeFiscalYear([account(list)], 2026, table);
    const groups = dividendsByCountry(r.dividends);
    expect(groups.map(g => [g.country, g.dividends.length, g.incomplete, g.doubtful])).toEqual([["US", 3, 0, 1], ["FR", 1, 0, 0], [undefined, 1, 1, 0]]);
    expect(groups.map(g => g.gross)).toEqual([180, 90, 90].map(v => expect.closeTo(v)));
    expect(groups.map(g => g.withheld)).toEqual([expect.closeTo(18.5), 0, undefined]);
    expect(groups.reduce((s, g) => s + g.gross, 0)).toBeCloseTo(r.grossDividends);
    expect(groups.reduce((s, g) => s + (g.withheld ?? 0), 0)).toBeCloseTo(r.withheld);
  });

  it("ne demande pas de retenue étrangère pour une société française", () => {
    const r = computeFiscalYear([account([dividend({ taxCountry: "FR", foreignTax: null })])], 2026, table);
    expect([r.incompleteDividends, r.withheld]).toEqual([0, 0]);
  });

  it("propose un pays d'après la place boursière, sans écraser un pays indiqué", () => {
    const guessed = computeFiscalYear([account([dividend()])], 2026, table).dividends[0];
    expect(guessed).toMatchObject({ country: "US", countryGuessed: true, withheld: expect.closeTo(13.5), withheldGuessed: true });
    const known = computeFiscalYear([account([dividend({ taxCountry: "IE", foreignTax: 0 })])], 2026, table).dividends[0];
    expect(known).toMatchObject({ country: "IE", countryGuessed: false });
  });

  it("connaît les principales places et exceptions, et se tait dans le doute", () => {
    const guess = (code: string, name = "", currency = "EUR") => guessCountry(code, name, currency);
    expect([guess("mc.pa"), guess("SAP.DE"), guess("NESN.SW"), guess("BRK-B", "", "USD")]).toEqual(["FR", "DE", "CH", "US"]);
    expect([guess("AIR.PA"), guess("STLAP.PA"), guess("ERF.PA"), guess("LIN", "", "USD")]).toEqual(["NL", "NL", "LU", "IE"]);
    expect([guess("CW8.PA", "Amundi MSCI World UCITS ETF"), guess("APC.F"), guess("LVMH"), guess("")]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
