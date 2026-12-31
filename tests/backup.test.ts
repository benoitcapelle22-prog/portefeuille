import 'fake-indexeddb/auto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase } from './fakeSupabase';

type Handler = (input: any, init?: any) => Promise<Response>;
let real: Handler;                 // la base de test
let writes = 0;                    // nombre d'écritures reçues
let failWhen: (n: number, method: string, url: string) => false | 'before' | 'after' | 'closed' = () => false;
let onPageClosed = () => {};

vi.stubGlobal('fetch', async (input: any, init: any = {}) => {
  const method = init.method ?? 'GET';
  const n = method === 'GET' ? writes : ++writes;
  const mode = failWhen(n, method, String(input));
  if (mode === 'before') throw new TypeError('réseau coupé');
  if (mode === 'closed') { // la page disparaît : ce code ne reprend jamais la main
    onPageClosed();
    return new Promise<Response>(() => {});
  }
  const res = await real(input, init);
  if (mode === 'after') throw new TypeError('réponse perdue');
  return res;
});

// Node récent fournit aussi navigator.locks : un onglet « fermé » y garderait son verrou, pas dans un vrai navigateur
vi.stubGlobal('navigator', {});
const { exportDatabaseData, importDatabase, RestoreError, getPendingRestore, recoverPendingRestore } = await import('../src/app/utils/backup');
const { clearJournal } = await import('../src/app/utils/restoreJournal');
const { supabase } = await import('../src/app/supabase');

const TABLES = ['settings', 'lt_plans', 'swing_plans', 'closed_positions', 'positions', 'transactions', 'portfolios'];
const pkOf = (t: string) => (t === 'settings' ? 'key' : 'id');
const uid = (kind: number, n: number) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Contenu brut de la base, colonne par colonne (created_at compris). */
async function dump(columnsToSkip: string[] = []) {
  const out: Record<string, any[]> = {};
  for (const t of TABLES) {
    const rows: any[] = [];
    while (true) {
      let q = supabase.from(t).select('*').order(pkOf(t)).limit(1000);
      if (rows.length) q = q.gt(pkOf(t), rows.at(-1)[pkOf(t)]);
      const { data, error } = await q;
      if (error) throw error;
      if (!data!.length) break;
      rows.push(...data!);
    }
    out[t] = rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => !columnsToSkip.includes(k))));
  }
  return out;
}

async function clear() {
  for (const t of TABLES) {
    const ids = (await dump())[t].map(r => r[pkOf(t)]);
    for (let i = 0; i < ids.length; i += 100) {
      const { error } = await supabase.from(t).delete().in(pkOf(t), ids.slice(i, i + 100));
      if (error) throw error;
    }
  }
}

async function insert(t: string, rows: any[]) {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from(t).upsert(rows.slice(i, i + 500));
    if (error) throw error;
  }
}

