/**
 * Plus-values et dividendes en euros, selon les règles françaises des comptes-titres.
 * Aide au contrôle de l'IFU, pas une déclaration. Sans React ni réseau, pour rester testable.
 *
 *  - achat et vente convertis chacun au taux de leur date (Conseil d'État, 13/09/2021, n° 443914) ;
 *  - prix moyen pondéré, frais d'achat inclus, compte par compte (BOI-RPPM-PVBMI-20-10-20-40, § 20 à 50) ;
 *  - dividendes convertis au taux du jour d'encaissement (BOI-RPPM-RCM-20-10-20-60, § 1).
 */
import type { Portfolio } from "../components/PortfolioSelector";
import type { Transaction } from "../components/TransactionForm";
import { normalizeCurrency, rateOn, type RateTable } from "./fx";
import { compareTransactions, grossAmount, normalizeCode, QUANTITY_TOLERANCE, replayTransactions, toIsoDate, transactionToEur } from "./positions";

/** cto : calculé ; pea : imposé au retrait, pas vente par vente ; none : autre règle (crypto…). */
export type TaxRegime = "cto" | "pea" | "none";

/** Type fiscal choisi, sinon déduit du nom du compte. */
export function taxRegimeOf(p: Pick<Portfolio, "name" | "code" | "category" | "fees">): TaxRegime {
  if (p.fees?.taxRegime) return p.fees.taxRegime;
  if (p.category === "Crypto") return "none";
  return /\bPEA\b/i.test(`${p.name} ${p.code ?? ""}`) ? "pea" : "cto";
}

/** Écart au taux BCE au-delà duquel un taux enregistré est à vérifier. */
export const RATE_TOLERANCE = 0.02;

/** Choix fait pour un taux douteux ; ne vaut que tant que le taux enregistré ne change pas. */
export interface RateDecision { stored: number; use: "stored" | "ecb" }
export type RateDecisions = Record<string, RateDecision>;

/** Taux douteux : 1 devise du titre = ? EUR. */
export interface DoubtfulRate {
  transaction: Transaction;
  stored: number;
  /** Absent si aucun taux BCE n'a été trouvé à cette date. */
  ecb?: number;
}

export interface FiscalSale {
  id: string;
  code: string;
  name: string;
  date: string;
  account: string;
  quantity: number;
  unitPrice: number;
  currency: string;
  /** 1 devise du titre = ? EUR, le jour de la vente. */
  rate: number;
  /** Prix moyen d'achat en euros, frais compris. */
  averageCost: number;
  /** Montants en euros, frais compris. */
  cost: number;
  proceeds: number;
  gain: number;
  /** Taux à vérifier, de la vente ou de ses achats : la vente n'est pas comptée tant qu'il en reste. */
  doubtful: DoubtfulRate[];
}

export interface FiscalDividend {
  id: string;
  code: string;
  name: string;
  date: string;
  account: string;
  currency: string;
  rate: number;
  /** Pays de la société : indiqué sur un dividende du titre, sinon déduit de la place boursière. */
  country?: string;
  /** Le pays est déduit de la place boursière, pas confirmé. */
  countryGuessed: boolean;
  /** Montants en euros. */
  gross: number;
  /** Impôt retenu à l'étranger ; absent s'il n'est pas connu. */
  withheld?: number;
  /** La retenue n'a pas été indiquée : c'est l'impôt saisi sur le dividende. */
  withheldGuessed: boolean;
  doubtful: DoubtfulRate[];
}

export interface FiscalAccount {
  portfolio: Portfolio;
  transactions: Transaction[];
}

export interface FiscalYear {
  sales: FiscalSale[];
  gains: number;
  losses: number;
  net: number;
  dividends: FiscalDividend[];
  grossDividends: number;
  withheld: number;
  /** Dividendes comptés dans le brut, mais dont le pays ou la retenue manque. */
  incompleteDividends: number;
  /** Ventes de l'année sans quantité suffisante en face (division d'action, achat manquant…). */
  ignoredSales: Transaction[];
}

