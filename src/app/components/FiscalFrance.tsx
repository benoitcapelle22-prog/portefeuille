import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { getSetting, setSetting } from "../db";
import { loadRates } from "../../services/fxHistory";
import type { RateTable } from "../utils/fx";
import {
  COUNTRIES, computeFiscalYear, dividendsByCountry, doubtfulRates, fiscalYears, isIncomplete, isWithheldTooHigh, taxRegimeOf,
  type CountryDividends, type DoubtfulRate, type FiscalDividend, type FiscalSale, type RateDecision, type RateDecisions,
} from "../utils/fiscal";
import { formatCurrency, formatDate, formatNumberRange } from "../utils/format";
import { normalizeCode, toIsoDate } from "../utils/positions";
import { Button } from "./ui/button";
import { DividendDialog } from "./DividendDialog";
import { usePortfolio } from "./PortfolioLayout";

const SETTING = "fiscalRateDecisions";
const euros = (v: number) => formatCurrency(v, "EUR");
const signedEuros = (v: number) => `${v > 0 ? "+" : ""}${euros(v)}`;
const rateText = (r: number) => formatNumberRange(r, 4, 6);
const tone = (v: number) => (v >= 0 ? "text-positive" : "text-negative");
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

function Line({ title, amount, children }: { title: ReactNode; amount: ReactNode; children: ReactNode }) {
  return (
    <details className="border-t py-2">
      <summary className="cursor-pointer text-sm">
        <span className="inline-flex w-[calc(100%-1.25rem)] justify-between gap-3 align-top">
          <span>{title}</span><span className="tabular-nums whitespace-nowrap">{amount}</span>
        </span>
      </summary>
      <div className="mt-2 pl-4 space-y-1 text-sm text-muted-foreground">{children}</div>
    </details>
  );
}

function Row({ label, value }: { label: ReactNode; value: string }) {
  return <div className="flex justify-between gap-3"><span>{label}</span><span className="tabular-nums whitespace-nowrap">{value}</span></div>;
}

const ToCheck = () => <span className="text-amber-600">À vérifier</span>;

function SaleLine({ sale: s, showAccount }: { sale: FiscalSale; showAccount: boolean }) {
  return (
    <Line title={<>{s.name || s.code} · {formatDate(s.date)}{showAccount && ` · ${s.account}`}</>}
      amount={s.doubtful.length > 0 ? <ToCheck /> : <span className={tone(s.gain)}>{signedEuros(s.gain)}</span>}>
      <Row label={<>Vente : {formatNumberRange(s.quantity, 0, 6)} × {formatNumberRange(s.unitPrice, 2, 6)} {s.currency}
        {s.currency !== "EUR" && `, à ${rateText(s.rate)}`}, frais déduits</>} value={euros(s.proceeds)} />
      <Row label={<>Achat : prix moyen de {euros(s.averageCost)}, frais compris</>} value={`− ${euros(s.cost)}`} />
      {s.doubtful.length > 0 && <p>Résultat provisoire : {signedEuros(s.gain)}. Un taux de change est à vérifier ci-dessus.</p>}
    </Line>
  );
}

function DividendLine({ dividend: d, showAccount, onComplete }: { dividend: FiscalDividend; showAccount: boolean; onComplete?: () => void }) {
  const incomplete = isIncomplete(d);
  return (
    <Line title={<>{d.name || d.code} · {formatDate(d.date)}{showAccount && ` · ${d.account}`}</>}
      amount={d.doubtful.length > 0 ? <ToCheck /> : <>{incomplete && <span className="text-amber-600">À compléter · </span>}{euros(d.gross)}</>}>
      <Row label={<>Brut{d.currency !== "EUR" && `, à ${rateText(d.rate)}`}</>} value={euros(d.gross)} />
      {d.withheld !== undefined && <Row label={`Retenue étrangère${d.withheldGuessed ? " (impôt saisi)" : ""}`} value={euros(d.withheld)} />}
      {d.withheld !== undefined && <Row label="Net de retenue étrangère" value={euros(d.gross - d.withheld)} />}
      {d.countryGuessed && (
        <p>
          {COUNTRIES[d.country!]} : proposé d'après la place boursière.
          {!incomplete && onComplete && <button type="button" className="ml-1 text-sm underline" onClick={onComplete}>Confirmer ou corriger</button>}
        </p>
      )}
      {incomplete && (
        <p>
          {!d.country ? "Le pays de la société n'est pas indiqué."
            : isWithheldTooHigh(d) ? "Plus de 35 % du brut : l'impôt saisi contient sans doute aussi l'impôt français."
            : "L'impôt retenu à l'étranger n'est pas indiqué."}
          {onComplete && <button type="button" className="ml-1 text-sm underline" onClick={onComplete}>Compléter</button>}
        </p>
      )}
    </Line>
  );
}