/** kind 1 : jeu A. kind 2 : jeu B, qui partage certains identifiants avec A. */
async function seed(kind: 1 | 2, nbTx: number) {
  const P = [uid(10, 1), uid(10, kind + 1)]; // un portefeuille commun aux deux jeux
  await insert('portfolios', P.map((id, i) => ({
    id, name: `Portefeuille ${kind}.${i}`, category: 'Trading', currency: i ? 'USD' : 'EUR', code: `P${kind}${i}`,
    fees: { defaultFeesPercent: 0.1 * kind, defaultFeesMin: 2, defaultTFF: 0.4 }, cash: 1234.56 * kind, position: 2 - i, max_risk_percent: i ? null : 1.5,
    created_at: `202${kind}-01-0${i + 1}T00:00:00+00:00`,
  })));
  await insert('transactions', Array.from({ length: nbTx }, (_, i) => ({
    id: uid(20 + (i % 2 ? 0 : kind), i), portfolio_id: P[i % 2], date: `2024-0${1 + (i % 9)}-15`, code: `C${i % 7}`, name: `Valeur é ${i}`,
    type: 'achat', quantity: i + 1, unit_price: 10.123456 * kind, fees: 1.99, tff: 0, currency: 'EUR', conversion_rate: 1.0837,
    tax: 0, sector: i % 3 ? 'Tech' : null, portfolio_to_eur_rate: i % 2 ? 0.92 : null, created_at: '2024-01-01T00:00:00+00:00',
  })));
  // Même (portefeuille, code) avec un autre id d'un jeu à l'autre, et même id avec un autre code
  await insert('positions', [
    { id: uid(30, kind), portfolio_id: P[0], code: 'AAA', name: 'A', quantity: 3 * kind, total_cost: 30, pru: 10, currency: 'EUR', stop_loss: kind === 1 ? 8 : null, manual_current_price: null, sector: null },
    { id: uid(30, 3 - kind), portfolio_id: P[0], code: `X${kind}`, name: 'X', quantity: 1, total_cost: 5, pru: 5, currency: 'EUR', stop_loss: null, manual_current_price: 6.5, sector: 'Santé' },
  ]);
  await insert('closed_positions', Array.from({ length: 3 }, (_, i) => ({
    id: uid(40 + kind, i), portfolio_id: P[1], code: 'BBB', name: 'B', purchase_date: '2023-01-02', sale_date: `2024-01-0${i + 1}`, quantity: 2, pru: 10,
    average_sale_price: 12, total_purchase: 20, total_sale: 24, gain_loss: 4, gain_loss_percent: 20, dividends: 1.1, sector: null,
  })));
  await insert('swing_plans', [0, 1].map(i => ({
    id: uid(50, i + kind), date: '2024-05-01', validity_date: '2024-05-02', code: `S${kind}${i}`, name: 'Swing', quantity: 10, limit_price: 100, stop_price: 95,
    risk_amount: 50, tp1: i ? 110 : null, apd: i ? null : 3.2, status: i ? 'gagné' : 'actif', notes: i ? 'note « test »' : null, sale_price: i ? 111.5 : null,
  })));
  await insert('lt_plans', [{
    id: uid(60, kind), date: '2024-06-01', code: `L${kind}`, name: 'Long', sector: 'Luxe', buy_zone_1_low: 1, buy_zone_1_high: 2, buy_zone_1_target: 3,
    buy_zone_2_low: 4, buy_zone_2_high: 5, buy_zone_2_target: 6, buy_zone_3_low: null, buy_zone_3_high: null, buy_zone_3_target: null, close_price: 9.5, purchased_zone: 2,
  }]);
  await insert('settings', [{ key: 'currentPortfolioId', value: P[0] }, { key: 'psc_capital', value: String(16000 * kind) }]);
}

const quiet = { saveSafetyCopy: () => {}, retryDelaysMs: [0, 0] };
/** Passe par du JSON, comme un vrai fichier. */
const viaFile = (x: unknown) => JSON.parse(JSON.stringify(x));

beforeAll(async () => {
  const { RESTORE_TEST_URL } = process.env; // facultatif : un PostgREST local à la place de PGlite
  if (RESTORE_TEST_URL && !/^http:\/\/(127\.0\.0\.1|localhost):/.test(RESTORE_TEST_URL)) throw new Error('RESTORE_TEST_URL doit être local.');
  const nodeFetch = (await import('node:http')).request;
  real = !RESTORE_TEST_URL ? await createFakeSupabase() : (input, init = {}) => new Promise((resolve, reject) => {
    const headers = Object.fromEntries(new Headers(init.headers));
    delete headers.authorization;
    const req = nodeFetch(String(input).replace('http://supabase.invalid/rest/v1', RESTORE_TEST_URL), { method: init.method ?? 'GET', headers }, res => {
      const parts: Buffer[] = [];
      res.on('data', d => parts.push(d)).on('end', () => {
        const status = res.statusCode!;
        resolve(new Response(status === 204 ? null : Buffer.concat(parts), { status, headers: { 'content-type': 'application/json' } }));
      });
    });
    req.on('error', reject);
    req.end(init.body);
  });
});

