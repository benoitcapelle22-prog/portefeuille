import { formatCurrency } from "../utils/format";

/** Sous une plus-value : la part due au change. Rien si le titre n'est pas en devise étrangère. */
export function FxGain({ value, total, currency }: { value?: number; total?: number; currency: string }) {
  if (value === undefined || total === undefined || Math.abs(value) < 0.005) return null;
  const signed = (v: number) => `${v > 0 ? "+" : ""}${formatCurrency(v, currency)}`;
  return (
    <div
      className="text-xs font-normal text-muted-foreground whitespace-nowrap"
      title={`Titre, frais compris : ${signed(total - value)}\nChange : ${signed(value)}`}
    >
      dont change {signed(value)}
    </div>
  );
}