/** Pays, brut, retenue : mêmes colonnes pour l'en-tête et chaque pays. */
const COUNTRY_GRID = "grid grid-cols-[minmax(0,1fr)_5.25rem_5rem] gap-2";

/** Totaux d'un pays ; ses dividendes s'affichent quand on l'ouvre. */
function CountryBlock({ group, showAccount, onComplete }: { group: CountryDividends; showAccount: boolean; onComplete?: (id: string) => void }) {
  return (
    <details className="group/country border-t">
      <summary className="relative cursor-pointer list-none py-2 pl-4 text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRight className="absolute left-0 top-3 h-3 w-3 text-muted-foreground transition-transform group-open/country:rotate-90" />
        <span className={COUNTRY_GRID}>
          <span className="font-medium">{group.country ? COUNTRIES[group.country] ?? group.country : "Pays non précisé"}</span>
          <span className="text-right tabular-nums whitespace-nowrap">{euros(group.gross)}</span>
          <span className="text-right tabular-nums whitespace-nowrap">{group.withheld === undefined ? "?" : euros(group.withheld)}</span>
        </span>
        {group.incomplete > 0 && <span className="block text-xs text-amber-600">{group.incomplete} à compléter</span>}
        {group.doubtful > 0 && <span className="block text-xs text-amber-600">{group.doubtful} à vérifier, non compté{group.doubtful > 1 && "s"}</span>}
      </summary>
      <div className="pl-4">
        {group.dividends.map(d => (
          <DividendLine key={d.id} dividend={d} showAccount={showAccount} onComplete={onComplete && (() => onComplete(d.id))} />
        ))}
      </div>
    </details>
  );
}

function RatesToCheck({ rates, onDecide }: { rates: DoubtfulRate[]; onDecide: (rates: DoubtfulRate[], use: RateDecision["use"]) => void }) {
  const withEcb = rates.filter(r => r.ecb !== undefined);
  return (
    <details className="rounded-md border border-amber-500/50 p-3">
      <summary className="cursor-pointer text-sm font-medium text-amber-600">
        {plural(rates.length, "taux de change à vérifier", "taux de change à vérifier")}
      </summary>
      <p className="mt-2 text-xs text-muted-foreground">
        Le taux enregistré s'écarte de plus de 2 % du taux BCE de la date. Ton choix ne sert qu'à cette vue : la transaction,
        le PRU et les liquidités ne changent pas.
      </p>
      <div className="mt-2 max-h-80 overflow-y-auto">
        {rates.map(r => (
          <div key={r.transaction.id} className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm">
            <span>
              {r.transaction.name || r.transaction.code}, {r.transaction.type} du {formatDate(toIsoDate(r.transaction.date))}
              <span className="block text-xs text-muted-foreground">1 {r.transaction.currency} en euros</span>
            </span>
            <span className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => onDecide([r], "stored")}>Garder {rateText(r.stored)}</Button>
              {r.ecb !== undefined
                ? <Button variant="outline" size="sm" onClick={() => onDecide([r], "ecb")}>Prendre {rateText(r.ecb)} (BCE)</Button>
                : <span className="self-center text-xs text-muted-foreground">Taux BCE introuvable</span>}
            </span>
          </div>
        ))}
      </div>
      {withEcb.length > 1 && (
        <Button size="sm" className="mt-2" onClick={() => onDecide(withEcb, "ecb")}>Prendre le taux BCE pour tous</Button>
      )}
    </details>
  );
}

