import { useEffect, useState } from "react";
import { fetchPriceSeries } from "../../services/pricesHistory";
import type { PriceSeries } from "../utils/performance";

const BATCH = 6;
/** Gardés le temps de la visite : changer d'onglet ou de portefeuille ne recharge pas tout. */
const loaded = new Map<string, PriceSeries>();

/** Cours quotidiens passés ; null tant que tout n'est pas chargé. Un titre introuvable a une liste vide. */
export function usePriceSeries(needed: { code: string; from: string; to: string }[]): Record<string, PriceSeries> | null {
  const key = needed.map(n => `${n.code}|${n.from}|${n.to}`).join(";");
  const [result, setResult] = useState<{ key: string; series: Record<string, PriceSeries> } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const series: Record<string, PriceSeries> = {};
      for (let i = 0; i < needed.length && !cancelled; i += BATCH) {
        await Promise.all(needed.slice(i, i + BATCH).map(async ({ code, from, to }) => {
          const id = `${code}|${from}|${to}`;
          try {
            const found = loaded.get(id) ?? await fetchPriceSeries(code, from, to);
            if (found.prices.length > 0) loaded.set(id, found);
            series[code] = found;
          } catch (e) {
            console.warn(`Cours passés de ${code} :`, e);
            series[code] = { prices: [], currency: null };
          }
        }));
      }
      if (!cancelled) setResult({ key, series });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return result?.key === key ? result.series : null;
}
