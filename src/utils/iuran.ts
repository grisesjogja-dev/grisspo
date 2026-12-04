import { PaymentReceipt, Resident, Transaction } from '../types';
import {
  findResidentForPayment,
  getResidentMonthlyFee,
  getResidentUnpaidMonthsCount,
  isIuranPaymentRecord
} from './security';

export const IURAN_DEADLINE_DAY = 14;
export const IURAN_DEADLINE_HOUR = 23;
export const IURAN_DEADLINE_MINUTE = 59;
export const IURAN_DEADLINE_TEXT = 'Tanggal 14 Pukul 23:59 WIB';

// Bulan mulai aktivasi evaluasi jatuh tempo otomatis tanggal 14 pukul 23:59 WIB
// (bulan-bulan sebelum Desember 2026 sudah tercatat pada iuranUnpaidMonths/unpaidMonthNames warga)
export const FIRST_AUTO_IURAN_DEADLINE_MONTH = '2026-12';

const ID_MONTH_NAMES = [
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

export interface WibDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
  monthKey: string; // YYYY-MM
  dateKey: string; // YYYY-MM-DD
  monthLabel: string; // e.g. "Desember 2026"
}

export function getWibDateParts(now: Date = new Date()): WibDateParts {
  const wibMs = now.getTime() + 7 * 60 * 60 * 1000;
  const d = new Date(wibMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const second = d.getUTCSeconds();
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const dateKey = `${monthKey}-${String(day).padStart(2, '0')}`;
  const monthLabel = `${ID_MONTH_NAMES[month - 1]} ${year}`;
  return { year, month, day, hour, minute, second, monthKey, dateKey, monthLabel };
}

export function formatMonthKeyToIdLabel(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m || m < 1 || m > 12) return monthKey;
  return `${ID_MONTH_NAMES[m - 1]} ${y}`;
}

export function enumerateMonthKeys(startMonthKey: string, endMonthKey: string): string[] {
  if (!startMonthKey || !endMonthKey || startMonthKey > endMonthKey) return [];
  const [sy, sm] = startMonthKey.split('-').map(Number);
  const [ey, em] = endMonthKey.split('-').map(Number);
  if (!sy || !sm || !ey || !em) return [];

  const result: string[] = [];
  let y = sy;
  let m = sm;
  while (y < ey || (y === ey && m <= em)) {
    result.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (result.length > 120) break;
  }
  return result;
}

/**
 * Mengecek apakah batas waktu pembayaran tanggal 14 pukul 23:59 WIB untuk bulan target (YYYY-MM) telah terlewati/tercapai.
 */
export function isAfterMonthlyIuranDeadline(targetMonthKey: string, now: Date = new Date()): boolean {
  const wib = getWibDateParts(now);
  if (wib.monthKey > targetMonthKey) return true;
  if (wib.monthKey < targetMonthKey) return false;
  return (
    wib.day > IURAN_DEADLINE_DAY ||
    (wib.day === IURAN_DEADLINE_DAY &&
      (wib.hour > IURAN_DEADLINE_HOUR ||
        (wib.hour === IURAN_DEADLINE_HOUR && wib.minute >= IURAN_DEADLINE_MINUTE)))
  );
}

export interface IuranDeadlineStatus {
  day: number;
  hour: number;
  minute: number;
  dueDateNum: number;
  daysUntilDue: number;
  isDueToday: boolean;
  isPastDue: boolean;
  monthKey: string;
  monthLabel: string;
  deadlineText: string;
}

export function getIuranDeadlineStatus(now: Date = new Date()): IuranDeadlineStatus {
  const wib = getWibDateParts(now);
  const isPastDue = isAfterMonthlyIuranDeadline(wib.monthKey, now);
  const isDueToday = wib.day === IURAN_DEADLINE_DAY && !isPastDue;
  return {
    day: wib.day,
    hour: wib.hour,
    minute: wib.minute,
    dueDateNum: IURAN_DEADLINE_DAY,
    daysUntilDue: IURAN_DEADLINE_DAY - wib.day,
    isDueToday,
    isPastDue,
    monthKey: wib.monthKey,
    monthLabel: wib.monthLabel,
    deadlineText: IURAN_DEADLINE_TEXT
  };
}

export interface ResidentIuranBreakdown {
  monthlyFee: number;
  hasSewaParkir: boolean;
  hasIuranBulanan: boolean;
  hasIuranBulananSampah: boolean;
  sewaParkirMonthly: number;
  iuranBulananMonthly: number;
  iuranBulananSampahMonthly: number;
  categories: string[];
  categoryLabel: string;
}