beforeEach(async () => {
  failWhen = () => false;
  await clearJournal();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await clear();
  writes = 0;
});

describe('export puis restauration', () => {
  it('rend toutes les données dans une base vide, au-delà de 1000 lignes', async () => {
    await seed(1, 2300);
    const before = await dump(['created_at']);
    const file = viaFile(await exportDatabaseData());
    expect(file.transactions).toHaveLength(2300);
    expect(file.swingPlans).toHaveLength(2);
    expect(file.ltPlans).toHaveLength(1);

    await clear();
    await importDatabase(file, quiet);
    expect(await dump(['created_at'])).toEqual(before);
  });

  it('remplace une base différente, et le contenu final est celui du fichier', async () => {
    await seed(1, 1200);
    const expected = await dump(['created_at']);
    const file = viaFile(await exportDatabaseData());
    await clear();
    await seed(2, 1100);
    const old = viaFile(await exportDatabaseData());

    const saveSafetyCopy = vi.fn();
    await importDatabase(file, { ...quiet, saveSafetyCopy });

    // Les ids de positions peuvent changer : rien n'y fait référence
    const strip = (d: any) => ({ ...d, positions: d.positions.map(({ id, ...p }: any) => p).sort((a: any, b: any) => a.code.localeCompare(b.code)) });
    expect(strip(await dump(['created_at']))).toEqual(strip(expected));
    const { exportDate, ...copy } = viaFile(saveSafetyCopy.mock.calls[0][0]);
    expect(old).toMatchObject(copy);
  });

  it("garde l'ordre des portefeuilles quand il n'est pas fixé dans le fichier", async () => {
    await seed(1, 2);
    const file = viaFile(await exportDatabaseData());
    file.portfolios.forEach((p: any) => { p.position = 0; });
    await clear();
    await importDatabase(file, quiet);
    expect((await exportDatabaseData()).portfolios.map(p => p.id)).toEqual(file.portfolios.map((p: any) => p.id));
  });
});

describe('anciennes sauvegardes', () => {
  it('sans plans : elles sont acceptées et les plans en base sont conservés', async () => {
    await seed(1, 10);
    const { swingPlans, ltPlans, version, ...oldFile } = viaFile(await exportDatabaseData());
    await clear();
    await seed(2, 10);
    const plans = await dump();
    await importDatabase(oldFile, quiet);
    const after = await dump();
    expect(after.transactions).toHaveLength(10);
    expect(after.swing_plans).toEqual(plans.swing_plans);
    expect(after.lt_plans).toEqual(plans.lt_plans);
  });

  it('avec identifiants numériques ou absents sur les positions', async () => {
    await seed(1, 4);
    const file = viaFile(await exportDatabaseData());
    file.positions.forEach((p: any, i: number) => { p.id = i + 1; });
    file.closedPositions.forEach((p: any) => { delete p.id; });
    await importDatabase(file, quiet);
    const after = await dump();
    expect(after.positions).toHaveLength(2);
    expect(after.closed_positions).toHaveLength(3);
  });
});

