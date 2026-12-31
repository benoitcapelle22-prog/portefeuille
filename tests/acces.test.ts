/** Scripts supabase/*.sql exécutés sur un Postgres embarqué qui imite les rôles de Supabase. */
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { beforeEach, expect, it } from 'vitest';

const sql = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const CHECK = sql('../supabase/01_controle_acces.sql');
const ALLOW = sql('../supabase/02_autoriser_proprietaire.sql');
const CLOSE = sql('../supabase/03_fermer_acces_public.sql');
const OWNER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
let db: PGlite;

async function as<T>(role: string, uid: string, query: string): Promise<T[]> {
  await db.exec(`select set_config('test.uid', '${uid}', false); set role ${role}`);
  try { return (await db.query<T>(query)).rows; } finally { await db.exec('reset role'); }
}
const count = async (role: string, uid = '') =>
  (await as<{ n: number }>(role, uid, 'select count(*)::int as n from portfolios'))[0].n;

beforeEach(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, last_sign_in_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;`);
  await db.exec(sql('./schema.sql'));
  await db.exec(`
    create table daily_prices (id serial primary key, symbol text, date text, close numeric, provider text, unique (symbol, date));
    grant all on all tables in schema public to anon, authenticated, service_role;
    create policy ouvert on portfolios for all to public using (true) with check (true);
    insert into portfolios (id, name) values (gen_random_uuid(), 'P');`);
}, 60000);

it('les scripts refusent de s’exécuter sans utilisateur, ou avant sa première connexion', async () => {
  await expect(db.exec(ALLOW)).rejects.toThrow(/exactement 1 utilisateur/);
  await db.exec('rollback');
  await db.exec(`insert into auth.users values ('${OWNER}', null)`);
  await db.exec(ALLOW);
  expect(await count('anon')).toBe(1); // l'étape 2 ne coupe rien
  await expect(db.exec(CLOSE)).rejects.toThrow(/jamais connecté/);
  await db.exec('rollback');
  expect(await count('anon')).toBe(1);
});

it('après fermeture, seuls le propriétaire et le serveur ont accès', async () => {
  await db.exec(`insert into auth.users values ('${OWNER}', now())`);
  await db.exec(ALLOW);
  await db.exec(CLOSE);

  await expect(count('anon')).rejects.toThrow(/permission denied/);
  expect(await count('authenticated', OTHER)).toBe(0);
  expect(await count('authenticated', OWNER)).toBe(1);
  expect(await count('service_role')).toBe(1);
  await as('authenticated', OWNER, `insert into daily_prices (symbol, date, close) values ('A', '2024-01-01', 1)
    on conflict (symbol, date) do update set close = excluded.close`);
  await expect(as('authenticated', OTHER, `insert into portfolios (id, name) values (gen_random_uuid(), 'X')`))
    .rejects.toThrow(/row-level security/);

  const results = await db.exec(CHECK);
  const verdicts = results.at(-1)!.rows.map((r: any) => r.verdict);
  expect(verdicts).toHaveLength(8);
  expect(new Set(verdicts)).toEqual(new Set(['FERMÉ aux visiteurs']));
});
