import { useState, useEffect, useRef, createContext, useContext, useCallback, useMemo } from "react";
import { Outlet, Link, useLocation } from "react-router";
import { PortfolioSelector, Portfolio } from "./PortfolioSelector";
import { Transaction } from "./TransactionForm";
import { Position } from "./CurrentPositions";
import { ClosedPosition } from "./ClosedPositions";
import { TransactionDialog } from "./TransactionDialog";
import { DividendDialog } from "./DividendDialog";
import { ImportTransactions } from "./ImportTransactions";
import { TrendingUp, LayoutDashboard, Receipt, Calculator, Download, Upload, HardDrive, PauseCircle, RotateCcw, MoreVertical, RefreshCw, Globe, History, ClipboardList, LogOut } from "lucide-react";
import { NotificationCenter } from "./NotificationCenter";
import { toast } from "sonner";
import { confirmDialog } from "./ConfirmDialogHost";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import {
  getPortfolios,
  getTransactions,
  getPositions,
  getClosedPositions,
  createPortfolio as dbCreatePortfolio,
  updatePortfolio as dbUpdatePortfolio,
  deletePortfolio as dbDeletePortfolio,
  addTransaction as dbAddTransaction,
  deleteTransaction as dbDeleteTransaction,
  upsertPosition,
  bulkUpsertPositions,
  deletePositionsByPortfolio,
  deletePosition as dbDeletePosition,
  addClosedPosition,
  bulkAddClosedPositions,
  deleteClosedPositionsByPortfolio,
  deleteClosedPositionsByIds,
  getCurrentPortfolioId,
  setCurrentPortfolioId as saveCurrentPortfolioId,
  updatePortfolio,
  bulkAddTransactions,
  updatePositionQuantityAndCost,
  updatePositionStopLoss,
  updatePositionSector,
  updatePositionManualPrice,
  updatePortfoliosOrder,
  getSwingPlans,
  updateSwingPlanStatus,
  DBTransaction,
  DBPosition,
  DBClosedPosition,
} from "../db";
import { supabase } from "../supabase";
import { useExchangeRates } from "../hooks/useExchangeRates";
import { useFxHistory } from "../hooks/useFxHistory";
import { useQuotes } from "../hooks/useQuotes";
import { fetchRateOn, loadRates } from "../../services/fxHistory";
import { pairRate, rateOn } from "../utils/fx";
import { formatDate } from "../utils/format";
import type { CashOperation } from "./CashDialog";
import { backfillHistoricalPrices } from "../../services/pricesHistory";
import {
  buildPortfolioState,
  compareTransactions,
  cashBalances,
  computeCash,
  exchangeTransactions,
  isExchange,
  settlesInOwnCurrency,
  type CashSettings,
  normalizeCode,
  portfolioToEur,
  toIsoDate,
  totalCash,
  withFxDetails,
  type PortfolioState,
} from "../utils/positions";
import {
  exportDatabase,
  importDatabase,
  RestoreError,
  getPendingRestore,
  recoverPendingRestore,
  discardPendingRestore,
  pickAutoBackupFile,
  startAutoBackupToFile,
  stopAutoBackup,
  saveAutoBackupSetting,
  clearAutoBackupSetting,
  loadAutoBackupSetting,
} from "../utils/backup";
import {
  buildImportPlan,
  completeImportedRows,
  datesNeedingRates,
  type ImportedRow,
  describeOversizedSale,
  findNewOversizedSales,
} from "../utils/importPlan";
import { countriesByCode, type FiscalAccount } from "../utils/fiscal";
import { dividendTaxToRow } from "../db";

const cashSettings = (p: Portfolio): CashSettings =>
  ({ currency: p.currency || "EUR", cashByCurrencySince: p.fees?.cashByCurrencySince });

export interface PortfolioData {
  transactions: Transaction[];
  positions: Position[];
  closedPositions: ClosedPosition[];
}

export interface PortfolioContextType {
  portfolios: Portfolio[];
  currentPortfolioId: string | null;
  currentPortfolio: Portfolio | undefined;
  currentData: PortfolioData;
  /** Liquidités du portefeuille affiché ; en EUR dans la vue consolidée. */
  currentCash: number;
  /** Mêmes liquidités, arrêtées à une date incluse. */
  cashAt: (date: string) => number;
  /** Soldes par devise, aujourd'hui ou à une date passée. */
  cashBalancesAt: (date?: string) => { currency: string; cash: number }[];
  /** Taux « 1 EUR = ? devise » à une date ; taux du jour à partir d'aujourd'hui. */
  getRateAt: (date: string) => (currency: string) => number;
  handleCreatePortfolio: (portfolio: Omit<Portfolio, "id">) => Promise<void>;
  handleUpdatePortfolio: (id: string, portfolio: Omit<Portfolio, "id">) => Promise<void>;
  handleDeletePortfolio: (id: string) => Promise<void>;
  setCurrentPortfolioId: (id: string) => Promise<void>;
  handleAddTransaction: (transaction: Omit<Transaction, "id">, portfolioId?: string) => Promise<void>;
  handleImportTransactions: (transactions: ImportedRow[]) => Promise<{ added: number; skipped: number; ratesFilled: number }>;
  handleDeleteTransaction: (id: string) => Promise<void>;
  handleEditTransaction: (updated: Transaction) => Promise<void>;
  /** Comptes affichés et leurs transactions telles qu'enregistrées, sans conversion. */
  accounts: FiscalAccount[];
  /** Pays déjà indiqué pour un titre ; undefined si la base n'a pas encore les colonnes du script 04. */
  countryOf: ((code: string) => string) | undefined;
  findTransaction: (id: string) => Transaction | undefined;
  handlePositionAction: (action: 'achat' | 'vente' | 'dividende', position: Position, portfolioId?: string) => void;
  /** Renvoie faux si rien n'a été enregistré. */
  handleUpdateCash: (operation: CashOperation) => Promise<boolean>;
  handleUpdateStopLoss: (code: string, stopLoss: number | undefined) => Promise<void>;
  handleUpdateSector: (code: string, sector: string | undefined) => Promise<void>;
  handleUpdateCurrentPrice: (code: string, manualCurrentPrice: number | undefined) => Promise<void>;
  dialogOpen: boolean;
  setDialogOpen: (open: boolean) => void;
  dialogInitialData: any;
  setDialogInitialData: (data: any) => void;
  refreshData: () => Promise<void>;
  recalcCashFromDB: (portfolioId: string) => Promise<void>;
  totalPortfolio: number;
  setTotalPortfolio: (value: number) => void;
  quotesBySymbol: Record<string, { price: number | null }>;
  refreshQuotes: () => Promise<void>;
  quotesLoading: boolean;
}

const PortfolioContext = createContext<PortfolioContextType | null>(null);

export const usePortfolio = () => {
  const context = useContext(PortfolioContext);
  if (!context) throw new Error("usePortfolio must be used within PortfolioLayout");
  return context;
};

