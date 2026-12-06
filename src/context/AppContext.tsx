import React, { createContext, useContext, useState, useEffect, useRef, useMemo } from 'react';
import {
  User,
  Resident,
  InventoryItem,
  RondaGroup,
  Transaction,
  JimpitDailyReport,
  ForumPost,
  LoyaltyReward,
  PointLog,
  Announcement,
  UserRole,
  FasumBooking,
  DayOfWeek,
  WhatsAppNotificationLog,
  AttendanceSession,
  AttendanceItem,
  AttendanceType,
  MeetingNote,
  MeetingNoteStatus,
  ActiveSession,
  FasumFacilityConfig,
  PaymentReceipt,
  PaymentReceiptType,
  PaymentMethodType,
  ImportantContact,
  InfoBlast,
  PortalPinConfig,
  AppVersionConfig
} from '../types';
import {
  APP_VERSION,
  APP_BUILD_DATE,
  APP_BUILD_CODE,
  APP_RELEASE_NAME,
  compareAppVersions
} from '../data/versionInfo';
import {
  initialResidents,
  initialInventory,
  initialRondaSchedule,
  initialTransactions,
  initialForumPosts,
  initialRewards,
  initialAnnouncements,
  initialFasumBookings,
  initialMeetingNotes,
  initialAttendanceSessions,
  fasumFacilities,
  initialImportantContacts
} from '../data/seedData';
import {
  computeTransactionHash,
  detectFinancialAnomaly,
  sendAnomalyEmailAlert,
  EmailAlertLog,
  getResidentMonthlyFee,
  getResidentJimpitanTarget,
  isIuranPaymentRecord,
  isIndividualJimpitanPaymentRecord,
  findResidentForPayment,
  applyIuranPaymentToResident,
  revertIuranPaymentFromResident,
  applyJimpitanPaymentToResident,
  revertJimpitanPaymentFromResident,
  isPengurusRole,
  isResidentLockedByArrears,
  permissions
} from '../utils/security';
import { db } from '../services/firebase';
import {
  collection,
  onSnapshot,
  doc,
  setDoc as rawSetDoc,
  deleteDoc as rawDeleteDoc,
  getDocs,
  getDoc,
  disableNetwork,
  writeBatch
} from 'firebase/firestore';
import { ConfirmModal } from '../components/ConfirmModal';
import {
  getCurrentWibMonthKey,
  buildReconciledResidentsJimpitan,
  normalizeHouseKey
} from '../utils/jimpitan';
import {
  reconcileMonthlyIuranDeadlineArrears,
  getResidentIuranBreakdown,
  IURAN_DEADLINE_TEXT
} from '../utils/iuran';
import {
  computeOverallCashSummary,
  computeMonthlyCashReport,
  isAutoCarryoverSaldoTransaction,
  isSaldoAwalTransaction,
  getTransactionDateStr
} from '../utils/finance';

// Helper to recursively remove undefined values before writing to Firestore
function sanitizeForFirestore<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (obj !== null && typeof obj === 'object') {
    const cleaned: Record<string, any> = {};
    Object.entries(obj as Record<string, any>).forEach(([key, val]) => {
      if (val !== undefined) {
        cleaned[key] = sanitizeForFirestore(val);
      }
    });
    return cleaned as T;
  }
  return obj;
}

export const MEMBER_NAME_ALIASES: Record<string, string[]> = {
  dewa: ['dewo', 'dewa', 'dewa anugrah senki', 'senki', 'anugrah', 'b25', 'b 25'],
  dewo: ['dewa', 'dewo', 'dewa anugrah senki', 'senki', 'anugrah', 'b25', 'b 25'],
  'dewa anugrah senki': ['dewa', 'dewo', 'dewa anugrah senki', 'senki', 'anugrah', 'b25', 'b 25'],
  senki: ['dewa', 'dewo', 'dewa anugrah senki', 'senki', 'anugrah', 'b25', 'b 25'],
  anugrah: ['dewa', 'dewo', 'dewa anugrah senki', 'senki', 'anugrah', 'b25', 'b 25'],
  b25: ['dewa', 'dewo', 'dewa anugrah senki', 'senki', 'anugrah', 'b25', 'b 25'],
  'b 25': ['dewa', 'dewo', 'dewa anugrah senki', 'senki', 'anugrah', 'b25', 'b 25'],
  robi: ['roby', 'robi'],
  roby: ['robi', 'roby']
};

const B25_MEMBER_TOKENS = new Set([
  'dewa',
  'dewo',
  'dewa anugrah senki',
  'senki',
  'anugrah',
  'b25',
  'b 25'
]);

export function normalizeCleanName(name: string): string {
  return (name || '')
    .replace(/^(bapak|bpk\.?|pak|ibu|mas|mbak)\s+/i, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function extractHouseKeyFromText(text: string): string | null {
  const match = (text || '').match(/\b([ABC])\s*-?\s*0?(\d{1,2})\b/i);
  if (!match) return null;
  const letter = match[1].toUpperCase();
  const num = match[2].padStart(2, '0');
  return normalizeHouseKey(`${letter}${num}`);
}

function getExpandedAliasesForText(cleanText: string): string[] {
  if (!cleanText) return [];
  const set = new Set<string>([cleanText]);
  const directAliases = MEMBER_NAME_ALIASES[cleanText];
  if (directAliases) {
    directAliases.forEach((a) => set.add(a));
  }
  const tokens = cleanText.split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    if (token.length >= 3) {
      set.add(token);
      const tokenAliases = MEMBER_NAME_ALIASES[token];
      if (tokenAliases) {
        tokenAliases.forEach((a) => set.add(a));
      }
    }
  }
  return Array.from(set);
}

export function findResidentByMemberName(memberName: string, residentsList: Resident[]): Resident | undefined {
  // 0. Embedded or explicit house number match (e.g., "B 25", "B25", "DEWA (B 25)")
  const embeddedHouseKey = extractHouseKeyFromText(memberName);
  if (embeddedHouseKey) {
    const foundByHouse = residentsList.find((r) => normalizeHouseKey(r.houseNumber) === embeddedHouseKey);
    if (foundByHouse) return foundByHouse;
  }

  const cleanTarget = normalizeCleanName(memberName);
  if (!cleanTarget) return undefined;
  const aliases = getExpandedAliasesForText(cleanTarget);

  for (const alias of aliases) {
    // 1. Exact match on normalized resident name
    const foundExact = residentsList.find((r) => normalizeCleanName(r.name) === alias);
    if (foundExact) return foundExact;

    // 2. Whole word token match
    const foundToken = residentsList.find((r) => {
      const resWords = normalizeCleanName(r.name).split(/\s+/);
      return resWords.includes(alias);
    });
    if (foundToken) return foundToken;
  }

  // 3. Fallback: match only if resident word starts with the alias token (whole word token prefix)
  const foundPrefix = residentsList.find((r) => {
    const resClean = normalizeCleanName(r.name);
    if (!resClean) return false;
    const resWords = resClean.split(/\s+/);
    return aliases.some((alias) => {
      return resWords.some((w) => w === alias || (alias.length >= 3 && w.startsWith(alias)));
    });
  });
  if (foundPrefix) return foundPrefix;

  // 4. House fallback for B25 aliases even if resident name on B 25 was customized in Firestore
  if (aliases.some((alias) => B25_MEMBER_TOKENS.has(alias))) {
    return residentsList.find((r) => normalizeHouseKey(r.houseNumber) === 'B25');
  }

  return undefined;
}

export function isUserScheduledInRondaMembers(
  user: Pick<User, 'name' | 'houseNumber'> | null | undefined,
  members: string[] | undefined,
  residentsList: Resident[]
): boolean {
  if (!user || !Array.isArray(members) || members.length === 0) return false;

  const userHouseKey = normalizeHouseKey(user.houseNumber || '');
  const userNameClean = normalizeCleanName(user.name || '');
  const userAliases = getExpandedAliasesForText(userNameClean);
  if (userHouseKey === 'B25') {
    B25_MEMBER_TOKENS.forEach((t) => {
      if (!userAliases.includes(t)) userAliases.push(t);
    });
  }

  return members.some((memberName) => {
    const embeddedHouse = extractHouseKeyFromText(memberName);
    if (embeddedHouse && userHouseKey && embeddedHouse === userHouseKey) {
      return true;
    }

    const memClean = normalizeCleanName(memberName);
    const memAliases = getExpandedAliasesForText(memClean);

    if (
      userAliases.some((ua) =>
        memAliases.some(
          (ma) =>
            ua === ma ||
            (ua.length >= 3 && ma.length >= 3 && (ma.includes(ua) || ua.includes(ma)))
        )
      )
    ) {
      return true;
    }

    const res = findResidentByMemberName(memberName, residentsList);
    if (res && userHouseKey && normalizeHouseKey(res.houseNumber) === userHouseKey) {
      return true;
    }

    return false;
  });
}

export function isUserAnyRondaOfficer(
  user: Pick<User, 'name' | 'houseNumber'> | null | undefined,
  schedule: RondaGroup[],
  residentsList: Resident[]
): boolean {
  if (!user || !Array.isArray(schedule)) return false;
  return schedule.some((g) => isUserScheduledInRondaMembers(user, g.members, residentsList));
}

export function getLocalDateString(dateInput: Date = new Date()): string {
  return `${dateInput.getFullYear()}-${String(dateInput.getMonth() + 1).padStart(2, '0')}-${String(
    dateInput.getDate()
  ).padStart(2, '0')}`;
}

export function mapPaymentTypeToCategory(
  paymentType: PaymentReceiptType,
  paymentTypeName?: string
): Transaction['category'] {
  const n = (paymentTypeName || '').toLowerCase();
  if (n.includes('saldo') && n.includes('awal')) return 'Saldo Kas Awal';
  switch (paymentType) {
    case 'iuran_bulanan':
      return 'Iuran Bulanan (Rp 25.000)';
    case 'iuran_sampah':
      return 'Iuran Sampah (Rp 25.000)';
    case 'iuran_bulanan_sampah':
      return 'Iuran Bulanan + Sampah (Rp 50.000)';
    case 'sewa_fasum':
      return n.includes('30.000') || n.includes('parkir') || n.includes('carport')
        ? 'Sewa Fasum (Rp 30.000/bln)'
        : 'Sewa Fasum';
    case 'sumbangan_sukarela':
      return 'Sumbangan Sukarela';
    default: {
      if (n.includes('saldo') && n.includes('awal')) return 'Saldo Kas Awal';
      if (n.includes('sampah') && n.includes('bulanan')) return 'Iuran Bulanan + Sampah (Rp 50.000)';
      if (n.includes('sampah')) return 'Iuran Sampah (Rp 25.000)';
      if (n.includes('bulanan') || n.includes('iuran')) return 'Iuran Bulanan (Rp 25.000)';
      if (n.includes('fasum') || n.includes('parkir') || n.includes('carport'))
        return n.includes('30.000') || n.includes('parkir') || n.includes('carport')
          ? 'Sewa Fasum (Rp 30.000/bln)'
          : 'Sewa Fasum';
      if (n.includes('sumbangan')) return 'Sumbangan Sukarela';
      if (n.includes('jimpit')) return 'Pemasukan Jimpitan Bulanan';
      return 'Lain-lain Pemasukan';
    }
  }
}

export function mapCategoryToPaymentType(category?: string): PaymentReceiptType {
  const catL = (category || '').toLowerCase();
  if (catL.includes('sampah') && catL.includes('bulanan')) return 'iuran_bulanan_sampah';
  if (catL.includes('sampah')) return 'iuran_sampah';
  if (catL.includes('bulanan') || catL.includes('iuran')) return 'iuran_bulanan';
  if (catL.includes('fasum')) return 'sewa_fasum';
  if (catL.includes('sumbangan')) return 'sumbangan_sukarela';
  return 'pemasukan_lain';
}

export const LEGACY_FAKE_SEED_IDS = new Set([
  'jimpit-2026-11-11',
  'jimpit-2026-11-12',
  'trx-jimpit-2026-11-11',
  'trx-jimpit-2026-11-12'
]);

export function normalizeTransactionCategory(t: Partial<Transaction>): Transaction['category'] {
  const cleanType = String(t.type || '').trim().toLowerCase();
  const rawCat = String(t.category || '').trim();
  if (cleanType === 'pengeluaran' || cleanType === 'expense') {
    return (rawCat || 'Operasional & Lain-lain') as Transaction['category'];
  }
  const idL = String(t.id || '').toLowerCase();
  const catL = rawCat.toLowerCase();
  const descL = String(t.description || '').toLowerCase();
  if (
    idL.startsWith('trx-jimpit-') ||
    catL.includes('jimpit') ||
    (!rawCat && descL.includes('jimpit')) ||
    descL.startsWith('pemasukan jimpitan') ||
    descL.startsWith('pelunasan kekurangan jimpitan')
  ) {
    return 'Pemasukan Jimpitan Bulanan';
  }
  return (rawCat || 'Lain-lain Pemasukan') as Transaction['category'];
}

export function buildReconciledTransactions(
  baseTransactions: Transaction[],
  receipts: PaymentReceipt[],
  jimpitList: JimpitDailyReport[],
  deletedIdsList: string[],
  fasumBookingsList: FasumBooking[] = []
): Transaction[] {
  const deletedSet = new Set(deletedIdsList);
  const result: Transaction[] = [];
  const seenIds = new Set<string>();

  for (const t of baseTransactions) {
    if (
      !t ||
      !t.id ||
      LEGACY_FAKE_SEED_IDS.has(t.id) ||
      deletedSet.has(t.id) ||
      seenIds.has(t.id) ||
      isAutoCarryoverSaldoTransaction(t)
    ) {
      continue;
    }
    seenIds.add(t.id);
    const rawType = String(t.type || '').trim().toLowerCase();
    const cleanType = (rawType === 'pengeluaran' || rawType === 'expense' ? 'pengeluaran' : 'pemasukan') as
      | 'pemasukan'
      | 'pengeluaran';
    const normalizedCat = normalizeTransactionCategory({ ...t, type: cleanType });
    const fixedAmount =
      t.id === 'trx-saldo-awal-3123818' ? 3123818 : Number(t.amount) || 0;
    result.push({
      ...t,
      type: cleanType,
      amount: fixedAmount,
      category: normalizedCat
    });
  }

  // Ensure the 2026-11-01 opening Saldo Kas Awal (Rp 3.123.818) is always anchored unless explicitly deleted
  if (!deletedSet.has('trx-saldo-awal-3123818') && !seenIds.has('trx-saldo-awal-3123818')) {
    const hasNovOpeningSaldo = result.some(
      (t) =>
        isSaldoAwalTransaction(t) &&
        !isAutoCarryoverSaldoTransaction(t) &&
        getTransactionDateStr(t).startsWith('2026-11')
    );
    if (!hasNovOpeningSaldo) {
      seenIds.add('trx-saldo-awal-3123818');
      result.push({
        id: 'trx-saldo-awal-3123818',
        type: 'pemasukan',
        category: 'Saldo Kas Awal',
        amount: 3123818,
        date: '2026-11-01',
        description: 'Saldo Kas Awal Paguyuban GSS 1',
        recordedBy: 'Superadmin (Beni B 24)',
        userRole: 'superadmin',
        encryptedHash: 'hash-saldo-awal-3123818',
        isAnomaly: false,
        timestamp: new Date('2026-11-01T12:00:00').getTime()
      });
    }
  }

  for (const receipt of receipts) {
    if (!receipt || !receipt.id || deletedSet.has(receipt.id)) continue;
    const strippedId = receipt.id.replace(/^receipt-/, '');
    if (
      receipt.id.startsWith('receipt-trx-jimpit-') ||
      String(receipt.paymentType || '').toLowerCase() === 'jimpitan' ||
      (receipt.paymentTypeName || '').toLowerCase().includes('jimpit') ||
      (receipt.notes || '').toLowerCase().includes('jimpit')
    ) {
      continue;
    }
    const candidateTrxId = receipt.transactionId || `trx-sync-${receipt.id}`;
    if (
      LEGACY_FAKE_SEED_IDS.has(candidateTrxId) ||
      LEGACY_FAKE_SEED_IDS.has(strippedId) ||
      deletedSet.has(candidateTrxId) ||
      deletedSet.has(strippedId) ||
      deletedSet.has(`receipt-${candidateTrxId}`) ||
      seenIds.has(candidateTrxId)
    ) {
      continue;
    }
    const amount = Number(receipt.amount) || 0;
    if (amount <= 0) continue;

    const methodLabel =
      receipt.paymentMethod === 'transfer_bank_bri' || receipt.paymentMethod === 'transfer_bank'
        ? 'Transfer Bank BRI'
        : 'Tunai';
    const dateStr = receipt.date || getLocalDateString(new Date(receipt.createdAt || Date.now()));
    seenIds.add(candidateTrxId);

    result.push({
      id: candidateTrxId,
      type: 'pemasukan',
      category: mapPaymentTypeToCategory(receipt.paymentType, receipt.paymentTypeName),
      amount,
      date: dateStr,
      description: `${receipt.paymentTypeName} - ${receipt.residentName} (${receipt.residentHouse}) [No. Kwitansi: ${receipt.receiptNumber}] via ${methodLabel}${
        receipt.periodMonth ? ` - Periode: ${receipt.periodMonth}` : ''
      }${receipt.notes ? ` (${receipt.notes})` : ''}`,
      recordedBy: receipt.recordedBy || 'Bendahara Kas',
      userRole: receipt.recorderRole || 'bendahara1',
      sourceHouse: receipt.residentHouse,
      encryptedHash: `hash-sync-${candidateTrxId}`,
      isAnomaly: false,
      timestamp: receipt.createdAt ? new Date(receipt.createdAt).getTime() : new Date(`${dateStr}T12:00:00`).getTime()
    });
  }

  for (const report of jimpitList) {
    if (!report || !report.id || LEGACY_FAKE_SEED_IDS.has(report.id) || deletedSet.has(report.id)) continue;
    const isPelunasan = report.reportType === 'pelunasan' || report.id.startsWith('jimpit-pay-');
    const targetTrxId = report.transactionId || `trx-${report.id}`;
    if (LEGACY_FAKE_SEED_IDS.has(targetTrxId) || deletedSet.has(targetTrxId) || seenIds.has(targetTrxId)) continue;

    const amount = Number(report.totalNominal) || 0;
    if (amount <= 0) continue;

    if (!isPelunasan) {
      const hasDailyJimpitTrxForDate = result.some((t) => {
        if (t.type !== 'pemasukan' || t.date !== report.date) return false;
        const catL = String(t.category || '').toLowerCase();
        const descL = String(t.description || '').toLowerCase();
        return (catL.includes('jimpit') || descL.includes('jimpit')) && !descL.includes('pelunasan');
      });
      if (hasDailyJimpitTrxForDate) continue;
    }

    seenIds.add(targetTrxId);
    const ts = report.createdAt
      ? new Date(report.createdAt).getTime()
      : new Date(`${report.date}T21:00:00+07:00`).getTime();

    result.push({
      id: targetTrxId,
      type: 'pemasukan',
      category: 'Pemasukan Jimpitan Bulanan',
      amount,
      date: report.date,
      description: isPelunasan
        ? report.notes || `Pelunasan Kekurangan Jimpitan (${report.date})`
        : `Pemasukan Jimpitan Ronda Online (${report.day}, ${report.date}) oleh ${report.collectedBy}`,
      recordedBy: report.collectedBy,
      userRole: 'warga',
      encryptedHash: `hash-sync-${targetTrxId}`,
      isAnomaly: false,
      timestamp: Number.isFinite(ts) ? ts : Date.now()
    });
  }

  // Reconcile paid Fasum bookings in case their linked kas transaction wasn't synced yet
  for (const booking of fasumBookingsList) {
    if (!booking || !booking.id || deletedSet.has(booking.id)) continue;
    if (booking.paymentStatus !== 'lunas') continue;
    const fee = Number(booking.rentalFee) || 0;
    if (fee <= 0) continue;

    const targetTrxId = booking.transactionId || `trx-fasum-${booking.id}`;
    if (deletedSet.has(targetTrxId) || seenIds.has(targetTrxId)) continue;

    const bookingHouseClean = (booking.residentHouse || '').replace(/\s+/g, '').toUpperCase();
    const hasMatchingFasumTrx = result.some((t) => {
      if (t.type !== 'pemasukan' || t.date !== booking.date || (Number(t.amount) || 0) !== fee) return false;
      const catL = String(t.category || '').toLowerCase();
      if (!catL.includes('fasum')) return false;
      const tHouseClean = (t.sourceHouse || '').replace(/\s+/g, '').toUpperCase();
      const descL = String(t.description || '').toLowerCase();
      return (
        (bookingHouseClean && tHouseClean === bookingHouseClean) ||
        (booking.facilityName && descL.includes(booking.facilityName.toLowerCase()))
      );
    });
    if (hasMatchingFasumTrx) continue;

    seenIds.add(targetTrxId);
    const ts = booking.approvedAt
      ? new Date(booking.approvedAt.replace(' ', 'T')).getTime()
      : new Date(`${booking.date}T12:00:00`).getTime();

    result.push({
      id: targetTrxId,
      type: 'pemasukan',
      category: 'Sewa Fasum (Rp 30.000/bln)',
      amount: fee,
      date: booking.date,
      description: `Sewa Fasum: ${booking.facilityName} - ${booking.residentName} (${booking.residentHouse}) - Acara: ${booking.purpose}`,
      recordedBy: booking.approvedBy || 'Bendahara Paguyuban',
      userRole: 'bendahara1',
      sourceHouse: booking.residentHouse,
      encryptedHash: `hash-sync-${targetTrxId}`,
      isAnomaly: false,
      timestamp: Number.isFinite(ts) ? ts : Date.now()
    });
  }

  return result.sort((a, b) => {
    const dateA = a.date || '';
    const dateB = b.date || '';
    if (dateB !== dateA) return dateB.localeCompare(dateA);
    return (b.timestamp || 0) - (a.timestamp || 0);
  });
}

export interface ConfirmActionOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'primary';
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
}

interface AppContextType {
  currentUser: User | null;
  setCurrentUser: (user: User | null) => void;
  loginWithHouseNumber: (houseInput: string, passInput: string) => { success: boolean; message: string };
  loginAsResident: (resident: Resident) => void;
  switchRoleWithPassword: (houseNumber: string, passwordInput: string) => { success: boolean; message: string };
  logout: () => void;
  updateResidentProfile: (updates: { name: string; phone: string; familyMembers?: number; password?: string }) => Promise<void>;
  resetFeatureData: (feature: string) => Promise<void>;
  masterResetAllFeatures: () => Promise<void>;

  // Residents
  residents: Resident[];
  updateResident: (resident: Resident) => Promise<void>;
  toggleBerkasKependudukan: (residentId: string, status: boolean) => Promise<{ success: boolean; message: string }>;
  deleteResident: (id: string) => Promise<void>;
  addResident: (resident: Omit<Resident, 'id' | 'no'>) => Promise<void>;

  // Ronda & Jimpitan
  rondaSchedule: RondaGroup[];
  updateRondaGroup: (group: RondaGroup) => Promise<void>;
  jimpitReports: JimpitDailyReport[];
  submitDailyJimpit: (report: Omit<JimpitDailyReport, 'id' | 'createdAt'>) => Promise<void>;
  deleteJimpitReport: (id: string) => Promise<void>;
  payJimpitanDeficit: (residentId: string, amount: number, method: 'transfer' | 'cash', notes?: string) => Promise<{ success: boolean; message: string; transactionId?: string }>;
  removeRondaMember: (day: DayOfWeek, memberName: string) => Promise<void>;
  addRondaMember: (day: DayOfWeek, memberName: string) => Promise<void>;
  paidMissedRondaFines: string[];
  payMissedRondaFine: (dateStr: string, day: DayOfWeek, paidBy: string) => Promise<void>;

  // WhatsApp Iuran Warning
  whatsAppLogs: WhatsAppNotificationLog[];
  sendWhatsAppIuranWarning: (residentId: string) => Promise<{ success: boolean; url: string; log: WhatsAppNotificationLog }>;
  deleteWhatsAppLog: (id: string) => Promise<void>;

  // Inventory
  inventory: InventoryItem[];
  updateInventoryItem: (item: InventoryItem) => Promise<void>;
  deleteInventoryItem: (id: string) => Promise<void>;
  addInventoryItem: (item: Omit<InventoryItem, 'id' | 'no'>) => Promise<void>;
  borrowInventoryItem: (id: string, borrowerName: string) => Promise<void>;
  returnInventoryItem: (id: string) => Promise<void>;

  // Finance
  transactions: Transaction[];
  addTransaction: (
    trx: Omit<Transaction, 'id' | 'encryptedHash' | 'timestamp' | 'isAnomaly'>,
    options?: { skipReceiptCreation?: boolean }
  ) => Promise<Transaction>;
  deleteTransaction: (id: string) => Promise<void>;
  updateTransaction: (trx: Transaction) => Promise<void>;
  totalIncome: number;
  totalExpense: number;
  currentBalance: number;

  // Forum
  forumPosts: ForumPost[];
  createForumPost: (title: string, content: string, category: ForumPost['category']) => Promise<void>;
  updateForumPost: (post: ForumPost) => Promise<void>;
  addForumComment: (postId: string, content: string) => Promise<void>;
  deleteForumComment: (postId: string, commentId: string) => Promise<void>;
  togglePostLike: (postId: string) => Promise<void>;
  deleteForumPost: (postId: string) => Promise<void>;
  togglePinPost: (postId: string) => Promise<void>;

  // Loyalty Points & Benefit Catalog
  rewards: LoyaltyReward[];
  pointLogs: PointLog[];
  redeemReward: (rewardId: string) => { success: boolean; message: string };
  awardPoints: (userId: string, points: number, reason: string) => void;
  deletePointLog: (id: string) => Promise<void>;
  addReward: (reward: Omit<LoyaltyReward, 'id'> & { id?: string }) => Promise<void>;
  updateReward: (reward: LoyaltyReward) => Promise<void>;
  deleteReward: (rewardId: string) => Promise<void>;

  // Announcements & Email Alerts
  announcements: Announcement[];
  addAnnouncement: (title: string, message: string, category: Announcement['category'], isImportant?: boolean) => Promise<void>;
  deleteAnnouncement: (id: string) => Promise<void>;
  emailAlerts: EmailAlertLog[];
  clearEmailAlerts: () => void;

  // Info Blasts (Superadmin broadcast messages)
  infoBlasts: InfoBlast[];
  addInfoBlast: (blast: Omit<InfoBlast, 'id' | 'createdAt'>) => Promise<void>;
  updateInfoBlast: (blast: InfoBlast) => Promise<void>;
  deleteInfoBlast: (id: string) => Promise<void>;

  // Fasum Booking & Automatic Payment
  fasumBookings: FasumBooking[];
  addFasumBooking: (booking: Omit<FasumBooking, 'id' | 'createdAt' | 'e2eHash'>) => Promise<FasumBooking>;
  confirmFasumPayment: (bookingId: string, approvedBy?: string) => Promise<void>;
  updateFasumBookingStatus: (bookingId: string, status: FasumBooking['status'], notes?: string) => Promise<void>;
  updateFasumBooking: (booking: FasumBooking) => Promise<void>;
  deleteFasumBooking: (bookingId: string) => Promise<void>;

  // Fasum Facilities Management (Superadmin CRUD)
  fasumFacilitiesList: FasumFacilityConfig[];
  addFasumFacility: (facility: FasumFacilityConfig) => Promise<void>;
  updateFasumFacility: (facility: FasumFacilityConfig) => Promise<void>;
  deleteFasumFacility: (facilityId: string) => Promise<void>;

  // Cashier & Payment Receipts (Iuran 25k, Sampah 50k, Fasum, Sumbangan, Lain-lain)
  paymentReceipts: PaymentReceipt[];
  recordCashierPayment: (data: {
    residentId: string;
    residentName: string;
    residentHouse: string;
    residentPhone?: string;
    paymentType: PaymentReceiptType;
    paymentTypeName: string;
    amount: number;
    periodMonth?: string;
    paymentMethod: PaymentMethodType;
    date?: string;
    notes?: string;
  }) => Promise<PaymentReceipt>;
  updatePaymentReceipt: (receipt: PaymentReceipt) => Promise<void>;
  deletePaymentReceipt: (id: string) => Promise<void>;
  sendReceiptNotificationEmail: (receiptId: string) => Promise<{ success: boolean; message: string }>;

  // Absensi Warga (Ronda, Kerjabakti, Rapat Bulanan)
  attendanceSessions: AttendanceSession[];
  submitAttendanceSession: (session: Omit<AttendanceSession, 'id' | 'createdAt'>) => Promise<void>;
  updateAttendanceSession: (session: AttendanceSession) => Promise<void>;
  deleteAttendanceSession: (id: string) => Promise<void>;

  // Notulen Rapat Paguyuban
  meetingNotes: MeetingNote[];
  addMeetingNote: (note: Omit<MeetingNote, 'id' | 'createdAt'>) => Promise<void>;
  updateMeetingNoteStatus: (id: string, status: MeetingNoteStatus) => Promise<void>;
  updateMeetingNote: (note: MeetingNote) => Promise<void>;
  deleteMeetingNote: (id: string) => Promise<void>;
  awardPointsToResident: (residentId: string, points: number, reason: string) => Promise<void>;

  // Name Resolver by House Number Helper
  getResidentNameByHouse: (houseNumber: string, fallbackName?: string) => string;

  // Jimpitan Report Edit & Pre-November Deficit Sync
  updateJimpitReport: (report: JimpitDailyReport) => Promise<void>;
  syncPreNovJimpitanDeficits: (entries: Array<{ residentId: string; preNovDeficit: number }>) => Promise<void>;
  // Pengurus Modal
  isPengurusOpen: boolean;
  setIsPengurusOpen: (open: boolean) => void;

  // Active Sessions & Auto-Logout
  activeSessions: ActiveSession[];
  kickSession: (userId: string) => Promise<void>;
  inactivityNotice: string | null;
  clearInactivityNotice: () => void;

  // Nomor Telepon Penting Sedayu & Emergency Directory
  importantContacts: ImportantContact[];
  addImportantContact: (contact: Omit<ImportantContact, 'id'>) => Promise<ImportantContact>;
  updateImportantContact: (contact: ImportantContact) => Promise<void>;
  deleteImportantContact: (id: string) => Promise<void>;

  // Portal PIN state & updater
  portalPin: PortalPinConfig;
  updatePortalPin: (pinCode: string, periodLabel: string, notes?: string) => Promise<void>;

  // App Version Firebase Cloud Sync
  appVersionInfo: AppVersionConfig;
  hasNewerCloudVersion: boolean;

  // Sync state
  isCloudSynced: boolean;
  lastSyncedAt: string;
  triggerManualSync: () => void;
  activeView: string;
  setActiveView: (view: string) => void;
  deletedIds: string[];

