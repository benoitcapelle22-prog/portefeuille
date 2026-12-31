import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Position } from "./CurrentPositions";
import { Transaction } from "./TransactionForm";
import { ClosedPosition } from "./ClosedPositions";
import {
  PieChart, Pie, Cell, ResponsiveContainer,
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, Legend,
  BarChart, Bar
} from "recharts";
import { getPricesForDate, fetchAndSavePricesForDate } from "../../services/pricesHistory";
import { TrendingUp, TrendingDown, DollarSign, Activity, Wallet, X, ArrowUp, ArrowDown, Minus, Info, BarChart3, Target } from "lucide-react";
import { TabNav } from "./TabNav";
import { useState, useMemo, useEffect } from "react";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip";
import { grossAmount, marketValue, netDividend, normalizeCode, portfolioTotals, toIsoDate, valuePositionsAt } from "../utils/positions";
import { formatCurrency as formatCurrencyUtil, formatDate, formatMonthYear } from "../utils/format";

const COLORS = ['#0088FE', '#00C49F', '#FFBB28', '#FF8042', '#8884D8', '#82CA9D', '#FFC658', '#8DD1E1', '#D084D0', '#A4DE6C'];

type Tab = "valorisation" | "performance" | "trading";

interface DashboardProps {
  positions: Position[];
  transactions: Transaction[];
  closedPositions: ClosedPosition[];
  portfolioCurrency?: string;
  cash?: number;
  /** Liquidités à une date passée, dans la devise affichée. */
  cashAt: (date: string) => number;
  /** « 1 EUR = ? devise » à une date passée ; taux du jour à partir d'aujourd'hui. */
  getRateAt: (date: string) => (currency: string) => number;
  /** Devise des cours en ligne, par code de titre. */
  quoteCurrency?: (code: string) => string | null | undefined;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function getYear(dateStr: string): number {
  // Supporte DD/MM/YYYY et YYYY-MM-DD
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateStr)) {
    return parseInt(dateStr.split("/")[2]);
  }
  return new Date(dateStr).getFullYear();
}

function getMonth(dateStr: string): number {
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateStr)) {
    return parseInt(dateStr.split("/")[1]) - 1;
  }
  return new Date(dateStr).getMonth();
}