export function PortfolioLayout() {
  const location = useLocation();
  const [portfolios, setPortfolios] = useState<Portfolio[]>([]);
  const [currentPortfolioId, setCurrentPortfolioIdState] = useState<string | null>(null);
  const [portfolioData, setPortfolioData] = useState<Record<string, PortfolioData>>({});
  const { getConversionRate } = useExchangeRates();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogInitialData, setDialogInitialData] = useState<any>({});
  const [dividendDialogOpen, setDividendDialogOpen] = useState(false);
  const [dividendDialogInitialData, setDividendDialogInitialData] = useState<any>({});
  const [isLoading, setIsLoading] = useState(true);
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(false);
  const [autoBackupNeedsPermission, setAutoBackupNeedsPermission] = useState(false);
  const [totalPortfolio, setTotalPortfolio] = useState(0);
  const [importTxOpen, setImportTxOpen] = useState(false);
  const [recalcLoading, setRecalcLoading] = useState(false);
  const [backfillLoading, setBackfillLoading] = useState(false);
  const [backfillProgress, setBackfillProgress] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ============================================================
  // CHARGEMENT DES DONNÉES
  // ============================================================

  const refreshData = useCallback(async () => {
    try {
      const [allPortfolios, allTransactions, allPositions, allClosedPositions] = await Promise.all([
        getPortfolios(),
        getTransactions(),
        getPositions(),
        getClosedPositions(),
      ]);

      setPortfolios(allPortfolios);

      const data: Record<string, PortfolioData> = {};
      for (const portfolio of allPortfolios) {
        const pid = portfolio.id;
        const transactions: Transaction[] = allTransactions
          .filter(t => t.portfolioId === pid)
          .map(({ portfolioId, ...t }) => t as Transaction);
        const positions: Position[] = allPositions
          .filter(p => p.portfolioId === pid)
          .map(({ portfolioId, id, ...p }) => p as Position);
        const closedPositions: ClosedPosition[] = allClosedPositions
          .filter(cp => cp.portfolioId === pid)
          .map(({ portfolioId, id, ...cp }) => cp as ClosedPosition);
        data[pid] = withFxDetails({ transactions, positions, closedPositions });
      }
      setPortfolioData(data);
    } catch (err) {
      console.error('Erreur chargement données:', err);
    }
  }, []);

  /** Un import a été coupé (page fermée, plantage) : proposer de remettre les données d'avant. */
  const offerPendingRestore = async () => {
    try {
      const pending = await getPendingRestore();
      if (!pending) return;
      const date = new Date(pending.startedAt).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" });
      const recover = await confirmDialog({
        title: "Import interrompu",
        description: `L'import lancé le ${date} ne s'est pas terminé : les données affichées peuvent être incomplètes.\n\nRemettre les données d'avant cet import ? Les modifications faites depuis seront perdues.`,
        confirmLabel: "Remettre mes données",
        cancelLabel: "Ne pas remettre",
      });
      if (recover) {
        const toastId = toast.loading("Remise en place des données, ne ferme pas cette page…");
        try {
          await recoverPendingRestore();
          toast.success("Tes données d'avant l'import sont de nouveau en place.", { id: toastId });
        } catch (err) {
          console.error(err);
          toast.error("Remise en place impossible pour l'instant. Rien n'est perdu : recharge la page pour réessayer.", { id: toastId, duration: Infinity });
        }
        return;
      }
      const discard = await confirmDialog({
        title: "Garder les données actuelles ?",
        description: "La question ne sera plus posée. Les données d'avant l'import seront téléchargées dans un fichier.",
        confirmLabel: "Garder les données actuelles",
        cancelLabel: "Décider plus tard",
        variant: "destructive",
      });
      if (discard) await discardPendingRestore();
    } catch (err) {
      console.error("Erreur vérification import interrompu:", err);
    }
  };

  useEffect(() => {
    const init = async () => {
      await offerPendingRestore();
      try {
        await refreshData();
        const savedCurrentId = await getCurrentPortfolioId();
        const loadedPortfolios = await getPortfolios();

        if (savedCurrentId && loadedPortfolios.find(p => p.id === savedCurrentId)) {
          setCurrentPortfolioIdState(savedCurrentId);
        } else if (loadedPortfolios.length > 0) {
          setCurrentPortfolioIdState(loadedPortfolios[0].id);
          await saveCurrentPortfolioId(loadedPortfolios[0].id);
        } else {
          const defaultPortfolio: Portfolio = {
            id: crypto.randomUUID(),
            name: "Mon portefeuille principal",
            category: "Trading",
            currency: "EUR",
            fees: { defaultFeesPercent: 0, defaultFeesMin: 0, defaultTFF: 0 },
            cash: 0,
          };
          await dbCreatePortfolio(defaultPortfolio);
          setCurrentPortfolioIdState(defaultPortfolio.id);
          await saveCurrentPortfolioId(defaultPortfolio.id);
          await refreshData();
        }
      } catch (err) {
        console.error('Erreur initialisation:', err);
      } finally {
        setIsLoading(false);
      }
    };
    init();
  }, []);

  // ============================================================
  // AUTO BACKUP
  // ============================================================

  useEffect(() => {
    const initAutoBackup = async () => {
      const setting = await loadAutoBackupSetting();
      if (!setting || !setting.enabled || !setting.fileHandle) {
        setAutoBackupEnabled(false);
        setAutoBackupNeedsPermission(false);
        return;
      }
      try {
        const perm = await setting.fileHandle.queryPermission({ mode: "readwrite" });
        if (perm === "granted") {
          startAutoBackupToFile(setting.fileHandle, { intervalMs: 5 * 60 * 1000 });
          setAutoBackupEnabled(true);
        } else {
          setAutoBackupEnabled(false);
          setAutoBackupNeedsPermission(true);
        }
      } catch {
        setAutoBackupEnabled(false);
        setAutoBackupNeedsPermission(true);
      }
    };
    initAutoBackup();
  }, []);

  const onEnableAutoBackup = async () => {
    try {
      const handle = await pickAutoBackupFile();
      await saveAutoBackupSetting(handle);
      startAutoBackupToFile(handle, { intervalMs: 5 * 60 * 1000 });
      setAutoBackupEnabled(true);
      toast.success("Sauvegarde automatique activée.");
    } catch (err) {
      setAutoBackupEnabled(false);
      toast.error(err instanceof Error ? err.message : "Impossible d'activer la sauvegarde automatique.");
    }
  };

  const onDisableAutoBackup = async () => {
    try {
      stopAutoBackup();
      setAutoBackupEnabled(false);
      await clearAutoBackupSetting();
      toast.info("Sauvegarde automatique désactivée.");
    } catch {
      toast.error("Impossible de désactiver la sauvegarde automatique.");
    }
  };

  const onReauthorizeAutoBackup = async () => {
    const setting = await loadAutoBackupSetting();
    if (!setting?.fileHandle) return;
    try {
      const request = await setting.fileHandle.requestPermission({ mode: "readwrite" });
      if (request !== "granted") { toast.error("Permission refusée."); return; }
      startAutoBackupToFile(setting.fileHandle, { intervalMs: 5 * 60 * 1000 });
      setAutoBackupEnabled(true);
      setAutoBackupNeedsPermission(false);
      toast.success("Sauvegarde automatique réactivée.");
    } catch {
      toast.error("Impossible de réactiver la sauvegarde automatique.");
    }
  };

  // ============================================================
  // IMPORT / RESET
  // ============================================================

  const handleResetDatabase = async () => {
    const ok = await confirmDialog({ description: "Supprimer toutes les données ?\n\nCette action est irréversible.", confirmLabel: "Supprimer", variant: "destructive" });
    if (!ok) return;
    try {
      await supabase.from('transactions').delete().neq('id', '00000000-0000-0000-0000-000000000000');
      await supabase.from('positions').delete().neq('id', '00000000-0000-0000-0000-000000000000');
      await supabase.from('closed_positions').delete().neq('id', '00000000-0000-0000-0000-000000000000');
      await supabase.from('daily_prices').delete().neq('id', '00000000-0000-0000-0000-000000000000');
      await supabase.from('portfolios').delete().neq('id', '00000000-0000-0000-0000-000000000000');
      await supabase.from('settings').delete().neq('key', '__never__');
      toast.success("Base vidée. L'application va se recharger.");
      window.location.reload();
    } catch (err) {
      console.error(err);
      toast.error("Impossible de vider la base.");
    }
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const ok = await confirmDialog({ description: "Importer ce fichier va remplacer toutes les données actuelles. Une copie de l'état actuel sera d'abord téléchargée.\n\nContinuer ?", confirmLabel: "Importer", variant: "destructive" });
    if (!ok) { e.target.value = ""; return; }
    const warnBeforeUnload = (ev: BeforeUnloadEvent) => { ev.preventDefault(); };
    let toastId: string | number | undefined;
    try {
      const text = await file.text();
      let data: any;
      try { data = JSON.parse(text); } catch {
        toast.error("Fichier invalide : ce n'est pas un JSON valide.");
        e.target.value = "";
        return;
      }
      window.addEventListener("beforeunload", warnBeforeUnload);
      toastId = toast.loading("Import en cours, ne ferme pas cette page…");
      await importDatabase(data);
      window.removeEventListener("beforeunload", warnBeforeUnload);
      toast.success("Import terminé !", { id: toastId });
      window.location.reload();
    } catch (err) {
      console.error(err);
      const intact = !(err instanceof RestoreError) || err.dataIntact;
      toast.error((err as { message?: string } | null)?.message || "Import impossible.", { id: toastId, duration: intact ? 10000 : Infinity });
      await refreshData();
    } finally {
      window.removeEventListener("beforeunload", warnBeforeUnload);
      e.target.value = "";
    }
  };

  // ============================================================
  // PORTEFEUILLES
  // ============================================================

  const setCurrentPortfolioId = async (id: string) => {
    setCurrentPortfolioIdState(id);
    await saveCurrentPortfolioId(id);
    await refreshData();
  };

  const handleCreatePortfolio = async (portfolio: Omit<Portfolio, "id">) => {
    const newPortfolio: Portfolio = { id: crypto.randomUUID(), ...portfolio, cash: 0 };
    await dbCreatePortfolio(newPortfolio);
    await refreshData();
    await setCurrentPortfolioId(newPortfolio.id);
  };

  const handleUpdatePortfolio = async (id: string, portfolio: Omit<Portfolio, "id">) => {
    const existing = portfolios.find(p => p.id === id);
    await dbUpdatePortfolio(id, { ...portfolio, cash: existing?.cash ?? 0 });
    await refreshData();
  };

  const handleDeletePortfolio = async (id: string) => {
    await dbDeletePortfolio(id);
    const remaining = await getPortfolios();
    await refreshData();
    if (currentPortfolioId === id) {
      if (remaining.length > 0) await setCurrentPortfolioId(remaining[0].id);
      else setCurrentPortfolioIdState(null);
    }
  };

  // ============================================================
  // DONNÉES COURANTES
  // ============================================================

  const currentData: PortfolioData = useMemo(() => {
    if (!currentPortfolioId) return { transactions: [], positions: [], closedPositions: [] };
    if (currentPortfolioId === "ALL") {
      const allTx: Transaction[] = [];
      const allPos: Position[] = [];
      const allClosed: ClosedPosition[] = [];
      portfolios.forEach(portfolio => {
        const data = portfolioData[portfolio.id];
        if (!data) return;
        const pid = portfolio.code || portfolio.name;
        const isEur = !portfolio.currency || portfolio.currency === "EUR";
        // rate = 1 EUR = ? portfolio_currency → pour convertir → EUR : diviser par rate
        const rate: number = getConversionRate(portfolio.currency);

        const eur = isEur ? data : portfolioToEur(data, rate);
        eur.transactions.forEach(t => allTx.push({ ...t, portfolioCode: pid, portfolioId: portfolio.id }));
        eur.positions.forEach(p => allPos.push({ ...p, portfolioCode: pid, portfolioId: portfolio.id }));
        eur.closedPositions.forEach(cp => allClosed.push({ ...cp, portfolioCode: pid }));
      });
      return { transactions: allTx, positions: allPos, closedPositions: allClosed };
    }
    return portfolioData[currentPortfolioId] ?? { transactions: [], positions: [], closedPositions: [] };
  }, [currentPortfolioId, portfolioData, portfolios, getConversionRate]);

  const accounts = useMemo<FiscalAccount[]>(() => portfolios
    .filter(p => currentPortfolioId === "ALL" || p.id === currentPortfolioId)
    .map(portfolio => ({ portfolio, transactions: portfolioData[portfolio.id]?.transactions ?? [] })),
  [currentPortfolioId, portfolioData, portfolios]);

  const countryOf = useMemo(() => {
    const all = Object.values(portfolioData).flatMap(d => d.transactions);
    if (!all.some(t => t.foreignTax !== undefined)) return undefined;
    const countries = countriesByCode(all);
    return (code: string) => countries.get(normalizeCode(code)) ?? "";
  }, [portfolioData]);

  // Première opération, seulement si une devise étrangère est en jeu : sinon aucun taux passé n'est utile
  const fxFrom = useMemo(() => {
    const all = Object.values(portfolioData).flatMap(d => d.transactions);
    if (!all.some(t => t.currency && t.currency !== "EUR") && !portfolios.some(p => p.currency && p.currency !== "EUR")) return null;
    return all.map(t => toIsoDate(t.date)).filter(Boolean).sort()[0] ?? null;
  }, [portfolioData, portfolios]);
  const { getRateAt, incomplete: fxHistoryIncomplete } = useFxHistory(fxFrom, getConversionRate);

  const { currentCash, cashAt, cashBalancesAt } = useMemo(() => {
    const shown = currentPortfolioId === "ALL" ? portfolios : portfolios.filter(p => p.id === currentPortfolioId);
    const currency = currentPortfolioId === "ALL" ? "EUR" : shown[0]?.currency || "EUR";
    /** Solde de chaque devise, tous portefeuilles affichés confondus. */
    const cashBalancesAt = (date?: string) => {
      const byCurrency = new Map<string, number>();
      for (const p of shown) {
        const settings = cashSettings(p);
        const own = !date && !settings.cashByCurrencySince
          ? [{ currency: settings.currency, cash: p.cash || 0 }]
          : cashBalances(portfolioData[p.id]?.transactions ?? [], settings, date);
        for (const b of own) byCurrency.set(b.currency, (byCurrency.get(b.currency) ?? 0) + b.cash);
      }
      return Array.from(byCurrency, ([c, cash]) => ({ currency: c, cash }));
    };
    return {
      currentCash: totalCash(cashBalancesAt(), currency, getConversionRate),
      cashAt: (date: string) => totalCash(cashBalancesAt(date), currency, getRateAt(date)),
      cashBalancesAt,
    };
  }, [currentPortfolioId, portfolioData, portfolios, getConversionRate, getRateAt]);

  const quoteSymbols = useMemo(
    () => Array.from(new Set(currentData.positions.map(p => (p.code || '').trim().toUpperCase()).filter(Boolean))),
    [currentData.positions]
  );
  const { quotesBySymbol, loading: quotesLoading, refresh: refreshQuotes } = useQuotes(quoteSymbols);

  const currentPortfolio = portfolios.find(p => p.id === currentPortfolioId);

  // ============================================================
  // TRANSACTIONS
  // ============================================================

  /** 1 devise du portefeuille = ? EUR à la date d'une opération ; undefined si le taux passé est introuvable. */
  const eurRateOn = async (date: string, currency: string): Promise<number | undefined> => {
    if (currency === "EUR") return 1;
    const iso = toIsoDate(date);
    const today = new Date().toISOString().split("T")[0];
    const perEur = iso >= today ? getConversionRate(currency) : await fetchRateOn(iso, currency);
    return perEur ? 1 / perEur : undefined;
  };

  const updateSwingPlanOnSale = async (code: string, salePriceConverted: number) => {
    try {
      const plans = await getSwingPlans();
      const matching = plans.filter(p => p.code.trim().toUpperCase() === code.trim().toUpperCase() && p.status === "déclenché");
      for (const plan of matching) {
        const newStatus = salePriceConverted >= plan.limitPrice ? "gagné" : "perdant";
        await updateSwingPlanStatus(plan.id!, newStatus, salePriceConverted);
      }
    } catch (e) {
      console.error("updateSwingPlanOnSale:", e);
    }
  };

  const handleAddTransaction = async (transaction: Omit<Transaction, "id">, portfolioId?: string) => {
    const targetId = portfolioId || currentPortfolioId;
    if (!targetId) return;

    const targetPortfolio = portfolios.find(p => p.id === targetId);
    const portCurrency = targetPortfolio?.currency || "EUR";
    const eurRate = await eurRateOn(transaction.date, portCurrency);
    const newTx: DBTransaction = {
      ...transaction,
      id: crypto.randomUUID(),
      portfolioId: targetId,
      portfolioToEurRate: eurRate,
    };

    // Contrôle avant toute écriture, sur l'historique lu en base et à la date de la vente :
    // une vente refusée n'enregistre rien. Une vente antidatée ne doit pas non plus rendre
    // impossible une vente plus récente.
    if (newTx.type === "vente") {
      let before: DBTransaction[];
      try {
        before = await getTransactions(targetId);
      } catch (err) {
        console.error("Contrôle de la quantité détenue:", err);
        toast.error("Impossible de vérifier la quantité détenue. La vente n'a pas été enregistrée.");
        return;
      }
      const refused = findNewOversizedSales(before, [...before, newTx]);
      if (refused.length > 0) {
        toast.error(`Quantité insuffisante : ${refused.map(describeOversizedSale).join(" ; ")}. Rien n'a été enregistré.`);
        return;
      }
    }

    await dbAddTransaction(newTx);

    await applyNewTransaction(newTx);
    if (transaction.type === "vente") {
      await updateSwingPlanOnSale(transaction.code, transaction.unitPrice * (transaction.conversionRate || 1));
    }

    await refreshData();
  };

  // ============================================================
  // ENREGISTREMENT DES POSITIONS (calculs : utils/positions.ts)
  // ============================================================

  const warnIgnoredSales = (state: PortfolioState) => {
    if (state.ignoredSales.length === 0) return;
    const codes = Array.from(new Set(state.ignoredSales.map(t => normalizeCode(t.code)))).join(", ");
    toast.warning(`Vente(s) sans quantité suffisante, non prise(s) en compte dans les positions : ${codes}`);
  };

  /**
   * Remplace les positions, clôtures et liquidités d'un portefeuille par l'état calculé.
   * Les anciennes lignes ne sont supprimées qu'une fois les nouvelles écrites : un échec
   * en cours de route ne fait pas perdre les stop loss ni les cours saisis à la main.
   */
  const savePortfolioState = async (
    portfolioId: string,
    state: PortfolioState,
    stored: { positions: DBPosition[]; closedPositions: DBClosedPosition[] }
  ) => {
    const storedIds = new Map(stored.positions.map(p => [p.code, p.id]));
    await bulkUpsertPositions(state.positions.map(p => ({ ...p, id: storedIds.get(p.code) ?? crypto.randomUUID(), portfolioId })));
    const openCodes = new Set(state.positions.map(p => p.code));
    for (const p of stored.positions) {
      if (!openCodes.has(p.code)) await dbDeletePosition(portfolioId, p.code);
    }
    await bulkAddClosedPositions(state.closedPositions.map(p => ({ ...p, id: crypto.randomUUID(), portfolioId })));
    await deleteClosedPositionsByIds(stored.closedPositions.map(p => p.id!));
    await dbUpdatePortfolio(portfolioId, { cash: state.cash });
    warnIgnoredSales(state);
  };

  /** Recalcule un portefeuille entier depuis les transactions en base. */
  const rebuildPortfolio = async (portfolioId: string, sectorOverride?: { code: string; sector: string }): Promise<PortfolioState> => {
    const [transactions, positions, closedPositions] = await Promise.all([
      getTransactions(portfolioId),
      getPositions(portfolioId),
      getClosedPositions(portfolioId),
    ]);
    const withSector = <T extends Position | ClosedPosition>(p: T): T =>
      sectorOverride && normalizeCode(p.code) === normalizeCode(sectorOverride.code)
        ? { ...p, sector: sectorOverride.sector }
        : p;
    const state = buildPortfolioState(transactions, {
      positions: positions.map(withSector),
      closedPositions: closedPositions.map(withSector),
    });
    await savePortfolioState(portfolioId, state, { positions, closedPositions });
    return state;
  };

  /**
   * Répercute une transaction déjà enregistrée. Si elle est la plus récente de son titre,
   * seule la ligne concernée est écrite, sans toucher au stop loss ni au cours manuel
   * (modifiables depuis un autre appareil). Si elle est antidatée, tout est recalculé.
   */
  const applyNewTransaction = async (tx: DBTransaction) => {
    const { portfolioId } = tx;
    const code = normalizeCode(tx.code);
    const [transactions, positions, closedPositions] = await Promise.all([
      getTransactions(portfolioId),
      getPositions(portfolioId),
      getClosedPositions(portfolioId),
    ]);
    const isLatest = !transactions.some(t =>
      t.id !== tx.id
      && normalizeCode(t.code) === code
      && (t.type === "achat" || t.type === "vente")
      && compareTransactions(t, tx) > 0
    );
    if (!isLatest) {
      await rebuildPortfolio(portfolioId);
      return;
    }

    const state = buildPortfolioState(transactions, { positions, closedPositions });
    if (state.ignoredSales.some(t => t.id === tx.id)) {
      toast.error("Quantité insuffisante pour la vente");
      return;
    }

    await dbUpdatePortfolio(portfolioId, { cash: state.cash });
    if (tx.type !== "achat" && tx.type !== "vente") return;

    const existing = positions.find(p => normalizeCode(p.code) === code);
    const updated = state.positions.find(p => normalizeCode(p.code) === code);
    if (existing && updated) {
      await updatePositionQuantityAndCost(portfolioId, existing.code, updated.quantity, updated.totalCost, updated.pru);
    } else if (updated) {
      await upsertPosition({ ...updated, id: crypto.randomUUID(), portfolioId });
    } else if (existing) {
      await dbDeletePosition(portfolioId, existing.code);
    }
    if (tx.type === "vente") {
      // La vente est la dernière opération du titre, donc sa dernière clôture.
      const closed = state.closedPositions.filter(p => normalizeCode(p.code) === code).at(-1);
      if (closed) await addClosedPosition({ ...closed, id: crypto.randomUUID(), portfolioId });
    }
  };

  const handleImportTransactions = async (rows: ImportedRow[]): Promise<{ added: number; skipped: number; ratesFilled: number }> => {
    const portfolioId = currentPortfolioId;
    if (!portfolioId || portfolioId === "ALL") {
      throw new Error("Veuillez sélectionner un portefeuille spécifique avant d'importer.");
    }

    // Les taux absents du fichier sont ceux de la date de chaque opération
    const portfolioCurrency = portfolios.find(p => p.id === portfolioId)?.currency || "EUR";
    const { table } = await loadRates(datesNeedingRates(rows, portfolioCurrency));
    const { transactions, ratesFilled } = completeImportedRows(rows, portfolioCurrency, table);

    const [existingTxs, positions, closedPositions] = await Promise.all([
      getTransactions(portfolioId),
      getPositions(portfolioId),
      getClosedPositions(portfolioId),
    ]);

    // Tout est calculé, et les ventes trop grandes refusées, avant la première écriture
    const plan = buildImportPlan(portfolioId, transactions, { transactions: existingTxs, positions, closedPositions });
    const newCash = computeCash(plan.allTransactions);

    // L'historique n'est jamais effacé. Les transactions sont ajoutées en une seule requête (tout ou rien),
    // puis le reste en découle : si une étape échoue, relancer le même fichier la termine sans doublon.
    await bulkAddTransactions(plan.toAdd);
    try {
      await bulkUpsertPositions(plan.positions);
      for (const code of plan.positionCodesToDelete) await dbDeletePosition(portfolioId, code);
      await bulkAddClosedPositions(plan.closedToAdd);
      await deleteClosedPositionsByIds(plan.closedIdsToDelete);
      await dbUpdatePortfolio(portfolioId, { cash: newCash });
    } catch (err) {
      console.error("Import interrompu:", err);
      throw new Error("les transactions sont enregistrées, mais la mise à jour des positions a été interrompue. Relancez l'import du même fichier pour la terminer : aucune ligne ne sera ajoutée en double.");
    } finally {
      await refreshData();
    }
    return { added: plan.toAdd.length, skipped: plan.skipped, ratesFilled };
  };

  // ============================================================
  // DELETE TRANSACTION (recalcul complet positions + cash)
  // ============================================================

  const handleDeleteTransaction = async (id: string) => {
    const target = currentData.transactions.find(t => t.id === id);
    const exchange = target && isExchange(target);
    if (!(await confirmDialog({ description: exchange ? "Supprimer ce change ? Ses deux lignes seront supprimées." : "Supprimer cette transaction ?", confirmLabel: "Supprimer", variant: "destructive" }))) return;
    if (!currentPortfolioId || currentPortfolioId === "ALL") return;

    if (exchange) {
      const ids = currentData.transactions.filter(t => t.code === target.code).map(t => t.id);
      const { error } = await supabase.from("transactions").delete().in("id", ids);
      if (error) { toast.error("Le change n'a pas pu être supprimé."); return; }
    } else {
      await dbDeleteTransaction(id);
    }
    try {
      await rebuildPortfolio(currentPortfolioId);
    } catch (err) {
      console.error('Erreur recalcul positions après suppression:', err);
      toast.error("Transaction supprimée, mais le recalcul des positions a échoué. Lancez « Recalcul des positions ».");
    } finally {
      await refreshData();
    }
  };

  // ============================================================
  // EDIT TRANSACTION (recalcul complet positions + cash)
  // ============================================================

  const handleEditTransaction = async (updated: Transaction) => {
    const effectivePortfolioId = updated.portfolioId || currentPortfolioId;
    if (!effectivePortfolioId || effectivePortfolioId === "ALL") return;

    // Trouver le portefeuille d'origine de la transaction
    const originalPortfolioId = Object.entries(portfolioData).find(
      ([, d]) => d.transactions.some(t => t.id === updated.id)
    )?.[0];

    const portfolioChanged = !!originalPortfolioId && originalPortfolioId !== effectivePortfolioId;
    const original = originalPortfolioId
      ? portfolioData[originalPortfolioId].transactions.find(t => t.id === updated.id)
      : undefined;

    // Contrôle avant toute écriture : une vente agrandie au-delà de la quantité détenue est refusée
    if (updated.type === "vente") {
      const before = (portfolioData[effectivePortfolioId]?.transactions ?? []).filter(t => t.id !== updated.id);
      const refused = findNewOversizedSales(before, [...before, updated]).find(o => o.id === updated.id);
      if (refused) {
        toast.error(`Modification refusée : ${describeOversizedSale(refused)}. Rien n'a été enregistré.`);
        return;
      }
    }

    // Mise à jour Supabase (champs + portfolio_id si changé)
    const patch: Record<string, any> = {
      date: updated.date,
      code: updated.code?.toUpperCase(),
      name: updated.name,
      type: updated.type,
      quantity: Number(updated.quantity) || 0,
      unit_price: Number(updated.unitPrice) || 0,
      fees: Number(updated.fees) || 0,
      tff: Number(updated.tff) || 0,
      currency: updated.currency,
      conversion_rate: Number(updated.conversionRate) || 1,
      tax: updated.type === "dividende" ? (updated.tax ?? null) : null,
      sector: updated.sector ?? null,
    };
    if (updated.type === "dividende") Object.assign(patch, dividendTaxToRow(updated));
    if (portfolioChanged) patch.portfolio_id = effectivePortfolioId;
    // Le taux vers l'EUR dépend de la date et de la devise du portefeuille
    const currencyOf = (id: string) => portfolios.find(p => p.id === id)?.currency || "EUR";
    const target = currencyOf(effectivePortfolioId);
    if (!original || original.date !== updated.date || (portfolioChanged && target !== currencyOf(originalPortfolioId))) {
      patch.portfolio_to_eur_rate = (await eurRateOn(updated.date, target)) ?? null;
    }

    const { error } = await supabase.from("transactions").update(patch).eq("id", updated.id);
    if (error) {
      console.error("Erreur modification transaction:", error);
      toast.error("La modification n'a pas pu être enregistrée.");
      return;
    }

    try {
      if (portfolioChanged) await rebuildPortfolio(originalPortfolioId);
      const sectorChanged = updated.sector && updated.sector !== original?.sector;
      await rebuildPortfolio(
        effectivePortfolioId,
        sectorChanged ? { code: updated.code, sector: updated.sector! } : undefined
      );
    } catch (err) {
      console.error('Erreur recalcul positions après édition:', err);
      toast.error("Transaction modifiée, mais le recalcul des positions a échoué. Lancez « Recalcul des positions ».");
    } finally {
      await refreshData();
    }
  };

  /** Transaction telle qu'enregistrée : la vue consolidée affiche des montants convertis en EUR. */
  const findTransaction = (id: string): Transaction | undefined => {
    for (const [portfolioId, data] of Object.entries(portfolioData)) {
      const found = data.transactions.find(t => t.id === id);
      if (found) return { ...found, portfolioId };
    }
    return undefined;
  };

  // ============================================================
  // ACTIONS POSITIONS
  // ============================================================

