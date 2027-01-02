/**
 * E-mail d'alertes quotidien, appelé par Vercel Cron après la clôture (voir vercel.json).
 * Les règles sont dans src/app/utils/alerts.ts ; ce fichier lit les données, envoie et mémorise.
 * N'écrit qu'une ligne en base : `settings`, clé `emailAlertsState`.
 */
import {
  buildAlertReport, normalizeSymbol, renderEmail,
  type AlertState, type DayQuote, type KeyDate,
} from "../src/app/utils/alerts.js";

type VercelRequest = { headers: Record<string, string | string[] | undefined> };
type VercelResponse = { status(c: number): VercelResponse; json(b: unknown): void };

const STATE_KEY = "emailAlertsState";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

/** Essaie deux fois : un échec isolé de Yahoo est fréquent. */
async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, ...headers }, signal: AbortSignal.timeout(7000) });
      if (attempt === 2 || (res.status !== 429 && res.status < 500)) return res;
    } catch (e) {
      if (attempt === 2) throw e;
    }
    await new Promise(r => setTimeout(r, 500));
  }
}

/** Applique `fn` à tous les éléments, quelques-uns à la fois pour ne pas saturer Yahoo. */
async function mapLimited<T, R>(items: T[], fn: (item: T) => Promise<R>, limit = 6): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }));
  return results;
}

