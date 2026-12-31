/**
 * db.ts — Couche d'accès aux données via Supabase
 * Remplace Dexie/IndexedDB. Même interface publique pour limiter les changements
 * dans le reste de l'application.
 */

import { supabase } from './supabase';
import { Portfolio } from './components/PortfolioSelector';
import { Transaction } from './components/TransactionForm';
import { Position } from './components/CurrentPositions';
import { ClosedPosition } from './components/ClosedPositions';

// ============================================================
// TYPES DB (camelCase côté app ↔ snake_case côté Supabase)
// ============================================================

export interface DBTransaction extends Omit<Transaction, 'portfolioCode'> {
  portfolioId: string;
}

export interface DBPosition extends Omit<Position, 'portfolioCode'> {
  id?: string;
  portfolioId: string;
}

export interface DBClosedPosition extends Omit<ClosedPosition, 'portfolioCode'> {
  id?: string;
  portfolioId: string;
}

export interface Setting {
  key: string;
  value: string;
}

// ============================================================
// MAPPERS snake_case → camelCase
// ============================================================

export function mapTransaction(row: any): DBTransaction {
  return {
    id: row.id,
    portfolioId: row.portfolio_id,
    date: row.date,
    code: row.code,
    name: row.name,
    type: row.type,
    quantity: Number(row.quantity),
    unitPrice: Number(row.unit_price),
    fees: Number(row.fees ?? 0),
    tff: Number(row.tff ?? 0),
    currency: row.currency,
    conversionRate: Number(row.conversion_rate ?? 1),
    tax: Number(row.tax ?? 0),
    sector: row.sector,
    portfolioToEurRate: row.portfolio_to_eur_rate != null ? Number(row.portfolio_to_eur_rate) : undefined,
    foreignTax: row.foreign_tax != null ? Number(row.foreign_tax) : row.foreign_tax,
    taxCountry: row.tax_country,
  };
}

export function mapPosition(row: any): DBPosition {
  return {
    id: row.id,
    portfolioId: row.portfolio_id,
    code: row.code,
    name: row.name,
    quantity: Number(row.quantity),
    totalCost: Number(row.total_cost),
    pru: Number(row.pru),
    currency: row.currency,
    stopLoss: row.stop_loss !== null ? Number(row.stop_loss) : undefined,
    manualCurrentPrice: row.manual_current_price !== null ? Number(row.manual_current_price) : undefined,
    sector: row.sector,
  };
}

export function mapClosedPosition(row: any): DBClosedPosition {
  return {
    id: row.id,
    portfolioId: row.portfolio_id,
    code: row.code,
    name: row.name,
    purchaseDate: row.purchase_date,
    saleDate: row.sale_date,
    quantity: Number(row.quantity),
    pru: Number(row.pru),
    averageSalePrice: Number(row.average_sale_price),
    totalPurchase: Number(row.total_purchase),
    totalSale: Number(row.total_sale),
    gainLoss: Number(row.gain_loss),
    gainLossPercent: Number(row.gain_loss_percent),
    dividends: Number(row.dividends ?? 0),
    sector: row.sector,
  };
}

export function mapPortfolio(row: any): Portfolio {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    currency: row.currency,
    code: row.code,
    fees: typeof row.fees === 'string' ? JSON.parse(row.fees) : (row.fees ?? { defaultFeesPercent: 0, defaultFeesMin: 0, defaultTFF: 0 }),
    cash: Number(row.cash ?? 0),
    position: row.position ?? 0,
    maxRiskPercent: row.max_risk_percent != null ? Number(row.max_risk_percent) : undefined,
  };
}

// ============================================================
// PORTFOLIOS
// ============================================================

export async function getPortfolios(): Promise<Portfolio[]> {
  const { data, error } = await supabase.from('portfolios').select('*').order('position').order('created_at');
  if (error) throw error;
  return (data ?? []).map(mapPortfolio);
}

export async function updatePortfoliosOrder(orderedIds: string[]): Promise<void> {
  for (let i = 0; i < orderedIds.length; i++) {
    await supabase.from('portfolios').update({ position: i + 1 }).eq('id', orderedIds[i]);
  }
}

export function portfolioToRow(portfolio: Portfolio) {
  return {
    id: portfolio.id,
    name: portfolio.name,
    category: portfolio.category,
    currency: portfolio.currency,
    code: portfolio.code,
    fees: portfolio.fees,
    cash: portfolio.cash ?? 0,
    max_risk_percent: portfolio.maxRiskPercent ?? null,
  };
}

