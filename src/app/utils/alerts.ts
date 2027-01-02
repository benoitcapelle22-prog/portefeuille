/**
 * Alertes de l'e-mail quotidien : stops, objectifs, zones d'achat, dates clés.
 *
 * Exécuté par `api/cron-alerts.ts`, côté serveur : aucune dépendance à React, à Supabase ni au
 * réseau, et les imports portent l'extension `.js`, exigée par Node sur Vercel.
 *
 * Chaque alerte porte des clés. Une alerte n'est annoncée que si l'une de ses clés est absente de
 * l'état enregistré au passage précédent ; une clé disparaît quand la situation prend fin.
 */
import { normalizeCurrency, pairRate, type GetRate } from "./fx.js";
import { formatDate, formatNumberRange } from "./format.js";

export interface DayQuote {
  price: number;
  low: number;
  high: number;
  currency: string | null;
}

export type KeyDateKind = "resultats" | "detachement" | "versement";

export interface KeyDate {
  code: string;
  kind: KeyDateKind;
  /** YYYY-MM-DD */
  date: string;
  estimated?: boolean;
}

export interface AlertPosition {
  portfolioId: string;
  portfolioName: string;
  portfolioCurrency: string;
  code: string;
  name: string;
  /** En devise du portefeuille, comme dans la table `positions`. */
  stopLoss: number | null;
}

/** Plan de swing déclenché : ses prix sont en devise de cotation. */
export interface AlertSwingPlan {
  id: string;
  code: string;
  name: string;
  stopPrice: number | null;
  tp1: number | null;
}

export interface AlertLTPlan {
  id: string;
  code: string;
  name: string;
  purchasedZone: number;
  zones: { low: number | null; high: number | null; target: number | null }[];
}

export interface AlertState {
  keys: string[];
  /** Échecs consécutifs de lecture, par titre (et `DATES` pour le calendrier). */
  misses: Record<string, number>;
}

export interface AlertInput {
  /** Date du jour à Paris, YYYY-MM-DD. */
  today: string;
  positions: AlertPosition[];
  swingPlans: AlertSwingPlan[];
  ltPlans: AlertLTPlan[];
  quotes: Record<string, DayQuote | undefined>;
  /** « 1 EUR = ? devise » ; undefined si le taux est inconnu. */
  getRate: (currency: string) => number | undefined;
  keyDates: KeyDate[];
  /** Le calendrier n'a pas pu être lu pour au moins un titre. */
  datesFailed: boolean;
  /** État du passage précédent ; null au tout premier passage. */
  previous: AlertState | null;
}

export interface AlertSection {
  title: string;
  lines: string[];
}

export interface AlertReport {
  /** Rien de nouveau : aucun e-mail à envoyer. */
  send: boolean;
  subject: string;
  sections: AlertSection[];
  state: AlertState;
}

/** Les dates sont annoncées une semaine avant, puis rappelées la veille. */
const DAYS_AHEAD = 7;
/** Une lecture ratée une seule fois n'est pas signalée : elle se répare presque toujours le lendemain. */
const MISSES_BEFORE_WARNING = 2;
const DATES = "DATES";

export const normalizeSymbol = (code: string | null | undefined) => (code ?? "").trim().toUpperCase();

const price = (value: number, currency: string | null) =>
  `${formatNumberRange(value, 2, 4)}${currency ? ` ${currency === "GBp" ? "pence" : currency}` : ""}`;

const label = (name: string, code: string) => (name && name !== code ? `${name} (${code})` : code);

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Prochain jour de semaine : le vendredi, la « veille » couvre jusqu'au lundi. */
function nextWeekday(date: string): string {
  let next = addDays(date, 1);
  while ([0, 6].includes(new Date(`${next}T00:00:00Z`).getUTCDay())) next = addDays(next, 1);
  return next;
}

const KIND_LABEL: Record<KeyDateKind, string> = {
  resultats: "résultats",
  detachement: "détachement du dividende",
  versement: "versement du dividende",
};

interface Alert {
  keys: string[];
  line: string;
}

