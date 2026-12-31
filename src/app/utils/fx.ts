/**
 * Devises et taux de change. Sans dépendance à React ni au réseau, pour rester testable.
 * Convention : un taux seul se lit toujours « 1 EUR = ? devise ».
 */

export const CURRENCIES = ["EUR", "USD", "GBP", "GBX", "CHF", "JPY", "CAD", "DKK", "SEK"] as const;
export type Currency = (typeof CURRENCIES)[number];

export type GetRate = (currency: string) => number;

/** Taux de clôture par date (YYYY-MM-DD), puis par devise. */
export type RateTable = Record<string, Record<string, number>>;

/**
 * Code devise connu de l'application, ou null.
 * Yahoo note « GBp » (p minuscule) les cours en pence : à ne pas confondre avec GBP, 100 fois plus grand.
 */
export function normalizeCurrency(raw: string | null | undefined): Currency | null {
  const value = (raw ?? "").trim();
  if (value === "GBp") return "GBX";
  const upper = value.toUpperCase() as Currency;
  return CURRENCIES.includes(upper) ? upper : null;
}

/** 1 `from` = ? `to`. */
export function pairRate(from: string, to: string, getRate: GetRate): number {
  return from === to ? 1 : getRate(to) / getRate(from);
}

/** Jours remontés pour trouver un taux : week-ends et jours fériés n'en ont pas. */
const MAX_DAYS_BACK = 10;

/** Dernier taux publié à cette date ou juste avant ; undefined s'il n'y en a pas. */
export function rateOn(table: RateTable, date: string, currency: string): number | undefined {
  if (currency === "EUR") return 1;
  const published = currency === "GBX" ? "GBP" : currency;
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) return undefined;
  for (let i = 0; i <= MAX_DAYS_BACK; i++) {
    const rate = table[day.toISOString().slice(0, 10)]?.[published];
    if (rate > 0) return currency === "GBX" ? rate * 100 : rate;
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return undefined;
}

/** Taux pour un champ de saisie : 6 chiffres significatifs, pour rester précis avec le yen ou les pence. */
export function rateToInput(rate: number): string {
  return String(Number(rate.toPrecision(6)));
}
