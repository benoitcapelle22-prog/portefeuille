import { useState, useEffect, useRef, createContext, useContext, useCallback, useMemo } from "react";
import { Outlet, Link, useLocation } from "react-router";
import { PortfolioSelector, Portfolio } from "./PortfolioSelector";
import { Transaction } from "./TransactionForm";
import { Position } from "./CurrentPositions";
import { ClosedPosition } from "./ClosedPositions";
import { TransactionDialog } from "./TransactionDialog";
import { DividendDialog } from "./DividendDialog";
import { ImportTransactions } from "./ImportTransactions";
import { TrendingUp, LayoutDashboard, Receipt, Calculator, Download, Upload, HardDrive, PauseCircle, RotateCcw, MoreVertical, RefreshCw, Globe, History, ClipboardList } from "lucide-react";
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
  deleteTransactionsByPortfolio,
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
import { useQuotes } from "../hooks/useQuotes";
import { backfillHistoricalPrices } from "../../services/pricesHistory";
import {
  buildPortfolioState,
  compareTransactions,
  computeCash,
  normalizeCode,
  portfolioToEur,
  totalCash,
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
  handleCreatePortfolio: (portfolio: Omit<Portfolio, "id">) => Promise<void>;
  handleUpdatePortfolio: (id: string, portfolio: Omit<Portfolio, "id">) => Promise<void>;
  handleDeletePortfolio: (id: string) => Promise<void>;
  setCurrentPortfolioId: (id: string) => Promise<void>;
  handleAddTransaction: (transaction: Omit<Transaction, "id">, portfolioId?: string) => Promise<void>;
  handleImportTransactions: (transactions: Omit<Transaction, "id">[]) => Promise<void>;
  handleDeleteTransaction: (id: string) => Promise<void>;
  handleEditTransaction: (updated: Transaction) => Promise<void>;
  findTransaction: (id: string) => Transaction | undefined;
  handlePositionAction: (action: 'achat' | 'vente' | 'dividende', position: Position, portfolioId?: string) => void;
  handleUpdateCash: (amount: number, type: "deposit" | "withdrawal" | "fees" | "interests", date: string) => Promise<void>;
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
  // HELPER : parse date DD/MM/YYYY ou YYYY-MM-DD
  // ============================================================

  const parseDate = (d: string): number => {
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(d)) {
      const [day, month, year] = d.split('/');
      return new Date(`${year}-${month}-${day}`).getTime();
    }
    return new Date(d).getTime();
  };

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
        data[pid] = { transactions, positions, closedPositions };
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

  const { currentCash, cashAt } = useMemo(() => {
    const shown = currentPortfolioId === "ALL" ? portfolios : portfolios.filter(p => p.id === currentPortfolioId);
    const currency = currentPortfolioId === "ALL" ? "EUR" : shown[0]?.currency || "EUR";
    const sum = (cashOf: (p: Portfolio) => number) =>
      totalCash(shown.map(p => ({ currency: p.currency, cash: cashOf(p) })), currency, getConversionRate);
    return {
      currentCash: sum(p => p.cash || 0),
      cashAt: (date: string) => sum(p => computeCash(portfolioData[p.id]?.transactions ?? [], date)),
    };
  }, [currentPortfolioId, portfolioData, portfolios, getConversionRate]);

  const quoteSymbols = useMemo(
    () => Array.from(new Set(currentData.positions.map(p => (p.code || '').trim().toUpperCase()).filter(Boolean))),
    [currentData.positions]
  );
  const { quotesBySymbol, loading: quotesLoading, refresh: refreshQuotes } = useQuotes(quoteSymbols);

  const currentPortfolio = portfolios.find(p => p.id === currentPortfolioId);

  // ============================================================
  // TRANSACTIONS
  // ============================================================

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
    const eurRate: number = portCurrency === "EUR" ? 1 : 1 / getConversionRate(portCurrency);
    const newTx: DBTransaction = {
      ...transaction,
      id: crypto.randomUUID(),
      portfolioId: targetId,
      portfolioToEurRate: eurRate,
    };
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

  const handleImportTransactions = async (transactions: Omit<Transaction, "id">[]): Promise<void> => {
    const targetPortfolioId = currentPortfolioId;
    if (!targetPortfolioId || targetPortfolioId === "ALL") {
      toast.error("Veuillez sélectionner un portefeuille spécifique avant d'importer.");
      return;
    }

    const [existingTxs, existingPos, existingClosed] = await Promise.all([
      getTransactions(targetPortfolioId),
      getPositions(targetPortfolioId),
      getClosedPositions(targetPortfolioId),
    ]);

    const allTx: DBTransaction[] = [...existingTxs];
    const positions: DBPosition[] = [...existingPos];
    const closedPositions: DBClosedPosition[] = [...existingClosed];

    const sortedTransactions = [...transactions].sort((a, b) => {
      const dateDiff = parseDate(a.date) - parseDate(b.date);
      if (dateDiff !== 0) return dateDiff;
      if (a.type === "achat" && b.type === "vente") return -1;
      if (a.type === "vente" && b.type === "achat") return 1;
      return 0;
    });

    for (const tx of sortedTransactions) {
      const newTx: DBTransaction = { ...tx, id: crypto.randomUUID(), portfolioId: targetPortfolioId };
      allTx.push(newTx);
      const txCode = (tx.code || "").trim().toUpperCase();
      const convertedUnitPrice = tx.unitPrice * (tx.conversionRate || 1);

      if (tx.type === "achat") {
        const idx = positions.findIndex(p => (p.code || "").trim().toUpperCase() === txCode);
        const totalCost = tx.quantity * convertedUnitPrice + (tx.fees || 0) + (tx.tff || 0);
        if (idx >= 0) {
          const pos = positions[idx];
          const newTotalCost = pos.totalCost + totalCost;
          const newQuantity = pos.quantity + tx.quantity;
          positions[idx] = { ...pos, quantity: newQuantity, totalCost: newTotalCost, pru: newTotalCost / newQuantity, currency: tx.currency };
        } else {
          positions.push({ id: crypto.randomUUID(), portfolioId: targetPortfolioId, code: tx.code, name: tx.name, quantity: tx.quantity, totalCost, pru: totalCost / tx.quantity, currency: tx.currency, sector: tx.sector });
        }
      } else if (tx.type === "vente") {
        const idx = positions.findIndex(p => (p.code || "").trim().toUpperCase() === txCode);
        if (idx < 0) { console.warn(`Import: vente ignorée, aucune position pour ${txCode}`); continue; }
        const pos = positions[idx];
        if (pos.quantity < tx.quantity) { console.warn(`Import: quantité insuffisante pour ${txCode}`); continue; }
        const totalSale = tx.quantity * convertedUnitPrice - (tx.fees || 0) - (tx.tff || 0);
        const totalPurchase = tx.quantity * pos.pru;
        const gainLoss = totalSale - totalPurchase;
        const purchaseTx = allTx.filter(t => (t.code || "").trim().toUpperCase() === txCode && t.type === "achat").sort((a, b) => parseDate(a.date) - parseDate(b.date))[0];
        closedPositions.push({ id: crypto.randomUUID(), portfolioId: targetPortfolioId, code: tx.code, name: tx.name, purchaseDate: purchaseTx?.date || tx.date, saleDate: tx.date, quantity: tx.quantity, pru: pos.pru, totalPurchase, totalSale, averageSalePrice: totalSale / tx.quantity, gainLoss, gainLossPercent: (gainLoss / totalPurchase) * 100, dividends: 0, sector: pos.sector });
        const newQuantity = pos.quantity - tx.quantity;
        if (newQuantity === 0) positions.splice(idx, 1);
        else positions[idx] = { ...pos, quantity: newQuantity, totalCost: pos.totalCost - totalPurchase };
      }
    }

    // Recalcul du cash depuis toutes les transactions (existantes + importées)

    await deleteTransactionsByPortfolio(targetPortfolioId);
    await deletePositionsByPortfolio(targetPortfolioId);
    await deleteClosedPositionsByPortfolio(targetPortfolioId);
    await bulkAddTransactions(allTx);
    await bulkUpsertPositions(positions);
    await bulkAddClosedPositions(closedPositions);
    await dbUpdatePortfolio(targetPortfolioId, { cash: newCash });
    await refreshData();
  };

  // ============================================================
  // DELETE TRANSACTION (recalcul complet positions + cash)
  // ============================================================

  const handleDeleteTransaction = async (id: string) => {
    if (!(await confirmDialog({ description: "Supprimer cette transaction ?", confirmLabel: "Supprimer", variant: "destructive" }))) return;
    if (!currentPortfolioId || currentPortfolioId === "ALL") return;

    await dbDeleteTransaction(id);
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
    if (portfolioChanged) {
      patch.portfolio_id = effectivePortfolioId;
      // Le taux vers l'EUR dépend de la devise du portefeuille : à défaut, « Backfill taux EUR » le retrouvera.
      const currencyOf = (id: string) => portfolios.find(p => p.id === id)?.currency || "EUR";
      const target = currencyOf(effectivePortfolioId);
      if (target !== currencyOf(originalPortfolioId)) patch.portfolio_to_eur_rate = target === "EUR" ? 1 : null;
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

  const handleUpdateCash = async (amount: number, type: "deposit" | "withdrawal" | "fees" | "interests", date: string) => {
    if (!currentPortfolioId || !currentPortfolio) return;
    const portCurrencyCash = currentPortfolio.currency || "EUR";
    const eurRateCash: number = portCurrencyCash === "EUR" ? 1 : 1 / getConversionRate(portCurrencyCash);
    const TX_NAMES = { deposit: "Dépôt de liquidités", withdrawal: "Retrait de liquidités", fees: "Frais", interests: "Intérêts" };
    const TX_TYPES = { deposit: "depot", withdrawal: "retrait", fees: "frais", interests: "interets" } as const;
    const newTransaction: DBTransaction = {
      id: crypto.randomUUID(),
      portfolioId: currentPortfolioId,
      date,
      code: "CASH",
      name: TX_NAMES[type],
      type: TX_TYPES[type],
      quantity: 1,
      unitPrice: amount,
      fees: 0,
      tff: 0,
      currency: currentPortfolio.currency,
      conversionRate: 1,
      portfolioToEurRate: eurRateCash,
    };
    await dbAddTransaction(newTransaction);
    await recalcCashFromDB(currentPortfolioId);
    await refreshData();
  };

  const handleUpdateStopLoss = async (code: string, stopLoss: number | undefined) => {
    if (!currentPortfolioId) return;
    const portfolioIds = currentPortfolioId === "ALL" ? portfolios.map(p => p.id) : [currentPortfolioId];
    const errors: string[] = [];
    for (const pid of portfolioIds) {
      const pos = portfolioData[pid]?.positions.find(p => p.code === code);
      if (pos) {
        try {
          await updatePositionStopLoss(pid, code, stopLoss);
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
    handleCreatePortfolio,
    handleUpdatePortfolio,
    handleDeletePortfolio,
    handleEditTransaction,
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

  const backfillPortfolioToEurRates = async () => {
    setBackfillLoading(true);
    setBackfillProgress("Chargement des transactions...");

    const normalizeDate = (d: string): string => {
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(d)) {
        const [day, month, year] = d.split('/');
        return `${year}-${month}-${day}`;
      }
      return d.split('T')[0];
    };

    try {
      // Récupérer toutes les transactions sans taux EUR
      const { data: rows, error } = await supabase
        .from('transactions')
        .select('id, portfolio_id, date')
        .is('portfolio_to_eur_rate', null);
      if (error) throw error;
      if (!rows || rows.length === 0) {
        setBackfillProgress("✅ Toutes les transactions ont déjà un taux EUR.");
        setTimeout(() => setBackfillProgress(null), 4000);
        setBackfillLoading(false);
        return;
      }

      const portfolioCurrencyMap: Record<string, string> = {};
      portfolios.forEach(p => { portfolioCurrencyMap[p.id] = p.currency || "EUR"; });

      const eurRows = rows.filter(r => (portfolioCurrencyMap[r.portfolio_id] || "EUR") === "EUR");
      const nonEurRows = rows.filter(r => (portfolioCurrencyMap[r.portfolio_id] || "EUR") !== "EUR");

      setBackfillProgress(`${rows.length} transaction(s) à traiter (${nonEurRows.length} en devise étrangère)...`);

      // ── Récupération des taux historiques (Frankfurter / BCE) ────
      const uniquePairs = new Set<string>();
      nonEurRows.forEach(r => {
        const cur = portfolioCurrencyMap[r.portfolio_id] || "EUR";
        uniquePairs.add(`${normalizeDate(r.date)}|${cur}`);
      });

      const rateCache: Record<string, number> = {};
      const pairs = Array.from(uniquePairs);
      let fetched = 0;
      for (const pair of pairs) {
        const [date, currency] = pair.split('|');
        setBackfillProgress(`Taux historiques : ${++fetched}/${pairs.length} (${currency} du ${date})`);
        try {
          const apiCurrency = currency === "GBX" ? "GBP" : currency;
          const resp = await fetch(`https://api.frankfurter.app/${date}?from=EUR&to=${apiCurrency}`);
          if (resp.ok) {
            const data = await resp.json();
            const eurToApi: number = data.rates?.[apiCurrency];
            if (eurToApi && eurToApi > 0) {
              let toEur = 1 / eurToApi;
              if (currency === "GBX") toEur = toEur / 100; // 1 GBX = 1/100 GBP
              rateCache[pair] = toEur;
            }
          }
        } catch { /* on garde null pour cette paire */ }
        await new Promise(res => setTimeout(res, 80)); // éviter le rate-limiting
      }

      // ── Mise à jour en base ──────────────────────────────────────
      setBackfillProgress("Mise à jour en base de données...");
      const BATCH = 100;

      // Portefeuilles EUR : rate = 1
      const eurIds = eurRows.map(r => r.id);
      for (let i = 0; i < eurIds.length; i += BATCH) {
        await supabase.from('transactions')
          .update({ portfolio_to_eur_rate: 1 })
          .in('id', eurIds.slice(i, i + BATCH));
      }

      // Portefeuilles non-EUR : regrouper par taux pour minimiser les requêtes
      const rateToIds: Record<string, string[]> = {};
      for (const row of nonEurRows) {
        const cur = portfolioCurrencyMap[row.portfolio_id] || "EUR";
        const key = `${normalizeDate(row.date)}|${cur}`;
        const toEur = rateCache[key];
        if (toEur !== undefined) {
          const rateKey = String(toEur);
          if (!rateToIds[rateKey]) rateToIds[rateKey] = [];
          rateToIds[rateKey].push(row.id);
        }
      }
      for (const [rateStr, ids] of Object.entries(rateToIds)) {
        const rate = parseFloat(rateStr);
        for (let i = 0; i < ids.length; i += BATCH) {
          await supabase.from('transactions')
            .update({ portfolio_to_eur_rate: rate })
            .in('id', ids.slice(i, i + BATCH));
        }
      }

      const missing = nonEurRows.length - Object.values(rateToIds).flat().length;
      const msg = missing > 0
        ? `✅ Terminé. ${missing} transaction(s) sans taux disponible (devise non supportée ou date trop ancienne).`
        : "✅ Terminé. Tous les taux ont été mis à jour.";
      setBackfillProgress(msg);
      await refreshData();
      setTimeout(() => setBackfillProgress(null), 6000);
    } catch (err: any) {
      setBackfillProgress("❌ Erreur : " + (err?.message ?? String(err)));
      setTimeout(() => setBackfillProgress(null), 6000);
    } finally {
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
            <span className="text-xs text-muted-foreground/50 self-end pb-0.5">v4.25</span>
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
                    {backfillLoading ? "Mise à jour taux EUR…" : "Backfill taux EUR historiques"}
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