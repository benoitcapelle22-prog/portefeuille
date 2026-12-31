// backup.ts — adapté pour Supabase (remplace Dexie)
import {
  mapPortfolio,
  mapTransaction,
  mapPosition,
  mapClosedPosition,
  mapSwingPlan,
  mapLTPlan,
  portfolioToRow,
  transactionToRow,
  positionToRow,
  closedPositionToRow,
  swingPlanToRow,
  ltPlanToRow,
  setSetting,
} from '../db';
import { supabase } from '../supabase';
import { clearJournal, readJournal, saveJournal } from './restoreJournal';

// Version 1 (implicite) : sans plans de trade. Version 2 : + swingPlans et ltPlans.
const BACKUP_VERSION = 2;

type Row = Record<string, any>;

// Ordre d'écriture : les portefeuilles d'abord (clés étrangères).
// Les suppressions se font dans l'ordre inverse.
const TABLES = ['portfolios', 'transactions', 'positions', 'closed_positions', 'swing_plans', 'lt_plans', 'settings'] as const;
type Table = (typeof TABLES)[number];
type Snapshot = Record<Table, Row[]>;

const primaryKey = (table: Table) => (table === 'settings' ? 'key' : 'id');

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/* =========================
   LECTURE COMPLÈTE
========================= */

/**
 * Lit toutes les lignes d'une table. Supabase plafonne chaque réponse (1000 lignes par
 * défaut) sans signaler d'erreur : on avance donc par clé jusqu'à une page vide.
 */
async function fetchAllRows(table: Table, columns = '*'): Promise<Row[]> {
  const pk = primaryKey(table);
  const rows: Row[] = [];
  while (true) {
    let query = supabase.from(table).select(columns).order(pk).limit(1000);
    if (rows.length > 0) query = query.gt(pk, rows[rows.length - 1][pk]);
    const { data, error } = await query;
    if (error) throw error;
    if (!data || data.length === 0) return rows;
    rows.push(...(data as Row[]));
  }
}

async function fetchSnapshot(): Promise<Snapshot> {
  const all = await Promise.all(TABLES.map(t => fetchAllRows(t)));
  return Object.fromEntries(TABLES.map((t, i) => [t, all[i]])) as Snapshot;
}

function sortRows(rows: Row[], ...columns: string[]): Row[] {
  return [...rows].sort((a, b) => {
    for (const c of columns) {
      const x = a[c] ?? '', y = b[c] ?? '';
      if (x < y) return -1;
      if (x > y) return 1;
    }
    return 0;
  });
}

function snapshotToBackup(s: Snapshot) {
  return {
    version: BACKUP_VERSION,
    portfolios: sortRows(s.portfolios, 'position', 'created_at').map(mapPortfolio),
    transactions: sortRows(s.transactions, 'date', 'created_at').map(mapTransaction),
    positions: sortRows(s.positions, 'created_at').map(mapPosition),
    closedPositions: sortRows(s.closed_positions, 'sale_date', 'created_at').map(mapClosedPosition),
    swingPlans: sortRows(s.swing_plans, 'date', 'created_at').map(mapSwingPlan),
    ltPlans: sortRows(s.lt_plans, 'date', 'created_at').map(mapLTPlan),
    settings: s.settings.map(({ key, value }) => ({ key, value })),
    exportDate: new Date().toISOString(),
    appVersion: '1.0.0',
  };
}

/* =========================
   EXPORT DATABASE (DATA)
========================= */
export async function exportDatabaseData() {
  return snapshotToBackup(await fetchSnapshot());
}

