import { useCallback, useEffect, useState } from "react";
import { loadRates } from "../../services/fxHistory";
import { rateOn, type GetRate, type RateTable } from "../utils/fx";

/**
 * Taux de change depuis une date, pour valoriser le portefeuille dans le passé.
 * @param from première date utile, ou null si aucune devise étrangère n'est en jeu
 */
export function useFxHistory(from: string | null, getLiveRate: GetRate) {
  const [table, setTable] = useState<RateTable>({});
  const [incomplete, setIncomplete] = useState(false);
  const firstYear = from ? Number(from.slice(0, 4)) : null;

  useEffect(() => {
    if (!firstYear) return;
    let cancelled = false;
    const dates: string[] = [];
    for (let y = firstYear; y <= new Date().getFullYear(); y++) dates.push(`${y}-01-01`);
    loadRates(dates).then(r => {
      if (cancelled) return;
      setTable(r.table);
      setIncomplete(!r.complete);
    });
    return () => { cancelled = true; };
  }, [firstYear]);

  /** « 1 EUR = ? devise » à cette date ; à défaut, et à partir d'aujourd'hui, le taux du jour. */
  const getRateAt = useCallback((date: string): GetRate => {
    const today = new Date().toISOString().split("T")[0];
    return currency => (date < today ? rateOn(table, date, currency) : undefined) ?? getLiveRate(currency);
  }, [table, getLiveRate]);

  return { getRateAt, incomplete };
}
