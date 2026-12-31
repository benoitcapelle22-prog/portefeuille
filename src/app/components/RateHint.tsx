import type { SuggestedRate } from "../hooks/useRateForDate";
import { rateToInput } from "../utils/fx";
import { formatDate } from "../utils/format";

/** Origine du taux de change proposé, et retour à ce taux si la valeur saisie s'en écarte. */
export function RateHint({ suggestion, loading, date, value, onUse }: {
  suggestion: SuggestedRate | null;
  loading: boolean;
  date: string;
  value: string;
  onUse: (rate: string) => void;
}) {
  if (loading) return <p className="text-xs text-muted-foreground">Recherche du taux du {formatDate(date)}…</p>;
  if (!suggestion) return null;
  const proposed = rateToInput(suggestion.rate);
  const differs = Math.abs(Number(value) / suggestion.rate - 1) > 0.0005;
  return (
    <p className={`text-xs ${suggestion.missing ? "text-amber-600" : "text-muted-foreground"}`}>
      {suggestion.missing
        ? `Taux du ${formatDate(date)} indisponible. Taux du jour : ${proposed}, à vérifier sur ton relevé.`
        : suggestion.source === "date"
          ? `Taux BCE du ${formatDate(date)} : ${proposed}.`
          : `Taux du jour : ${proposed}.`}
      {differs && (
        <button type="button" className="ml-1 underline" onClick={() => onUse(proposed)}>Utiliser ce taux</button>
      )}
    </p>
  );
}