/** Dernier jour du mois d'une date YYYY-MM-DD. */
function lastDayOfMonth(date: string): string {
  const [year, month] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function deltaColor(val: number, higherIsBetter = true) {
  if (val === 0) return "text-muted-foreground";
  return (val > 0) === higherIsBetter ? "text-positive" : "text-negative";
}

function DeltaBadge({ val, unit = "", higherIsBetter = true, fmt }: {
  val: number;
  unit?: string;
  higherIsBetter?: boolean;
  fmt?: (v: number) => string;
}) {
  const color = deltaColor(val, higherIsBetter);
  const Icon = val > 0 ? ArrowUp : val < 0 ? ArrowDown : Minus;
  const label = fmt ? fmt(Math.abs(val)) : `${Math.abs(val).toFixed(1)}${unit}`;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${color}`}>
      <Icon className="h-3 w-3" />
      {label}
    </span>
  );
}

// ── Calcul des stats pour une année ──────────────────────────────────────────

function calcStats(closed: ClosedPosition[], year: number) {
  const cp = closed.filter(p => getYear(p.saleDate) === year);
  const successful = cp.filter(p => (p.gainLoss || 0) > 0);
  const failed     = cp.filter(p => (p.gainLoss || 0) < 0);
  const totalTrades = cp.length;
  const successRate = totalTrades > 0 ? (successful.length / totalTrades) * 100 : 0;
  const gains  = successful.reduce((s, p) => s + (p.gainLoss || 0), 0);
  const losses = Math.abs(failed.reduce((s, p) => s + (p.gainLoss || 0), 0));
  const ratio  = losses > 0 ? gains / losses : gains > 0 ? Infinity : 0;
  const avgGain = successful.length > 0 ? gains / successful.length : 0;
  const avgLoss = failed.length     > 0 ? losses / failed.length    : 0;
  return { totalTrades, successful: successful.length, failed: failed.length, successRate, gains, losses, ratio, avgGain, avgLoss };
}

// ── Calcul courbe cumul mensuel pour une année ────────────────────────────────

const MONTH_LABELS = ["Jan", "Fév", "Mar", "Avr", "Mai", "Jun", "Jul", "Aoû", "Sep", "Oct", "Nov", "Déc"];

function cumulByMonth(closed: ClosedPosition[], transactions: Transaction[], year: number): { month: string; value: number }[] {
  const result: { month: string; value: number }[] = [];
  let cumul = 0;
  for (let m = 0; m < 12; m++) {
    const trades = closed.filter(p => getYear(p.saleDate) === year && getMonth(p.saleDate) === m);
    cumul += trades.reduce((s, p) => s + (p.gainLoss || 0), 0);
    const divs = transactions.filter(t => t.type === "dividende" && getYear(t.date) === year && getMonth(t.date) === m);
    cumul += divs.reduce((s, t) => s + grossAmount(t), 0);
    result.push({ month: MONTH_LABELS[m], value: cumul });
  }
  return result;
}

// ── Composant principal ───────────────────────────────────────────────────────

export function Dashboard({
  positions,
  transactions,
  closedPositions,
  portfolioCurrency = "EUR",
  cash = 0,
  cashAt,
  getRateAt,
  quoteCurrency,
}: DashboardProps) {
  const [activeTab, setActiveTab] = useState<Tab>("valorisation");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [yearFilter, setYearFilter] = useState("all");
  /** Cours mensuels : date → code → cours, en devise du titre. */
  const [monthlyPrices, setMonthlyPrices] = useState<Record<string, Record<string, number>>>({});
  /** Devise des cours mensuels, y compris pour les titres vendus. */
  const [historyCurrencies, setHistoryCurrencies] = useState<Record<string, string>>({});
  const [historicalPrices, setHistoricalPrices] = useState<Record<string, number>>({});

  useEffect(() => {
    const symbols = Array.from(
      new Set(
        transactions
          .filter(t => t.type === "achat" || t.type === "vente")
          .map(t => t.code.trim().toUpperCase())
          .filter(Boolean)
      )
    );
    if (symbols.length === 0) { setMonthlyPrices({}); return; }

    let cancelled = false;

    (async () => {
      try {
        const byDate: Record<string, Record<string, number>> = {};
        const currencies: Record<string, string> = {};
        const BATCH = 5;
        for (let i = 0; i < symbols.length; i += BATCH) {
          if (cancelled) return;
          await Promise.all(symbols.slice(i, i + BATCH).map(async (symbol) => {
            try {
              const url = import.meta.env.DEV
                ? `/yahoo-proxy/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1mo&range=5y`
                : `/api/history?symbol=${encodeURIComponent(symbol)}&interval=1mo`;
              const res = await fetch(url);
              if (!res.ok) return;
              const data = await res.json();

              let prices: { date: string; close: number }[] = [];
              if (import.meta.env.DEV) {
                const result = data?.chart?.result?.[0];
                if (!result) return;
                if (result.meta?.currency) currencies[symbol] = result.meta.currency;
                const ts: number[] = result.timestamp ?? [];
                const cl: (number | null)[] = result.indicators?.quote?.[0]?.close ?? [];
                prices = ts
                  .map((t, i) => ({ date: new Date(t * 1000).toISOString().split("T")[0], close: cl[i] as number }))
                  .filter(p => p.close !== null && p.close !== undefined && Number.isFinite(p.close));
              } else {
                prices = data.prices ?? [];
                if (data.currency) currencies[symbol] = data.currency;
              }

              for (const { date, close } of prices) {
                (byDate[date.substring(0, 10)] ??= {})[symbol] = close;
              }
            } catch { /* ignore */ }
          }));
        }

        if (!cancelled) { setHistoryCurrencies(currencies); setMonthlyPrices(byDate); }
      } catch (e) {
        console.warn("[portfolioChart] error:", e);
      }
    })();

    return () => { cancelled = true; };
  }, [transactions]);

  const currentYear = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = useState(currentYear);

  const formatCurrency = (value: number) => formatCurrencyUtil(value, portfolioCurrency);

  // Années disponibles pour l'onglet valorisation/performance
  const availableYearsValPerf = useMemo(() => {
    const txYears = transactions.map(t => getYear(t.date));
    const cpYears = closedPositions.map(p => getYear(p.saleDate));
    const years = Array.from(new Set([...txYears, ...cpYears])).sort((a, b) => b - a);
    return years;
  }, [transactions, closedPositions]);

  const filteredTransactions = transactions.filter(t => {
    const d = new Date(t.date);
    const matchYear = yearFilter === "all" || getYear(t.date) === parseInt(yearFilter);
    return matchYear && (!startDate || d >= new Date(startDate)) && (!endDate || d <= new Date(endDate));
  });

  const filteredClosedPositions = closedPositions.filter(p => {
    const d = new Date(p.saleDate);
    const matchYear = yearFilter === "all" || getYear(p.saleDate) === parseInt(yearFilter);
    return matchYear && (!startDate || d >= new Date(startDate)) && (!endDate || d <= new Date(endDate));
  });

  const hasActiveFilters = startDate !== "" || endDate !== "" || yearFilter !== "all";
  const resetFilters = () => { setStartDate(""); setEndDate(""); setYearFilter("all"); };

  // Années disponibles dans les positions clôturées (onglet trading)
  const availableYears = useMemo(() => {
    const years = Array.from(new Set(closedPositions.map(p => getYear(p.saleDate)))).sort((a, b) => b - a);
    return years.length > 0 ? years : [currentYear];
  }, [closedPositions]);

  // ── Calculs valorisation ──────────────────────────────────────────────────
  const valuationAt = useMemo(
    () => (date: string) => ({
      portfolioCurrency,
      getRate: getRateAt(date),
      quoteCurrency: (code: string) => quoteCurrency?.(code) ?? historyCurrencies[code],
    }),
    [portfolioCurrency, getRateAt, quoteCurrency, historyCurrencies]
  );
  const today = new Date().toISOString().split("T")[0];
  const cutoff = endDate || (yearFilter !== "all" ? `${yearFilter}-12-31` : null);
  const isHistorical = cutoff !== null;

  // Positions et liquidités à la date de fin du filtre, sinon celles du jour
  const displayPositions = useMemo(
    () => cutoff ? valuePositionsAt(transactions, positions, cutoff, today, historicalPrices, valuationAt(cutoff)) : positions,
    [transactions, positions, cutoff, today, historicalPrices, valuationAt]
  );
  const displayCash = cutoff ? cashAt(cutoff) : cash;
  const totals = portfolioTotals(displayPositions, displayCash);

  // Cours à une date passée : base d'abord, puis Yahoo pour les manquants
  const historicalSymbols = Array.from(new Set(displayPositions.map(p => normalizeCode(p.code)))).sort().join("|");
  useEffect(() => {
    setHistoricalPrices({});
    if (!cutoff || cutoff >= today || !historicalSymbols) return;
    const syms = historicalSymbols.split("|");
    let cancelled = false;

    (async () => {
      try {
        const dbPrices = await getPricesForDate(syms, cutoff);
        const missingSyms = syms.filter(s => dbPrices[s] === undefined);
        let fetchedPrices: Record<string, number> = {};
        if (missingSyms.length > 0 && !cancelled) {
          fetchedPrices = (await fetchAndSavePricesForDate(missingSyms, cutoff)).pricesBySymbol;
        }
        if (!cancelled) setHistoricalPrices({ ...dbPrices, ...fetchedPrices });
      } catch (e) {
        console.warn("[historicalPrices] error:", e);
      }
    })();

    return () => { cancelled = true; };
  }, [cutoff, today, historicalSymbols]);

  // Courbe mensuelle. Les données Yahoo sont datées au 1er du mois mais représentent le cours
  // de fin de mois → on applique toutes les transactions du mois. Le mois courant est exclu
  // (bougie incomplète) : il est ajouté avec les cours du jour au rendu.
  const portfolioChart = useMemo(() => {
    const firstDate = transactions
      .filter(t => t.type === "achat" || t.type === "vente")
      .map(t => toIsoDate(t.date)).sort()[0];
    const byMonth = new Map<string, { month: string; valuation: number; invested: number }>();
    if (!firstDate) return [];
    for (const date of Object.keys(monthlyPrices).sort()) {
      if (date < firstDate || date.substring(0, 7) >= today.substring(0, 7)) continue;
      const endOfMonth = `${date.substring(0, 7)}-31`; // borne de comparaison, pas une date réelle
      const held = valuePositionsAt(transactions, positions, endOfMonth, today, monthlyPrices[date], valuationAt(lastDayOfMonth(date)));
      if (!held.some(p => monthlyPrices[date][normalizeCode(p.code)] !== undefined)) continue;
      const { marketValue: value, invested } = portfolioTotals(held, 0);
      const month = formatMonthYear(date);
      byMonth.set(month, { month, valuation: value, invested });
    }
    return [...byMonth.values()];
  }, [monthlyPrices, transactions, positions, today, valuationAt]);

  const realizedGainLoss          = filteredClosedPositions.reduce((sum, p) => sum + (p.gainLoss || 0), 0);
  const totalDividends            = filteredTransactions
    .filter(t => t.type === "dividende")
    .reduce((sum, t) => sum + netDividend(t), 0);
  const totalGainLoss        = totals.latentGainLoss + realizedGainLoss + totalDividends;
  const totalGainLossPercent = totals.invested > 0 ? (totalGainLoss / totals.invested) * 100 : 0;

  // ── Calculs performance ───────────────────────────────────────────────────
  const performanceByStock = positions
    .filter(p => p.latentGainLoss !== undefined)
    .map(p => ({ name: p.code, gainLoss: p.latentGainLoss || 0, percent: p.latentGainLossPercent || 0 }))
    .sort((a, b) => b.gainLoss - a.gainLoss).slice(0, 10);

  const dividendsByMonth = filteredTransactions
    .filter(t => t.type === "dividende")
    .reduce((acc, t) => {
      const month = formatMonthYear(t.date);
      const amount = netDividend(t);
      const ex = acc.find(i => i.month === month);
      if (ex) ex.amount += amount; else acc.push({ month, amount });
      return acc;
    }, [] as { month: string; amount: number }[])
    .sort((a, b) => {
      const [mA, yA] = a.month.split(" ");
      const [mB, yB] = b.month.split(" ");
      return new Date(`${mA} 1, ${yA}`).getTime() - new Date(`${mB} 1, ${yB}`).getTime();
    });

  const percentOfHoldings = (value: number) => totals.marketValue > 0 ? (value / totals.marketValue) * 100 : 0;

  const portfolioDistribution = displayPositions
    .map(p => ({ name: p.code, value: marketValue(p), percent: percentOfHoldings(marketValue(p)) }))
    .filter(p => p.value > 0)
    .sort((a, b) => b.value - a.value);

  const valueBySector = new Map<string, number>();
  for (const p of displayPositions) {
    const sector = p.sector || "Non défini";
    valueBySector.set(sector, (valueBySector.get(sector) ?? 0) + marketValue(p));
  }
  const sectorDistribution = Array.from(valueBySector, ([name, value]) => ({ name, value, percent: percentOfHoldings(value) }))
    .filter(s => s.value > 0)
    .sort((a, b) => b.value - a.value);

  // ── Calculs stat trading N / N-1 ─────────────────────────────────────────
  const N   = selectedYear;
  const N1  = selectedYear - 1;
  const sN  = calcStats(closedPositions, N);
  const sN1 = calcStats(closedPositions, N1);

  const cumulN  = cumulByMonth(closedPositions, transactions, N);
  const cumulN1 = cumulByMonth(closedPositions, transactions, N1);

  const grossDividendsN = transactions
    .filter(t => t.type === "dividende" && getYear(t.date) === N)
    .reduce((sum, t) => sum + grossAmount(t), 0);
  const grossDividendsN1 = transactions
    .filter(t => t.type === "dividende" && getYear(t.date) === N1)
    .reduce((sum, t) => sum + grossAmount(t), 0);

  const ratioAdjN  = sN.losses  > 0 ? (sN.gains  + grossDividendsN)  / sN.losses  : (sN.gains  + grossDividendsN)  > 0 ? Infinity : 0;
  const ratioAdjN1 = sN1.losses > 0 ? (sN1.gains + grossDividendsN1) / sN1.losses : (sN1.gains + grossDividendsN1) > 0 ? Infinity : 0;

  // Pour l'année N en cours : null sur les mois pas encore écoulés
  const todayMonth = new Date().getMonth(); // 0-based
  const isCurrentYear = N === new Date().getFullYear();

  const cumulData = MONTH_LABELS.map((month, i) => ({
    month,
    [String(N)]:  (isCurrentYear && i > todayMonth) ? null : cumulN[i].value,
    [String(N1)]: cumulN1[i].value,
  }));

  // Barres groupées N vs N-1
  const barData = [
    { metric: "Trades",         n: sN.totalTrades,  n1: sN1.totalTrades  },
    { metric: "Gagnants",       n: sN.successful,   n1: sN1.successful   },
    { metric: "Perdants",       n: sN.failed,       n1: sN1.failed       },
  ];

  const gainBarData = [
    { metric: "Gains",          n: sN.gains,        n1: sN1.gains        },
    { metric: "Pertes",         n: sN.losses,       n1: sN1.losses       },
    { metric: "Gain moy.",      n: sN.avgGain,      n1: sN1.avgGain      },
    { metric: "Perte moy.",     n: sN.avgLoss,      n1: sN1.avgLoss      },
  ];

  // ── Tableau récap ─────────────────────────────────────────────────────────
  const tableRows = [
    { label: "Nb trades",         vN: sN.totalTrades,  vN1: sN1.totalTrades,  fmt: (v: number) => String(v),            higherIsBetter: true  },
    { label: "Trades gagnants",   vN: sN.successful,   vN1: sN1.successful,   fmt: (v: number) => String(v),            higherIsBetter: true  },
    { label: "Trades perdants",   vN: sN.failed,       vN1: sN1.failed,       fmt: (v: number) => String(v),            higherIsBetter: false },
    { label: "Taux de réussite",  vN: sN.successRate,  vN1: sN1.successRate,  fmt: (v: number) => `${v.toFixed(1)}%`,   higherIsBetter: true  },
    { label: "Ratio Gain/Perte",  vN: ratioAdjN === Infinity ? 999 : ratioAdjN, vN1: ratioAdjN1 === Infinity ? 999 : ratioAdjN1, fmt: (v: number) => v >= 999 ? "∞" : v.toFixed(2), higherIsBetter: true },
    { label: "Gains totaux",      vN: sN.gains,         vN1: sN1.gains,         fmt: formatCurrency,                      higherIsBetter: true  },
    { label: "Pertes totales",    vN: sN.losses,        vN1: sN1.losses,        fmt: formatCurrency,                      higherIsBetter: false },
    { label: "Dividendes bruts",  vN: grossDividendsN,  vN1: grossDividendsN1,  fmt: formatCurrency,                      higherIsBetter: true  },
    { label: "Gains/Pertes net",  vN: sN.gains - sN.losses + grossDividendsN, vN1: sN1.gains - sN1.losses + grossDividendsN1, fmt: formatCurrency, higherIsBetter: true  },
    { label: "Gain moyen",        vN: sN.avgGain,      vN1: sN1.avgGain,      fmt: formatCurrency,                      higherIsBetter: true  },
    { label: "Perte moyenne",     vN: sN.avgLoss,      vN1: sN1.avgLoss,      fmt: formatCurrency,                      higherIsBetter: false },
  ];

  const tabs = [
    { key: "valorisation" as Tab, label: "Valorisation", icon: BarChart3 },
    { key: "performance"  as Tab, label: "Performance",  icon: TrendingUp },
    { key: "trading"      as Tab, label: "Stat Trading", icon: Target },
  ];

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-6">

      {/* Onglets */}
      <TabNav tabs={tabs} active={activeTab} onChange={setActiveTab} />

      {/* Filtre dates + année (valorisation + performance) */}
      {activeTab !== "trading" && (
        <Card>
          <CardContent className="pt-6">
            <div className="flex gap-3 items-center flex-wrap">
              <select
                value={yearFilter}
                onChange={e => setYearFilter(e.target.value)}
                className="border rounded px-2 py-1 text-sm bg-background text-foreground"
              >
                <option value="all">Toutes les années</option>
                {availableYearsValPerf.map(y => <option key={y} value={y}>{y}</option>)}
              </select>
              <div className="flex gap-2 items-center">
                <label className="text-sm font-medium">Date de début :</label>
                <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="w-40" />
              </div>
              <div className="flex gap-2 items-center">
                <label className="text-sm font-medium">Date de fin :</label>
                <Input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="w-40" />
              </div>
              {hasActiveFilters && (
                <Button variant="outline" size="sm" onClick={resetFilters}>
                  <X className="h-4 w-4 mr-1" /> Réinitialiser
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Sélecteur d'année (stat trading) */}
      {activeTab === "trading" && (
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium">Année de référence :</span>
          <div className="flex gap-1">
            {availableYears.map(y => (
              <button key={y} onClick={() => setSelectedYear(y)}
                className={`px-3 py-1 rounded text-sm font-medium transition-colors ${
                  selectedYear === y
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-muted/80"
                }`}>
                {y}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ═══ ONGLET 1 — VALORISATION ═══════════════════════════════════════ */}
      {activeTab === "valorisation" && (
        <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Valeur totale</CardTitle>
                <Wallet className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCurrency(totals.total)}</div>
                <p className="text-xs text-muted-foreground">
                  Titres : {formatCurrency(totals.marketValue)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  {isHistorical
                    ? `Latent au ${formatDate(cutoff)}`
                    : "Gain/Perte latent"}
                </CardTitle>
                {totals.latentGainLoss >= 0 ? <TrendingUp className="h-4 w-4 text-positive" /> : <TrendingDown className="h-4 w-4 text-negative" />}
              </CardHeader>
              <CardContent>
                <div className={`text-2xl font-bold ${totals.latentGainLoss >= 0 ? "text-positive" : "text-negative"}`}>{formatCurrency(totals.latentGainLoss)}</div>
                <p className="text-xs text-muted-foreground">{totals.latentGainLossPercent >= 0 ? "+" : ""}{totals.latentGainLossPercent.toFixed(2)}%</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Gain/Perte réalisé</CardTitle>
                <Activity className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className={`text-2xl font-bold ${realizedGainLoss >= 0 ? "text-positive" : "text-negative"}`}>{formatCurrency(realizedGainLoss)}</div>
                <p className="text-xs text-muted-foreground">Positions clôturées</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Dividendes reçus</CardTitle>
                <DollarSign className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-positive">{formatCurrency(totalDividends)}</div>
                <p className="text-xs text-muted-foreground">Total cumulé</p>
              </CardContent>
            </Card>
          </div>


          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Répartition du portefeuille</CardTitle></CardHeader>
              <CardContent>
                {portfolioDistribution.length === 0 ? <p className="text-muted-foreground text-center py-8">Aucune donnée disponible</p> : (
                  <div className="h-[220px] sm:h-[300px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={portfolioDistribution} cx="50%" cy="50%" labelLine={false} label={({ name, percent }) => `${name} (${percent.toFixed(1)}%)`} outerRadius={80} dataKey="value">
                          {portfolioDistribution.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                        </Pie>
                        <RechartsTooltip formatter={(v) => formatCurrency(v as number)} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Répartition par secteur</CardTitle></CardHeader>
              <CardContent>
                {sectorDistribution.length === 0 ? <p className="text-muted-foreground text-center py-8">Aucune donnée disponible</p> : (
                  <div className="h-[220px] sm:h-[300px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={sectorDistribution} cx="50%" cy="50%" labelLine={false} label={({ name, percent }) => `${name} (${percent.toFixed(1)}%)`} outerRadius={80} dataKey="value">
                          {sectorDistribution.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                        </Pie>
                        <RechartsTooltip formatter={(v) => formatCurrency(v as number)} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </CardContent>
            </Card>
            {(() => {
              const currentMonthLabel = formatMonthYear(new Date());
              const { marketValue: liveTotalValue, invested: liveCostBasis } = portfolioTotals(positions, cash);

              const chartData = [...portfolioChart.map(p => ({ date: p.month, invested: p.invested, valuation: p.valuation }))];
              if (!chartData.some(p => p.date === currentMonthLabel)) {
                chartData.push({ date: currentMonthLabel, invested: liveCostBasis, valuation: liveTotalValue });
              } else {
                const last = chartData[chartData.length - 1];
                if (last.date === currentMonthLabel) { last.invested = liveCostBasis; last.valuation = liveTotalValue; }
              }

              const hasValuation = chartData.some(p => p.valuation > 0);

              return (
                <Card>
                  <CardHeader><CardTitle>Évolution du capital et de la valorisation</CardTitle></CardHeader>
                  <CardContent>
                    {chartData.length === 0 ? <p className="text-muted-foreground text-center py-8">Aucune donnée disponible</p> : (
                      <>
                        <div className="h-[220px] sm:h-[300px]">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={chartData}>
                              <CartesianGrid strokeDasharray="3 3" />
                              <XAxis dataKey="date" />
                              <YAxis width={65} tickFormatter={(v: number) => {
                                if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
                                if (v >= 1_000) return `${Math.round(v / 1_000)}k`;
                                return `${v}`;
                              }} />
                              <RechartsTooltip formatter={(v) => formatCurrency(v as number)} />
                              <Legend />
                              <Line type="monotone" dataKey="invested" stroke="#8884d8" strokeWidth={2} name="Capital investi" dot={false} />
                              <Line type="monotone" dataKey="valuation" stroke="#00C49F" strokeWidth={2} name="Valorisation" dot={false} connectNulls />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                        {!hasValuation && (
                          <p className="text-xs text-amber-600 dark:text-amber-400 text-center mt-2">
                            Courbe de valorisation indisponible — lancez <strong>"Récupérer l'historique des cours"</strong> (menu Actions) pour alimenter les données.
                          </p>
                        )}
                      </>
                    )}
                  </CardContent>
                </Card>
              );
            })()}
            <Card>
              <CardHeader><CardTitle>Dividendes reçus par mois</CardTitle></CardHeader>
              <CardContent>
                {dividendsByMonth.length === 0 ? <p className="text-muted-foreground text-center py-8">Aucune donnée disponible</p> : (
                  <div className="h-[220px] sm:h-[300px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={dividendsByMonth}>
                        <CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="month" /><YAxis />
                        <RechartsTooltip formatter={(v) => formatCurrency(v as number)} /><Legend />
                        <Bar dataKey="amount" fill="#00C49F" name="Dividendes" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* ═══ ONGLET 2 — PERFORMANCE ════════════════════════════════════════ */}
      {activeTab === "performance" && (
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Performance globale</CardTitle></CardHeader>
            <CardContent>
              <div className="grid gap-4 md:grid-cols-3">
                <div>
                  <p className="text-sm font-medium text-muted-foreground">Gain/Perte Total</p>
                  <p className={`text-2xl font-bold ${totalGainLoss >= 0 ? "text-positive" : "text-negative"}`}>{formatCurrency(totalGainLoss)}</p>
                  <p className="text-xs text-muted-foreground">{totalGainLossPercent >= 0 ? "+" : ""}{totalGainLossPercent.toFixed(2)}%</p>
                </div>
                <div>
                  <p className="text-sm font-medium text-muted-foreground">Nombre de positions</p>
                  <p className="text-2xl font-bold">{positions.length}</p>
                  <p className="text-xs text-muted-foreground">En cours</p>
                </div>
                <div>
                  <p className="text-sm font-medium text-muted-foreground">Positions clôturées</p>
                  <p className="text-2xl font-bold">{closedPositions.length}</p>
                  <p className="text-xs text-muted-foreground">Historique</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Performance par titre (Top 10)</CardTitle></CardHeader>
            <CardContent>
              {performanceByStock.length === 0 ? <p className="text-muted-foreground text-center py-8">Aucune donnée disponible</p> : (
                <div className="h-[240px] sm:h-[350px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={performanceByStock}>
                      <CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="name" /><YAxis />
                      <RechartsTooltip formatter={(v) => formatCurrency(v as number)} labelFormatter={(l) => `Code: ${l}`} />
                      <Bar dataKey="gainLoss" fill="#8884d8">
                        {performanceByStock.map((e, i) => <Cell key={i} fill={e.gainLoss >= 0 ? "#00C49F" : "#FF8042"} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ═══ ONGLET 3 — STAT TRADING N / N-1 ══════════════════════════════ */}
      {activeTab === "trading" && (
        <div className="space-y-6">

          {/* KPI avec delta */}
          <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-5">
            {[
              { label: "Nb trades",        vN: sN.totalTrades,  vN1: sN1.totalTrades,  fmt: (v: number) => String(v),          hib: true  },
              { label: "Taux de réussite", vN: sN.successRate,  vN1: sN1.successRate,  fmt: (v: number) => `${v.toFixed(1)}%`, hib: true  },
              { label: "Ratio G/P",        vN: ratioAdjN === Infinity ? 999 : ratioAdjN, vN1: ratioAdjN1 === Infinity ? 999 : ratioAdjN1, fmt: (v: number) => v >= 999 ? "∞" : v.toFixed(2), hib: true },
              { label: "Gain moyen",       vN: sN.avgGain,      vN1: sN1.avgGain,      fmt: formatCurrency,                    hib: true  },
              { label: "Perte moyenne",    vN: sN.avgLoss,      vN1: sN1.avgLoss,      fmt: formatCurrency,                    hib: false },
            ].map(({ label, vN, vN1, fmt, hib }) => {
              const delta = vN - vN1;
              return (
                <Card key={label}>
                  <CardHeader className="pb-1">
                    <CardTitle className="text-sm font-medium flex items-center gap-1">
                      {label}
                      {label === "Ratio G/P" && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                          </TooltipTrigger>
                          <TooltipContent className="max-w-56 text-center">
                            Un ratio de 2 signifie que vous avez gagné 2€ (plus-values + dividendes bruts) pour chaque euro perdu (sur positions clôturées).
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-2xl font-bold">{fmt(vN)}</p>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-xs text-muted-foreground">N-1 : {fmt(vN1)}</span>
                      {vN1 !== 0 && <DeltaBadge val={delta} higherIsBetter={hib} fmt={fmt} />}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {/* Tableau récapitulatif */}
          <Card>
            <CardHeader><CardTitle>Récapitulatif {N} vs {N1}</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b">
                      <th className="text-left py-2 font-medium text-muted-foreground">Métrique</th>
                      <th className="text-right py-2 font-medium text-muted-foreground">{N1}</th>
                      <th className="text-right py-2 font-medium text-muted-foreground">{N}</th>
                      <th className="text-right py-2 font-medium text-muted-foreground">Évolution</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tableRows.map(({ label, vN, vN1, fmt, higherIsBetter }) => {
                      const delta = vN - vN1;
                      return (
                        <tr key={label} className="border-b last:border-0 hover:bg-muted/30">
                          <td className="py-2 font-medium">
                            <span className="flex items-center gap-1">
                              {label}
                              {label === "Ratio Gain/Perte" && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                                  </TooltipTrigger>
                                  <TooltipContent className="max-w-56 text-center">
                                    Un ratio de 2 signifie que vous avez gagné 2€ (plus-values + dividendes bruts) pour chaque euro perdu (sur positions clôturées).
                                  </TooltipContent>
                                </Tooltip>
                              )}
                            </span>
                          </td>
                          <td className="text-right py-2 text-muted-foreground">{fmt(vN1)}</td>
                          <td className="text-right py-2 font-semibold">{fmt(vN)}</td>
                          <td className="text-right py-2">
                            {vN1 !== 0
                              ? <DeltaBadge val={delta} higherIsBetter={higherIsBetter} fmt={fmt} />
                              : <span className="text-xs text-muted-foreground">—</span>
                            }
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Graphiques côte à côte */}
          <div className="grid gap-4 md:grid-cols-2">

            {/* Barres groupées — nombre de trades */}
            <Card>
              <CardHeader><CardTitle>Trades {N} vs {N1}</CardTitle></CardHeader>
              <CardContent>
                {sN.totalTrades === 0 && sN1.totalTrades === 0
                  ? <p className="text-muted-foreground text-center py-8">Aucune donnée disponible</p>
                  : <div className="h-[200px] sm:h-[280px]">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={barData}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="metric" />
                          <YAxis allowDecimals={false} />
                          <RechartsTooltip />
                          <Legend />
                          <Bar dataKey="n1" name={String(N1)} fill="#94a3b8" radius={[4,4,0,0]} />
                          <Bar dataKey="n"  name={String(N)}  fill="#0088FE" radius={[4,4,0,0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                }
              </CardContent>
            </Card>

            {/* Barres groupées — gains / pertes */}
            <Card>
              <CardHeader><CardTitle>Gains & Pertes {N} vs {N1}</CardTitle></CardHeader>
              <CardContent>
                {sN.gains === 0 && sN1.gains === 0
                  ? <p className="text-muted-foreground text-center py-8">Aucune donnée disponible</p>
                  : <div className="h-[200px] sm:h-[280px]">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={gainBarData}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="metric" />
                          <YAxis />
                          <RechartsTooltip formatter={(v) => formatCurrency(v as number)} />
                          <Legend />
                          <Bar dataKey="n1" name={String(N1)} fill="#94a3b8" radius={[4,4,0,0]} />
                          <Bar dataKey="n"  name={String(N)}  fill="#00C49F" radius={[4,4,0,0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                }
              </CardContent>
            </Card>

            {/* Courbes cumulées mensuelles N vs N-1 */}
            <Card className="md:col-span-2">
              <CardHeader><CardTitle>Gains/Pertes cumulés mois par mois — {N} vs {N1}</CardTitle></CardHeader>
              <CardContent>
                {sN.totalTrades === 0 && sN1.totalTrades === 0
                  ? <p className="text-muted-foreground text-center py-8">Aucune donnée disponible</p>
                  : <div className="h-[220px] sm:h-[300px]">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={cumulData}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="month" />
                          <YAxis />
                          <RechartsTooltip
                            formatter={(v) => typeof v === "number" ? formatCurrency(v) : "—"}
                            labelFormatter={(label) => String(label)}
                          />
                          <Legend />
                          <Line type="monotone" dataKey={String(N1)} stroke="#94a3b8" strokeWidth={2} strokeDasharray="5 5" dot={false} connectNulls={false} />
                          <Line type="monotone" dataKey={String(N)}  stroke="#0088FE" strokeWidth={2} dot={false} connectNulls={false} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                }
              </CardContent>
            </Card>

          </div>
        </div>
      )}

    </div>
  );
}