  // Global Confirmation Dialog for all user actions
  confirmAction: (options: ConfirmActionOptions) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

// Default guest fallback user
export const defaultGuestUser: User = {
  id: '',
  username: 'Tamu',
  name: 'Tamu Warga',
  houseNumber: '',
  role: 'warga',
  points: 0
};

// Default logged in user: Beni, B 24 (Superadmin)
const defaultUser: User = {
  id: 'w-b24',
  username: 'GrissB24',
  name: 'BENI',
  houseNumber: 'B 24',
  role: 'superadmin',
  points: 0,
  phone: '0812-3456-7840'
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // User state - start null if not logged in
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const saved = sessionStorage.getItem('grisspo_user');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && (parsed.houseNumber === 'B 24' || parsed.username === 'GrissB24')) {
          return { ...parsed, role: 'superadmin', name: 'BENI' };
        }
        if (parsed && (parsed.houseNumber === 'A 13' || parsed.username === 'GrissA13') && (!parsed.role || parsed.role === 'warga')) {
          return { ...parsed, role: 'wakil_ketua' };
        }
        if (parsed && (parsed.houseNumber === 'B 08' || parsed.username === 'GrissB08') && (!parsed.role || parsed.role === 'warga')) {
          return { ...parsed, role: 'sekretaris' };
        }
        return parsed;
      } catch {
        return null;
      }
    }
    return null;
  });

  const [activeView, setActiveViewRaw] = useState<string>(() => {
    const saved = sessionStorage.getItem('grisspo_user');
    return saved ? 'dashboard' : 'jimpitan';
  });
  const [isCloudSynced, setIsCloudSynced] = useState<boolean>(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>(() => {
    return new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  });

  const triggerManualSyncImplRef = useRef<(() => Promise<void>) | null>(null);

  const triggerManualSync = () => {
    setLastSyncedAt(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    if (triggerManualSyncImplRef.current) {
      triggerManualSyncImplRef.current().catch((err) => {
        console.warn('Manual sync notice:', err);
      });
    }
  };

  const [isPengurusOpen, setIsPengurusOpen] = useState<boolean>(false);

  const defaultPortalPin: PortalPinConfig = {
    pinCode: '2105',
    periodLabel: 'November 2026',
    updatedAt: '15 November 2026',
    updatedBy: 'BAPAK BENI (Superadmin)',
    notes: 'PIN Portal Gerbang Utama Perum GSS 1. Portal dikunci setiap pukul 21.00 WIB dan wajib dikunci kembali setelah keluar/masuk.',
    history: []
  };

  const [portalPin, setPortalPin] = useState<PortalPinConfig>(() => {
    const saved = localStorage.getItem('grisspo_pin_portal');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.pinCode) return parsed;
      } catch {}
    }
    return defaultPortalPin;
  });

  const defaultAppVersionInfo: AppVersionConfig = {
    version: APP_VERSION,
    buildDate: APP_BUILD_DATE,
    buildCode: APP_BUILD_CODE,
    releaseName: APP_RELEASE_NAME
  };

  const [appVersionInfo, setAppVersionInfo] = useState<AppVersionConfig>(() => {
    try {
      const saved = localStorage.getItem('grisspo_app_version');
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<AppVersionConfig>;
        if (parsed?.version && compareAppVersions(parsed.version, APP_VERSION) > 0) {
          return {
            version: parsed.version,
            buildDate: parsed.buildDate || APP_BUILD_DATE,
            buildCode: parsed.buildCode || parsed.version,
            releaseName: parsed.releaseName || APP_RELEASE_NAME,
            updatedAt: parsed.updatedAt
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return defaultAppVersionInfo;
  });

  const hasSyncedAppVersionToCloudRef = useRef<boolean>(false);
  const hasNewerCloudVersion = compareAppVersions(appVersionInfo.version, APP_VERSION) > 0;

  // Active Sessions & 30-min Inactivity Tracking
  const [activeSessions, setActiveSessions] = useState<ActiveSession[]>([]);
  const [inactivityNotice, setInactivityNotice] = useState<string | null>(null);
  const clearInactivityNotice = () => setInactivityNotice(null);

  const currentUserRef = useRef<User | null>(currentUser);
  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const lastActivityTimeRef = useRef<number>(Date.now());
  const lastCloudHeartbeatRef = useRef<number>(0);
  const hasRegisteredSessionRef = useRef<boolean>(false);
  const firestoreQuotaExceededRef = useRef<boolean>(false);
  const cleanedDeletedIdsRef = useRef<Set<string>>(new Set());
  const hasAlertedQuotaRef = useRef<boolean>(false);

  const getPacificDateKey = (): string => {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Los_Angeles',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    } catch {
      // Fallback: Pacific Standard Time (UTC-8)
      return new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    }
  };

  const isQuotaExhaustedToday = (): boolean => {
    if (firestoreQuotaExceededRef.current) return true;
    const todayPt = getPacificDateKey();
    try {
      const legacyUtc = localStorage.getItem('grisspo_quota_exhausted_utc');
      if (legacyUtc) {
        localStorage.removeItem('grisspo_quota_exhausted_utc');
      }
      const savedDay = localStorage.getItem('grisspo_quota_exhausted_pt');
      if (savedDay && savedDay === todayPt) {
        firestoreQuotaExceededRef.current = true;
        return true;
      }
      if (savedDay && savedDay !== todayPt) {
        localStorage.removeItem('grisspo_quota_exhausted_pt');
      }
    } catch {
      // ignore storage errors
    }
    return false;
  };

  const isQuotaExceededError = (err: unknown): boolean => {
    const code = (err as any)?.code;
    const msg = String((err as any)?.message || err || '').toLowerCase();
    return code === 'resource-exhausted' || msg.includes('resource-exhausted') || msg.includes('quota');
  };

  const handleFirestoreWriteFailure = (err: unknown, contextLabel: string, _notifyUser = false) => {
    if (isQuotaExceededError(err)) {
      firestoreQuotaExceededRef.current = true;
      try {
        localStorage.setItem('grisspo_quota_exhausted_pt', getPacificDateKey());
      } catch {
        // ignore
      }
      // Halt Firestore SDK internal backoff write retries immediately for this tab
      disableNetwork(db).catch(() => {});
      if (!hasAlertedQuotaRef.current) {
        hasAlertedQuotaRef.current = true;
        console.warn(
          `Firestore daily write quota exceeded during ${contextLabel}. Cloud writes paused until next Pacific Time day reset; data remains saved locally.`
        );
      }
      return;
    }
    console.warn(`Firestore ${contextLabel} error:`, err);
  };

  // Persistent registry of local writes awaiting Firestore upload (prevents onSnapshot from wiping unsynced data)
  const unsyncedDocsRef = useRef<Record<string, { collection: string; id: string; updatedAt: string }>>((() => {
    try {
      const saved = localStorage.getItem('grisspo_unsynced_docs');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  })());

  const persistUnsyncedRegistry = () => {
    try {
      localStorage.setItem('grisspo_unsynced_docs', JSON.stringify(unsyncedDocsRef.current));
    } catch {
      // ignore storage errors
    }
  };

  const markDocUnsynced = (collectionName: string, docId: string) => {
    unsyncedDocsRef.current[`${collectionName}:${docId}`] = {
      collection: collectionName,
      id: docId,
      updatedAt: new Date().toISOString()
    };
    persistUnsyncedRegistry();
  };

  const clearDocUnsynced = (collectionName: string, docId: string) => {
    const key = `${collectionName}:${docId}`;
    if (unsyncedDocsRef.current[key]) {
      delete unsyncedDocsRef.current[key];
      persistUnsyncedRegistry();
    }
  };

  // Safe Firestore write wrappers that respect daily quota exhaustion across all operations
  const setDoc = async (reference: any, data: any, options?: any): Promise<void> => {
    if (isQuotaExhaustedToday()) return;
    try {
      if (options) {
        await rawSetDoc(reference, data, options);
      } else {
        await rawSetDoc(reference, data);
      }
    } catch (err) {
      handleFirestoreWriteFailure(err, 'setDoc', true);
      if (!isQuotaExceededError(err)) {
        throw err;
      }
    }
  };

  const safeCloudWrite = async (collectionName: string, docId: string, payload: any): Promise<boolean> => {
    markDocUnsynced(collectionName, docId);
    if (isQuotaExhaustedToday()) {
      return false;
    }
    try {
      await rawSetDoc(doc(db, collectionName, docId), sanitizeForFirestore(payload));
      clearDocUnsynced(collectionName, docId);
      return true;
    } catch (err) {
      handleFirestoreWriteFailure(err, `safeCloudWrite ${collectionName}/${docId}`, true);
      return false;
    }
  };

  const batchSyncResidentsToCloud = async (docsList: Resident[]): Promise<boolean> => {
    if (docsList.length === 0) return true;
    // Mark all target residents unsynced before any batch commit so onSnapshot cannot revert sibling docs mid-sync
    docsList.forEach((docRes) => markDocUnsynced('warga', docRes.id));
    if (isQuotaExhaustedToday()) return false;
    try {
      const CHUNK_SIZE = 400;
      for (let i = 0; i < docsList.length; i += CHUNK_SIZE) {
        const chunk = docsList.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        chunk.forEach((docRes) => {
          batch.set(doc(db, 'warga', docRes.id), sanitizeForFirestore(docRes));
        });
        await batch.commit();
        chunk.forEach((docRes) => clearDocUnsynced('warga', docRes.id));
      }
      return true;
    } catch (err) {
      handleFirestoreWriteFailure(err, `batchSyncResidentsToCloud (${docsList.length} docs)`, true);
      return false;
    }
  };

  const deleteDoc = async (reference: any): Promise<void> => {
    if (isQuotaExhaustedToday()) return;
    try {
      await rawDeleteDoc(reference);
    } catch (err) {
      handleFirestoreWriteFailure(err, 'deleteDoc', true);
      if (!isQuotaExceededError(err)) {
        throw err;
      }
    }
  };

  // Global Confirmation Dialog for all user actions (Hapus & Ubah data apapun)
  const [confirmDialog, setConfirmDialog] = useState<ConfirmActionOptions | null>(null);

  const confirmAction = (options: ConfirmActionOptions) => {
    setConfirmDialog(options);
  };

  const getClientDeviceInfo = (): string => {
    if (typeof navigator === 'undefined') return 'Desktop Browser';
    const ua = navigator.userAgent;
    if (/Android/i.test(ua)) return 'Android Smartphone';
    if (/iPhone/i.test(ua)) return 'Apple iPhone';
    if (/iPad/i.test(ua)) return 'Apple iPad';
    if (/Windows/i.test(ua)) return 'Windows PC';
    if (/Macintosh|Mac OS/i.test(ua)) return 'macOS Laptop';
    if (/Linux/i.test(ua)) return 'Linux PC';
    return 'Web Browser';
  };

  const syncActiveSessionToCloud = async (user: User, force = false) => {
    if (isQuotaExhaustedToday()) return;
    try {
      const lastSync = Number(localStorage.getItem('grisspo_last_session_sync') || '0');
      const lastUserId = localStorage.getItem('grisspo_last_session_uid') || '';
      if (!force && lastUserId === user.id && Date.now() - lastSync < 1800000) {
        hasRegisteredSessionRef.current = true;
        return;
      }
      const nowStr = new Date().toISOString();
      const sessionRef = doc(db, 'active_sessions', user.id);
      await setDoc(
        sessionRef,
        {
          sessionId: `sess_${user.id}_${Date.now()}`,
          userId: user.id,
          name: user.name,
          houseNumber: user.houseNumber,
          role: user.role,
          loginTime: nowStr,
          lastActive: nowStr,
          deviceInfo: getClientDeviceInfo()
        },
        { merge: true }
      );
      localStorage.setItem('grisspo_last_session_sync', String(Date.now()));
      localStorage.setItem('grisspo_last_session_uid', user.id);
      hasRegisteredSessionRef.current = true;
    } catch (e) {
      handleFirestoreWriteFailure(e, 'active_sessions sync');
    }
  };

  const removeActiveSessionFromCloud = async (userId: string) => {
    try {
      hasRegisteredSessionRef.current = false;
      localStorage.removeItem('grisspo_last_session_sync');
      localStorage.removeItem('grisspo_last_session_uid');
      await deleteDoc(doc(db, 'active_sessions', userId));
    } catch (e) {
      console.warn('Firestore active_sessions remove error:', e);
    }
  };

  const kickSession = async (userId: string) => {
    try {
      await deleteDoc(doc(db, 'active_sessions', userId));
      setActiveSessions((prev) => prev.filter((s) => s.userId !== userId));
    } catch (e) {
      console.warn('Firestore kickSession error:', e);
    }
  };

  // Track active session flag silently when restored from localStorage without firing boot writes
  useEffect(() => {
    if (currentUser) {
      hasRegisteredSessionRef.current = true;
    }
  }, [currentUser?.id]);

  // 600 Detik (10 Menit) Inactivity Auto-Logout
  const INACTIVITY_TIMEOUT_MS = 600 * 1000; // 600 detik (10 menit)

  useEffect(() => {
    if (!currentUser) return;

    lastActivityTimeRef.current = Date.now();

    const handleUserActivity = () => {
      lastActivityTimeRef.current = Date.now();
    };

    const activityEvents = ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'];
    activityEvents.forEach((ev) => window.addEventListener(ev, handleUserActivity, { passive: true }));

    const triggerInactivityLogout = () => {
      console.warn('GRISSPO Security: Auto-logout triggered after 600 seconds of user inactivity.');
      const userToLogout = currentUserRef.current;
      if (userToLogout) {
        removeActiveSessionFromCloud(userToLogout.id);
      }
      setCurrentUser(null);
      sessionStorage.removeItem('grisspo_user');
      setActiveView('jimpitan');
      setInactivityNotice(
        'Sesi portal GRISSPO Anda telah otomatis logout karena tidak ada aktivitas selama 600 detik (10 menit) demi menjaga keamanan data warga. Silakan login kembali.'
      );
    };

    // Auto-Logout saat pengguna kembali ke tab jika telah lebih dari 600 detik tidak aktif
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && currentUserRef.current) {
        const elapsed = Date.now() - lastActivityTimeRef.current;
        if (elapsed >= INACTIVITY_TIMEOUT_MS) {
          triggerInactivityLogout();
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const checkInterval = setInterval(() => {
      const now = Date.now();
      const elapsed = now - lastActivityTimeRef.current;

      if (elapsed >= INACTIVITY_TIMEOUT_MS) {
        triggerInactivityLogout();
      } else if (
        currentUserRef.current &&
        !isQuotaExhaustedToday() &&
        elapsed < 60000 &&
        now - lastCloudHeartbeatRef.current > 900000
      ) {
        // Send heartbeat to Firestore at most once every 15 minutes to conserve daily write quota
        lastCloudHeartbeatRef.current = now;
        const sessionRef = doc(db, 'active_sessions', currentUserRef.current.id);
        setDoc(sessionRef, { lastActive: new Date().toISOString() }, { merge: true }).catch((e) => {
          handleFirestoreWriteFailure(e, 'session heartbeat');
        });
      }
    }, 5000);

    return () => {
      activityEvents.forEach((ev) => window.removeEventListener(ev, handleUserActivity));
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearInterval(checkInterval);
    };
  }, [currentUser]);

  // Track permanently deleted IDs so deleted master data NEVER resurrects across any device
  const initialDeletedIds: string[] = (() => {
    try {
      const saved = localStorage.getItem('grisspo_deleted_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  })();

  const [deletedIds, setDeletedIds] = useState<string[]>(initialDeletedIds);
  const deletedIdsRef = useRef<string[]>(initialDeletedIds);

  useEffect(() => {
    deletedIdsRef.current = deletedIds;
  }, [deletedIds]);

  // Residents
  const [residents, setResidents] = useState<Resident[]>(() => {
    const saved = localStorage.getItem('grisspo_residents');
    if (saved) {
      try {
        const list: Resident[] = JSON.parse(saved);
        return list
          .filter((r) => !initialDeletedIds.includes(r.id))
          .map((r) => {
            if (r.houseNumber === 'B 24') return { ...r, role: 'superadmin' };
            if (r.houseNumber === 'B 02') return { ...r, role: 'bendahara1' };
            if (r.houseNumber === 'C 15') return { ...r, role: 'bendahara2' };
            if (r.houseNumber === 'B 23') return { ...r, role: 'admin_inventaris' };
            if (r.houseNumber === 'C 12') return { ...r, role: 'koordinator_kamtibmas' };
            if (r.houseNumber === 'A 13' && (!r.role || r.role === 'warga')) return { ...r, role: 'wakil_ketua' };
            if (r.houseNumber === 'B 08' && (!r.role || r.role === 'warga')) return { ...r, role: 'sekretaris' };
            if (r.houseNumber === 'B 25' && (!r.name || r.name.includes('DEWO') || r.name === 'BAPAK DEWO')) return { ...r, name: 'DEWA ANUGRAH SENKI' };
            if (r.houseNumber === 'A 11' && r.role === 'bendahara1') return { ...r, role: 'warga' };
            if (r.houseNumber === 'B 26' && r.role === 'admin_inventaris') return { ...r, role: 'warga' };
            if (r.houseNumber === 'C 10' && r.role === 'superadmin') return { ...r, role: 'warga' };
            return r;
          });
      } catch {
        return initialResidents.filter((r) => !initialDeletedIds.includes(r.id));
      }
    }
    return initialResidents.filter((r) => !initialDeletedIds.includes(r.id));
  });

  // Inventory
  const [inventory, setInventory] = useState<InventoryItem[]>(() => {
    const saved = localStorage.getItem('grisspo_inventory');
    const base: InventoryItem[] = saved ? JSON.parse(saved) : initialInventory;
    return base.filter((i) => !initialDeletedIds.includes(i.id));
  });

  // Ronda Schedule
  const [rondaSchedule, setRondaSchedule] = useState<RondaGroup[]>(() => {
    const saved = localStorage.getItem('grisspo_ronda_schedule');
    return saved ? JSON.parse(saved) : initialRondaSchedule;
  });

  // Jimpitan Reports (strip erroneous Nov 11-12 dummy seed IDs while preserving all real petugas submissions)
  const [jimpitReports, setJimpitReports] = useState<JimpitDailyReport[]>(() => {
    let savedList: JimpitDailyReport[] = [];
    try {
      const saved = localStorage.getItem('grisspo_jimpit_reports');
      savedList = saved ? JSON.parse(saved) : [];
    } catch {
      savedList = [];
    }
    const deletedSet = new Set(initialDeletedIds);
    const result: JimpitDailyReport[] = [];
    const seenIds = new Set<string>();
    for (const item of savedList) {
      if (!item || !item.id || LEGACY_FAKE_SEED_IDS.has(item.id) || deletedSet.has(item.id) || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      result.push(item);
    }
    return result.sort((a, b) => {
      if (b.date !== a.date) return (b.date || '').localeCompare(a.date || '');
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });
  });

  const [paidMissedRondaFines, setPaidMissedRondaFines] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('grisspo_paid_missed_ronda_fines');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem('grisspo_paid_missed_ronda_fines', JSON.stringify(paidMissedRondaFines));
  }, [paidMissedRondaFines]);

  const payMissedRondaFine = async (dateStr: string, day: DayOfWeek, paidBy: string) => {
    const fineKey = `${dateStr}-${day}`;
    if (paidMissedRondaFines.includes(fineKey)) return;

    const now = Date.now();
    const trxId = `trx-denda-ronda-${now}`;
    const newTrx: Transaction = {
      id: trxId,
      type: 'pemasukan',
      category: 'Lain-lain Pemasukan',
      amount: 15000,
      date: dateStr,
      description: `Denda Absen Ronda Kelompok ${day} Tanggal ${dateStr} (Dibayar oleh ${paidBy})`,
      recordedBy: paidBy,
      userRole: currentUser?.role || 'warga',
      encryptedHash: await computeTransactionHash('pemasukan', 'Lain-lain Pemasukan', 15000, dateStr, paidBy, now),
      isAnomaly: false,
      timestamp: now
    };

    const nextTrx = [newTrx, ...transactionsRef.current];
    transactionsRef.current = nextTrx;
    setTransactions(nextTrx);
    await safeCloudWrite('keuangan_transaksi', newTrx.id, newTrx);

    const nextFines = [...paidMissedRondaFines, fineKey];
    setPaidMissedRondaFines(nextFines);
    localStorage.setItem('grisspo_paid_missed_ronda_fines', JSON.stringify(nextFines));
  };

  // Transactions
  const [transactions, setTransactions] = useState<Transaction[]>(() => {
    const saved = localStorage.getItem('grisspo_transactions');
    let base: Transaction[] = saved ? JSON.parse(saved) : initialTransactions;

    let foundOpeningSaldo = false;
    base = base
      .filter((t) => t && t.id && !isAutoCarryoverSaldoTransaction(t))
      .map((t) => {
        const cleanCat = normalizeTransactionCategory(t);
        if (
          t.id === 'trx-saldo-awal-3123818' ||
          (isSaldoAwalTransaction({ category: cleanCat, description: t.description }) &&
            getTransactionDateStr(t).startsWith('2026-11'))
        ) {
          foundOpeningSaldo = true;
          return {
            ...t,
            amount: t.id === 'trx-saldo-awal-3123818' ? 3123818 : Number(t.amount) || 0,
            category: 'Saldo Kas Awal'
          };
        }
        return t;
      });

    if (!foundOpeningSaldo && !initialDeletedIds.includes('trx-saldo-awal-3123818')) {
      base = [
        {
          id: 'trx-saldo-awal-3123818',
          type: 'pemasukan',
          category: 'Saldo Kas Awal',
          amount: 3123818,
          date: '2026-11-01',
          description: 'Saldo Kas Awal Paguyuban GSS 1',
          recordedBy: 'Superadmin (Beni B 24)',
          userRole: 'superadmin',
          encryptedHash: 'hash-saldo-awal-3123818',
          isAnomaly: false,
          timestamp: new Date('2026-11-01T12:00:00').getTime()
        },
        ...base
      ];
    }

    return base
      .filter((t) => t && t.id && !LEGACY_FAKE_SEED_IDS.has(t.id) && !initialDeletedIds.includes(t.id))
      .map((t) => {
        const rawType = String(t.type || '').trim().toLowerCase();
        const cleanType = (rawType === 'pengeluaran' || rawType === 'expense' ? 'pengeluaran' : 'pemasukan') as 'pemasukan' | 'pengeluaran';
        return {
          ...t,
          amount: t.id === 'trx-saldo-awal-3123818' ? 3123818 : Number(t.amount) || 0,
          type: cleanType,
          category: normalizeTransactionCategory({ ...t, type: cleanType })
        };
      });
  });

  // Forum Posts
  const [forumPosts, setForumPosts] = useState<ForumPost[]>(() => {
    const saved = localStorage.getItem('grisspo_forum_posts');
    const base: ForumPost[] = saved ? JSON.parse(saved) : initialForumPosts;
    return base.filter((p) => !initialDeletedIds.includes(p.id));
  });

  // Rewards
  const [rewards, setRewards] = useState<LoyaltyReward[]>(() => {
    const saved = localStorage.getItem('grisspo_rewards');
    return saved ? JSON.parse(saved) : initialRewards;
  });

  // Point Logs
  const [pointLogs, setPointLogs] = useState<PointLog[]>(() => {
    const saved = localStorage.getItem('grisspo_point_logs');
    return saved ? JSON.parse(saved) : [];
  });

  // Announcements
  const [announcements, setAnnouncements] = useState<Announcement[]>(() => {
    const saved = localStorage.getItem('grisspo_announcements');
    const base: Announcement[] = saved ? JSON.parse(saved) : initialAnnouncements;
    return base.filter((a) => !initialDeletedIds.includes(a.id));
  });

  // Info Blasts
  const [infoBlasts, setInfoBlasts] = useState<InfoBlast[]>(() => {
    const saved = localStorage.getItem('grisspo_info_blasts');
    const base: InfoBlast[] = saved ? JSON.parse(saved) : [];
    return base.filter((b) => !initialDeletedIds.includes(b.id));
  });

  // Fasum Bookings
  const [fasumBookings, setFasumBookings] = useState<FasumBooking[]>(() => {
    const saved = localStorage.getItem('grisspo_fasum_bookings');
    const base: FasumBooking[] = saved ? JSON.parse(saved) : initialFasumBookings;
    return base.filter((b) => !initialDeletedIds.includes(b.id));
  });

  // Fasum Facilities Config List (Superadmin dynamic CRUD)
  const [fasumFacilitiesList, setFasumFacilitiesList] = useState<FasumFacilityConfig[]>(() => {
    const saved = localStorage.getItem('grisspo_fasum_facilities');
    let list: FasumFacilityConfig[] = saved ? JSON.parse(saved) : fasumFacilities;
    if (!list.some((f) => f.id === 'lahan_parkir')) {
      list = [
        ...list,
        {
          id: 'lahan_parkir',
          name: 'Sewa Lahan Parkir / Carport',
          category: 'Fasilitas Lahan',
          defaultFee: 30000,
          unit: 'per bulan',
          capacity: '1 Slot Kendaraan',
          description: 'Sewa bulanan pemanfaatan lahan fasum / carport / area parkir lingkungan perumahan GSS 1.',
          facilitiesIncluded: ['1 Slot Area Parkir / Lahan Terkelola', 'Akses Lingkungan Aman & Tertib'],
          rules: ['Tidak menghalangi akses jalan warga lain', 'Kendaraan wajib dikunci ganda saat malam hari'],
          icon: 'Car',
          badgeColor: 'bg-rose-100 text-rose-800 border-emerald-200'
        }
      ];
    } else {
      list = list.map((f) => (f.id === 'lahan_parkir' ? { ...f, defaultFee: 30000 } : f));
    }
    return list;
  });

  // Loket Pembayaran Kas & Kwitansi Resmi
  const [paymentReceipts, setPaymentReceipts] = useState<PaymentReceipt[]>(() => {
    try {
      const saved = localStorage.getItem('grisspo_payment_receipts');
      const base: PaymentReceipt[] = saved ? JSON.parse(saved) : [];
      return base.filter((p) => p && p.id && !initialDeletedIds.includes(p.id));
    } catch {
      return [];
    }
  });

  // Absensi Records (Ronda, Kerjabakti, Rapat Bulanan) - preserve petugas submissions first
  const [attendanceSessions, setAttendanceSessions] = useState<AttendanceSession[]>(() => {
    let savedList: AttendanceSession[] = [];
    try {
      const saved = localStorage.getItem('grisspo_attendance_sessions');
      savedList = saved ? JSON.parse(saved) : [];
    } catch {
      savedList = [];
    }
    const deletedSet = new Set(initialDeletedIds);
    const result: AttendanceSession[] = [];
    const seenIds = new Set<string>();
    for (const item of savedList) {
      if (!item || !item.id || deletedSet.has(item.id) || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      result.push(item);
    }
    for (const seed of initialAttendanceSessions) {
      if (deletedSet.has(seed.id) || seenIds.has(seed.id)) continue;
      const hasSessionForDate = result.some((s) => s.date === seed.date && s.type === seed.type);
      if (!hasSessionForDate) {
        seenIds.add(seed.id);
        result.push(seed);
      }
    }
    return result.sort((a, b) => {
      if (b.date !== a.date) return (b.date || '').localeCompare(a.date || '');
      return new Date(b.createdAt || b.date || 0).getTime() - new Date(a.createdAt || a.date || 0).getTime();
    });
  });

  // Notulen Rapat Paguyuban
  const [meetingNotes, setMeetingNotes] = useState<MeetingNote[]>(() => {
    const saved = localStorage.getItem('grisspo_meeting_notes');
    const base: MeetingNote[] = saved ? JSON.parse(saved) : initialMeetingNotes;
    return base.filter((m) => !initialDeletedIds.includes(m.id));
  });

  // Nomor Telepon Penting Sedayu & Emergency Directory
  const [importantContacts, setImportantContacts] = useState<ImportantContact[]>(() => {
    const saved = localStorage.getItem('grisspo_important_contacts');
    const base: ImportantContact[] = saved ? JSON.parse(saved) : initialImportantContacts;
    return base.filter((c) => !initialDeletedIds.includes(c.id));
  });

  const [emailAlerts, setEmailAlerts] = useState<EmailAlertLog[]>([]);

  const residentsRef = useRef<Resident[]>(residents);
  const jimpitReportsRef = useRef<JimpitDailyReport[]>(jimpitReports);
  const transactionsRef = useRef<Transaction[]>(transactions);
  const paymentReceiptsRef = useRef<PaymentReceipt[]>(paymentReceipts);
  const attendanceSessionsRef = useRef<AttendanceSession[]>(attendanceSessions);
  const fasumBookingsRef = useRef<FasumBooking[]>(fasumBookings);
  const pointLogsRef = useRef<PointLog[]>(pointLogs);
  const rewardsRef = useRef<LoyaltyReward[]>(rewards);

  const hasLoadedWargaFromCloudRef = useRef<boolean>(false);
  const hasLoadedJimpitFromCloudRef = useRef<boolean>(false);
  const hasLoadedTrxFromCloudRef = useRef<boolean>(false);
  const hasLoadedPointLogsFromCloudRef = useRef<boolean>(false);
  const hasLoadedAbsensiFromCloudRef = useRef<boolean>(false);
  const isRunningCloudRepairRef = useRef<boolean>(false);
  const cloudRolloverDoneForMonthRef = useRef<string | null>(null);
  const [cloudLoadVersion, setCloudLoadVersion] = useState<number>(0);

  useEffect(() => { residentsRef.current = residents; }, [residents]);
  useEffect(() => { jimpitReportsRef.current = jimpitReports; }, [jimpitReports]);
  useEffect(() => { transactionsRef.current = transactions; }, [transactions]);
  useEffect(() => { paymentReceiptsRef.current = paymentReceipts; }, [paymentReceipts]);
  useEffect(() => { attendanceSessionsRef.current = attendanceSessions; }, [attendanceSessions]);
  useEffect(() => { fasumBookingsRef.current = fasumBookings; }, [fasumBookings]);
  useEffect(() => { pointLogsRef.current = pointLogs; }, [pointLogs]);
  useEffect(() => { rewardsRef.current = rewards; }, [rewards]);

  const syncCurrentUserFromResidents = (resList: Resident[]) => {
    const active = currentUserRef.current;
    if (!active) return;
    const activeHouseKey = normalizeHouseKey(active.houseNumber);
    const matched = resList.find(
      (r) => r.id === active.id || (activeHouseKey && normalizeHouseKey(r.houseNumber) === activeHouseKey)
    );
    if (!matched) return;
    if (
      matched.points !== active.points ||
      matched.name !== active.name ||
      matched.phone !== active.phone ||
      matched.role !== active.role
    ) {
      const updatedUser: User = {
        ...active,
        name: matched.name,
        phone: matched.phone,
        role: matched.role,
        points: matched.points || 0
      };
      currentUserRef.current = updatedUser;
      setCurrentUser(updatedUser);
      try {
        sessionStorage.setItem('grisspo_user', JSON.stringify(updatedUser));
      } catch {}
    }
  };

  const setActiveView = (view: string) => {
    const activeUser = currentUserRef.current;
    if (activeUser && view !== 'jimpitan') {
      const cleanHouse = (activeUser.houseNumber || '').replace(/\s+/g, '').toUpperCase();
      const matched = residentsRef.current.find(
        (r) =>
          (cleanHouse && r.houseNumber.replace(/\s+/g, '').toUpperCase() === cleanHouse) ||
          (activeUser.id && r.id === activeUser.id)
      );
      if (isResidentLockedByArrears(matched)) {
        setActiveViewRaw('jimpitan');
        return;
      }
    }
    setActiveViewRaw(view);
  };

  // Automatically lock all views except Jimpit if current user has >= 2 months unpaid iuran
  useEffect(() => {
    if (!currentUser) return;
    const cleanHouse = (currentUser.houseNumber || '').replace(/\s+/g, '').toUpperCase();
    const matched = residents.find(
      (r) =>
        (cleanHouse && r.houseNumber.replace(/\s+/g, '').toUpperCase() === cleanHouse) ||
        (currentUser.id && r.id === currentUser.id)
    );
    if (isResidentLockedByArrears(matched) && activeView !== 'jimpitan') {
      setActiveViewRaw('jimpitan');
    }
  }, [currentUser, residents, activeView]);

  // Function to mark an item as deleted permanently and sync to Firestore
  const markAsDeleted = async (id: string, collectionName?: string) => {
    if (collectionName) {
      clearDocUnsynced(collectionName, id);
    }
    setDeletedIds((prev) => {
      const next = Array.from(new Set([...prev, id]));
      localStorage.setItem('grisspo_deleted_ids', JSON.stringify(next));
      deletedIdsRef.current = next;
      return next;
    });

    // Immediate optimistic local purge across all arrays
    setResidents((prev) => prev.filter((r) => r.id !== id));
    setTransactions((prev) => prev.filter((t) => t.id !== id));
    setPaymentReceipts((prev) => prev.filter((p) => p.id !== id));
    setInventory((prev) => prev.filter((i) => i.id !== id));
    setJimpitReports((prev) => prev.filter((r) => r.id !== id));
    setForumPosts((prev) => prev.filter((p) => p.id !== id));
    setAnnouncements((prev) => prev.filter((a) => a.id !== id));
    setFasumBookings((prev) => prev.filter((b) => b.id !== id));
    setWhatsAppLogs((prev) => prev.filter((w) => w.id !== id));
    setAttendanceSessions((prev) => prev.filter((s) => s.id !== id));
    setMeetingNotes((prev) => prev.filter((m) => m.id !== id));
    setImportantContacts((prev) => prev.filter((c) => c.id !== id));
    setPointLogs((prev) => prev.filter((p) => p.id !== id));

    // Save to Firestore system_deleted_ids so ALL devices receive this deletion in real-time
    if (!isQuotaExhaustedToday()) {
      try {
        await setDoc(doc(db, 'system_deleted_ids', id), {
          id,
          collection: collectionName || 'general',
          deletedAt: new Date().toISOString(),
          deletedBy: currentUser?.name || 'Superadmin'
        });
      } catch (err) {
        handleFirestoreWriteFailure(err, 'system_deleted_ids sync');
      }
    }
  };

  // WhatsApp Notification Logs for Iuran Arrears
  const [whatsAppLogs, setWhatsAppLogs] = useState<WhatsAppNotificationLog[]>(() => {
    const saved = localStorage.getItem('grisspo_wa_logs');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        return [];
      }
    }
    return [];
  });

  // Watch deletedIds to ensure any real-time deletion from other devices purges local state instantly
  useEffect(() => {
    if (deletedIds.length === 0) return;
    setResidents((prev) => prev.filter((r) => !deletedIds.includes(r.id)));
    setTransactions((prev) => prev.filter((t) => !deletedIds.includes(t.id)));
    setPaymentReceipts((prev) =>
      prev.filter(
        (p) =>
          !deletedIds.includes(p.id) &&
          (!p.transactionId || !deletedIds.includes(p.transactionId)) &&
          !deletedIds.includes(p.id.replace(/^receipt-/, ''))
      )
    );
    setInventory((prev) => prev.filter((i) => !deletedIds.includes(i.id)));
    setJimpitReports((prev) => prev.filter((r) => !deletedIds.includes(r.id)));
    setForumPosts((prev) => prev.filter((p) => !deletedIds.includes(p.id)));
    setAnnouncements((prev) => prev.filter((a) => !deletedIds.includes(a.id)));
    setFasumBookings((prev) => prev.filter((b) => !deletedIds.includes(b.id)));
    setWhatsAppLogs((prev) => prev.filter((w) => !deletedIds.includes(w.id)));
    setAttendanceSessions((prev) => prev.filter((s) => !deletedIds.includes(s.id)));
    setMeetingNotes((prev) => prev.filter((m) => !deletedIds.includes(m.id)));
    setPointLogs((prev) => prev.filter((p) => !deletedIds.includes(p.id)));
  }, [deletedIds]);

  // Non-destructive merge helpers so Firestore listeners NEVER wipe locally saved/unsynced petugas inputs or Nov 11-12 records
  const normalizeResidentDefaultRole = (r: Resident): Resident => {
    const cleanHouse = normalizeHouseKey(r.houseNumber);
    if (cleanHouse === 'A13' && (!r.role || r.role === 'warga')) {
      return { ...r, role: 'wakil_ketua' };
    }
    if (cleanHouse === 'B08' && (!r.role || r.role === 'warga')) {
      return { ...r, role: 'sekretaris' };
    }
    return r;
  };

  const mergeResidentsList = (cloudList: Resident[], localList: Resident[]): Resident[] => {
    const deletedSet = new Set(deletedIdsRef.current);
    const map = new Map<string, Resident>();
    for (const item of cloudList) {
      if (item && item.id && !deletedSet.has(item.id)) map.set(item.id, normalizeResidentDefaultRole(item));
    }
    for (const localItem of localList) {
      if (!localItem || !localItem.id || deletedSet.has(localItem.id)) continue;
      if (unsyncedDocsRef.current[`warga:${localItem.id}`] || !map.has(localItem.id)) {
        map.set(localItem.id, normalizeResidentDefaultRole(localItem));
      }
    }
    return Array.from(map.values()).sort((a, b) => (a.no || 0) - (b.no || 0));
  };

  const mergeTransactionsList = (
    cloudList: Transaction[],
    localList: Transaction[],
    cloudLoaded: boolean = false
  ): Transaction[] => {
    const deletedSet = new Set(deletedIdsRef.current);
    const map = new Map<string, Transaction>();
    for (const item of cloudList) {
      if (
        item &&
        item.id &&
        !LEGACY_FAKE_SEED_IDS.has(item.id) &&
        !deletedSet.has(item.id) &&
        !isAutoCarryoverSaldoTransaction(item)
      ) {
        const rawType = String(item.type || '').trim().toLowerCase();
        const cleanType = (rawType === 'pengeluaran' || rawType === 'expense' ? 'pengeluaran' : 'pemasukan') as 'pemasukan' | 'pengeluaran';
        map.set(item.id, {
          ...item,
          amount: item.id === 'trx-saldo-awal-3123818' ? 3123818 : Number(item.amount) || 0,
          type: cleanType,
          category: normalizeTransactionCategory({ ...item, type: cleanType })
        });
      }
    }
    for (const localItem of localList) {
      if (
        !localItem ||
        !localItem.id ||
        LEGACY_FAKE_SEED_IDS.has(localItem.id) ||
        deletedSet.has(localItem.id) ||
        isAutoCarryoverSaldoTransaction(localItem)
      ) {
        continue;
      }
      const isUnsynced = Boolean(unsyncedDocsRef.current[`keuangan_transaksi:${localItem.id}`]);
      const isAnchorOpeningSaldo = localItem.id === 'trx-saldo-awal-3123818';
      if (isUnsynced || isAnchorOpeningSaldo || (!cloudLoaded && !map.has(localItem.id))) {
        const rawType = String(localItem.type || '').trim().toLowerCase();
        const cleanType = (rawType === 'pengeluaran' || rawType === 'expense' ? 'pengeluaran' : 'pemasukan') as 'pemasukan' | 'pengeluaran';
        map.set(localItem.id, {
          ...localItem,
          amount: localItem.id === 'trx-saldo-awal-3123818' ? 3123818 : Number(localItem.amount) || 0,
          type: cleanType,
          category: normalizeTransactionCategory({ ...localItem, type: cleanType })
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      const dateA = a.date || '';
      const dateB = b.date || '';
      if (dateB !== dateA) return dateB.localeCompare(dateA);
      return (b.timestamp || 0) - (a.timestamp || 0);
    });
  };

  const mergeJimpitList = (
    cloudList: JimpitDailyReport[],
    localList: JimpitDailyReport[],
    cloudLoaded: boolean = false
  ): JimpitDailyReport[] => {
    const deletedSet = new Set(deletedIdsRef.current);
    const map = new Map<string, JimpitDailyReport>();
    for (const item of cloudList) {
      if (item && item.id && !LEGACY_FAKE_SEED_IDS.has(item.id) && !deletedSet.has(item.id)) map.set(item.id, item);
    }
    for (const localItem of localList) {
      if (!localItem || !localItem.id || LEGACY_FAKE_SEED_IDS.has(localItem.id) || deletedSet.has(localItem.id)) continue;
      if (unsyncedDocsRef.current[`jimpitan_records:${localItem.id}`] || (!cloudLoaded && !map.has(localItem.id))) {
        map.set(localItem.id, localItem);
      }
    }
    const merged = Array.from(map.values());
    return merged.sort((a, b) => {
      if (b.date !== a.date) return (b.date || '').localeCompare(a.date || '');
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });
  };

  const mergeAttendanceList = (cloudList: AttendanceSession[], localList: AttendanceSession[]): AttendanceSession[] => {
    const deletedSet = new Set(deletedIdsRef.current);
    const map = new Map<string, AttendanceSession>();
    for (const item of cloudList) {
      if (item && item.id && !deletedSet.has(item.id)) map.set(item.id, item);
    }
    for (const localItem of localList) {
      if (!localItem || !localItem.id || deletedSet.has(localItem.id)) continue;
      if (unsyncedDocsRef.current[`absensi_records:${localItem.id}`] || !map.has(localItem.id)) {
        map.set(localItem.id, localItem);
      }
    }
    const merged = Array.from(map.values());
    for (const seed of initialAttendanceSessions) {
      if (deletedSet.has(seed.id) || map.has(seed.id)) continue;
      const hasForDate = merged.some((s) => s.date === seed.date && s.type === seed.type);
      if (!hasForDate) {
        merged.push(seed);
      }
    }
    return merged.sort((a, b) => {
      if (b.date !== a.date) return (b.date || '').localeCompare(a.date || '');
      return new Date(b.createdAt || b.date || 0).getTime() - new Date(a.createdAt || a.date || 0).getTime();
    });
  };

  const mergeReceiptsList = (
    cloudList: PaymentReceipt[],
    localList: PaymentReceipt[],
    cloudLoaded: boolean = false
  ): PaymentReceipt[] => {
    const deletedSet = new Set(deletedIdsRef.current);
    const isReceiptDeleted = (item: PaymentReceipt) => {
      const stripped = (item.id || '').replace(/^receipt-/, '');
      return (
        deletedSet.has(item.id) ||
        LEGACY_FAKE_SEED_IDS.has(stripped) ||
        deletedSet.has(stripped) ||
        (item.transactionId
          ? deletedSet.has(item.transactionId) || LEGACY_FAKE_SEED_IDS.has(item.transactionId)
          : false)
      );
    };
    const map = new Map<string, PaymentReceipt>();
    for (const item of cloudList) {
      if (item && item.id && !isReceiptDeleted(item)) map.set(item.id, item);
    }
    for (const localItem of localList) {
      if (!localItem || !localItem.id || isReceiptDeleted(localItem)) continue;
      if (unsyncedDocsRef.current[`pembayaran_kwitansi:${localItem.id}`] || (!cloudLoaded && !map.has(localItem.id))) {
        map.set(localItem.id, localItem);
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      const dateA = a.date || a.createdAt?.slice(0, 10) || '';
      const dateB = b.date || b.createdAt?.slice(0, 10) || '';
      if (dateB !== dateA) return dateB.localeCompare(dateA);
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });
  };

  const mergePointLogsList = (cloudList: PointLog[], localList: PointLog[]): PointLog[] => {
    const deletedSet = new Set(deletedIdsRef.current);
    const map = new Map<string, PointLog>();
    for (const item of cloudList) {
      if (item && item.id && !deletedSet.has(item.id)) map.set(item.id, item);
    }
    for (const localItem of localList) {
      if (!localItem || !localItem.id || deletedSet.has(localItem.id)) continue;
      if (unsyncedDocsRef.current[`point_logs:${localItem.id}`] || !map.has(localItem.id)) {
        map.set(localItem.id, localItem);
      }
    }
    return Array.from(map.values()).sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
  };

  const flushUnsyncedToCloud = async () => {
    if (isQuotaExhaustedToday()) return;
    const entries = Object.values(unsyncedDocsRef.current);
    for (const entry of entries) {
      if (isQuotaExhaustedToday()) break;
      if (LEGACY_FAKE_SEED_IDS.has(entry.id) || deletedIdsRef.current.includes(entry.id)) {
        clearDocUnsynced(entry.collection, entry.id);
        continue;
      }
      let payload: any = null;
      switch (entry.collection) {
        case 'jimpitan_records':
          payload = jimpitReportsRef.current.find((r) => r.id === entry.id);
          break;
        case 'absensi_records':
          payload = attendanceSessionsRef.current.find((s) => s.id === entry.id);
          break;
        case 'keuangan_transaksi':
          payload = transactionsRef.current.find((t) => t.id === entry.id);
          break;
        case 'pembayaran_kwitansi':
          payload = paymentReceiptsRef.current.find((p) => p.id === entry.id);
          break;
        case 'warga':
          payload = residentsRef.current.find((r) => r.id === entry.id);
          break;
        case 'fasum_bookings':
          payload = fasumBookingsRef.current.find((b) => b.id === entry.id);
          break;
        case 'point_logs':
          payload = pointLogsRef.current.find((p) => p.id === entry.id);
          break;
        case 'katalog_benefit':
          payload = rewardsRef.current.find((r) => r.id === entry.id);
          break;
      }
      if (payload) {
        await safeCloudWrite(entry.collection, entry.id, payload);
      } else {
        clearDocUnsynced(entry.collection, entry.id);
      }
    }
  };

  const cleanedFakeSeedIdsRef = useRef<Set<string>>(new Set());
  const cloudJimpitIdsRef = useRef<Set<string> | null>(null);
  const cloudTrxIdsRef = useRef<Set<string> | null>(null);
  const cloudAbsIdsRef = useRef<Set<string> | null>(null);

  const purgeLegacyFakeSeedDocOnce = async (collectionName: 'jimpitan_records' | 'keuangan_transaksi', docId: string) => {
    if (!LEGACY_FAKE_SEED_IDS.has(docId) || isQuotaExhaustedToday()) return;
    const key = `${collectionName}:${docId}`;
    if (cleanedFakeSeedIdsRef.current.has(key)) return;
    cleanedFakeSeedIdsRef.current.add(key);
    try {
      await rawDeleteDoc(doc(db, collectionName, docId));
    } catch (err) {
      handleFirestoreWriteFailure(err, `cleanup ${key}`);
    }
  };

  // Recover & upload any real local petugas submissions (including prior Nov 11-12 inputs cached before unsynced registry existed)
  const recoverLocalPetugasReportsToCloud = async () => {
    if (isQuotaExhaustedToday()) return;
    if (cloudJimpitIdsRef.current) {
      for (const report of jimpitReportsRef.current) {
        if (isQuotaExhaustedToday()) break;
        if (LEGACY_FAKE_SEED_IDS.has(report.id) || deletedIdsRef.current.includes(report.id)) continue;
        if (!cloudJimpitIdsRef.current.has(report.id)) {
          await safeCloudWrite('jimpitan_records', report.id, report);
        }
        const linkedTrxId = report.transactionId || `trx-${report.id}`;
        if (
          cloudTrxIdsRef.current &&
          !LEGACY_FAKE_SEED_IDS.has(linkedTrxId) &&
          !deletedIdsRef.current.includes(linkedTrxId) &&
          !cloudTrxIdsRef.current.has(linkedTrxId)
        ) {
          const linkedTrx = buildReconciledTransactions(
            transactionsRef.current,
            paymentReceiptsRef.current,
            [report],
            deletedIdsRef.current
          ).find((t) => t.id === linkedTrxId);
          if (linkedTrx) {
            await safeCloudWrite('keuangan_transaksi', linkedTrx.id, linkedTrx);
          }
        }
      }
    }
    if (cloudAbsIdsRef.current) {
      for (const sess of attendanceSessionsRef.current) {
        if (isQuotaExhaustedToday()) break;
        if (sess.id.startsWith('att-2026-11-') || deletedIdsRef.current.includes(sess.id)) continue;
        if (!cloudAbsIdsRef.current.has(sess.id)) {
          await safeCloudWrite('absensi_records', sess.id, sess);
        }
      }
    }
  };

  triggerManualSyncImplRef.current = async () => {
    try {
      const [delSnap, wargaSnap, trxSnap, jimpitSnap, absSnap, receiptSnap, pointLogsSnap] = await Promise.all([
        getDocs(collection(db, 'system_deleted_ids')),
        getDocs(collection(db, 'warga')),
        getDocs(collection(db, 'keuangan_transaksi')),
        getDocs(collection(db, 'jimpitan_records')),
        getDocs(collection(db, 'absensi_records')),
        getDocs(collection(db, 'pembayaran_kwitansi')),
        getDocs(collection(db, 'point_logs'))
      ]);

      const cloudDeleted: string[] = [];
      delSnap.forEach((d) => cloudDeleted.push(d.id));
      if (cloudDeleted.length > 0) {
        const mergedDel = Array.from(new Set([...deletedIdsRef.current, ...cloudDeleted]));
        deletedIdsRef.current = mergedDel;
        setDeletedIds(mergedDel);
        localStorage.setItem('grisspo_deleted_ids', JSON.stringify(mergedDel));
      }

      const cloudWarga: Resident[] = [];
      wargaSnap.forEach((d) => cloudWarga.push(d.data() as Resident));
      if (cloudWarga.length > 0) {
        const mergedWarga = mergeResidentsList(cloudWarga, residentsRef.current);
        residentsRef.current = mergedWarga;
        setResidents(mergedWarga);
        syncCurrentUserFromResidents(mergedWarga);
        localStorage.setItem('grisspo_residents', JSON.stringify(mergedWarga));
      }
      hasLoadedWargaFromCloudRef.current = true;

      const cloudTrx: Transaction[] = [];
      const cloudTrxIds = new Set<string>();
      trxSnap.forEach((d) => {
        if (LEGACY_FAKE_SEED_IDS.has(d.id)) {
          purgeLegacyFakeSeedDocOnce('keuangan_transaksi', d.id).catch(() => {});
          return;
        }
        const data = d.data() as Transaction;
        if (isAutoCarryoverSaldoTransaction({ ...data, id: d.id })) {
          return;
        }
        if (deletedIdsRef.current.includes(d.id)) {
          return;
        }
        cloudTrxIds.add(d.id);
        cloudTrx.push(data);
      });
      cloudTrxIdsRef.current = cloudTrxIds;
      const mergedTrx = mergeTransactionsList(cloudTrx, transactionsRef.current, cloudTrx.length > 0);
      transactionsRef.current = mergedTrx;
      setTransactions(mergedTrx);
      localStorage.setItem('grisspo_transactions', JSON.stringify(mergedTrx));
      hasLoadedTrxFromCloudRef.current = true;

      const cloudJimpit: JimpitDailyReport[] = [];
      const cloudJimpitIds = new Set<string>();
      jimpitSnap.forEach((d) => {
        if (LEGACY_FAKE_SEED_IDS.has(d.id)) {
          purgeLegacyFakeSeedDocOnce('jimpitan_records', d.id).catch(() => {});
          return;
        }
        cloudJimpitIds.add(d.id);
        cloudJimpit.push(d.data() as JimpitDailyReport);
      });
      cloudJimpitIdsRef.current = cloudJimpitIds;
      const mergedJimpit = mergeJimpitList(cloudJimpit, jimpitReportsRef.current, cloudJimpit.length > 0);
      jimpitReportsRef.current = mergedJimpit;
      setJimpitReports(mergedJimpit);
      localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(mergedJimpit));
      hasLoadedJimpitFromCloudRef.current = true;

      const cloudAbs: AttendanceSession[] = [];
      const cloudAbsIds = new Set<string>();
      absSnap.forEach((d) => {
        cloudAbsIds.add(d.id);
        cloudAbs.push(d.data() as AttendanceSession);
      });
      cloudAbsIdsRef.current = cloudAbsIds;
      const mergedAbs = mergeAttendanceList(cloudAbs, attendanceSessionsRef.current);
      attendanceSessionsRef.current = mergedAbs;
      setAttendanceSessions(mergedAbs);
      localStorage.setItem('grisspo_attendance_sessions', JSON.stringify(mergedAbs));
      hasLoadedAbsensiFromCloudRef.current = true;

      const cloudRec: PaymentReceipt[] = [];
      receiptSnap.forEach((d) => cloudRec.push(d.data() as PaymentReceipt));
      const mergedRec = mergeReceiptsList(cloudRec, paymentReceiptsRef.current, cloudRec.length > 0);
      paymentReceiptsRef.current = mergedRec;
      setPaymentReceipts(mergedRec);
      localStorage.setItem('grisspo_payment_receipts', JSON.stringify(mergedRec));

      const cloudPointLogs: PointLog[] = [];
      pointLogsSnap.forEach((d) => cloudPointLogs.push(d.data() as PointLog));
      const mergedPointLogs = mergePointLogsList(cloudPointLogs, pointLogsRef.current);
      pointLogsRef.current = mergedPointLogs;
      setPointLogs(mergedPointLogs);
      localStorage.setItem('grisspo_point_logs', JSON.stringify(mergedPointLogs));
      hasLoadedPointLogsFromCloudRef.current = true;

      setCloudLoadVersion((v) => v + 1);
      try {
        const verRef = doc(db, 'system_settings', 'app_version');
        const verSnap = await getDoc(verRef);
        const cloudData = verSnap.exists() ? (verSnap.data() as Partial<AppVersionConfig>) : null;
        const cmp = cloudData?.version ? compareAppVersions(cloudData.version, APP_VERSION) : -1;
        const buildCmp =
          cmp === 0 && cloudData?.buildCode ? cloudData.buildCode.localeCompare(APP_BUILD_CODE) : cmp;
        if (cloudData?.version && (cmp > 0 || (cmp === 0 && buildCmp >= 0))) {
          const synced: AppVersionConfig = {
            version: cloudData.version,
            buildDate: cloudData.buildDate || APP_BUILD_DATE,
            buildCode: cloudData.buildCode || APP_BUILD_CODE,
            releaseName: cloudData.releaseName || APP_RELEASE_NAME,
            updatedAt: cloudData.updatedAt
          };
          setAppVersionInfo(synced);
          localStorage.setItem('grisspo_app_version', JSON.stringify(synced));
        } else if (!isQuotaExhaustedToday()) {
          const payload: AppVersionConfig = {
            version: APP_VERSION,
            buildDate: APP_BUILD_DATE,
            buildCode: APP_BUILD_CODE,
            releaseName: APP_RELEASE_NAME,
            updatedAt: new Date().toISOString()
          };
          setAppVersionInfo(payload);
          localStorage.setItem('grisspo_app_version', JSON.stringify(payload));
          await setDoc(verRef, payload, { merge: true });
        }
      } catch (verErr) {
        console.warn('Manual sync app_version notice:', verErr);
      }
      await flushUnsyncedToCloud();
      await recoverLocalPetugasReportsToCloud();
      setIsCloudSynced(true);
      setLastSyncedAt(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch (err) {
      handleFirestoreWriteFailure(err, 'manual sync');
    }
  };

  // Real-Time Firebase Firestore Integration with Cross-Device Sync
  useEffect(() => {
    let unsubDeleted: (() => void) | undefined;
    let unsubWarga: (() => void) | undefined;
    let unsubTransactions: (() => void) | undefined;
    let unsubJimpitan: (() => void) | undefined;
    let unsubInventory: (() => void) | undefined;
    let unsubForum: (() => void) | undefined;
    let unsubPengumuman: (() => void) | undefined;
    let unsubFasum: (() => void) | undefined;
    let unsubAbsensi: (() => void) | undefined;
    let unsubNotulen: (() => void) | undefined;
    let unsubActiveSessions: (() => void) | undefined;
    let unsubFacilities: (() => void) | undefined;
    let unsubReceipts: (() => void) | undefined;
    let unsubRonda: (() => void) | undefined;
    let unsubRewards: (() => void) | undefined;
    let unsubImportantContacts: (() => void) | undefined;
    let unsubInfoBlasts: (() => void) | undefined;
    let unsubPinPortal: (() => void) | undefined;
    let unsubPointLogs: (() => void) | undefined;
    let unsubAppVersion: (() => void) | undefined;

    // Check Cloud Seed Status once so other devices NEVER resurrect deleted documents or burn write quota
    const checkCloudSeedStatus = async () => {
      if (isQuotaExhaustedToday()) return;
      if (
        localStorage.getItem('grisspo_seeded_v1') === 'true' &&
        localStorage.getItem('grisspo_contacts_seeded_v1') === 'true'
      ) {
        return;
      }
      try {
        const seedRef = doc(db, 'system_settings', 'seed_status');
        const seedSnap = await getDoc(seedRef);
        if (!seedSnap.exists() || !seedSnap.data()?.isSeeded) {
          // Only seed if database is truly brand-new
          const wargaSnap = await getDocs(collection(db, 'warga'));
          if (wargaSnap.empty && !isQuotaExhaustedToday()) {
            const seedCollections: Array<{ col: string; items: Array<{ id: string }> }> = [
              { col: 'warga', items: initialResidents },
              { col: 'keuangan_transaksi', items: initialTransactions },
              { col: 'inventaris', items: initialInventory },
              { col: 'forum_posts', items: initialForumPosts },
              { col: 'pengumuman', items: initialAnnouncements },
              { col: 'fasum_bookings', items: initialFasumBookings },
              { col: 'notulen_rapat', items: initialMeetingNotes },
              { col: 'absensi_records', items: initialAttendanceSessions },
              { col: 'katalog_benefit', items: initialRewards },
              { col: 'kontak_penting', items: initialImportantContacts }
            ];
            for (const group of seedCollections) {
              if (isQuotaExhaustedToday()) break;
              for (const item of group.items) {
                if (isQuotaExhaustedToday()) break;
                if (!deletedIdsRef.current.includes(item.id)) {
                  await setDoc(doc(db, group.col, item.id), item).catch((e) =>
                    handleFirestoreWriteFailure(e, `seed ${group.col}`)
                  );
                }
              }
            }
          }
          if (!isQuotaExhaustedToday()) {
            await setDoc(seedRef, { isSeeded: true, seededAt: new Date().toISOString() });
            localStorage.setItem('grisspo_seeded_v1', 'true');
          }
        } else {
          localStorage.setItem('grisspo_seeded_v1', 'true');
        }

        // One-time check for kontak_penting only if not yet marked seeded locally
        if (localStorage.getItem('grisspo_contacts_seeded_v1') !== 'true' && !isQuotaExhaustedToday()) {
          try {
            const kontakSnap = await getDocs(collection(db, 'kontak_penting'));
            if (kontakSnap.empty) {
              for (const ct of initialImportantContacts) {
                if (isQuotaExhaustedToday()) break;
                if (!deletedIdsRef.current.includes(ct.id)) {
                  await setDoc(doc(db, 'kontak_penting', ct.id), ct).catch((e) =>
                    handleFirestoreWriteFailure(e, 'seed kontak')
                  );
                }
              }
            }
            localStorage.setItem('grisspo_contacts_seeded_v1', 'true');
          } catch (e) {
            handleFirestoreWriteFailure(e, 'sync initial important contacts');
          }
        }
      } catch (err) {
        handleFirestoreWriteFailure(err, 'cloud seed status check');
      }
    };
    checkCloudSeedStatus();

    try {
      // 0. System Deleted IDs listener: Synchronize permanent deletions across ALL devices in real-time
      unsubDeleted = onSnapshot(collection(db, 'system_deleted_ids'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudDeleted: string[] = [];
          snapshot.forEach((d) => cloudDeleted.push(d.id));
          setDeletedIds((prev) => {
            const merged = Array.from(new Set([...prev, ...cloudDeleted]));
            localStorage.setItem('grisspo_deleted_ids', JSON.stringify(merged));
            deletedIdsRef.current = merged;
            return merged;
          });
        }
      }, (err) => {
        console.warn('Firestore system_deleted_ids listener notice:', err.message);
      });

      // Keep onSnapshot listeners strictly read-only to prevent automatic delete storms
      const cleanupDeletedDocOnce = (_colName: string, _docId: string) => {};

      // 1. Warga listener
      unsubWarga = onSnapshot(collection(db, 'warga'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudData: Resident[] = [];
          snapshot.forEach((d) => {
            if (deletedIdsRef.current.includes(d.id)) {
              cleanupDeletedDocOnce('warga', d.id);
            } else {
              cloudData.push(d.data() as Resident);
            }
          });
          const merged = mergeResidentsList(cloudData, residentsRef.current);
          residentsRef.current = merged;
          setResidents(merged);
          syncCurrentUserFromResidents(merged);
          localStorage.setItem('grisspo_residents', JSON.stringify(merged));
          setIsCloudSynced(true);
          setLastSyncedAt(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
        }
        hasLoadedWargaFromCloudRef.current = true;
        setCloudLoadVersion((v) => v + 1);
      }, (err) => {
        console.warn('Firestore warga listener error:', err.message);
      });

      // 2. Transactions listener (non-destructive merge + purge legacy fake seed & auto-carryover saldo)
      unsubTransactions = onSnapshot(collection(db, 'keuangan_transaksi'), (snapshot) => {
        const cloudTrx: Transaction[] = [];
        const cloudTrxIds = new Set<string>();
        snapshot.forEach((d) => {
          if (LEGACY_FAKE_SEED_IDS.has(d.id)) {
            purgeLegacyFakeSeedDocOnce('keuangan_transaksi', d.id).catch(() => {});
            return;
          }
          const data = d.data() as Transaction;
          if (isAutoCarryoverSaldoTransaction({ ...data, id: d.id })) {
            return;
          }
          if (deletedIdsRef.current.includes(d.id)) {
            cleanupDeletedDocOnce('keuangan_transaksi', d.id);
          } else {
            cloudTrxIds.add(d.id);
            cloudTrx.push(data);
          }
        });
        cloudTrxIdsRef.current = cloudTrxIds;
        const merged = mergeTransactionsList(cloudTrx, transactionsRef.current, cloudTrx.length > 0);
        transactionsRef.current = merged;
        setTransactions(merged);
        localStorage.setItem('grisspo_transactions', JSON.stringify(merged));
        setLastSyncedAt(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
        hasLoadedTrxFromCloudRef.current = true;
        setCloudLoadVersion((v) => v + 1);
        recoverLocalPetugasReportsToCloud().catch(() => {});
      }, (err) => {
        console.warn('Firestore transaksi listener error:', err.message);
      });

      // 3. Jimpitan listener (non-destructive merge, purges fake Nov 11-12 seed IDs, preserves & syncs real petugas submissions)
      unsubJimpitan = onSnapshot(collection(db, 'jimpitan_records'), (snapshot) => {
        const cloudJimpit: JimpitDailyReport[] = [];
        const cloudJimpitIds = new Set<string>();
        snapshot.forEach((d) => {
          if (LEGACY_FAKE_SEED_IDS.has(d.id)) {
            purgeLegacyFakeSeedDocOnce('jimpitan_records', d.id).catch(() => {});
            return;
          }
          if (deletedIdsRef.current.includes(d.id)) {
            cleanupDeletedDocOnce('jimpitan_records', d.id);
          } else {
            cloudJimpitIds.add(d.id);
            cloudJimpit.push(d.data() as JimpitDailyReport);
          }
        });
        cloudJimpitIdsRef.current = cloudJimpitIds;
        const merged = mergeJimpitList(cloudJimpit, jimpitReportsRef.current, cloudJimpit.length > 0);
        jimpitReportsRef.current = merged;
        setJimpitReports(merged);
        localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(merged));
        setLastSyncedAt(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
        hasLoadedJimpitFromCloudRef.current = true;
        setCloudLoadVersion((v) => v + 1);
        flushUnsyncedToCloud().catch(() => {});
        recoverLocalPetugasReportsToCloud().catch(() => {});
      }, (err) => {
        console.warn('Firestore jimpitan listener error:', err.message);
      });

      // 4. Inventaris listener
      unsubInventory = onSnapshot(collection(db, 'inventaris'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudInv: InventoryItem[] = [];
          snapshot.forEach((d) => {
            if (deletedIdsRef.current.includes(d.id)) {
              cleanupDeletedDocOnce('inventaris', d.id);
            } else {
              cloudInv.push(d.data() as InventoryItem);
            }
          });
          cloudInv.sort((a, b) => (a.no || 0) - (b.no || 0));
          setInventory(cloudInv);
          localStorage.setItem('grisspo_inventory', JSON.stringify(cloudInv));
        }
      }, (err) => {
        console.warn('Firestore inventaris listener error:', err.message);
      });

      // 5. Forum posts listener
      unsubForum = onSnapshot(collection(db, 'forum_posts'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudForum: ForumPost[] = [];
          snapshot.forEach((d) => {
            if (deletedIdsRef.current.includes(d.id)) {
              cleanupDeletedDocOnce('forum_posts', d.id);
            } else {
              cloudForum.push(d.data() as ForumPost);
            }
          });
          setForumPosts(cloudForum);
          localStorage.setItem('grisspo_forum_posts', JSON.stringify(cloudForum));
        }
      }, (err) => {
        console.warn('Firestore forum listener error:', err.message);
      });

      // 6. Pengumuman listener
      unsubPengumuman = onSnapshot(collection(db, 'pengumuman'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudAnn: Announcement[] = [];
          snapshot.forEach((d) => {
            if (deletedIdsRef.current.includes(d.id)) {
              cleanupDeletedDocOnce('pengumuman', d.id);
            } else {
              cloudAnn.push(d.data() as Announcement);
            }
          });
          setAnnouncements(cloudAnn);
          localStorage.setItem('grisspo_announcements', JSON.stringify(cloudAnn));
        }
      }, (err) => {
        console.warn('Firestore pengumuman listener error:', err.message);
      });

      // 7. Fasum bookings listener
      unsubFasum = onSnapshot(collection(db, 'fasum_bookings'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudFasum: FasumBooking[] = [];
          snapshot.forEach((d) => {
            if (deletedIdsRef.current.includes(d.id)) {
              cleanupDeletedDocOnce('fasum_bookings', d.id);
            } else {
              cloudFasum.push(d.data() as FasumBooking);
            }
          });
          cloudFasum.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
          setFasumBookings(cloudFasum);
          localStorage.setItem('grisspo_fasum_bookings', JSON.stringify(cloudFasum));
        }
      }, (err) => {
        console.warn('Firestore fasum listener error:', err.message);
      });

      // 8. Absensi Records listener (non-destructive merge)
      unsubAbsensi = onSnapshot(collection(db, 'absensi_records'), (snapshot) => {
        const cloudAbs: AttendanceSession[] = [];
        const cloudAbsIds = new Set<string>();
        snapshot.forEach((d) => {
          if (deletedIdsRef.current.includes(d.id)) {
            cleanupDeletedDocOnce('absensi_records', d.id);
          } else {
            cloudAbsIds.add(d.id);
            cloudAbs.push(d.data() as AttendanceSession);
          }
        });
        cloudAbsIdsRef.current = cloudAbsIds;
        const merged = mergeAttendanceList(cloudAbs, attendanceSessionsRef.current);
        attendanceSessionsRef.current = merged;
        setAttendanceSessions(merged);
        localStorage.setItem('grisspo_attendance_sessions', JSON.stringify(merged));
        setLastSyncedAt(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
        hasLoadedAbsensiFromCloudRef.current = true;
        setCloudLoadVersion((v) => v + 1);
        recoverLocalPetugasReportsToCloud().catch(() => {});
      }, (err) => {
        console.warn('Firestore absensi listener error:', err.message);
      });

      // 9. Notulen Rapat listener
      unsubNotulen = onSnapshot(collection(db, 'notulen_rapat'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudNotes: MeetingNote[] = [];
          snapshot.forEach((d) => {
            if (deletedIdsRef.current.includes(d.id)) {
              cleanupDeletedDocOnce('notulen_rapat', d.id);
            } else {
              cloudNotes.push(d.data() as MeetingNote);
            }
          });
          cloudNotes.sort((a, b) => new Date(b.meetingDate).getTime() - new Date(a.meetingDate).getTime());
          setMeetingNotes(cloudNotes);
          localStorage.setItem('grisspo_meeting_notes', JSON.stringify(cloudNotes));
        }
      }, (err) => {
        console.warn('Firestore notulen listener error:', err.message);
      });

      // 10. Active Sessions Real-Time Listener (Monitoring Pengguna Online)
      unsubActiveSessions = onSnapshot(collection(db, 'active_sessions'), (snapshot) => {
        const sessions: ActiveSession[] = [];
        const now = Date.now();
        snapshot.forEach((d) => {
          const s = d.data() as ActiveSession;
          const lastActiveTime = new Date(s.lastActive || s.loginTime).getTime();
          // Filter out sessions older than 30 minutes inactivity
          if (now - lastActiveTime <= 30 * 60 * 1000) {
            sessions.push(s);
          } else {
            cleanupDeletedDocOnce('active_sessions', d.id);
          }
        });

        sessions.sort((a, b) => new Date(b.lastActive || b.loginTime).getTime() - new Date(a.lastActive || a.loginTime).getTime());
        setActiveSessions(sessions);

        // Check if current user was kicked remotely by Superadmin
        if (currentUserRef.current && hasRegisteredSessionRef.current) {
          const stillActive = sessions.some((s) => s.userId === currentUserRef.current?.id);
          if (!stillActive && snapshot.docs.length > 0) {
            setCurrentUser(null);
            sessionStorage.removeItem('grisspo_user');
            setActiveView('jimpitan');
            setInactivityNotice('Sesi login Anda telah diputuskan oleh Superadmin.');
          }
        }
      }, (err) => {
        console.warn('Firestore active_sessions listener error:', err.message);
      });

      // 11. Fasum Facilities Config listener (Dynamic facilities from Firestore)
      unsubFacilities = onSnapshot(collection(db, 'fasum_facilities'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudFac: FasumFacilityConfig[] = [];
          snapshot.forEach((d) => {
            if (!deletedIdsRef.current.includes(d.id)) {
              cloudFac.push(d.data() as FasumFacilityConfig);
            }
          });
          if (cloudFac.length > 0) {
            setFasumFacilitiesList(cloudFac);
            localStorage.setItem('grisspo_fasum_facilities', JSON.stringify(cloudFac));
          }
        }
      }, (err) => {
        console.warn('Firestore fasum_facilities listener notice:', err.message);
      });

      // 12. Loket Pembayaran Kas & Kwitansi listener (Real-Time Cloud Sync, non-destructive merge)
      unsubReceipts = onSnapshot(collection(db, 'pembayaran_kwitansi'), (snapshot) => {
        const cloudReceipts: PaymentReceipt[] = [];
        snapshot.forEach((d) => {
          const data = d.data() as PaymentReceipt;
          const strippedId = d.id.replace(/^receipt-/, '');
          const isDeleted =
            deletedIdsRef.current.includes(d.id) ||
            deletedIdsRef.current.includes(strippedId) ||
            LEGACY_FAKE_SEED_IDS.has(strippedId) ||
            (data.transactionId
              ? deletedIdsRef.current.includes(data.transactionId) || LEGACY_FAKE_SEED_IDS.has(data.transactionId)
              : false);
          if (!isDeleted) {
            cloudReceipts.push(data);
          } else {
            cleanupDeletedDocOnce('pembayaran_kwitansi', d.id);
          }
        });
        const merged = mergeReceiptsList(cloudReceipts, paymentReceiptsRef.current, cloudReceipts.length > 0);
        paymentReceiptsRef.current = merged;
        setPaymentReceipts(merged);
        localStorage.setItem('grisspo_payment_receipts', JSON.stringify(merged));
        setIsCloudSynced(true);
        setLastSyncedAt(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      }, (err) => {
        console.warn('Firestore pembayaran_kwitansi listener notice:', err.message);
      });

      // 13. Ronda Schedules Real-Time Listener
      unsubRonda = onSnapshot(collection(db, 'ronda_schedules'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudMap: Record<string, string[]> = {};
          snapshot.forEach((d) => {
            const data = d.data();
            if (data.day && Array.isArray(data.members)) {
              cloudMap[data.day] = data.members;
            }
          });
          setRondaSchedule((prev) =>
            prev.map((g) => (cloudMap[g.day] ? { ...g, members: cloudMap[g.day] } : g))
          );
        }
      }, (err) => {
        console.warn('Firestore ronda_schedules listener notice:', err.message);
      });

      // 14. Katalog Benefit Real-Time Listener
      unsubRewards = onSnapshot(collection(db, 'katalog_benefit'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudRewards: LoyaltyReward[] = [];
          snapshot.forEach((d) => {
            if (!deletedIdsRef.current.includes(d.id)) {
              cloudRewards.push(d.data() as LoyaltyReward);
            }
          });
          if (cloudRewards.length > 0) {
            setRewards(cloudRewards);
            localStorage.setItem('grisspo_rewards', JSON.stringify(cloudRewards));
          }
        }
      }, (err) => {
        console.warn('Firestore katalog_benefit listener notice:', err.message);
      });

      // 15. Nomor Telepon Penting Sedayu Real-Time Listener
      unsubImportantContacts = onSnapshot(collection(db, 'kontak_penting'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudContacts: ImportantContact[] = [];
          snapshot.forEach((d) => {
            if (!deletedIdsRef.current.includes(d.id)) {
              cloudContacts.push(d.data() as ImportantContact);
            }
          });
          if (cloudContacts.length > 0) {
            cloudContacts.sort((a, b) => (a.order || 99) - (b.order || 99));
            setImportantContacts(cloudContacts);
            localStorage.setItem('grisspo_important_contacts', JSON.stringify(cloudContacts));
          }
        }
      }, (err) => {
        console.warn('Firestore kontak_penting listener notice:', err.message);
      });

      // 16. Info Blasts Real-Time Listener
      unsubInfoBlasts = onSnapshot(collection(db, 'info_blasts'), (snapshot) => {
        if (!snapshot.empty) {
          const cloudBlasts: InfoBlast[] = [];
          snapshot.forEach((d) => {
            if (deletedIdsRef.current.includes(d.id)) {
              cleanupDeletedDocOnce('info_blasts', d.id);
            } else {
              cloudBlasts.push(d.data() as InfoBlast);
            }
          });
          cloudBlasts.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          setInfoBlasts(cloudBlasts);
          localStorage.setItem('grisspo_info_blasts', JSON.stringify(cloudBlasts));
        }
      }, (err) => {
        console.warn('Firestore info_blasts listener notice:', err.message);
      });

      // 17. PIN Portal Real-Time Listener
      unsubPinPortal = onSnapshot(doc(db, 'system_settings', 'pin_portal'), (snapshot) => {
        if (snapshot.exists()) {
          const data = snapshot.data() as PortalPinConfig;
          if (data && data.pinCode) {
            setPortalPin(data);
            localStorage.setItem('grisspo_pin_portal', JSON.stringify(data));
          }
        }
      }, (err) => {
        console.warn('Firestore pin_portal listener notice:', err.message);
      });

      // 18. GRISS-Poin Logs Real-Time Listener
      unsubPointLogs = onSnapshot(collection(db, 'point_logs'), (snapshot) => {
        const cloudLogs: PointLog[] = [];
        snapshot.forEach((d) => {
          if (!deletedIdsRef.current.includes(d.id)) {
            cloudLogs.push(d.data() as PointLog);
          }
        });
        const merged = mergePointLogsList(cloudLogs, pointLogsRef.current);
        pointLogsRef.current = merged;
        setPointLogs(merged);
        localStorage.setItem('grisspo_point_logs', JSON.stringify(merged));
        hasLoadedPointLogsFromCloudRef.current = true;
        setCloudLoadVersion((v) => v + 1);
      }, (err) => {
        console.warn('Firestore point_logs listener notice:', err.message);
      });

      // 19. App Version Real-Time Listener & Cloud Sync
      unsubAppVersion = onSnapshot(doc(db, 'system_settings', 'app_version'), (snapshot) => {
        if (snapshot.exists()) {
          const data = snapshot.data() as Partial<AppVersionConfig>;
          const cloudVer = data?.version || '';
          const cmp = compareAppVersions(cloudVer, APP_VERSION);
          const buildCmp = cmp === 0 ? String(data?.buildCode || '').localeCompare(APP_BUILD_CODE) : cmp;

          if (cloudVer && (cmp > 0 || (cmp === 0 && buildCmp >= 0))) {
            const synced: AppVersionConfig = {
              version: cloudVer,
              buildDate: data.buildDate || APP_BUILD_DATE,
              buildCode: data.buildCode || APP_BUILD_CODE,
              releaseName: data.releaseName || APP_RELEASE_NAME,
              updatedAt: data.updatedAt
            };
            setAppVersionInfo(synced);
            localStorage.setItem('grisspo_app_version', JSON.stringify(synced));
            return;
          }

          if (!isQuotaExhaustedToday() && !hasSyncedAppVersionToCloudRef.current) {
            hasSyncedAppVersionToCloudRef.current = true;
            const payload: AppVersionConfig = {
              version: APP_VERSION,
              buildDate: APP_BUILD_DATE,
              buildCode: APP_BUILD_CODE,
              releaseName: APP_RELEASE_NAME,
              updatedAt: new Date().toISOString()
            };
            setAppVersionInfo(payload);
            localStorage.setItem('grisspo_app_version', JSON.stringify(payload));
            setDoc(doc(db, 'system_settings', 'app_version'), payload, { merge: true }).catch((e) => {
              handleFirestoreWriteFailure(e, 'sync app_version');
            });
          }
        } else if (!isQuotaExhaustedToday() && !hasSyncedAppVersionToCloudRef.current) {
          hasSyncedAppVersionToCloudRef.current = true;
          const payload: AppVersionConfig = {
            version: APP_VERSION,
            buildDate: APP_BUILD_DATE,
            buildCode: APP_BUILD_CODE,
            releaseName: APP_RELEASE_NAME,
            updatedAt: new Date().toISOString()
          };
          setAppVersionInfo(payload);
          localStorage.setItem('grisspo_app_version', JSON.stringify(payload));
          setDoc(doc(db, 'system_settings', 'app_version'), payload, { merge: true }).catch((e) => {
            handleFirestoreWriteFailure(e, 'init app_version');
          });
        }
      }, (err) => {
        console.warn('Firestore app_version listener notice:', err.message);
      });
    } catch (e) {
      console.warn('Firebase Firestore initialization notice:', e);
    }

    return () => {
      unsubDeleted?.();
      unsubWarga?.();
      unsubTransactions?.();
      unsubJimpitan?.();
      unsubInventory?.();
      unsubForum?.();
      unsubPengumuman?.();
      unsubFasum?.();
      unsubAbsensi?.();
      unsubNotulen?.();
      unsubActiveSessions?.();
      unsubFacilities?.();
      unsubReceipts?.();
      unsubRonda?.();
      unsubRewards?.();
      unsubImportantContacts?.();
      unsubInfoBlasts?.();
      unsubPinPortal?.();
      unsubPointLogs?.();
      unsubAppVersion?.();
    };
  }, []);

  // Save to localStorage as well
  useEffect(() => {
    localStorage.setItem('grisspo_fasum_facilities', JSON.stringify(fasumFacilitiesList));
  }, [fasumFacilitiesList]);

  useEffect(() => {
    localStorage.setItem('grisspo_payment_receipts', JSON.stringify(paymentReceipts));
  }, [paymentReceipts]);

  useEffect(() => {
    localStorage.setItem('grisspo_attendance_sessions', JSON.stringify(attendanceSessions));
  }, [attendanceSessions]);

  useEffect(() => {
    localStorage.setItem('grisspo_meeting_notes', JSON.stringify(meetingNotes));
  }, [meetingNotes]);

  useEffect(() => {
    if (currentUser) {
      sessionStorage.setItem('grisspo_user', JSON.stringify(currentUser));
    } else {
      sessionStorage.removeItem('grisspo_user');
    }
  }, [currentUser]);

  useEffect(() => {
    localStorage.setItem('grisspo_residents', JSON.stringify(residents));
  }, [residents]);

  useEffect(() => {
    localStorage.setItem('grisspo_inventory', JSON.stringify(inventory));
  }, [inventory]);

  useEffect(() => {
    localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(jimpitReports));
  }, [jimpitReports]);

  useEffect(() => {
    localStorage.setItem('grisspo_transactions', JSON.stringify(transactions));
  }, [transactions]);

  // Deduplicate any genuine "Saldo Kas Awal" records (strictly 1 per month) after cloud data loads
  const hasCleanedSaldoDuplicatesRef = useRef<boolean>(false);
  useEffect(() => {
    if (!hasLoadedTrxFromCloudRef.current || hasCleanedSaldoDuplicatesRef.current || transactions.length === 0) return;

    const saldoTrxByMonth = new Map<string, Transaction[]>();
    let foundDup = false;

    transactions.forEach((t) => {
      if (isAutoCarryoverSaldoTransaction(t)) return;
      if (isSaldoAwalTransaction(t) && t.date && t.date.length >= 7) {
        const monthKey = t.date.slice(0, 7);
        const list = saldoTrxByMonth.get(monthKey) || [];
        if (list.length > 0) foundDup = true;
        list.push(t);
        saldoTrxByMonth.set(monthKey, list);
      }
    });

    if (foundDup) {
      hasCleanedSaldoDuplicatesRef.current = true;
      const keepIds = new Set<string>();
      const duplicateIds: string[] = [];

      saldoTrxByMonth.forEach((list) => {
        list.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
        keepIds.add(list[0].id);
        for (let i = 1; i < list.length; i++) {
          duplicateIds.push(list[i].id);
        }
      });

      if (duplicateIds.length > 0) {
        const newTrxs = transactions.filter((t) => !duplicateIds.includes(t.id));
        setTransactions(newTrxs);
        localStorage.setItem('grisspo_transactions', JSON.stringify(newTrxs));
        duplicateIds.forEach((id) => {
          deleteDoc(doc(db, 'keuangan_transaksi', id)).catch(() => {});
        });
      }
    } else {
      hasCleanedSaldoDuplicatesRef.current = true;
    }
  }, [transactions]);

  // Cloud-coordinated Monthly Jimpitan Rollover, Akumulasi Lalu Reconciliation & GRISS-Poin Recovery
  useEffect(() => {
    if (cloudLoadVersion === 0 || residentsRef.current.length === 0) return;
    if (
      !hasLoadedWargaFromCloudRef.current ||
      !hasLoadedJimpitFromCloudRef.current ||
      !hasLoadedTrxFromCloudRef.current ||
      !hasLoadedPointLogsFromCloudRef.current ||
      !hasLoadedAbsensiFromCloudRef.current
    ) {
      return;
    }

    const currMonthKey = getCurrentWibMonthKey();
    if (isRunningCloudRepairRef.current) {
      return;
    }
    if (cloudRolloverDoneForMonthRef.current === currMonthKey) {
      // Subsequent cloud snapshots: keep preNovJimpitanDeficit <-> previousMonthsJimpitanDeficit synced
      // AND check monthly iuran/parkir deadline (tanggal 14 pukul 23:59 WIB)
      let nextResidentsList = residentsRef.current;
      const modifiedMap = new Map<string, Resident>();

      const quickReconcile = buildReconciledResidentsJimpitan(
        nextResidentsList,
        jimpitReportsRef.current,
        transactionsRef.current,
        currMonthKey,
        { rebuildPrevDeficitFromLedger: false, ledgerAlreadyV2Plus: true }
      );
      if (quickReconcile.changed) {
        nextResidentsList = quickReconcile.updatedResidents;
        quickReconcile.modified.forEach((m) => modifiedMap.set(m.id, m));
      }

      const iuranDeadlineCheck = reconcileMonthlyIuranDeadlineArrears(
        nextResidentsList,
        transactionsRef.current,
        paymentReceiptsRef.current
      );
      if (iuranDeadlineCheck.changed) {
        nextResidentsList = iuranDeadlineCheck.updatedResidents;
        iuranDeadlineCheck.modified.forEach((m) => modifiedMap.set(m.id, m));
      }

      if (modifiedMap.size > 0) {
        residentsRef.current = nextResidentsList;
        setResidents(nextResidentsList);
        syncCurrentUserFromResidents(nextResidentsList);
        localStorage.setItem('grisspo_residents', JSON.stringify(nextResidentsList));
        batchSyncResidentsToCloud(Array.from(modifiedMap.values())).catch(() => {});
      }
      return;
    }

    isRunningCloudRepairRef.current = true;

    const runCloudCoordinatedRolloverAndRecovery = async () => {
      try {
        const rolloverRef = doc(db, 'system_settings', 'jimpitan_rollover');
        let rolloverData: any = null;
        try {
          const snap = await getDoc(rolloverRef);
          if (snap.exists()) rolloverData = snap.data();
        } catch {
          // Offline or permission fallback: rely on local flag safely without multi-rollover
          const localV4 = localStorage.getItem('grisspo_jimpit_ledger_v4_month');
          const localV3 = localStorage.getItem('grisspo_jimpit_ledger_v3_month');
          const localV2 = localStorage.getItem('grisspo_jimpit_ledger_v2_month');
          rolloverData =
            localV4 === currMonthKey
              ? { ledgerVersion: 4, lastRolloverMonth: currMonthKey, pointsRecoveredV1: true }
              : localV3 === currMonthKey
              ? { ledgerVersion: 3, lastRolloverMonth: currMonthKey, pointsRecoveredV1: true }
              : localV2 === currMonthKey
              ? { ledgerVersion: 2, lastRolloverMonth: currMonthKey, pointsRecoveredV1: true }
              : null;
        }

        const ledgerAlreadyV2Plus = Boolean(rolloverData && (rolloverData.ledgerVersion || 0) >= 2);
        const needsLedgerRepair =
          !rolloverData ||
          (rolloverData.ledgerVersion || 0) < 4 ||
          rolloverData.lastRolloverMonth !== currMonthKey;
        const needsPointsRecovery = !rolloverData || !rolloverData.pointsRecoveredV1;

        let workingResidents = [...residentsRef.current];
        const modifiedResidentsMap = new Map<string, Resident>();

        // 1. Recover GRISS-Poin from cloud point_logs, attendance, jimpit_records, & receipts (one-time v1 recovery)
        if (needsPointsRecovery) {
          const curLogs = [...pointLogsRef.current];
          const deletedSet = new Set(deletedIdsRef.current);
          const backfilledLogs: PointLog[] = [];
          const existingLogIds = new Set(curLogs.map((l) => l.id));

          const logBelongsToResident = (log: PointLog, res: Resident) => {
            if (log.userId && log.userId === res.id) return true;
            const resHouse = normalizeHouseKey(res.houseNumber);
            if (resHouse && normalizeHouseKey(log.houseNumber) === resHouse) return true;
            const resNameClean = normalizeCleanName(res.name);
            const logNameClean = normalizeCleanName(log.userName);
            return Boolean(resNameClean && logNameClean && resNameClean === logNameClean);
          };

          const totalsByResId = new Map<string, number>();
          workingResidents.forEach((res) => {
            const sumLogs = curLogs
              .filter((l) => logBelongsToResident(l, res))
              .reduce((acc, l) => acc + (Number(l.pointsChange) || 0), 0);
            totalsByResId.set(res.id, sumLogs);
          });

          // Attendance sessions (+25 ronda/rapat, +40 kerjabakti)
          for (const sess of attendanceSessionsRef.current) {
            if (!sess || !sess.pointsAwarded || deletedSet.has(sess.id)) continue;
            const pts = sess.type === 'kerjabakti' ? 40 : 25;
            const typeWord = sess.type === 'kerjabakti' ? 'kerja bakti' : sess.type === 'rapat' ? 'rapat' : 'ronda';
            const actLabel =
              sess.type === 'kerjabakti'
                ? 'Hadir Kerja Bakti Lingkungan Warga'
                : sess.type === 'rapat'
                ? 'Hadir Rapat Rutin Bulanan Paguyuban'
                : 'Hadir Ronda & Jimpitan Malam';

            for (const att of sess.attendees || []) {
              if (!att.isPresent) continue;
              const targetRes =
                workingResidents.find(
                  (r) =>
                    r.id === att.residentId ||
                    (att.residentHouse && normalizeHouseKey(r.houseNumber) === normalizeHouseKey(att.residentHouse))
                ) || findResidentByMemberName(att.residentName, workingResidents);
              if (!targetRes) continue;

              const recId = `pl-rec-${sess.id}-${normalizeHouseKey(targetRes.houseNumber)}`;
              if (deletedSet.has(recId) || existingLogIds.has(recId)) continue;

              const hasMatchingLog = curLogs.some((l) => {
                if (!logBelongsToResident(l, targetRes)) return false;
                const reasonL = (l.reason || '').toLowerCase();
                return (
                  (sess.date && reasonL.includes(sess.date) && reasonL.includes(typeWord)) ||
                  reasonL.includes(sess.id)
                );
              });

              if (!hasMatchingLog) {
                const newLog: PointLog = {
                  id: recId,
                  userId: targetRes.id,
                  houseNumber: targetRes.houseNumber,
                  userName: targetRes.name,
                  pointsChange: pts,
                  reason: `${actLabel} (${sess.date})`,
                  timestamp: `${sess.date || '2026-11-30'} 23:00`
                };
                backfilledLogs.push(newLog);
                existingLogIds.add(recId);
                totalsByResId.set(targetRes.id, (totalsByResId.get(targetRes.id) || 0) + pts);
              }
            }
          }

          // Jimpitan reports (+10 harian, +15 pelunasan)
          for (const rep of jimpitReportsRef.current) {
            if (!rep || deletedSet.has(rep.id) || LEGACY_FAKE_SEED_IDS.has(rep.id)) continue;
            const isPelunasan = rep.reportType === 'pelunasan' || rep.id.startsWith('jimpit-pay-');
            const pts = isPelunasan ? 15 : 10;

            for (const entry of rep.entries || []) {
              if ((Number(entry.nominal) || 0) <= 0) continue;
              const targetRes = workingResidents.find(
                (r) => normalizeHouseKey(r.houseNumber) === normalizeHouseKey(entry.houseNumber)
              );
              if (!targetRes) continue;

              const recId = `pl-rec-${rep.id}-${normalizeHouseKey(targetRes.houseNumber)}`;
              if (deletedSet.has(recId) || existingLogIds.has(recId)) continue;

              const hasMatchingLog = curLogs.some((l) => {
                if (!logBelongsToResident(l, targetRes)) return false;
                const reasonL = (l.reason || '').toLowerCase();
                const tsMatch = rep.date && (l.timestamp || '').startsWith(rep.date);
                if (isPelunasan) {
                  return reasonL.includes('pelunasan') && reasonL.includes('jimpit') && (tsMatch || reasonL.includes(rep.date || ''));
                }
                return reasonL.includes('jimpit') && !reasonL.includes('pelunasan') && (reasonL.includes(rep.date || '') || tsMatch);
              });

              if (!hasMatchingLog) {
                const newLog: PointLog = {
                  id: recId,
                  userId: targetRes.id,
                  houseNumber: targetRes.houseNumber,
                  userName: targetRes.name,
                  pointsChange: pts,
                  reason: isPelunasan
                    ? `Pelunasan kekurangan jimpitan (${rep.date})`
                    : `Partisipasi Jimpitan Malam (${rep.day}, ${rep.date})`,
                  timestamp: `${rep.date || '2026-11-30'} 22:00`
                };
                backfilledLogs.push(newLog);
                existingLogIds.add(recId);
                totalsByResId.set(targetRes.id, (totalsByResId.get(targetRes.id) || 0) + pts);
              }
            }
          }

          // Verified iuran / sumbangan receipts
          for (const rec of paymentReceiptsRef.current) {
            if (!rec || deletedSet.has(rec.id)) continue;
            const targetRes = findResidentForPayment(workingResidents, {
              residentId: rec.residentId,
              houseNumber: rec.residentHouse,
              description: rec.notes
            });
            if (!targetRes) continue;
            const amt = Number(rec.amount) || 0;
            if (amt <= 0) continue;

            let pts = 0;
            if (
              isIuranPaymentRecord({
                type: 'pemasukan',
                paymentType: rec.paymentType,
                paymentTypeName: rec.paymentTypeName,
                notes: rec.notes
              })
            ) {
              pts = 10;
            } else if (rec.paymentType === 'sumbangan_sukarela') {
              pts = amt >= 100000 ? 50 : 20;
            }
            if (pts <= 0) continue;

            const recId = `pl-rec-${rec.id}-${normalizeHouseKey(targetRes.houseNumber)}`;
            if (deletedSet.has(recId) || existingLogIds.has(recId)) continue;

            const hasMatchingLog = curLogs.some((l) => {
              if (!logBelongsToResident(l, targetRes)) return false;
              const reasonL = (l.reason || '').toLowerCase();
              const tsMatch = rec.date && (l.timestamp || '').startsWith(rec.date);
              return (
                reasonL.includes('iuran') ||
                reasonL.includes('sumbangan') ||
                reasonL.includes((rec.receiptNumber || '').toLowerCase())
              ) && (tsMatch || reasonL.includes(rec.date || ''));
            });

            if (!hasMatchingLog) {
              const newLog: PointLog = {
                id: recId,
                userId: targetRes.id,
                houseNumber: targetRes.houseNumber,
                userName: targetRes.name,
                pointsChange: pts,
                reason: `${rec.paymentTypeName || 'Pembayaran Kas'} (${rec.date})`,
                timestamp: `${rec.date || '2026-11-30'} 12:00`
              };
              backfilledLogs.push(newLog);
              existingLogIds.add(recId);
              totalsByResId.set(targetRes.id, (totalsByResId.get(targetRes.id) || 0) + pts);
            }
          }

          if (backfilledLogs.length > 0) {
            const nextLogs = mergePointLogsList(backfilledLogs, pointLogsRef.current);
            pointLogsRef.current = nextLogs;
            setPointLogs(nextLogs);
            localStorage.setItem('grisspo_point_logs', JSON.stringify(nextLogs));
            for (const bLog of backfilledLogs) {
              if (isQuotaExhaustedToday()) break;
              await safeCloudWrite('point_logs', bLog.id, bLog);
            }
          }

          workingResidents = workingResidents.map((res) => {
            const recTotal = Math.max(0, totalsByResId.get(res.id) || 0);
            const finalPts = Math.max(res.points || 0, recTotal);
            if (finalPts !== (res.points || 0)) {
              const upd = { ...res, points: finalPts };
              modifiedResidentsMap.set(upd.id, upd);
              return upd;
            }
            return res;
          });
        }

        // 2. Reconcile Pre-Nov baseline, Akumulasi Lalu (<= Nov 30), & active month jimpitanPaidMonth
        const jimpitReconcile = buildReconciledResidentsJimpitan(
          workingResidents,
          jimpitReportsRef.current,
          transactionsRef.current,
          currMonthKey,
          { rebuildPrevDeficitFromLedger: needsLedgerRepair, ledgerAlreadyV2Plus }
        );

        if (jimpitReconcile.changed) {
          workingResidents = jimpitReconcile.updatedResidents;
          jimpitReconcile.modified.forEach((m) => modifiedResidentsMap.set(m.id, m));
        }

        // 3. Reconcile monthly Iuran Bulanan, Bulanan+Sampah & Sewa Parkir deadline (14th 23:59 WIB)
        const iuranDeadlineRes = reconcileMonthlyIuranDeadlineArrears(
          workingResidents,
          transactionsRef.current,
          paymentReceiptsRef.current
        );
        if (iuranDeadlineRes.changed) {
          workingResidents = iuranDeadlineRes.updatedResidents;
          iuranDeadlineRes.modified.forEach((m) => modifiedResidentsMap.set(m.id, m));
        }

        // Mark all jimpitan transactions already accounted for in ledger to prevent double-apply
        transactionsRef.current.forEach((trx) => {
          if (
            isIndividualJimpitanPaymentRecord({
              type: trx.type,
              category: trx.category,
              description: trx.description
            })
          ) {
            const matched = findResidentForPayment(workingResidents, {
              houseNumber: trx.sourceHouse,
              description: trx.description
            });
            if (matched) {
              reconciledPaymentKeysRef.current.add(`${matched.id}:${trx.id}`);
            }
          }
        });

        if (modifiedResidentsMap.size > 0) {
          residentsRef.current = workingResidents;
          setResidents(workingResidents);
          syncCurrentUserFromResidents(workingResidents);
          localStorage.setItem('grisspo_residents', JSON.stringify(workingResidents));
          await batchSyncResidentsToCloud(Array.from(modifiedResidentsMap.values()));
        }

        localStorage.setItem('grisspo_last_jimpit_rollover_month', currMonthKey);
        localStorage.setItem('grisspo_jimpit_ledger_v2_month', currMonthKey);
        localStorage.setItem('grisspo_jimpit_ledger_v3_month', currMonthKey);
        localStorage.setItem('grisspo_jimpit_ledger_v4_month', currMonthKey);
        cloudRolloverDoneForMonthRef.current = currMonthKey;

        if (!isQuotaExhaustedToday()) {
          await setDoc(
            rolloverRef,
            sanitizeForFirestore({
              ledgerVersion: 4,
              lastRolloverMonth: currMonthKey,
              pointsRecoveredV1: true,
              updatedAt: new Date().toISOString()
            }),
            { merge: true }
          ).catch((e) => handleFirestoreWriteFailure(e, 'jimpitan_rollover status save'));
        }
      } finally {
        isRunningCloudRepairRef.current = false;
      }
    };

    runCloudCoordinatedRolloverAndRecovery();
  }, [cloudLoadVersion, residents.length, jimpitReports.length, transactions.length, paymentReceipts.length]);

  // Live background check so if user keeps app open across tanggal 14 pukul 23:59 WIB, arrears update automatically
  useEffect(() => {
    const checkDeadline = () => {
      if (!hasLoadedWargaFromCloudRef.current || residentsRef.current.length === 0) return;
      const res = reconcileMonthlyIuranDeadlineArrears(
        residentsRef.current,
        transactionsRef.current,
        paymentReceiptsRef.current
      );
      if (res.changed) {
        residentsRef.current = res.updatedResidents;
        setResidents(res.updatedResidents);
        syncCurrentUserFromResidents(res.updatedResidents);
        localStorage.setItem('grisspo_residents', JSON.stringify(res.updatedResidents));
        batchSyncResidentsToCloud(res.modified).catch(() => {});
      }
    };
    const timer = setInterval(checkDeadline, 60000);
    window.addEventListener('focus', checkDeadline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', checkDeadline);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('grisspo_forum_posts', JSON.stringify(forumPosts));
  }, [forumPosts]);

  useEffect(() => {
    localStorage.setItem('grisspo_rewards', JSON.stringify(rewards));
  }, [rewards]);

  useEffect(() => {
    localStorage.setItem('grisspo_point_logs', JSON.stringify(pointLogs));
  }, [pointLogs]);

  useEffect(() => {
    localStorage.setItem('grisspo_announcements', JSON.stringify(announcements));
  }, [announcements]);

  useEffect(() => {
    localStorage.setItem('grisspo_important_contacts', JSON.stringify(importantContacts));
  }, [importantContacts]);

  // Reconciled financial ledger: single source of truth across transactions, paymentReceipts, jimpitReports, and fasumBookings
  const reconciledTransactions = useMemo(
    () => buildReconciledTransactions(transactions, paymentReceipts, jimpitReports, deletedIds, fasumBookings),
    [transactions, paymentReceipts, jimpitReports, deletedIds, fasumBookings]
  );

  // Automatic synchronization of legacy/unapplied iuran payments (e.g., multi-month or name-matched payments)
  const reconciledPaymentKeysRef = useRef<Set<string>>((() => {
    try {
      const saved = localStorage.getItem('grisspo_reconciled_payment_ids_v1');
      return saved ? new Set(JSON.parse(saved)) : new Set<string>();
    } catch {
      return new Set<string>();
    }
  })());

  useEffect(() => {
    if (
      residents.length === 0 ||
      reconciledTransactions.length === 0 ||
      !cloudRolloverDoneForMonthRef.current
    ) {
      return;
    }

    let anyUpdated = false;
    const updatedResidentsMap = new Map<string, Resident>();
    const workingList = residents.map((r) => ({ ...r }));

    for (const trx of reconciledTransactions) {
      const cleanType = String(trx.type || '').trim().toLowerCase();
      const amt = Number(trx.amount) || 0;
      if ((cleanType !== 'pemasukan' && cleanType !== 'income') || amt <= 0) continue;

      const matched = findResidentForPayment(workingList, {
        houseNumber: trx.sourceHouse,
        description: trx.description
      });
      if (!matched) continue;

      const trackKey = `${matched.id}:${trx.id}`;
      if (reconciledPaymentKeysRef.current.has(trackKey)) continue;

      if (isIuranPaymentRecord({ type: cleanType, category: trx.category, description: trx.description })) {
        const curUnpaid = matched.iuranUnpaidMonths || 0;
        if (curUnpaid <= 0) continue;
        if (matched.appliedIuranCredits && matched.appliedIuranCredits[trx.id] !== undefined) continue;

        const catL = String(trx.category || '').toLowerCase();
        const descL = String(trx.description || '').toLowerCase();
        const fallbackFee =
          catL.includes('sampah') && catL.includes('bulanan')
            ? 50000
            : descL.includes('parkir') || descL.includes('carport')
            ? 30000
            : 25000;
        const fee = getResidentMonthlyFee(matched) || fallbackFee;
        if (fee <= 0) continue;

        const hasExplicitHouse = Boolean((trx.sourceHouse || '').trim() && (trx.sourceHouse || '').trim().toLowerCase() !== 'paguyuban gss');
        // Reconcile if payment had no sourceHouse (previously never matched) OR covers >= 2 months OR partial credit
        if (!hasExplicitHouse || amt >= 2 * fee || amt < fee) {
          const res = applyIuranPaymentToResident(matched, trx.id, amt, fallbackFee);
          reconciledPaymentKeysRef.current.add(trackKey);
          if (res.changed) {
            const idx = workingList.findIndex((w) => w.id === matched.id);
            if (idx >= 0) workingList[idx] = res.updatedResident;
            updatedResidentsMap.set(matched.id, res.updatedResident);
            anyUpdated = true;
          }
        }
      } else if (
        isIndividualJimpitanPaymentRecord({ type: cleanType, category: trx.category, description: trx.description }) &&
        !trx.id.startsWith('trx-jimpit-') &&
        !trx.id.startsWith('trx-sync-')
      ) {
        if (matched.appliedJimpitanCredits && matched.appliedJimpitanCredits[trx.id] !== undefined) continue;
        const alreadyLinkedReport = jimpitReportsRef.current.some(
          (j) => j.transactionId === trx.id || `trx-${j.id}` === trx.id
        );
        if (alreadyLinkedReport) {
          reconciledPaymentKeysRef.current.add(trackKey);
          continue;
        }
        const res = applyJimpitanPaymentToResident(matched, trx.id, amt);
        reconciledPaymentKeysRef.current.add(trackKey);
        if (res.changed) {
          const idx = workingList.findIndex((w) => w.id === matched.id);
          if (idx >= 0) workingList[idx] = res.updatedResident;
          updatedResidentsMap.set(matched.id, res.updatedResident);
          anyUpdated = true;
        }
      }
    }

    if (reconciledPaymentKeysRef.current.size > 0) {
      try {
        localStorage.setItem(
          'grisspo_reconciled_payment_ids_v1',
          JSON.stringify(Array.from(reconciledPaymentKeysRef.current))
        );
      } catch {}
    }

    if (anyUpdated) {
      residentsRef.current = workingList;
      setResidents(workingList);
      localStorage.setItem('grisspo_residents', JSON.stringify(workingList));
      updatedResidentsMap.forEach((uRes) => {
        safeCloudWrite('warga', uRes.id, uRes).catch(() => {});
      });
    }
  }, [reconciledTransactions, residents]);

  // Current active WIB month key and synchronized cash totals (single source of truth across Dashboard, Keuangan & Exports)
  const currentMonthKey = useMemo(() => getCurrentWibMonthKey(), []);

  const currentMonthCashReport = useMemo(
    () => computeMonthlyCashReport(reconciledTransactions, currentMonthKey),
    [reconciledTransactions, currentMonthKey]
  );

  const overallCashSummary = useMemo(
    () => computeOverallCashSummary(reconciledTransactions),
    [reconciledTransactions]
  );

  const totalIncome = currentMonthCashReport.totalIncome;
  const totalExpense = currentMonthCashReport.totalExpense;
  const currentBalance = overallCashSummary.currentBalance;

  // Strict Password Validator
  // Rule: Setiap memilih role atau login wajib memasukkan password masing-masing. Jika sudah mengganti password baru, wajib menggunakan password baru tersebut.
  const validateResidentPassword = (resident: Resident, passInput: string): boolean => {
    const cleanPass = passInput.trim();
    if (!cleanPass) return false;

    // If resident has set a custom password, ONLY allow the custom password (synced with Firebase real-time)
    if (resident.password && resident.password.trim() !== '') {
      return cleanPass === resident.password.trim();
    }

    // Standard accepted defaults if no custom password is set yet:
    if (cleanPass === 'Griss123' || cleanPass === 'griss123') return true;

    // Individual role specific default passwords:
    const namePass = `${resident.name.split(' ')[0].toLowerCase()}123`;
    if (cleanPass.toLowerCase() === namePass) return true;

    // Griss[NomorRumah] as password
    const housePass = `griss${resident.houseNumber.replace(/\s+/g, '').toLowerCase()}`;
    if (cleanPass.toLowerCase() === housePass) return true;

    return false;
  };

  // Login handler with strict password validation
  const loginWithHouseNumber = (houseInput: string, passInput: string) => {
    const cleanUser = houseInput.trim().toUpperCase().replace(/\s+/g, '');
    const cleanPass = passInput.trim();

    if (!cleanPass) {
      return { success: false, message: 'Password wajib dimasukkan!' };
    }

    // Parse house number from Griss[nomor rumah]
    let extractedHouse = '';
    if (cleanUser.startsWith('GRISS')) {
      const rawNum = cleanUser.replace('GRISS', '');
      if (rawNum === 'SUPERADMIN' || rawNum === 'KETUA') {
        extractedHouse = 'B 24';
      } else if (rawNum === 'SEKRETARIS') {
        extractedHouse = 'B 08';
      } else if (rawNum === 'WAKIL' || rawNum === 'WAKILKETUA') {
        extractedHouse = 'A 13';
      } else if (rawNum.length >= 2) {
        const letter = rawNum[0];
        const num = rawNum.slice(1).padStart(2, '0');
        extractedHouse = `${letter} ${num}`;
      }
    } else {
      extractedHouse = cleanUser;
    }

    // Find resident matching extracted house (always read latest cloud-synced list)
    const resident = residentsRef.current.find(
      (r) =>
        r.houseNumber.replace(/\s+/g, '').toUpperCase() === extractedHouse.replace(/\s+/g, '').toUpperCase() ||
        r.name.toUpperCase().includes(cleanUser)
    );

    if (!resident) {
      return {
        success: false,
        message: `Nomor rumah tidak ditemukan! Gunakan format Griss[NomorRumah], contoh: GrissB24, GrissB02, GrissC15`
      };
    }

    // Strictly validate password!
    if (!validateResidentPassword(resident, cleanPass)) {
      return {
        success: false,
        message: `Password salah untuk akun ${resident.name} (Rumah ${resident.houseNumber})! Gunakan password akun atau default Griss123.`
      };
    }

    const loggedUser: User = {
      id: resident.id,
      username: `Griss${resident.houseNumber.replace(/\s+/g, '')}`,
      name: resident.name,
      houseNumber: resident.houseNumber,
      role: resident.role,
      points: resident.points,
      phone: resident.phone
    };

    lastActivityTimeRef.current = Date.now();
    setCurrentUser(loggedUser);
    sessionStorage.setItem('grisspo_user', JSON.stringify(loggedUser));
    setActiveViewRaw(isResidentLockedByArrears(resident) ? 'jimpitan' : 'dashboard');
    syncActiveSessionToCloud(loggedUser);
    return {
      success: true,
      message: `Login berhasil! Selamat datang Bpk/Ibu ${resident.name} (${resident.houseNumber}) - Role: ${resident.role.toUpperCase()}`
    };
  };

  // Direct login for authenticated biometrics session
  const loginAsResident = (resident: Resident) => {
    const loggedUser: User = {
      id: resident.id,
      username: `Griss${resident.houseNumber.replace(/\s+/g, '')}`,
      name: resident.name,
      houseNumber: resident.houseNumber,
      role: resident.role,
      points: resident.points,
      phone: resident.phone
    };
    lastActivityTimeRef.current = Date.now();
    setCurrentUser(loggedUser);
    sessionStorage.setItem('grisspo_user', JSON.stringify(loggedUser));
    setActiveViewRaw(isResidentLockedByArrears(resident) ? 'jimpitan' : 'dashboard');
    syncActiveSessionToCloud(loggedUser);
  };

  // Switch role with mandatory password validation
  // Rule: "setiap memilih role atau login wajib memasukkan password masing-masing"
  const switchRoleWithPassword = (targetHouseNumber: string, passwordInput: string) => {
    const cleanPass = passwordInput.trim();
    if (!cleanPass) {
      return { success: false, message: 'Password wajib dimasukkan untuk otorisasi hak akses!' };
    }

    const resident = residentsRef.current.find(
      (r) => r.houseNumber.replace(/\s+/g, '').toUpperCase() === targetHouseNumber.replace(/\s+/g, '').toUpperCase()
    );

    if (!resident) {
      return { success: false, message: `Akun warga untuk rumah ${targetHouseNumber} tidak ditemukan.` };
    }

    if (!validateResidentPassword(resident, cleanPass)) {
      return {
        success: false,
        message: `Password otorisasi salah untuk ${resident.name} (${resident.houseNumber})! Role tidak dapat diaktifkan.`
      };
    }

    const newUser: User = {
      id: resident.id,
      username: `Griss${resident.houseNumber.replace(/\s+/g, '')}`,
      name: resident.name,
      houseNumber: resident.houseNumber,
      role: resident.role,
      points: resident.points,
      phone: resident.phone
    };

    lastActivityTimeRef.current = Date.now();
    setCurrentUser(newUser);
    sessionStorage.setItem('grisspo_user', JSON.stringify(newUser));
    if (isResidentLockedByArrears(resident)) {
      setActiveViewRaw('jimpitan');
    }
    syncActiveSessionToCloud(newUser);
    return {
      success: true,
      message: `Otorisasi berhasil! Anda kini beralih sebagai ${resident.name} (${resident.role.toUpperCase()}).`
    };
  };

  const logout = () => {
    if (currentUser) {
      removeActiveSessionFromCloud(currentUser.id);
    }
    setCurrentUser(null);
    sessionStorage.removeItem('grisspo_user');
    setActiveViewRaw('jimpitan');
  };

  // Feature: Edit Profile for all roles with Firestore sync (Real-Time)
  const updateResidentProfile = async (updates: {
    name: string;
    phone: string;
    familyMembers?: number;
    password?: string;
  }) => {
    const active = currentUserRef.current;
    if (!active) return;
    const cleanName = updates.name.trim().toUpperCase();
    const cleanPhone = updates.phone.trim();
    const cleanNewPassword = updates.password?.trim();

    const updatedUser: User = {
      ...active,
      name: cleanName,
      phone: cleanPhone
    };
    currentUserRef.current = updatedUser;
    setCurrentUser(updatedUser);
    sessionStorage.setItem('grisspo_user', JSON.stringify(updatedUser));

    const updatedResidents = residentsRef.current.map((r) => {
      if (
        r.id === active.id ||
        normalizeHouseKey(r.houseNumber) === normalizeHouseKey(active.houseNumber)
      ) {
        return {
          ...r,
          name: cleanName,
          phone: cleanPhone,
          familyMembers: updates.familyMembers !== undefined ? updates.familyMembers : r.familyMembers,
          password: cleanNewPassword && cleanNewPassword !== '' ? cleanNewPassword : r.password
        };
      }
      return r;
    });
    residentsRef.current = updatedResidents;
    setResidents(updatedResidents);
    localStorage.setItem('grisspo_residents', JSON.stringify(updatedResidents));

    const resDoc = updatedResidents.find(
      (r) =>
        r.id === active.id ||
        normalizeHouseKey(r.houseNumber) === normalizeHouseKey(active.houseNumber)
    );
    if (resDoc) {
      await safeCloudWrite('warga', resDoc.id, sanitizeForFirestore(resDoc));
    }
  };

  // Feature: Delete / Reset data per feature (Superadmin)
  const resetFeatureData = async (feature: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang berhak melakukan reset data!');
      return;
    }

    const idsToMark: string[] = [];

    switch (feature) {
      case 'keuangan': {
        transactionsRef.current.forEach((t) => {
          idsToMark.push(t.id);
          clearDocUnsynced('keuangan_transaksi', t.id);
        });
        transactionsRef.current = [];
        setTransactions([]);
        localStorage.setItem('grisspo_transactions', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'keuangan_transaksi'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'keuangan_transaksi', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset keuangan error:', e);
        }
        break;
      }
      case 'jimpitan': {
        jimpitReportsRef.current.forEach((j) => {
          idsToMark.push(j.id);
          clearDocUnsynced('jimpitan_records', j.id);
          if (j.transactionId) {
            idsToMark.push(j.transactionId);
            clearDocUnsynced('keuangan_transaksi', j.transactionId);
          }
        });
        jimpitReportsRef.current = [];
        setJimpitReports([]);
        localStorage.setItem('grisspo_jimpit_reports', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'jimpitan_records'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'jimpitan_records', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset jimpitan error:', e);
        }
        break;
      }
      case 'absensi': {
        attendanceSessionsRef.current.forEach((s) => {
          idsToMark.push(s.id);
          clearDocUnsynced('absensi_records', s.id);
        });
        attendanceSessionsRef.current = [];
        setAttendanceSessions([]);
        localStorage.setItem('grisspo_attendance_sessions', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'absensi_records'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'absensi_records', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset absensi error:', e);
        }
        break;
      }
      case 'notulen': {
        meetingNotes.forEach((m) => idsToMark.push(m.id));
        setMeetingNotes([]);
        localStorage.setItem('grisspo_meeting_notes', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'notulen_rapat'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'notulen_rapat', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset notulen error:', e);
        }
        break;
      }
      case 'fasum': {
        fasumBookings.forEach((b) => idsToMark.push(b.id));
        setFasumBookings([]);
        localStorage.setItem('grisspo_fasum_bookings', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'fasum_bookings'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'fasum_bookings', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset fasum error:', e);
        }
        break;
      }
      case 'forum': {
        forumPosts.forEach((f) => idsToMark.push(f.id));
        setForumPosts([]);
        localStorage.setItem('grisspo_forum_posts', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'forum_posts'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'forum_posts', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset forum error:', e);
        }
        break;
      }
      case 'pengumuman': {
        announcements.forEach((a) => idsToMark.push(a.id));
        setAnnouncements([]);
        localStorage.setItem('grisspo_announcements', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'pengumuman'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'pengumuman', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset pengumuman error:', e);
        }
        break;
      }
      case 'wa_logs': {
        whatsAppLogs.forEach((w) => idsToMark.push(w.id));
        setWhatsAppLogs([]);
        localStorage.setItem('grisspo_wa_logs', JSON.stringify([]));
        break;
      }
      case 'inventaris': {
        inventory.forEach((i) => idsToMark.push(i.id));
        setInventory([]);
        localStorage.setItem('grisspo_inventory', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'inventaris'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'inventaris', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset inventaris error:', e);
        }
        break;
      }
      case 'pembayaran': {
        paymentReceiptsRef.current.forEach((p) => {
          idsToMark.push(p.id);
          clearDocUnsynced('pembayaran_kwitansi', p.id);
          if (p.transactionId) {
            idsToMark.push(p.transactionId);
            clearDocUnsynced('keuangan_transaksi', p.transactionId);
          }
        });
        paymentReceiptsRef.current = [];
        setPaymentReceipts([]);
        localStorage.setItem('grisspo_payment_receipts', JSON.stringify([]));
        try {
          const snap = await getDocs(collection(db, 'pembayaran_kwitansi'));
          snap.forEach((d) => {
            idsToMark.push(d.id);
            deleteDoc(doc(db, 'pembayaran_kwitansi', d.id)).catch(() => {});
          });
        } catch (e) {
          console.warn('Reset pembayaran error:', e);
        }
        break;
      }
      case 'warga': {
        const resetRes = residentsRef.current.map((r) => ({
          ...r,
          iuranUnpaidMonths: 0,
          unpaidMonthNames: [],
          monthlyIuranPaid: true,
          preNovJimpitanDeficit: 0,
          previousMonthsJimpitanDeficit: 0,
          jimpitanPaidMonth: getResidentJimpitanTarget(r),
          appliedIuranCredits: {},
          appliedJimpitanCredits: {}
        }));
        residentsRef.current = resetRes;
        setResidents(resetRes);
        localStorage.setItem('grisspo_residents', JSON.stringify(resetRes));
        resetRes.forEach((r) => {
          safeCloudWrite('warga', r.id, r).catch(() => {});
        });
        break;
      }
      case 'poin': {
        pointLogsRef.current.forEach((p) => idsToMark.push(p.id));
        pointLogsRef.current = [];
        setPointLogs([]);
        localStorage.setItem('grisspo_point_logs', JSON.stringify([]));
        const resetRes = residentsRef.current.map((r) => ({ ...r, points: 0 }));
        residentsRef.current = resetRes;
        setResidents(resetRes);
        localStorage.setItem('grisspo_residents', JSON.stringify(resetRes));
        resetRes.forEach((r) => {
          safeCloudWrite('warga', r.id, r).catch(() => {});
        });
        if (currentUser) {
          setCurrentUser((prev) => (prev ? { ...prev, points: 0 } : null));
        }
        break;
      }
    }

    if (idsToMark.length > 0) {
      const uniqueIds = Array.from(new Set(idsToMark));
      setDeletedIds((prev) => {
        const merged = Array.from(new Set([...prev, ...uniqueIds]));
        localStorage.setItem('grisspo_deleted_ids', JSON.stringify(merged));
        deletedIdsRef.current = merged;
        return merged;
      });

      for (const did of uniqueIds) {
        setDoc(doc(db, 'system_deleted_ids', did), {
          id: did,
          feature,
          deletedAt: new Date().toISOString(),
          deletedBy: currentUser?.name || 'Superadmin'
        }).catch(() => {});
      }
    }
  };

  // Master reset all feature data across portal
  const masterResetAllFeatures = async () => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang berhak melakukan master reset!');
      return;
    }
    const features = ['keuangan', 'jimpitan', 'absensi', 'notulen', 'fasum', 'forum', 'pengumuman', 'wa_logs', 'poin'];
    for (const feat of features) {
      await resetFeatureData(feat);
    }
  };

  // Helper: Recalculate historical & pre-November jimpitan state and sync modified warga to Firebase atomically
  const reconcileAndPersistJimpitanState = async (
    baseResidents: Resident[],
    reportsList: JimpitDailyReport[],
    trxList: Transaction[],
    rebuildPrev = true
  ) => {
    const resCheck = buildReconciledResidentsJimpitan(
      baseResidents,
      reportsList,
      trxList,
      getCurrentWibMonthKey(),
      { rebuildPrevDeficitFromLedger: rebuildPrev, ledgerAlreadyV2Plus: true }
    );
    if (resCheck.changed) {
      residentsRef.current = resCheck.updatedResidents;
      setResidents(resCheck.updatedResidents);
      syncCurrentUserFromResidents(resCheck.updatedResidents);
      localStorage.setItem('grisspo_residents', JSON.stringify(resCheck.updatedResidents));
      await batchSyncResidentsToCloud(resCheck.modified);
      return resCheck.updatedResidents;
    }
    return baseResidents;
  };

  // Resident actions with Firestore sync
  const updateResident = async (resident: Resident) => {
    const prevExisting = residentsRef.current.find((r) => r.id === resident.id);
    let cleanRes = sanitizeForFirestore(resident);

    const hasNewPreNov = cleanRes.preNovJimpitanDeficit !== undefined && cleanRes.preNovJimpitanDeficit !== null;
    const hasOldPreNov =
      prevExisting?.preNovJimpitanDeficit !== undefined && prevExisting?.preNovJimpitanDeficit !== null;

    const preNovExplicitlyChanged = Boolean(
      prevExisting &&
        hasNewPreNov &&
        (!hasOldPreNov ||
          Number(cleanRes.preNovJimpitanDeficit) !== Number(prevExisting.preNovJimpitanDeficit))
    );

    const prevDeficitChanged = Boolean(
      prevExisting &&
        cleanRes.previousMonthsJimpitanDeficit !== undefined &&
        Number(cleanRes.previousMonthsJimpitanDeficit || 0) !==
          Number(prevExisting.previousMonthsJimpitanDeficit || 0)
    );

    // If DataWarga changed previousMonthsJimpitanDeficit directly without changing preNovJimpitanDeficit,
    // reflect that manual delta onto preNovJimpitanDeficit so edits persist across rollovers & months
    if (prevExisting && !preNovExplicitlyChanged && prevDeficitChanged) {
      const deltaPrev =
        (Number(cleanRes.previousMonthsJimpitanDeficit) || 0) -
        (Number(prevExisting.previousMonthsJimpitanDeficit) || 0);
      const inferredRes = buildReconciledResidentsJimpitan(
        [prevExisting],
        jimpitReportsRef.current,
        transactionsRef.current,
        getCurrentWibMonthKey(),
        { rebuildPrevDeficitFromLedger: true, ledgerAlreadyV2Plus: true }
      ).updatedResidents[0];
      const basePreNov = hasOldPreNov
        ? Number(prevExisting.preNovJimpitanDeficit) || 0
        : (inferredRes?.preNovJimpitanDeficit ?? 0);
      cleanRes = sanitizeForFirestore({
        ...cleanRes,
        preNovJimpitanDeficit: Math.max(0, basePreNov + deltaPrev)
      });
    }

    let next = residentsRef.current.map((r) => (r.id === cleanRes.id ? cleanRes : r));
    if (preNovExplicitlyChanged || prevDeficitChanged) {
      const resCheck = buildReconciledResidentsJimpitan(
        next,
        jimpitReportsRef.current,
        transactionsRef.current,
        getCurrentWibMonthKey(),
        { rebuildPrevDeficitFromLedger: true, ledgerAlreadyV2Plus: true }
      );
      next = resCheck.updatedResidents;
      cleanRes = next.find((r) => r.id === cleanRes.id) || cleanRes;
    }

    residentsRef.current = next;
    setResidents(next);
    syncCurrentUserFromResidents(next);
    localStorage.setItem('grisspo_residents', JSON.stringify(next));
    await safeCloudWrite('warga', cleanRes.id, cleanRes);
  };

  const syncPreNovJimpitanDeficits = async (
    entries: Array<{ residentId: string; preNovDeficit: number }>
  ) => {
    const map = new Map<string, number>();
    entries.forEach((e) => {
      map.set(e.residentId, Math.max(0, Number(e.preNovDeficit) || 0));
    });
    const baseUpdated = residentsRef.current.map((r) => {
      if (!map.has(r.id)) return r;
      return sanitizeForFirestore({
        ...r,
        preNovJimpitanDeficit: map.get(r.id)!
      });
    });

    const reconciled = buildReconciledResidentsJimpitan(
      baseUpdated,
      jimpitReportsRef.current,
      transactionsRef.current,
      getCurrentWibMonthKey(),
      { rebuildPrevDeficitFromLedger: true, ledgerAlreadyV2Plus: true }
    );

    const finalList = reconciled.updatedResidents;
    residentsRef.current = finalList;
    setResidents(finalList);
    syncCurrentUserFromResidents(finalList);
    localStorage.setItem('grisspo_residents', JSON.stringify(finalList));

    const docsToSync = new Map<string, Resident>();
    finalList.forEach((r) => {
      if (map.has(r.id)) docsToSync.set(r.id, r);
    });
    reconciled.modified.forEach((m) => docsToSync.set(m.id, m));

    await batchSyncResidentsToCloud(Array.from(docsToSync.values()));
  };

  const toggleBerkasKependudukan = async (
    residentId: string,
    status: boolean
  ): Promise<{ success: boolean; message: string }> => {
    if (currentUser?.role !== 'superadmin' && currentUser?.role !== 'sekretaris') {
      return {
        success: false,
        message: 'Akses Ditolak: Hanya Superadmin dan Sekretaris yang memiliki hak akses mengubah checklist berkas kependudukan!'
      };
    }
    const target = residentsRef.current.find((r) => r.id === residentId);
    if (!target) {
      return { success: false, message: 'Data warga tidak ditemukan!' };
    }
    const updated: Resident = { ...target, berkasKependudukan: status };
    const nextResidents = residentsRef.current.map((r) => (r.id === residentId ? updated : r));
    residentsRef.current = nextResidents;
    setResidents(nextResidents);
    localStorage.setItem('grisspo_residents', JSON.stringify(nextResidents));
    await safeCloudWrite('warga', residentId, updated);
    return {
      success: true,
      message: `Status berkas kependudukan ${target.name} (${target.houseNumber}) berhasil diubah: ${
        status ? 'Lengkap (Sudah Menyerahkan)' : 'Belum Menyerahkan'
      }.`
    };
  };

  const deleteResident = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak akses menghapus data warga!');
      return;
    }
    await markAsDeleted(id, 'warga');
    const updated = residentsRef.current.filter((r) => r.id !== id);
    residentsRef.current = updated;
    setResidents(updated);
    localStorage.setItem('grisspo_residents', JSON.stringify(updated));
    try {
      await deleteDoc(doc(db, 'warga', id));
    } catch (err) {
      console.warn('Firestore delete warga sync notice:', err);
    }
  };

  const addResident = async (resData: Omit<Resident, 'id' | 'no'>) => {
    const newRes: Resident = sanitizeForFirestore({
      ...resData,
      id: `w-${Date.now()}`,
      no: residentsRef.current.length + 1
    });
    const next = [...residentsRef.current, newRes];
    residentsRef.current = next;
    setResidents(next);
    localStorage.setItem('grisspo_residents', JSON.stringify(next));
    await safeCloudWrite('warga', newRes.id, newRes);
  };

  // Inventory actions with Firestore sync
  const updateInventoryItem = async (item: InventoryItem) => {
    setInventory((prev) => prev.map((i) => (i.id === item.id ? item : i)));
    try {
      await setDoc(doc(db, 'inventaris', item.id), item);
    } catch (err) {
      console.warn('Firestore update inventaris notice:', err);
    }
  };

  const deleteInventoryItem = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak akses menghapus data inventaris!');
      return;
    }
    await markAsDeleted(id, 'inventaris');
    const updated = inventory.filter((i) => i.id !== id);
    setInventory(updated);
    localStorage.setItem('grisspo_inventory', JSON.stringify(updated));
    try {
      await deleteDoc(doc(db, 'inventaris', id));
    } catch (err) {
      console.warn('Firestore delete inventaris notice:', err);
    }
  };

  const addInventoryItem = async (itemData: Omit<InventoryItem, 'id' | 'no'>) => {
    const newItem: InventoryItem = {
      ...itemData,
      id: `inv-${Date.now()}`,
      no: inventory.length + 1
    };
    setInventory((prev) => [...prev, newItem]);
    try {
      await setDoc(doc(db, 'inventaris', newItem.id), newItem);
    } catch (err) {
      console.warn('Firestore add inventaris notice:', err);
    }
  };

  const borrowInventoryItem = async (id: string, borrowerName: string) => {
    const updated = inventory.find((i) => i.id === id);
    if (!updated) return;
    const item: InventoryItem = { ...updated, statusPinjam: 'Dipinjam', peminjamTerakhir: borrowerName };
    setInventory((prev) => prev.map((i) => (i.id === id ? item : i)));
    try {
      await setDoc(doc(db, 'inventaris', id), item);
    } catch (err) {
      console.warn('Firestore borrow item notice:', err);
    }
  };

  const returnInventoryItem = async (id: string) => {
    const updated = inventory.find((i) => i.id === id);
    if (!updated) return;
    const item: InventoryItem = { ...updated, statusPinjam: 'Tersedia' };
    setInventory((prev) => prev.map((i) => (i.id === id ? item : i)));
    try {
      await setDoc(doc(db, 'inventaris', id), item);
    } catch (err) {
      console.warn('Firestore return item notice:', err);
    }
  };

  // Jimpitan Daily Submission with Firestore Sync & Quota-Safe Local Persistence
  const submitDailyJimpit = async (reportData: Omit<JimpitDailyReport, 'id' | 'createdAt'>) => {
    const now = Date.now();
    const jimpitTrxId = `trx-jimpit-${now}`;
    const newReport: JimpitDailyReport = sanitizeForFirestore({
      ...reportData,
      id: `jimpit-${now}`,
      reportType: 'harian',
      transactionId: jimpitTrxId,
      createdAt: new Date().toISOString()
    });

    const nextReports = [newReport, ...jimpitReportsRef.current].sort((a, b) => {
      if (b.date !== a.date) return (b.date || '').localeCompare(a.date || '');
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });
    jimpitReportsRef.current = nextReports;
    setJimpitReports(nextReports);
    localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(nextReports));

    // Update residents and queue/save to Firestore safely (+ sync GRISS-Poin logs)
    const updatedRes = [...residentsRef.current];
    const modifiedResidents: Resident[] = [];
    const createdPointLogs: PointLog[] = [];
    const activeCurrMonthKey = getCurrentWibMonthKey();
    const isActiveCurrMonth = !reportData.date || reportData.date.slice(0, 7) === activeCurrMonthKey;

    reportData.entries.forEach((entry) => {
      const entryHouseKey = normalizeHouseKey(entry.houseNumber);
      const idx = updatedRes.findIndex((r) => normalizeHouseKey(r.houseNumber) === entryHouseKey);
      if (idx !== -1) {
        const res = updatedRes[idx];
        const curPaid = res.jimpitanPaidMonth || 0;
        const addedPts = (Number(entry.nominal) || 0) > 0 ? 10 : 0;
        const nextPoints = (res.points || 0) + addedPts;
        updatedRes[idx] = {
          ...res,
          jimpitanPaidMonth: isActiveCurrMonth ? curPaid + entry.nominal : curPaid,
          points: nextPoints
        };
        modifiedResidents.push(updatedRes[idx]);

        if (addedPts > 0) {
          const log: PointLog = {
            id: `pl-${newReport.id}-${entryHouseKey}`,
            userId: res.id,
            houseNumber: res.houseNumber,
            userName: res.name,
            pointsChange: addedPts,
            reason: `Partisipasi Jimpitan Malam (${reportData.day}, ${reportData.date})`,
            timestamp: new Date().toISOString().slice(0, 16).replace('T', ' ')
          };
          createdPointLogs.push(log);
        }
      }
    });
    residentsRef.current = updatedRes;
    setResidents(updatedRes);
    syncCurrentUserFromResidents(updatedRes);
    localStorage.setItem('grisspo_residents', JSON.stringify(updatedRes));

    for (const modRes of modifiedResidents) {
      safeCloudWrite('warga', modRes.id, modRes).catch(() => {});
    }
    if (createdPointLogs.length > 0) {
      const nextLogs = mergePointLogsList(createdPointLogs, pointLogsRef.current);
      pointLogsRef.current = nextLogs;
      setPointLogs(nextLogs);
      localStorage.setItem('grisspo_point_logs', JSON.stringify(nextLogs));
      for (const pl of createdPointLogs) {
        safeCloudWrite('point_logs', pl.id, pl).catch(() => {});
      }
    }

    // Save jimpitan report safely (marks unsynced if quota exhausted so onSnapshot never wipes it)
    await safeCloudWrite('jimpitan_records', newReport.id, newReport);

    // Automatically create income transaction for Paguyuban kas (excluded from Riwayat Pembayaran Kas)
    const dateStr = reportData.date;
    const parsedDateTs = new Date(`${dateStr}T21:00:00+07:00`).getTime();
    const trxTs = Number.isFinite(parsedDateTs) ? parsedDateTs : now;
    const hash = await computeTransactionHash(
      'pemasukan',
      'Pemasukan Jimpitan Bulanan',
      reportData.totalNominal,
      dateStr,
      reportData.collectedBy,
      trxTs
    );

    const jimpitTrx: Transaction = {
      id: jimpitTrxId,
      type: 'pemasukan',
      category: 'Pemasukan Jimpitan Bulanan',
      amount: Number(reportData.totalNominal) || 0,
      date: dateStr,
      description: `Pemasukan Jimpitan Ronda Online (${reportData.day}, ${dateStr}) oleh ${reportData.collectedBy}`,
      recordedBy: reportData.collectedBy,
      userRole: currentUser ? currentUser.role : 'warga',
      encryptedHash: hash,
      isAnomaly: false,
      timestamp: trxTs
    };

    const nextTrx = [jimpitTrx, ...transactionsRef.current];
    transactionsRef.current = nextTrx;
    setTransactions(nextTrx);
    localStorage.setItem('grisspo_transactions', JSON.stringify(nextTrx));
    await safeCloudWrite('keuangan_transaksi', jimpitTrx.id, jimpitTrx);

    // If report was recorded for a previous month (e.g., Oktober / November), accumulate into Akumulasi Lalu immediately
    if (!isActiveCurrMonth) {
      await reconcileAndPersistJimpitanState(residentsRef.current, nextReports, nextTrx, true);
    }

    // Add announcement
    await addAnnouncement(
      `Jimpitan Online Hari ${reportData.day} Selesai Diambil`,
      `Total perolehan jimpitan hari ini sebesar Rp ${reportData.totalNominal.toLocaleString('id-ID')} dari ${reportData.entries.length} warga. Tersimpan aman di sistem.`,
      'Ronda',
      false
    );
  };

  const deleteJimpitReport = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak menghapus laporan jimpitan!');
      return;
    }
    const reportToDelete = jimpitReportsRef.current.find((r) => r.id === id);
    await markAsDeleted(id, 'jimpitan_records');

    if (reportToDelete) {
      const isPelunasan = reportToDelete.reportType === 'pelunasan' || reportToDelete.id.startsWith('jimpit-pay-');
      const linkedTrxId = reportToDelete.transactionId || `trx-${reportToDelete.id}`;
      const activeCurrMonthKey = getCurrentWibMonthKey();
      const isReportInActiveMonth = !reportToDelete.date || reportToDelete.date.slice(0, 7) === activeCurrMonthKey;

      // Revert resident paid amounts accurately (restoring previousMonthsJimpitanDeficit for pelunasan)
      const updatedResList = residentsRef.current.map((res) => {
        if (isPelunasan && res.appliedJimpitanCredits && res.appliedJimpitanCredits[linkedTrxId]) {
          const { updatedResident, changed } = revertJimpitanPaymentFromResident(res, linkedTrxId);
          if (changed) {
            safeCloudWrite('warga', updatedResident.id, updatedResident).catch(() => {});
            return updatedResident;
          }
          return res;
        }
        const resHouseKey = normalizeHouseKey(res.houseNumber);
        const entry = (reportToDelete.entries || []).find(
          (e) => normalizeHouseKey(e.houseNumber) === resHouseKey
        );
        if (entry && isReportInActiveMonth) {
          const newPaid = Math.max(0, (res.jimpitanPaidMonth || 0) - (Number(entry.nominal) || 0));
          const updated = { ...res, jimpitanPaidMonth: newPaid };
          safeCloudWrite('warga', res.id, updated).catch(() => {});
          return updated;
        }
        return res;
      });
      residentsRef.current = updatedResList;
      setResidents(updatedResList);
      localStorage.setItem('grisspo_residents', JSON.stringify(updatedResList));

      // Remove linked transaction in keuangan_transaksi if present
      await markAsDeleted(linkedTrxId, 'keuangan_transaksi');
      const updatedTrx = transactionsRef.current.filter((t) => t.id !== linkedTrxId);
      transactionsRef.current = updatedTrx;
      setTransactions(updatedTrx);
      localStorage.setItem('grisspo_transactions', JSON.stringify(updatedTrx));
      try {
        await deleteDoc(doc(db, 'keuangan_transaksi', linkedTrxId));
      } catch {}
    }

    const filtered = jimpitReportsRef.current.filter((r) => r.id !== id);
    jimpitReportsRef.current = filtered;
    setJimpitReports(filtered);
    localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(filtered));

    try {
      await deleteDoc(doc(db, 'jimpitan_records', id));
    } catch (err) {
      console.warn('Firestore delete jimpitan notice:', err);
    }

    if (
      reportToDelete &&
      reportToDelete.date &&
      reportToDelete.date.slice(0, 7) !== getCurrentWibMonthKey()
    ) {
      await reconcileAndPersistJimpitanState(
        residentsRef.current,
        filtered,
        transactionsRef.current,
        true
      );
    }
  };

  const removeRondaMember = async (day: DayOfWeek, memberName: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak mengedit jadwal ronda!');
      return;
    }
    const updated = rondaSchedule.map((g) => {
      if (g.day === day) {
        return { ...g, members: g.members.filter((m) => m !== memberName) };
      }
      return g;
    });
    setRondaSchedule(updated);
    localStorage.setItem('grisspo_ronda_schedule', JSON.stringify(updated));
    try {
      await setDoc(doc(db, 'ronda_schedules', day), { day, members: updated.find((g) => g.day === day)?.members || [] });
    } catch (err) {
      console.warn('Firestore ronda update notice:', err);
    }
  };

  const addRondaMember = async (day: DayOfWeek, memberName: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak mengedit jadwal ronda!');
      return;
    }
    const cleanName = memberName.trim().toUpperCase();
    if (!cleanName) return;

    const updated = rondaSchedule.map((g) => {
      if (g.day === day && !g.members.includes(cleanName)) {
        return { ...g, members: [...g.members, cleanName] };
      }
      return g;
    });
    setRondaSchedule(updated);
    localStorage.setItem('grisspo_ronda_schedule', JSON.stringify(updated));
    try {
      await setDoc(doc(db, 'ronda_schedules', day), { day, members: updated.find((g) => g.day === day)?.members || [] });
    } catch (err) {
      console.warn('Firestore ronda update notice:', err);
    }
  };

  const updateRondaGroup = async (group: RondaGroup) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak mengedit jadwal ronda!');
      return;
    }
    const updated = rondaSchedule.map((g) => (g.day === group.day ? group : g));
    setRondaSchedule(updated);
    localStorage.setItem('grisspo_ronda_schedule', JSON.stringify(updated));
    try {
      await setDoc(doc(db, 'ronda_schedules', group.day), group);
    } catch (err) {
      console.warn('Firestore update ronda group notice:', err);
    }
  };

  // Feature: Pembayaran Kekurangan Jimpitan terintegrasi ke Laporan Keuangan Paguyuban
  const payJimpitanDeficit = async (
    residentId: string,
    amount: number,
    method: 'transfer' | 'cash',
    notes?: string
  ): Promise<{ success: boolean; message: string; transactionId?: string }> => {
    const resident = residentsRef.current.find((r) => r.id === residentId);
    if (!resident) {
      return { success: false, message: 'Data warga tidak ditemukan!' };
    }
    const cleanAmount = Number(amount) || 0;
    if (cleanAmount <= 0) {
      return { success: false, message: 'Nominal pembayaran harus lebih besar dari Rp 0!' };
    }

    const nowDate = new Date();
    const dateStr = getLocalDateString(nowDate);
    const daysList: DayOfWeek[] = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const dayName: DayOfWeek = daysList[nowDate.getDay()] || 'Senin';
    const now = Date.now();
    const newTrxId = `trx-jimpit-pay-${now}`;

    // 1. Deduct deficit: deduct previousMonthsJimpitanDeficit first, then surplus to jimpitanPaidMonth
    let remaining = cleanAmount;
    let prevDeficit = resident.previousMonthsJimpitanDeficit || 0;
    const deductPrev = Math.min(prevDeficit, remaining);
    prevDeficit -= deductPrev;
    remaining -= deductPrev;

    const curPaid = (resident.jimpitanPaidMonth || 0) + remaining;

    const updatedRes: Resident = {
      ...resident,
      previousMonthsJimpitanDeficit: prevDeficit,
      jimpitanPaidMonth: curPaid,
      appliedJimpitanCredits: {
        ...(resident.appliedJimpitanCredits || {}),
        [newTrxId]: { paidAdded: remaining, prevDeducted: deductPrev }
      }
    };
    reconciledPaymentKeysRef.current.add(`${resident.id}:${newTrxId}`);

    const nextRes = residentsRef.current.map((r) => (r.id === residentId ? updatedRes : r));
    residentsRef.current = nextRes;
    setResidents(nextRes);
    localStorage.setItem('grisspo_residents', JSON.stringify(nextRes));
    await safeCloudWrite('warga', resident.id, updatedRes);

    // 2. Automatically record income transaction in Keuangan Kas Paguyuban (NOT in Riwayat Pembayaran Kas)
    const currentName = currentUser?.name || 'Petugas Jimpit';
    const userRole = currentUser?.role || 'warga';
    const hash = await computeTransactionHash(
      'pemasukan',
      'Pemasukan Jimpitan Bulanan',
      cleanAmount,
      dateStr,
      currentName,
      now
    );

    const methodLabel = method === 'transfer' ? 'Transfer Bank BRI' : 'Tunai';

    const newTrx: Transaction = {
      id: newTrxId,
      type: 'pemasukan',
      category: 'Pemasukan Jimpitan Bulanan',
      amount: cleanAmount,
      date: dateStr,
      description: `Pelunasan Kekurangan Jimpitan: ${resident.name} (${resident.houseNumber}) via ${methodLabel}${notes ? ` - ${notes}` : ''}`,
      recordedBy: currentUser ? `${currentUser.name} (${currentUser.role.toUpperCase()})` : 'Petugas Jimpit',
      userRole,
      sourceHouse: resident.houseNumber,
      encryptedHash: hash,
      isAnomaly: false,
      timestamp: now
    };

    const nextTrx = [newTrx, ...transactionsRef.current];
    transactionsRef.current = nextTrx;
    setTransactions(nextTrx);
    localStorage.setItem('grisspo_transactions', JSON.stringify(nextTrx));
    await safeCloudWrite('keuangan_transaksi', newTrx.id, newTrx);

    // 2b. Also record into History Jimpitan (jimpit_records)
    const settlementReport: JimpitDailyReport = sanitizeForFirestore({
      id: `jimpit-pay-${now}`,
      date: dateStr,
      day: dayName,
      collectedBy: currentUser ? `${currentUser.name} (${currentUser.houseNumber})` : 'Petugas Jimpit',
      reportType: 'pelunasan',
      transactionId: newTrx.id,
      entries: [
        {
          houseNumber: resident.houseNumber,
          residentName: resident.name,
          nominal: cleanAmount,
          paymentMethod: method,
          timestamp: nowDate.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + ' WIB',
          collectedBy: currentName
        }
      ],
      totalNominal: cleanAmount,
      notes: notes || `Pelunasan jimpitan bulanan ${resident.name} (${resident.houseNumber}) via ${methodLabel}`,
      createdAt: nowDate.toISOString()
    });
    const nextJimpit = [settlementReport, ...jimpitReportsRef.current];
    jimpitReportsRef.current = nextJimpit;
    setJimpitReports(nextJimpit);
    localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(nextJimpit));
    await safeCloudWrite('jimpitan_records', settlementReport.id, settlementReport);

    // 3. Award loyalty points & push announcement
    awardPoints(resident.id, 15, `Pelunasan kekurangan jimpitan via ${methodLabel}`);

    addAnnouncement(
      `Pelunasan Kekurangan Jimpitan: ${resident.name} (${resident.houseNumber})`,
      `Pembayaran kekurangan jimpitan sebesar Rp ${cleanAmount.toLocaleString('id-ID')} via ${methodLabel} telah berhasil diverifikasi dan tercatat di Kas Paguyuban.`,
      'Keuangan',
      false
    );

    return {
      success: true,
      message: `Pembayaran kekurangan jimpitan Rp ${cleanAmount.toLocaleString('id-ID')} berhasil dicatat ke History Jimpitan & Saldo Kas Paguyuban!`,
      transactionId: newTrx.id
    };
  };

  // Feature: Automated WhatsApp Notification for >= 2 months unpaid iuran (Pengurus Only)
  const sendWhatsAppIuranWarning = async (
    residentId: string
  ): Promise<{ success: boolean; url: string; log: WhatsAppNotificationLog }> => {
    if (!currentUser || !isPengurusRole(currentUser.role)) {
      throw new Error('Akses Ditolak: Hanya pengurus yang dapat mengirim notifikasi WhatsApp kepada warga penunggak iuran.');
    }
    const resident = residents.find((r) => r.id === residentId);
    if (!resident) throw new Error('Data warga tidak ditemukan!');

    const unpaidMonths = resident.iuranUnpaidMonths || 1;
    const breakdown = getResidentIuranBreakdown(resident);
    const monthlyFee = breakdown.monthlyFee;
    const partialPaid = Math.max(0, Number(resident.partialIuranCreditRp) || 0);
    const totalArrears = Math.max(0, unpaidMonths * monthlyFee - partialPaid);
    const monthListStr =
      resident.unpaidMonthNames && resident.unpaidMonthNames.length > 0
        ? resident.unpaidMonthNames.join(', ')
        : `${unpaidMonths} bulan terakhir`;

    const rawPhone = (resident.phone || '').replace(/[^0-9]/g, '');
    let formattedPhone = rawPhone;
    if (formattedPhone.startsWith('0')) {
      formattedPhone = '62' + formattedPhone.slice(1);
    } else if (!formattedPhone.startsWith('62')) {
      formattedPhone = '62' + formattedPhone;
    }

    const messageText = `*PEMBERITAHUAN TUNGGAKAN KEWAJIBAN WARGA PERUM GSS 1*\n` +
      `Yth. Bpk/Ibu *${resident.name}* (Rumah *${resident.houseNumber}*)\n` +
      `Paguyuban Griya Sedayu Selaras 1\n\n` +
      `Berdasarkan pembukuan keuangan paguyuban warga, kami menginformasikan bahwa terdapat tunggakan kewajiban (${breakdown.categoryLabel}) selama *${unpaidMonths} Bulan* (${monthListStr}) dengan rincian kewajiban:\n` +
      `• Kategori Kewajiban: ${breakdown.categoryLabel}\n` +
      `• Nominal Bulanan: Rp ${monthlyFee.toLocaleString('id-ID')} / bulan\n` +
      `• Batas Pembayaran (Jatuh Tempo): ${IURAN_DEADLINE_TEXT} setiap bulan\n` +
      `• Total Tunggakan: *Rp ${totalArrears.toLocaleString('id-ID')}*\n\n` +
      `Sesuai Tata Tertib Warga Perum GSS 2026, mohon kerjasamanya untuk segera melakukan pelunasan sebelum tanggal 14 pukul 23.59 WIB melalui transfer kas atau konfirmasi ke:\n` +
      `- Bendahara 1: Bpk. Ahmad (Rumah B 02)\n` +
      `- Bendahara 2: Bpk. Robi (Rumah C 15)\n` +
      `- Superadmin: Bpk. Beni (Rumah B 24)\n\n` +
      `Terima kasih atas perhatian dan kerjasamanya demi kelancaran operasional keamanan & kebersihan lingkungan kita bersama.`;

    const encodedUrl = `https://api.whatsapp.com/send?phone=${formattedPhone}&text=${encodeURIComponent(messageText)}`;

    const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 16);
    const updatedResident: Resident = {
      ...resident,
      lastWhatsAppWarningSent: nowStr
    };

    setResidents((prev) => prev.map((r) => (r.id === residentId ? updatedResident : r)));
    try {
      await setDoc(doc(db, 'warga', resident.id), updatedResident);
    } catch (err) {}

    const newLog: WhatsAppNotificationLog = {
      id: `walog-${Date.now()}`,
      residentName: resident.name,
      residentHouse: resident.houseNumber,
      phoneNumber: resident.phone || formattedPhone,
      message: messageText,
      unpaidMonthsCount: unpaidMonths,
      totalArrears: totalArrears,
      timestamp: nowStr,
      status: 'Terkirim'
    };

    const nextLogs = [newLog, ...whatsAppLogs];
    setWhatsAppLogs(nextLogs);
    localStorage.setItem('grisspo_wa_logs', JSON.stringify(nextLogs));
    try {
      await setDoc(doc(db, 'whatsapp_logs', newLog.id), newLog);
    } catch (err) {}

    return { success: true, url: encodedUrl, log: newLog };
  };

  const deleteWhatsAppLog = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak menghapus log WhatsApp!');
      return;
    }
    await markAsDeleted(id, 'whatsapp_logs');
    const updated = whatsAppLogs.filter((l) => l.id !== id);
    setWhatsAppLogs(updated);
    localStorage.setItem('grisspo_wa_logs', JSON.stringify(updated));
    try {
      await deleteDoc(doc(db, 'whatsapp_logs', id));
    } catch (err) {}
  };

  // Finance Transactions with Firestore sync & full cross-ledger consistency
  const addTransaction = async (
    trxData: Omit<Transaction, 'id' | 'encryptedHash' | 'timestamp' | 'isAnomaly'>,
    options?: { skipReceiptCreation?: boolean }
  ): Promise<Transaction> => {
    const effectiveTimestamp = trxData.date
      ? new Date(`${trxData.date}T12:00:00`).getTime()
      : Date.now();

    const numericAmount = Number(trxData.amount) || 0;
    const rawType = String(trxData.type || '').trim().toLowerCase();
    const cleanType = (rawType === 'pengeluaran' || rawType === 'expense' ? 'pengeluaran' : 'pemasukan') as
      | 'pemasukan'
      | 'pengeluaran';
    const normalizedCategory = normalizeTransactionCategory({ ...trxData, type: cleanType });

    const hash = await computeTransactionHash(
      cleanType,
      normalizedCategory,
      numericAmount,
      trxData.date,
      trxData.recordedBy,
      effectiveTimestamp
    );

    const anomalyCheck = detectFinancialAnomaly(trxData);
    const isAnomaly = anomalyCheck.isAnomaly;
    const anomalyReason = anomalyCheck.reason;

    if (isAnomaly && anomalyReason) {
      const emailLog = sendAnomalyEmailAlert(trxData, anomalyReason);
      setEmailAlerts((prev) => [emailLog, ...prev]);
    }

    const newTrx: Transaction = {
      ...trxData,
      type: cleanType,
      category: normalizedCategory,
      amount: numericAmount,
      id: `trx-${effectiveTimestamp}-${Math.random().toString(36).substring(2, 6)}`,
      encryptedHash: hash,
      isAnomaly,
      anomalyReason,
      timestamp: effectiveTimestamp
    };

    const nextTrx = [newTrx, ...transactionsRef.current];
    transactionsRef.current = nextTrx;
    setTransactions(nextTrx);
    localStorage.setItem('grisspo_transactions', JSON.stringify(nextTrx));
    await safeCloudWrite('keuangan_transaksi', newTrx.id, newTrx);

    // Auto-create matching payment receipt for kas masuk (EXCLUDE JIMPITAN)
    const catL = normalizedCategory.toLowerCase();
    const descL = (trxData.description || '').toLowerCase();
    const isJimpit =
      catL.includes('jimpit') ||
      descL.startsWith('pemasukan jimpitan') ||
      descL.startsWith('pelunasan kekurangan jimpitan');

    if (cleanType === 'pemasukan' && !options?.skipReceiptCreation && !isJimpit) {
      const dateStr = trxData.date || getLocalDateString(new Date(effectiveTimestamp));
      const pType = mapCategoryToPaymentType(normalizedCategory);

      const house = trxData.sourceHouse || '';
      const matchedRes = findResidentForPayment(residentsRef.current, {
        houseNumber: house,
        description: trxData.description
      });
      const resolvedHouse = matchedRes?.houseNumber || house || 'Paguyuban GSS';

      const rId = `receipt-${newTrx.id}`;
      const newR: PaymentReceipt = {
        id: rId,
        receiptNumber: `KWT-GSS-${dateStr.replace(/-/g, '')}-${newTrx.id.slice(-4).toUpperCase()}`,
        date: dateStr,
        residentId: matchedRes ? matchedRes.id : (house ? `w-${house.replace(/\s+/g, '').toLowerCase()}` : 'gss-paguyuban'),
        residentName: matchedRes ? matchedRes.name : (house ? `Warga ${house}` : trxData.recordedBy || 'Warga GSS'),
        residentHouse: resolvedHouse,
        residentPhone: matchedRes?.phone || '0812-3456-7800',
        paymentType: pType,
        paymentTypeName: normalizedCategory,
        amount: numericAmount,
        periodMonth: dateStr.slice(0, 7),
        paymentMethod: (trxData.description || '').toLowerCase().includes('transfer') ? 'transfer_bank' : 'tunai',
        notes: trxData.description,
        recordedBy: trxData.recordedBy || (currentUser ? `${currentUser.name} (${currentUser.houseNumber})` : 'Bendahara Kas'),
        recorderRole: trxData.userRole || currentUser?.role || 'bendahara1',
        transactionId: newTrx.id,
        createdAt: new Date(effectiveTimestamp).toISOString()
      };

      const nextReceipts = [newR, ...paymentReceiptsRef.current.filter((p) => p.id !== rId && p.transactionId !== newTrx.id)];
      paymentReceiptsRef.current = nextReceipts;
      setPaymentReceipts(nextReceipts);
      localStorage.setItem('grisspo_payment_receipts', JSON.stringify(nextReceipts));
      await safeCloudWrite('pembayaran_kwitansi', newR.id, newR);

      // Update resident payment status proportionally if iuran/arrears payment
      if (
        matchedRes &&
        isIuranPaymentRecord({
          type: cleanType,
          category: normalizedCategory,
          paymentType: pType,
          description: trxData.description
        })
      ) {
        const descLower = (trxData.description || '').toLowerCase();
        const fallbackFee =
          pType === 'iuran_bulanan_sampah'
            ? 50000
            : descLower.includes('parkir') || descLower.includes('carport')
            ? 30000
            : 25000;
        const { updatedResident, paidMonths } = applyIuranPaymentToResident(
          matchedRes,
          newTrx.id,
          numericAmount,
          fallbackFee
        );
        const finalRes: Resident = {
          ...updatedResident,
          points: (updatedResident.points || 0) + (paidMonths > 0 || numericAmount > 0 ? 10 : 0)
        };
        reconciledPaymentKeysRef.current.add(`${matchedRes.id}:${newTrx.id}`);
        const nextRes = residentsRef.current.map((r) => (r.id === matchedRes.id ? finalRes : r));
        residentsRef.current = nextRes;
        setResidents(nextRes);
        localStorage.setItem('grisspo_residents', JSON.stringify(nextRes));
        safeCloudWrite('warga', matchedRes.id, finalRes).catch(() => {});
      }
    } else if (
      cleanType === 'pemasukan' &&
      !options?.skipReceiptCreation &&
      isIndividualJimpitanPaymentRecord({
        type: cleanType,
        category: normalizedCategory,
        description: trxData.description
      }) &&
      numericAmount > 0
    ) {
      const matchedJimpitRes = findResidentForPayment(residentsRef.current, {
        houseNumber: trxData.sourceHouse,
        description: trxData.description
      });
      if (matchedJimpitRes) {
        const { updatedResident, changed } = applyJimpitanPaymentToResident(
          matchedJimpitRes,
          newTrx.id,
          numericAmount
        );
        if (changed) {
          const finalRes: Resident = {
            ...updatedResident,
            points: (updatedResident.points || 0) + 15
          };
          reconciledPaymentKeysRef.current.add(`${matchedJimpitRes.id}:${newTrx.id}`);
          const nextRes = residentsRef.current.map((r) => (r.id === matchedJimpitRes.id ? finalRes : r));
          residentsRef.current = nextRes;
          setResidents(nextRes);
          localStorage.setItem('grisspo_residents', JSON.stringify(nextRes));
          safeCloudWrite('warga', matchedJimpitRes.id, finalRes).catch(() => {});
        }

        const dateStr = trxData.date || getLocalDateString(new Date(effectiveTimestamp));
        const dObj = new Date(`${dateStr}T12:00:00`);
        const daysList: DayOfWeek[] = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
        const dayName: DayOfWeek = daysList[dObj.getDay()] || 'Senin';
        const jimpitReport: JimpitDailyReport = sanitizeForFirestore({
          id: `jimpit-pay-${newTrx.id}`,
          date: dateStr,
          day: dayName,
          collectedBy: trxData.recordedBy || (currentUser ? `${currentUser.name} (${currentUser.houseNumber})` : 'Bendahara Kas'),
          reportType: 'pelunasan',
          transactionId: newTrx.id,
          entries: [
            {
              houseNumber: matchedJimpitRes.houseNumber,
              residentName: matchedJimpitRes.name,
              nominal: numericAmount,
              paymentMethod: descL.includes('transfer') ? 'transfer' : 'cash',
              timestamp: new Date(effectiveTimestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + ' WIB',
              collectedBy: trxData.recordedBy
            }
          ],
          totalNominal: numericAmount,
          notes: trxData.description || `Pembayaran Jimpitan Bulanan ${matchedJimpitRes.name} (${matchedJimpitRes.houseNumber})`,
          createdAt: new Date(effectiveTimestamp).toISOString()
        });
        const nextJimpit = [jimpitReport, ...jimpitReportsRef.current];
        jimpitReportsRef.current = nextJimpit;
        setJimpitReports(nextJimpit);
        localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(nextJimpit));
        safeCloudWrite('jimpitan_records', jimpitReport.id, jimpitReport).catch(() => {});

        if (dateStr.slice(0, 7) < getCurrentWibMonthKey()) {
          await reconcileAndPersistJimpitanState(residentsRef.current, nextJimpit, transactionsRef.current, true);
        }
      }
    }

    if (trxData.sourceHouse) {
      if (normalizedCategory.toLowerCase().includes('sumbangan') && numericAmount >= 100000) {
        awardPointsToResident(trxData.sourceHouse, 50, `Partisipasi Sumbangan Warga Minimal Rp 100.000 (${trxData.sourceHouse})`);
      }
    }

    return newTrx;
  };

  const deleteTransaction = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak akses menghapus transaksi keuangan!');
      return;
    }
    await markAsDeleted(id, 'keuangan_transaksi');
    const updated = transactionsRef.current.filter((t) => t.id !== id);
    transactionsRef.current = updated;
    setTransactions(updated);
    localStorage.setItem('grisspo_transactions', JSON.stringify(updated));
    try {
      await deleteDoc(doc(db, 'keuangan_transaksi', id));
    } catch (err) {
      console.warn('Firestore delete transaction notice:', err);
    }

    // Delete ALL linked/duplicate receipts in pembayaran_kwitansi
    const linkedReceipts = paymentReceiptsRef.current.filter(
      (r) =>
        r.transactionId === id ||
        r.id === `receipt-${id}` ||
        id === `trx-sync-${r.id}`
    );
    if (linkedReceipts.length > 0) {
      const linkedReceiptIds = new Set(linkedReceipts.map((r) => r.id));
      for (const lr of linkedReceipts) {
        await markAsDeleted(lr.id, 'pembayaran_kwitansi');
        try {
          await deleteDoc(doc(db, 'pembayaran_kwitansi', lr.id));
        } catch (err) {}
      }
      const updatedReceipts = paymentReceiptsRef.current.filter((r) => !linkedReceiptIds.has(r.id));
      paymentReceiptsRef.current = updatedReceipts;
      setPaymentReceipts(updatedReceipts);
      localStorage.setItem('grisspo_payment_receipts', JSON.stringify(updatedReceipts));
    }

    // Also mark any linked jimpitan report if it was a linked jimpitan transaction
    const linkedJimpit = jimpitReportsRef.current.find(
      (j) => j.transactionId === id || `trx-${j.id}` === id
    );
    if (linkedJimpit) {
      await markAsDeleted(linkedJimpit.id, 'jimpitan_records');
      const updatedJimpit = jimpitReportsRef.current.filter((j) => j.id !== linkedJimpit.id);
      jimpitReportsRef.current = updatedJimpit;
      setJimpitReports(updatedJimpit);
      localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(updatedJimpit));
      try {
        await deleteDoc(doc(db, 'jimpitan_records', linkedJimpit.id));
      } catch {}
    }

    // Revert any iuran or individual jimpitan credits that were applied by this deleted transaction
    const residentsToRevertIuran = residentsRef.current.filter(
      (r) => r.appliedIuranCredits && r.appliedIuranCredits[id]
    );
    for (const r of residentsToRevertIuran) {
      const { updatedResident, changed } = revertIuranPaymentFromResident(r, id);
      if (changed) {
        await updateResident(updatedResident);
      }
    }

    const residentsToRevertJimpit = residentsRef.current.filter(
      (r) => r.appliedJimpitanCredits && r.appliedJimpitanCredits[id]
    );
    for (const r of residentsToRevertJimpit) {
      const { updatedResident, changed } = revertJimpitanPaymentFromResident(r, id);
      if (changed) {
        await updateResident(updatedResident);
      }
    }
  };

  const updateTransaction = async (trx: Transaction) => {
    const numericAmount = Number(trx.amount) || 0;
    const rawType = String(trx.type || '').trim().toLowerCase();
    const cleanType = (rawType === 'pengeluaran' || rawType === 'expense' ? 'pengeluaran' : 'pemasukan') as
      | 'pemasukan'
      | 'pengeluaran';
    const normalizedCategory = normalizeTransactionCategory({ ...trx, type: cleanType });
    const effectiveTimestamp = trx.date
      ? new Date(`${trx.date}T12:00:00`).getTime()
      : trx.timestamp || Date.now();

    const updatedHash = await computeTransactionHash(
      cleanType,
      normalizedCategory,
      numericAmount,
      trx.date,
      trx.recordedBy,
      effectiveTimestamp
    );
    const updated: Transaction = {
      ...trx,
      type: cleanType,
      category: normalizedCategory,
      amount: numericAmount,
      timestamp: effectiveTimestamp,
      encryptedHash: updatedHash
    };
    const existsInTrx = transactionsRef.current.some((t) => t.id === trx.id);
    const nextTrx = existsInTrx
      ? transactionsRef.current.map((t) => (t.id === trx.id ? updated : t))
      : [updated, ...transactionsRef.current];
    transactionsRef.current = nextTrx;
    setTransactions(nextTrx);
    localStorage.setItem('grisspo_transactions', JSON.stringify(nextTrx));
    await safeCloudWrite('keuangan_transaksi', trx.id, updated);

    // Sync update or removal back to all linked payment receipts
    const linkedReceipts = paymentReceiptsRef.current.filter(
      (r) => r.transactionId === trx.id || r.id === `receipt-${trx.id}` || trx.id === `trx-sync-${r.id}`
    );
    if (linkedReceipts.length > 0) {
      const isNowExpenseOrJimpit =
        cleanType === 'pengeluaran' || normalizedCategory === 'Pemasukan Jimpitan Bulanan';
      if (isNowExpenseOrJimpit) {
        const removeIds = new Set(linkedReceipts.map((r) => r.id));
        for (const lr of linkedReceipts) {
          await markAsDeleted(lr.id, 'pembayaran_kwitansi');
          try {
            await deleteDoc(doc(db, 'pembayaran_kwitansi', lr.id));
          } catch {}
        }
        const nextRec = paymentReceiptsRef.current.filter((r) => !removeIds.has(r.id));
        paymentReceiptsRef.current = nextRec;
        setPaymentReceipts(nextRec);
        localStorage.setItem('grisspo_payment_receipts', JSON.stringify(nextRec));
      } else {
        const updatesById = new Map<string, PaymentReceipt>();
        for (const lr of linkedReceipts) {
          const updatedReceipt: PaymentReceipt = {
            ...lr,
            amount: numericAmount,
            date: trx.date || lr.date,
            paymentType: mapCategoryToPaymentType(normalizedCategory),
            paymentTypeName: normalizedCategory,
            residentHouse: trx.sourceHouse || lr.residentHouse,
            notes: trx.description
          };
          updatesById.set(lr.id, updatedReceipt);
        }
        const nextRec = paymentReceiptsRef.current.map((r) => updatesById.get(r.id) || r);
        paymentReceiptsRef.current = nextRec;
        setPaymentReceipts(nextRec);
        localStorage.setItem('grisspo_payment_receipts', JSON.stringify(nextRec));
        for (const updatedReceipt of updatesById.values()) {
          await safeCloudWrite('pembayaran_kwitansi', updatedReceipt.id, updatedReceipt);
        }
      }
    }

    // Sync update back to linked jimpitan report if applicable
    const linkedJimpit = jimpitReportsRef.current.find(
      (j) => j.transactionId === trx.id || `trx-${j.id}` === trx.id
    );
    if (linkedJimpit) {
      const updatedJimpit: JimpitDailyReport = sanitizeForFirestore({
        ...linkedJimpit,
        totalNominal: numericAmount,
        date: trx.date || linkedJimpit.date,
        transactionId: trx.id
      });
      const nextJimpit = jimpitReportsRef.current.map((j) => (j.id === linkedJimpit.id ? updatedJimpit : j));
      jimpitReportsRef.current = nextJimpit;
      setJimpitReports(nextJimpit);
      localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(nextJimpit));
      await safeCloudWrite('jimpitan_records', linkedJimpit.id, updatedJimpit);
    }

    // Synchronize resident iuran arrears if this transaction is/was an iuran payment
    const matchedRes = findResidentForPayment(residentsRef.current, {
      houseNumber: trx.sourceHouse,
      description: trx.description
    });
    const isIuran = isIuranPaymentRecord({
      type: cleanType,
      category: normalizedCategory,
      description: trx.description
    });
    if (matchedRes && isIuran) {
      const { updatedResident, changed } = applyIuranPaymentToResident(
        matchedRes,
        trx.id,
        numericAmount,
        normalizedCategory.toLowerCase().includes('sampah') && normalizedCategory.toLowerCase().includes('bulanan')
          ? 50000
          : 25000
      );
      if (changed) {
        await updateResident(updatedResident);
      }
    } else {
      const creditedResidents = residentsRef.current.filter(
        (r) => r.appliedIuranCredits && r.appliedIuranCredits[trx.id]
      );
      for (const r of creditedResidents) {
        const { updatedResident, changed } = revertIuranPaymentFromResident(r, trx.id);
        if (changed) {
          await updateResident(updatedResident);
        }
      }
    }

    // Synchronize individual jimpitan payment credits if applicable
    const isIndividualJimpit = isIndividualJimpitanPaymentRecord({
      type: cleanType,
      category: normalizedCategory,
      description: trx.description
    });
    if (
      matchedRes &&
      isIndividualJimpit &&
      !(trx.id.startsWith('trx-jimpit-') && !trx.id.startsWith('trx-jimpit-pay-'))
    ) {
      const previouslyCreditedOthers = residentsRef.current.filter(
        (r) => r.id !== matchedRes.id && r.appliedJimpitanCredits && r.appliedJimpitanCredits[trx.id]
      );
      for (const other of previouslyCreditedOthers) {
        const rev = revertJimpitanPaymentFromResident(other, trx.id);
        if (rev.changed) await updateResident(rev.updatedResident);
      }
      const freshMatched = residentsRef.current.find((r) => r.id === matchedRes.id) || matchedRes;
      const { updatedResident, changed } = applyJimpitanPaymentToResident(freshMatched, trx.id, numericAmount);
      if (changed) {
        await updateResident(updatedResident);
      }
    } else {
      const jimpitCreditedResidents = residentsRef.current.filter(
        (r) => r.appliedJimpitanCredits && r.appliedJimpitanCredits[trx.id]
      );
      for (const r of jimpitCreditedResidents) {
        const { updatedResident, changed } = revertJimpitanPaymentFromResident(r, trx.id);
        if (changed) {
          await updateResident(updatedResident);
        }
      }
    }
  };

  // Forum actions with Firestore sync
  const createForumPost = async (
    title: string,
    content: string,
    category: ForumPost['category']
  ) => {
    if (!currentUser) {
      alert('Silakan login terlebih dahulu untuk membuat postingan diskusi!');
      return;
    }
    const newPost: ForumPost = {
      id: `post-${Date.now()}`,
      title,
      content,
      category,
      authorId: currentUser.id,
      authorName: currentUser.name,
      authorHouse: currentUser.houseNumber,
      authorRole: currentUser.role,
      createdAt: new Date().toISOString(),
      likes: [],
      comments: []
    };
    setForumPosts((prev) => [newPost, ...prev]);
    try {
      await setDoc(doc(db, 'forum_posts', newPost.id), newPost);
    } catch (err) {
      console.warn('Firestore create forum notice:', err);
    }
    awardPoints(currentUser.id, 5, 'Kontribusi topik diskusi warga di Forum GRISSPO');
  };

  const addForumComment = async (postId: string, content: string) => {
    if (!currentUser) {
      alert('Silakan login terlebih dahulu untuk berkomentar!');
      return;
    }
    const targetPost = forumPosts.find((p) => p.id === postId);
    if (!targetPost) return;

    const newComment = {
      id: `comm-${Date.now()}`,
      authorName: currentUser.name,
      authorHouse: currentUser.houseNumber,
      content,
      createdAt: new Date().toISOString()
    };

    const updatedPost = { ...targetPost, comments: [...targetPost.comments, newComment] };
    setForumPosts((prev) => prev.map((p) => (p.id === postId ? updatedPost : p)));
    try {
      await setDoc(doc(db, 'forum_posts', postId), updatedPost);
    } catch (err) {
      console.warn('Firestore comment notice:', err);
    }
    awardPoints(currentUser.id, 2, 'Komentar di Forum Paguyuban');
  };

  const togglePostLike = async (postId: string) => {
    if (!currentUser) return;
    const targetPost = forumPosts.find((p) => p.id === postId);
    if (!targetPost) return;

    const hasLiked = targetPost.likes.includes(currentUser.id);
    const newLikes = hasLiked
      ? targetPost.likes.filter((uid) => uid !== currentUser.id)
      : [...targetPost.likes, currentUser.id];

    const updatedPost = { ...targetPost, likes: newLikes };
    setForumPosts((prev) => prev.map((p) => (p.id === postId ? updatedPost : p)));
    try {
      await setDoc(doc(db, 'forum_posts', postId), updatedPost);
    } catch (err) {
      console.warn('Firestore like notice:', err);
    }
  };

  const deleteForumPost = async (postId: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak moderasi menghapus topik diskusi!');
      return;
    }
    await markAsDeleted(postId, 'forum_posts');
    const updated = forumPosts.filter((p) => p.id !== postId);
    setForumPosts(updated);
    localStorage.setItem('grisspo_forum_posts', JSON.stringify(updated));
    try {
      await deleteDoc(doc(db, 'forum_posts', postId));
    } catch (err) {
      console.warn('Firestore delete forum notice:', err);
    }
  };

  const deleteForumComment = async (postId: string, commentId: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak menghapus komentar!');
      return;
    }
    const targetPost = forumPosts.find((p) => p.id === postId);
    if (!targetPost) return;

    const updatedComments = targetPost.comments.filter((c) => c.id !== commentId);
    const updatedPost = { ...targetPost, comments: updatedComments };

    setForumPosts((prev) => prev.map((p) => (p.id === postId ? updatedPost : p)));
    try {
      await setDoc(doc(db, 'forum_posts', postId), updatedPost);
    } catch (err) {
      console.warn('Firestore delete comment notice:', err);
    }
  };

  const togglePinPost = async (postId: string) => {
    const target = forumPosts.find((p) => p.id === postId);
    if (!target) return;
    const updated = { ...target, isPinned: !target.isPinned };
    setForumPosts((prev) => prev.map((p) => (p.id === postId ? updated : p)));
    try {
      await setDoc(doc(db, 'forum_posts', postId), updated);
    } catch (err) {
      console.warn('Firestore pin forum notice:', err);
    }
  };

  // Loyalty rewards actions (strictly targeted to the specified resident & synced real-time to Firebase)
  const awardPoints = (userId: string, points: number, reason: string) => {
    const cleanTargetKey = normalizeHouseKey(userId);
    const targetRes = residentsRef.current.find(
      (r) =>
        r.id === userId ||
        (cleanTargetKey && normalizeHouseKey(r.houseNumber) === cleanTargetKey) ||
        r.name.trim().toLowerCase() === userId.trim().toLowerCase()
    );

    if (targetRes) {
      const nextPoints = Math.max(0, (targetRes.points || 0) + points);
      const updatedTarget: Resident = { ...targetRes, points: nextPoints };
      const nextList = residentsRef.current.map((r) => (r.id === targetRes.id ? updatedTarget : r));
      residentsRef.current = nextList;
      setResidents(nextList);
      localStorage.setItem('grisspo_residents', JSON.stringify(nextList));
      syncCurrentUserFromResidents(nextList);
      safeCloudWrite('warga', targetRes.id, updatedTarget).catch(() => {});
    }

    const log: PointLog = {
      id: `pl-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      userId: targetRes?.id || userId,
      houseNumber: targetRes?.houseNumber || '',
      userName: targetRes?.name || 'Warga GSS',
      pointsChange: points,
      reason,
      timestamp: new Date().toISOString().slice(0, 16).replace('T', ' ')
    };
    const nextLogs = [log, ...pointLogsRef.current];
    pointLogsRef.current = nextLogs;
    setPointLogs(nextLogs);
    localStorage.setItem('grisspo_point_logs', JSON.stringify(nextLogs));
    safeCloudWrite('point_logs', log.id, log).catch(() => {});
  };

  const redeemReward = (rewardId: string): { success: boolean; message: string } => {
    const reward = rewardsRef.current.find((r) => r.id === rewardId);
    if (!reward) return { success: false, message: 'Hadiah tidak ditemukan' };
    const active = currentUserRef.current;
    if (!active) {
      return { success: false, message: 'Silakan login terlebih dahulu untuk menukarkan poin!' };
    }
    const targetRes = residentsRef.current.find(
      (r) => r.id === active.id || normalizeHouseKey(r.houseNumber) === normalizeHouseKey(active.houseNumber)
    );
    const availablePoints = targetRes ? (targetRes.points || 0) : (active.points || 0);
    if (availablePoints < reward.pointsCost) {
      return {
        success: false,
        message: `Poin tidak mencukupi! Anda memiliki ${availablePoints} poin, dibutuhkan ${reward.pointsCost} poin.`
      };
    }
    if (reward.stock <= 0) {
      return { success: false, message: 'Stok benefit ini sedang habis.' };
    }

    const remaining = availablePoints - reward.pointsCost;
    const updatedResList = residentsRef.current.map((r) => {
      if (targetRes ? r.id === targetRes.id : r.id === active.id) {
        const updated = { ...r, points: remaining };
        safeCloudWrite('warga', r.id, updated).catch(() => {});
        return updated;
      }
      return r;
    });
    residentsRef.current = updatedResList;
    setResidents(updatedResList);
    localStorage.setItem('grisspo_residents', JSON.stringify(updatedResList));
    syncCurrentUserFromResidents(updatedResList);

    const updatedReward: LoyaltyReward = { ...reward, stock: reward.stock - 1 };
    const nextRewards = rewardsRef.current.map((r) => (r.id === rewardId ? updatedReward : r));
    rewardsRef.current = nextRewards;
    setRewards(nextRewards);
    localStorage.setItem('grisspo_rewards', JSON.stringify(nextRewards));
    safeCloudWrite('katalog_benefit', updatedReward.id, updatedReward).catch(() => {});

    const log: PointLog = {
      id: `pl-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      userId: targetRes?.id || active.id,
      houseNumber: targetRes?.houseNumber || active.houseNumber,
      userName: targetRes?.name || active.name,
      pointsChange: -reward.pointsCost,
      reason: `Penukaran benefit: ${reward.title}`,
      timestamp: new Date().toISOString().slice(0, 16).replace('T', ' ')
    };
    const nextLogs = [log, ...pointLogsRef.current];
    pointLogsRef.current = nextLogs;
    setPointLogs(nextLogs);
    localStorage.setItem('grisspo_point_logs', JSON.stringify(nextLogs));
    safeCloudWrite('point_logs', log.id, log).catch(() => {});

    return {
      success: true,
      message: `Selamat! Penukaran "${reward.title}" berhasil. Hubungi Pengurus Paguyuban untuk klaim benefit.`
    };
  };

  const deletePointLog = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak menghapus log poin warga!');
      return;
    }
    await markAsDeleted(id, 'point_logs');
    const filtered = pointLogsRef.current.filter((p) => p.id !== id);
    pointLogsRef.current = filtered;
    setPointLogs(filtered);
    localStorage.setItem('grisspo_point_logs', JSON.stringify(filtered));
    try {
      await deleteDoc(doc(db, 'point_logs', id));
    } catch (err) {
      console.warn('Firestore delete point_log notice:', err);
    }
  };

  const clearEmailAlerts = () => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak membersihkan log anomali!');
      return;
    }
    setEmailAlerts([]);
  };

  // Announcements with Firestore sync
  const addAnnouncement = async (
    title: string,
    message: string,
    category: Announcement['category'],
    isImportant: boolean = false
  ) => {
    const newAnn: Announcement = {
      id: `ann-${Date.now()}`,
      title,
      message,
      category,
      date: 'Hari ini',
      isImportant
    };
    setAnnouncements((prev) => [newAnn, ...prev]);
    try {
      await setDoc(doc(db, 'pengumuman', newAnn.id), newAnn);
    } catch (err) {
      console.warn('Firestore announcement notice:', err);
    }
  };

  const deleteAnnouncement = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak menghapus pengumuman!');
      return;
    }
    await markAsDeleted(id, 'pengumuman');
    const filtered = announcements.filter((a) => a.id !== id);
    setAnnouncements(filtered);
    localStorage.setItem('grisspo_announcements', JSON.stringify(filtered));
    try {
      await deleteDoc(doc(db, 'pengumuman', id));
    } catch (err) {
      console.warn('Firestore delete announcement notice:', err);
    }
  };

  // Fasum Bookings & Automated Payment Integration
  const addFasumBooking = async (
    bookingData: Omit<FasumBooking, 'id' | 'createdAt' | 'e2eHash'>
  ): Promise<FasumBooking> => {
    const id = `fsm-${Date.now()}`;
    const createdAt = new Date().toISOString();
    const actorName = currentUser ? currentUser.name : 'Warga GSS';
    const actorRole = currentUser ? currentUser.role : 'warga';
    const hash = await computeTransactionHash(
      'pemasukan',
      'Sewa Fasum (Rp 30.000/bln)',
      bookingData.rentalFee,
      bookingData.date,
      actorName,
      Date.now()
    );

    const newBooking: FasumBooking = {
      ...bookingData,
      id,
      createdAt,
      e2eHash: hash
    };

    // If marked as lunas immediately (e.g. simulated QRIS or created by Bendahara)
    if (newBooking.paymentStatus === 'lunas') {
      const nowStr = new Date().toISOString().replace('T', ' ').substring(0, 16);
      newBooking.paymentDate = nowStr;
      newBooking.status = 'disetujui';
      newBooking.approvedBy = actorName;
      newBooking.approvedAt = nowStr;

      // Automatically post income to Paguyuban Book of Accounts
      const trx = await addTransaction({
        type: 'pemasukan',
        category: 'Sewa Fasum (Rp 30.000/bln)',
        amount: newBooking.rentalFee,
        date: newBooking.date,
        description: `Sewa Fasum: ${newBooking.facilityName} - ${newBooking.residentName} (${newBooking.residentHouse}) - Acara: ${newBooking.purpose}`,
        recordedBy: actorName,
        userRole: actorRole,
        sourceHouse: newBooking.residentHouse
      });
      newBooking.transactionId = trx.id;

      // Award +25 GRISS-Poin to the resident
      awardPoints(newBooking.residentId, 25, `Sewa Fasum: ${newBooking.facilityName}`);

      // Push announcement
      addAnnouncement(
        `Sewa Fasum Disetujui & Masuk Kas: ${newBooking.facilityName}`,
        `Warga ${newBooking.residentName} (${newBooking.residentHouse}) telah memesan ${newBooking.facilityName} untuk tanggal ${newBooking.date}. Biaya sewa Rp ${newBooking.rentalFee.toLocaleString('id-ID')} telah tercatat otomatis di Buku Kas Paguyuban.`,
        'Kegiatan'
      );
    } else {
      addAnnouncement(
        `Pemesanan Fasum Baru: ${newBooking.facilityName}`,
        `Warga ${newBooking.residentName} (${newBooking.residentHouse}) mengajukan pemesanan ${newBooking.facilityName} tanggal ${newBooking.date}. Menunggu konfirmasi pembayaran.`,
        'Umum'
      );
    }

    const nextBookings = [newBooking, ...fasumBookingsRef.current];
    fasumBookingsRef.current = nextBookings;
    setFasumBookings(nextBookings);
    localStorage.setItem('grisspo_fasum_bookings', JSON.stringify(nextBookings));
    await safeCloudWrite('fasum_bookings', newBooking.id, newBooking);

    return newBooking;
  };

  const confirmFasumPayment = async (bookingId: string, approvedBy?: string) => {
    const booking = fasumBookingsRef.current.find((b) => b.id === bookingId);
    if (!booking) return;

    // Idempotency guard: prevent double transaction if already lunas with an existing kas transaction
    if (
      booking.paymentStatus === 'lunas' &&
      booking.transactionId &&
      transactionsRef.current.some((t) => t.id === booking.transactionId)
    ) {
      return;
    }

    const paymentDate = new Date().toISOString().replace('T', ' ').substring(0, 16);
    const verifier = approvedBy || (currentUser ? currentUser.name : 'Pengurus Paguyuban');
    const verifierRole = currentUser ? currentUser.role : 'bendahara1';

    // Automatically record income in Keuangan Kas!
    const trx = await addTransaction({
      type: 'pemasukan',
      category: 'Sewa Fasum (Rp 30.000/bln)',
      amount: Number(booking.rentalFee) || 0,
      date: booking.date,
      description: `Sewa Fasum: ${booking.facilityName} - ${booking.residentName} (${booking.residentHouse}) - Acara: ${booking.purpose}`,
      recordedBy: verifier,
      userRole: verifierRole,
      sourceHouse: booking.residentHouse
    });

    const updatedBooking: FasumBooking = {
      ...booking,
      paymentStatus: 'lunas',
      status: 'disetujui',
      paymentDate,
      approvedBy: verifier,
      approvedAt: paymentDate,
      transactionId: trx.id
    };

    const nextBookings = fasumBookingsRef.current.map((b) => (b.id === bookingId ? updatedBooking : b));
    fasumBookingsRef.current = nextBookings;
    setFasumBookings(nextBookings);
    localStorage.setItem('grisspo_fasum_bookings', JSON.stringify(nextBookings));

    // Award +25 points
    awardPoints(booking.residentId, 25, `Sewa Fasum: ${booking.facilityName}`);

    // Announcement
    addAnnouncement(
      `Pembayaran Sewa Fasum Terverifikasi & Masuk Kas`,
      `Sewa ${booking.facilityName} oleh ${booking.residentName} (${booking.residentHouse}) tanggal ${booking.date} telah diverifikasi oleh ${verifier}. Dana Rp ${booking.rentalFee.toLocaleString('id-ID')} masuk kas paguyuban.`,
      'Keuangan'
    );

    await safeCloudWrite('fasum_bookings', bookingId, updatedBooking);
  };

  const updateFasumBookingStatus = async (
    bookingId: string,
    status: FasumBooking['status'],
    notes?: string
  ) => {
    const updated = fasumBookingsRef.current.map((b) => {
      if (b.id === bookingId) {
        return {
          ...b,
          status,
          notes: notes !== undefined ? notes : b.notes
        };
      }
      return b;
    });
    fasumBookingsRef.current = updated;
    setFasumBookings(updated);
    localStorage.setItem('grisspo_fasum_bookings', JSON.stringify(updated));
    const target = updated.find((b) => b.id === bookingId);
    if (target) {
      await safeCloudWrite('fasum_bookings', bookingId, target);
    }
  };

  const deleteFasumBooking = async (bookingId: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Hanya Superadmin (Bpk. Beni B24) yang memiliki hak menghapus data pemesanan fasum.');
      return;
    }
    const targetBooking = fasumBookingsRef.current.find((b) => b.id === bookingId);
    if (targetBooking?.transactionId) {
      await deleteTransaction(targetBooking.transactionId);
    }
    await markAsDeleted(bookingId, 'fasum_bookings');
    const filtered = fasumBookingsRef.current.filter((b) => b.id !== bookingId);
    fasumBookingsRef.current = filtered;
    setFasumBookings(filtered);
    localStorage.setItem('grisspo_fasum_bookings', JSON.stringify(filtered));
    try {
      await deleteDoc(doc(db, 'fasum_bookings', bookingId));
    } catch (err) {
      console.warn('Firestore delete fasum error:', err);
    }
  };

  // --- FASUM FACILITIES CRUD (Superadmin) ---
  const addFasumFacility = async (facility: FasumFacilityConfig) => {
    const next = [...fasumFacilitiesList.filter((f) => f.id !== facility.id), facility];
    setFasumFacilitiesList(next);
    localStorage.setItem('grisspo_fasum_facilities', JSON.stringify(next));
    try {
      await setDoc(doc(db, 'fasum_facilities', facility.id), facility);
    } catch (err) {
      console.warn('Firestore addFasumFacility error:', err);
    }
  };

  const updateFasumFacility = async (facility: FasumFacilityConfig) => {
    const next = fasumFacilitiesList.map((f) => (f.id === facility.id ? facility : f));
    setFasumFacilitiesList(next);
    localStorage.setItem('grisspo_fasum_facilities', JSON.stringify(next));
    try {
      await setDoc(doc(db, 'fasum_facilities', facility.id), facility);
    } catch (err) {
      console.warn('Firestore updateFasumFacility error:', err);
    }
  };

  const deleteFasumFacility = async (facilityId: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang berhak menghapus jenis fasilitas.');
      return;
    }
    const next = fasumFacilitiesList.filter((f) => f.id !== facilityId);
    setFasumFacilitiesList(next);
    localStorage.setItem('grisspo_fasum_facilities', JSON.stringify(next));
    try {
      await deleteDoc(doc(db, 'fasum_facilities', facilityId));
    } catch (err) {
      console.warn('Firestore deleteFasumFacility error:', err);
    }
  };

  // --- LOKET PEMBAYARAN KAS & KWITANSI RESMI ---
  const recordCashierPayment = async (data: {
    residentId: string;
    residentName: string;
    residentHouse: string;
    residentPhone?: string;
    paymentType: PaymentReceiptType;
    paymentTypeName: string;
    amount: number;
    periodMonth?: string;
    paymentMethod: PaymentMethodType;
    date?: string;
    notes?: string;
  }): Promise<PaymentReceipt> => {
    const dateStr = data.date || getLocalDateString();
    const receiptNum = `KWT-GSS-${dateStr.replace(/-/g, '')}-${String(Math.floor(1000 + Math.random() * 9000))}`;
    const receiptId = `receipt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    // 1. Add corresponding cash transaction to Paguyuban Book
    const cat = mapPaymentTypeToCategory(data.paymentType, data.paymentTypeName);

    const methodLabel = data.paymentMethod === 'transfer_bank_bri' || data.paymentMethod === 'transfer_bank'
      ? 'Transfer Bank BRI (155801007310503 a/n Benisius Rahmat Basuki)'
      : 'Tunai ke Bendahara';

    const desc = `${data.paymentTypeName} - ${data.residentName} (${data.residentHouse}) [No. Kwitansi: ${receiptNum}] via ${methodLabel}${data.periodMonth ? ` - Periode: ${data.periodMonth}` : ''}${data.notes ? ` (${data.notes})` : ''}`;

    const numAmount = Number(data.amount) || 0;

    const createdTrx = await addTransaction(
      {
        type: 'pemasukan',
        category: cat,
        amount: numAmount,
        date: dateStr,
        description: desc,
        recordedBy: currentUser ? `${currentUser.name} (${currentUser.role})` : 'Bendahara Kas',
        userRole: currentUser?.role || 'bendahara1',
        sourceHouse: data.residentHouse
      },
      { skipReceiptCreation: true }
    );

    // 2. If iuran/arrears payment, update resident arrears proportionally
    const res = findResidentForPayment(residentsRef.current, {
      residentId: data.residentId,
      houseNumber: data.residentHouse,
      description: data.notes
    });
    if (res) {
      if (
        isIuranPaymentRecord({
          type: 'pemasukan',
          paymentType: data.paymentType,
          paymentTypeName: data.paymentTypeName,
          notes: data.notes
        })
      ) {
        const notesLower = `${data.paymentTypeName || ''} ${data.notes || ''}`.toLowerCase();
        const fallbackFee =
          data.paymentType === 'iuran_bulanan_sampah'
            ? 50000
            : notesLower.includes('parkir') || notesLower.includes('carport')
            ? 30000
            : 25000;
        const { updatedResident } = applyIuranPaymentToResident(res, createdTrx.id, numAmount, fallbackFee);
        reconciledPaymentKeysRef.current.add(`${res.id}:${createdTrx.id}`);
        await updateResident({
          ...updatedResident,
          points: (updatedResident.points || 0) + 10
        });
      } else if (data.paymentType === 'sumbangan_sukarela') {
        const bonusPts = numAmount >= 100000 ? 50 : 20;
        await updateResident({
          ...res,
          points: (res.points || 0) + bonusPts
        });
      }
    }

    const newReceipt: PaymentReceipt = {
      id: receiptId,
      receiptNumber: receiptNum,
      date: dateStr,
      residentId: data.residentId,
      residentName: data.residentName,
      residentHouse: data.residentHouse,
      residentPhone: data.residentPhone,
      paymentType: data.paymentType,
      paymentTypeName: data.paymentTypeName,
      amount: numAmount,
      periodMonth: data.periodMonth,
      paymentMethod: data.paymentMethod,
      notes: data.notes,
      recordedBy: currentUser ? `${currentUser.name} (${currentUser.houseNumber})` : 'Bendahara GSS',
      recorderRole: currentUser?.role || 'bendahara1',
      transactionId: createdTrx.id,
      createdAt: new Date(`${dateStr}T12:00:00`).toISOString()
    };

    const nextReceipts = [newReceipt, ...paymentReceiptsRef.current].sort((a, b) => {
      const dateA = a.date || a.createdAt?.slice(0, 10) || '';
      const dateB = b.date || b.createdAt?.slice(0, 10) || '';
      if (dateB !== dateA) return dateB.localeCompare(dateA);
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    paymentReceiptsRef.current = nextReceipts;
    setPaymentReceipts(nextReceipts);
    localStorage.setItem('grisspo_payment_receipts', JSON.stringify(nextReceipts));

    await safeCloudWrite('pembayaran_kwitansi', receiptId, newReceipt);

    return newReceipt;
  };

  const updatePaymentReceipt = async (receipt: PaymentReceipt) => {
    if (!['superadmin', 'bendahara1', 'bendahara2'].includes(currentUser?.role || '')) {
      alert('Akses Ditolak: Hanya Bendahara dan Admin yang memiliki hak akses mengedit data pembayaran!');
      return;
    }

    const cat = mapPaymentTypeToCategory(receipt.paymentType, receipt.paymentTypeName);
    const methodLabel =
      receipt.paymentMethod === 'transfer_bank_bri' || receipt.paymentMethod === 'transfer_bank'
        ? 'Transfer Bank BRI (155801007310503 a/n Benisius Rahmat Basuki)'
        : 'Tunai ke Bendahara';
    const desc = `${receipt.paymentTypeName} - ${receipt.residentName} (${receipt.residentHouse}) [No. Kwitansi: ${receipt.receiptNumber}] via ${methodLabel}${
      receipt.periodMonth ? ` - Periode: ${receipt.periodMonth}` : ''
    }${receipt.notes ? ` (${receipt.notes})` : ''}`;

    const numericAmount = Number(receipt.amount) || 0;
    const dateStr = receipt.date || getLocalDateString(new Date(receipt.createdAt || Date.now()));
    const targetTrxId = receipt.transactionId || `trx-sync-${receipt.id}`;
    const finalReceipt: PaymentReceipt = {
      ...receipt,
      amount: numericAmount,
      date: dateStr,
      transactionId: targetTrxId
    };

    const next = paymentReceiptsRef.current.map((p) => (p.id === finalReceipt.id ? finalReceipt : p));
    paymentReceiptsRef.current = next;
    setPaymentReceipts(next);
    localStorage.setItem('grisspo_payment_receipts', JSON.stringify(next));
    await safeCloudWrite('pembayaran_kwitansi', finalReceipt.id, finalReceipt);

    // Sinkronkan transaksi kas terkait di pembukuan keuangan paguyuban
    const relatedTrx = transactionsRef.current.find(
      (t) =>
        t.id === receipt.transactionId ||
        t.id === targetTrxId ||
        `receipt-${t.id}` === receipt.id
    );
    if (relatedTrx) {
      await updateTransaction({
        ...relatedTrx,
        amount: numericAmount,
        category: cat,
        date: dateStr,
        sourceHouse: finalReceipt.residentHouse || relatedTrx.sourceHouse,
        description: desc
      });
    } else {
      const effectiveTimestamp = new Date(`${dateStr}T12:00:00`).getTime();
      const recordedBy = finalReceipt.recordedBy || 'Bendahara Kas';
      const hash = await computeTransactionHash(
        'pemasukan',
        cat,
        numericAmount,
        dateStr,
        recordedBy,
        effectiveTimestamp
      );
      const newLinkedTrx: Transaction = {
        id: targetTrxId,
        type: 'pemasukan',
        category: cat,
        amount: numericAmount,
        date: dateStr,
        description: desc,
        recordedBy,
        userRole: finalReceipt.recorderRole || 'bendahara1',
        sourceHouse: finalReceipt.residentHouse,
        encryptedHash: hash,
        isAnomaly: false,
        timestamp: effectiveTimestamp
      };
      const nextTrx = [newLinkedTrx, ...transactionsRef.current];
      transactionsRef.current = nextTrx;
      setTransactions(nextTrx);
      localStorage.setItem('grisspo_transactions', JSON.stringify(nextTrx));
      await safeCloudWrite('keuangan_transaksi', newLinkedTrx.id, newLinkedTrx);

      const matchedRes = findResidentForPayment(residentsRef.current, {
        residentId: finalReceipt.residentId,
        houseNumber: finalReceipt.residentHouse,
        description: desc
      });
      if (
        matchedRes &&
        isIuranPaymentRecord({
          type: 'pemasukan',
          paymentType: finalReceipt.paymentType,
          paymentTypeName: finalReceipt.paymentTypeName,
          notes: finalReceipt.notes
        })
      ) {
        const { updatedResident, changed } = applyIuranPaymentToResident(
          matchedRes,
          targetTrxId,
          numericAmount,
          finalReceipt.paymentType === 'iuran_bulanan_sampah' ? 50000 : 25000
        );
        if (changed) {
          await updateResident(updatedResident);
        }
      }
    }
  };

  const deletePaymentReceipt = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak akses menghapus data pembayaran!');
      return;
    }
    const toDelete = paymentReceiptsRef.current.find((p) => p.id === id);
    const linkedTrxId =
      toDelete?.transactionId ||
      (id.startsWith('receipt-') ? id.replace(/^receipt-/, '') : `trx-sync-${id}`);

    // Find ALL sibling/duplicate receipts linked to the same transaction
    const siblingReceipts = paymentReceiptsRef.current.filter(
      (p) =>
        p.id === id ||
        (linkedTrxId && (p.transactionId === linkedTrxId || p.id === `receipt-${linkedTrxId}`))
    );
    const removeReceiptIds = new Set(siblingReceipts.map((p) => p.id));
    removeReceiptIds.add(id);

    for (const rid of removeReceiptIds) {
      await markAsDeleted(rid, 'pembayaran_kwitansi');
      try {
        await deleteDoc(doc(db, 'pembayaran_kwitansi', rid));
      } catch (err) {
        console.warn('Firestore deletePaymentReceipt error:', err);
      }
    }

    const next = paymentReceiptsRef.current.filter((p) => !removeReceiptIds.has(p.id));
    paymentReceiptsRef.current = next;
    setPaymentReceipts(next);
    localStorage.setItem('grisspo_payment_receipts', JSON.stringify(next));

    // Hapus transaksi kas terkait di pembukuan keuangan paguyuban
    if (linkedTrxId) {
      await markAsDeleted(linkedTrxId, 'keuangan_transaksi');
      const updatedTrx = transactionsRef.current.filter((t) => t.id !== linkedTrxId);
      transactionsRef.current = updatedTrx;
      setTransactions(updatedTrx);
      localStorage.setItem('grisspo_transactions', JSON.stringify(updatedTrx));
      try {
        await deleteDoc(doc(db, 'keuangan_transaksi', linkedTrxId));
      } catch (err) {
        console.warn('Delete linked transaction error:', err);
      }

      const residentsToRevert = residentsRef.current.filter(
        (r) =>
          r.appliedIuranCredits &&
          (r.appliedIuranCredits[linkedTrxId] || r.appliedIuranCredits[id])
      );
      for (const r of residentsToRevert) {
        let cur = r;
        let dirty = false;
        const r1 = revertIuranPaymentFromResident(cur, linkedTrxId);
        if (r1.changed) {
          cur = r1.updatedResident;
          dirty = true;
        }
        const r2 = revertIuranPaymentFromResident(cur, id);
        if (r2.changed) {
          cur = r2.updatedResident;
          dirty = true;
        }
        if (dirty) {
          await updateResident(cur);
        }
      }
    }
  };

  const sendReceiptNotificationEmail = async (receiptId: string): Promise<{ success: boolean; message: string }> => {
    const receipt = paymentReceipts.find((p) => p.id === receiptId);
    if (!receipt) return { success: false, message: 'Kwitansi tidak ditemukan' };

    const updated: PaymentReceipt = {
      ...receipt,
      emailSentAt: new Date().toISOString()
    };
    await updatePaymentReceipt(updated);

    return {
      success: true,
      message: `Notifikasi Kwitansi Resmi #${receipt.receiptNumber} berhasil disiapkan & terkirim via server email grises.jogja@gmail.com ke Bpk/Ibu ${receipt.residentName} (${receipt.residentHouse}).`
    };
  };

  // Absensi methods (Ronda, Kerjabakti, Rapat Bulanan)
  const submitAttendanceSession = async (
    sessionData: Omit<AttendanceSession, 'id' | 'createdAt'>
  ): Promise<void> => {
    const isAdminRole = Boolean(
      currentUser && ['superadmin', 'ketua', 'wakil_ketua', 'sekretaris', 'bendahara1', 'bendahara2', 'admin_inventaris'].includes(currentUser.role)
    );

    // Khusus absensi ronda: hanya petugas ronda di hari tersebut, petugas ronda terjadwal, dan admin/pengurus yang berwenang
    if (sessionData.type === 'ronda') {
      const targetDay = sessionData.day || 'Senin';
      const group = rondaSchedule.find((g) => g.day === targetDay);
      const isDutyToday = isUserScheduledInRondaMembers(currentUser, group?.members, residentsRef.current);
      const isAnyOfficer = isUserAnyRondaOfficer(currentUser, rondaSchedule, residentsRef.current);

      if (!isAdminRole && !isDutyToday && !isAnyOfficer) {
        throw new Error(
          'Akses Dibatasi: Khusus hanya petugas ronda pada hari tersebut dan admin/pengurus yang berhak melakukan absensi ronda.'
        );
      }
    }

    // Absen ronda malam/jimpit hanya bisa dilakukan 1x per hari
    const existingRonda = sessionData.type === 'ronda'
      ? attendanceSessionsRef.current.find((s) => s.type === 'ronda' && s.date === sessionData.date)
      : undefined;

    if (existingRonda) {
      throw new Error('Absen ronda malam / jimpit untuk tanggal tersebut sudah tercatat. Absen ronda/jimpit hanya bisa dilakukan 1x per hari. Edit kehadiran absensi hanya bisa dilakukan oleh Superadmin.');
    }

    const id = `att-${Date.now()}`;
    const createdAt = new Date().toISOString();
    const newSession: AttendanceSession = sanitizeForFirestore({
      ...sessionData,
      id,
      createdAt,
      pointsAwarded: true
    });

    // Rincian GRISS-POIN Baru:
    // - Hadir ronda / jimpit: 25 poin
    // - Hadir kerja bakti: 40 poin
    // - Hadir rapat bulanan: 25 poin
    let pointsToAdd = 0;
    let activityLabel = '';
    if (sessionData.type === 'ronda') {
      pointsToAdd = 25;
      activityLabel = 'Hadir Ronda & Jimpitan Malam';
    } else if (sessionData.type === 'kerjabakti') {
      pointsToAdd = 40;
      activityLabel = 'Hadir Kerja Bakti Lingkungan Warga';
    } else if (sessionData.type === 'rapat') {
      pointsToAdd = 25;
      activityLabel = 'Hadir Rapat Rutin Bulanan Paguyuban';
    }

    const presentAttendees = newSession.attendees.filter((a) => a.isPresent);
    const updatedResidentsList = [...residentsRef.current];
    const modifiedResidents: Resident[] = [];
    const newPointLogs: PointLog[] = [];

    for (const attendee of presentAttendees) {
      const targetRes =
        updatedResidentsList.find(
          (r) =>
            r.id === attendee.residentId ||
            r.houseNumber.trim().toLowerCase() === attendee.residentHouse.trim().toLowerCase()
        ) || findResidentByMemberName(attendee.residentName, updatedResidentsList);

      if (targetRes) {
        const nextPoints = (targetRes.points || 0) + pointsToAdd;
        const updatedRes = { ...targetRes, points: nextPoints };
        const idx = updatedResidentsList.findIndex((r) => r.id === targetRes.id);
        if (idx !== -1) updatedResidentsList[idx] = updatedRes;
        modifiedResidents.push(updatedRes);

        if (currentUser && (currentUser.id === targetRes.id || currentUser.houseNumber === targetRes.houseNumber)) {
          setCurrentUser((prev) => (prev ? { ...prev, points: nextPoints } : null));
        }

        const log: PointLog = {
          id: `pl-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          userId: targetRes.id,
          houseNumber: targetRes.houseNumber,
          userName: targetRes.name,
          pointsChange: pointsToAdd,
          reason: `${activityLabel} (${sessionData.date})`,
          timestamp: new Date().toISOString().slice(0, 16).replace('T', ' ')
        };
        newPointLogs.push(log);
      }
    }

    residentsRef.current = updatedResidentsList;
    setResidents(updatedResidentsList);
    localStorage.setItem('grisspo_residents', JSON.stringify(updatedResidentsList));
    for (const modRes of modifiedResidents) {
      safeCloudWrite('warga', modRes.id, modRes).catch(() => {});
    }

    if (newPointLogs.length > 0) {
      setPointLogs((prev) => [...newPointLogs, ...prev]);
      for (const log of newPointLogs) {
        safeCloudWrite('point_logs', log.id, log).catch(() => {});
      }
    }

    const nextSessions = [newSession, ...attendanceSessionsRef.current];
    attendanceSessionsRef.current = nextSessions;
    setAttendanceSessions(nextSessions);
    localStorage.setItem('grisspo_attendance_sessions', JSON.stringify(nextSessions));

    await safeCloudWrite('absensi_records', newSession.id, newSession);

    await addAnnouncement(
      `Absensi ${activityLabel} Tercatat`,
      `Pencatatan kehadiran ${activityLabel} tanggal ${sessionData.date} berhasil disimpan. ${presentAttendees.length} warga hadir dan memperoleh +${pointsToAdd} GRISS-POIN.`,
      sessionData.type === 'ronda' ? 'Ronda' : 'Kegiatan',
      false
    );
  };

  const deleteAttendanceSession = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak menghapus data absensi!');
      return;
    }
    await markAsDeleted(id, 'absensi_records');
    const updated = attendanceSessionsRef.current.filter((s) => s.id !== id);
    attendanceSessionsRef.current = updated;
    setAttendanceSessions(updated);
    localStorage.setItem('grisspo_attendance_sessions', JSON.stringify(updated));
    try {
      await deleteDoc(doc(db, 'absensi_records', id));
    } catch (err) {
      console.warn('Firestore delete absensi notice:', err);
    }
  };

  // Notulen Rapat methods
  const addMeetingNote = async (
    noteData: Omit<MeetingNote, 'id' | 'createdAt'>
  ): Promise<void> => {
    if (!permissions.canWriteNotulen(currentUser)) {
      alert('Akses Ditolak: Hak akses menulis notulen hanya dimiliki oleh Superadmin, Ketua, Sekretaris, dan Wakil Ketua!');
      return;
    }
    const id = `notulen-${Date.now()}`;
    const newNote: MeetingNote = sanitizeForFirestore({
      ...noteData,
      id,
      createdAt: new Date().toISOString()
    });
    setMeetingNotes((prev) => [newNote, ...prev]);
    try {
      await setDoc(doc(db, 'notulen_rapat', id), newNote);
    } catch (err) {
      console.warn('Firestore add notulen notice:', err);
    }

    await addAnnouncement(
      `Notulen Rapat Baru: ${noteData.title}`,
      `Notulen rapat tanggal ${noteData.meetingDate} telah diunggah. Penanggung jawab: ${noteData.personInCharge}. Status: ${noteData.status.toUpperCase()}.`,
      'Umum',
      false
    );
  };

  const updateMeetingNoteStatus = async (id: string, status: MeetingNoteStatus) => {
    if (!permissions.canWriteNotulen(currentUser)) {
      alert('Akses Ditolak: Hak akses mengubah status notulen hanya dimiliki oleh Superadmin, Ketua, Sekretaris, dan Wakil Ketua!');
      return;
    }
    const note = meetingNotes.find((n) => n.id === id);
    if (!note) return;
    const updated: MeetingNote = sanitizeForFirestore({
      ...note,
      status,
      updatedAt: new Date().toISOString()
    });
    setMeetingNotes((prev) => prev.map((n) => (n.id === id ? updated : n)));
    try {
      await setDoc(doc(db, 'notulen_rapat', id), updated);
    } catch (err) {
      console.warn('Firestore update notulen status notice:', err);
    }
  };

  const updateMeetingNote = async (updatedNote: MeetingNote) => {
    if (!permissions.canWriteNotulen(currentUser)) {
      alert('Akses Ditolak: Hak akses mengedit notulen hanya dimiliki oleh Superadmin, Ketua, Sekretaris, dan Wakil Ketua!');
      return;
    }
    const withTimestamp = sanitizeForFirestore({
      ...updatedNote,
      updatedAt: new Date().toISOString()
    });
    setMeetingNotes((prev) => prev.map((n) => (n.id === updatedNote.id ? withTimestamp : n)));
    try {
      await setDoc(doc(db, 'notulen_rapat', updatedNote.id), withTimestamp);
    } catch (err) {
      console.warn('Firestore update notulen notice:', err);
    }
  };

  const deleteMeetingNote = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak menghapus notulen rapat!');
      return;
    }
    await markAsDeleted(id, 'notulen_rapat');
    const updated = meetingNotes.filter((n) => n.id !== id);
    setMeetingNotes(updated);
    try {
      await deleteDoc(doc(db, 'notulen_rapat', id));
    } catch (err) {
      console.warn('Firestore delete notulen notice:', err);
    }
  };

  const awardPointsToResident = async (residentId: string, points: number, reason: string) => {
    const target = residentsRef.current.find(
      (r) =>
        r.id === residentId ||
        r.name.trim().toLowerCase() === residentId.trim().toLowerCase() ||
        normalizeHouseKey(r.houseNumber) === normalizeHouseKey(residentId)
    );
    if (!target) return;
    const nextPoints = Math.max(0, (target.points || 0) + points);
    const updated = { ...target, points: nextPoints };
    const nextList = residentsRef.current.map((r) => (r.id === target.id ? updated : r));
    residentsRef.current = nextList;
    setResidents(nextList);
    localStorage.setItem('grisspo_residents', JSON.stringify(nextList));
    syncCurrentUserFromResidents(nextList);

    const log: PointLog = {
      id: `pl-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      userId: target.id,
      houseNumber: target.houseNumber,
      userName: target.name,
      pointsChange: points,
      reason,
      timestamp: new Date().toISOString().slice(0, 16).replace('T', ' ')
    };
    const nextLogs = [log, ...pointLogsRef.current];
    pointLogsRef.current = nextLogs;
    setPointLogs(nextLogs);
    localStorage.setItem('grisspo_point_logs', JSON.stringify(nextLogs));
    await safeCloudWrite('warga', target.id, updated);
    await safeCloudWrite('point_logs', log.id, log);
  };

  // Helper untuk sinkronisasi nama warga berdasarkan nomor rumah
  const getResidentNameByHouse = (houseNumber: string, fallbackName?: string): string => {
    if (!houseNumber) return fallbackName || '';
    const clean = houseNumber.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const found = residents.find(
      (r) => r.houseNumber.replace(/[^A-Za-z0-9]/g, '').toUpperCase() === clean
    );
    return found ? found.name : (fallbackName || houseNumber);
  };

  // Superadmin CRUD on Katalog Benefit (Loyalty Rewards)
  const addReward = async (rewardData: Omit<LoyaltyReward, 'id'> & { id?: string }) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak akses menambah katalog benefit!');
      return;
    }
    const id = rewardData.id || `reward-${Date.now()}`;
    const newReward: LoyaltyReward = {
      ...rewardData,
      id
    };
    const next = [...rewards, newReward];
    setRewards(next);
    localStorage.setItem('grisspo_rewards', JSON.stringify(next));
    try {
      await setDoc(doc(db, 'katalog_benefit', id), newReward);
    } catch (err) {
      console.warn('Firestore addReward error:', err);
    }
  };

  const updateReward = async (reward: LoyaltyReward) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak akses mengedit katalog benefit!');
      return;
    }
    const next = rewards.map((r) => (r.id === reward.id ? reward : r));
    setRewards(next);
    localStorage.setItem('grisspo_rewards', JSON.stringify(next));
    try {
      await setDoc(doc(db, 'katalog_benefit', reward.id), reward);
    } catch (err) {
      console.warn('Firestore updateReward error:', err);
    }
  };

  const deleteReward = async (rewardId: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak akses menghapus katalog benefit!');
      return;
    }
    await markAsDeleted(rewardId, 'katalog_benefit');
    const next = rewards.filter((r) => r.id !== rewardId);
    setRewards(next);
    localStorage.setItem('grisspo_rewards', JSON.stringify(next));
    try {
      await deleteDoc(doc(db, 'katalog_benefit', rewardId));
    } catch (err) {
      console.warn('Firestore deleteReward error:', err);
    }
  };

  // Superadmin Edit Jimpitan Report
  const updateJimpitReport = async (report: JimpitDailyReport) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak akses mengedit laporan jimpitan!');
      return;
    }
    const oldReport = jimpitReportsRef.current.find((r) => r.id === report.id);
    const targetTrxId = report.transactionId || `trx-${report.id}`;
    const cleanEntries = Array.isArray(report.entries)
      ? report.entries.map((e) => ({
          ...e,
          nominal: Math.max(0, Number(e.nominal) || 0)
        }))
      : [];
    const computedTotal =
      cleanEntries.length > 0
        ? cleanEntries.reduce((sum, e) => sum + e.nominal, 0)
        : Math.max(0, Number(report.totalNominal) || 0);

    const cleanReport = sanitizeForFirestore({
      ...report,
      entries: cleanEntries,
      totalNominal: computedTotal,
      transactionId: targetTrxId
    });

    const activeCurrMonthKey = getCurrentWibMonthKey();
    const isActiveCurrMonth = !cleanReport.date || cleanReport.date.slice(0, 7) === activeCurrMonthKey;
    const isPelunasan = cleanReport.reportType === 'pelunasan' || cleanReport.id.startsWith('jimpit-pay-');

    if (oldReport && isActiveCurrMonth && !isPelunasan) {
      const normalizeHouse = (h: string) => h.replace(/\s+/g, '').toUpperCase();
      const oldMap: Record<string, number> = {};
      const newMap: Record<string, number> = {};
      (oldReport.entries || []).forEach((e) => {
        const key = normalizeHouse(e.houseNumber);
        oldMap[key] = (oldMap[key] || 0) + (Number(e.nominal) || 0);
      });
      cleanEntries.forEach((e) => {
        const key = normalizeHouse(e.houseNumber);
        newMap[key] = (newMap[key] || 0) + (Number(e.nominal) || 0);
      });

      const modifiedResidents: Resident[] = [];
      const updatedResList = residentsRef.current.map((res) => {
        const key = normalizeHouse(res.houseNumber);
        const delta = (newMap[key] || 0) - (oldMap[key] || 0);
        if (delta !== 0) {
          const updatedRes = {
            ...res,
            jimpitanPaidMonth: Math.max(0, (res.jimpitanPaidMonth || 0) + delta)
          };
          modifiedResidents.push(updatedRes);
          return updatedRes;
        }
        return res;
      });
      if (modifiedResidents.length > 0) {
        residentsRef.current = updatedResList;
        setResidents(updatedResList);
        syncCurrentUserFromResidents(updatedResList);
        localStorage.setItem('grisspo_residents', JSON.stringify(updatedResList));
        for (const modRes of modifiedResidents) {
          safeCloudWrite('warga', modRes.id, modRes).catch(() => {});
        }
      }
    }

    const next = jimpitReportsRef.current.map((r) => (r.id === cleanReport.id ? cleanReport : r));
    jimpitReportsRef.current = next;
    setJimpitReports(next);
    localStorage.setItem('grisspo_jimpit_reports', JSON.stringify(next));
    await safeCloudWrite('jimpitan_records', cleanReport.id, cleanReport);

    const updatedDescription = isPelunasan
      ? cleanReport.notes || `Pelunasan Kekurangan Jimpitan (${cleanReport.date})`
      : `Pemasukan Jimpitan Ronda Online (${cleanReport.day}, ${cleanReport.date}) oleh ${cleanReport.collectedBy}`;

    const linked = transactionsRef.current.find(
      (t) => t.id === cleanReport.transactionId || t.id === `trx-${cleanReport.id}`
    );
    let nextTrxList = transactionsRef.current;
    if (linked) {
      await updateTransaction({
        ...linked,
        category: 'Pemasukan Jimpitan Bulanan',
        amount: cleanReport.totalNominal,
        date: cleanReport.date,
        recordedBy: cleanReport.collectedBy,
        description: updatedDescription
      });
      nextTrxList = transactionsRef.current;
    } else {
      const effectiveTimestamp = new Date(`${cleanReport.date}T21:00:00+07:00`).getTime();
      const hash = await computeTransactionHash(
        'pemasukan',
        'Pemasukan Jimpitan Bulanan',
        cleanReport.totalNominal,
        cleanReport.date,
        cleanReport.collectedBy,
        effectiveTimestamp
      );
      const newJimpitTrx: Transaction = {
        id: targetTrxId,
        type: 'pemasukan',
        category: 'Pemasukan Jimpitan Bulanan',
        amount: cleanReport.totalNominal,
        date: cleanReport.date,
        description: isPelunasan
          ? cleanReport.notes || `Pelunasan Kekurangan Jimpitan (${cleanReport.date})`
          : `Pemasukan Jimpitan Ronda Online (${cleanReport.day}, ${cleanReport.date}) oleh ${cleanReport.collectedBy}`,
        recordedBy: cleanReport.collectedBy,
        userRole: 'warga',
        encryptedHash: hash,
        isAnomaly: false,
        timestamp: Number.isFinite(effectiveTimestamp) ? effectiveTimestamp : Date.now()
      };
      nextTrxList = [newJimpitTrx, ...transactionsRef.current];
      transactionsRef.current = nextTrxList;
      setTransactions(nextTrxList);
      localStorage.setItem('grisspo_transactions', JSON.stringify(nextTrxList));
      await safeCloudWrite('keuangan_transaksi', newJimpitTrx.id, newJimpitTrx);
    }

    if (!isActiveCurrMonth || isPelunasan) {
      await reconcileAndPersistJimpitanState(residentsRef.current, next, nextTrxList, true);
    }
  };

  // Edit / Update Absensi Session (Superadmin only)
  const updateAttendanceSession = async (session: AttendanceSession) => {
    const isSuperadmin = Boolean(currentUser && currentUser.role === 'superadmin');
    if (!isSuperadmin) {
      throw new Error('Akses Ditolak: Edit kehadiran absensi hanya bisa dilakukan oleh Superadmin (Bpk. Beni B 24)!');
    }

    const existingSession = attendanceSessionsRef.current.find((s) => s.id === session.id);
    const cleanSession = sanitizeForFirestore(session);

    // Adjust GRISS-POIN when attendance presence toggles on an existing awarded session
    if (existingSession && existingSession.pointsAwarded) {
      const pts = cleanSession.type === 'kerjabakti' ? 40 : 25;
      const updatedResidentsList = [...residentsRef.current];
      const modifiedResidents: Resident[] = [];
      let resChanged = false;
      const deltaLogs: PointLog[] = [];

      cleanSession.attendees.forEach((newAtt) => {
        const oldAtt = existingSession.attendees.find(
          (a) =>
            (a.residentId && a.residentId === newAtt.residentId) ||
            normalizeCleanName(a.residentName) === normalizeCleanName(newAtt.residentName)
        );
        const wasPresent = oldAtt ? oldAtt.isPresent : false;
        const isNowPresent = newAtt.isPresent;

        if (wasPresent !== isNowPresent) {
          const targetRes =
            updatedResidentsList.find(
              (r) =>
                r.id === newAtt.residentId ||
                r.houseNumber.trim().toLowerCase() === newAtt.residentHouse.trim().toLowerCase()
            ) || findResidentByMemberName(newAtt.residentName, updatedResidentsList);

          if (targetRes) {
            const delta = isNowPresent ? pts : -pts;
            const nextPoints = Math.max(0, (targetRes.points || 0) + delta);
            const updatedRes = { ...targetRes, points: nextPoints };
            const idx = updatedResidentsList.findIndex((r) => r.id === targetRes.id);
            if (idx !== -1) updatedResidentsList[idx] = updatedRes;
            modifiedResidents.push(updatedRes);
            resChanged = true;

            if (currentUser && (currentUser.id === targetRes.id || currentUser.houseNumber === targetRes.houseNumber)) {
              setCurrentUser((prev) => (prev ? { ...prev, points: nextPoints } : null));
            }

            const log: PointLog = {
              id: `pl-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
              userId: targetRes.id,
              houseNumber: targetRes.houseNumber,
              userName: targetRes.name,
              pointsChange: delta,
              reason: `Pembaruan Absensi ${cleanSession.type === 'ronda' ? 'Ronda' : cleanSession.type} (${cleanSession.date})`,
              timestamp: new Date().toISOString().slice(0, 16).replace('T', ' ')
            };
            deltaLogs.push(log);
          }
        }
      });

      if (resChanged) {
        residentsRef.current = updatedResidentsList;
        setResidents(updatedResidentsList);
        localStorage.setItem('grisspo_residents', JSON.stringify(updatedResidentsList));
        for (const modRes of modifiedResidents) {
          safeCloudWrite('warga', modRes.id, modRes).catch(() => {});
        }
      }
      if (deltaLogs.length > 0) {
        setPointLogs((prev) => [...deltaLogs, ...prev]);
        for (const log of deltaLogs) {
          safeCloudWrite('point_logs', log.id, log).catch(() => {});
        }
      }
    }

    const next = attendanceSessionsRef.current.map((s) => (s.id === cleanSession.id ? cleanSession : s));
    attendanceSessionsRef.current = next;
    setAttendanceSessions(next);
    localStorage.setItem('grisspo_attendance_sessions', JSON.stringify(next));
    await safeCloudWrite('absensi_records', cleanSession.id, cleanSession);
  };

  // Superadmin Edit Fasum Booking (synced with Keuangan Kas)
  const updateFasumBooking = async (booking: FasumBooking) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak akses mengedit pemesanan fasum!');
      return;
    }
    const prevBooking = fasumBookingsRef.current.find((b) => b.id === booking.id);
    let syncedBooking: FasumBooking = { ...booking };

    if (booking.paymentStatus === 'lunas') {
      const fee = Number(booking.rentalFee) || 0;
      const actorName = currentUser ? currentUser.name : 'Superadmin Paguyuban';
      const existingTrx = booking.transactionId
        ? transactionsRef.current.find((t) => t.id === booking.transactionId)
        : undefined;

      if (existingTrx) {
        await updateTransaction({
          ...existingTrx,
          type: 'pemasukan',
          category: existingTrx.category || 'Sewa Fasum (Rp 30.000/bln)',
          amount: fee,
          date: booking.date,
          sourceHouse: booking.residentHouse,
          description: `Sewa Fasum: ${booking.facilityName} - ${booking.residentName} (${booking.residentHouse}) - Acara: ${booking.purpose}`
        });
      } else if (fee > 0) {
        const trx = await addTransaction({
          type: 'pemasukan',
          category: 'Sewa Fasum (Rp 30.000/bln)',
          amount: fee,
          date: booking.date,
          description: `Sewa Fasum: ${booking.facilityName} - ${booking.residentName} (${booking.residentHouse}) - Acara: ${booking.purpose}`,
          recordedBy: actorName,
          userRole: currentUser.role,
          sourceHouse: booking.residentHouse
        });
        syncedBooking = {
          ...syncedBooking,
          transactionId: trx.id,
          paymentDate:
            syncedBooking.paymentDate || new Date().toISOString().replace('T', ' ').substring(0, 16),
          approvedBy: syncedBooking.approvedBy || actorName
        };
      }
    } else if (prevBooking?.paymentStatus === 'lunas' && prevBooking.transactionId) {
      await deleteTransaction(prevBooking.transactionId);
      syncedBooking = {
        ...syncedBooking,
        transactionId: undefined
      };
    }

    const next = fasumBookingsRef.current.map((b) => (b.id === syncedBooking.id ? syncedBooking : b));
    fasumBookingsRef.current = next;
    setFasumBookings(next);
    localStorage.setItem('grisspo_fasum_bookings', JSON.stringify(next));
    await safeCloudWrite('fasum_bookings', syncedBooking.id, sanitizeForFirestore(syncedBooking));
  };

  // Superadmin Edit Forum Post
  const updateForumPost = async (post: ForumPost) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak akses mengedit postingan forum!');
      return;
    }
    const next = forumPosts.map((p) => (p.id === post.id ? post : p));
    setForumPosts(next);
    localStorage.setItem('grisspo_forum_posts', JSON.stringify(next));
    try {
      await setDoc(doc(db, 'forum_posts', post.id), post);
    } catch (err) {
      console.warn('Firestore updateForumPost error:', err);
    }
  };

  // Nomor Telepon Penting Sedayu CRUD (Superadmin only)
  const addImportantContact = async (
    contactData: Omit<ImportantContact, 'id'>
  ): Promise<ImportantContact> => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin (Bpk. Beni B 24) yang memiliki hak menambah nomor telepon penting!');
      throw new Error('Akses Ditolak');
    }
    const newContact: ImportantContact = {
      ...contactData,
      id: `kontak-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser ? `${currentUser.name} (${currentUser.houseNumber})` : 'Superadmin'
    };
    const next = [...importantContacts, newContact].sort((a, b) => (a.order || 99) - (b.order || 99));
    setImportantContacts(next);
    localStorage.setItem('grisspo_important_contacts', JSON.stringify(next));
    try {
      await setDoc(doc(db, 'kontak_penting', newContact.id), newContact);
    } catch (err) {
      console.warn('Firestore addImportantContact notice:', err);
    }
    return newContact;
  };

  const updateImportantContact = async (contact: ImportantContact) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak mengubah data nomor kontak penting!');
      return;
    }
    const updated: ImportantContact = {
      ...contact,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser ? `${currentUser.name} (${currentUser.houseNumber})` : 'Superadmin'
    };
    const next = importantContacts
      .map((c) => (c.id === contact.id ? updated : c))
      .sort((a, b) => (a.order || 99) - (b.order || 99));
    setImportantContacts(next);
    localStorage.setItem('grisspo_important_contacts', JSON.stringify(next));
    try {
      await setDoc(doc(db, 'kontak_penting', contact.id), updated);
    } catch (err) {
      console.warn('Firestore updateImportantContact notice:', err);
    }
  };

  const deleteImportantContact = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang memiliki hak menghapus kontak penting!');
      return;
    }
    await markAsDeleted(id, 'kontak_penting');
    const next = importantContacts.filter((c) => c.id !== id);
    setImportantContacts(next);
    localStorage.setItem('grisspo_important_contacts', JSON.stringify(next));
    try {
      await deleteDoc(doc(db, 'kontak_penting', id));
    } catch (err) {
      console.warn('Firestore deleteImportantContact notice:', err);
    }
  };

  // --- INFO BLASTS CRUD (Superadmin only) ---
  const addInfoBlast = async (blastData: Omit<InfoBlast, 'id' | 'createdAt'>) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang berhak mengirim Info Blast!');
      return;
    }
    const newBlast: InfoBlast = {
      ...blastData,
      id: `blast-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      createdAt: new Date().toISOString()
    };
    const next = [newBlast, ...infoBlasts];
    setInfoBlasts(next);
    localStorage.setItem('grisspo_info_blasts', JSON.stringify(next));
    await safeCloudWrite('info_blasts', newBlast.id, newBlast);
  };

  const updateInfoBlast = async (blast: InfoBlast) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang berhak mengubah Info Blast!');
      return;
    }
    const next = infoBlasts.map((b) => (b.id === blast.id ? blast : b));
    setInfoBlasts(next);
    localStorage.setItem('grisspo_info_blasts', JSON.stringify(next));
    await safeCloudWrite('info_blasts', blast.id, blast);
  };

  const deleteInfoBlast = async (id: string) => {
    if (currentUser?.role !== 'superadmin') {
      alert('Akses Ditolak: Hanya Superadmin yang berhak menghapus Info Blast!');
      return;
    }
    await markAsDeleted(id, 'info_blasts');
    const next = infoBlasts.filter((b) => b.id !== id);
    setInfoBlasts(next);
    localStorage.setItem('grisspo_info_blasts', JSON.stringify(next));
    try {
      await deleteDoc(doc(db, 'info_blasts', id));
    } catch (err) {
      console.warn('Firestore delete info_blasts error:', err);
    }
  };

  const updatePortalPin = async (pinCode: string, periodLabel: string, notes?: string) => {
    if (!currentUser || (currentUser.role !== 'superadmin' && currentUser.role !== 'koordinator_kamtibmas')) {
      throw new Error('Akses Ditolak: Hanya Superadmin dan Koordinator Kamtibmas yang dapat memperbarui PIN Portal.');
    }
    const cleanPin = pinCode.trim();
    if (!cleanPin) {
      throw new Error('PIN Portal tidak boleh kosong.');
    }
    const nowStr = new Date().toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
    const updater = `${currentUser.name} (${currentUser.houseNumber})`;
    const prevHistory = portalPin.history || [];
    const nextHistory = [
      {
        pinCode: portalPin.pinCode,
        periodLabel: portalPin.periodLabel,
        updatedAt: portalPin.updatedAt,
        updatedBy: portalPin.updatedBy
      },
      ...prevHistory
    ].slice(0, 6);

    const nextConfig: PortalPinConfig = {
      pinCode: cleanPin,
      periodLabel: periodLabel.trim() || portalPin.periodLabel,
      updatedAt: nowStr,
      updatedBy: updater,
      notes: notes?.trim() || portalPin.notes,
      history: nextHistory
    };

    setPortalPin(nextConfig);
    localStorage.setItem('grisspo_pin_portal', JSON.stringify(nextConfig));
    try {
      await setDoc(doc(db, 'system_settings', 'pin_portal'), sanitizeForFirestore(nextConfig));
    } catch (err) {
      console.warn('Firestore update pin_portal error:', err);
    }
  };

  return (
    <AppContext.Provider
      value={{
        currentUser,
        setCurrentUser,
        loginWithHouseNumber,
        loginAsResident,
        switchRoleWithPassword,
        logout,
        updateResidentProfile,
        resetFeatureData,
        masterResetAllFeatures,

        residents,
        updateResident,
        toggleBerkasKependudukan,
        deleteResident,
        addResident,
        getResidentNameByHouse,

        rondaSchedule,
        updateRondaGroup,
        jimpitReports,
        submitDailyJimpit,
        updateJimpitReport,
        syncPreNovJimpitanDeficits,
        deleteJimpitReport,
        payJimpitanDeficit,
        removeRondaMember,
        addRondaMember,
        paidMissedRondaFines,
        payMissedRondaFine,

        whatsAppLogs,
        sendWhatsAppIuranWarning,
        deleteWhatsAppLog,

        inventory,
        updateInventoryItem,
        deleteInventoryItem,
        addInventoryItem,
        borrowInventoryItem,
        returnInventoryItem,

        transactions: reconciledTransactions,
        addTransaction,
        deleteTransaction,
        updateTransaction,
        totalIncome,
        totalExpense,
        currentBalance,

        forumPosts,
        createForumPost,
        updateForumPost,
        addForumComment,
        deleteForumComment,
        togglePostLike,
        deleteForumPost,
        togglePinPost,

        rewards,
        pointLogs,
        redeemReward,
        awardPoints,
        deletePointLog,
        addReward,
        updateReward,
        deleteReward,

        announcements,
        addAnnouncement,
        deleteAnnouncement,
        emailAlerts,
        clearEmailAlerts,

        fasumBookings,
        addFasumBooking,
        confirmFasumPayment,
        updateFasumBookingStatus,
        updateFasumBooking,
        deleteFasumBooking,

        fasumFacilitiesList,
        addFasumFacility,
        updateFasumFacility,
        deleteFasumFacility,

        paymentReceipts,
        recordCashierPayment,
        updatePaymentReceipt,
        deletePaymentReceipt,
        sendReceiptNotificationEmail,

        attendanceSessions,
        submitAttendanceSession,
        updateAttendanceSession,
        deleteAttendanceSession,

        meetingNotes,
        addMeetingNote,
        updateMeetingNoteStatus,
        updateMeetingNote,
        deleteMeetingNote,
        awardPointsToResident,

        importantContacts,
        addImportantContact,
        updateImportantContact,
        deleteImportantContact,

        infoBlasts,
        addInfoBlast,
        updateInfoBlast,
        deleteInfoBlast,

        portalPin,
        updatePortalPin,

        appVersionInfo,
        hasNewerCloudVersion,

        isPengurusOpen,
        setIsPengurusOpen,

        activeSessions,
        kickSession,
        inactivityNotice,
        clearInactivityNotice,

        isCloudSynced,
        lastSyncedAt,
        triggerManualSync,
        activeView,
        setActiveView,
        deletedIds,

        confirmAction
      }}
    >
      {children}
      <ConfirmModal
        isOpen={!!confirmDialog}
        title={confirmDialog?.title || 'Konfirmasi Tindakan'}
        message={confirmDialog?.message || ''}
        confirmLabel={confirmDialog?.confirmLabel || 'Setuju'}
        cancelLabel={confirmDialog?.cancelLabel || 'Batal'}
        variant={confirmDialog?.variant || 'warning'}
        onConfirm={async () => {
          if (confirmDialog?.onConfirm) {
            await confirmDialog.onConfirm();
          }
          setConfirmDialog(null);
        }}
        onCancel={() => {
          if (confirmDialog?.onCancel) {
            confirmDialog.onCancel();
          }
          setConfirmDialog(null);
        }}
      />
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within AppProvider');
  return context;
};