export function buildAlertReport(input: AlertInput): AlertReport {
  const { today, quotes, previous } = input;
  const known = new Set(previous?.keys ?? []);
  const isNew = (a: Alert) => a.keys.some(k => !known.has(k));
  const unread = new Set<string>();

  const quoteOf = (code: string) => {
    const quote = quotes[code];
    if (!quote) unread.add(code);
    return quote;
  };

  // ── Stops ──
  const stops: Alert[] = [];
  const addStop = (owner: string, where: string, code: string, name: string, stop: number, saved: number, q: DayQuote) => {
    if (q.low > stop) return;
    const level = `stop à ${price(stop, q.currency)}`;
    stops.push({
      keys: [`stop|${code}|${owner}|${saved}`],
      line: q.price <= stop
        ? `${label(name, code)}${where} : clôture à ${price(q.price, q.currency)}, sous le ${level}`
        : `${label(name, code)}${where} : ${level} touché en séance (plus bas ${price(q.low, q.currency)}), clôture à ${price(q.price, q.currency)}`,
    });
  };

  const withStop = new Set<string>();
  for (const p of input.positions) {
    const code = normalizeSymbol(p.code);
    const quote = quoteOf(code);
    if (p.stopLoss == null || !(p.stopLoss > 0)) continue;
    withStop.add(code);
    if (!quote) continue;
    const from = normalizeCurrency(p.portfolioCurrency);
    const to = normalizeCurrency(quote.currency);
    // Devise inconnue ou taux absent : comparer quand même donnerait une fausse alerte
    if (!from || !to || (from !== to && !(input.getRate(from)! > 0 && input.getRate(to)! > 0))) {
      unread.add(code);
      continue;
    }
    const stop = p.stopLoss * pairRate(from, to, input.getRate as GetRate);
    addStop(p.portfolioId, `, ${p.portfolioName}`, code, p.name, stop, p.stopLoss, quote);
  }

  // ── Plans de swing déclenchés ──
  const targets: Alert[] = [];
  for (const plan of input.swingPlans) {
    const code = normalizeSymbol(plan.code);
    const quote = quoteOf(code);
    if (!quote) continue;
    // Le stop de la position, ajusté au fil de l'eau, prime sur celui du plan
    if (plan.stopPrice != null && plan.stopPrice > 0 && !withStop.has(code)) {
      addStop(plan.id, ", plan de swing", code, plan.name, plan.stopPrice, plan.stopPrice, quote);
    }
    if (plan.tp1 != null && plan.tp1 > 0 && quote.high >= plan.tp1) {
      targets.push({
        keys: [`objectif|${code}|${plan.id}|${plan.tp1}`],
        line: `${label(plan.name, code)} : objectif à ${price(plan.tp1, quote.currency)} atteint (plus haut ${price(quote.high, quote.currency)}), clôture à ${price(quote.price, quote.currency)}`,
      });
    }
  }

  // ── Zones d'achat des plans long terme ──
  const zones: Alert[] = [];
  for (const plan of input.ltPlans) {
    const code = normalizeSymbol(plan.code);
    const waiting = plan.zones
      .map((z, i) => {
        const bounds = [z.low, z.high].filter((v): v is number => v != null && v > 0);
        return {
          number: i + 1,
          top: bounds.length ? Math.max(...bounds) : null,
          bottom: bounds.length === 2 ? Math.min(...bounds) : null,
          target: z.target != null && z.target > 0 ? z.target : null,
        };
      })
      .filter(z => z.number > plan.purchasedZone && (z.top != null || z.target != null));
    if (waiting.length === 0) continue;
    const quote = quoteOf(code);
    if (!quote) continue;

    const reached = waiting.filter(z => z.top != null && quote.low <= z.top);
    const aimed = waiting.filter(z => z.target != null && quote.low <= z.target);
    if (reached.length === 0 && aimed.length === 0) continue;
    // Plusieurs zones franchies : une seule ligne, sur la plus basse
    const zone = reached.at(-1);
    const aim = aimed.at(-1);
    const parts: string[] = [];
    if (zone) {
      const range = zone.bottom != null && zone.bottom !== zone.top
        ? `${price(zone.bottom, null)} à ${price(zone.top!, quote.currency)}`
        : price(zone.top!, quote.currency);
      const below = zone.bottom != null && quote.price < zone.bottom;
      parts.push(`zone d'achat ${zone.number} ${below ? "dépassée par le bas" : "touchée"} (${range})`);
    }
    if (aim) parts.push(`prix cible de la zone ${aim.number} atteint (${price(aim.target!, quote.currency)})`);
    zones.push({
      keys: [
        ...reached.map(z => `zone|${code}|${plan.id}|${z.number}|${z.top}`),
        ...aimed.map(z => `cible|${code}|${plan.id}|${z.number}|${z.target}`),
      ],
      line: `${label(plan.name, code)} : ${parts.join(", ")}, clôture à ${price(quote.price, quote.currency)}`,
    });
  }

  // ── Dates clés des titres détenus ──
  const names = new Map(input.positions.map(p => [normalizeSymbol(p.code), p.name]));
  const horizon = addDays(today, DAYS_AHEAD);
  const eve = nextWeekday(today);
  const dates: Alert[] = [...input.keyDates]
    .filter(d => d.date > today && d.date <= horizon)
    .sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code))
    .map(d => {
      const key = `date|${d.code}|${d.kind}|${d.date}`;
      return {
        keys: d.date <= eve ? [key, `${key}|veille`] : [key],
        line: `${formatDate(d.date, { weekday: "long", day: "numeric", month: "long" })} : ${label(names.get(d.code) ?? "", d.code)}, ${KIND_LABEL[d.kind]}${d.estimated ? " (date estimée)" : ""}`,
      };
    });

  // ── Titres et calendrier illisibles ──
  const misses: Record<string, number> = {};
  // Le premier message fait le point complet : il signale tout de suite ce qui manque, une seule fois
  const miss = (key: string) => (previous ? (previous.misses[key] ?? 0) + 1 : MISSES_BEFORE_WARNING);
  for (const code of unread) misses[code] = miss(code);
  if (input.datesFailed) misses[DATES] = miss(DATES);
  const warn = (n: number | undefined) => n === MISSES_BEFORE_WARNING;
  const warnings: string[] = [];
  const silent = [...unread].filter(code => warn(misses[code])).sort();
  if (silent.length > 0) warnings.push(`Pas de cours pour ${silent.join(", ")} : ces titres ne sont pas surveillés tant que cela dure.`);
  if (warn(misses[DATES])) warnings.push("Certaines dates de résultats et de dividendes n'ont pas pu être lues.");

  // ── Assemblage ──
  const fresh = {
    stops: stops.filter(isNew), targets: targets.filter(isNew), zones: zones.filter(isNew),
  };
  const datesDue = dates.some(isNew);
  const alertCount = fresh.stops.length + fresh.targets.length + fresh.zones.length;
  const lines = (alerts: Alert[]) => alerts.map(a => a.line);
  const sections = [
    { title: "Stops franchis", lines: lines(fresh.stops) },
    { title: "Objectifs atteints", lines: lines(fresh.targets) },
    { title: "Zones d'achat", lines: lines(fresh.zones) },
    { title: "Dates à venir", lines: lines(dates) },
    { title: "Déjà signalés, toujours au niveau du stop ou dessous", lines: lines(stops.filter(a => !isNew(a))) },
    { title: "À vérifier", lines: warnings },
  ].filter(s => s.lines.length > 0);

  const counts = [
    alertCount > 0 && `${alertCount} alerte${alertCount > 1 ? "s" : ""}`,
    dates.length > 0 && `${dates.length} date${dates.length > 1 ? "s" : ""} à venir`,
  ].filter(Boolean);

  return {
    send: !previous || alertCount > 0 || datesDue || warnings.length > 0,
    subject: `Portefeuille : ${counts.join(", ") || (previous ? "point à vérifier" : "alertes activées")}`,
    sections,
    state: {
      keys: [...new Set([
        ...[...stops, ...targets, ...zones, ...dates].flatMap(a => a.keys),
        // Titre illisible aujourd'hui, ou date absente de la réponse : on garde ce qui a déjà été annoncé
        ...[...known].filter(k => {
          const [kind, code, , date] = k.split("|");
          return kind === "date" ? date > today : unread.has(code);
        }),
      ])].sort(),
      misses,
    },
  };
}

