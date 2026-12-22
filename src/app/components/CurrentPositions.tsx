import React, { useMemo, useState, useEffect, useRef } from "react";

export const SECTORS = [
  "Tech",
  "Finances",
  "Industrie",
  "Conso discrétionnaire (cyclique)",
  "Santé",
  "Services de communication",
  "Conso de base (non cyclique)",
  "Energie",
  "Matériaux",
  "Services aux collectivités",
  "Immobilier",
  "Autre",
];
import { Card, CardContent } from "./ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import {
  MoreHorizontal,
  Search,
  X,
  Wallet,
  Plus,
  Minus,
  Eye,
  EyeOff,
  ChevronUp,
  ChevronDown,
  ChevronsUpDown,
  RefreshCw,
} from "lucide-react";
import { Transaction } from "./TransactionForm";
import { ClosedPosition } from "./ClosedPositions";
import { useExchangeRates } from "../hooks/useExchangeRates";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { useQuotes } from "../hooks/useQuotes";
import { useHistoricalPrices } from "../hooks/useHistoricalPrices";
import { fetchAndSavePricesForDate } from "../../services/pricesHistory";
import { formatCurrency as formatCurrencyUtil, formatCurrencyRange, formatDate as formatDateUtil } from "../utils/format";

export interface Position {
  code: string;
  name: string;
  quantity: number;
  totalCost: number;
  pru: number;
  currency?: "EUR" | "USD" | "GBP" | "GBX" | "CHF" | "JPY" | "CAD" | "DKK" | "SEK";
  currentPrice?: number;
  manualCurrentPrice?: number;
  totalValue?: number;
  latentGainLoss?: number;
  latentGainLossPercent?: number;
  stopLoss?: number;
  portfolioCode?: string;
  portfolioId?: string;
  sector?: string;
}

// Alias pour compatibilité Dashboard (gainLoss / gainLossPercent)
export type { Position as PositionWithGainLoss };

type SortKey =
  | "code"
  | "name"
  | "sector"
  | "currency"
  | "quantity"
  | "pru"
  | "currentPrice"
  | "totalCost"
  | "totalValue"
  | "latentGainLoss"
  | "stopLoss"
  | "risk"
  | "weight";
type SortDir = "asc" | "desc";

interface CurrentPositionsProps {
  positions: Position[];
  portfolioCurrency?: string;
  onAction?: (action: "achat" | "vente" | "dividende", position: Position, portfolioId?: string) => void;
  transactions?: Transaction[];
  cash?: number;
  onUpdateCash?: (amount: number, type: "deposit" | "withdrawal" | "fees" | "interests", date: string) => void;
  portfolioCategory?: string;
  onUpdateStopLoss?: (code: string, stopLoss: number | undefined) => void;
  onUpdateSector?: (code: string, sector: string | undefined) => void;
  onUpdateCurrentPrice?: (code: string, manualCurrentPrice: number | undefined) => void;
  portfolioId?: string;
  // ← NOUVEAU : callback pour remonter le total portefeuille valorisé au contexte
  onTotalPortfolioChange?: (total: number) => void;
  onNewTransaction?: () => void;
  quotesBySymbol?: Record<string, { price: number | null }>;
  maxRiskPercent?: number;
  closedPositions?: ClosedPosition[];
}

