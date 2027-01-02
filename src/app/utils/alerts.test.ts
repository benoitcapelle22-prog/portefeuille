import { describe, expect, it } from "vitest";
import { buildAlertReport, renderEmail, type AlertInput, type DayQuote } from "./alerts";

const q = (price: number, low = price, high = price, currency = "EUR"): DayQuote => ({ price, low, high, currency });
const position = (code: string, stopLoss: number | null, portfolioCurrency = "EUR") =>
  ({ portfolioId: "p1", portfolioName: "PEA", portfolioCurrency, code, name: `Société ${code}`, stopLoss });
const empty = { keys: [], misses: {} };

const base: AlertInput = {
  today: "2027-01-15", // vendredi
  positions: [], swingPlans: [], ltPlans: [], quotes: {},
  getRate: c => ({ EUR: 1, USD: 1.25, GBX: 80 } as Record<string, number>)[c],
  keyDates: [], datesFailed: false, previous: empty,
};
const run = (input: Partial<AlertInput>) => buildAlertReport({ ...base, ...input });
const lines = (r: ReturnType<typeof run>, title: string) => r.sections.find(s => s.title === title)?.lines ?? [];

describe("stops", () => {
  it("distingue une clôture sous le stop d'un passage en séance", () => {
    const r = run({
      positions: [position("A", 100), position("B", 100), position("C", 100), position("D", null)],
      quotes: { A: q(98), B: q(103, 99), C: q(101), D: q(1) },
    });
    const stops = lines(r, "Stops franchis");
    expect(stops).toHaveLength(2);
    expect(stops[0]).toMatch(/Société A.*clôture à 98,00 EUR, sous le stop/);
    expect(stops[1]).toMatch(/Société B.*touché en séance/);
  });

  it("convertit le stop de la devise du portefeuille vers celle du cours", () => {
    // 80 EUR = 100 USD ; 10 EUR = 800 pence
    const positions = [position("US", 80), position("UK", 10)];
    expect(run({ positions, quotes: { US: q(101, 101, 101, "USD"), UK: q(801, 801, 801, "GBp") } }).send).toBe(false);
    const hit = run({ positions, quotes: { US: q(99, 99, 99, "USD"), UK: q(799, 799, 799, "GBp") } });
    expect(lines(hit, "Stops franchis")).toHaveLength(2);
  });

  it("ne compare pas des devises différentes sans taux", () => {
    const r = run({ positions: [position("US", 80)], quotes: { US: q(50, 50, 50, "USD") }, getRate: () => undefined });
    expect(r.send).toBe(false);
    expect(r.state.misses).toEqual({ US: 1 });
  });

  it("n'annonce un stop qu'une fois, puis de nouveau s'il est relevé ou franchi après un retour", () => {
    const at = (price: number, stop: number, previous: AlertInput["previous"]) =>
      run({ positions: [position("A", stop)], quotes: { A: q(price) }, previous });
    const first = at(98, 100, empty);
    expect(first.send).toBe(true);
    const second = at(97, 100, first.state);
    expect(second.send).toBe(false);
    expect(at(97, 99, second.state).send).toBe(true);
    const back = at(105, 100, second.state);
    expect(at(98, 100, back.state).send).toBe(true);
  });

  it("garde en mémoire une alerte quand le cours manque un jour", () => {
    const positions = [position("A", 100)];
    const first = run({ positions, quotes: { A: q(98) } });
    const gap = run({ positions, previous: first.state });
    expect(gap.send).toBe(false);
    expect(run({ positions, quotes: { A: q(98) }, previous: gap.state }).send).toBe(false);
  });
});

describe("plans de swing", () => {
  const plan = { id: "s1", code: "A", name: "A", stopPrice: 90, tp1: 120 };
  it("signale l'objectif atteint en séance", () => {
    const r = run({ swingPlans: [plan], quotes: { A: q(118, 115, 121) } });
    expect(lines(r, "Objectifs atteints")).toHaveLength(1);
  });
  it("le stop de la position remplace celui du plan", () => {
    const quotes = { A: q(89) };
    expect(run({ swingPlans: [plan], quotes }).send).toBe(true);
    expect(run({ swingPlans: [plan], positions: [position("A", 85)], quotes }).send).toBe(false);
  });
});