// ── Mise en forme ────────────────────────────────────────────────────────────

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderEmail(
  report: AlertReport, options: { today: string; first: boolean; siteUrl?: string }
): { subject: string; html: string; text: string } {
  const day = formatDate(options.today, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const intro = options.first
    ? "Les alertes sont activées. Ce premier message fait le point ; ensuite, tu n'en recevras un que s'il y a du nouveau."
    : "";
  const sections = report.sections.length > 0
    ? report.sections
    : [{ title: "Rien à signaler", lines: ["Aucun stop, objectif ou zone d'achat touché, aucune date dans les 7 jours."] }];

  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:600px">
<p style="color:#6b7280;margin:0 0 16px">Point du ${escapeHtml(day)}</p>
${intro ? `<p>${escapeHtml(intro)}</p>` : ""}
${sections.map(s => `<h2 style="font-size:16px;margin:20px 0 6px">${escapeHtml(s.title)}</h2>
<ul style="margin:0;padding-left:20px">${s.lines.map(l => `<li style="margin-bottom:6px">${escapeHtml(l)}</li>`).join("")}</ul>`).join("\n")}
${options.siteUrl ? `<p style="margin-top:24px"><a href="${escapeHtml(options.siteUrl)}">Ouvrir le portefeuille</a></p>` : ""}
<p style="color:#6b7280;font-size:12px;margin-top:24px">Cours et dates fournis par Yahoo Finance, parfois en retard ou inexacts.</p>
</div>`;

  const text = [
    `Point du ${day}`, intro,
    ...sections.map(s => `${s.title}\n${s.lines.map(l => `- ${l}`).join("\n")}`),
    options.siteUrl ?? "",
    "Cours et dates fournis par Yahoo Finance, parfois en retard ou inexacts.",
  ].filter(Boolean).join("\n\n");

  return { subject: report.subject, html, text };
}
