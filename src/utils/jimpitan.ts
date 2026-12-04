import { JimpitDailyReport, Resident, Transaction } from '../types';
import { initialResidents } from '../data/seedData';
import { getResidentJimpitanTarget, isIndividualJimpitanPaymentRecord } from './security';

const INDONESIAN_MONTHS = [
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

export function normalizeHouseKey(houseNumber?: string): string {
  return (houseNumber || '').replace(/\s+/g, '').toUpperCase();
}

export function getWibNow(): Date {
  const now = new Date();
  return new Date(now.getTime() + 7 * 60 * 60 * 1000 + now.getTimezoneOffset() * 60 * 1000);
}

export function getCurrentWibMonthKey(): string {
  const nowWib = getWibNow();
  return `${nowWib.getFullYear()}-${String(nowWib.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthKeyToLabel(monthKey: string): string {
  const [y, m] = (monthKey || '').split('-');
  const year = parseInt(y, 10);
  const monthIdx = parseInt(m, 10) - 1;
  if (!Number.isFinite(year) || monthIdx < 0 || monthIdx > 11) {
    return monthKey;
  }
  return `${INDONESIAN_MONTHS[monthIdx]} ${year}`;
}

export function parseMonthLabelToKey(label: string): string {
  const clean = (label || '').trim();
  if (/^\d{4}-\d{2}$/.test(clean)) return clean;

  const parts = clean.split(/\s+/);
  if (parts.length >= 2) {
    const monthName = parts[0].toLowerCase();
    const yearStr = parts[parts.length - 1];
    const idx = INDONESIAN_MONTHS.findIndex((m) => m.toLowerCase() === monthName);
    if (idx >= 0 && /^\d{4}$/.test(yearStr)) {
      return `${yearStr}-${String(idx + 1).padStart(2, '0')}`;
    }
  }
  return getCurrentWibMonthKey();
}

export function getPreviousMonthKey(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  let year = parseInt(yStr, 10);
  let month = parseInt(mStr, 10) - 1;
  if (month <= 0) {
    month = 12;
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function getLastDayLabelOfPrevMonth(monthKey: string): string {
  const prevKey = getPreviousMonthKey(monthKey);
  const [yStr, mStr] = prevKey.split('-');
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return 'Bulan Lalu';
  const lastDay = new Date(year, month, 0).getDate();
  return `${lastDay} ${formatMonthKeyToLabel(prevKey)}`;
}

export function getAvailableJimpitanMonthKeys(
  jimpitReports: JimpitDailyReport[],
  transactions: Transaction[],
  currentMonthKey: string
): string[] {
  const set = new Set<string>(['2026-10', '2026-11', currentMonthKey]);
  jimpitReports.forEach((rep) => {
    if (rep.date && rep.date.length >= 7) {
      set.add(rep.date.slice(0, 7));
    }
  });
  transactions.forEach((trx) => {
    if (
      trx.date &&
      trx.date.length >= 7 &&
      isIndividualJimpitanPaymentRecord({
        type: trx.type,
        category: trx.category,
        description: trx.description
      })
    ) {
      set.add(trx.date.slice(0, 7));
    }
  });
  return Array.from(set).sort();
}

export interface ResidentMonthlyJimpitanRow {
  resident: Resident;
  target: number;
  paid: number;
  curDeficit: number;
  prevDeficit: number;
  totalDeficit: number;
  isLunas: boolean;
}

export interface MonthlyJimpitanSnapshot {
  monthKey: string;
  monthLabel: string;
  prevEndDateLabel: string;
  rows: ResidentMonthlyJimpitanRow[];
  rowsById: Record<string, ResidentMonthlyJimpitanRow>;
  totalResidentsCount: number;
  lunasCount: number;
  totalJimpitanBulanIni: number;
  totalTargetBulanan: number;
  totalDefisitBulanIni: number;
  totalAkumulasiLalu: number;
  totalAkumulasiDefisit: number;
  monthlyAchievementPercent: number;
  blockStats: Array<{
    block: 'A' | 'B' | 'C';
    count: number;
    target: number;
    collected: number;
    lunas: number;
    kurang: number;
    percent: number;
  }>;
}

function collectJimpitanPaymentsByMonth(
  residents: Resident[],
  jimpitReports: JimpitDailyReport[],
  transactions: Transaction[]
) {
  const dailyByMonth: Record<string, Record<string, number>> = {};
  const settlementByMonth: Record<string, Record<string, number>> = {};
  const linkedTrxIds = new Set<string>();
  const allMonthKeys = new Set<string>(['2026-11', getCurrentWibMonthKey()]);

  for (const rep of jimpitReports) {
    if (!rep || !rep.date || rep.date.length < 7) continue;
    const mKey = rep.date.slice(0, 7);
    allMonthKeys.add(mKey);
    if (rep.transactionId) linkedTrxIds.add(rep.transactionId);
    linkedTrxIds.add(`trx-${rep.id}`);

    const isPelunasan = rep.reportType === 'pelunasan' || rep.id.startsWith('jimpit-pay-');
    const bucket = isPelunasan
      ? (settlementByMonth[mKey] ||= {})
      : (dailyByMonth[mKey] ||= {});

    for (const entry of rep.entries || []) {
      const hKey = normalizeHouseKey(entry.houseNumber);
      if (!hKey) continue;
      bucket[hKey] = (bucket[hKey] || 0) + (Number(entry.nominal) || 0);
    }
  }

  for (const trx of transactions) {
    if (!trx || !trx.date || trx.date.length < 7) continue;
    if (linkedTrxIds.has(trx.id) || trx.id.startsWith('trx-jimpit-') && !trx.id.startsWith('trx-jimpit-pay-')) {
      continue;
    }
    if (
      !isIndividualJimpitanPaymentRecord({
        type: trx.type,
        category: trx.category,
        description: trx.description
      })
    ) {
      continue;
    }
    const amt = Number(trx.amount) || 0;
    if (amt <= 0) continue;

    // Resolve house number from sourceHouse or description
    let hKey = normalizeHouseKey(trx.sourceHouse);
    if (!hKey || hKey === 'PAGUYUBANGSS') {
      const match = (trx.description || '').match(/\b([A-C])\s*[-.]?\s*0?(\d{1,2})\b/i);
      if (match) {
        hKey = `${match[1].toUpperCase()}${match[2].padStart(2, '0')}`;
      } else {
        const descL = (trx.description || '').toLowerCase();
        const found = residents.find((r) =>
          r.name
            .toLowerCase()
            .split(/\s+/)
            .filter((t) => t.length >= 4 && !['bapak', 'ibu'].includes(t))
            .some((t) => descL.includes(t))
        );
        if (found) hKey = normalizeHouseKey(found.houseNumber);
      }
    }
    if (!hKey) continue;

    const mKey = trx.date.slice(0, 7);
    allMonthKeys.add(mKey);
    const bucket = (settlementByMonth[mKey] ||= {});
    bucket[hKey] = (bucket[hKey] || 0) + amt;
  }

  const sortedMonths = Array.from(allMonthKeys).sort();
  return { dailyByMonth, settlementByMonth, sortedMonths };
}

/**
 * Resolves a resident's pre-November 2026 deficit baseline (s.d. 31 Oktober 2026).
 * Preserves explicit preNovJimpitanDeficit, seedData pre-Nov baseline, AND any manually
 * entered pre-Nov deficit stored in warga.previousMonthsJimpitanDeficit without double-rollover.
 */
export function resolveResidentPreNovBaseline(
  resident: Resident,
  seedRes: Resident | undefined,
  dailyNov: number,
  settledNov: number,
  hasNovReports: boolean,
  ledgerAlreadyV2Plus = false
): number {
  if (resident.preNovJimpitanDeficit !== undefined && resident.preNovJimpitanDeficit !== null) {
    return Math.max(0, Number(resident.preNovJimpitanDeficit) || 0);
  }

  const seedPrev = Math.max(0, Number(seedRes?.previousMonthsJimpitanDeficit) || 0);
  const storedPrev =
    resident.previousMonthsJimpitanDeficit !== undefined && resident.previousMonthsJimpitanDeficit !== null
      ? Math.max(0, Number(resident.previousMonthsJimpitanDeficit) || 0)
      : undefined;

  if (!hasNovReports) {
    return storedPrev !== undefined ? storedPrev : seedPrev;
  }

  const target = getResidentJimpitanTarget(resident);
  if (target === 0) {
    return storedPrev !== undefined ? Math.max(seedPrev, storedPrev) : seedPrev;
  }

  // Compute net November shortfall assuming 0 pre-Nov carryover
  const novShortfallOnly = Math.max(0, target - (dailyNov + settledNov));
  if (storedPrev !== undefined && storedPrev > novShortfallOnly) {
    const impliedExtra = storedPrev - novShortfallOnly;
    // Guard against legacy double-rollover (exact 2x Nov shortfall when seedPrev was 0) before v2 cleanup ran
    if (!ledgerAlreadyV2Plus && seedPrev === 0 && novShortfallOnly > 0 && storedPrev === novShortfallOnly * 2) {
      return 0;
    }
    return Math.max(seedPrev, impliedExtra);
  }

  return seedPrev;
}

/**
 * Computes exact month-by-month Jimpitan status across <= Okt, Nov, Des 2026+
 * using actual jimpitReports, transactions, and preNovJimpitanDeficit so:
 * - Selecting ANY period in JimpitanView displays accurate metrics strictly for that month
 * - Pre-November inputs (s.d. 31 Okt 2026) properly accumulate into Nov & Dec Akumulasi Lalu
 * - Akumulasi Lalu reflects exact shortfall through the last day of previous month (e.g. 30 Nov)
 * - Current month (Desember) reflects all daily entries + surplus settlements from Dec 1+
 */
export function computeMonthlyJimpitanSnapshot(
  residents: Resident[],
  jimpitReports: JimpitDailyReport[],
  transactions: Transaction[],
  selectedMonthKey: string,
  currentMonthKey: string,
  options?: { preferStoredForCurrentMonth?: boolean; ledgerAlreadyV2Plus?: boolean }
): MonthlyJimpitanSnapshot {
  const { dailyByMonth, settlementByMonth, sortedMonths } = collectJimpitanPaymentsByMonth(
    residents,
    jimpitReports,
    transactions
  );

  const hasOctDailyReports = Boolean(dailyByMonth['2026-10'] && Object.keys(dailyByMonth['2026-10']).length > 0);
  const hasNovReports = Boolean(
    (dailyByMonth['2026-11'] && Object.keys(dailyByMonth['2026-11']).length > 0) ||
      (settlementByMonth['2026-11'] && Object.keys(settlementByMonth['2026-11']).length > 0)
  );

  const ledgerMonths = Array.from(
    new Set([...sortedMonths, '2026-10', '2026-11', currentMonthKey, selectedMonthKey])
  ).sort();

  const rows: ResidentMonthlyJimpitanRow[] = [];
  const rowsById: Record<string, ResidentMonthlyJimpitanRow> = {};

  for (const r of residents) {
    const hKey = normalizeHouseKey(r.houseNumber);
    const target = getResidentJimpitanTarget(r);
    const seedRes = initialResidents.find(
      (s) => s.id === r.id || normalizeHouseKey(s.houseNumber) === hKey
    );

    const preNovBaseline = resolveResidentPreNovBaseline(
      r,
      seedRes,
      dailyByMonth['2026-11']?.[hKey] || 0,
      settlementByMonth['2026-11']?.[hKey] || 0,
      hasNovReports,
      options?.ledgerAlreadyV2Plus
    );

    let carryOver = preNovBaseline;
    let resolvedPaid = 0;
    let resolvedPrev = 0;
    let resolvedCurDeficit = 0;

    if (selectedMonthKey <= '2026-10' && !hasOctDailyReports && !(dailyByMonth[selectedMonthKey] && Object.keys(dailyByMonth[selectedMonthKey]).length > 0)) {
      const settledPre = settlementByMonth[selectedMonthKey]?.[hKey] || 0;
      const deductPre = Math.min(carryOver, settledPre);
      resolvedPrev = carryOver - deductPre;
      const surplusPre = settledPre - deductPre;
      resolvedPaid = (selectedMonthKey === '2026-10' ? (seedRes?.jimpitanPaidMonth ?? target) : 0) + surplusPre;
      resolvedCurDeficit = target > 0 ? Math.max(0, target - resolvedPaid) : 0;
    } else if (selectedMonthKey === currentMonthKey && !hasNovReports && options?.preferStoredForCurrentMonth) {
      const settledCur = settlementByMonth[currentMonthKey]?.[hKey] || 0;
      const prevFromPreNov = Math.max(0, preNovBaseline - settledCur);
      const hasExplicitPreNov = r.preNovJimpitanDeficit !== undefined && r.preNovJimpitanDeficit !== null;
      resolvedPrev = hasExplicitPreNov
        ? prevFromPreNov
        : r.previousMonthsJimpitanDeficit !== undefined
          ? Math.max(prevFromPreNov, Number(r.previousMonthsJimpitanDeficit) || 0)
          : prevFromPreNov;
      const dailyCur = dailyByMonth[currentMonthKey]?.[hKey] || 0;
      const ledgerCur = dailyCur + Math.max(0, settledCur - Math.min(preNovBaseline, settledCur));
      resolvedPaid = Math.max(r.jimpitanPaidMonth || 0, ledgerCur);
      resolvedCurDeficit = target > 0 ? Math.max(0, target - resolvedPaid) : 0;
    } else {
      for (const mKey of ledgerMonths) {
        const hasDailyInM = Boolean(dailyByMonth[mKey] && Object.keys(dailyByMonth[mKey]).length > 0);
        const dailyInM = dailyByMonth[mKey]?.[hKey] || 0;
        const settledInM = settlementByMonth[mKey]?.[hKey] || 0;

        // Months before Nov 2026 (Oktober & earlier) without full daily reports:
        // carryOver already holds preNovBaseline; still apply any settlements recorded in that month!
        if (mKey <= '2026-10' && !hasDailyInM) {
          const deductPre = Math.min(carryOver, settledInM);
          const prevAfterPre = carryOver - deductPre;
          carryOver = prevAfterPre;
          if (mKey === selectedMonthKey) {
            resolvedPrev = prevAfterPre;
            resolvedPaid = (mKey === '2026-10' ? (seedRes?.jimpitanPaidMonth ?? target) : 0) + (settledInM - deductPre);
            resolvedCurDeficit = target > 0 ? Math.max(0, target - resolvedPaid) : 0;
            break;
          }
          continue;
        }

        const prevAtStart = carryOver;
        const deductPrev = Math.min(prevAtStart, settledInM);
        const prevAfterSettlement = prevAtStart - deductPrev;
        const surplusForMonth = settledInM - deductPrev;
        let paidInM = dailyInM + surplusForMonth;

        // If Superadmin adjusted live resident fields for current month, still honor explicit preNovJimpitanDeficit ledger
        if (options?.preferStoredForCurrentMonth && mKey === currentMonthKey) {
          const hasExplicitPreNov = r.preNovJimpitanDeficit !== undefined && r.preNovJimpitanDeficit !== null;
          const effectivePrev = hasExplicitPreNov
            ? prevAfterSettlement
            : r.previousMonthsJimpitanDeficit !== undefined
              ? Math.max(prevAfterSettlement, Number(r.previousMonthsJimpitanDeficit) || 0)
              : prevAfterSettlement;
          paidInM = Math.max(paidInM, r.jimpitanPaidMonth || 0);
          resolvedPrev = effectivePrev;
          resolvedPaid = paidInM;
          resolvedCurDeficit = target > 0 ? Math.max(0, target - resolvedPaid) : 0;
          break;
        }

        const curDefInM = target > 0 ? Math.max(0, target - paidInM) : 0;

        if (mKey === selectedMonthKey) {
          resolvedPrev = prevAfterSettlement;
          resolvedPaid = paidInM;
          resolvedCurDeficit = curDefInM;
          break;
        }

        carryOver = prevAfterSettlement + curDefInM;
      }
    }

    // Include obliged residents PLUS any house carrying pre-Nov/prior deficit or monthly payments
    if (target === 0 && resolvedPrev === 0 && resolvedPaid === 0) {
      continue;
    }

    // Total Tunggakan does NOT include the current month's ongoing jimpitan shortfall (curDeficit)
    const totalDeficit = resolvedPrev;
    const row: ResidentMonthlyJimpitanRow = {
      resident: r,
      target,
      paid: resolvedPaid,
      curDeficit: resolvedCurDeficit,
      prevDeficit: resolvedPrev,
      totalDeficit,
      isLunas: totalDeficit === 0 && (target > 0 || resolvedPrev === 0)
    };
    rows.push(row);
    rowsById[r.id] = row;
  }

  const totalResidentsCount = rows.length;
  const lunasCount = rows.filter((row) => row.totalDeficit === 0).length;
  const totalJimpitanBulanIni = rows.reduce((acc, row) => acc + row.paid, 0);
  const totalTargetBulanan = rows.reduce((acc, row) => acc + row.target, 0);
  const totalDefisitBulanIni = rows.reduce((acc, row) => acc + row.curDeficit, 0);
  const totalAkumulasiLalu = rows.reduce((acc, row) => acc + row.prevDeficit, 0);
  const totalAkumulasiDefisit = totalAkumulasiLalu;
  const monthlyAchievementPercent =
    totalTargetBulanan > 0
      ? Math.min(100, Math.round((totalJimpitanBulanIni / totalTargetBulanan) * 100))
      : 0;

  const blockStats = (['A', 'B', 'C'] as const).map((blk) => {
    const blkRows = rows.filter((row) => row.resident.block === blk);
    const obligedBlkRows = blkRows.filter((row) => row.target > 0);
    const count = obligedBlkRows.length;
    const target = blkRows.reduce((acc, row) => acc + row.target, 0);
    const collected = blkRows.reduce((acc, row) => acc + row.paid, 0);
    const lunas = obligedBlkRows.filter((row) => row.totalDeficit === 0).length;
    const percent = target > 0 ? Math.min(100, Math.round((collected / target) * 100)) : 0;
    return {
      block: blk,
      count,
      target,
      collected,
      lunas,
      kurang: count - lunas,
      percent
    };
  });

  return {
    monthKey: selectedMonthKey,
    monthLabel: formatMonthKeyToLabel(selectedMonthKey),
    prevEndDateLabel: getLastDayLabelOfPrevMonth(selectedMonthKey),
    rows,
    rowsById,
    totalResidentsCount,
    lunasCount,
    totalJimpitanBulanIni,
    totalTargetBulanan,
    totalDefisitBulanIni,
    totalAkumulasiLalu,
    totalAkumulasiDefisit,
    monthlyAchievementPercent,
    blockStats
  };
}

/**
 * Reconciles live resident fields (preNovJimpitanDeficit, jimpitanPaidMonth & previousMonthsJimpitanDeficit)
 * from the active month's ledger so Dashboard, DataWarga, PayModal, and Firestore
 * stay 100% synchronized with JimpitanView.
 */
export function buildReconciledResidentsJimpitan(
  residents: Resident[],
  jimpitReports: JimpitDailyReport[],
  transactions: Transaction[],
  currentMonthKey: string,
  options: { rebuildPrevDeficitFromLedger: boolean; ledgerAlreadyV2Plus?: boolean }
): { updatedResidents: Resident[]; modified: Resident[]; changed: boolean } {
  const { dailyByMonth, settlementByMonth } = collectJimpitanPaymentsByMonth(
    residents,
    jimpitReports,
    transactions
  );
  const hasNovReports = Boolean(
    (dailyByMonth['2026-11'] && Object.keys(dailyByMonth['2026-11']).length > 0) ||
      (settlementByMonth['2026-11'] && Object.keys(settlementByMonth['2026-11']).length > 0)
  );

  const snapshot = computeMonthlyJimpitanSnapshot(
    residents,
    jimpitReports,
    transactions,
    currentMonthKey,
    currentMonthKey,
    {
      preferStoredForCurrentMonth: !options.rebuildPrevDeficitFromLedger,
      ledgerAlreadyV2Plus: options.ledgerAlreadyV2Plus
    }
  );

  const modified: Resident[] = [];
  let changed = false;

  const updatedResidents = residents.map((r) => {
    const hKey = normalizeHouseKey(r.houseNumber);
    const seedRes = initialResidents.find(
      (s) => s.id === r.id || normalizeHouseKey(s.houseNumber) === hKey
    );
    const resolvedPreNov = resolveResidentPreNovBaseline(
      r,
      seedRes,
      dailyByMonth['2026-11']?.[hKey] || 0,
      settlementByMonth['2026-11']?.[hKey] || 0,
      hasNovReports,
      options.ledgerAlreadyV2Plus
    );

    const row = snapshot.rowsById[r.id];
    const target = getResidentJimpitanTarget(r);
    const hasExplicitPreNov = r.preNovJimpitanDeficit !== undefined && r.preNovJimpitanDeficit !== null;

    // Non-wajib residents with 0 arrears: keep currentMonth paid at 0, preserve & reconcile preNov baseline
    if (!row || target === 0) {
      const nextPaidNonWajib = row ? row.paid : 0;
      const nextPrevNonWajib =
        options.rebuildPrevDeficitFromLedger || hasExplicitPreNov
          ? (row ? row.prevDeficit : resolvedPreNov)
          : (r.previousMonthsJimpitanDeficit ?? resolvedPreNov);
      if (
        nextPaidNonWajib !== (r.jimpitanPaidMonth || 0) ||
        nextPrevNonWajib !== (r.previousMonthsJimpitanDeficit || 0) ||
        (r.preNovJimpitanDeficit === undefined && resolvedPreNov > 0)
      ) {
        const nextR: Resident = {
          ...r,
          jimpitanPaidMonth: nextPaidNonWajib,
          previousMonthsJimpitanDeficit: nextPrevNonWajib,
          ...(r.preNovJimpitanDeficit !== undefined || resolvedPreNov > 0
            ? { preNovJimpitanDeficit: r.preNovJimpitanDeficit ?? resolvedPreNov }
            : {})
        };
        modified.push(nextR);
        changed = true;
        return nextR;
      }
      return r;
    }

    const nextPaid = row.paid;
    let nextPrev = r.previousMonthsJimpitanDeficit || 0;

    if (options.rebuildPrevDeficitFromLedger || hasExplicitPreNov) {
      if (hasNovReports || hasExplicitPreNov) {
        nextPrev = row.prevDeficit;
      } else {
        nextPrev = Math.max(resolvedPreNov, r.previousMonthsJimpitanDeficit ?? resolvedPreNov);
      }
    }

    const shouldAttachPreNov = r.preNovJimpitanDeficit === undefined && resolvedPreNov > 0;
    if (
      nextPaid !== (r.jimpitanPaidMonth || 0) ||
      nextPrev !== (r.previousMonthsJimpitanDeficit || 0) ||
      shouldAttachPreNov
    ) {
      const nextR: Resident = {
        ...r,
        jimpitanPaidMonth: nextPaid,
        previousMonthsJimpitanDeficit: nextPrev,
        ...(r.preNovJimpitanDeficit !== undefined || resolvedPreNov > 0
          ? { preNovJimpitanDeficit: r.preNovJimpitanDeficit ?? resolvedPreNov }
          : {})
      };
      modified.push(nextR);
      changed = true;
      return nextR;
    }
    return r;
  });

  return { updatedResidents, modified, changed };
}