describe('échecs', () => {
  it.each([
    ['structure', (f: any) => { delete f.positions; }],
    ['aucun portefeuille', (f: any) => { f.portfolios = []; f.transactions = []; f.positions = []; f.closedPositions = []; }],
    ['portefeuille inconnu', (f: any) => { f.transactions[0].portfolioId = uid(99, 9); }],
    ['doublon', (f: any) => { f.transactions.push({ ...f.transactions[0], quantity: 999 }); }],
    ['version future', (f: any) => { f.version = 99; }],
  ])('fichier invalide (%s) : aucune écriture', async (_, damage) => {
    await seed(1, 4);
    const file = viaFile(await exportDatabaseData());
    damage(file);
    writes = 0;
    await expect(importDatabase(file, quiet)).rejects.toThrow(/Fichier/);
    expect(writes).toBe(0);
  });

  it.each(['before', 'after'] as const)('coupure à chaque écriture possible (%s) : rien n’est perdu', async mode => {
    await seed(1, 520);
    const file = viaFile(await exportDatabaseData());
    await clear();
    await seed(2, 510);
    const before = await dump();

    let failures = 0;
    for (let k = 1; ; k++) {
      writes = 0;
      failWhen = (n, method) => (method !== 'GET' && n === k ? mode : false);
      const err: any = await importDatabase(file, quiet).then(() => null, e => e);
      failWhen = () => false;
      if (!err) break; // k dépasse le nombre d'écritures : tous les points ont été essayés
      failures++;
      expect(await dump(), `écriture n°${k}`).toEqual(before);
      expect(await getPendingRestore()).toBeNull();
    }
    expect(failures).toBeGreaterThan(20);
  });

  it('page fermée à chaque écriture possible : tout est récupéré au chargement suivant', async () => {
    await seed(1, 520);
    const file = viaFile(await exportDatabaseData());
    await clear();
    await seed(2, 510);
    const before = await dump();

    let closed = 0;
    for (let k = 1; ; k++) {
      vi.resetModules(); // une page neuve, sans mémoire de la précédente
      const page = await import('../src/app/utils/backup');
      writes = 0;
      const pageClosed = new Promise<'closed'>(resolve => { onPageClosed = () => resolve('closed'); });
      failWhen = (_, method) => (method !== 'GET' && writes === k ? 'closed' : false);
      const outcome = await Promise.race([page.importDatabase(file, quiet), pageClosed]);
      failWhen = () => false;
      if (outcome !== 'closed') break;
      closed++;

      vi.resetModules();
      const next = await import('../src/app/utils/backup');
      expect(await next.getPendingRestore(), `écriture n°${k}`).not.toBeNull();
      // Un nouvel import ne doit pas écraser la bonne copie
      await expect(next.importDatabase(file, quiet)).rejects.toThrow(/import précédent/);
      await next.recoverPendingRestore([]);
      expect(await dump(), `écriture n°${k}`).toEqual(before);
      expect(await next.getPendingRestore()).toBeNull();
    }
    expect(closed).toBeGreaterThan(20);
    expect(await getPendingRestore()).toBeNull(); // import mené au bout : rien en attente
  });

  it('copie locale impossible : aucune écriture', async () => {
    await seed(1, 4);
    const file = viaFile(await exportDatabaseData());
    writes = 0;
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new Error('disque plein'); });
    await expect(importDatabase(file, quiet)).rejects.toThrow('disque plein');
    put.mockRestore();
    expect(writes).toBe(0);
  });

  it('réseau coupé pour de bon : récupération au retour du réseau, ou par la copie téléchargée', async () => {
    await seed(1, 520);
    const file = viaFile(await exportDatabaseData());
    await clear();
    await seed(2, 510);
    const before = await dump(['created_at']);
    const beforeRaw = await dump();

    for (const k of [9, 12, 16, 20]) {
      writes = 0;
      failWhen = n => (n >= k ? 'before' : false);
      let copy: any;
      const err: any = await importDatabase(file, { ...quiet, saveSafetyCopy: c => { copy = viaFile(c); } }).catch(e => e);
      failWhen = () => false;
      expect(err).toBeInstanceOf(RestoreError);
      expect(err.dataIntact).toBe(false);
      await expect(recoverPendingRestore([])).resolves.toBeUndefined();
      expect(await dump()).toEqual(beforeRaw);
      // Réimporter la copie de sécurité suffit à tout retrouver
      await importDatabase(copy, quiet);
      expect(await dump(['created_at'])).toEqual(before);
    }
  });

  it('valeur refusée par la base : retour en arrière et message clair', async () => {
    await seed(1, 4);
    const file = viaFile(await exportDatabaseData());
    file.ltPlans[0].closePrice = 'abc';
    const before = await dump();
    const err: any = await importDatabase(file, quiet).catch(e => e);
    expect(err).toBeInstanceOf(RestoreError);
    expect(err.dataIntact).toBe(true);
    expect(await dump()).toEqual(before);
  });
});
