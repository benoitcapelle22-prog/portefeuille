-- ÉTAPE 4 — FERMER L'ACCÈS PUBLIC
-- À exécuter seulement quand la nouvelle version est en ligne et que la connexion fonctionne.
-- Aucune donnée n'est modifiée. Les anciennes règles d'accès de ces tables sont supprimées :
-- garder d'abord une copie du résultat de 01_controle_acces.sql.
begin;

do $$
declare
  t text;
  p record;
  proprietaire uuid;
begin
  if (select count(*) from auth.users) <> 1 then
    raise exception 'Il faut exactement 1 utilisateur dans Authentication > Users. Rien n''a été modifié.';
  end if;
  select id into proprietaire from auth.users where last_sign_in_at is not null;
  if proprietaire is null then
    raise exception 'Le propriétaire ne s''est encore jamais connecté. Rien n''a été modifié.';
  end if;

  foreach t in array array['portfolios', 'transactions', 'positions', 'closed_positions',
                           'settings', 'swing_plans', 'lt_plans', 'daily_prices'] loop
    if not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = t and policyname = 'proprietaire_acces'
        and qual like '%' || proprietaire || '%'
    ) then
      raise exception 'Règle du propriétaire absente ou périmée sur % : relancer 02_autoriser_proprietaire.sql. Rien n''a été modifié.', t;
    end if;

    for p in select policyname from pg_policies
             where schemaname = 'public' and tablename = t and policyname <> 'proprietaire_acces' loop
      execute format('drop policy %I on public.%I', p.policyname, t);
    end loop;

    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, public', t);
  end loop;
end $$;

commit;