/* =========================
   EXPORT DATABASE (DOWNLOAD)
========================= */
function downloadJson(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function exportDatabase() {
  downloadJson(await exportDatabaseData(), `portfolio-backup-${Date.now()}.json`);
}

/* =========================
   VALIDATION BACKUP
   (tout est contrôlé avant la première écriture)
========================= */
function isValidBackup(data: any) {
  return (
    data &&
    typeof data === 'object' &&
    Array.isArray(data.portfolios) &&
    Array.isArray(data.transactions) &&
    Array.isArray(data.positions) &&
    Array.isArray(data.closedPositions) &&
    // Absents des anciennes sauvegardes
    (data.swingPlans === undefined || Array.isArray(data.swingPlans)) &&
    (data.ltPlans === undefined || Array.isArray(data.ltPlans))
  );
}

/** Retire les doublons strictement identiques, refuse deux lignes différentes de même clé. */
function uniqueBy(rows: Row[], keyOf: (r: Row) => string, label: string): Row[] {
  const seen = new Map<string, Row>();
  for (const row of rows) {
    const key = keyOf(row);
    const previous = seen.get(key);
    if (previous && JSON.stringify(previous) !== JSON.stringify(row)) {
      throw new Error(`Fichier invalide : doublon dans ${label}.`);
    }
    if (!previous) seen.set(key, row);
  }
  return [...seen.values()];
}

/** Les très anciennes sauvegardes ont des identifiants numériques ou absents. */
const withId = (item: Row): Row => (typeof item.id === 'string' && item.id ? item : { ...item, id: crypto.randomUUID() });

const positionKey = (row: Row) => JSON.stringify([row.portfolio_id, row.code]);

/**
 * Traduit le fichier en lignes à écrire. Une table absente du fichier (plans dans une
 * ancienne sauvegarde) est absente du résultat : son contenu actuel sera conservé.
 */
function backupToRows(data: any, current: Snapshot): Partial<Snapshot> {
  if (!isValidBackup(data)) {
    throw new Error('Fichier incompatible : structure invalide.');
  }
  if (typeof data.version === 'number' && data.version > BACKUP_VERSION) {
    throw new Error("Fichier créé par une version plus récente de l'application.");
  }
  if (data.portfolios.length === 0) {
    throw new Error('Fichier invalide : aucun portefeuille trouvé.');
  }
  for (const item of [...data.portfolios, ...data.transactions]) {
    if (!item?.id) throw new Error('Fichier invalide : identifiant manquant.');
  }
  const portfolioIds = new Set(data.portfolios.map((p: Row) => p.id));
  for (const item of [...data.transactions, ...data.positions, ...data.closedPositions]) {
    if (!portfolioIds.has(item?.portfolioId)) {
      throw new Error('Fichier invalide : des lignes pointent vers un portefeuille absent du fichier.');
    }
  }

  const byId = (r: Row) => String(r.id);
  const rows: Partial<Snapshot> = {};

  // createPortfolio n'écrit pas l'ordre d'affichage. S'il est ambigu dans le fichier,
  // on reprend l'ordre du fichier.
  const orders = data.portfolios.map((p: Row) => p.position);
  const ordered = orders.every((o: unknown) => typeof o === 'number') && new Set(orders).size === orders.length;
  rows.portfolios = uniqueBy(
    data.portfolios.map((p: any, i: number) => ({ ...portfolioToRow(p), position: ordered ? p.position : i + 1 })),
    byId, 'les portefeuilles',
  );
  // Ces colonnes peuvent ne pas exister (script supabase/04). Si elles existent, une valeur
  // absente du fichier doit être effacée, pas conservée.
  const hasDividendTax = current.transactions.some(r => 'foreign_tax' in r)
    || data.transactions.some((t: Row) => t.foreignTax != null || t.taxCountry != null);
  rows.transactions = uniqueBy(data.transactions.map((t: any) => {
    const { foreign_tax, tax_country, ...row } = transactionToRow(t);
    return hasDividendTax ? { ...row, foreign_tax: foreign_tax ?? null, tax_country: tax_country ?? null } : row;
  }), byId, 'les transactions');
  rows.closed_positions = uniqueBy(data.closedPositions.map((c: Row) => closedPositionToRow(withId(c) as any)), byId, 'les positions clôturées');

  // Une seule position par (portefeuille, code) : si elle existe déjà, on garde son id
  // actuel, sinon la nouvelle ligne entrerait en conflit avec l'ancienne encore présente.
  const currentIdByKey = new Map(current.positions.map(p => [positionKey(p), p.id]));
  const usedIds = new Set(current.positions.map(p => p.id));
  rows.positions = uniqueBy(data.positions.map((p: Row) => positionToRow(withId(p) as any)), positionKey, 'les positions')
    .map(row => {
      const existing = currentIdByKey.get(positionKey(row));
      if (existing) return { ...row, id: existing };
      return usedIds.has(row.id) ? { ...row, id: crypto.randomUUID() } : row;
    });

  if (data.swingPlans) {
    const plans = data.swingPlans.map(withId);
    // La colonne sale_price peut ne pas exister (voir updateSwingPlanStatus)
    const hasSalePrice = current.swing_plans.some(r => 'sale_price' in r) || plans.some((p: Row) => p.salePrice != null);
    rows.swing_plans = uniqueBy(plans.map((p: any) => ({
      id: p.id,
      ...swingPlanToRow(p),
      ...(hasSalePrice ? { sale_price: p.salePrice ?? null } : {}),
    })), byId, 'les plans swing');
  }
  if (data.ltPlans) {
    rows.lt_plans = uniqueBy(data.ltPlans.map(withId).map((p: any) => ({ id: p.id, ...ltPlanToRow(p) })), byId, 'les plans long terme');
  }
  if (Array.isArray(data.settings)) {
    rows.settings = uniqueBy(
      data.settings.filter((s: Row) => s?.key && s.value != null).map(({ key, value }: Row) => ({ key, value })),
      s => s.key, 'les réglages',
    );
  }

  // undefined → null, pour bien effacer une valeur absente de la sauvegarde
  for (const table of TABLES) {
    rows[table] = rows[table]?.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v ?? null])));
  }
  return rows;
}