/** Plus-values et dividendes en euros selon les règles françaises, une année à la fois. */
export function FiscalFrance() {
  const { accounts, countryOf, portfolios, currentPortfolio, handleEditTransaction } = usePortfolio();
  const years = useMemo(() => fiscalYears(accounts), [accounts]);
  const [chosenYear, setChosenYear] = useState<number | null>(null);
  const year = chosenYear !== null && years.includes(chosenYear) ? chosenYear : years[0];

  const [rates, setRates] = useState<{ table: RateTable; complete: boolean } | null>(null);
  const [decisions, setDecisions] = useState<RateDecisions | null>(null);
  const [editing, setEditing] = useState<any>(null);

  useEffect(() => {
    let cancelled = false;
    const dates = accounts
      .filter(a => taxRegimeOf(a.portfolio) === "cto")
      .flatMap(a => a.transactions.filter(t => (a.portfolio.currency || "EUR") !== "EUR" || t.currency !== "EUR"))
      .map(t => toIsoDate(t.date));
    loadRates(dates).then(r => { if (!cancelled) setRates(r); });
    return () => { cancelled = true; };
  }, [accounts]);

  useEffect(() => {
    getSetting(SETTING)
      .then(v => setDecisions(v ? JSON.parse(v) : {}))
      .catch(() => setDecisions({}));
  }, []);

  const result = useMemo(
    () => (rates && decisions && year ? computeFiscalYear(accounts, year, rates.table, decisions) : null),
    [accounts, year, rates, decisions]
  );

  const decide = async (chosen: DoubtfulRate[], use: RateDecision["use"]) => {
    const previous = decisions ?? {};
    const next = { ...previous, ...Object.fromEntries(chosen.map(r => [r.transaction.id, { stored: r.stored, use }])) };
    setDecisions(next);
    try {
      await setSetting(SETTING, JSON.stringify(next));
    } catch (e) {
      console.error("Choix du taux fiscal :", e);
      setDecisions(previous);
      toast.error("Ton choix n'a pas pu être enregistré.");
    }
  };

  const counted = accounts.filter(a => taxRegimeOf(a.portfolio) === "cto");
  const excluded = accounts.filter(a => taxRegimeOf(a.portfolio) !== "cto");
  const names = (list: typeof accounts) => list.map(a => a.portfolio.name).join(", ");

  const editDividend = (id: string) => {
    for (const { portfolio, transactions } of accounts) {
      const t = transactions.find(x => x.id === id);
      if (t) setEditing({ ...t, type: "dividende", tax: t.tax ?? 0, taxCountry: t.taxCountry || countryOf?.(t.code), editId: t.id, portfolioId: portfolio.id });
    }
  };

  if (counted.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        {accounts.some(a => taxRegimeOf(a.portfolio) === "pea")
          ? "Dans un PEA, les ventes et les dividendes ne sont pas imposés un par un : c'est un retrait qui peut l'être."
          : "Ce compte n'est pas calculé ici."}
        {" "}Le type fiscal se change dans les paramètres du portefeuille.
      </p>
    );
  }
  if (!year) return <p className="py-8 text-center text-sm text-muted-foreground">Aucune vente ni dividende sur ce compte.</p>;
  if (!result || !rates) return <p className="py-8 text-center text-sm text-muted-foreground">Calcul en cours…</p>;

  const doubtful = doubtfulRates(result);
  const salesOut = result.sales.filter(s => s.doubtful.length > 0).length;
  const dividendsOut = result.dividends.filter(d => d.doubtful.length > 0).length;
  const showAccount = counted.length > 1;
  const guessed = new Set(result.dividends.filter(d => d.countryGuessed).map(d => normalizeCode(d.code))).size;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <label htmlFor="fiscal-year" className="text-sm">Année</label>
        <select id="fiscal-year" value={year} onChange={e => setChosenYear(Number(e.target.value))}
          className="border rounded px-2 py-1 text-sm bg-background text-foreground">
          {years.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>

      {!rates.complete && (
        <p className="text-sm text-amber-600">Certains taux BCE n'ont pas pu être chargés. Recharge la page pour finir le contrôle.</p>
      )}
      {result.ignoredSales.length > 0 && (
        <p className="text-sm text-amber-600">
          Vente(s) impossible(s) à calculer, faute de titres en face : {result.ignoredSales.map(t => `${t.code} du ${formatDate(toIsoDate(t.date))}`).join(", ")}.
          Vérifie s'il manque un achat ou si l'action a été divisée.
        </p>
      )}
      {doubtful.length > 0 && <RatesToCheck rates={doubtful} onDecide={decide} />}

      <div className="grid gap-4 md:grid-cols-2 items-start">
        <section className="rounded-lg border p-4">
          <h3 className="text-sm text-muted-foreground">{result.net < 0 ? "Moins-value" : "Plus-value"} nette {year}</h3>
          <p className={`text-2xl font-bold ${tone(result.net)}`}>{signedEuros(result.net)}</p>
          <p className="text-xs text-muted-foreground">Gains {euros(result.gains)} · Pertes {euros(result.losses)}</p>
          {salesOut > 0 && <p className="text-xs text-amber-600">{plural(salesOut, "vente à vérifier, non comptée", "ventes à vérifier, non comptées")}</p>}
          <details className="mt-3">
            <summary className="cursor-pointer text-sm">{plural(result.sales.length, "vente", "ventes")}</summary>
            <div className="mt-2">{result.sales.map(s => <SaleLine key={s.id} sale={s} showAccount={showAccount} />)}</div>
          </details>
        </section>

        <section className="rounded-lg border p-4">
          <h3 className="text-sm text-muted-foreground">Dividendes bruts {year}</h3>
          <p className="text-2xl font-bold">{euros(result.grossDividends)}</p>
          <p className="text-xs text-muted-foreground">Dont retenue étrangère{result.incompleteDividends > 0 && " connue"} {euros(result.withheld)}</p>
          {dividendsOut > 0 && <p className="text-xs text-amber-600">{plural(dividendsOut, "dividende à vérifier, non compté", "dividendes à vérifier, non comptés")}</p>}
          {result.incompleteDividends > 0 && (
            <p className="text-xs text-amber-600">
              {plural(result.incompleteDividends, "dividende à compléter", "dividendes à compléter")} : pays ou retenue étrangère
            </p>
          )}
          {guessed > 0 && (
            <p className="text-xs text-muted-foreground">{plural(guessed, "pays proposé", "pays proposés")} d'après la place boursière, à vérifier</p>
          )}
          {!countryOf && result.dividends.length > 0 && (
            <p className="text-xs text-muted-foreground">Pour indiquer le pays et la retenue, exécute d'abord le script Supabase 04_retenue_dividendes.sql.</p>
          )}
          {result.dividends.length > 0 && (
            <div className="mt-3">
              <p className={`${COUNTRY_GRID} pl-4 pb-1 text-xs text-muted-foreground`}>
                <span>Par pays</span><span className="text-right">Brut</span><span className="text-right">Retenue</span>
              </p>
              {dividendsByCountry(result.dividends).map(c => (
                <CountryBlock key={c.country ?? ""} group={c} showAccount={showAccount}
                  onComplete={countryOf ? editDividend : undefined} />
              ))}
            </div>
          )}
        </section>
      </div>

      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer">Ce que ce calcul couvre</summary>
        <ul className="mt-2 list-disc pl-5 space-y-1 text-xs">
          <li>Compté : {names(counted)}.{excluded.length > 0 && ` Non compté (PEA ou autre règle) : ${names(excluded)}.`}</li>
          <li>Chaque achat et chaque vente est converti au taux de sa date. Le prix d'achat est le prix moyen, compte par compte.</li>
          <li>Non compris : pertes des années passées, crédit d'impôt utilisable, gains de change sur les liquidités.</li>
          <li>Le pays proposé est celui de la place boursière, sauf exceptions connues. Seul le siège de la société compte.</li>
          <li>Une division d'action ou un transfert entre comptes peut fausser le résultat.</li>
          <li>Sert à préparer et à contrôler. L'IFU du courtier reste la référence.</li>
        </ul>
      </details>

      <DividendDialog open={!!editing} onOpenChange={open => { if (!open) setEditing(null); }}
        onEditTransaction={handleEditTransaction} currentPortfolio={currentPortfolio} portfolios={portfolios} initialData={editing ?? undefined} />
    </div>
  );
}
