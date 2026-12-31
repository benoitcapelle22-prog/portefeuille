import { useState } from "react";
import { ArrowLeftRight, Minus, MoreHorizontal, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { CURRENCIES, rateToInput } from "../utils/fx";
import { formatCurrency } from "../utils/format";

export type CashOperation =
  | { type: "deposit" | "withdrawal" | "fees" | "interests"; date: string; amount: number; currency: string }
  | { type: "exchange"; date: string; from: string; sold: number; to: string; bought: number };

const LABELS: Record<CashOperation["type"], string> = {
  deposit: "Déposer", withdrawal: "Retirer", fees: "Enregistrer frais", interests: "Enregistrer intérêts", exchange: "Enregistrer le change",
};

// Un solde est tenu en livres, jamais en pence
const CASH_CURRENCIES = CURRENCIES.filter(c => c !== "GBX");

function CurrencySelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id}><SelectValue /></SelectTrigger>
      <SelectContent>
        {CASH_CURRENCIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

export function CashDialog({ balances, portfolioCurrency, byCurrency, onSubmit }: {
  /** Soldes actuels. */
  balances: { currency: string; cash: number }[];
  portfolioCurrency: string;
  /** Le compte garde un solde par devise : choix de la devise et opération de change. */
  byCurrency: boolean;
  /** Renvoie faux si rien n'a été enregistré : la saisie reste alors affichée. */
  onSubmit: (operation: CashOperation) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [type, setType] = useState<CashOperation["type"]>("deposit");
  const [date, setDate] = useState(new Date().toISOString().split("T")[0]);
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(portfolioCurrency);
  const [bought, setBought] = useState("");
  const [to, setTo] = useState(portfolioCurrency === "USD" ? "EUR" : "USD");

  const handleOpenChange = (next: boolean) => {
    if (next) {
      // Le portefeuille a pu changer depuis la dernière ouverture
      setType("deposit");
      setCurrency(portfolioCurrency);
      setTo(portfolioCurrency === "USD" ? "EUR" : "USD");
      setAmount("");
      setBought("");
    }
    setOpen(next);
  };

  const value = parseFloat(amount) || 0;
  const received = parseFloat(bought) || 0;
  const balanceOf = (c: string) => balances.find(b => b.currency === c)?.cash ?? 0;
  const incoming = type === "deposit" || type === "interests";
  const after = balanceOf(currency) + (incoming ? value : -value);

  const submit = async () => {
    if (!date) { toast.error("Veuillez saisir une date"); return; }
    if (!(value > 0) || (type === "exchange" && !(received > 0))) { toast.error("Veuillez saisir un montant valide"); return; }
    if (type === "exchange" && currency === to) { toast.error("Choisissez deux devises différentes"); return; }
    // Tolérance d'un demi-centime : le solde affiché est arrondi
    if (!incoming && value > balanceOf(currency) + 0.005) { toast.error(`Solde ${currency} insuffisant`); return; }
    setSaving(true);
    try {
      const saved = await onSubmit(type === "exchange"
        ? { type, date, from: currency, sold: value, to, bought: received }
        : { type, date, amount: value, currency });
      if (saved) setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-6 w-6 p-0 ml-1" aria-label="Gérer les liquidités">
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Gérer les liquidités</DialogTitle>
          <DialogDescription>
            {byCurrency ? "Dépôt, retrait, frais, intérêts ou change entre deux devises" : "Effectuez un dépôt ou un retrait de liquidités"}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="cash-date">Date</Label>
            <Input id="cash-date" type="date" value={date} onChange={e => setDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cash-type">Type d'opération</Label>
            <Select value={type} onValueChange={(v: CashOperation["type"]) => setType(v)}>
              <SelectTrigger id="cash-type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="deposit"><div className="flex items-center gap-2"><Plus className="h-4 w-4 text-positive" />Dépôt</div></SelectItem>
                <SelectItem value="withdrawal"><div className="flex items-center gap-2"><Minus className="h-4 w-4 text-orange-600" />Retrait</div></SelectItem>
                <SelectItem value="fees"><div className="flex items-center gap-2"><Minus className="h-4 w-4 text-negative" />Frais</div></SelectItem>
                <SelectItem value="interests"><div className="flex items-center gap-2"><Plus className="h-4 w-4 text-teal-600" />Intérêts</div></SelectItem>
                {byCurrency && (
                  <SelectItem value="exchange"><div className="flex items-center gap-2"><ArrowLeftRight className="h-4 w-4 text-blue-600" />Change</div></SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className={`space-y-2 ${byCurrency ? "" : "col-span-2"}`}>
              <Label htmlFor="cash-amount">{type === "exchange" ? "Montant vendu" : `Montant (${currency})`}</Label>
              <Input id="cash-amount" type="number" step="0.01" min="0" placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} />
            </div>
            {byCurrency && (
              <div className="space-y-2">
                <Label htmlFor="cash-currency">Devise</Label>
                <CurrencySelect id="cash-currency" value={currency} onChange={setCurrency} />
              </div>
            )}
            {type === "exchange" && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="cash-bought">Montant reçu</Label>
                  <Input id="cash-bought" type="number" step="0.01" min="0" placeholder="0.00" value={bought} onChange={e => setBought(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="cash-to">Devise reçue</Label>
                  <CurrencySelect id="cash-to" value={to} onChange={setTo} />
                </div>
              </>
            )}
          </div>

          <div className="text-sm text-muted-foreground">
            {type === "exchange" && value > 0 && received > 0 && (
              <>Taux obtenu : <span className="font-medium">1 {currency} = {rateToInput(received / value)} {to}</span><br /></>
            )}
            Solde actuel : <span className="font-medium">{formatCurrency(balanceOf(currency), currency)}</span>
            <br />
            Après opération : <span className={`font-medium ${incoming ? "text-positive" : "text-negative"}`}>{formatCurrency(after, currency)}</span>
            {type === "exchange" && currency !== to && (
              <> et <span className="font-medium text-positive">{formatCurrency(balanceOf(to) + received, to)}</span></>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Annuler</Button>
          <Button onClick={submit} disabled={saving}>{LABELS[type]}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
