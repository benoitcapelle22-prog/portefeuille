-- ÉTAPE 2 — AUTORISER LE PROPRIÉTAIRE (n'interdit rien, l'application en place continue de marcher)
-- Prérequis : inscriptions désactivées et exactement un utilisateur dans Authentication > Users.
-- Peut être relancé sans risque, par exemple si l'utilisateur a été recréé.
begin;

do $$
declare
  t text;
  proprietaire uuid;
  nb integer;
begin
  select count(*) into nb from auth.users;
  if nb <> 1 then
    raise exception 'Il faut exactement 1 utilisateur dans Authentication > Users (trouvés : %). Rien n''a été modifié.', nb;
  end if;
  select id into proprietaire from auth.users;

  foreach t in array array['portfolios', 'transactions', 'positions', 'closed_positions',
                           'settings', 'swing_plans', 'lt_plans', 'daily_prices'] loop
    if to_regclass('public.' || t) is null then
      raise exception 'Table public.% introuvable. Rien n''a été modifié.', t;
    end if;
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
    execute format('drop policy if exists proprietaire_acces on public.%I', t);
    execute format(
      'create policy proprietaire_acces on public.%I for all to authenticated '
      'using ((select auth.uid()) = %L::uuid) with check ((select auth.uid()) = %L::uuid)',
      t, proprietaire, proprietaire);
  end loop;
  -- Nécessaire si une table numérote ses lignes avec une séquence
  grant usage, select on all sequences in schema public to authenticated, service_role;
end $$;

commit;