export async function createPortfolio(portfolio: Portfolio): Promise<void> {
  const { error } = await supabase.from('portfolios').insert(portfolioToRow(portfolio));
  if (error) throw error;
}

export async function updatePortfolio(id: string, updates: Partial<Portfolio>): Promise<void> {
  const row: any = {};
  if (updates.name !== undefined) row.name = updates.name;
  if (updates.category !== undefined) row.category = updates.category;
  if (updates.currency !== undefined) row.currency = updates.currency;
  if (updates.code !== undefined) row.code = updates.code;
  if (updates.fees !== undefined) row.fees = updates.fees;
  if (updates.cash !== undefined) row.cash = updates.cash;
  if (updates.maxRiskPercent !== undefined) row.max_risk_percent = updates.maxRiskPercent ?? null;

  const { error } = await supabase.from('portfolios').update(row).eq('id', id);
  if (error) throw error;
}

export async function deletePortfolio(id: string): Promise<void> {
  // Les transactions/positions sont supprimées en cascade (ON DELETE CASCADE)
  const { error } = await supabase.from('portfolios').delete().eq('id', id);
  if (error) throw error;
}

// ============================================================
// TRANSACTIONS
// ============================================================

export async function getTransactions(portfolioId?: string): Promise<DBTransaction[]> {
  const PAGE_SIZE = 1000;
  let allRows: any[] = [];
  let from = 0;

  while (true) {
    let query = supabase
      .from('transactions')
      .select('*')
      .order('date')
      .order('id') // ordre stable : sans lui, une ligne peut manquer ou se répéter entre deux pages
      .range(from, from + PAGE_SIZE - 1);

    if (portfolioId) query = query.eq('portfolio_id', portfolioId);

    const { data, error } = await query;
    if (error) throw error;

    allRows = allRows.concat(data ?? []);

    if (!data || data.length < PAGE_SIZE) break;

    from += PAGE_SIZE;
  }

  return allRows.map(mapTransaction);
}

/** Colonnes du script supabase/04 : omises tant qu'elles n'existent pas, sinon la base refuserait la ligne. */
export function dividendTaxToRow(tx: Pick<DBTransaction, 'foreignTax' | 'taxCountry'>) {
  return {
    ...(tx.foreignTax !== undefined ? { foreign_tax: tx.foreignTax } : {}),
    ...(tx.taxCountry !== undefined ? { tax_country: tx.taxCountry } : {}),
  };
}

export async function addTransaction(tx: DBTransaction): Promise<void> {
  const { error } = await supabase.from('transactions').insert({
    id: tx.id,
    portfolio_id: tx.portfolioId,
    date: tx.date,
    code: tx.code,
    name: tx.name,
    type: tx.type,
    quantity: tx.quantity,
    unit_price: tx.unitPrice,
    fees: tx.fees ?? 0,
    tff: tx.tff ?? 0,
    currency: tx.currency,
    conversion_rate: tx.conversionRate ?? 1,
    tax: tx.tax ?? 0,
    sector: tx.sector,
    portfolio_to_eur_rate: tx.portfolioToEurRate ?? null,
    ...dividendTaxToRow(tx),
  });
  if (error) throw error;
}

export function transactionToRow(tx: DBTransaction) {
  return {
    id: tx.id,
    portfolio_id: tx.portfolioId,
    date: tx.date,
    code: tx.code,
    name: tx.name,
    type: tx.type,
    quantity: tx.quantity,
    unit_price: tx.unitPrice,
    fees: tx.fees ?? 0,
    tff: tx.tff ?? 0,
    currency: tx.currency,
    conversion_rate: tx.conversionRate ?? 1,
    tax: tx.tax ?? 0,
    sector: tx.sector,
    portfolio_to_eur_rate: tx.portfolioToEurRate ?? null,
    ...dividendTaxToRow(tx),
  };
}

export async function bulkAddTransactions(txs: DBTransaction[]): Promise<void> {
  if (txs.length === 0) return;
  const rows = txs.map(transactionToRow);
  const { error } = await supabase.from('transactions').insert(rows);
  if (error) throw error;
}

export async function deleteTransactionsByPortfolio(portfolioId: string): Promise<void> {
  const { error } = await supabase.from('transactions').delete().eq('portfolio_id', portfolioId);
  if (error) throw error;
}

export async function deleteTransaction(id: string): Promise<void> {
  const { error } = await supabase.from('transactions').delete().eq('id', id);
  if (error) throw error;
}

// ============================================================
// POSITIONS
// ============================================================

export async function getPositions(portfolioId?: string): Promise<DBPosition[]> {
  let query = supabase.from('positions').select('*');
  if (portfolioId) query = query.eq('portfolio_id', portfolioId);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(mapPosition);
}

