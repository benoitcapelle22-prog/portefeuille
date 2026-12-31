/**
 * Taux de change passés, publiés par la BCE et servis par Frankfurter (gratuit, sans clé).
 * Chargés par année entière, et gardés dans le navigateur pour les années terminées.
 */
import { rateOn, type RateTable } from "../app/utils/fx";

const API = "https://api.frankfurter.dev/v1";
const SYMBOLS = "USD,GBP,CHF,JPY,CAD,DKK,SEK";
const FIRST_YEAR = 1999; // création de l'euro
const TIMEOUT_MS = 10_000;

const years = new Map<number, Promise<RateTable>>();
const storageKey = (year: number) => `fx-history-v1-${year}`;

async function fetchYear(year: number): Promise<RateTable> {
  const closed = year < new Date().getFullYear();
  if (closed) {
    try {
      const saved = localStorage.getItem(storageKey(year));
      if (saved) return JSON.parse(saved);
    } catch { /* stockage indisponible : on recharge */ }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API}/${year}-01-01..${year}-12-31?base=EUR&symbols=${SYMBOLS}`, { signal: controller.signal });
    if (!res.ok) throw new Error(`Taux ${year} : erreur HTTP ${res.status}`);
    const rates: RateTable | undefined = (await res.json())?.rates;
    if (!rates || typeof rates !== "object") throw new Error(`Taux ${year} : réponse inattendue`);
    // En tout début d'année, les derniers jours de décembre peuvent manquer : attendre avant de figer l'année.
    if (closed && Object.keys(rates).some(d => d >= `${year}-12-29`)) {
      try { localStorage.setItem(storageKey(year), JSON.stringify(rates)); } catch { /* quota */ }
    }
    return rates;
  } finally {
    clearTimeout(timer);
  }
}

function loadYear(year: number): Promise<RateTable> {
  let pending = years.get(year);
  if (!pending) {
    pending = fetchYear(year);
    pending.catch(() => years.delete(year)); // un échec ne doit pas empêcher un nouvel essai
    years.set(year, pending);
  }
  return pending;
}

/** Années nécessaires pour ces dates ; début janvier peut dépendre des derniers taux de décembre. */
function yearsFor(dates: Iterable<string>): number[] {
  const needed = new Set<number>();
  const current = new Date().getFullYear();
  for (const date of dates) {
    const year = Number(date.slice(0, 4));
    if (!(year >= FIRST_YEAR && year <= current)) continue;
    needed.add(year);
    if (date.slice(5) <= "01-11" && year > FIRST_YEAR) needed.add(year - 1);
  }
  return [...needed];
}

/** Charge les taux couvrant ces dates (YYYY-MM-DD). `complete` est faux si une année n'a pas pu être lue. */
export async function loadRates(dates: Iterable<string>): Promise<{ table: RateTable; complete: boolean }> {
  const results = await Promise.allSettled(yearsFor(dates).map(loadYear));
  const table: RateTable = {};
  for (const r of results) {
    if (r.status === "fulfilled") Object.assign(table, r.value);
    else console.warn("Taux de change passés :", r.reason);
  }
  return { table, complete: results.every(r => r.status === "fulfilled") };
}

/** « 1 EUR = ? devise » à une date passée ; undefined si le taux n'est pas disponible. */
export async function fetchRateOn(date: string, currency: string): Promise<number | undefined> {
  if (currency === "EUR") return 1;
  return rateOn((await loadRates([date])).table, date, currency);
}