/** Société étrangère sans retenue indiquée : tout l'impôt saisi est supposé retenu à l'étranger. */
export const presumedForeignTax = (tax: number | null | undefined): number | undefined => (tax && tax > 0 ? tax : undefined);

/** Part du brut au-delà de laquelle l'impôt saisi contient sans doute aussi l'impôt français (la Suisse retient 35 %). */
export const MAX_FOREIGN_SHARE = 0.355;

/** L'impôt saisi, repris comme retenue étrangère, est trop élevé pour n'être qu'étranger. */
export const isWithheldTooHigh = (d: Pick<FiscalDividend, "gross" | "withheld" | "withheldGuessed">) =>
  d.withheldGuessed && (d.withheld ?? 0) > d.gross * MAX_FOREIGN_SHARE;

export const isIncomplete = (d: Pick<FiscalDividend, "country" | "gross" | "withheld" | "withheldGuessed">) =>
  !d.country || (d.country !== "FR" && d.withheld === undefined) || isWithheldTooHigh(d);

const accountName = (p: Portfolio) => p.code || p.name;
const yearOf = (t: Pick<Transaction, "date">) => Number(toIsoDate(t.date).slice(0, 4));

/** Pays de chaque titre : celui du dividende le plus récent où il est indiqué. */
export function countriesByCode(transactions: readonly Transaction[]): Map<string, string> {
  const countries = new Map<string, string>();
  for (const t of [...transactions].sort(compareTransactions)) {
    if (t.type === "dividende" && t.taxCountry) countries.set(normalizeCode(t.code), t.taxCountry);
  }
  return countries;
}

/** Années où un compte calculé a une vente ou un dividende, la plus récente d'abord. */
export function fiscalYears(accounts: readonly FiscalAccount[]): number[] {
  const years = accounts
    .filter(a => taxRegimeOf(a.portfolio) === "cto")
    .flatMap(a => a.transactions.filter(t => t.type === "vente" || t.type === "dividende").map(yearOf));
  return [...new Set(years)].filter(Boolean).sort((a, b) => b - a);
}

/** Exprime une transaction en euros au taux de sa date, et signale son taux s'il est douteux. */
function toEuros(t: Transaction, portfolioCurrency: string, table: RateTable, decisions: RateDecisions) {
  const date = toIsoDate(t.date);
  const ecbOf = (currency: string | null) => {
    const perEur = currency ? rateOn(table, date, currency) : undefined;
    return perEur ? 1 / perEur : undefined;
  };
  // Le taux devise du compte → euro n'est jamais saisi à la main : le taux BCE de la date prime
  const accountRate = ecbOf(portfolioCurrency) ?? t.portfolioToEurRate;
  const stored = (t.conversionRate || 1) * (accountRate ?? 1);
  const ecb = ecbOf(normalizeCurrency(t.currency || portfolioCurrency));

  const decision = decisions[t.id];
  const decided = decision && Math.abs(decision.stored / stored - 1) < 1e-6 ? decision.use : undefined;
  const reliable = accountRate !== undefined && ecb !== undefined && Math.abs(stored / ecb - 1) <= RATE_TOLERANCE;
  const rate = decided === "ecb" && ecb !== undefined ? ecb : stored;
  const doubtful: DoubtfulRate | undefined = reliable || decided ? undefined : { transaction: t, stored, ecb };
  const euros = transactionToEur({ ...t, conversionRate: rate / (accountRate ?? 1) }, accountRate ?? 1);
  return { euros, rate, doubtful };
}