function PriceInput({
  value,
  onChange,
}: {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  // Synchronise la valeur externe uniquement quand le champ n'est pas actif
  useEffect(() => {
    if (inputRef.current && document.activeElement !== inputRef.current) {
      inputRef.current.value = value !== undefined ? String(value) : "";
    }
  }, [value]);

  const commit = () => {
    const val = inputRef.current?.value ?? "";
    const parsed = val === "" ? undefined : parseFloat(val);
    onChange(isNaN(parsed as number) ? undefined : parsed);
  };

  return (
    <input
      ref={inputRef}
      type="text"
      defaultValue={value !== undefined ? String(value) : ""}
      onKeyDown={(e) => {
        if (e.key === ",") { e.preventDefault(); if (inputRef.current) inputRef.current.value += "."; return; }
        if (e.key === "Enter") { commit(); inputRef.current?.blur(); }
      }}
      onBlur={commit}
      className="w-full border rounded px-2 py-1 text-sm text-right bg-background"
    />
  );
}

export function CurrentPositions({
  positions,
  portfolioCurrency = "EUR",
  onAction,
  transactions,
  cash = 0,
  onUpdateCash,
  portfolioCategory,
  onUpdateStopLoss,
  onUpdateSector,
  onUpdateCurrentPrice,
  portfolioId,
  onTotalPortfolioChange,
  onNewTransaction,
  quotesBySymbol: quotesBySymbolProp,
  maxRiskPercent,
  closedPositions,
}: CurrentPositionsProps) {
  const [searchFilter, setSearchFilter] = useState("");
  const [endDate, setEndDate] = useState("");
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [type, setType] = useState<"deposit" | "withdrawal" | "fees" | "interests">("deposit");
  const [date, setDate] = useState(new Date().toISOString().split("T")[0]);
  const [showSector, setShowSector] = useState(false);
  const [showCurrency, setShowCurrency] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("code");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [fetchingHistorical, setFetchingHistorical] = useState(false);
  const [fetchProgress, setFetchProgress] = useState<{ done: number; total: number; symbol: string } | null>(null);
  const [postFetchPrices, setPostFetchPrices] = useState<Record<string, number>>({});
  const [fetchResultMsg, setFetchResultMsg] = useState<string | null>(null);

  useEffect(() => { setPostFetchPrices({}); }, [endDate]);

  const { rates, getConversionRate } = useExchangeRates();

  const symbols = useMemo(
    () => Array.from(new Set(positions.map((p) => (p.code || "").trim().toUpperCase()).filter(Boolean))),
    [positions]
  );

  const { quotesBySymbol: quotesFromHook } = useQuotes(quotesBySymbolProp ? [] : symbols);
  const quotesBySymbol = quotesBySymbolProp ?? quotesFromHook;

  // Symboles à interroger : positions actuelles + positions ouvertes à endDate (positions clôturées depuis)
  const historicalSymbols = useMemo(() => {
    if (!endDate || !transactions || transactions.length === 0) return symbols;
    const cutoff = new Date(endDate);
    cutoff.setHours(23, 59, 59, 999);
    const qtyMap: Record<string, number> = {};
    const sorted = [...transactions]
      .filter(t => (t.type === "achat" || t.type === "vente") && new Date(t.date) <= cutoff)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    for (const tx of sorted) {
      const code = (tx.code || "").trim().toUpperCase();
      qtyMap[code] = (qtyMap[code] || 0) + (tx.type === "achat" ? tx.quantity : -tx.quantity);
    }
    const historicalCodes = Object.keys(qtyMap).filter(c => qtyMap[c] > 0);
    return Array.from(new Set([...symbols, ...historicalCodes]));
  }, [endDate, transactions, symbols]);

  // N'interroger la DB que pour une date complète (année ≥ 1000) pour éviter les requêtes parasites pendant la frappe
  const validDate = endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && parseInt(endDate.slice(0, 4)) >= 1000 ? endDate : null;

  const { prices: historicalPrices, loading: historicalLoading } = useHistoricalPrices(
    historicalSymbols,
    validDate
  );

  const handleFetchHistoricalForDate = async () => {
    if (!endDate) return;
    const symbolsToFetch = Array.from(
      new Set(recomputedPositions.map((p) => (p.code || "").trim().toUpperCase()).filter(Boolean))
    );
    if (symbolsToFetch.length === 0) return;
    setFetchingHistorical(true);
    setFetchProgress({ done: 0, total: symbolsToFetch.length, symbol: "" });
    try {
      const { pricesBySymbol, failed } = await fetchAndSavePricesForDate(symbolsToFetch, endDate, (done, total, symbol) => {
        setFetchProgress({ done, total, symbol });
      });
      const fetched = Object.keys(pricesBySymbol).length;
      setPostFetchPrices(pricesBySymbol);
      setFetchResultMsg(fetched > 0
        ? `${fetched} cours récupéré${fetched > 1 ? "s" : ""}${failed.length > 0 ? ` (${failed.length} échec)` : ""}`
        : `Aucun cours récupéré${failed.length > 0 ? ` — ${failed.length} échec(s)` : ""}`
      );
      setTimeout(() => setFetchResultMsg(null), 6000);
    } finally {
      setFetchingHistorical(false);
      setFetchProgress(null);
    }
  };


  const positionsWithPrices: Position[] = useMemo(() => {
    return positions.map((p) => {
      const sym = (p.code || "").trim().toUpperCase();
      const livePrice = quotesBySymbol[sym]?.price ?? undefined;
      const historicalPrice = endDate
        ? (postFetchPrices[sym] ?? historicalPrices[sym])
        : undefined;
      const effectivePrice =
        p.manualCurrentPrice !== undefined
          ? p.manualCurrentPrice
          : historicalPrice !== undefined
            ? historicalPrice
            : livePrice !== undefined
              ? livePrice
              : p.currentPrice;

      if (effectivePrice === undefined || !Number.isFinite(effectivePrice)) return { ...p };

      const totalValue = p.quantity * effectivePrice;
      const latentGainLoss = totalValue - p.totalCost;
      const latentGainLossPercent = p.totalCost > 0 ? (latentGainLoss / p.totalCost) * 100 : 0;
      return { ...p, currentPrice: effectivePrice, totalValue, latentGainLoss, latentGainLossPercent };
    });
  }, [positions, quotesBySymbol, historicalPrices, postFetchPrices, endDate]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("asc"); }
  };

  const SortIcon = ({ col }: { col: SortKey }) => {
    if (sortKey !== col) return <ChevronsUpDown className="inline h-3 w-3 ml-1 text-muted-foreground" />;
    return sortDir === "asc"
      ? <ChevronUp className="inline h-3 w-3 ml-1" />
      : <ChevronDown className="inline h-3 w-3 ml-1" />;
  };

  const Th = ({ col, children, className = "" }: { col: SortKey; children: React.ReactNode; className?: string }) => (
    <TableHead
      className={`cursor-pointer select-none hover:bg-muted/50 whitespace-normal text-xs leading-tight ${className}`}
      onClick={() => handleSort(col)}
    >
      {children}
      <SortIcon col={col} />
    </TableHead>
  );

  const formatCurrency = (value?: number, currency?: string) => {
    if (value === undefined || value === null || Number.isNaN(value)) return "-";
    return formatCurrencyUtil(value, currency || portfolioCurrency);
  };

  const formatPercent = (value?: number) => {
    if (value === undefined || value === null || Number.isNaN(value)) return "-";
    return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
  };

  // Recalcul des positions en fonction du filtre de date :
  // Si une date est sélectionnée, on rejoue toutes les transactions achat/vente
  // jusqu'à cette date pour recalculer quantité, totalCost et PRU.
  const recomputedPositions: Position[] = useMemo(() => {
    if (!validDate || !transactions || transactions.length === 0) {
      return positionsWithPrices;
    }
    const endDate = validDate;

    const cutoff = new Date(endDate);
    cutoff.setHours(23, 59, 59, 999);

    // Rejouer les transactions achat/vente jusqu'à la date cutoff
    const posMap: Record<string, { quantity: number; totalCost: number; pru: number }> = {};

    const sorted = [...transactions]
      .filter(t => t.type === "achat" || t.type === "vente")
      .filter(t => new Date(t.date) <= cutoff)
      .sort((a, b) => {
        const diff = new Date(a.date).getTime() - new Date(b.date).getTime();
        if (diff !== 0) return diff;
        if (a.type === "achat" && b.type === "vente") return -1;
        if (a.type === "vente" && b.type === "achat") return 1;
        return 0;
      });

    for (const tx of sorted) {
      const code = (tx.code || "").trim().toUpperCase();
      const convertedPrice = tx.unitPrice * (tx.conversionRate || 1);

      if (tx.type === "achat") {
        const cost = tx.quantity * convertedPrice + (tx.fees || 0) + (tx.tff || 0);
        if (posMap[code]) {
          const newTotal = posMap[code].totalCost + cost;
          const newQty = posMap[code].quantity + tx.quantity;
          posMap[code] = { quantity: newQty, totalCost: newTotal, pru: newTotal / newQty };
        } else {
          posMap[code] = { quantity: tx.quantity, totalCost: cost, pru: cost / tx.quantity };
        }
      } else if (tx.type === "vente") {
        if (!posMap[code] || posMap[code].quantity < tx.quantity) continue;
        const newQty = posMap[code].quantity - tx.quantity;
        const removedCost = tx.quantity * posMap[code].pru;
        if (newQty === 0) {
          delete posMap[code];
        } else {
          posMap[code] = { quantity: newQty, totalCost: posMap[code].totalCost - removedCost, pru: posMap[code].pru };
        }
      }
    }

    // Reconstruire les positions en fusionnant avec les données existantes (cours, stopLoss, etc.)
    return Object.entries(posMap).map(([code, calc]) => {
      const existing = positionsWithPrices.find(p => (p.code || "").trim().toUpperCase() === code);

      // Cours historique : priorité postFetchPrices > historicalPrices > cours live existant
      const historicalPrice = postFetchPrices[code] ?? historicalPrices[code] ?? existing?.currentPrice;

      const base: Position = existing
        ? { ...existing, quantity: calc.quantity, totalCost: calc.totalCost, pru: calc.pru, currentPrice: historicalPrice }
        : { code, name: code, quantity: calc.quantity, totalCost: calc.totalCost, pru: calc.pru, currentPrice: historicalPrice };

      if (historicalPrice !== undefined && Number.isFinite(historicalPrice)) {
        const totalValue = base.quantity * historicalPrice;
        return {
          ...base,
          totalValue,
          latentGainLoss: totalValue - calc.totalCost,
          latentGainLossPercent: calc.totalCost > 0 ? ((totalValue - calc.totalCost) / calc.totalCost) * 100 : 0,
        };
      }
      return { ...base, totalValue: undefined, latentGainLoss: undefined, latentGainLossPercent: undefined };
    });
  }, [endDate, transactions, positionsWithPrices, postFetchPrices, historicalPrices]);

  // Recalcul des liquidités à la date du filtre (replay de toutes les transactions)
  const historicalCash = useMemo(() => {
    if (!validDate || !transactions || transactions.length === 0) return null;
    const cutoff = new Date(validDate);
    cutoff.setHours(23, 59, 59, 999);
    let c = 0;
    const sorted = [...transactions]
      .filter(t => new Date(t.date) <= cutoff)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    for (const t of sorted) {
      const conv = t.conversionRate || 1;
      switch (t.type) {
        case "depot":    c += t.unitPrice; break;
        case "retrait":  c -= t.unitPrice; break;
        case "frais":    c -= t.unitPrice; break;
        case "interets": c += t.unitPrice; break;
        case "achat":    c -= t.quantity * t.unitPrice * conv + (t.fees || 0) + (t.tff || 0); break;
        case "vente":    c += t.quantity * t.unitPrice * conv - (t.fees || 0); break;
        case "dividende": c += t.quantity * t.unitPrice * conv - ((t as any).tax || 0) * conv; break;
      }
    }
    return c;
  }, [endDate, transactions]);

  const displayCash = historicalCash !== null ? historicalCash : cash;

  const filteredPositions = recomputedPositions.filter((position) => {
    const searchLower = searchFilter.toLowerCase();
    return (
      searchFilter === "" ||
      position.code.toLowerCase().includes(searchLower) ||
      position.name.toLowerCase().includes(searchLower)
    );
  });

  const getRisk = (pos: Position) => (pos.stopLoss !== undefined ? (pos.stopLoss - pos.pru) * pos.quantity : undefined);
  const getRiskPercent = (pos: Position) =>
    pos.stopLoss !== undefined && pos.pru > 0 ? ((pos.stopLoss - pos.pru) / pos.pru) * 100 : undefined;

  const sortedPositions = [...filteredPositions].sort((a, b) => {
    let aVal: any, bVal: any;
    switch (sortKey) {
      case "code": aVal = a.code; bVal = b.code; break;
      case "name": aVal = a.name; bVal = b.name; break;
      case "sector": aVal = a.sector || ""; bVal = b.sector || ""; break;
      case "currency": aVal = a.currency || ""; bVal = b.currency || ""; break;
      case "quantity": aVal = a.quantity; bVal = b.quantity; break;
      case "pru": aVal = a.pru; bVal = b.pru; break;
      case "currentPrice": aVal = a.currentPrice ?? -Infinity; bVal = b.currentPrice ?? -Infinity; break;
      case "totalCost": aVal = a.totalCost; bVal = b.totalCost; break;
      case "totalValue": aVal = a.totalValue ?? -Infinity; bVal = b.totalValue ?? -Infinity; break;
      case "latentGainLoss": aVal = a.latentGainLoss ?? -Infinity; bVal = b.latentGainLoss ?? -Infinity; break;
      case "stopLoss": aVal = a.stopLoss ?? -Infinity; bVal = b.stopLoss ?? -Infinity; break;
      case "risk": aVal = getRisk(a) ?? -Infinity; bVal = getRisk(b) ?? -Infinity; break;
      case "weight": aVal = getPositionEurValues(a).totalValueConverted ?? -Infinity; bVal = getPositionEurValues(b).totalValueConverted ?? -Infinity; break;
      default: aVal = ""; bVal = "";
    }
    if (typeof aVal === "string") return sortDir === "asc" ? aVal.localeCompare(bVal, "fr") : bVal.localeCompare(aVal, "fr");
    return sortDir === "asc" ? aVal - bVal : bVal - aVal;
  });

  const hasActiveFilters = searchFilter !== "" || endDate !== "";
  const resetFilters = () => { setSearchFilter(""); setEndDate(""); };

  // ── Helper : valeurs converties en devise portefeuille ───────
  const getPositionEurValues = (pos: Position) => {
    const posCurrency = pos.currency || portfolioCurrency;
    const isForeign = posCurrency !== portfolioCurrency;

    if (!isForeign) {
      return {
        totalValueConverted: pos.totalValue,
        totalValueRaw: undefined as number | undefined,
        latentGainLossConverted: pos.latentGainLoss,
        latentGainLossPercentConverted: pos.latentGainLossPercent,
      };
    }

    // getConversionRate retourne "1 EUR = ? devise", donc pour convertir devise → EUR on divise
    const convRate = getConversionRate(posCurrency);
    const totalValueRaw = pos.currentPrice !== undefined ? pos.quantity * pos.currentPrice : undefined;
    const totalValueConverted = totalValueRaw !== undefined && convRate > 0 ? totalValueRaw / convRate : undefined;
    const latentGainLossConverted = totalValueConverted !== undefined ? totalValueConverted - pos.totalCost : undefined;
    const latentGainLossPercentConverted =
      latentGainLossConverted !== undefined && pos.totalCost > 0
        ? (latentGainLossConverted / pos.totalCost) * 100
        : undefined;

    return { totalValueConverted, totalValueRaw, latentGainLossConverted, latentGainLossPercentConverted };
  };

  const realizedDataByCode = useMemo(() => {
    const map: Record<string, { gainLoss: number; dividends: number }> = {};
    // PV/MV réalisées depuis les positions clôturées
    if (closedPositions) {
      for (const cp of closedPositions) {
        const key = cp.code.toUpperCase();
        if (!map[key]) map[key] = { gainLoss: 0, dividends: 0 };
        map[key].gainLoss += cp.gainLoss;
      }
    }
    // Dividendes depuis les transactions (source unique — cp.dividends est dérivé des mêmes transactions)
    if (transactions) {
      for (const t of transactions) {
        if (t.type !== "dividende" || !t.code) continue;
        const key = t.code.toUpperCase();
        if (!map[key]) map[key] = { gainLoss: 0, dividends: 0 };
        map[key].dividends += (t.unitPrice * t.quantity) * (t.conversionRate || 1) - (t.tax || 0);
      }
    }
    return map;
  }, [closedPositions, transactions]);

  const totalInvested = filteredPositions.reduce((sum, pos) => sum + pos.totalCost, 0);
  const totalValue = filteredPositions.reduce((sum, pos) => sum + (getPositionEurValues(pos).totalValueConverted || 0), 0);
  const totalLatentGainLoss = filteredPositions.reduce((sum, pos) => sum + (getPositionEurValues(pos).latentGainLossConverted || 0), 0);
  const totalRealized = filteredPositions.reduce((sum, pos) => {
    const data = realizedDataByCode[(pos.code || "").toUpperCase()];
    return sum + (data ? data.gainLoss + data.dividends : 0);
  }, 0);
  const totalLatentGainLossPercent = totalInvested > 0 ? (totalLatentGainLoss / totalInvested) * 100 : 0;
  const totalPortfolio = totalValue + displayCash;
  // Pour convertir portfolio_currency → EUR : diviser par le taux (1 EUR = ? devise)
  const portfolioRate = getConversionRate(portfolioCurrency);
  const totalPortfolioInEUR = portfolioCurrency !== "EUR"
    ? totalPortfolio / portfolioRate
    : totalPortfolio;

  // ← NOUVEAU : remonter totalPortfolio au contexte dès qu'il change
  useEffect(() => {
    onTotalPortfolioChange?.(totalPortfolio);
  }, [totalPortfolio]);

  const totalRisk =
    portfolioCategory === "Trading"
      ? filteredPositions.reduce((sum, pos) => (pos.stopLoss !== undefined ? sum + (pos.stopLoss - pos.pru) * pos.quantity : sum), 0)
      : 0;
  const totalRiskPercent = totalPortfolio > 0 ? (totalRisk / totalPortfolio) * 100 : 0;

  const handleSubmit = () => {
    if (!onUpdateCash) return;
    const amountValue = parseFloat(amount);
    if (Number.isNaN(amountValue) || amountValue <= 0) { toast.error("Veuillez saisir un montant valide"); return; }
    if ((type === "withdrawal" || type === "fees") && amountValue > cash) { toast.error("Montant insuffisant dans les liquidités"); return; }
    onUpdateCash(amountValue, type, date);
    setAmount("");
    setIsDialogOpen(false);
  };

  const hasPortfolioCodeColumn = positionsWithPrices.some((p) => p.portfolioCode);

  // prefixColSpan = colonnes avant "Montant d'entrée" dans le footer
  // Ordre : [Portefeuille?] Code, Nom, [Secteur?], [Devise?], Quantité, PRU → puis Montant d'entrée
  const prefixColSpan =
    4  // Code, Nom, Quantité, PRU
    + (hasPortfolioCodeColumn ? 1 : 0)
    + (showSector ? 1 : 0)
    + (showCurrency ? 1 : 0);

  const hasRealizedCol = closedPositions !== undefined;

  const totalColumnCount =
    9
    + (hasPortfolioCodeColumn ? 1 : 0)
    + (showSector ? 1 : 0)
    + (showCurrency ? 1 : 0)
    + (portfolioCategory === "Trading" ? 2 : 0)
    + (portfolioCategory === "LT" ? 1 : 0)
    + (hasRealizedCol ? 1 : 0);

  return (
    <Card>
      <CardContent>
        <div className="space-y-4 pt-4">
          {/* Filtres */}
          <div className="flex gap-2 items-center flex-wrap">
            <div className="relative flex-1 min-w-0 w-full sm:w-auto">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                type="text"
                placeholder="Rechercher par code ou nom..."
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="pl-9"
              />
            </div>
            <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="w-40" />

            <Button variant="outline" size="sm" onClick={() => setShowSector(!showSector)}>
              {showSector ? <Eye className="h-4 w-4 mr-1" /> : <EyeOff className="h-4 w-4 mr-1" />}
              Secteur
            </Button>

            <Button variant="outline" size="sm" onClick={() => setShowCurrency(!showCurrency)}>
              {showCurrency ? <Eye className="h-4 w-4 mr-1" /> : <EyeOff className="h-4 w-4 mr-1" />}
              Devise
            </Button>

            {hasActiveFilters && (
              <Button variant="outline" size="sm" onClick={resetFilters}>
                <X className="h-4 w-4 mr-1" />Réinitialiser
              </Button>
            )}

            <div className="flex items-center gap-2 ml-auto">
              {endDate && (
                historicalLoading ? (
                  <span className="text-xs text-muted-foreground">Chargement cours historiques…</span>
                ) : fetchingHistorical ? (
                  <span className="text-xs text-muted-foreground">
                    {fetchProgress && fetchProgress.total > 0
                      ? `Récupération ${fetchProgress.done}/${fetchProgress.total}${fetchProgress.symbol ? ` — ${fetchProgress.symbol}` : ""}`
                      : "Récupération…"}
                  </span>
                ) : (
                  <>
                    <span className="text-xs text-amber-600 dark:text-amber-400">
                      Cours au {formatDateUtil(endDate)}
                    </span>
                    {fetchResultMsg && (
                      <span className={`text-xs ${fetchResultMsg.startsWith("Aucun") ? "text-red-500" : "text-green-600"}`}>
                        {fetchResultMsg}
                      </span>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 px-2"
                      onClick={handleFetchHistoricalForDate}
                      title="Récupérer les cours historiques pour cette date"
                    >
                      <RefreshCw className="h-3 w-3 mr-1" />
                      <span className="text-xs">Récupérer cours</span>
                    </Button>
                  </>
                )
              )}
              {onNewTransaction && (
                <Button size="sm" onClick={onNewTransaction} className="h-7 px-2">
                  <Plus className="h-3 w-3 mr-1" />
                  <span className="text-xs">Nouveau mouvement</span>
                </Button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto max-h-[400px] md:max-h-[600px] overflow-y-auto relative">
            <Table>
              <TableHeader className="sticky top-0 bg-background z-10 shadow-sm">
                <TableRow>
                  {hasPortfolioCodeColumn && <TableHead>Portefeuille</TableHead>}
                  <Th col="code">Code</Th>
                  <Th col="name">Nom</Th>
                  {showSector && <Th col="sector">Secteur</Th>}
                  {showCurrency && <Th col="currency" className="text-center">Devise</Th>}
                  <Th col="quantity" className="text-right">Quantité</Th>
                  <Th col="pru" className="text-right">PRU ({portfolioCurrency})</Th>
                  <Th col="totalCost" className="text-right w-20">
                    <span className="leading-tight">Montant<br />d'entrée</span>
                  </Th>
                  <Th col="currentPrice" className="text-right w-32">Cours actuel</Th>
                  <Th col="totalValue" className="text-right">Valeur actuelle</Th>
                  {portfolioCategory === "LT" && (
                    <Th col="weight" className="text-right">Poids</Th>
                  )}
                  <Th col="latentGainLoss" className="text-right w-20">
                    <span className="leading-tight">+/- Value<br />latente</span>
                  </Th>
                  {hasRealizedCol && (
                    <TableHead className="text-right w-24">
                      <span className="leading-tight">Gains<br />réalisés</span>
                    </TableHead>
                  )}
                  {portfolioCategory === "Trading" && (
                    <>
                      <Th col="stopLoss" className="text-right w-32">Stop Loss</Th>
                      <Th col="risk" className="text-right">Risque</Th>
                    </>
                  )}
                  <TableHead className="text-center">Actions</TableHead>
                </TableRow>
              </TableHeader>

              <TableBody>
                {sortedPositions.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={totalColumnCount} className="text-center py-8 text-muted-foreground">
                      Aucune position en cours
                    </TableCell>
                  </TableRow>
                )}

                {sortedPositions.map((position) => {
                  const positionCurrency = position.currency || portfolioCurrency;
                  const isForeign = positionCurrency !== portfolioCurrency;
                  const risk = getRisk(position);
                  const riskPercent = getRiskPercent(position);
                  const sym = (position.code || "").trim().toUpperCase();
                  const hasLivePrice = quotesBySymbol[sym]?.price != null && position.manualCurrentPrice === undefined;

                  const { totalValueConverted, totalValueRaw, latentGainLossConverted, latentGainLossPercentConverted } = getPositionEurValues(position);
                  const latentVal = latentGainLossConverted ?? 0;
                  const latentPct = latentGainLossPercentConverted;

                  return (
                    <TableRow key={`${position.portfolioCode || ""}-${position.code}`}>
                      {hasPortfolioCodeColumn && (
                        <TableCell className="font-medium">{position.portfolioCode || "-"}</TableCell>
                      )}

                      {/* Code + badge devise si étrangère */}
                      <TableCell className="font-medium">
                        <div className="flex items-center gap-1.5">
                          {position.code}
                          {isForeign && (
                            <span className="bg-blue-100 text-blue-700 text-xs px-1.5 rounded-full dark:bg-blue-900/40 dark:text-blue-300">
                              {positionCurrency}
                            </span>
                          )}
                        </div>
                      </TableCell>

                      <TableCell>{position.name}</TableCell>
                      {showSector && (
                        <TableCell>
                          <Select
                            value={position.sector ?? ""}
                            onValueChange={(v) => onUpdateSector?.(position.code, v === "__clear__" ? undefined : v)}
                          >
                            <SelectTrigger className="h-7 text-xs w-[140px]">
                              <SelectValue placeholder="—" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__clear__">—</SelectItem>
                              {SECTORS.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </TableCell>
                      )}
                      {showCurrency && <TableCell className="text-center">{positionCurrency}</TableCell>}
                      <TableCell className="text-right">{position.quantity}</TableCell>
                      <TableCell className="text-right">
                        {formatCurrencyRange(position.pru, portfolioCurrency, 2, 4)}
                      </TableCell>

                      {/* Montant d'entrée */}
                      <TableCell className="text-right">{formatCurrency(position.totalCost, portfolioCurrency)}</TableCell>

                      {/* Cours actuel + label live · DEVISE */}
                      <TableCell className="text-right">
                        <div className="flex flex-col items-end gap-0.5">
                          <PriceInput
                            value={position.manualCurrentPrice ?? position.currentPrice ?? undefined}
                            onChange={(value) => onUpdateCurrentPrice?.(position.code, value)}
                          />
                          {hasLivePrice && (
                            <span className="text-[10px] text-muted-foreground tabular-nums">
                              live{isForeign ? ` · ${positionCurrency}` : ""}
                            </span>
                          )}
                        </div>
                      </TableCell>

                      {/* Valeur actuelle : EUR + ligne secondaire devise action si étrangère */}
                      <TableCell className="text-right">
                        {formatCurrency(totalValueConverted, portfolioCurrency)}
                        {isForeign && totalValueRaw !== undefined && (
                          <div className="text-xs text-muted-foreground">
                            {formatCurrencyUtil(totalValueRaw, positionCurrency, 2)}
                          </div>
                        )}
                      </TableCell>

                      {/* Poids (LT uniquement) */}
                      {portfolioCategory === "LT" && (
                        <TableCell className="text-right text-muted-foreground">
                          {totalValueConverted !== undefined && totalPortfolio > 0
                            ? `${((totalValueConverted / totalPortfolio) * 100).toFixed(1)}%`
                            : "-"}
                        </TableCell>
                      )}

                      {/* +/- Value latente convertie */}
                      <TableCell className="text-right whitespace-nowrap">
                        <div className={latentVal >= 0 ? "text-positive" : "text-negative"}>
                          {formatCurrency(latentGainLossConverted, portfolioCurrency)}
                        </div>
                        <div className="text-xs text-muted-foreground">{formatPercent(latentPct)}</div>
                      </TableCell>

                      {/* Gains réalisés (PV/MV + dividendes) depuis l'origine */}
                      {hasRealizedCol && (() => {
                        const data = realizedDataByCode[(position.code || "").toUpperCase()];
                        if (!data) return <TableCell className="text-right text-muted-foreground">—</TableCell>;
                        const total = data.gainLoss + data.dividends;
                        return (
                          <TableCell className="text-right whitespace-nowrap">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <div className={`cursor-default ${total >= 0 ? "text-positive" : "text-negative"}`}>
                                  {formatCurrency(total, portfolioCurrency)}
                                </div>
                              </TooltipTrigger>
                              <TooltipContent side="left" className="text-xs space-y-1 min-w-[160px]">
                                <div className="flex justify-between gap-4">
                                  <span>PV/MV réalisée</span>
                                  <span className={data.gainLoss >= 0 ? "text-green-300" : "text-red-300"}>
                                    {formatCurrency(data.gainLoss, portfolioCurrency)}
                                  </span>
                                </div>
                                <div className="flex justify-between gap-4">
                                  <span>Dividendes</span>
                                  <span className="text-green-300">
                                    {formatCurrency(data.dividends, portfolioCurrency)}
                                  </span>
                                </div>
                                <div className="flex justify-between gap-4 border-t border-white/20 pt-1 font-semibold">
                                  <span>Total</span>
                                  <span className={total >= 0 ? "text-green-300" : "text-red-300"}>
                                    {formatCurrency(total, portfolioCurrency)}
                                  </span>
                                </div>
                              </TooltipContent>
                            </Tooltip>
                          </TableCell>
                        );
                      })()}

                      {portfolioCategory === "Trading" && (
                        <>
                          <TableCell className="text-right">
                            <PriceInput
                              value={position.stopLoss}
                              onChange={(value) => onUpdateStopLoss?.(position.code, value)}
                            />
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            <div className={(risk ?? 0) >= 0 ? "text-positive" : "text-negative"}>
                              {risk !== undefined ? formatCurrency(risk, portfolioCurrency) : "-"}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {riskPercent !== undefined ? formatPercent(riskPercent) : "-"}
                            </div>
                          </TableCell>
                        </>
                      )}

                      <TableCell className="text-center">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" className="h-8 w-8 p-0">
                              <span className="sr-only">Ouvrir le menu</span>
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => onAction?.("achat", position, position.portfolioId || portfolioId)}>
                              Achat
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => onAction?.("vente", position, position.portfolioId || portfolioId)}>
                              Vente
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => onAction?.("dividende", position, position.portfolioId || portfolioId)}>
                              Dividende
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>

              <tfoot className="sticky bottom-0 z-[5]">
                {/* TOTAL */}
                <TableRow className="border-t-2 font-bold bg-muted/50">
                  <TableCell colSpan={prefixColSpan}>TOTAL</TableCell>
                  <TableCell className="text-right">{formatCurrency(totalInvested, portfolioCurrency)}</TableCell>
                  <TableCell className="text-right"></TableCell>{/* Cours actuel */}
                  <TableCell className="text-right">{formatCurrency(totalValue, portfolioCurrency)}</TableCell>
                  {portfolioCategory === "LT" && (
                    <TableCell className="text-right text-muted-foreground text-sm">
                      {totalPortfolio > 0 ? `${((totalValue / totalPortfolio) * 100).toFixed(1)}%` : "-"}
                    </TableCell>
                  )}
                  <TableCell className="text-right whitespace-nowrap">
                    <div className={totalLatentGainLoss >= 0 ? "text-positive" : "text-negative"}>
                      {formatCurrency(totalLatentGainLoss, portfolioCurrency)}
                    </div>
                    <div className="text-xs text-muted-foreground">{formatPercent(totalLatentGainLossPercent)}</div>
                  </TableCell>
                  {hasRealizedCol && (
                    <TableCell className="text-right whitespace-nowrap">
                      <div className={totalRealized >= 0 ? "text-positive" : "text-negative"}>
                        {formatCurrency(totalRealized, portfolioCurrency)}
                      </div>
                    </TableCell>
                  )}
                  {portfolioCategory === "Trading" && (
                    <>
                      <TableCell></TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <div className={totalRisk >= 0 ? "text-positive" : "text-negative"}>
                          {formatCurrency(totalRisk, portfolioCurrency)}
                        </div>
                        <div className="text-xs text-muted-foreground">{formatPercent(totalRiskPercent)}</div>
                      </TableCell>
                    </>
                  )}
                  <TableCell></TableCell>
                </TableRow>

                {/* LIQUIDITÉS */}
                <TableRow className="bg-blue-50 dark:bg-blue-950/20">
                  <TableCell colSpan={prefixColSpan} className="font-medium">
                    <div className="flex items-center gap-2">
                      <Wallet className="h-4 w-4" />
                      Liquidités
                      {onUpdateCash && (
                        <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
                          <DialogTrigger asChild>
                            <Button variant="ghost" size="sm" className="h-6 w-6 p-0 ml-1">
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DialogTrigger>
                          <DialogContent>
                            <DialogHeader>
                              <DialogTitle>Gérer les liquidités</DialogTitle>
                              <DialogDescription>Effectuez un dépôt ou un retrait de liquidités</DialogDescription>
                            </DialogHeader>
                            <div className="space-y-4 py-4">
                              <div className="space-y-2">
                                <Label htmlFor="cash-date">Date</Label>
                                <Input id="cash-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                              </div>
                              <div className="space-y-2">
                                <Label htmlFor="cash-type">Type d'opération</Label>
                                <Select value={type} onValueChange={(v: "deposit" | "withdrawal" | "fees" | "interests") => setType(v)}>
                                  <SelectTrigger id="cash-type"><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="deposit">
                                      <div className="flex items-center gap-2">
                                        <Plus className="h-4 w-4 text-positive" />Dépôt
                                      </div>
                                    </SelectItem>
                                    <SelectItem value="withdrawal">
                                      <div className="flex items-center gap-2">
                                        <Minus className="h-4 w-4 text-orange-600" />Retrait
                                      </div>
                                    </SelectItem>
                                    <SelectItem value="fees">
                                      <div className="flex items-center gap-2">
                                        <Minus className="h-4 w-4 text-negative" />Frais
                                      </div>
                                    </SelectItem>
                                    <SelectItem value="interests">
                                      <div className="flex items-center gap-2">
                                        <Plus className="h-4 w-4 text-teal-600" />Intérêts
                                      </div>
                                    </SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label htmlFor="cash-amount">Montant ({portfolioCurrency})</Label>
                                <Input
                                  id="cash-amount"
                                  type="number"
                                  step="0.01"
                                  placeholder="0.00"
                                  value={amount}
                                  onChange={(e) => setAmount(e.target.value)}
                                />
                              </div>
                              <div className="text-sm text-muted-foreground">
                                Liquidités actuelles: <span className="font-medium">{formatCurrency(cash, portfolioCurrency)}</span>
                                <br />
                                Après opération:{" "}
                                <span className={`font-medium ${type === "deposit" || type === "interests" ? "text-positive" : "text-negative"}`}>
                                  {formatCurrency(
                                    type === "deposit" || type === "interests" ? cash + (parseFloat(amount) || 0) : cash - (parseFloat(amount) || 0),
                                    portfolioCurrency
                                  )}
                                </span>
                              </div>
                            </div>
                            <DialogFooter>
                              <Button variant="outline" onClick={() => setIsDialogOpen(false)}>Annuler</Button>
                              <Button onClick={handleSubmit}>{{ deposit: "Déposer", withdrawal: "Retirer", fees: "Enregistrer frais", interests: "Enregistrer intérêts" }[type]}</Button>
                            </DialogFooter>
                          </DialogContent>
                        </Dialog>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-medium">-</TableCell>{/* Montant d'entrée */}
                  <TableCell className="text-right font-medium">-</TableCell>{/* Cours actuel */}
                  <TableCell className="text-right font-medium text-blue-600">{formatCurrency(displayCash, portfolioCurrency)}</TableCell>
                  {portfolioCategory === "LT" && (
                    <TableCell className="text-right text-muted-foreground text-sm">
                      {totalPortfolio > 0 ? `${((displayCash / totalPortfolio) * 100).toFixed(1)}%` : "-"}
                    </TableCell>
                  )}
                  <TableCell className="text-right">-</TableCell>
                  {hasRealizedCol && <TableCell />}
                  {portfolioCategory === "Trading" && (
                    <>
                      <TableCell className="text-right">-</TableCell>
                      <TableCell className="text-right">-</TableCell>
                    </>
                  )}
                  <TableCell></TableCell>
                </TableRow>

                {/* TOTAL PORTEFEUILLE */}
                <TableRow className="border-t-2 font-bold bg-green-50 dark:bg-green-950/20">
                  <TableCell colSpan={prefixColSpan} className="text-lg">TOTAL PORTEFEUILLE</TableCell>
                  <TableCell className="text-right"></TableCell>{/* Montant d'entrée */}
                  <TableCell className="text-right"></TableCell>{/* Cours actuel */}
                  <TableCell className="text-right text-lg text-green-600">{formatCurrency(totalPortfolio, portfolioCurrency)}</TableCell>
                  {portfolioCategory === "LT" && (
                    <TableCell className="text-right text-sm text-green-600">100%</TableCell>
                  )}
                  <TableCell className="text-right"></TableCell>
                  {hasRealizedCol && <TableCell />}
                  {portfolioCategory === "Trading" && (
                    <>
                      <TableCell className="text-right"></TableCell>
                      <TableCell className="text-right"></TableCell>
                    </>
                  )}
                  <TableCell></TableCell>
                </TableRow>

                {/* TOTAL EN EUR */}
                {portfolioCurrency !== "EUR" && (
                  <TableRow className="font-bold bg-amber-50 dark:bg-amber-950/20">
                    <TableCell colSpan={prefixColSpan} className="text-sm italic">
                      TOTAL PORTEFEUILLE EN EUR (1 {portfolioCurrency} ≈ {(1 / portfolioRate).toFixed(4)} €)
                    </TableCell>
                    <TableCell className="text-right"></TableCell>{/* Montant d'entrée */}
                    <TableCell className="text-right"></TableCell>{/* Cours actuel */}
                    <TableCell className="text-right text-sm text-amber-700 dark:text-amber-400">
                      {formatCurrency(totalPortfolioInEUR, "EUR")}
                    </TableCell>
                    {portfolioCategory === "LT" && <TableCell />}
                    <TableCell className="text-right"></TableCell>
                    {hasRealizedCol && <TableCell />}
                    {portfolioCategory === "Trading" && (
                      <>
                        <TableCell className="text-right"></TableCell>
                        <TableCell className="text-right"></TableCell>
                      </>
                    )}
                    <TableCell></TableCell>
                  </TableRow>
                )}

                {/* RISQUE TOTAL (Trading) */}
                {portfolioCategory === "Trading" && (() => {
                  const effectiveRiskPct = maxRiskPercent ?? 1;
                  const maxAllowedRisk = totalPortfolio * effectiveRiskPct / 100;
                  const isOverLimit = totalRisk < 0 && Math.abs(totalRisk) > maxAllowedRisk;
                  return (
                    <TableRow className={`font-bold ${totalRisk >= 0 ? "bg-positive/10" : "bg-negative/10"}`}>
                      <TableCell colSpan={prefixColSpan} className="text-sm italic">RISQUE TOTAL (Trading)</TableCell>
                      <TableCell className="text-right"></TableCell>{/* Montant d'entrée */}
                      <TableCell className="text-right"></TableCell>{/* Cours actuel */}
                      <TableCell className="text-right"></TableCell>{/* Valeur actuelle */}
                      <TableCell className="text-right"></TableCell>{/* +/- Value latente */}
                      {hasRealizedCol && <TableCell />}
                      <TableCell className="text-right text-xs">
                        <div className="text-muted-foreground">Max autorisé</div>
                        <div className={`font-semibold ${isOverLimit ? "text-negative" : "text-muted-foreground"}`}>
                          {effectiveRiskPct.toFixed(2)}% — {formatCurrency(maxAllowedRisk, portfolioCurrency)}
                        </div>
                      </TableCell>{/* Stop Loss → risque max autorisé */}
                      <TableCell className={`text-right text-sm ${totalRisk >= 0 ? "text-positive" : "text-negative"}`}>
                        <div>{formatCurrency(totalRisk, portfolioCurrency)}</div>
                        <div className="text-xs font-normal opacity-75">{totalRiskPercent.toFixed(2)}%</div>
                      </TableCell>{/* Risque */}
                      <TableCell></TableCell>{/* Actions */}
                    </TableRow>
                  );
                })()}
              </tfoot>
            </Table>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}