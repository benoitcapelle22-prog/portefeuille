import { useState, useEffect } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { toast } from "sonner";
import { confirmDialog } from "./ConfirmDialogHost";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "./ui/dialog";
import { taxRegimeOf, type TaxRegime } from "../utils/fiscal";
import { Plus, Trash2, Settings, Edit, Wallet, GripVertical } from "lucide-react";

export interface PortfolioFees {
  defaultFeesPercent: number; // Pourcentage des frais
  defaultFeesMin: number; // Minimum des frais
  defaultTFF: number;
  /**
   * Date à partir de laquelle le compte garde un solde par devise (absente : tout est converti).
   * Rangée ici car cette colonne JSON accepte un nouveau réglage sans modifier la base.
   */
  cashByCurrencySince?: string;
  /** Type fiscal ; absent : déduit du nom du compte (voir `taxRegimeOf`). */
  taxRegime?: TaxRegime;
}

export interface Portfolio {
  id: string;
  name: string;
  code?: string; // Code du portefeuille (ex: PEA, CTO, etc.)
  category: "Trading" | "Crypto" | "LT";
  currency: "EUR" | "USD" | "DKK" | "SEK";
  fees: PortfolioFees;
  position?: number;
  cash?: number; // Liquidités disponibles
  maxRiskPercent?: number; // % risque maximum autorisé (Trading uniquement)
}

