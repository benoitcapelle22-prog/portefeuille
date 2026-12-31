import { useEffect, useState } from "react";
import { fetchRateOn } from "../../services/fxHistory";
import { pairRate, type GetRate } from "../utils/fx";

export interface SuggestedRate {
  /** 1 `from` = ? `to`. */
  rate: number;
  /** « jour » : taux d'aujourd'hui, faute de taux publié à la date demandée ou parce que c'est aujourd'hui. */
  source: "date" | "jour";
  /** Vrai si la date est passée mais que son taux n'a pas pu être lu. */
  missing: boolean;
}

/** Taux de change à proposer pour une opération : celui de sa date, sinon celui du jour. */
export function useRateForDate(date: string, from: string, to: string, getLiveRate: GetRate, enabled: boolean) {
  const [past, setPast] = useState<{ key: string; rate: number | undefined } | null>(null);
  const today = new Date().toISOString().split("T")[0];
  const key = `${date}|${from}|${to}`;
  const isPast = enabled && from !== to && /^[12]\d{3}-\d{2}-\d{2}$/.test(date) && date < today;

  useEffect(() => {
    if (!isPast) return;
    let cancelled = false;
    Promise.all([fetchRateOn(date, from), fetchRateOn(date, to)]).then(([f, t]) => {
      if (!cancelled) setPast({ key, rate: f && t ? t / f : undefined });
    });
    return () => { cancelled = true; };
  }, [key, isPast]);

  const loading = isPast && past?.key !== key;
  let suggestion: SuggestedRate | null = null;
  if (enabled && from !== to && !loading) {
    const known = isPast ? past?.rate : undefined;
    suggestion = known !== undefined
      ? { rate: known, source: "date", missing: false }
      : { rate: pairRate(from, to, getLiveRate), source: "jour", missing: isPast };
  }
  return { suggestion, loading };
}