describe("zones d'achat", () => {
  const zones = [
    { low: 100, high: 90, target: 95 }, // bornes saisies à l'envers
    { low: 70, high: 80, target: null },
    { low: null, high: null, target: null },
  ];
  const plan = { id: "l1", code: "A", name: "A", purchasedZone: 0, zones };
  const at = (price: number, previous: AlertInput["previous"] = empty, purchasedZone = 0) =>
    run({ ltPlans: [{ ...plan, purchasedZone }], quotes: { A: q(price) }, previous });

  it("signale la zone la plus basse, sans répéter au rebond", () => {
    expect(at(101).send).toBe(false);
    const one = at(98);
    expect(lines(one, "Zones d'achat")[0]).toContain("zone d'achat 1 touchée");
    const target = at(94, one.state);
    expect(lines(target, "Zones d'achat")[0]).toContain("prix cible de la zone 1");
    const two = at(75, target.state);
    expect(lines(two, "Zones d'achat")).toHaveLength(1);
    expect(lines(two, "Zones d'achat")[0]).toContain("zone d'achat 2 touchée");
    expect(at(94, two.state).send).toBe(false);
  });
  it("signale une zone sautée et ignore une zone déjà achetée", () => {
    expect(lines(at(60), "Zones d'achat")[0]).toContain("zone d'achat 2 dépassée par le bas");
    expect(at(95, empty, 1).send).toBe(false);
  });
});

describe("dates clés", () => {
  const positions = [position("A", null)];
  const quotes = { A: q(10) };
  const at = (today: string, date: string, previous: AlertInput["previous"] = empty) =>
    run({ today, positions, quotes, previous, keyDates: [{ code: "A", kind: "resultats", date, estimated: true }] });

  it("annonce une semaine avant, rappelle la veille, puis se tait", () => {
    expect(at("2027-01-15", "2027-01-23").send).toBe(false);
    const week = at("2027-01-15", "2027-01-22");
    expect(lines(week, "Dates à venir")[0]).toBe("vendredi 22 janvier : Société A (A), résultats (date estimée)");
    expect(at("2027-01-18", "2027-01-22", week.state).send).toBe(false);
    const eve = at("2027-01-21", "2027-01-22", week.state);
    expect(eve.send).toBe(true);
    expect(at("2027-01-22", "2027-01-22", eve.state)).toMatchObject({ send: false, state: { keys: [] } });
  });
  it("rappelle le vendredi une date du lundi", () => {
    const week = at("2027-01-13", "2027-01-18");
    expect(at("2027-01-15", "2027-01-18", week.state).send).toBe(true);
  });
});

describe("envoi", () => {
  it("envoie toujours le premier message, puis se tait s'il n'y a rien", () => {
    const first = run({ previous: null });
    expect(first.send).toBe(true);
    expect(renderEmail(first, { today: base.today, first: true }).text).toContain("Rien à signaler");
    expect(run({ previous: first.state }).send).toBe(false);
  });
  it("signale un titre illisible au deuxième échec seulement", () => {
    const positions = [position("A", 100)];
    const one = run({ positions });
    expect(one.send).toBe(false);
    const two = run({ positions, previous: one.state });
    expect(lines(two, "À vérifier")[0]).toContain("Pas de cours pour A");
    expect(run({ positions, previous: two.state }).send).toBe(false);
    const first = run({ positions, previous: null });
    expect(lines(first, "À vérifier")).toHaveLength(1);
    expect(run({ positions, previous: first.state }).send).toBe(false);
  });
  it("neutralise le HTML contenu dans un nom", () => {
    const r = run({ positions: [{ ...position("A", 100), name: "<b>A&B</b>" }], quotes: { A: q(90) } });
    expect(renderEmail(r, { today: base.today, first: false }).html).toContain("&lt;b&gt;A&amp;B&lt;/b&gt;");
  });
});