export function getResidentIuranBreakdown(resident: Resident): ResidentIuranBreakdown {
  const monthlyFee = getResidentMonthlyFee(resident);
  const sel = Array.isArray(resident.selectedIurans) ? resident.selectedIurans : [];

  let hasSewaParkir = false;
  let hasIuranBulanan = false;
  let hasIuranBulananSampah = false;

  if (sel.length > 0) {
    hasSewaParkir = sel.includes('30k');
    hasIuranBulanan = sel.includes('25k');
    hasIuranBulananSampah = sel.includes('50k');
  } else if (monthlyFee > 0) {
    if (monthlyFee === 30000) {
      hasSewaParkir = true;
    } else if (monthlyFee === 55000) {
      hasIuranBulanan = true;
      hasSewaParkir = true;
    } else if (monthlyFee === 80000) {
      hasIuranBulananSampah = true;
      hasSewaParkir = true;
    } else if (monthlyFee === 25000) {
      hasIuranBulanan = true;
    } else {
      hasIuranBulananSampah = true;
    }
  }

  const sewaParkirMonthly = hasSewaParkir ? 30000 : 0;
  const iuranBulananMonthly = hasIuranBulanan ? 25000 : 0;
  const iuranBulananSampahMonthly = hasIuranBulananSampah ? 50000 : 0;

  const categories: string[] = [];
  if (hasIuranBulananSampah) categories.push('Iuran Bulanan + Sampah (Rp 50rb)');
  if (hasIuranBulanan) categories.push('Iuran Bulanan (Rp 25rb)');
  if (hasSewaParkir) categories.push('Sewa Parkir (Rp 30rb)');

  return {
    monthlyFee,
    hasSewaParkir,
    hasIuranBulanan,
    hasIuranBulananSampah,
    sewaParkirMonthly,
    iuranBulananMonthly,
    iuranBulananSampahMonthly,
    categories,
    categoryLabel: categories.length > 0 ? categories.join(' + ') : 'Non-Wajib Iuran'
  };
}

function recordMatchesTargetMonth(
  dateStr: string | undefined,
  periodMonth: string | undefined,
  description: string | undefined,
  targetMonthKey: string
): boolean {
  const targetLabelLower = formatMonthKeyToIdLabel(targetMonthKey).toLowerCase();
  const [targetMonthWord, targetYearWord] = targetLabelLower.split(' ');
  const periodLower = String(periodMonth || '').trim().toLowerCase();
  const descLower = String(description || '').trim().toLowerCase();

  // Explicit period match takes precedence
  if (periodLower) {
    if (periodLower.includes(targetLabelLower) || periodLower.includes(targetMonthKey)) {
      return true;
    }
    if (periodLower.includes(targetMonthWord) && (!targetYearWord || periodLower.includes(targetYearWord))) {
      return true;
    }
    // Check if period explicitly mentions another month name in Indonesian
    const mentionsOtherMonth = ID_MONTH_NAMES.some((mName) => {
      const mLower = mName.toLowerCase();
      return mLower !== targetMonthWord && periodLower.includes(mLower);
    });
    if (mentionsOtherMonth) {
      return false;
    }
  }

  // Description mentions Periode: <Other Month> explicitly without mentioning target month
  if (descLower.includes(targetLabelLower) || descLower.includes(targetMonthKey)) {
    return true;
  }
  const periodeMatch = descLower.match(/periode[:\s]+([a-z]+\s*\d{4})/i);
  if (periodeMatch) {
    const matchedPeriode = periodeMatch[1].toLowerCase();
    if (!matchedPeriode.includes(targetMonthWord)) {
      return false;
    }
  }

  // Fallback: transaction/receipt recorded during target month (YYYY-MM)
  return Boolean(dateStr && dateStr.startsWith(targetMonthKey));
}

/**
 * Menghitung total nominal pembayaran iuran/sewa parkir yang tercatat untuk warga pada bulan target (YYYY-MM).
 */
