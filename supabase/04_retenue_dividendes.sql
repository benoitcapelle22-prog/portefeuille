-- v4.31 : retenue étrangère et pays des dividendes (vue « Fiscal France »).
-- Ajoute deux colonnes vides. Aucune donnée existante n'est modifiée ; relançable sans risque.
-- À exécuter dans Supabase > SQL Editor, d'abord sur la base de test PTF-dev.
alter table public.transactions
  add column if not exists foreign_tax numeric,
  add column if not exists tax_country text;

-- L'API de Supabase prend en compte les nouvelles colonnes tout de suite.
notify pgrst, 'reload schema';

-- Contrôle : doit afficher deux lignes.
select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'transactions' and column_name in ('foreign_tax', 'tax_country');
