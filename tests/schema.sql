-- Schéma de TEST, reconstitué à partir de src/app/db.ts. Ne pas exécuter sur la base réelle.
create table portfolios (
  id uuid primary key, name text not null, category text, currency text, code text, fees jsonb,
  cash numeric default 0, position integer default 0, max_risk_percent numeric, created_at timestamptz default now()
);
create table transactions (
  id uuid primary key, portfolio_id uuid not null references portfolios(id) on delete cascade,
  date text not null, code text, name text, type text, quantity numeric, unit_price numeric,
  fees numeric, tff numeric, currency text, conversion_rate numeric, tax numeric, sector text,
  portfolio_to_eur_rate numeric, foreign_tax numeric, tax_country text, created_at timestamptz default now()
);
create table positions (
  id uuid primary key, portfolio_id uuid not null references portfolios(id) on delete cascade,
  code text not null, name text, quantity numeric, total_cost numeric, pru numeric, currency text,
  stop_loss numeric, manual_current_price numeric, sector text, unique (portfolio_id, code)
);
create table closed_positions (
  id uuid primary key, portfolio_id uuid not null references portfolios(id) on delete cascade,
  code text, name text, purchase_date text, sale_date text, quantity numeric, pru numeric,
  average_sale_price numeric, total_purchase numeric, total_sale numeric, gain_loss numeric,
  gain_loss_percent numeric, dividends numeric, sector text
);
create table swing_plans (
  id uuid primary key, date text, validity_date text, code text, name text, quantity numeric,
  limit_price numeric, stop_price numeric, risk_amount numeric, tp1 numeric, apd numeric,
  status text, notes text, sale_price numeric, created_at timestamptz default now()
);
create table lt_plans (
  id uuid primary key, date text, code text, name text, sector text,
  buy_zone_1_low numeric, buy_zone_1_high numeric, buy_zone_1_target numeric,
  buy_zone_2_low numeric, buy_zone_2_high numeric, buy_zone_2_target numeric,
  buy_zone_3_low numeric, buy_zone_3_high numeric, buy_zone_3_target numeric,
  close_price numeric, purchased_zone integer default 0
);
create table settings (key text primary key, value text);