export function getResidentRecordedIuranPaidForMonth(
  resident: Resident,
  targetMonthKey: string,
  transactions: Transaction[],
  paymentReceipts: PaymentReceipt[]
): number {
  let totalPaid = 0;
  const accountedReceiptIds = new Set<string>();
  const accountedTrxIds = new Set<string>();

  for (const r of paymentReceipts) {
    if (!r || !r.id) continue;
    if (
      !isIuranPaymentRecord({
        type: 'pemasukan',
        paymentType: r.paymentType,
        paymentTypeName: r.paymentTypeName,
        description: r.notes,
        notes: r.notes
      })
    ) {
      continue;
    }

    const matched = findResidentForPayment([resident], {
      residentId: r.residentId,
      houseNumber: r.residentHouse,
      description: `${r.residentName || ''} ${r.notes || ''}`
    });
    if (!matched) continue;

    if (!recordMatchesTargetMonth(r.date || r.createdAt?.slice(0, 10), r.periodMonth, r.notes, targetMonthKey)) {
      continue;
    }

    const amt = Number(r.amount) || 0;
    if (amt > 0) {
      totalPaid += amt;
      accountedReceiptIds.add(r.id);
      if (r.transactionId) accountedTrxIds.add(r.transactionId);
      accountedTrxIds.add(`trx-sync-${r.id}`);
      if (r.id.startsWith('receipt-')) accountedTrxIds.add(r.id.replace(/^receipt-/, ''));
    }
  }

  for (const t of transactions) {
    if (!t || !t.id) continue;
    if (accountedTrxIds.has(t.id) || accountedReceiptIds.has(`receipt-${t.id}`)) continue;
    const cleanType = String(t.type || '').trim().toLowerCase();
    if (cleanType !== 'pemasukan' && cleanType !== 'income') continue;
    if (
      !isIuranPaymentRecord({
        type: cleanType,
        category: t.category,
        description: t.description
      })
    ) {
      continue;
    }

    const matched = findResidentForPayment([resident], {
      houseNumber: t.sourceHouse,
      description: t.description
    });
    if (!matched) continue;

    if (!recordMatchesTargetMonth(t.date, undefined, t.description, targetMonthKey)) {
      continue;
    }

    const amt = Number(t.amount) || 0;
    if (amt > 0) {
      totalPaid += amt;
    }
  }

  return totalPaid;
}

/**
 * Mengecek dan mencatat tunggakan otomatis bagi warga yang memiliki kewajiban
 * (Sewa Parkir, Iuran Bulanan, Iuran Bulanan + Sampah) dan belum tercatat membayar
 * melewati batas tanggal 14 pukul 23:59 WIB setiap bulan.
 */
export function reconcileMonthlyIuranDeadlineArrears(
  residents: Resident[],
  transactions: Transaction[],
  paymentReceipts: PaymentReceipt[],
  now: Date = new Date()
): { updatedResidents: Resident[]; modified: Resident[]; changed: boolean } {
  const wib = getWibDateParts(now);
  const candidateMonths = enumerateMonthKeys(FIRST_AUTO_IURAN_DEADLINE_MONTH, wib.monthKey).filter((mKey) =>
    isAfterMonthlyIuranDeadline(mKey, now)
  );

  if (candidateMonths.length === 0) {
    return { updatedResidents: residents, modified: [], changed: false };
  }

  let changed = false;
  const modified: Resident[] = [];

  const updatedResidents = residents.map((r) => {
    const monthlyFee = getResidentMonthlyFee(r);
    if (monthlyFee <= 0) {
      return r;
    }

    let nextResident = r;
    let residentChanged = false;
    const assessedMap = { ...(r.autoAssessedIuranMonths || {}) };
    let unpaidCount = r.iuranUnpaidMonths ?? (r.monthlyIuranPaid ? 0 : 1);
    let unpaidNames = Array.isArray(r.unpaidMonthNames) ? [...r.unpaidMonthNames] : [];
    let partialRp = Math.max(0, Number(r.partialIuranCreditRp) || 0);

    for (const mKey of candidateMonths) {
      if (assessedMap[mKey]) {
        continue;
      }

      const monthLabel = formatMonthKeyToIdLabel(mKey);
      const alreadyListed = unpaidNames.some((n) => n.toLowerCase() === monthLabel.toLowerCase());
      const paidForMonth = getResidentRecordedIuranPaidForMonth(r, mKey, transactions, paymentReceipts);

      if (paidForMonth >= monthlyFee) {
        assessedMap[mKey] = true;
        residentChanged = true;
        continue;
      }

      if (paidForMonth > 0 && paidForMonth < monthlyFee) {
        // Warga baru membayar sebagian (misal baru bayar iuran bulanan 50rb tapi belum bayar sewa parkir 30rb)
        if (!alreadyListed) {
          unpaidNames.push(monthLabel);
          unpaidCount += 1;
        }
        partialRp += paidForMonth;
        assessedMap[mKey] = true;
        residentChanged = true;
        continue;
      }

      // Belum tercatat membayar pada bulan tersebut setelah lewat tgl 14 pukul 23:59 WIB
      if (!alreadyListed) {
        unpaidNames.push(monthLabel);
        unpaidCount += 1;
      }
      assessedMap[mKey] = true;
      residentChanged = true;
    }

    if (residentChanged) {
      const normalizedUnpaidCount = Math.max(unpaidCount, unpaidNames.length);
      nextResident = {
        ...r,
        iuranUnpaidMonths: normalizedUnpaidCount,
        unpaidMonthNames: unpaidNames,
        monthlyIuranPaid: normalizedUnpaidCount === 0,
        partialIuranCreditRp: partialRp,
        autoAssessedIuranMonths: assessedMap
      };
      changed = true;
      modified.push(nextResident);
    }

    return nextResident;
  });

  return { updatedResidents, modified, changed };
}

