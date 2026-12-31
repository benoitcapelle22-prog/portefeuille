import { describe, expect, it } from "vitest";
import type { Transaction } from "../components/TransactionForm";
import {
  buildPortfolioState,
  compareTransactions,
  computeCash,
  convertCurrency,
  marketValue,
  portfolioToEur,
  portfolioTotals,
  replayByPortfolio,
  replayTransactions,
  swingGain,
  toIsoDate,
  totalCash,
  transactionTotal,
  valueCurrentPositions,
  valuePositionsAt,
} from "./positions";

let nextId = 0;
function tx(type: Transaction["type"], date: string, quantity: number, unitPrice: number, extra: Partial<Transaction> = {}): Transaction {
  return {
    id: String(nextId++), type, date, quantity, unitPrice,
    code: "MC.PA", name: "LVMH", fees: 0, tff: 0, currency: "EUR", conversionRate: 1, ...extra,
  };
}
const none = { positions: [], closedPositions: [] };

it("ignore un achat ou une vente de quantité nulle", () => {
  const { positions, ignoredSales } = replayTransactions([tx("achat", "2024-01-01", 0, 100), tx("vente", "2024-01-02", 0, 100)]);
  expect(positions).toEqual([]);
  expect(ignoredSales).toEqual([]);
});

describe("montants d'une transaction", () => {
  it("inclut frais et TFF dans le coût d'achat, convertit le prix mais pas les frais", () => {
    expect(transactionTotal(tx("achat", "2024-01-01", 10, 100, { conversionRate: 0.5, fees: 5, tff: 3 }))).toBe(508);
  });

  it("déduit frais et TFF d'une vente", () => {
    expect(transactionTotal(tx("vente", "2024-01-01", 10, 100, { fees: 5, tff: 3 }))).toBe(992);
  });

  it("ne reconvertit pas l'impôt d'un dividende, déjà en devise du portefeuille", () => {
    expect(transactionTotal(tx("dividende", "2024-01-01", 10, 2, { conversionRate: 0.5, tax: 3 }))).toBe(7);
  });
});

describe("computeCash", () => {
  const all = [
    tx("depot", "2024-01-01", 1, 5000),
    tx("achat", "2024-01-02", 10, 100, { fees: 5, tff: 3 }),
    tx("dividende", "2024-02-01", 10, 2, { tax: 6 }),
    tx("vente", "2024-03-01", 4, 150, { fees: 5, tff: 1 }),
    tx("frais", "2024-03-02", 1, 10),
    tx("interets", "2024-03-03", 1, 4),
    tx("retrait", "2024-04-01", 1, 500),
  ];

  it("additionne tous les types de mouvements", () => {
    expect(computeCash(all)).toBe(5000 - 1008 + 14 + 594 - 10 + 4 - 500);
  });

  it("s'arrête à la date demandée, incluse", () => {
    expect(computeCash(all, "2024-02-01")).toBe(5000 - 1008 + 14);
  });
});

