import { useMemo, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { Position } from "./CurrentPositions";
import { usePortfolio } from "./PortfolioLayout";
import { usePriceSeries } from "../hooks/usePriceSeries";
import {
  addDays, annualize, benchmarkGrowth, benchmarkReturn, computePerformance, findPriceIssues, maxDrawdown, neededPrices, periodStart, type PerformanceAccount,
} from "../utils/performance";
import { normalizeCode } from "../utils/positions";
import { formatCurrency, formatDate, formatMonthYear, formatNumber, formatSignedPercent } from "../utils/format";

/** Indices hors dividendes réinvestis. Devise fixée ici : Yahoo ne la donne pas pour le MSCI World. */
const BENCHMARKS = [
  { code: "^990100-USD-STRD", label: "MSCI World", currency: "USD" },
  { code: "^FCHI", label: "CAC 40", currency: "EUR" },
] as const;
const PERIODS = [
  { years: 5, label: "5 ans" },
  { years: 3, label: "3 ans" },
  { years: 1, label: "1 an" },
  { years: 0, label: "Depuis le 1er janvier" },
] as const;
/** Le tableau par année ne suit pas le menu de durée : il part toujours de cette date. */
const TABLE_SINCE = "2022-01-01";
const STORAGE_KEY = "perf_benchmark";
const PERIOD_KEY = "perf_period";

const tone = (v: number) => (v >= 0 ? "text-positive" : "text-negative");
const percent = (v: number | undefined) => (v === undefined ? "—" : formatSignedPercent(Math.round(v * 1000) / 10 || 0, 1)); // « || 0 » évite « -0,0 % »
const gap = (a: number, b: number | undefined) => (b === undefined ? "—" : `${a - b > 0 ? "+" : ""}${formatNumber((a - b) * 100, 1)} pts`);

function ComparisonTable({ title, label, rows }: {
  title: string; label: string; rows: { key: string; name: string; own: number; index: number | undefined }[];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-muted-foreground">
            <th className="py-2 pr-2 text-left font-medium">{title}</th>
            <th className="py-2 px-2 text-right font-medium">Toi</th>
            <th className="py-2 px-2 text-right font-medium">{label}</th>
            <th className="py-2 pl-2 text-right font-medium">Écart</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.key} className="border-b last:border-0">
              <td className="py-2 pr-2 font-medium">{r.name}</td>
              <td className={`py-2 px-2 text-right whitespace-nowrap ${tone(r.own)}`}>{percent(r.own)}</td>
              <td className="py-2 px-2 text-right whitespace-nowrap text-muted-foreground">{percent(r.index)}</td>
              <td className={`py-2 pl-2 text-right whitespace-nowrap font-medium ${r.index === undefined ? "text-muted-foreground" : tone(r.own - r.index)}`}>{gap(r.own, r.index)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Performance hors dépôts et retraits, comparée à un indice. `positions` : positions du jour, valorisées. */
export function RealPerformance({ positions }: { positions: Position[] }) {
  const { accounts, currentPortfolio, getRateAt } = usePortfolio();
  const currency = currentPortfolio?.currency || "EUR";
  const today = new Date().toISOString().slice(0, 10);
  const [chosen, setChosen] = useState(() => localStorage.getItem(STORAGE_KEY));
  const benchmark = BENCHMARKS.find(b => b.code === chosen) ?? BENCHMARKS[0];

  const [period, setPeriod] = useState(() => localStorage.getItem(PERIOD_KEY));
  const { years } = PERIODS.find(p => String(p.years) === period) ?? PERIODS[0];
  const since = periodStart(years, today);

  const held = useMemo(() => neededPrices(accounts, today, TABLE_SINCE), [accounts, today]);
  const series = usePriceSeries(held);
  const indexSeries = usePriceSeries([{ code: benchmark.code, from: addDays(TABLE_SINCE, -31), to: today }]);

  const result = useMemo(() => {
    if (!series) return null;
    const ctx = { currency, today, since, getRateAt, series };
    const measured = new Set(held.map(n => n.code));
    const inputs: PerformanceAccount[] = accounts.map(({ portfolio, transactions }) => ({
      id: portfolio.id, name: portfolio.name, transactions,
      settings: { currency: portfolio.currency || "EUR", cashByCurrencySince: portfolio.fees?.cashByCurrencySince },
      positions: positions.filter(p => (p.portfolioId ?? portfolio.id) === portfolio.id),
    }));
    return {
      overall: computePerformance(inputs, ctx),
      // Période la plus longue : elle porte aussi les avertissements
      yearly: computePerformance(inputs, { ...ctx, since: TABLE_SINCE }),
      byAccount: inputs.length > 1
        ? inputs.flatMap(a => { const perf = computePerformance([a], ctx); return perf ? [{ id: a.id, name: a.name, perf }] : []; })
        : [],
      issues: findPriceIssues(accounts.flatMap(a => a.transactions).filter(t => measured.has(normalizeCode(t.code))), ctx),
    };
  }, [series, held, currency, today, since, getRateAt, accounts, positions]);

  const choose = (code: string) => { localStorage.setItem(STORAGE_KEY, code); setChosen(code); };
  const choosePeriod = (value: string) => { localStorage.setItem(PERIOD_KEY, value); setPeriod(value); };

  const body = () => {
    if (!result) return <p className="py-8 text-center text-sm text-muted-foreground">Chargement des cours passés…</p>;
    const { overall, yearly, byAccount, issues } = result;

    const prices = indexSeries?.[benchmark.code]?.prices;
    const index = prices && { prices, currency: benchmark.currency };
    const ctx = { currency, getRateAt };
    const yearStart = yearly?.points[0].date;
    const yearTable = yearly && (
      <ComparisonTable title="Année" label={benchmark.label} rows={yearly.years.map(y => ({
        key: String(y.year),
        name: y.from === yearStart && !y.from.endsWith("-12-31") ? `${y.year} (dès le ${formatDate(addDays(y.from, 1), { day: "numeric", month: "short" })})`
          : y.to === today && !today.endsWith("-12-31") ? `${y.year} (en cours)` : String(y.year),
        own: y.value, index: benchmarkReturn(index, y.from, y.to, ctx),
      }))} />
    );
    if (!overall || !yearly) {
      return (
        <div className="space-y-6">
          <p className="py-8 text-center text-sm text-muted-foreground">Rien à mesurer depuis le {formatDate(since)}.</p>
          {yearTable}
        </div>
      );
    }
    const dates = overall.points.map(p => p.date);
    const start = dates[0];
    const indexGrowth = benchmarkGrowth(index, dates, ctx);
    const indexTotal = benchmarkReturn(index, start, today, ctx);
    const annualized = annualize(overall.total, start, today);
    const drawdown = maxDrawdown(overall.points);
    const indexDrawdown = indexGrowth.length > 0 ? maxDrawdown(indexGrowth) : undefined;
    const short = years === 0 && overall.points.length < 20;
    const chart = overall.points.map((p, i) => ({
      date: p.date, own: (p.growth - 1) * 100, index: indexGrowth[i] ? (indexGrowth[i].growth - 1) * 100 : undefined,
    }));

    const warnings = [
      yearly.missingDeposits.length > 0 && `Des dépôts semblent manquer : tes achats dépassent les liquidités saisies, jusqu'à ${yearly.missingDeposits
        .map(m => `${formatCurrency(m.amount, m.currency, 0)} (${m.account})`).join(", ")}. Ils sont supposés faits le jour où l'argent a manqué. Saisis-les à leur vraie date pour un résultat plus juste.`,
      issues.inconsistent.length > 0 && `Cours très différent de ton prix d'achat ou de vente : ${issues.inconsistent.join(", ")}. Vérifie la devise, ou si l'action a été divisée. Le résultat peut être faux.`,
      issues.missing.length > 0 && `Pas de cours passé pour ${issues.missing.join(", ")} : compté à son prix d'achat jusqu'à sa vente ou jusqu'à aujourd'hui.`,
      indexSeries && indexTotal === undefined && `${benchmark.label} : pas de cours au ${formatDate(start)}, la comparaison est incomplète.`,
    ].filter((w): w is string => !!w);
    const levels = chart.flatMap(c => [c.own, c.index ?? 0]);
    const spread = Math.max(...levels) - Math.min(...levels);
    const axisDigits = spread < 0.5 ? 2 : spread < 5 ? 1 : 0;

    return (
      <div className="space-y-6">
        {warnings.length > 0 && (
          <details className="text-sm text-amber-600">
            <summary className="cursor-pointer">{warnings.length > 1 ? `${warnings.length} points à vérifier` : "1 point à vérifier"}</summary>
            <ul className="mt-2 list-disc pl-5 space-y-1 text-xs">
              {warnings.map(w => <li key={w}>{w}</li>)}
            </ul>
          </details>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <p className="text-sm font-medium text-muted-foreground">Depuis le {formatDate(addDays(start, 1))}</p>
            <p className={`text-2xl font-bold ${tone(overall.total)}`}>{percent(overall.total)}</p>
            <p className="text-xs text-muted-foreground">{benchmark.label} : {percent(indexTotal)}</p>
          </div>
          <div>
            <p className="text-sm font-medium text-muted-foreground">En moyenne par an</p>
            <p className={`text-2xl font-bold ${annualized === undefined ? "" : tone(annualized)}`}>{percent(annualized)}</p>
            <p className="text-xs text-muted-foreground">
              {annualized === undefined ? "Moins d'un an mesuré"
                : `${benchmark.label} : ${percent(indexTotal === undefined ? undefined : annualize(indexTotal, start, today))}`}
            </p>
          </div>
          <div>
            <p className="text-sm font-medium text-muted-foreground">Plus forte baisse</p>
            <p className="text-2xl font-bold text-negative">{percent(drawdown?.value ?? 0)}</p>
            <p className="text-xs text-muted-foreground">
              {drawdown && `${formatMonthYear(drawdown.from)} à ${formatMonthYear(drawdown.to)} · `}
              {benchmark.label} : {percent(indexDrawdown === undefined ? undefined : indexDrawdown?.value ?? 0)}
            </p>
          </div>
        </div>

        <div className="h-[240px] sm:h-[320px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chart}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="date" tickFormatter={d => (short ? formatDate(d, { day: "numeric", month: "short" }) : formatMonthYear(d))} minTickGap={40} />
              <YAxis width={55} tickFormatter={(v: number) => `${formatNumber(v, axisDigits)} %`} />
              <Tooltip formatter={v => formatSignedPercent(v as number, 1)} labelFormatter={d => formatDate(String(d))} />
              <Legend />
              <Line type="monotone" dataKey="own" name="Toi" stroke="#0088FE" strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="index" name={benchmark.label} stroke="#94a3b8" strokeWidth={2} strokeDasharray="5 5" dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div className={byAccount.length > 1 ? "grid gap-6 md:grid-cols-2 items-start" : ""}>
          {yearTable}
          {byAccount.length > 1 && (
            <ComparisonTable title="Portefeuille" label={benchmark.label} rows={byAccount.map(({ id, name, perf }) => ({
              key: id, name: `${name} (depuis ${formatMonthYear(addDays(perf.points[0].date, 1))})`,
              own: perf.total, index: benchmarkReturn(index, perf.points[0].date, today, ctx),
            }))} />
          )}
        </div>

        <details className="text-sm text-muted-foreground">
          <summary className="cursor-pointer">Comment c'est calculé</summary>
          <ul className="mt-2 list-disc pl-5 space-y-1 text-xs">
            <li>Le menu de durée règle les chiffres, la courbe et la comparaison par portefeuille. Le tableau par année part toujours du {formatDate(TABLE_SINCE)}.</li>
            <li>Les titres et liquidités déjà détenus au début de la période comptent pour leur valeur à cette date.</li>
            <li>Un dépôt n'est pas compté comme un gain, ni un retrait comme une perte. Un retrait oublié améliore à tort le résultat.</li>
            <li>Les liquidités, les dividendes encaissés, les frais et les changes sont compris, tout est en {currency}.</li>
            <li>L'indice est hors dividendes réinvestis{benchmark.currency !== currency && `, converti de ${benchmark.currency} en ${currency}`}. Tes dividendes encaissés, eux, sont comptés dans ta performance.</li>
            <li>La plus forte baisse est mesurée chaque semaine : une chute de quelques jours peut ne pas apparaître.</li>
            <li>Les filtres de dates ci-dessous ne s'appliquent pas à cet encadré.</li>
          </ul>
        </details>
      </div>
    );
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Performance réelle</CardTitle>
          <select aria-label="Durée" value={years} onChange={e => choosePeriod(e.target.value)} className="border rounded px-2 py-1 text-sm bg-background text-foreground">
            {PERIODS.map(p => <option key={p.years} value={p.years}>{p.label}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          Comparer à
          <select value={benchmark.code} onChange={e => choose(e.target.value)} className="border rounded px-2 py-1 text-sm bg-background text-foreground">
            {BENCHMARKS.map(b => <option key={b.code} value={b.code}>{b.label}</option>)}
          </select>
        </label>
      </CardHeader>
      <CardContent>{body()}</CardContent>
    </Card>
  );
}