const handlePositionAction = (action: 'achat' | 'vente' | 'dividende', position: Position, portfolioId?: string) => {
  if (action === 'dividende') {
    setDividendDialogInitialData({
      code: position.code,
      name: position.name,
      type: 'dividende',
      quantity: position.quantity,
      portfolioId,
    });
    setDividendDialogOpen(true);
  } else {
    setDialogInitialData({
      code: position.code,
      name: position.name,
      type: action,
      quantity: action === 'vente' ? position.quantity : undefined,
      portfolioId,
    });
    setDialogOpen(true);
  }
};

  const handleUpdateCash = async (operation: CashOperation): Promise<boolean> => {
    if (!currentPortfolioId || !currentPortfolio) {
      toast.error("Sélectionnez un portefeuille pour gérer ses liquidités.");
      return false;
    }
    const { date } = operation;
    const portfolioCurrency = currentPortfolio.currency || "EUR";
    const settings = cashSettings(currentPortfolio);
    const foreign = (operation.type === "exchange" ? [operation.from, operation.to] : [operation.currency])
      .filter(c => c !== portfolioCurrency);
    if (foreign.length > 0 && !settlesInOwnCurrency(date, settings)) {
      toast.error(`Avant le ${formatDate(settings.cashByCurrencySince ?? date)}, ce compte est entièrement en ${portfolioCurrency}. Choisissez une date plus récente.`);
      return false;
    }

    try {
      const toEur = await eurRateOn(date, portfolioCurrency);
      /** 1 devise = ? devise du portefeuille, à la date de l'opération. */
      const rateToPortfolio = async (currency: string): Promise<number> => {
        if (currency === portfolioCurrency) return 1;
        const own = await eurRateOn(date, currency);
        if (own && toEur) return own / toEur;
        toast.warning(`Taux ${currency} du ${formatDate(date)} indisponible : taux du jour utilisé.`);
        return pairRate(currency, portfolioCurrency, getConversionRate);
      };

      let rows: Omit<Transaction, "id">[];
      if (operation.type === "exchange") {
        // Le taux du marché ne sert que si aucune des deux devises n'est celle du portefeuille
        const direct = operation.from === portfolioCurrency || operation.to === portfolioCurrency;
        rows = exchangeTransactions(operation, portfolioCurrency, direct ? 1 : await rateToPortfolio(operation.from));
      } else {
        const TX_NAMES = { deposit: "Dépôt de liquidités", withdrawal: "Retrait de liquidités", fees: "Frais", interests: "Intérêts" };
        const TX_TYPES = { deposit: "depot", withdrawal: "retrait", fees: "frais", interests: "interets" } as const;
        rows = [{
          date,
          code: "CASH",
          name: TX_NAMES[operation.type],
          type: TX_TYPES[operation.type],
          quantity: 1,
          unitPrice: operation.amount,
          fees: 0,
          tff: 0,
          currency: operation.currency as Transaction["currency"],
          conversionRate: await rateToPortfolio(operation.currency),
        }];
      }
      // Une seule requête : les deux lignes d'un change sont enregistrées ensemble, ou pas du tout
      await bulkAddTransactions(rows.map(r => ({ ...r, id: crypto.randomUUID(), portfolioId: currentPortfolioId, portfolioToEurRate: toEur })));
    } catch (err) {
      console.error("Erreur liquidités:", err);
      toast.error("L'opération n'a pas pu être enregistrée.");
      return false;
    }
    try {
      await recalcCashFromDB(currentPortfolioId);
    } catch (err) {
      console.error("Erreur recalcul liquidités:", err);
      toast.error("Opération enregistrée, mais le recalcul des liquidités a échoué. Lancez « Recalcul des positions ».");
    }
    await refreshData();
    return true;
  };

  const handleUpdateStopLoss = async (code: string, stopLoss: number | undefined) => {
    if (!currentPortfolioId) return;
    const portfolioIds = currentPortfolioId === "ALL" ? portfolios.map(p => p.id) : [currentPortfolioId];
    const errors: string[] = [];
    for (const pid of portfolioIds) {
      const pos = portfolioData[pid]?.positions.find(p => p.code === code);
      if (pos) {
        try {
          // La vue consolidée affiche et saisit en EUR ; le stop est enregistré dans la devise du portefeuille
          const rate = currentPortfolioId === "ALL" ? getConversionRate(portfolios.find(p => p.id === pid)?.currency || "EUR") : 1;
          await updatePositionStopLoss(pid, code, stopLoss === undefined ? undefined : stopLoss * rate);
        } catch (e: any) {
          errors.push(String(e?.message ?? e));
        }
      }
    }
    if (errors.length > 0) {
      console.error("Erreur sauvegarde stop loss:", errors);
      toast.error("Erreur lors de la sauvegarde du stop loss : " + errors[0]);
      return;
    }
    await refreshData();
  };

  const handleReorderPortfolios = async (orderedIds: string[]) => {
    try { await updatePortfoliosOrder(orderedIds); await refreshData(); } catch (e) { console.error(e); }
  };

  const handleUpdateSector = async (code: string, sector: string | undefined) => {
    if (!currentPortfolioId) return;
    const portfolioIds = currentPortfolioId === "ALL" ? portfolios.map(p => p.id) : [currentPortfolioId];
    for (const pid of portfolioIds) {
      const pos = portfolioData[pid]?.positions.find(p => p.code === code);
      if (pos) {
        try { await updatePositionSector(pid, code, sector); } catch (e: any) { console.error(e); }
      }
    }
    await refreshData();
  };

  const handleUpdateCurrentPrice = async (code: string, manualCurrentPrice: number | undefined) => {
    if (!currentPortfolioId) return;
    const portfolioIds = currentPortfolioId === "ALL" ? portfolios.map(p => p.id) : [currentPortfolioId];
    const errors: string[] = [];
    for (const pid of portfolioIds) {
      const pos = portfolioData[pid]?.positions.find(p => p.code === code);
      if (pos) {
        try {
          await updatePositionManualPrice(pid, code, manualCurrentPrice);
        } catch (e: any) {
          errors.push(String(e?.message ?? e));
        }
      }
    }
    if (errors.length > 0) {
      console.error("Erreur sauvegarde cours manuel:", errors);
      return;
    }
    await refreshData();
  };

  // Recalcule le cash depuis Supabase pour un portefeuille donné
  const recalcCashFromDB = async (portfolioId: string) => {
    await dbUpdatePortfolio(portfolioId, { cash: computeCash(await getTransactions(portfolioId)) });
  };

  // ============================================================
  // CONTEXT
  // ============================================================

  const contextValue: PortfolioContextType = {
    portfolios,
    currentPortfolioId,
    currentPortfolio,
    currentData,
    currentCash,
    cashAt,
    cashBalancesAt,
    getRateAt,
    handleCreatePortfolio,
    handleUpdatePortfolio,
    handleDeletePortfolio,
    handleEditTransaction,
    accounts,
    countryOf,
    findTransaction,
    setCurrentPortfolioId,
    handleAddTransaction,
    handleImportTransactions,
    handleDeleteTransaction,
    handlePositionAction,
    handleUpdateCash,
    handleUpdateStopLoss,
    handleUpdateSector,
    handleUpdateCurrentPrice,
    dialogOpen,
    setDialogOpen,
    dialogInitialData,
    setDialogInitialData,
    refreshData,
    recalcCashFromDB,
    totalPortfolio,
    setTotalPortfolio,
    quotesBySymbol,
    refreshQuotes,
    quotesLoading,
  };

  /**
   * Remet le taux devise → EUR de chaque transaction à celui de sa date. Ce taux, utilisé par la
   * vue consolidée, n'est jamais saisi à la main : le recalculer n'écrase aucun choix.
   */
  const backfillPortfolioToEurRates = async () => {
    if (!(await confirmDialog({ description: "Recalculer le taux vers l'euro de chaque transaction, d'après les taux BCE à sa date ?\n\nSeule la vue consolidée est concernée. Les montants et les taux de change saisis dans les transactions ne changent pas.", confirmLabel: "Recalculer" }))) return;
    setBackfillLoading(true);
    setBackfillProgress("Chargement des transactions...");
    try {
      const transactions = await getTransactions();
      const currencyOf = new Map(portfolios.map(p => [p.id, p.currency || "EUR"]));
      setBackfillProgress("Chargement des taux passés...");
      const today = new Date().toISOString().split("T")[0];
      const { table } = await loadRates(transactions
        .filter(t => (currencyOf.get(t.portfolioId) ?? "EUR") !== "EUR")
        .map(t => toIsoDate(t.date)));

      const idsByRate = new Map<number, string[]>();
      let missing = 0;
      for (const t of transactions) {
        const currency = currencyOf.get(t.portfolioId) ?? "EUR";
        const date = toIsoDate(t.date);
        const perEur = rateOn(table, date, currency) ?? (date >= today ? getConversionRate(currency) : undefined);
        if (perEur === undefined) { missing++; continue; }
        const rate = 1 / perEur;
        if (t.portfolioToEurRate !== undefined && Math.abs(t.portfolioToEurRate / rate - 1) < 1e-6) continue;
        idsByRate.set(rate, [...(idsByRate.get(rate) ?? []), t.id]);
      }

      setBackfillProgress("Mise à jour en base de données...");
      const BATCH = 100;
      let updated = 0;
      for (const [rate, ids] of idsByRate) {
        for (let i = 0; i < ids.length; i += BATCH) {
          const batch = ids.slice(i, i + BATCH);
          const { error } = await supabase.from("transactions").update({ portfolio_to_eur_rate: rate }).in("id", batch);
          if (error) throw error;
          updated += batch.length;
        }
      }
      setBackfillProgress(`✅ Terminé : ${updated} taux corrigé(s)${missing > 0 ? `, ${missing} transaction(s) sans taux disponible, laissée(s) telle(s) quelle(s)` : ""}.`);
    } catch (err: any) {
      setBackfillProgress("❌ Erreur : " + (err?.message ?? String(err)));
    } finally {
      await refreshData();
      setTimeout(() => setBackfillProgress(null), 6000);
      setBackfillLoading(false);
    }
  };

  const [recalcPRULoading, setRecalcPRULoading] = useState(false);
  const [recalcPRUProgress, setRecalcPRUProgress] = useState<string | null>(null);

  const handleBackfillHistory = async () => {
    if (quoteSymbols.length === 0) { toast.error("Aucun symbole à récupérer."); return; }
    setBackfillLoading(true);
    setBackfillProgress(`0 / ${quoteSymbols.length}`);
    try {
      const { saved, failed } = await backfillHistoricalPrices(
        quoteSymbols,
        (done, total, symbol) => setBackfillProgress(symbol ? `${done + 1} / ${total} — ${symbol}` : `${total} / ${total}`)
      );
      setBackfillProgress(`✓ ${saved} cours sauvegardés${failed.length ? ` (${failed.length} échecs)` : ""}`);
    } catch (e: any) {
      setBackfillProgress(`Erreur : ${e?.message}`);
    } finally {
      setBackfillLoading(false);
      setTimeout(() => setBackfillProgress(null), 4000);
    }
  };

  const recalcPRU = async () => {
    if (!currentPortfolioId || currentPortfolioId === "ALL") {
      toast.error("Sélectionnez un portefeuille spécifique pour recalculer les PRU.");
      return;
    }
    if (!(await confirmDialog({ description: "Recalculer les PRU, positions et liquidités depuis l'historique des transactions ?\n\nLes stop loss, cours manuels et secteurs seront préservés.", confirmLabel: "Recalculer" }))) return;

    setRecalcPRULoading(true);
    setRecalcPRUProgress("Recalcul depuis les transactions en base...");

    try {
      const state = await rebuildPortfolio(currentPortfolioId);
      setRecalcPRUProgress(`✅ Terminé — ${state.positions.length} position(s) en cours, ${state.closedPositions.length} position(s) clôturée(s) recalculées.`);
      await refreshData();
      setTimeout(() => setRecalcPRUProgress(null), 6000);
    } catch (err: any) {
      setRecalcPRUProgress("❌ Erreur : " + (err?.message ?? String(err)));
      setTimeout(() => setRecalcPRUProgress(null), 6000);
    } finally {
      setRecalcPRULoading(false);
    }
  };

  const [recalcPositionsLoading, setRecalcPositionsLoading] = useState(false);
  const [recalcPositionsProgress, setRecalcPositionsProgress] = useState<string | null>(null);

  const recalcAllPositions = async () => {
    const portfolioIds = currentPortfolioId === "ALL"
      ? portfolios.map(p => p.id)
      : currentPortfolioId ? [currentPortfolioId] : [];

    if (portfolioIds.length === 0) { toast.error("Aucun portefeuille sélectionné."); return; }

    const label = portfolioIds.length > 1 ? `${portfolioIds.length} portefeuilles` : "1 portefeuille";
    if (!(await confirmDialog({ description: `Recalculer les positions et liquidités depuis l'historique des transactions ?\n\n${label} — Les stop loss, cours manuels et secteurs seront préservés.`, confirmLabel: "Recalculer" }))) return;

    setRecalcPositionsLoading(true);
    let totalOpen = 0, totalClosed = 0;

    try {
      for (let i = 0; i < portfolioIds.length; i++) {
        const pid = portfolioIds[i];
        const portName = portfolios.find(p => p.id === pid)?.name || pid;
        setRecalcPositionsProgress(`${i + 1}/${portfolioIds.length} — ${portName}…`);

        const state = await rebuildPortfolio(pid);
        totalOpen += state.positions.length;
        totalClosed += state.closedPositions.length;
      }

      setRecalcPositionsProgress(`✅ Terminé — ${totalOpen} position(s) en cours, ${totalClosed} clôturée(s) recalculées.`);
      await refreshData();
      setTimeout(() => setRecalcPositionsProgress(null), 6000);
    } catch (err: any) {
      setRecalcPositionsProgress("❌ Erreur : " + (err?.message ?? String(err)));
      setTimeout(() => setRecalcPositionsProgress(null), 6000);
    } finally {
      setRecalcPositionsLoading(false);
    }
  };

  const handleRecalcCash = async () => {
    if (!currentPortfolioId || currentPortfolioId === "ALL") {
      toast.error("Sélectionnez un portefeuille spécifique pour recalculer les liquidités.");
      return;
    }
    setRecalcLoading(true);
    try {
      await recalcCashFromDB(currentPortfolioId);
      await refreshData();
      toast.success("Liquidités recalculées.");
    } catch {
      toast.error("Erreur lors du recalcul.");
    } finally {
      setRecalcLoading(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center space-y-4">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto"></div>
          <p className="text-muted-foreground">Chargement de vos données...</p>
        </div>
      </div>
    );
  }

  return (
    <PortfolioContext.Provider value={contextValue}>
      <div className="min-h-screen bg-background p-3 sm:p-6 md:p-8">
        <div className="max-w-7xl mx-auto space-y-4 md:space-y-6">
          <div className="flex items-center gap-3">
            <TrendingUp className="size-6 sm:size-8 text-primary shrink-0" />
            <h1 className="text-lg sm:text-2xl md:text-3xl leading-tight">Suivi de Portefeuille Boursier</h1>
            <span className="text-xs text-muted-foreground/50 self-end pb-0.5">v4.33</span>
          </div>

          <PortfolioSelector
            portfolios={portfolios}
            currentPortfolioId={currentPortfolioId}
            onCreatePortfolio={handleCreatePortfolio}
            onUpdatePortfolio={handleUpdatePortfolio}
            onDeletePortfolio={handleDeletePortfolio}
            onSelectPortfolio={setCurrentPortfolioId}
            onReorderPortfolios={handleReorderPortfolios}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
            <div className="flex flex-wrap gap-1 sm:gap-2">
              <Link to="/"><Button variant={location.pathname === "/" ? "default" : "ghost"} size="sm" className="gap-1 sm:gap-2 text-xs sm:text-sm"><LayoutDashboard className="h-3.5 w-3.5 sm:h-4 sm:w-4" /><span className="hidden xs:inline">Tableau de bord</span><span className="xs:hidden">Bord</span></Button></Link>
              <Link to="/transactions"><Button variant={location.pathname === "/transactions" ? "default" : "ghost"} size="sm" className="gap-1 sm:gap-2 text-xs sm:text-sm"><Receipt className="h-3.5 w-3.5 sm:h-4 sm:w-4" />Transactions</Button></Link>
              <Link to="/calculator"><Button variant={location.pathname === "/calculator" ? "default" : "ghost"} size="sm" className="gap-1 sm:gap-2 text-xs sm:text-sm"><Calculator className="h-3.5 w-3.5 sm:h-4 sm:w-4" /><span className="hidden sm:inline">Money Management</span><span className="sm:hidden">MM</span></Button></Link>
              <Link to="/trade-plan"><Button variant={location.pathname === "/trade-plan" ? "default" : "ghost"} size="sm" className="gap-1 sm:gap-2 text-xs sm:text-sm"><ClipboardList className="h-3.5 w-3.5 sm:h-4 sm:w-4" /><span className="hidden sm:inline">Plans de trade</span><span className="sm:hidden">Plans</span></Button></Link>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input ref={fileInputRef} type="file" accept="application/json" className="hidden" onChange={handleImport} />

              <NotificationCenter />

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" title="Actions"><MoreVertical className="h-4 w-4" /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuItem onClick={exportDatabase} className="gap-2"><Download className="h-4 w-4" />Exporter</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => fileInputRef.current?.click()} className="gap-2"><Upload className="h-4 w-4" />Importer un fichier…</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={onEnableAutoBackup} className="gap-2"><HardDrive className="h-4 w-4" />Activer sauvegarde automatique</DropdownMenuItem>
                  <DropdownMenuItem onClick={onDisableAutoBackup} className="gap-2"><PauseCircle className="h-4 w-4" />Désactiver sauvegarde automatique</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => refreshQuotes()}
                    disabled={quotesLoading || quoteSymbols.length === 0}
                    className="gap-2"
                  >
                    <RefreshCw className={`h-4 w-4 ${quotesLoading ? "animate-spin" : ""}`} />
                    {quotesLoading ? "Actualisation des cours…" : "Actualiser les cours"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={handleBackfillHistory}
                    disabled={backfillLoading || quoteSymbols.length === 0}
                    className="gap-2"
                  >
                    <History className={`h-4 w-4 ${backfillLoading ? "animate-spin" : ""}`} />
                    {backfillLoading ? `Historique… ${backfillProgress ?? ""}` : "Récupérer l'historique des cours"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={handleRecalcCash}
                    disabled={recalcLoading || !currentPortfolioId || currentPortfolioId === "ALL"}
                    className="gap-2"
                  >
                    <RefreshCw className={`h-4 w-4 ${recalcLoading ? "animate-spin" : ""}`} />
                    Recalculer les liquidités
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={backfillPortfolioToEurRates}
                    disabled={backfillLoading}
                    className="gap-2"
                  >
                    <Globe className={`h-4 w-4 ${backfillLoading ? "animate-spin" : ""}`} />
                    {backfillLoading ? "Mise à jour taux EUR…" : "Recalculer les taux vers l'euro"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={recalcAllPositions}
                    disabled={recalcPositionsLoading || portfolios.length === 0}
                    className="gap-2"
                  >
                    <RefreshCw className={`h-4 w-4 ${recalcPositionsLoading ? "animate-spin" : ""}`} />
                    {recalcPositionsLoading ? recalcPositionsProgress ?? "Recalcul…" : "Recalcul des positions"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={recalcPRU}
                    disabled={recalcPRULoading || !currentPortfolioId || currentPortfolioId === "ALL"}
                    className="gap-2"
                  >
                    <RefreshCw className={`h-4 w-4 ${recalcPRULoading ? "animate-spin" : ""}`} />
                    {recalcPRULoading ? "Recalcul PRU…" : "Recalculer les PRU"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setImportTxOpen(true)} className="gap-2"><Upload className="h-4 w-4" />Importer des transactions</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleResetDatabase} className="gap-2 text-destructive focus:text-destructive"><RotateCcw className="h-4 w-4" />Réinitialiser…</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => supabase.auth.signOut({ scope: "local" })} className="gap-2"><LogOut className="h-4 w-4" />Se déconnecter</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {autoBackupNeedsPermission && (
                <Button variant="outline" size="sm" onClick={onReauthorizeAutoBackup} className="gap-2"><HardDrive className="h-4 w-4" />Réactiver</Button>
              )}

              <button
                onClick={autoBackupEnabled ? onDisableAutoBackup : onEnableAutoBackup}
                className={["inline-flex items-center rounded-full px-2 py-1 text-xs font-medium cursor-pointer transition-opacity hover:opacity-70", autoBackupEnabled ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground"].join(" ")}
                title={autoBackupEnabled ? "Désactiver la sauvegarde automatique" : "Activer la sauvegarde automatique"}
              >
                Auto : {autoBackupEnabled ? "ON" : "OFF"}
              </button>
            </div>
          </div>

          {backfillProgress && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-muted text-sm text-muted-foreground">
              {backfillLoading && <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />}
              {backfillProgress}
            </div>
          )}
          {recalcPRUProgress && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-muted text-sm text-muted-foreground">
              {recalcPRULoading && <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />}
              {recalcPRUProgress}
            </div>
          )}
          {recalcPositionsProgress && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-muted text-sm text-muted-foreground">
              {recalcPositionsLoading && <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />}
              {recalcPositionsProgress}
            </div>
          )}

          {fxHistoryIncomplete && (
            <p className="mb-3 text-xs text-amber-600">
              Certains taux de change passés n'ont pas pu être chargés : les valeurs à ces dates utilisent le taux du jour. Recharge la page pour réessayer.
            </p>
          )}
          <Outlet />

          <ImportTransactions
            open={importTxOpen}
            onOpenChange={setImportTxOpen}
            onImportTransactions={handleImportTransactions}
          />

          <TransactionDialog
            open={dialogOpen && dialogInitialData?.type !== "dividende"}
            onOpenChange={setDialogOpen}
            onAddTransaction={handleAddTransaction}
            currentPortfolio={currentPortfolio}
            portfolios={portfolios}
            initialData={dialogInitialData}
          />

          <DividendDialog
            open={
              (dialogOpen && dialogInitialData?.type === "dividende") ||
              dividendDialogOpen
            }
            onOpenChange={v => { if (!v) { setDialogOpen(false); setDividendDialogOpen(false); } }}
            onAddTransaction={handleAddTransaction}
            currentPortfolio={currentPortfolio}
            portfolios={portfolios}
            initialData={dividendDialogOpen ? dividendDialogInitialData : dialogInitialData}
          />
        </div>
      </div>
    </PortfolioContext.Provider>
  );
}