export async function upsertPosition(pos: DBPosition): Promise<void> {
  const { error } = await supabase.from('positions').upsert({
    id: pos.id ?? crypto.randomUUID(),
    portfolio_id: pos.portfolioId,
    code: pos.code,
    name: pos.name,
    quantity: pos.quantity,
    total_cost: pos.totalCost,
    pru: pos.pru,
    currency: pos.currency,
    stop_loss: pos.stopLoss ?? null,
    manual_current_price: pos.manualCurrentPrice ?? null,
    sector: pos.sector,
  }, { onConflict: 'portfolio_id,code' });
  if (error) throw error;
}

export async function updatePositionQuantityAndCost(
  portfolioId: string, code: string,
  quantity: number, totalCost: number, pru: number
): Promise<void> {
  const { error } = await supabase.from('positions')
    .update({ quantity, total_cost: totalCost, pru })
    .eq('portfolio_id', portfolioId)
    .eq('code', code);
  if (error) throw error;
}

export async function updatePositionStopLoss(portfolioId: string, code: string, stopLoss: number | undefined): Promise<void> {
  const { error } = await supabase
    .from('positions')
    .update({ stop_loss: stopLoss ?? null })
    .eq('portfolio_id', portfolioId)
    .eq('code', code);
  if (error) throw error;
}

export async function updatePositionSector(portfolioId: string, code: string, sector: string | undefined): Promise<void> {
  const { error } = await supabase
    .from('positions')
    .update({ sector: sector ?? null })
    .eq('portfolio_id', portfolioId)
    .eq('code', code);
  if (error) throw error;
}

export async function updatePositionManualPrice(portfolioId: string, code: string, manualCurrentPrice: number | undefined): Promise<void> {
  const { error } = await supabase
    .from('positions')
    .update({ manual_current_price: manualCurrentPrice ?? null })
    .eq('portfolio_id', portfolioId)
    .eq('code', code);
  if (error) throw error;
}

export function positionToRow(pos: DBPosition) {
  return {
    id: pos.id ?? crypto.randomUUID(),
    portfolio_id: pos.portfolioId,
    code: pos.code,
    name: pos.name,
    quantity: pos.quantity,
    total_cost: pos.totalCost,
    pru: pos.pru,
    currency: pos.currency,
    stop_loss: pos.stopLoss ?? null,
    manual_current_price: pos.manualCurrentPrice ?? null,
    sector: pos.sector,
  };
}

export async function bulkUpsertPositions(positions: DBPosition[]): Promise<void> {
  if (positions.length === 0) return;
  const rows = positions.map(positionToRow);
  const { error } = await supabase.from('positions').upsert(rows, { onConflict: 'portfolio_id,code' });
  if (error) throw error;
}

export async function deletePositionsByPortfolio(portfolioId: string): Promise<void> {
  const { error } = await supabase.from('positions').delete().eq('portfolio_id', portfolioId);
  if (error) throw error;
}

export async function deletePosition(portfolioId: string, code: string): Promise<void> {
  const { error } = await supabase.from('positions').delete()
    .eq('portfolio_id', portfolioId)
    .eq('code', code);
  if (error) throw error;
}

// ============================================================
// CLOSED POSITIONS
// ============================================================

export async function getClosedPositions(portfolioId?: string): Promise<DBClosedPosition[]> {
  const PAGE_SIZE = 1000;
  const allRows: any[] = [];

  while (true) {
    let query = supabase.from('closed_positions').select('*').order('sale_date').order('id')
      .range(allRows.length, allRows.length + PAGE_SIZE - 1);
    if (portfolioId) query = query.eq('portfolio_id', portfolioId);
    const { data, error } = await query;
    if (error) throw error;
    allRows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }

  return allRows.map(mapClosedPosition);
}

export async function addClosedPosition(cp: DBClosedPosition): Promise<void> {
  const { error } = await supabase.from('closed_positions').insert({
    id: cp.id ?? crypto.randomUUID(),
    portfolio_id: cp.portfolioId,
    code: cp.code,
    name: cp.name,
    purchase_date: cp.purchaseDate,
    sale_date: cp.saleDate,
    quantity: cp.quantity,
    pru: cp.pru,
    average_sale_price: cp.averageSalePrice,
    total_purchase: cp.totalPurchase,
    total_sale: cp.totalSale,
    gain_loss: cp.gainLoss,
    gain_loss_percent: cp.gainLossPercent,
    dividends: cp.dividends ?? 0,
    sector: cp.sector,
  });
  if (error) throw error;
}