describe("replayTransactions", () => {
  it("calcule un PRU moyen pondéré frais inclus", () => {
    const { positions } = replayTransactions([
      tx("achat", "2024-01-01", 10, 100, { fees: 10 }),
      tx("achat", "2024-02-01", 10, 200, { fees: 10, tff: 20 }),
    ]);
    expect(positions).toMatchObject([{ quantity: 20, totalCost: 3040, pru: 152 }]);
  });

  it("garde le PRU après une vente partielle et calcule la plus-value nette", () => {
    const { positions, closedPositions } = replayTransactions([
      tx("achat", "2024-01-01", 10, 100),
      tx("vente", "2024-02-01", 4, 150, { fees: 5, tff: 2 }),
    ]);
    expect(positions).toMatchObject([{ quantity: 6, totalCost: 600, pru: 100 }]);
    expect(closedPositions).toMatchObject([{
      purchaseDate: "2024-01-01", saleDate: "2024-02-01", quantity: 4, pru: 100,
      totalPurchase: 400, totalSale: 593, gainLoss: 193, gainLossPercent: 48.25,
    }]);
  });

  it("suit les dates et non l'ordre de saisie", () => {
    const { positions, closedPositions } = replayTransactions([
      tx("achat", "2024-01-01", 10, 100),
      tx("vente", "2024-03-01", 10, 300),
      tx("achat", "2024-02-01", 10, 200),
    ]);
    expect(closedPositions[0].pru).toBe(150);
    expect(positions).toMatchObject([{ quantity: 10, pru: 150 }]);
  });

  it("passe l'achat avant la vente le même jour", () => {
    const { positions, ignoredSales } = replayTransactions([
      tx("vente", "2024-01-01", 5, 110),
      tx("achat", "2024-01-01", 5, 100),
    ]);
    expect(positions).toEqual([]);
    expect(ignoredSales).toEqual([]);
  });

  it("écarte et signale une vente supérieure à la quantité détenue", () => {
    const sale = tx("vente", "2024-02-01", 11, 150);
    const { positions, closedPositions, ignoredSales } = replayTransactions([tx("achat", "2024-01-01", 10, 100), sale]);
    expect(positions).toMatchObject([{ quantity: 10, totalCost: 1000 }]);
    expect(closedPositions).toEqual([]);
    expect(ignoredSales).toEqual([{ ...sale, held: 10 }]);
  });

  it("solde une position fractionnée malgré les arrondis (0,1 + 0,2 - 0,3)", () => {
    for (const quantities of [[0.1, 0.2, 0.3], [0.7, 0.1, 0.8]]) {
      const [a, b, sold] = quantities;
      const { positions, closedPositions } = replayTransactions([
        tx("achat", "2024-01-01", a, 100), tx("achat", "2024-01-02", b, 100), tx("vente", "2024-01-03", sold, 110),
      ]);
      expect(positions).toEqual([]);
      expect(closedPositions).toHaveLength(1);
    }
  });

  it("regroupe un même code malgré la casse et les espaces", () => {
    const { positions } = replayTransactions([
      tx("achat", "2024-01-01", 1, 100, { code: "mc.pa " }), tx("achat", "2024-01-02", 1, 200),
    ]);
    expect(positions).toMatchObject([{ quantity: 2, pru: 150 }]);
  });

  it("rattache à la vente les dividendes nets reçus entre l'achat et la vente", () => {
    const { closedPositions } = replayTransactions([
      tx("dividende", "2023-12-01", 10, 9),
      tx("achat", "2024-01-01", 10, 100),
      tx("dividende", "2024-02-01", 10, 2, { tax: 6 }),
      tx("vente", "2024-03-01", 10, 110),
      tx("dividende", "2024-04-01", 10, 9),
    ]);
    expect(closedPositions[0].dividends).toBe(14);
  });

  it("ignore ce qui suit la date demandée", () => {
    const { positions } = replayTransactions([
      tx("achat", "2024-01-01", 10, 100), tx("vente", "2024-02-02", 10, 110),
    ], "2024-02-01");
    expect(positions).toMatchObject([{ quantity: 10 }]);
  });
});

describe("replayByPortfolio", () => {
  it("garde un PRU par portefeuille pour un même titre", () => {
    const { positions } = replayByPortfolio([
      tx("achat", "2024-01-01", 10, 100, { portfolioId: "a", portfolioCode: "PEA" }),
      tx("achat", "2024-01-01", 10, 200, { portfolioId: "b", portfolioCode: "CTO" }),
    ]);
    expect(positions).toMatchObject([
      { portfolioId: "a", portfolioCode: "PEA", pru: 100 },
      { portfolioId: "b", portfolioCode: "CTO", pru: 200 },
    ]);
  });
});

describe("buildPortfolioState", () => {
  it("conserve stop loss, cours manuel et secteur saisis à la main", () => {
    const transactions = [tx("achat", "2024-01-01", 10, 100, { sector: "Autre" })];
    const [position] = buildPortfolioState(transactions, none).positions;
    const state = buildPortfolioState(transactions, {
      positions: [{ ...position, stopLoss: 90, manualCurrentPrice: 123, sector: "Industrie" }],
      closedPositions: [],
    });
    expect(state.positions).toMatchObject([{ stopLoss: 90, manualCurrentPrice: 123, sector: "Industrie" }]);
  });

  it("donne le même résultat par déplacement d'une vente avec TFF que par saisie directe", () => {
    const purchase = tx("achat", "2024-01-01", 10, 100);
    const sale = tx("vente", "2024-02-01", 10, 150, { fees: 5, tff: 4 });
    const state = buildPortfolioState([purchase, { ...sale, portfolioId: "cible" }], none);
    expect(state.closedPositions[0]).toMatchObject({ purchaseDate: "2024-01-01", totalSale: 1491, gainLoss: 491 });
    expect(state.cash).toBe(491);
  });
});

describe("portfolioToEur", () => {
  it("applique le taux historique aux coûts et le taux du jour au stop loss", () => {
    const transactions = [tx("achat", "2024-01-01", 10, 100, { currency: "USD", fees: 10, portfolioToEurRate: 0.9 })];
    const state = buildPortfolioState(transactions, none);
    const eur = portfolioToEur({ transactions, positions: [{ ...state.positions[0], stopLoss: 80 }], closedPositions: [] }, 2);
    expect(eur.positions[0].totalCost).toBeCloseTo(909);
    expect(eur.positions[0].pru).toBeCloseTo(90.9);
    expect(eur.positions[0].stopLoss).toBe(40);
  });

  it("distingue deux ventes du même titre le même jour", () => {
    const transactions = [
      tx("achat", "2024-01-01", 10, 100, { portfolioToEurRate: 1 }),
      tx("vente", "2024-02-01", 5, 110, { portfolioToEurRate: 1 }),
      tx("vente", "2024-02-01", 5, 130, { portfolioToEurRate: 1 }),
    ];
    const eur = portfolioToEur({ transactions, ...buildPortfolioState(transactions, none) }, 2);
    expect(eur.closedPositions.map(p => p.gainLoss)).toEqual([50, 150]);
  });
});

