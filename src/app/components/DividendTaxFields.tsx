import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { COUNTRIES, MAX_FOREIGN_SHARE, presumedForeignTax } from "../utils/fiscal";

/** Montant tapé → nombre ; null si rien n'est saisi (« je ne sais pas » n'est pas « 0 »). */
export function parseForeignTax(text: string): number | null {
  const value = Number(text.replace(",", "."));
  return text.trim() === "" || !Number.isFinite(value) || value < 0 ? null : value;
}

/** Texte du champ : ce qui est saisi, sinon (null) l'impôt total du dividende. */
export const foreignTaxText = (typed: string | null, tax: number) => typed ?? String(presumedForeignTax(tax) ?? "");

/** Pays du titre et, s'il n'est pas français, part de l'impôt retenue à l'étranger. Facultatif. */
export function DividendTaxFields({ country, guessed, foreignTax, tax, gross, symbol, onCountry, onForeignTax }: {
  country: string;
  /** Pays proposé d'après la place boursière. */
  guessed: boolean;
  /** Montant tapé ; null : pas modifié, l'impôt saisi est repris. */
  foreignTax: string | null;
  /** Impôt total saisi au-dessus. */
  tax: number;
  /** Dividende brut, dans la même devise que l'impôt. */
  gross: number;
  symbol: string;
  onCountry: (country: string) => void;
  onForeignTax: (text: string) => void;
}) {
  const foreign = country !== "" && country !== "FR";
  const text = foreignTaxText(foreignTax, tax);
  const amount = parseForeignTax(text);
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
          <Input id="div-foreign-tax" type="text" inputMode="decimal" placeholder="Non précisé" value={text}
            onChange={e => onForeignTax(e.target.value)} className="h-8 text-sm" />
          {amount !== null && amount > tax + 0.005
            ? <p className="text-xs text-amber-600">Plus élevé que l'impôt total saisi ({tax.toFixed(2)} {symbol}).</p>
            : amount !== null && gross > 0 && amount > gross * MAX_FOREIGN_SHARE
            ? <p className="text-xs text-amber-600">Plus de 35 % du brut : retire l'impôt français s'il est compris.</p>
            : foreignTax === null ? amount !== null && (
              <p className="text-xs text-muted-foreground">Repris du champ « Impôt ».</p>
            ) : amount !== tax && tax > 0 && (
              <button type="button" className="text-xs text-muted-foreground underline" onClick={() => onForeignTax(String(tax))}>
                Reprendre tout l'impôt
              </button>
            )}
        </div>
      )}
    </div>
  );
}