export function closedPositionToRow(cp: DBClosedPosition) {
  return {
    id: cp.id ?? crypto.randomUUID(),
    portfolio_id: cp.portfolioId,
    code: cp.code,
    name: cp.name,
    purchase_date: cp.purchaseDate,
    sale_date: cp.saleDate,
    quantity: cp.quantity,
    pru: cp.pru,
    average_sale_price: cp.averageSalePrice,
    total_purchase: cp.totalPurchase,
    total_sale: cp.totalSale,
    gain_loss: cp.gainLoss,
    gain_loss_percent: cp.gainLossPercent,
    dividends: cp.dividends ?? 0,
    sector: cp.sector,
  };
}

export async function bulkAddClosedPositions(cps: DBClosedPosition[]): Promise<void> {
  if (cps.length === 0) return;
  const rows = cps.map(closedPositionToRow);
  const { error } = await supabase.from('closed_positions').insert(rows);
  if (error) throw error;
}

export async function deleteClosedPositionsByIds(ids: string[]): Promise<void> {
  const CHUNK_SIZE = 100; // par lots, pour ne pas dépasser la longueur d'URL autorisée
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const { error } = await supabase.from('closed_positions').delete().in('id', ids.slice(i, i + CHUNK_SIZE));
    if (error) throw error;
  }
}

export async function deleteClosedPositionsByPortfolio(portfolioId: string): Promise<void> {
  const { error } = await supabase.from('closed_positions').delete().eq('portfolio_id', portfolioId);
  if (error) throw error;
}

// ============================================================
// SETTINGS
// ============================================================

export async function getSetting(key: string): Promise<string | null> {
  const { data, error } = await supabase.from('settings').select('value').eq('key', key).maybeSingle();
  if (error) return null;
  return data?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const { error } = await supabase.from('settings').upsert({ key, value });
  if (error) throw error;
}

export async function getCurrentPortfolioId(): Promise<string | null> {
  return getSetting('currentPortfolioId');
}

export async function setCurrentPortfolioId(portfolioId: string): Promise<void> {
  return setSetting('currentPortfolioId', portfolioId);
}

export async function getAllSettings(): Promise<Setting[]> {
  const { data, error } = await supabase.from('settings').select('*').limit(100000);
  if (error) throw error;
  return data ?? [];
}

// ============================================================
// SWING PLANS
// ============================================================

import { SwingPlanEntry } from './components/SwingPlanDialog';

export function mapSwingPlan(row: any): SwingPlanEntry {
  return {
    id: row.id,
    date: row.date,
    validityDate: row.validity_date,
    code: row.code,
    name: row.name,
    quantity: Number(row.quantity),
    limitPrice: Number(row.limit_price),
    stopPrice: Number(row.stop_price),
    riskAmount: Number(row.risk_amount),
    tp1: row.tp1 != null ? Number(row.tp1) : null,
    apd: row.apd != null ? Number(row.apd) : null,
    status: row.status,
    notes: row.notes ?? null,
    salePrice: row.sale_price != null ? Number(row.sale_price) : null,
  };
}