async function fetchQuote(symbol: string): Promise<DayQuote | undefined> {
  try {
    const res = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`);
    if (!res.ok) return undefined;
    const meta = (await res.json())?.chart?.result?.[0]?.meta;
    const price = meta?.regularMarketPrice;
    if (!(price > 0)) return undefined;
    return {
      price,
      low: Math.min(price, meta.regularMarketDayLow > 0 ? meta.regularMarketDayLow : price),
      high: Math.max(price, meta.regularMarketDayHigh ?? price),
      currency: meta.currency ?? null,
    };
  } catch {
    return undefined;
  }
}

/** Dates de résultats et de dividendes. Yahoo exige pour elles un cookie et un jeton (« crumb »). */
async function fetchKeyDates(symbols: string[]): Promise<{ keyDates: KeyDate[]; failed: boolean }> {
  if (symbols.length === 0) return { keyDates: [], failed: false };
  try {
    const cookie = (await get("https://fc.yahoo.com")).headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    const res = await get("https://query1.finance.yahoo.com/v1/test/getcrumb", { Cookie: cookie });
    const crumb = (await res.text()).trim();
    if (!res.ok || !crumb) throw new Error(`crumb ${res.status}`);

    let failed = false;
    const keyDates = await mapLimited(symbols, async (code): Promise<KeyDate[]> => {
      try {
        const r = await get(
          `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(code)}?modules=calendarEvents&crumb=${encodeURIComponent(crumb)}`,
          { Cookie: cookie });
        if (r.status === 404) return []; // fonds et trackers : pas de calendrier
        if (!r.ok) throw new Error(`calendarEvents ${r.status}`);
        const events = (await r.json())?.quoteSummary?.result?.[0]?.calendarEvents;
        const found: KeyDate[] = [];
        // Deux dates de résultats forment une fourchette : on retient la première
        const earnings = events?.earnings?.earningsDate ?? [];
        if (earnings[0]?.fmt) {
          found.push({
            code, kind: "resultats", date: earnings[0].fmt,
            estimated: events.earnings.isEarningsDateEstimate === true || earnings.length > 1,
          });
        }
        if (events?.exDividendDate?.fmt) found.push({ code, kind: "detachement", date: events.exDividendDate.fmt });
        if (events?.dividendDate?.fmt) found.push({ code, kind: "versement", date: events.dividendDate.fmt });
        return found;
      } catch (e: any) {
        console.error(`cron-alerts, dates de ${code}:`, e?.message);
        failed = true;
        return [];
      }
    });
    return { keyDates: keyDates.flat(), failed };
  } catch (e: any) {
    console.error("cron-alerts, calendrier Yahoo:", e?.message);
    return { keyDates: [], failed: true };
  }
}

/** « 1 EUR = ? devise », taux du jour de la BCE. */
async function fetchRates(): Promise<(currency: string) => number | undefined> {
  let rates: Record<string, number> = {};
  try {
    const res = await get("https://api.frankfurter.dev/v1/latest?base=EUR");
    if (res.ok) rates = (await res.json()).rates ?? {};
  } catch (e: any) {
    console.error("cron-alerts, taux de change:", e?.message);
  }
  return c => (c === "EUR" ? 1 : c === "GBX" ? (rates.GBP ? rates.GBP * 100 : undefined) : rates[c]);
}

const num = (v: unknown) => (v == null ? null : Number(v));

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const {
    VITE_SUPABASE_URL: url, SUPABASE_SECRET_KEY: key, CRON_SECRET: secret,
    RESEND_API_KEY: resendKey, ALERT_EMAIL_TO: to,
  } = process.env;

  if (!secret || req.headers["authorization"] !== `Bearer ${secret}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const missing = Object.entries({ VITE_SUPABASE_URL: url, SUPABASE_SECRET_KEY: key, RESEND_API_KEY: resendKey, ALERT_EMAIL_TO: to })
    .filter(([, v]) => !v).map(([name]) => name);
  if (missing.length > 0) return res.status(500).json({ error: `Variables Vercel manquantes : ${missing.join(", ")}` });

  async function db(path: string, init: RequestInit = {}) {
    const r = await fetch(`${url}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: key!,
        // Les clés sb_secret_ ne sont pas des JWT : elles passent uniquement par apikey.
        ...(key!.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }),
        "Content-Type": "application/json",
        ...init.headers,
      },
    });
    if (!r.ok) throw new Error(`Supabase (${r.status}) sur ${path.split("?")[0]} : ${await r.text().catch(() => "")}`);
    return r;
  }
  const read = async (path: string): Promise<any[]> => (await db(path)).json();

  try {
    const [portfolios, positionRows, swingRows, ltRows, stateRows] = await Promise.all([
      read("portfolios?select=id,name,currency"),
      read("positions?select=*&quantity=gt.0"),
      read(`swing_plans?select=*&status=eq.${encodeURIComponent("déclenché")}`),
      read("lt_plans?select=*"),
      read(`settings?select=value&key=eq.${STATE_KEY}`),
    ]);

    let previous: AlertState | null = null;
    try {
      const saved = JSON.parse(stateRows[0]?.value ?? "null");
      if (saved) previous = { keys: saved.keys ?? [], misses: saved.misses ?? {} };
    } catch { /* état illisible : on repart d'un premier passage */ }

    const byId = new Map(portfolios.map(p => [p.id, p]));
    const positions = positionRows.map(p => ({
      portfolioId: p.portfolio_id,
      portfolioName: byId.get(p.portfolio_id)?.name ?? "",
      portfolioCurrency: byId.get(p.portfolio_id)?.currency || "EUR",
      code: p.code, name: p.name ?? "",
      stopLoss: num(p.stop_loss),
    }));
    const swingPlans = swingRows.map(p => ({
      id: p.id, code: p.code, name: p.name ?? "", stopPrice: num(p.stop_price), tp1: num(p.tp1),
    }));
    const ltPlans = ltRows.map(p => ({
      id: p.id, code: p.code, name: p.name ?? "", purchasedZone: Number(p.purchased_zone ?? 0),
      zones: [1, 2, 3].map(i => ({
        low: num(p[`buy_zone_${i}_low`]), high: num(p[`buy_zone_${i}_high`]), target: num(p[`buy_zone_${i}_target`]),
      })),
    }));

    const held = [...new Set(positions.map(p => normalizeSymbol(p.code)).filter(Boolean))];
    const symbols = [...new Set([...held, ...[...swingPlans, ...ltPlans].map(p => normalizeSymbol(p.code)).filter(Boolean)])];

    const [quoteList, { keyDates, failed }, getRate] = await Promise.all([
      mapLimited(symbols, fetchQuote),
      fetchKeyDates(held),
      fetchRates(),
    ]);
    const quotes: Record<string, DayQuote | undefined> = Object.fromEntries(symbols.map((s, i) => [s, quoteList[i]]));
    // Comme dans l'application, un cours saisi à la main prime sur le cours en ligne
    for (const p of positionRows) {
      const manual = num(p.manual_current_price);
      if (manual == null || !(manual > 0)) continue;
      quotes[normalizeSymbol(p.code)] = { price: manual, low: manual, high: manual, currency: p.currency || "EUR" };
    }

    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" }).format(new Date());
    const report = buildAlertReport({
      today, positions, swingPlans, ltPlans, quotes, getRate, keyDates, datesFailed: failed, previous,
    });

    if (report.send) {
      const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
      const mail = renderEmail(report, { today, first: !previous, siteUrl: host ? `https://${host}` : undefined });
      const sent = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: "Portefeuille <onboarding@resend.dev>", to: [to], ...mail }),
      });
      // L'état n'est pas enregistré : les mêmes alertes repartiront au prochain passage
      if (!sent.ok) throw new Error(`Resend (${sent.status}) : ${await sent.text().catch(() => "")}`);
    }

    await db("settings", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{ key: STATE_KEY, value: JSON.stringify(report.state) }]),
    });

    return res.status(200).json({
      sent: report.send, symbols: symbols.length,
      withoutQuote: symbols.filter(s => !quotes[s]).length, datesFailed: failed,
    });
  } catch (e: any) {
    console.error("cron-alerts error:", e);
    return res.status(500).json({ error: e.message });
  }
}