export interface ResidentArrearRow {
  resident: Resident;
  breakdown: ResidentIuranBreakdown;
  unpaidMonths: number;
  partialPaidRp: number;
  totalArrears: number;
  sewaParkirArrears: number;
  iuranBulananArrears: number;
  iuranBulananSampahArrears: number;
  unpaidMonthNames: string[];
}

export interface PaguyubanIuranArrearsSummary {
  deadlineStatus: IuranDeadlineStatus;
  rows: ResidentArrearRow[];
  criticalRows: ResidentArrearRow[];
  totalDelinquentHouses: number;
  criticalDelinquentHouses: number;
  totalArrearsAmount: number;
  totalSewaParkirArrears: number;
  totalIuranBulananArrears: number;
  totalIuranBulananSampahArrears: number;
  sewaParkirHousesCount: number;
  iuranBulananHousesCount: number;
  iuranBulananSampahHousesCount: number;
}

export function computePaguyubanIuranArrearsSummary(
  residents: Resident[],
  now: Date = new Date()
): PaguyubanIuranArrearsSummary {
  const deadlineStatus = getIuranDeadlineStatus(now);
  const rows: ResidentArrearRow[] = [];

  let totalArrearsAmount = 0;
  let totalSewaParkirArrears = 0;
  let totalIuranBulananArrears = 0;
  let totalIuranBulananSampahArrears = 0;
  let sewaParkirHousesCount = 0;
  let iuranBulananHousesCount = 0;
  let iuranBulananSampahHousesCount = 0;

  for (const r of residents) {
    const breakdown = getResidentIuranBreakdown(r);
    if (breakdown.monthlyFee <= 0) continue;

    const unpaidMonths = getResidentUnpaidMonthsCount(r);
    if (unpaidMonths <= 0) continue;

    const partialPaidRp = Math.max(0, Number(r.partialIuranCreditRp) || 0);
    const grossArrears = unpaidMonths * breakdown.monthlyFee;
    const totalArrears = Math.max(0, grossArrears - partialPaidRp);
    if (totalArrears <= 0) continue;

    const ratio = grossArrears > 0 ? totalArrears / grossArrears : 1;
    const sewaParkirArrears = Math.round(unpaidMonths * breakdown.sewaParkirMonthly * ratio);
    const iuranBulananArrears = Math.round(unpaidMonths * breakdown.iuranBulananMonthly * ratio);
    const iuranBulananSampahArrears = Math.max(0, totalArrears - sewaParkirArrears - iuranBulananArrears);

    const unpaidMonthNames =
      r.unpaidMonthNames && r.unpaidMonthNames.length > 0
        ? r.unpaidMonthNames
        : [`${unpaidMonths} bulan`];

    rows.push({
      resident: r,
      breakdown,
      unpaidMonths,
      partialPaidRp,
      totalArrears,
      sewaParkirArrears,
      iuranBulananArrears,
      iuranBulananSampahArrears,
      unpaidMonthNames
    });

    totalArrearsAmount += totalArrears;
    totalSewaParkirArrears += sewaParkirArrears;
    totalIuranBulananArrears += iuranBulananArrears;
    totalIuranBulananSampahArrears += iuranBulananSampahArrears;

    if (breakdown.hasSewaParkir) sewaParkirHousesCount += 1;
    if (breakdown.hasIuranBulanan) iuranBulananHousesCount += 1;
    if (breakdown.hasIuranBulananSampah) iuranBulananSampahHousesCount += 1;
  }

  rows.sort((a, b) => {
    if (b.totalArrears !== a.totalArrears) return b.totalArrears - a.totalArrears;
    return a.resident.houseNumber.localeCompare(b.resident.houseNumber);
  });

  const criticalRows = rows.filter((row) => row.unpaidMonths >= 2);

  return {
    deadlineStatus,
    rows,
    criticalRows,
    totalDelinquentHouses: rows.length,
    criticalDelinquentHouses: criticalRows.length,
    totalArrearsAmount,
    totalSewaParkirArrears,
    totalIuranBulananArrears,
    totalIuranBulananSampahArrears,
    sewaParkirHousesCount,
    iuranBulananHousesCount,
    iuranBulananSampahHousesCount
  };
}
