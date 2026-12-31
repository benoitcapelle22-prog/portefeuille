import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { COUNTRIES } from "../utils/fiscal";

/** Montant tapé → nombre ; null si rien n'est saisi (« je ne sais pas » n'est pas « 0 »). */
export function parseForeignTax(text: string): number | null {
  const value = Number(text.replace(",", "."));
  return text.trim() === "" || !Number.isFinite(value) || value < 0 ? null : value;
}

/** Pays du titre et, s'il n'est pas français, part de l'impôt retenue à l'étranger. Facultatif. */
export function DividendTaxFields({ country, guessed, foreignTax, tax, symbol, onCountry, onForeignTax }: {
  country: string;
  /** Pays proposé d'après la place boursière. */
  guessed: boolean;
  foreignTax: string;
  /** Impôt total saisi au-dessus. */
  tax: number;
  symbol: string;
  onCountry: (country: string) => void;
  onForeignTax: (text: string) => void;
}) {
  const foreign = country !== "" && country !== "FR";
  const amount = parseForeignTax(foreignTax);
  return (
    <div className="col-span-1 sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1">
        <Label htmlFor="div-country" className="text-xs">Pays de la société</Label>
        <select id="div-country" value={country} onChange={e => onCountry(e.target.value)}
          className="w-full h-8 border rounded-md px-2 text-sm bg-background text-foreground">
          <option value="">Non précisé</option>
          {Object.entries(COUNTRIES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
        {guessed && <p className="text-xs text-muted-foreground">Proposé d'après la place boursière, à vérifier.</p>}
      </div>
      {foreign && (
        <div className="space-y-1">
          <Label htmlFor="div-foreign-tax" className="text-xs">Dont retenu à l'étranger ({symbol})</Label>
          <Input id="div-foreign-tax" type="text" inputMode="decimal" placeholder="Non précisé" value={foreignTax}
            onChange={e => onForeignTax(e.target.value)} className="h-8 text-sm" />
          {amount !== null && amount > tax + 0.005
            ? <p className="text-xs text-amber-600">Plus élevé que l'impôt total saisi ({tax.toFixed(2)} {symbol}).</p>
            : amount === null && tax > 0 && (
              <button type="button" className="text-xs text-muted-foreground underline" onClick={() => onForeignTax(String(tax))}>
                Tout l'impôt est étranger
              </button>
            )}
        </div>
      )}
    </div>
  );
}