export async function getSwingPlans(): Promise<SwingPlanEntry[]> {
  const { data, error } = await supabase.from('swing_plans').select('*').order('date', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(mapSwingPlan);
}

export function swingPlanToRow(plan: SwingPlanEntry) {
  return {
    date: plan.date,
    validity_date: plan.validityDate,
    code: plan.code,
    name: plan.name,
    quantity: plan.quantity,
    limit_price: plan.limitPrice,
    stop_price: plan.stopPrice,
    risk_amount: plan.riskAmount,
    tp1: plan.tp1 ?? null,
    apd: plan.apd ?? null,
    status: plan.status,
    notes: plan.notes ?? null,
  };
}

export async function addSwingPlan(plan: SwingPlanEntry): Promise<void> {
  const { error } = await supabase.from('swing_plans').insert({ id: crypto.randomUUID(), ...swingPlanToRow(plan) });
  if (error) throw error;
}

export async function updateSwingPlanStatus(id: string, status: SwingPlanEntry['status'], salePrice?: number): Promise<void> {
  const { error } = await supabase.from('swing_plans').update({ status }).eq('id', id);
  if (error) throw error;
  if (salePrice !== undefined) {
    // Best-effort : ignore si la colonne sale_price n'existe pas encore (migration non exécutée)
    await supabase.from('swing_plans').update({ sale_price: salePrice }).eq('id', id);
  }
}

export async function updateSwingPlan(plan: SwingPlanEntry): Promise<void> {
  const { error } = await supabase.from('swing_plans').update({
    date: plan.date,
    validity_date: plan.validityDate,
    code: plan.code,
    name: plan.name,
    quantity: plan.quantity,
    limit_price: plan.limitPrice,
    stop_price: plan.stopPrice,
    risk_amount: plan.riskAmount,
    tp1: plan.tp1 ?? null,
    apd: plan.apd ?? null,
  }).eq('id', plan.id!);
  if (error) throw error;
}

export async function updateSwingPlanNotes(id: string, notes: string | null): Promise<void> {
  const { error } = await supabase.from('swing_plans').update({ notes: notes ?? null }).eq('id', id);
  if (error) throw error;
}

export async function deleteSwingPlan(id: string): Promise<void> {
  const { error } = await supabase.from('swing_plans').delete().eq('id', id);
  if (error) throw error;
}

// ============================================================
// LT PLANS
// ============================================================

import { LTPlanEntry } from './components/LTPlanDialog';

export function mapLTPlan(row: any): LTPlanEntry {
  const n = (v: any) => v != null ? Number(v) : null;
  return {
    id: row.id,
    date: row.date,
    code: row.code,
    name: row.name,
    sector: row.sector ?? null,
    buyZone1Low: n(row.buy_zone_1_low),
    buyZone1High: n(row.buy_zone_1_high),
    buyZone1Target: n(row.buy_zone_1_target),
    buyZone2Low: n(row.buy_zone_2_low),
    buyZone2High: n(row.buy_zone_2_high),
    buyZone2Target: n(row.buy_zone_2_target),
    buyZone3Low: n(row.buy_zone_3_low),
    buyZone3High: n(row.buy_zone_3_high),
    buyZone3Target: n(row.buy_zone_3_target),
    closePrice: n(row.close_price),
    purchasedZone: row.purchased_zone != null ? Number(row.purchased_zone) : 0,
  };
}

export async function getLTPlans(): Promise<LTPlanEntry[]> {
  const { data, error } = await supabase.from('lt_plans').select('*').order('date', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(mapLTPlan);
}

export function ltPlanToRow(plan: LTPlanEntry) {
  return {
    date: plan.date,
    code: plan.code,
    name: plan.name,
    sector: plan.sector ?? null,
    buy_zone_1_low: plan.buyZone1Low ?? null,
    buy_zone_1_high: plan.buyZone1High ?? null,
    buy_zone_1_target: plan.buyZone1Target ?? null,
    buy_zone_2_low: plan.buyZone2Low ?? null,
    buy_zone_2_high: plan.buyZone2High ?? null,
    buy_zone_2_target: plan.buyZone2Target ?? null,
    buy_zone_3_low: plan.buyZone3Low ?? null,
    buy_zone_3_high: plan.buyZone3High ?? null,
    buy_zone_3_target: plan.buyZone3Target ?? null,
    close_price: plan.closePrice ?? null,
    purchased_zone: plan.purchasedZone ?? 0,
  };
}

export async function addLTPlan(plan: LTPlanEntry): Promise<void> {
  const { error } = await supabase.from('lt_plans').insert({ id: crypto.randomUUID(), ...ltPlanToRow(plan) });
  if (error) throw error;
}

export async function updateLTPlan(plan: LTPlanEntry): Promise<void> {
  const { error } = await supabase.from('lt_plans').update({
    date: plan.date,
    code: plan.code,
    name: plan.name,
    sector: plan.sector ?? null,
    buy_zone_1_low: plan.buyZone1Low ?? null,
    buy_zone_1_high: plan.buyZone1High ?? null,
    buy_zone_1_target: plan.buyZone1Target ?? null,
    buy_zone_2_low: plan.buyZone2Low ?? null,
    buy_zone_2_high: plan.buyZone2High ?? null,
    buy_zone_2_target: plan.buyZone2Target ?? null,
    buy_zone_3_low: plan.buyZone3Low ?? null,
    buy_zone_3_high: plan.buyZone3High ?? null,
    buy_zone_3_target: plan.buyZone3Target ?? null,
    close_price: plan.closePrice ?? null,
    purchased_zone: plan.purchasedZone ?? 0,
  }).eq('id', plan.id!);
  if (error) throw error;
}

export async function updateLTPlanPurchasedZone(id: string, purchasedZone: number): Promise<void> {
  const { error } = await supabase.from('lt_plans').update({ purchased_zone: purchasedZone }).eq('id', id);
  if (error) throw error;
}

export async function deleteLTPlan(id: string): Promise<void> {
  const { error } = await supabase.from('lt_plans').delete().eq('id', id);
  if (error) throw error;
}