/* =========================
   IMPORT DATABASE

   Supabase ne permet pas de transaction depuis le navigateur. Pour ne rien perdre :
   1. on valide le fichier et on lit tout l'état actuel ;
   2. on télécharge une copie de cet état ;
   3. on en garde aussi une copie dans le navigateur (restoreJournal.ts) ;
   4. on écrit toutes les nouvelles lignes, sans rien supprimer ;
   5. on vérifie qu'elles sont en base, puis seulement on retire les anciennes ;
   6. à la moindre erreur, on remet l'état lu en 1.
   Si la page est fermée en cours de route, le retour en arrière est proposé au prochain
   chargement (getPendingRestore / recoverPendingRestore).
========================= */
async function upsertRows(table: Table, rows: Row[]) {
  for (const batch of chunk(rows, 500)) {
    const { error } = await supabase.from(table).upsert(batch);
    if (error) throw error;
  }
}

async function deleteRows(table: Table, ids: string[]) {
  // Lots courts : les identifiants passent dans l'URL
  for (const batch of chunk(ids, 100)) {
    const { error } = await supabase.from(table).delete().in(primaryKey(table), batch);
    if (error) throw error;
  }
}

async function fetchIds(table: Table): Promise<string[]> {
  const pk = primaryKey(table);
  return (await fetchAllRows(table, pk)).map(r => r[pk]);
}

async function assertAllPresent(table: Table, rows: Row[]) {
  const present = new Set(await fetchIds(table));
  if (rows.some(r => !present.has(r[primaryKey(table)]))) {
    throw new Error(`Écriture incomplète dans ${table}.`);
  }
}

/** Supprime les lignes de `table` absentes de `keep`, et vérifie qu'elles sont parties. */
async function deleteOthers(table: Table, keep: Row[]) {
  const pk = primaryKey(table);
  const kept = new Set(keep.map(r => r[pk]));
  const others = async () => (await fetchIds(table)).filter(id => !kept.has(id));
  const extra = await others();
  if (extra.length === 0) return;
  await deleteRows(table, extra);
  if ((await others()).length > 0) throw new Error(`Suppression incomplète dans ${table}.`);
}

async function rollback(snapshot: Snapshot, touched: Table[]) {
  for (const table of touched) await upsertRows(table, snapshot[table]);
  for (const table of touched) await assertAllPresent(table, snapshot[table]);
  for (const table of [...touched].reverse()) await deleteOthers(table, snapshot[table]);
}