/** Type fiscal du compte, utilisé seulement par l'onglet « Fiscal France ». */
function TaxRegimeField({ id, form, onChange }: {
  id: string;
  form: { name: string; code: string; category: Portfolio["category"]; taxRegime: TaxRegime | "" };
  onChange: (regime: TaxRegime) => void;
}) {
  const guessed = taxRegimeOf({ ...form, fees: { defaultFeesPercent: 0, defaultFeesMin: 0, defaultTFF: 0 } });
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Type fiscal</Label>
      <Select value={form.taxRegime || guessed} onValueChange={(v: TaxRegime) => onChange(v)}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="cto">Compte-titres</SelectItem>
          <SelectItem value="pea">PEA</SelectItem>
          <SelectItem value="none">Non calculé (crypto, autre)</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

/** Active les soldes par devise d'un compte, à partir d'une date. */
function CashByCurrencyField({ id, since, onChange }: { id: string; since: string; onChange: (since: string) => void }) {
  return (
    <div className="space-y-2 rounded-md border p-3">
      <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">
        <input
          id={id}
          type="checkbox"
          checked={!!since}
          onChange={(e) => onChange(e.target.checked ? new Date().toISOString().split("T")[0] : "")}
        />
        Garder un solde par devise
      </label>
      <p className="text-xs text-muted-foreground">
        À cocher si le courtier garde des dollars ou d'autres devises sur ce compte. Achats, ventes et dividendes
        sont alors réglés dans la devise du titre.
      </p>
      {since && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-since`} className="text-xs">À partir du</Label>
          <Input
            id={`${id}-since`}
            type="date"
            value={since}
            onChange={(e) => { if (e.target.value) onChange(e.target.value); }}
            className="w-40"
          />
          <p className="text-xs text-muted-foreground">
            Avant cette date, tout reste converti. Si tu détenais déjà des devises, saisis un change à cette date
            dans « Liquidités ».
          </p>
        </div>
      )}
    </div>
  );
}

interface PortfolioSelectorProps {
  portfolios: Portfolio[];
  currentPortfolioId: string | null;
  onSelectPortfolio: (id: string) => void;
  onCreatePortfolio: (portfolio: Omit<Portfolio, "id">) => void;
  onUpdatePortfolio: (id: string, portfolio: Omit<Portfolio, "id">) => void;
  onDeletePortfolio: (id: string) => void;
  onReorderPortfolios?: (orderedIds: string[]) => void;
}

export function PortfolioSelector({
  portfolios,
  currentPortfolioId,
  onSelectPortfolio,
  onCreatePortfolio,
  onUpdatePortfolio,
  onDeletePortfolio,
  onReorderPortfolios,
}: PortfolioSelectorProps) {
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [isListDialogOpen, setIsListDialogOpen] = useState(false);
  const [editingPortfolioId, setEditingPortfolioId] = useState<string | null>(null);
  const [localPortfolios, setLocalPortfolios] = useState(portfolios);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);

  useEffect(() => { setLocalPortfolios(portfolios); }, [portfolios]);

  const handleDragStart = (idx: number) => setDragIdx(idx);
  const handleDragOver = (e: React.DragEvent, idx: number) => { e.preventDefault(); setOverIdx(idx); };
  const handleDrop = (idx: number) => {
    if (dragIdx === null || dragIdx === idx) { setDragIdx(null); setOverIdx(null); return; }
    const next = [...localPortfolios];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(idx, 0, moved);
    setLocalPortfolios(next);
    setDragIdx(null);
    setOverIdx(null);
    onReorderPortfolios?.(next.map(p => p.id));
  };
  const handleDragEnd = () => { setDragIdx(null); setOverIdx(null); };
  const [formData, setFormData] = useState({
    name: "",
    code: "",
    category: "Trading" as Portfolio["category"],
    currency: "EUR" as Portfolio["currency"],
    defaultFeesPercent: "0",
    defaultFeesMin: "0",
    defaultTFF: "0",
    maxRiskPercent: "1",
    cashByCurrencySince: "",
    taxRegime: "" as TaxRegime | "",
  });

  const currentPortfolio = portfolios?.find(p => p.id === currentPortfolioId);

  const resetForm = () => {
    setFormData({
      name: "",
      code: "",
      category: "Trading",
      currency: "EUR",
      defaultFeesPercent: "0",
      defaultFeesMin: "0",
      defaultTFF: "0",
      maxRiskPercent: "1",
      cashByCurrencySince: "",
      taxRegime: "",
    });
  };

  const loadCurrentPortfolio = () => {
    if (currentPortfolio) {
      setFormData({
        name: currentPortfolio.name,
        code: currentPortfolio.code || "",
        category: currentPortfolio.category,
        currency: currentPortfolio.currency,
        defaultFeesPercent: (currentPortfolio.fees.defaultFeesPercent ?? 0).toString(),
        defaultFeesMin: (currentPortfolio.fees.defaultFeesMin ?? 0).toString(),
        defaultTFF: (currentPortfolio.fees.defaultTFF ?? 0).toString(),
        maxRiskPercent: (currentPortfolio.maxRiskPercent ?? 1).toString(),
        cashByCurrencySince: currentPortfolio.fees.cashByCurrencySince ?? "",
        taxRegime: currentPortfolio.fees.taxRegime ?? "",
      });
    }
  };

  const loadPortfolioForEdit = (portfolioId: string) => {
    const portfolio = portfolios.find(p => p.id === portfolioId);
    if (portfolio) {
      setEditingPortfolioId(portfolioId);
      setFormData({
        name: portfolio.name,
        code: portfolio.code || "",
        category: portfolio.category,
        currency: portfolio.currency,
        defaultFeesPercent: (portfolio.fees.defaultFeesPercent ?? 0).toString(),
        defaultFeesMin: (portfolio.fees.defaultFeesMin ?? 0).toString(),
        defaultTFF: (portfolio.fees.defaultTFF ?? 0).toString(),
        maxRiskPercent: (portfolio.maxRiskPercent ?? 1).toString(),
        cashByCurrencySince: portfolio.fees.cashByCurrencySince ?? "",
        taxRegime: portfolio.fees.taxRegime ?? "",
      });
      setIsListDialogOpen(false);
      setIsEditDialogOpen(true);
    }
  };

  const handleDeletePortfolioFromList = async (portfolioId: string) => {
    if (portfolios.length <= 1) {
      toast.error("Vous devez conserver au moins un portefeuille");
      return;
    }

    if (await confirmDialog({
      description: "Êtes-vous sûr de vouloir supprimer ce portefeuille et toutes ses données ?",
      confirmLabel: "Supprimer",
      variant: "destructive",
    })) {
      onDeletePortfolio(portfolioId);
    }
  };

  const handleCreatePortfolio = () => {
    if (!formData.name.trim()) {
      toast.error("Veuillez saisir un nom pour le portefeuille");
      return;
    }

    onCreatePortfolio({
      name: formData.name.trim(),
      code: formData.code.trim(),
      category: formData.category,
      currency: formData.currency,
      fees: {
        defaultFeesPercent: parseFloat(formData.defaultFeesPercent) || 0,
        defaultFeesMin: parseFloat(formData.defaultFeesMin) || 0,
        defaultTFF: parseFloat(formData.defaultTFF) || 0,
        ...(formData.cashByCurrencySince ? { cashByCurrencySince: formData.cashByCurrencySince } : {}),
        ...(formData.taxRegime ? { taxRegime: formData.taxRegime } : {}),
      },
      maxRiskPercent: formData.category === "Trading" ? (parseFloat(formData.maxRiskPercent) || 1) : undefined,
    });
    resetForm();
    setIsCreateDialogOpen(false);
  };

  const handleUpdatePortfolio = () => {
    const portfolioIdToUpdate = editingPortfolioId || currentPortfolioId;
    if (!portfolioIdToUpdate || !formData.name.trim()) {
      toast.error("Veuillez saisir un nom pour le portefeuille");
      return;
    }

    onUpdatePortfolio(portfolioIdToUpdate, {
      name: formData.name.trim(),
      code: formData.code.trim(),
      category: formData.category,
      currency: formData.currency,
      fees: {
        defaultFeesPercent: parseFloat(formData.defaultFeesPercent) || 0,
        defaultFeesMin: parseFloat(formData.defaultFeesMin) || 0,
        defaultTFF: parseFloat(formData.defaultTFF) || 0,
        ...(formData.cashByCurrencySince ? { cashByCurrencySince: formData.cashByCurrencySince } : {}),
        ...(formData.taxRegime ? { taxRegime: formData.taxRegime } : {}),
      },
      maxRiskPercent: formData.category === "Trading" ? (parseFloat(formData.maxRiskPercent) || 1) : undefined,
    });
    setIsEditDialogOpen(false);
    setEditingPortfolioId(null);
  };

  const handleDeletePortfolio = async () => {
    if (portfolios.length <= 1) {
      toast.error("Vous devez conserver au moins un portefeuille");
      return;
    }

    if (!currentPortfolioId) return;

    if (await confirmDialog({
      description: "Êtes-vous sûr de vouloir supprimer ce portefeuille et toutes ses données ?",
      confirmLabel: "Supprimer",
      variant: "destructive",
    })) {
      onDeletePortfolio(currentPortfolioId);
    }
  };

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <div className="flex-1 min-w-0 w-full sm:w-auto">
        <Label htmlFor="portfolio-select" className="sr-only">
          Sélectionner un portefeuille
        </Label>
        <Select
          value={currentPortfolioId || undefined}
          onValueChange={onSelectPortfolio}
        >
          <SelectTrigger id="portfolio-select" className="w-full">
            <SelectValue placeholder="Sélectionner un portefeuille" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">
              📊 Tous les portefeuilles (Vue consolidée)
            </SelectItem>
            {portfolios.map((portfolio) => (
              <SelectItem key={portfolio.id} value={portfolio.id}>
                {portfolio.code ? `[${portfolio.code}] ` : ''}{portfolio.name} ({portfolio.category} - {portfolio.currency})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Bouton Créer */}
      <Dialog open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen}>
        <DialogTrigger asChild>
          <Button variant="outline" size="icon" onClick={resetForm}>
            <Plus className="size-4" />
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Créer un nouveau portefeuille</DialogTitle>
            <DialogDescription>
              Configurez votre nouveau portefeuille avec ses paramètres spécifiques.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="create-portfolio-name">Nom du portefeuille</Label>
              <Input
                id="create-portfolio-name"
                placeholder="Ex: PEA, Compte-titres, Crypto..."
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="create-portfolio-code">Code du portefeuille</Label>
              <Input
                id="create-portfolio-code"
                placeholder="Ex: PEA, CTO, etc..."
                value={formData.code}
                onChange={(e) => setFormData({ ...formData, code: e.target.value })}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="create-category">Catégorie</Label>
                <Select
                  value={formData.category}
                  onValueChange={(value: "Trading" | "Crypto" | "LT") =>
                    setFormData({ ...formData, category: value })
                  }
                >
                  <SelectTrigger id="create-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Trading">Trading</SelectItem>
                    <SelectItem value="Crypto">Crypto</SelectItem>
                    <SelectItem value="LT">Long Terme</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="create-currency">Devise</Label>
                <Select
                  value={formData.currency}
                  onValueChange={(value: "EUR" | "USD" | "DKK" | "SEK") =>
                    setFormData({ ...formData, currency: value })
                  }
                >
                  <SelectTrigger id="create-currency">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="EUR">EUR (€)</SelectItem>
                    <SelectItem value="USD">USD ($)</SelectItem>
                    <SelectItem value="DKK">DKK (kr)</SelectItem>
                    <SelectItem value="SEK">SEK (kr)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-3">
              <Label>Frais par défaut</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="create-fees" className="text-sm text-muted-foreground">
                    Frais (%)
                  </Label>
                  <Input
                    id="create-fees"
                    type="number"
                    step="0.01"
                    placeholder="0.00"
                    value={formData.defaultFeesPercent}
                    onChange={(e) => setFormData({ ...formData, defaultFeesPercent: e.target.value })}
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="create-fees-min" className="text-sm text-muted-foreground">
                    Minimum (€)
                  </Label>
                  <Input
                    id="create-fees-min"
                    type="number"
                    step="0.01"
                    placeholder="0.00"
                    value={formData.defaultFeesMin}
                    onChange={(e) => setFormData({ ...formData, defaultFeesMin: e.target.value })}
                  />
                </div>

                {formData.currency === "EUR" && (
                  <div className="space-y-2">
                    <Label htmlFor="create-tff" className="text-sm text-muted-foreground">
                      TFF (%)
                    </Label>
                    <Input
                      id="create-tff"
                      type="number"
                      step="0.01"
                      placeholder="0.00"
                      value={formData.defaultTFF}
                      onChange={(e) => setFormData({ ...formData, defaultTFF: e.target.value })}
                    />
                  </div>
                )}
              </div>
            </div>

            <TaxRegimeField id="create-tax-regime" form={formData} onChange={(taxRegime) => setFormData({ ...formData, taxRegime })} />

            <CashByCurrencyField
              id="create-cash-by-currency"
              since={formData.cashByCurrencySince}
              onChange={(cashByCurrencySince) => setFormData({ ...formData, cashByCurrencySince })}
            />

            {formData.category === "Trading" && (
              <div className="space-y-2">
                <Label htmlFor="create-max-risk">% Risque maximum autorisé</Label>
                <div className="relative">
                  <Input
                    id="create-max-risk"
                    type="number"
                    step="0.1"
                    min="0"
                    max="100"
                    placeholder="1.00"
                    value={formData.maxRiskPercent}
                    onChange={(e) => setFormData({ ...formData, maxRiskPercent: e.target.value })}
                    className="pr-8"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">%</span>
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsCreateDialogOpen(false)}>
              Annuler
            </Button>
            <Button onClick={handleCreatePortfolio}>Créer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bouton Paramètres */}
      {currentPortfolioId && (
        <>
          {/* Dialog de liste de tous les portefeuilles */}
          <Dialog open={isListDialogOpen} onOpenChange={setIsListDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" size="icon">
                <Wallet className="size-4" />
              </Button>
            </DialogTrigger>
            <DialogContent className="w-[95vw] max-w-[1400px] max-h-[85vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Liste des portefeuilles</DialogTitle>
                <DialogDescription>
                  Consultez tous vos portefeuilles et leurs caractéristiques.
                </DialogDescription>
              </DialogHeader>
              <div className="py-4">
                <div className="rounded-md border overflow-x-auto">
                  <table className="w-full min-w-[800px]">
                    <thead>
                      <tr className="border-b bg-muted/50">
                        <th className="w-8"></th>
                        <th className="px-3 py-2 text-left text-sm font-medium whitespace-nowrap">Nom</th>
                        <th className="px-3 py-2 text-left text-sm font-medium whitespace-nowrap">Code</th>
                        <th className="px-3 py-2 text-left text-sm font-medium whitespace-nowrap">Catégorie</th>
                        <th className="px-3 py-2 text-left text-sm font-medium whitespace-nowrap">Devise</th>
                        <th className="px-3 py-2 text-left text-sm font-medium whitespace-nowrap">Frais</th>
                        <th className="px-3 py-2 text-left text-sm font-medium whitespace-nowrap">TFF (%)</th>
                        <th className="px-3 py-2 text-center text-sm font-medium whitespace-nowrap w-32">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {localPortfolios.map((portfolio, i) => (
                        <tr
                          key={portfolio.id}
                          draggable
                          onDragStart={() => handleDragStart(i)}
                          onDragOver={(e) => handleDragOver(e, i)}
                          onDrop={() => handleDrop(i)}
                          onDragEnd={handleDragEnd}
                          className={`border-b last:border-0 transition-colors ${
                            dragIdx === i ? "opacity-40" : overIdx === i && dragIdx !== i ? "border-t-2 border-primary bg-primary/5" : "hover:bg-muted/30"
                          }`}
                        >
                          <td className="pl-2 py-2 cursor-grab text-muted-foreground">
                            <GripVertical className="size-4" />
                          </td>
                          <td className="px-3 py-2 text-sm whitespace-nowrap">{portfolio.name}</td>
                          <td className="px-3 py-2 text-sm whitespace-nowrap">{portfolio.code || '-'}</td>
                          <td className="px-3 py-2 text-sm whitespace-nowrap">
                            <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium bg-primary/10 text-primary">
                              {portfolio.category === 'LT' ? 'Long Terme' : portfolio.category}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-sm whitespace-nowrap">{portfolio.currency}</td>
                          <td className="px-3 py-2 text-sm whitespace-nowrap">
                            {portfolio.fees.defaultFeesPercent != null ? portfolio.fees.defaultFeesPercent.toFixed(2) : '0.00'} %
                          </td>
                          <td className="px-3 py-2 text-sm whitespace-nowrap">
                            {portfolio.currency === 'EUR' ? (portfolio.fees.defaultTFF != null ? portfolio.fees.defaultTFF.toFixed(2) : '0.00') : '-'}
                          </td>
                          <td className="px-3 py-2 w-32">
                            <div className="flex items-center justify-center gap-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => loadPortfolioForEdit(portfolio.id)}
                                title="Modifier"
                              >
                                <Edit className="size-4" />
                              </Button>
                              {portfolios.length > 1 && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleDeletePortfolioFromList(portfolio.id)}
                                  title="Supprimer"
                                >
                                  <Trash2 className="size-4 text-destructive" />
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          {/* Dialog d'édition d'un portefeuille */}
          <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle>Paramètres du portefeuille</DialogTitle>
                <DialogDescription>
                  Modifiez les paramètres de votre portefeuille.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="edit-portfolio-name">Nom du portefeuille</Label>
                  <Input
                    id="edit-portfolio-name"
                    placeholder="Ex: PEA, Compte-titres, Crypto..."
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="edit-portfolio-code">Code du portefeuille</Label>
                  <Input
                    id="edit-portfolio-code"
                    placeholder="Ex: PEA, CTO, etc..."
                    value={formData.code}
                    onChange={(e) => setFormData({ ...formData, code: e.target.value })}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="edit-category">Catégorie</Label>
                    <Select
                      value={formData.category}
                      onValueChange={(value: "Trading" | "Crypto" | "LT") =>
                        setFormData({ ...formData, category: value })
                      }
                    >
                      <SelectTrigger id="edit-category">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Trading">Trading</SelectItem>
                        <SelectItem value="Crypto">Crypto</SelectItem>
                        <SelectItem value="LT">Long Terme</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="edit-currency">Devise</Label>
                    <Select
                      value={formData.currency}
                      onValueChange={(value: "EUR" | "USD" | "DKK" | "SEK") =>
                        setFormData({ ...formData, currency: value })
                      }
                    >
                      <SelectTrigger id="edit-currency">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="EUR">EUR (€)</SelectItem>
                        <SelectItem value="USD">USD ($)</SelectItem>
                        <SelectItem value="DKK">DKK (kr)</SelectItem>
                        <SelectItem value="SEK">SEK (kr)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-3">
                  <Label>Frais par défaut</Label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="edit-fees" className="text-sm text-muted-foreground">
                        Frais (%)
                      </Label>
                      <Input
                        id="edit-fees"
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={formData.defaultFeesPercent}
                        onChange={(e) => setFormData({ ...formData, defaultFeesPercent: e.target.value })}
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="edit-fees-min" className="text-sm text-muted-foreground">Minimum ($)</Label>
                      <Input
                        id="edit-fees-min"
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={formData.defaultFeesMin}
                        onChange={(e) => setFormData({ ...formData, defaultFeesMin: e.target.value })}
                      />
                    </div>

                    {formData.currency === "EUR" && (
                      <div className="space-y-2">
                        <Label htmlFor="edit-tff" className="text-sm text-muted-foreground">
                          TFF (%)
                        </Label>
                        <Input
                          id="edit-tff"
                          type="number"
                          step="0.01"
                          placeholder="0.00"
                          value={formData.defaultTFF}
                          onChange={(e) => setFormData({ ...formData, defaultTFF: e.target.value })}
                        />
                      </div>
                    )}
                  </div>
                </div>

                <TaxRegimeField id="edit-tax-regime" form={formData} onChange={(taxRegime) => setFormData({ ...formData, taxRegime })} />

                <CashByCurrencyField
                  id="edit-cash-by-currency"
                  since={formData.cashByCurrencySince}
                  onChange={(cashByCurrencySince) => setFormData({ ...formData, cashByCurrencySince })}
                />

                {formData.category === "Trading" && (
                  <div className="space-y-2">
                    <Label htmlFor="edit-max-risk">% Risque maximum autorisé</Label>
                    <div className="relative">
                      <Input
                        id="edit-max-risk"
                        type="number"
                        step="0.1"
                        min="0"
                        max="100"
                        placeholder="1.00"
                        value={formData.maxRiskPercent}
                        onChange={(e) => setFormData({ ...formData, maxRiskPercent: e.target.value })}
                        className="pr-8"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">%</span>
                    </div>
                  </div>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setIsEditDialogOpen(false)}>
                  Annuler
                </Button>
                <Button onClick={handleUpdatePortfolio}>Enregistrer</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}

      {/* Bouton Supprimer */}
      {portfolios.length > 1 && currentPortfolioId && (
        <Button
          variant="outline"
          size="icon"
          onClick={handleDeletePortfolio}
          title="Supprimer ce portefeuille"
        >
          <Trash2 className="size-4 text-destructive" />
        </Button>
      )}
    </div>
  );
}