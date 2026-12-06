import { Transaction } from '../types';
import { getLocalDateString } from '../context/AppContext';
import { PaguyubanIuranArrearsSummary } from './iuran';

export function getTransactionDateStr(t: Pick<Transaction, 'date' | 'timestamp'>): string {
  const raw = String(t.date || '').trim();
  if (raw) {
    const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
      const [, y, m, d] = isoMatch;
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }
  if (t.timestamp && Number.isFinite(t.timestamp)) {
    return getLocalDateString(new Date(t.timestamp));
  }
  return '';
}

export function getTransactionMonthKey(t: Pick<Transaction, 'date' | 'timestamp'>): string {
  const d = getTransactionDateStr(t);
  return d.length >= 7 ? d.slice(0, 7) : '';
}

export function isIncomeTransaction(t: Pick<Transaction, 'type'>): boolean {
  const cleanType = String(t.type || '').trim().toLowerCase();
  return cleanType !== 'pengeluaran' && cleanType !== 'expense';
}

export function isExpenseTransaction(t: Pick<Transaction, 'type'>): boolean {
  const cleanType = String(t.type || '').trim().toLowerCase();
  return cleanType === 'pengeluaran' || cleanType === 'expense';
}

export function isSaldoAwalTransaction(t: Pick<Transaction, 'category' | 'description'>): boolean {
  const catLower = String(t.category || '').toLowerCase();
  const descLower = String(t.description || '').toLowerCase();
  return catLower.includes('saldo') || descLower.includes('saldo kas awal');
}

/**
 * Identifies automatic month-boundary carryover entries (e.g. "Saldo Kas Awal 2026-12 (Otomatis dari Saldo Akhir Bulan Lalu)")
 * created by legacy rollover scripts. Because monthly ending balance is already carried forward into the next month's
 * initialBalance from real cumulative history, these carryover entries MUST NOT be counted as new monthly income or added
 * on top of cumulative cash balance.
 * Note: The original 2026-11-01 opening cash transaction (`trx-saldo-awal-3123818`) is NOT an auto-carryover and is preserved.
 */
export function isAutoCarryoverSaldoTransaction(
  t: Pick<Transaction, 'id' | 'category' | 'description' | 'recordedBy'>
): boolean {
  if (!t) return false;
  if (t.id === 'trx-saldo-awal-3123818') return false;
  if (!isSaldoAwalTransaction(t)) return false;
  const descLower = String(t.description || '').toLowerCase();
  const recLower = String(t.recordedBy || '').toLowerCase();
  return (
    descLower.includes('otomatis dari saldo akhir bulan lalu') ||
    recLower.includes('sistem otomatis')
  );
}

export interface OverallCashSummary {
  totalIncome: number;
  totalExpense: number;
  currentBalance: number;
  incomeMap: Record<string, number>;
  expenseMap: Record<string, number>;
}

/**
 * Single source of truth for overall cumulative Paguyuban cash totals:
 * - Sums every verified pemasukan & pengeluaran transaction once (never double-counts auto-carryover Saldo Kas Awal)
 * - currentBalance = totalIncome - totalExpense
 */
export function computeOverallCashSummary(transactions: Transaction[]): OverallCashSummary {
  let totalIncome = 0;
  let totalExpense = 0;
  const incomeMap: Record<string, number> = {};
  const expenseMap: Record<string, number> = {};

  transactions.forEach((t) => {
    if (isAutoCarryoverSaldoTransaction(t)) return;
    const amt = Number(t.amount) || 0;
    if (isExpenseTransaction(t)) {
      const cat = String(t.category || 'Operasional & Lain-lain').trim();
      totalExpense += amt;
      expenseMap[cat] = (expenseMap[cat] || 0) + amt;
    } else {
      const cat = String(t.category || 'Lain-lain Pemasukan').trim();
      totalIncome += amt;
      incomeMap[cat] = (incomeMap[cat] || 0) + amt;
    }
  });

  return {
    totalIncome,
    totalExpense,
    currentBalance: totalIncome - totalExpense,
    incomeMap,
    expenseMap
  };
}