/** Résultat d'une année civile. Seuls les comptes-titres sont calculés. */
export function computeFiscalYear(
  accounts: readonly FiscalAccount[], year: number, table: RateTable, decisions: RateDecisions = {}
): FiscalYear {
  const sales: FiscalSale[] = [];
  const dividends: FiscalDividend[] = [];
  const ignoredSales: Transaction[] = [];
  const countries = countriesByCode(accounts.flatMap(a => a.transactions));

  for (const { portfolio, transactions } of accounts) {
    if (taxRegimeOf(portfolio) !== "cto") continue;
    const account = accountName(portfolio);
    const converted = new Map(transactions.map(t => [t.id, toEuros(t, portfolio.currency || "EUR", table, decisions)]));
    const replay = replayTransactions(transactions.map(t => converted.get(t.id)!.euros));
    const ignored = new Set(replay.ignoredSales.map(t => t.id));
    ignoredSales.push(...transactions.filter(t => ignored.has(t.id) && yearOf(t) === year));

    // Même ordre que le rejeu : la n-ième vente acceptée correspond à la n-ième clôture
    let next = 0;
    const held = new Map<string, { quantity: number; doubtful: DoubtfulRate[] }>();
    for (const t of [...transactions].sort(compareTransactions)) {
      const { rate, doubtful, euros } = converted.get(t.id)!;
      const code = normalizeCode(t.code);
      const own = doubtful ? [doubtful] : [];
      const base = { id: t.id, code: t.code, name: t.name, date: toIsoDate(t.date), account, currency: t.currency, rate };

      if (t.type === "achat" && t.quantity > 0) {
        const line = held.get(code) ?? { quantity: 0, doubtful: [] };
        held.set(code, { quantity: line.quantity + t.quantity, doubtful: [...line.doubtful, ...own] });
      } else if (t.type === "vente" && t.quantity > 0 && !ignored.has(t.id)) {
        const closed = replay.closedPositions[next++];
        const line = held.get(code)!;
        if (yearOf(t) === year) {
          sales.push({
            ...base, quantity: t.quantity, unitPrice: t.unitPrice, averageCost: closed.pru,
            cost: closed.totalPurchase, proceeds: closed.totalSale, gain: closed.gainLoss,
            doubtful: [...line.doubtful, ...own],
          });
        }
        line.quantity -= t.quantity;
        if (line.quantity <= QUANTITY_TOLERANCE) held.delete(code);
      } else if (t.type === "dividende" && yearOf(t) === year) {
        const known = t.taxCountry || countries.get(code);
        const country = known || guessCountry(t.code, t.name, t.currency);
        const assumed = country && country !== "FR" && euros.foreignTax == null ? presumedForeignTax(euros.tax) : undefined;
        const withheld = country === "FR" ? 0 : euros.foreignTax ?? assumed;
        dividends.push({
          ...base, country, countryGuessed: !known && !!country, gross: grossAmount(euros), withheld, withheldGuessed: assumed !== undefined, doubtful: own,
        });
      }
    }
  }

  const byDate = (a: { date: string }, b: { date: string }) => b.date.localeCompare(a.date);
  sales.sort(byDate);
  dividends.sort(byDate);
  const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
  const counted = sales.filter(s => s.doubtful.length === 0).map(s => s.gain);
  const gains = sum(counted.filter(g => g > 0));
  const losses = -sum(counted.filter(g => g < 0));
  const paid = dividends.filter(d => d.doubtful.length === 0);
  return {
    sales, gains, losses, net: gains - losses,
    dividends,
    grossDividends: sum(paid.map(d => d.gross)),
    withheld: sum(paid.map(d => d.withheld ?? 0)),
    incompleteDividends: paid.filter(isIncomplete).length,
    ignoredSales,
  };
}

export interface CountryDividends {
  /** Code ISO ; absent si le pays n'est pas connu. */
  country?: string;
  dividends: FiscalDividend[];
  gross: number;
  /** Absent si aucune retenue du pays n'est connue. */
  withheld?: number;
  incomplete: number;
  /** Dividendes au taux de change douteux : listés, mais pas comptés dans les totaux. */
  doubtful: number;
}

/** Totaux par pays, du plus gros brut au plus petit ; le pays inconnu en dernier. */
export function dividendsByCountry(dividends: FiscalDividend[]): CountryDividends[] {
  const groups = new Map<string | undefined, FiscalDividend[]>();
  for (const d of dividends) groups.set(d.country, [...(groups.get(d.country) ?? []), d]);
  return [...groups].map(([country, list]) => {
    const paid = list.filter(d => d.doubtful.length === 0);
    const known = paid.filter(d => d.withheld !== undefined);
    return {
      country, dividends: list,
      gross: paid.reduce((s, d) => s + d.gross, 0),
      withheld: known.length > 0 || paid.length === 0 ? known.reduce((s, d) => s + d.withheld!, 0) : undefined,
      incomplete: paid.filter(isIncomplete).length,
      doubtful: list.length - paid.length,
    };
  }).sort((a, b) => Number(!a.country) - Number(!b.country) || b.gross - a.gross);
}