const errorMessage = (err: unknown) => (err as { message?: string } | null)?.message || String(err);

export class RestoreError extends Error {
  /** true si les données d'avant l'import sont intactes. */
  dataIntact: boolean;
  constructor(message: string, dataIntact: boolean) {
    super(message);
    this.name = 'RestoreError';
    this.dataIntact = dataIntact;
  }
}

let restoreInProgress = false;

export interface ImportOptions {
  /** Reçoit l'état d'avant l'import. Par défaut : téléchargement d'un fichier. */
  saveSafetyCopy?: (data: unknown) => void | Promise<void>;
  /** Attentes entre deux essais de retour en arrière. */
  retryDelaysMs?: number[];
}

const DEFAULT_RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 20000];
const LOCK_NAME = 'portefeuille-restauration';

/** Un seul import ou retour en arrière à la fois, tous onglets confondus. */
async function withRestoreLock<T>(action: () => Promise<T>): Promise<T> {
  const busy = () => new Error('Un import est déjà en cours.');
  if (restoreInProgress) throw busy();
  restoreInProgress = true;
  try {
    if (!globalThis.navigator?.locks) return await action();
    return await navigator.locks.request(LOCK_NAME, { ifAvailable: true }, async lock => {
      if (!lock) throw busy();
      return action();
    });
  } finally {
    restoreInProgress = false;
  }
}

async function rollbackWithRetries(snapshot: Snapshot, touched: Table[], retryDelaysMs: number[]) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rollback(snapshot, touched);
    } catch (err) {
      console.error('Retour en arrière échoué :', err);
      if (attempt >= retryDelaysMs.length) throw err;
      await new Promise(resolve => setTimeout(resolve, retryDelaysMs[attempt]));
    }
  }
}

/** Un échec ici est sans danger : au pire, le retour en arrière sera proposé pour rien. */
const forgetJournal = () => clearJournal().catch(err => console.error('Copie locale non effacée :', err));

export async function importDatabase(data: any, options: ImportOptions = {}) {
  const {
    saveSafetyCopy = copy => downloadJson(copy, `portfolio-avant-import-${Date.now()}.json`),
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  } = options;

  await withRestoreLock(async () => {
    // --- Rien n'est modifié dans cette partie ---
    if (await readJournal()) {
      // Sinon l'état à moitié importé remplacerait la bonne copie
      throw new Error("Un import précédent a été interrompu. Recharge la page pour remettre tes données d'avant.");
    }
    const snapshot = await fetchSnapshot();
    const target = backupToRows(data, snapshot);
    const touched = TABLES.filter(t => target[t]);

    if (snapshot.portfolios.length > 0) await saveSafetyCopy(snapshotToBackup(snapshot));
    await saveJournal({ startedAt: new Date().toISOString(), tables: touched, snapshot });

    // Réécrire une ligne à l'identique dans chaque table prouve que le retour en arrière
    // sera accepté par la base avant d'en avoir besoin.
    try {
      for (const table of touched) await upsertRows(table, snapshot[table].slice(0, 1));
    } catch (err) {
      await forgetJournal();
      throw err;
    }

    try {
      for (const table of touched) await upsertRows(table, target[table]!);
      for (const table of touched) await assertAllPresent(table, target[table]!);
      // Les réglages absents du fichier sont conservés
      for (const table of [...touched].reverse()) {
        if (table !== 'settings') await deleteOthers(table, target[table]!);
      }
    } catch (cause) {
      console.error('Import interrompu, retour en arrière :', cause);
      try {
        await rollbackWithRetries(snapshot, touched, retryDelaysMs);
      } catch {
        throw new RestoreError(
          `Import interrompu (${errorMessage(cause)}) et retour en arrière impossible. ` +
          "Dès que la connexion est revenue, recharge la page : l'application proposera de remettre tes données d'avant.",
          false,
        );
      }
      await forgetJournal();
      throw new RestoreError(`Import annulé, tes données d'avant sont intactes. Cause : ${errorMessage(cause)}`, true);
    }
    await forgetJournal();
  });
}

