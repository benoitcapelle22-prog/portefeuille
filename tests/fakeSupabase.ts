/**
 * Fausse API Supabase : traduit les requêtes REST utilisées par l'application en SQL
 * sur un Postgres embarqué (PGlite). Aucun accès réseau, donc aucun risque pour la base réelle.
 */
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MAX_ROWS = 1000; // plafond par réponse, comme Supabase
const ident = (s: string) => `"${s.replace(/"/g, '')}"`;

export async function createFakeSupabase() {
  const db = new PGlite();
  await db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

  async function handle(url: URL, method: string, body: any) {
    const table = ident(url.pathname.split('/').pop()!);
    const where: string[] = [];
    const params: unknown[] = [];
    let order = '', limit = MAX_ROWS, select = '*';
    for (const [k, v] of url.searchParams) {
      if (k === 'select') select = v === '*' ? '*' : v.split(',').map(ident).join(',');
      else if (k === 'limit') limit = Math.min(MAX_ROWS, Number(v));
      else if (k === 'order') order = ` order by ${v.split(',').map(o => ident(o.split('.')[0])).join(',')}`;
      else if (k === 'columns') continue;
      else {
        const [, op, value] = v.match(/^(gt|in)\.(.*)$/s) ?? [];
        if (!op) throw new Error(`Filtre non géré : ${k}=${v}`);
        params.push(op === 'in' ? value.slice(1, -1).split(',').map(x => x.replace(/^"|"$/g, '')) : value);
        where.push(op === 'in' ? `${ident(k)}::text = any($${params.length})` : `${ident(k)} > $${params.length}`);
      }
    }
    const filter = where.length ? ` where ${where.join(' and ')}` : '';

    if (method === 'GET') {
      const res = await db.query<{ j: string }>(
        `select coalesce(json_agg(t), '[]')::text as j from (select ${select} from ${table}${filter}${order} limit ${limit}) t`, params);
      return res.rows[0].j;
    }
    if (method === 'DELETE') {
      if (!filter) throw new Error('DELETE sans filtre');
      await db.query(`delete from ${table}${filter}`, params);
      return null;
    }
    const cols = [...new Set((body as object[]).flatMap(r => Object.keys(r)))];
    const pk = url.pathname.endsWith('/settings') ? 'key' : 'id';
    await db.query(
      `insert into ${table} (${cols.map(ident)}) select ${cols.map(ident)} from json_populate_recordset(null::${table}, $1::text::json)
       on conflict (${pk}) do update set ${cols.map(c => `${ident(c)} = excluded.${ident(c)}`)}`, [JSON.stringify(body)]);
    return null;
  }

  return async (input: any, init: any = {}) => {
    try {
      const out = await handle(new URL(String(input)), init.method ?? 'GET', init.body ? JSON.parse(init.body) : undefined);
      return new Response(out, { status: out === null ? 204 : 200, headers: { 'content-type': 'application/json' } });
    } catch (e: any) {
      return new Response(JSON.stringify({ message: e.message, code: e.code }), { status: 400 });
    }
  };
}