/** Taux douteux dont dépend l'année, sans doublon : un même achat peut servir à plusieurs ventes. */
export function doubtfulRates(result: FiscalYear): DoubtfulRate[] {
  const byId = new Map<string, DoubtfulRate>();
  for (const line of [...result.sales, ...result.dividends]) {
    for (const d of line.doubtful) byId.set(d.transaction.id, d);
  }
  return [...byId.values()].sort((a, b) => compareTransactions(a.transaction, b.transaction));
}

/** Place de cotation (suffixe Yahoo) → pays. Xetra compris, mais pas les places allemandes secondaires, pleines de titres étrangers. */
const COUNTRY_BY_EXCHANGE: Record<string, string> = {
  PA: "FR", DE: "DE", AS: "NL", BR: "BE", MI: "IT", MC: "ES", LS: "PT", L: "GB", IR: "IE", SW: "CH", VX: "CH", VI: "AT",
  LU: "LU", CO: "DK", ST: "SE", HE: "FI", OL: "NO", TO: "CA", V: "CA", NE: "CA", T: "JP",
};

/** Sociétés connues dont le siège n'est pas dans le pays de leur place de cotation. */
const COUNTRY_EXCEPTIONS: Record<string, string> = {
  "AIR.PA": "NL", "AIR.DE": "NL", "STLAP.PA": "NL", "STLAM.MI": "NL", "STLA": "NL", "STMPA.PA": "NL", "STMMI.MI": "NL", "STM": "NL",
  "RACE.MI": "NL", "RACE": "NL", "CPR.MI": "NL", "ASML": "NL", "QIA.DE": "NL", "ERF.PA": "LU", "SESG.PA": "LU", "MT.AS": "LU",
  "TEN.MI": "LU", "LIN": "IE", "ACN": "IE", "MDT": "IE", "ETN": "IE", "SHELL.AS": "GB", "UNA.AS": "GB", "REN.AS": "GB",
  "SHEL": "GB", "UL": "GB", "AZN": "GB", "NVO": "DK", "NVS": "CH", "SAP": "DE", "TTE": "FR", "SNY": "FR", "TM": "JP",
  "TSM": "XX", "BABA": "XX",
};

/**
 * Pays probable d'une société d'après sa place de cotation ; à faire vérifier, car la retenue dépend
 * du siège. Rien pour un fonds : son pays (souvent Irlande ou Luxembourg) ne se lit pas dans la cotation.
 */
export function guessCountry(code: string, name = "", currency = ""): string | undefined {
  const symbol = normalizeCode(code);
  if (!symbol || /\b(ETF|UCITS|OPCVM|SICAV|FCP)\b/i.test(name)) return undefined;
  if (COUNTRY_EXCEPTIONS[symbol]) return COUNTRY_EXCEPTIONS[symbol];
  const dot = symbol.lastIndexOf(".");
  // Sans suffixe : place américaine, si le dividende est bien en dollars
  if (dot < 0) return currency === "USD" && /^[A-Z][A-Z-]*$/.test(symbol) ? "US" : undefined;
  return COUNTRY_BY_EXCHANGE[symbol.slice(dot + 1)];
}

/** Pays proposés à la saisie, code ISO. */
export const COUNTRIES: Record<string, string> = {
  FR: "France", US: "États-Unis", DE: "Allemagne", AT: "Autriche", BE: "Belgique", CA: "Canada", DK: "Danemark",
  ES: "Espagne", FI: "Finlande", GB: "Royaume-Uni", IE: "Irlande", IT: "Italie", JP: "Japon", LU: "Luxembourg",
  NO: "Norvège", NL: "Pays-Bas", PT: "Portugal", SE: "Suède", CH: "Suisse", XX: "Autre pays",
};
