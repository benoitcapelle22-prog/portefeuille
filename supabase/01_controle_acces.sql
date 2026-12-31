-- ÉTAPE 1 — CONTRÔLE (lecture seule)
-- Lit uniquement le catalogue PostgreSQL : aucune donnée du portefeuille n'est lue ni modifiée.
-- À exécuter dans Supabase > SQL Editor. Une ligne par table, vue ou fonction exposée.
with droits as (
  select c.oid, c.relname, c.relkind, c.relrowsecurity, c.reloptions,
         concat_ws(', ',
           case when has_any_column_privilege('anon', c.oid, 'select') then 'lecture' end,
           case when has_any_column_privilege('anon', c.oid, 'insert') then 'ajout' end,
           case when has_any_column_privilege('anon', c.oid, 'update') then 'modification' end,
           case when has_table_privilege('anon', c.oid, 'delete') then 'suppression' end
         ) as droits_anon
  from pg_class c
  where c.relnamespace = 'public'::regnamespace
    and c.relkind in ('r', 'p', 'v', 'm', 'f')
),
regles as (
  select tablename,
         string_agg(format('%s [%s, %s, %s] using=%s check=%s',
           policyname, permissive, cmd, array_to_string(roles, '+'),
           coalesce(qual, '-'), coalesce(with_check, '-')), E'\n' order by policyname) as detail,
         bool_or(permissive = 'PERMISSIVE' and roles && array['public', 'anon']::name[]) as vise_anon
  from pg_policies
  where schemaname = 'public'
  group by tablename
)
select case d.relkind when 'v' then 'vue' when 'm' then 'vue matérialisée' else 'table' end as type,
       d.relname::text as nom,
       case when d.relkind in ('r', 'p') then d.relrowsecurity::text else 'sans objet' end as rls_active,
       coalesce(nullif(d.droits_anon, ''), 'aucun') as droits_anon,
       case
         when d.droits_anon = '' then 'FERMÉ aux visiteurs'
         when d.relkind not in ('r', 'p') then 'À EXAMINER : les vues peuvent contourner la RLS'
         when not d.relrowsecurity then 'OUVERT À TOUS : RLS désactivée'
         when r.vise_anon then 'OUVERT selon les règles : voir la colonne regles'
         else 'FERMÉ aux visiteurs'
       end as verdict,
       coalesce(r.detail, 'aucune') as regles
from droits d
left join regles r on r.tablename = d.relname
union all
select 'fonction', p.oid::regprocedure::text, 'sans objet', 'exécution',
       'À EXAMINER : fonction SECURITY DEFINER appelable sans connexion', '-'
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prosecdef
  and has_function_privilege('anon', p.oid, 'execute')
order by 1 desc, 2;