describe("dates et devises", () => {
  it("compare les dates françaises et ISO", () => {
    expect(toIsoDate("31/01/2024")).toBe("2024-01-31");
    expect(compareTransactions(tx("achat", "31/01/2024", 1, 1), tx("achat", "2024-02-01", 1, 1))).toBeLessThan(0);
  });

  it("convertit vers la devise du portefeuille, pas vers l'EUR", () => {
    const rates: Record<string, number> = { EUR: 1, USD: 1.2, GBP: 0.8 };
    const rate = (c: string) => rates[c];
    expect(convertCurrency(80, "GBP", "USD", rate)).toBeCloseTo(120);
    expect(convertCurrency(100, "EUR", "USD", rate)).toBeCloseTo(120);
    expect(convertCurrency(120, "USD", "EUR", rate)).toBeCloseTo(100);
  });
});

describe("valorisation", () => {
  const rates: Record<string, number> = { EUR: 1, USD: 1.25 };
  const eur = { portfolioCurrency: "EUR", getRate: (c: string) => rates[c] };
  const purchases = [
    tx("achat", "2024-01-01", 10, 100, { code: "AAPL", currency: "USD", conversionRate: 0.9 }),
    tx("achat", "2024-01-01", 5, 40, { code: "SANS" }),
  ];
  const { positions } = replayTransactions(purchases);

  it("convertit au taux du jour et compare au coût historique", () => {
    const [apple] = valueCurrentPositions(positions, { AAPL: { price: 125 } }, eur);
    expect(apple).toMatchObject({ currentPrice: 125, totalValue: 1000, latentGainLoss: 100 });
    expect(apple.latentGainLossPercent).toBeCloseTo(100 / 9);
  });

  it("fait primer le cours saisi à la main, même nul", () => {
    const [p] = valueCurrentPositions([{ ...positions[1], manualCurrentPrice: 0 }], { SANS: { price: 50 } }, eur);
    expect(p.totalValue).toBe(0);
    expect(marketValue(p)).toBe(0);
  });

  it("compte un titre sans cours pour son coût dans les totaux", () => {
    const valued = valueCurrentPositions(positions, { AAPL: { price: 125 }, SANS: { price: null } }, eur);
    expect(valued[1].totalValue).toBeUndefined();
    expect(portfolioTotals(valued, 50)).toMatchObject({ invested: 1100, marketValue: 1200, latentGainLoss: 100, total: 1250 });
  });

  it("donne les totaux du jour quand la date demandée est aujourd'hui", () => {
    const current = valueCurrentPositions(positions, { AAPL: { price: 125 }, SANS: { price: 50 } }, eur);
    const at = valuePositionsAt(purchases, current, "2024-06-30", "2024-06-30", { AAPL: 1 }, eur);
    expect(portfolioTotals(at, 0)).toEqual(portfolioTotals(current, 0));
  });

  it("n'applique pas le cours du jour à une date passée", () => {
    const later = [...purchases, tx("achat", "2024-05-01", 5, 60, { code: "SANS" })];
    const current = valueCurrentPositions(replayTransactions(later).positions, { AAPL: { price: 125 }, SANS: { price: 50 } }, eur);
    const at = valuePositionsAt(later, current, "2024-03-31", "2024-06-30", { AAPL: 100 }, eur);
    expect(at).toMatchObject([
      { code: "AAPL", totalValue: 800, latentGainLoss: -100 },
      { code: "SANS", quantity: 5, totalCost: 200, totalValue: undefined },
    ]);
  });
});

describe("totalCash", () => {
  it("convertit chaque solde au taux du jour", () => {
    const rate = (c: string) => (c === "USD" ? 1.25 : 1);
    expect(totalCash([{ currency: "EUR", cash: 100 }, { currency: "USD", cash: 125 }], "EUR", rate)).toBe(200);
  });
});

describe("swingGain", () => {
  it("calcule le gain, et rien tant que le plan n'est pas soldé", () => {
    expect(swingGain({ quantity: 10, limitPrice: 20, salePrice: 25 })).toEqual({ gain: 50, percent: 25 });
    expect(swingGain({ quantity: 10, limitPrice: 20, salePrice: null })).toBeNull();
  });
});