/** Import resté inachevé (page fermée, plantage, réseau perdu), ou null. */
export async function getPendingRestore(): Promise<{ startedAt: string } | null> {
  // Import en cours dans un autre onglet : il n'est pas interrompu
  const locks = await globalThis.navigator?.locks?.query();
  if (locks?.held?.some(l => l.name === LOCK_NAME)) return null;
  const journal = await readJournal();
  return journal && { startedAt: journal.startedAt };
}

/** Remet les données d'avant l'import inachevé. En cas d'échec, on peut réessayer. */
export async function recoverPendingRestore(retryDelaysMs = DEFAULT_RETRY_DELAYS_MS): Promise<void> {
  await withRestoreLock(async () => {
    const journal = await readJournal<Snapshot>();
    if (!journal) return;
    await rollbackWithRetries(journal.snapshot, journal.tables as Table[], retryDelaysMs);
    await clearJournal();
  });
}

/** Garde la base telle quelle. Les données d'avant l'import sont d'abord retéléchargées. */
export async function discardPendingRestore(): Promise<void> {
  await withRestoreLock(async () => {
    const journal = await readJournal<Snapshot>();
    if (!journal) return;
    downloadJson(snapshotToBackup(journal.snapshot), `portfolio-avant-import-${Date.now()}.json`);
    await clearJournal();
  });
}

/* =========================
   AUTO BACKUP VERS FICHIER
   (Chrome/Edge uniquement)
========================= */
export async function pickAutoBackupFile() {
  // @ts-ignore
  if (!window.showSaveFilePicker) {
    throw new Error('Sauvegarde automatique non supportée sur ce navigateur. Utilise Chrome ou Edge.');
  }
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  // @ts-ignore
  const handle = await window.showSaveFilePicker({
    suggestedName: `portfolio-auto-backup-${today}.json`,
    types: [{ description: 'Backup JSON', accept: { 'application/json': ['.json'] } }],
  });
  return handle as FileSystemFileHandle;
}

async function writeJsonToFile(fileHandle: FileSystemFileHandle, data: unknown) {
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify(data, null, 2));
  await writable.close();
}

let autoBackupTimer: number | null = null;
let lastWriteAt = 0;

export function startAutoBackupToFile(fileHandle: FileSystemFileHandle, options?: { intervalMs?: number }) {
  stopAutoBackup();
  const intervalMs = options?.intervalMs ?? 5 * 60 * 1000;

  const run = async () => {
    // Ne pas enregistrer un état à moitié restauré
    if (restoreInProgress) return;
    const now = Date.now();
    if (now - lastWriteAt < 3000) return;
    lastWriteAt = now;
    const data = await exportDatabaseData();
    if (restoreInProgress) return;
    await writeJsonToFile(fileHandle, data);
  };

  run().catch(console.error);
  autoBackupTimer = window.setInterval(() => run().catch(console.error), intervalMs);
}

export function stopAutoBackup() {
  if (autoBackupTimer) { clearInterval(autoBackupTimer); autoBackupTimer = null; }
}

/* =========================
   SETTINGS: AUTO BACKUP
   (stocké dans Supabase settings)
========================= */
export async function saveAutoBackupSetting(fileHandle: FileSystemFileHandle) {
  // On ne peut pas sérialiser un FileSystemFileHandle dans Supabase.
  // On stocke juste le flag "enabled" — le handle est regéré à chaque session.
  await setSetting('autoBackupEnabled', 'true');
  // Stocker le handle en mémoire pour la session courante
  _sessionFileHandle = fileHandle;
}

export async function clearAutoBackupSetting() {
  await setSetting('autoBackupEnabled', 'false');
  _sessionFileHandle = null;
}

let _sessionFileHandle: FileSystemFileHandle | null = null;

export async function loadAutoBackupSetting(): Promise<{
  enabled: boolean;
  fileHandle: FileSystemFileHandle | null;
} | null> {
  const { getSetting } = await import('../db');
  const val = await getSetting('autoBackupEnabled');
  // Le fileHandle n'est pas persistable — il faut re-demander la permission à chaque session
  return {
    enabled: val === 'true',
    fileHandle: _sessionFileHandle,
  };
}