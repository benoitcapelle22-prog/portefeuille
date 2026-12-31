import { useCallback, useMemo, useEffect } from "react";
import { Dashboard } from "../components/Dashboard";
import { usePortfolio } from "../components/PortfolioLayout";
import { useQuotes } from "../hooks/useQuotes";
import { valueCurrentPositions } from "../utils/positions";
import { useExchangeRates } from "../hooks/useExchangeRates";

export function DashboardPage() {
  const { currentData, currentPortfolio, currentPortfolioId, currentCash, cashAt, getRateAt, refreshData } = usePortfolio();

  useEffect(() => {
    refreshData();
  }, [currentPortfolioId]);

  const { getConversionRate } = useExchangeRates();
  const portfolioCurrency = currentPortfolio?.currency || "EUR";

  const symbols = useMemo(
    () => Array.from(new Set(currentData.positions.map((p) => (p.code || "").trim().toUpperCase()).filter(Boolean))),
    [currentData.positions]
  );
  const { quotesBySymbol } = useQuotes(symbols);
  const quoteCurrency = useCallback((code: string) => quotesBySymbol[code]?.currency, [quotesBySymbol]);

  // Positions enrichies avec cours live, valeurs converties en devise portefeuille
  const positionsWithPrices = useMemo(
    () => valueCurrentPositions(currentData.positions, quotesBySymbol, { portfolioCurrency, getRate: getConversionRate }),
    [currentData.positions, quotesBySymbol, getConversionRate, portfolioCurrency]
  );

  return (
    <div className="space-y-6">
      <Dashboard
        positions={positionsWithPrices}
        transactions={currentData.transactions}
        closedPositions={currentData.closedPositions}
        portfolioCurrency={currentPortfolio?.currency}
        cash={currentCash}
        cashAt={cashAt}
        getRateAt={getRateAt}
        quoteCurrency={quoteCurrency}
      />
    </div>
  );
}