export interface MonthlyCashReportResult {
  monthKey: string;
  monthName: string;
  initialBalance: number;
  totalIncome: number;
  totalExpense: number;
  netSurplus: number;
  finalBalance: number;
  incomeCategories: { category: string; amount: number; count: number }[];
  expenseCategories: { category: string; amount: number; count: number }[];
  transactions: Transaction[];
  totalTransactionCount: number;
  iuranArrearsSummary?: PaguyubanIuranArrearsSummary;
}

const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember'
];

/**
 * Computes monthly cash flow statement strictly consistent with cumulative ending balance:
 * - initialBalance = cumulative net cash (income - expense) strictly before monthKey-01
 * - totalIncome = all pemasukan within monthKey (every rupiah counted once)
 * - totalExpense = all pengeluaran within monthKey
 * - finalBalance = initialBalance + totalIncome - totalExpense
 * Notice: finalBalance of month M equals initialBalance of month M+1, and finalBalance of the latest
 * period equals computeOverallCashSummary(transactions).currentBalance.
 */
export function computeMonthlyCashReport(
  transactions: Transaction[],
  monthKey: string,
  iuranArrearsSummary?: PaguyubanIuranArrearsSummary
): MonthlyCashReportResult {
  const [yearStr, monthStr] = monthKey.split('-');
  const monthNum = parseInt(monthStr, 10);
  const yearNum = parseInt(yearStr, 10);
  const monthName = `${MONTH_NAMES_ID[monthNum - 1] || 'Bulan'} ${yearNum}`;

  const startDateStr = `${monthKey}-01`;
  const monthTrx: Transaction[] = [];

  let initialBalance = 0;
  let mIncome = 0;
  let mExpense = 0;
  const incomeMap: Record<string, { amount: number; count: number }> = {};
  const expenseMap: Record<string, { amount: number; count: number }> = {};

  transactions.forEach((t) => {
    if (isAutoCarryoverSaldoTransaction(t)) return;
    const dateStr = getTransactionDateStr(t);
    const amt = Number(t.amount) || 0;
    const isExp = isExpenseTransaction(t);

    if (dateStr && dateStr < startDateStr) {
      initialBalance += isExp ? -amt : amt;
      return;
    }

    if (dateStr && dateStr.startsWith(monthKey)) {
      monthTrx.push(t);
      if (isExp) {
        const cat = String(t.category || 'Operasional & Lain-lain').trim();
        mExpense += amt;
        if (!expenseMap[cat]) expenseMap[cat] = { amount: 0, count: 0 };
        expenseMap[cat].amount += amt;
        expenseMap[cat].count += 1;
      } else {
        const cat = String(t.category || 'Lain-lain Pemasukan').trim();
        mIncome += amt;
        if (!incomeMap[cat]) incomeMap[cat] = { amount: 0, count: 0 };
        incomeMap[cat].amount += amt;
        incomeMap[cat].count += 1;
      }
    }
  });

  const incomeCategories = Object.entries(incomeMap)
    .map(([category, info]) => ({
      category,
      amount: info.amount,
      count: info.count
    }))
    .sort((a, b) => b.amount - a.amount);

  const expenseCategories = Object.entries(expenseMap)
    .map(([category, info]) => ({
      category,
      amount: info.amount,
      count: info.count
    }))
    .sort((a, b) => b.amount - a.amount);

  const netSurplus = mIncome - mExpense;
  const finalBalance = initialBalance + netSurplus;

  return {
    monthKey,
    monthName,
    initialBalance,
    totalIncome: mIncome,
    totalExpense: mExpense,
    netSurplus,
    finalBalance,
    incomeCategories,
    expenseCategories,
    transactions: monthTrx,
    totalTransactionCount: monthTrx.length,
    iuranArrearsSummary
  };
}
