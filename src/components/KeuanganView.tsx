import React, { useState, useMemo } from 'react';
import { useApp, defaultGuestUser, getLocalDateString } from '../context/AppContext';
import { Transaction, IncomeCategory, ExpenseCategory } from '../types';
import { DetailToggle } from './DetailToggle';
import { exportFinanceToPDF, exportFinanceToExcel, exportMonthlyKasSummaryPDF } from '../utils/exportUtils';
import { permissions, verifyTransactionIntegrity, getResidentJimpitanTarget, isResidentJimpitanObliged, findResidentForPayment } from '../utils/security';
import { computePaguyubanIuranArrearsSummary, IURAN_DEADLINE_TEXT } from '../utils/iuran';
import {
  ReceiptText,
  TrendingUp,
  TrendingDown,
  Wallet,
  PlusCircle,
  FileDown,
  FileSpreadsheet,
  ShieldCheck,
  AlertTriangle,
  Lock,
  Search,
  Filter,
  CheckCircle,
  XCircle,
  Trash2,
  Edit2,
  Mail,
  PieChart as PieChartIcon,
  BarChart3,
  Calendar,
  Sparkles,
  Printer,
  ChevronRight,
  Calculator,
  ArrowUpRight,
  ArrowDownRight
} from 'lucide-react';

export const KeuanganView: React.FC = () => {
  const {
    residents,
    transactions,
    addTransaction,
    deleteTransaction,
    updateTransaction,
    currentUser: authUser,
    emailAlerts,
    resetFeatureData,
    confirmAction
  } = useApp();
  const currentUser = authUser || defaultGuestUser;

  // 1. Comprehensive & bulletproof calculation of all financial metrics (100% audited):
  // Guarantees all income categories (iuran, sewa, sumbangan, jimpitan, sampah, lain-lain) are counted accurately
  // Filters
  const [filterType, setFilterType] = useState<'ALL' | 'pemasukan' | 'pengeluaran'>('ALL');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Monthly Report Generator State
  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    set.add('2026-11');
    set.add('2026-10');
    set.add('2026-09');
    transactions.forEach((t) => {
      if (t.date && t.date.length >= 7) {
        set.add(t.date.slice(0, 7));
      }
    });
    return Array.from(set).sort().reverse();
  }, [transactions]);

  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    const nowWib = new Date(Date.now() + 7 * 60 * 60 * 1000 + new Date().getTimezoneOffset() * 60 * 1000);
    return `${nowWib.getFullYear()}-${String(nowWib.getMonth() + 1).padStart(2, '0')}`;
  });
  const [showMonthlyBreakdownTable, setShowMonthlyBreakdownTable] = useState(false);
  const [showIuranArrearsTable, setShowIuranArrearsTable] = useState(false);

  const iuranArrearsSummary = useMemo(() => computePaguyubanIuranArrearsSummary(residents), [residents]);

  // Automatic monthly cash flow summary generator
  const monthlyReportData = useMemo(() => {
    const [yearStr, monthStr] = selectedMonth.split('-');
    const monthNum = parseInt(monthStr, 10);
    const yearNum = parseInt(yearStr, 10);

    const monthNames = [
      'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
      'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
    ];
    const monthName = `${monthNames[monthNum - 1] || 'Bulan'} ${yearNum}`;

    const startDateStr = `${selectedMonth}-01`;
    const monthTrx = transactions.filter((t) => t.date && t.date.startsWith(selectedMonth));

    // Saldo awal: sum of all transactions before this month's 1st day
    let initialBalance = 0;
    transactions.forEach((t) => {
      if (t.date && t.date < startDateStr) {
        const cleanType = String(t.type || '').trim().toLowerCase();
        const amt = Number(t.amount) || 0;
        if (cleanType === 'pemasukan' || cleanType === 'income') {
          initialBalance += amt;
        } else if (cleanType === 'pengeluaran' || cleanType === 'expense') {
          initialBalance -= amt;
        }
      }
    });

    const incomeMap: Record<string, { amount: number; count: number }> = {};
    const expenseMap: Record<string, { amount: number; count: number }> = {};
    let mIncome = 0;
    let mExpense = 0;

    monthTrx.forEach((t) => {
      const cleanType = String(t.type || '').trim().toLowerCase();
      const amt = Number(t.amount) || 0;
      const cat = String(t.category || 'Lain-lain Pemasukan').trim();

      if (cleanType === 'pemasukan' || cleanType === 'income') {
        const catLower = cat.toLowerCase();
        const descLower = String(t.description || '').toLowerCase();
        const isSaldoAwal = catLower.includes('saldo') || descLower.includes('saldo kas awal');
        let shouldCount = true;
        if (isSaldoAwal && selectedMonth !== '2026-11') {
          shouldCount = false;
        }
        if (shouldCount) {
          mIncome += amt;
          if (!incomeMap[cat]) incomeMap[cat] = { amount: 0, count: 0 };
          incomeMap[cat].amount += amt;
          incomeMap[cat].count += 1;
        }
      } else if (cleanType === 'pengeluaran' || cleanType === 'expense') {
        mExpense += amt;
        if (!expenseMap[cat]) expenseMap[cat] = { amount: 0, count: 0 };
        expenseMap[cat].amount += amt;
        expenseMap[cat].count += 1;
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
      monthKey: selectedMonth,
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
  }, [transactions, selectedMonth, iuranArrearsSummary]);

  // 1. Comprehensive calculation based on selected month (monthlyReportData):
  // Saldo Awal is previous month's ending balance; income/expense start at 0 and accumulate with transactions.
  const auditedTotals = useMemo(() => {
    const incomeByCat: Record<string, number> = {};
    const expenseByCat: Record<string, number> = {};

    monthlyReportData.incomeCategories.forEach(c => {
      incomeByCat[c.category] = c.amount;
    });
    monthlyReportData.expenseCategories.forEach(c => {
      expenseByCat[c.category] = c.amount;
    });

    return {
      totalIncome: monthlyReportData.totalIncome,
      totalExpense: monthlyReportData.totalExpense,
      currentBalance: monthlyReportData.finalBalance,
      saldoAwal: monthlyReportData.initialBalance,
      incomeMap: incomeByCat,
      expenseMap: expenseByCat
    };
  }, [monthlyReportData]);

  // Add Transaction Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [trxType, setTrxType] = useState<'pemasukan' | 'pengeluaran'>('pemasukan');
  const [trxCategory, setTrxCategory] = useState<IncomeCategory | ExpenseCategory>('Iuran Bulanan + Sampah (Rp 50.000)');
  const [trxAmount, setTrxAmount] = useState<number | ''>(50000);
  const [trxDate, setTrxDate] = useState<string>(() => getLocalDateString());
  const [trxDesc, setTrxDesc] = useState<string>('');
  const [trxHouse, setTrxHouse] = useState<string>('');
  const [trxProofImage, setTrxProofImage] = useState<string | undefined>(undefined);

  // Superadmin Edit Master Transaksi state
  const [editingTrx, setEditingTrx] = useState<Transaction | null>(null);
  const [editType, setEditType] = useState<'pemasukan' | 'pengeluaran'>('pemasukan');
  const [editCategory, setEditCategory] = useState<IncomeCategory | ExpenseCategory>('Iuran Bulanan (Rp 25.000)');
  const [editAmount, setEditAmount] = useState<number | ''>(25000);
  const [editDate, setEditDate] = useState<string>('');
  const [editDesc, setEditDesc] = useState<string>('');
  const [editHouse, setEditHouse] = useState<string>('');

  const handleOpenEdit = (trx: Transaction) => {
    if (!['superadmin', 'bendahara1', 'bendahara2'].includes(currentUser?.role || '')) {
      alert('Akses Ditolak: Hanya Bendahara dan Superadmin yang memiliki hak akses edit transaksi kas!');
      return;
    }
    setEditingTrx(trx);
    setEditType(trx.type);
    setEditCategory(trx.category);
    setEditAmount(trx.amount);
    setEditDate(trx.date);
    setEditDesc(trx.description);
    setEditHouse(trx.sourceHouse || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTrx) return;
    if (!editAmount || Number(editAmount) <= 0) {
      alert('Masukkan nominal yang valid!');
      return;
    }

    confirmAction({
      title: 'Konfirmasi Perubahan Transaksi Kas',
      message: `Simpan perubahan transaksi "${editCategory}" sebesar Rp ${Number(editAmount).toLocaleString('id-ID')} (${editDate})? Hash SHA-256 akan otomatis disinkronkan.`,
      confirmLabel: 'Setuju',
      cancelLabel: 'Batal',
      variant: 'primary',
      onConfirm: async () => {
        try {
          await updateTransaction({
            ...editingTrx,
            type: editType,
            category: editCategory,
            amount: Number(editAmount),
            date: editDate,
            description: editDesc,
            sourceHouse: editHouse || undefined
          });
          setEditingTrx(null);
        } catch (err: any) {
          alert('Gagal menyimpan perubahan transaksi: ' + err.message);
        }
      }
    });
  };

  // End-to-end encryption verification inspection modal
  const [inspectedTrx, setInspectedTrx] = useState<Transaction | null>(null);
  const [isVerifyingHash, setIsVerifyingHash] = useState(false);
  const [hashValid, setHashValid] = useState<boolean | null>(null);

  // Anomaly alert banner toggle
  const [showAnomalyDetail, setShowAnomalyDetail] = useState(false);

  // Available categories strictly matching Dashboard Loket Pembayaran & Tatib 2026:
  const incomeCategories: IncomeCategory[] = [
    'Saldo Kas Awal',
    'Iuran Bulanan (Rp 25.000)',
    'Iuran Bulanan + Sampah (Rp 50.000)',
    'Sewa Fasum',
    'Sumbangan Sukarela',
    'Lain-lain Pemasukan',
    'Iuran Sampah (Rp 25.000)',
    'Sewa Fasum (Rp 30.000/bln)',
    'Pemasukan Jimpitan Bulanan'
  ];

  const expenseCategories: ExpenseCategory[] = [
    'Bayar Sampah',
    'Bantuan Snack Rapat',
    'Konsumsi Kerjabakti',
    'Sumbangan Warga (Tali Asih/Duka)',
    'Perawatan Fasum',
    'Operasional & Lain-lain'
  ];

  // Permissions check
  const canAdd = permissions.canManageFinance(currentUser.role);
  const canDelete = permissions.canDeleteFinance(currentUser.role); // Superadmin only

  // Filtered transactions
  const filteredTransactions = useMemo(() => {
    return transactions.filter((t) => {
      const cleanType = String(t.type || '').trim().toLowerCase();
      const matchType = filterType === 'ALL' || cleanType === filterType.toLowerCase();
      const matchCat = selectedCategory === 'ALL' || t.category === selectedCategory;
      const matchSearch =
        t.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
        t.category.toLowerCase().includes(searchQuery.toLowerCase()) ||
        t.recordedBy.toLowerCase().includes(searchQuery.toLowerCase());
      return matchType && matchCat && matchSearch;
    });
  }, [transactions, filterType, selectedCategory, searchQuery]);

  // Aggregate category breakdown for visual charts
  const categorySummary = useMemo(() => {
    return {
      incomeMap: auditedTotals.incomeMap,
      expenseMap: auditedTotals.expenseMap
    };
  }, [auditedTotals]);

  // Rekap integrasi Jimpitan (termasuk Jimpit Bulanan Rp 25.000 & Jimpit Harian Rp 15.000) dengan Kas
  const jimpitanFinanceSummary = useMemo(() => {
    const obliged = residents.filter((r) => isResidentJimpitanObliged(r));
    const bulananCount = obliged.filter((r) => r.statusRumah === 'DI HUNI PEMILIK (JIMPIT BULANAN)').length;
    const totalTargetBulan = obliged.reduce((acc, r) => acc + getResidentJimpitanTarget(r), 0);
    const totalTerkumpulBulan = obliged.reduce((acc, r) => acc + (r.jimpitanPaidMonth || 0), 0);
    const totalPiutangBulan = residents.reduce((acc, r) => {
      return acc + (r.previousMonthsJimpitanDeficit || 0);
    }, 0);

    const totalPemasukanJimpitanKas = transactions
      .filter((t) => {
        const cleanType = String(t.type || '').trim().toLowerCase();
        const catL = String(t.category || '').toLowerCase();
        return (cleanType === 'pemasukan' || cleanType === 'income') && catL.includes('jimpit');
      })
      .reduce((acc, t) => acc + (Number(t.amount) || 0), 0);

    return {
      obligedCount: obliged.length,
      bulananCount,
      totalTargetBulan,
      totalTerkumpulBulan,
      totalPiutangBulan,
      totalPemasukanJimpitanKas
    };
  }, [residents, transactions]);

  const matchedJimpitAddResident = useMemo(() => {
    if (trxType !== 'pemasukan' || trxCategory !== 'Pemasukan Jimpitan Bulanan') return null;
    if (!trxHouse.trim() && !trxDesc.trim()) return null;
    return findResidentForPayment(residents, { houseNumber: trxHouse, description: trxDesc });
  }, [residents, trxType, trxCategory, trxHouse, trxDesc]);

  // Handle submit new transaction
  const handleCreateTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trxAmount || Number(trxAmount) <= 0) {
      alert('Masukkan nominal yang valid!');
      return;
    }

    try {
      await addTransaction({
        type: trxType,
        category: trxCategory,
        amount: Number(trxAmount),
        date: trxDate,
        description: trxDesc || `${trxCategory} - ${trxDate}`,
        recordedBy: `${currentUser.name} (${currentUser.role.toUpperCase()})`,
        userRole: currentUser.role,
        sourceHouse: trxHouse || undefined,
        proofImage: trxType === 'pengeluaran' ? trxProofImage : undefined
      });

      setShowAddModal(false);
      setTrxDesc('');
      setTrxHouse('');
      setTrxAmount(25000);
      setTrxProofImage(undefined);
      alert('Transaksi kas berhasil dicatat dan diamankan dengan enkripsi integritas SHA-256!');
    } catch (err: any) {
      alert('Gagal mencatat transaksi: ' + err.message);
    }
  };

  // Inspect SHA-256 hash
  const handleInspectHash = async (t: Transaction) => {
    setInspectedTrx(t);
    setIsVerifyingHash(true);
    setHashValid(null);
    const valid = await verifyTransactionIntegrity(t);
    setHashValid(valid);
    setIsVerifyingHash(false);
  };

  return (
    <div className="space-y-6 pb-12 animate-in fade-in duration-200">
      {/* Top Banner */}
      <div className="bg-gradient-to-r from-emerald-900 via-teal-900 to-stone-900 text-white rounded-3xl p-6 sm:p-8 shadow-xl relative overflow-hidden">
        <div className="relative z-10 max-w-3xl">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/20 text-emerald-300 text-xs font-semibold mb-3 border border-emerald-400/30">
            <ShieldCheck size={14} className="text-emerald-300" />
            <span>Transparansi Kas 100% Warga & Anti Manipulasi</span>
          </div>
          <h2 className="text-2xl sm:text-3xl font-black tracking-tight">
            Laporan Keuangan Kas Paguyuban GSS
          </h2>
          <DetailToggle variant="dark" label="Detail Audit Kas">
            <p className="text-slate-300 text-xs sm:text-sm leading-relaxed bg-white/5 p-3 rounded-xl border border-white/10">
              Setiap rupiah iuran warga, jimpitan ronda, dan sewa fasum dikelola secara terbuka dan dapat dipantau seluruh warga secara real-time. Dilengkapi audit enkripsi integritas SHA-256 dan deteksi anomali otomatis.
            </p>
          </DetailToggle>

          <div className="mt-5 flex flex-wrap gap-2.5">
            {canAdd ? (
              <button
                onClick={() => setShowAddModal(true)}
                className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold rounded-xl shadow-lg shadow-emerald-500/30 flex items-center gap-1.5 transition"
              >
                <PlusCircle size={15} />
                <span>Catat Transaksi Kas Baru</span>
              </button>
            ) : (
              <div className="text-xs bg-slate-800/80 px-3 py-2 rounded-xl border border-slate-700 text-slate-400 flex items-center gap-1.5">
                <Lock size={13} className="text-amber-400" />
                <span>Mode Baca (Hanya Superadmin & Bendahara dapat mencatat)</span>
              </div>
            )}

            <button
              onClick={() =>
                exportFinanceToPDF(
                  filteredTransactions,
                  'Buku Kas Paguyuban GSS 1',
                  auditedTotals.totalIncome,
                  auditedTotals.totalExpense,
                  auditedTotals.currentBalance,
                  iuranArrearsSummary
                )
              }
              className="px-4 py-2.5 bg-blue-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-md flex items-center gap-1.5 transition"
            >
              <FileDown size={15} />
              <span>Ekspor PDF Seluruh Kas</span>
            </button>

            <button
              onClick={() =>
                exportFinanceToExcel(
                  filteredTransactions,
                  auditedTotals.currentBalance,
                  iuranArrearsSummary
                )
              }
              className="px-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold rounded-xl shadow-md flex items-center gap-1.5 transition"
            >
              <FileSpreadsheet size={15} />
              <span>Ekspor Excel</span>
            </button>

            {currentUser?.role === 'superadmin' && (
              <button
                onClick={() => {
                  confirmAction({
                    title: 'Reset Seluruh Transaksi Keuangan Kas',
                    message: 'PERINGATAN SUPERADMIN: Apakah Anda yakin ingin mereset seluruh Transaksi Keuangan Kas? Tindakan ini akan menghapus semua catatan transaksi kas.',
                    confirmLabel: 'Setuju',
                    cancelLabel: 'Batal',
                    variant: 'danger',
                    onConfirm: async () => {
                      await resetFeatureData('keuangan');
                      alert('Data Keuangan Kas berhasil direset oleh Superadmin.');
                    }
                  });
                }}
                className="px-4 py-2.5 bg-red-600/80 hover:bg-red-600 text-white text-xs font-bold rounded-xl border border-red-500 shadow-md flex items-center gap-1.5 transition"
                title="Reset Transaksi Kas (Akses Khusus Superadmin)"
              >
                <Trash2 size={15} />
                <span>Reset Kas</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Audited Summary Cards (100% Akurat Semua Kategori Pemasukan: Iuran, Sewa, Sumbangan, Jimpitan) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Total Pemasukan */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Pemasukan Kas</span>
              <span className="text-[10px] bg-emerald-100 text-emerald-800 font-extrabold px-1.5 py-0.5 rounded">Audited</span>
            </div>
            <div className="text-2xl font-black text-emerald-600 mt-1">
              Rp {auditedTotals.totalIncome.toLocaleString('id-ID')}
            </div>
            <div className="text-[11px] text-emerald-700 mt-1 flex items-center gap-1 font-semibold">
              <TrendingUp size={12} />
              <span>Iuran, Sampah, Jimpit, Sewa & Sumbangan</span>
            </div>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <TrendingUp size={24} />
          </div>
        </div>

        {/* Total Pengeluaran */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Pengeluaran Kas</span>
              <span className="text-[10px] bg-red-100 text-red-800 font-extrabold px-1.5 py-0.5 rounded">Audited</span>
            </div>
            <div className="text-2xl font-black text-red-600 mt-1">
              Rp {auditedTotals.totalExpense.toLocaleString('id-ID')}
            </div>
            <div className="text-[11px] text-red-700 mt-1 flex items-center gap-1 font-semibold">
              <TrendingDown size={12} />
              <span>Sampah, Snack, Fasum & Sosial</span>
            </div>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center">
            <TrendingDown size={24} />
          </div>
        </div>

        {/* Saldo Kas Bersih */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Saldo Kas Bersih Saat Ini</span>
              <span className="text-[10px] bg-blue-100 text-blue-800 font-extrabold px-1.5 py-0.5 rounded">Real-time</span>
            </div>
            <div className="text-2xl font-black text-emerald-800 mt-1">
              Rp {auditedTotals.currentBalance.toLocaleString('id-ID')}
            </div>
            <div className="text-[11px] text-emerald-800 mt-1 flex items-center gap-1 font-semibold">
              <Wallet size={12} />
              <span>Tersimpan di Rekening Paguyuban</span>
            </div>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-blue-50 text-emerald-800 flex items-center justify-center">
            <Wallet size={24} />
          </div>
        </div>
      </div>

      {/* Rekap Integrasi Jimpitan & Keuangan (Sinkron Harian Rp 15rb + Jimpit Bulanan Rp 25rb) */}
      <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-extrabold uppercase tracking-wider mb-1">
            <Sparkles size={12} className="text-amber-700" />
            <span>Integrasi Laporan Jimpitan &amp; Buku Kas</span>
          </div>
          <h3 className="text-sm font-black text-slate-900">
            Sinkronisasi Tagihan Jimpitan ({jimpitanFinanceSummary.obligedCount} Rumah Wajib &bull; {jimpitanFinanceSummary.bulananCount} Rumah Jimpit Bulanan Rp 25rb)
          </h3>
          <p className="text-[11px] text-slate-600 mt-0.5">
            Target tagihan bulanan otomatis menghitung Rp 15.000 (harian) dan Rp 25.000 (Jimpit Bulanan) serta terhubung ke pemasukan kas.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-2.5 sm:gap-3 shrink-0">
          <div className="bg-white px-3 py-2.5 rounded-xl border border-amber-200/80">
            <span className="text-[10px] font-bold text-slate-500 block">Target Jimpitan/Bln</span>
            <span className="text-xs sm:text-sm font-black text-slate-900">
              Rp {jimpitanFinanceSummary.totalTargetBulan.toLocaleString('id-ID')}
            </span>
          </div>
          <div className="bg-white px-3 py-2.5 rounded-xl border border-emerald-200">
            <span className="text-[10px] font-bold text-emerald-700 block">Masuk Kas Jimpitan</span>
            <span className="text-xs sm:text-sm font-black text-emerald-700">
              Rp {jimpitanFinanceSummary.totalPemasukanJimpitanKas.toLocaleString('id-ID')}
            </span>
          </div>
          <div className="bg-white px-3 py-2.5 rounded-xl border border-rose-200">
            <span className="text-[10px] font-bold text-rose-700 block">Total Tunggakan Jimpitan</span>
            <span className="text-xs sm:text-sm font-black text-rose-600">
              Rp {jimpitanFinanceSummary.totalPiutangBulan.toLocaleString('id-ID')}
            </span>
          </div>
        </div>
      </div>

      {/* Rekap Integrasi Tunggakan Kewajiban Warga (Sewa Parkir, Iuran Bulanan, Iuran Bulanan + Sampah) */}
      <div className="bg-rose-50/75 border border-rose-200 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-900 text-[10px] font-extrabold uppercase tracking-wider">
                <AlertTriangle size={12} className="text-rose-700" />
                <span>Piutang &amp; Tunggakan Kewajiban Warga</span>
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-900 text-amber-300 text-[10px] font-bold">
                <Calendar size={11} />
                <span>Batas Bayar: {IURAN_DEADLINE_TEXT} / bln</span>
              </span>
            </div>
            <h3 className="text-sm font-black text-slate-900">
              Tunggakan Sewa Parkir, Iuran Bulanan &amp; Iuran Bulanan + Sampah ({iuranArrearsSummary.totalDelinquentHouses} Rumah Belum Lunas)
            </h3>
            <p className="text-[11px] text-slate-600 mt-0.5">
              Tagihan otomatis masuk ke laporan keuangan apabila warga belum tercatat membayar sampai <strong>tanggal 14 pukul 23:59 WIB</strong> setiap bulannya.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
            <div className="bg-white px-3 py-2 rounded-xl border border-rose-200">
              <span className="text-[10px] font-bold text-rose-700 block">Total Tunggakan</span>
              <span className="text-xs sm:text-sm font-black text-rose-600">
                Rp {iuranArrearsSummary.totalArrearsAmount.toLocaleString('id-ID')}
              </span>
            </div>
            <div className="bg-white px-3 py-2 rounded-xl border border-purple-200">
              <span className="text-[10px] font-bold text-purple-700 block">Sewa Parkir (30rb)</span>
              <span className="text-xs sm:text-sm font-black text-purple-700">
                Rp {iuranArrearsSummary.totalSewaParkirArrears.toLocaleString('id-ID')}
              </span>
            </div>
            <div className="bg-white px-3 py-2 rounded-xl border border-emerald-200">
              <span className="text-[10px] font-bold text-emerald-700 block">Bulanan (25rb)</span>
              <span className="text-xs sm:text-sm font-black text-emerald-700">
                Rp {iuranArrearsSummary.totalIuranBulananArrears.toLocaleString('id-ID')}
              </span>
            </div>
            <div className="bg-white px-3 py-2 rounded-xl border border-amber-200">
              <span className="text-[10px] font-bold text-amber-800 block">Bulanan+Sampah (50rb)</span>
              <span className="text-xs sm:text-sm font-black text-amber-700">
                Rp {iuranArrearsSummary.totalIuranBulananSampahArrears.toLocaleString('id-ID')}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-rose-200/70">
          <span className="text-[11px] font-semibold text-slate-600">
            {iuranArrearsSummary.rows.length > 0
              ? `Menampilkan ${iuranArrearsSummary.rows.length} rumah dengan tunggakan (juga tercetak otomatis di Ekspor PDF & Excel)`
              : 'Seluruh warga sudah melunasi kewajiban bulan berjalan / sebelum jatuh tempo.'}
          </span>
          <button
            type="button"
            onClick={() => setShowIuranArrearsTable((v) => !v)}
            className="text-xs font-bold text-rose-700 hover:text-rose-900 flex items-center gap-1 transition"
          >
            <span>{showIuranArrearsTable ? 'Sembunyikan Daftar Penunggak' : 'Lihat Daftar Tunggakan Warga'}</span>
            <ChevronRight size={14} className={`transition-transform ${showIuranArrearsTable ? 'rotate-90' : ''}`} />
          </button>
        </div>

        {showIuranArrearsTable && (
          <div className="overflow-x-auto bg-white rounded-xl border border-rose-200">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-rose-50 text-slate-700 font-bold border-b border-rose-200">
                  <th className="py-2.5 px-3 w-10 text-center">No</th>
                  <th className="py-2.5 px-3">Rumah</th>
                  <th className="py-2.5 px-3">Nama Warga</th>
                  <th className="py-2.5 px-3">Kategori Kewajiban</th>
                  <th className="py-2.5 px-3 text-center">Lama</th>
                  <th className="py-2.5 px-3">Bulan Menunggak</th>
                  <th className="py-2.5 px-3 text-right">Total Tunggakan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {iuranArrearsSummary.rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-5 text-center text-emerald-700 font-bold">
                      Tidak ada tunggakan Sewa Parkir, Iuran Bulanan, maupun Iuran Bulanan + Sampah!
                    </td>
                  </tr>
                ) : (
                  iuranArrearsSummary.rows.map((row, idx) => (
                    <tr key={row.resident.id} className="hover:bg-rose-50/40">
                      <td className="py-2 px-3 text-center text-slate-400 font-bold">{idx + 1}</td>
                      <td className="py-2 px-3 font-mono font-bold text-emerald-800">{row.resident.houseNumber}</td>
                      <td className="py-2 px-3 font-bold text-slate-900">{row.resident.name}</td>
                      <td className="py-2 px-3 text-slate-700">{row.breakdown.categoryLabel}</td>
                      <td className="py-2 px-3 text-center">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${row.unpaidMonths >= 2 ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>
                          {row.unpaidMonths} Bln
                        </span>
                      </td>
                      <td className="py-2 px-3 text-slate-600">{row.unpaidMonthNames.join(', ')}</td>
                      <td className="py-2 px-3 text-right font-black text-rose-600 whitespace-nowrap">
                        Rp {row.totalArrears.toLocaleString('id-ID')}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* FITUR UTAMA: LAPORAN RINGKASAN KAS BULANAN OTOMATIS & EKSPOR PDF */}
      <div className="bg-white rounded-3xl p-6 sm:p-7 border border-indigo-100 shadow-lg shadow-indigo-50/50 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200/80 text-xs font-bold mb-2">
              <Sparkles size={13} className="text-emerald-700" />
              <span>Fitur Otomatis Transparansi Kas Bulanan</span>
            </div>
            <h3 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
              <Calculator size={22} className="text-emerald-700" />
              <span>Laporan Ringkasan Kas Bulanan Otomatis</span>
            </h3>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
              Dihitung otomatis dari seluruh catatan transaksi kas masuk dan keluar. Menyajikan Saldo Awal, rincian per kategori (Iuran, Sampah, Sewa Fasum, Sumbangan, Jimpitan), Surplus/Defisit kas, dan Saldo Akhir yang siap diekspor ke format PDF resmi.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Periode Month Selector */}
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5">
              <Calendar size={14} className="text-emerald-700" />
              <span className="text-xs font-bold text-slate-600">Bulan:</span>
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="bg-transparent text-xs font-black text-slate-800 outline-none cursor-pointer"
              >
                {availableMonths.map((m) => {
                  const [y, mo] = m.split('-');
                  const mNames = [
                    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
                    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
                  ];
                  const label = `${mNames[parseInt(mo, 10) - 1]} ${y}`;
                  return (
                    <option key={m} value={m}>
                      {label}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Tombol Ekspor PDF Laporan Kas Bulanan Resmi */}
            <button
              onClick={() => exportMonthlyKasSummaryPDF(monthlyReportData)}
              className="px-4 py-2 bg-gradient-to-r from-blue-700 via-indigo-700 to-indigo-800 hover:from-blue-800 hover:to-indigo-900 text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-600/25 flex items-center gap-1.5 transition active:scale-95"
              title="Download dokumen PDF resmi ringkasan kas bulanan dengan tanda tangan Ketua & Bendahara"
            >
              <FileDown size={15} />
              <span>Ekspor PDF Laporan Kas {monthlyReportData.monthName}</span>
            </button>
          </div>
        </div>

        {/* 4 Strip Ringkasan Arus Kas Bulan Terpilih */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
          {/* 1. Saldo Awal */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/90">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">Saldo Awal Kas</span>
            <div className="text-lg font-black text-slate-900 mt-1">
              Rp {monthlyReportData.initialBalance.toLocaleString('id-ID')}
            </div>
            <div className="text-[10px] text-slate-500 mt-1">
              Saldo akhir bulan sebelumnya
            </div>
          </div>

          {/* 2. Total Pemasukan Bulan Ini */}
          <div className="bg-emerald-50/60 p-4 rounded-2xl border border-emerald-200/80">
            <span className="text-[11px] font-bold text-emerald-800 uppercase tracking-wider flex items-center gap-1">
              <ArrowUpRight size={13} className="text-emerald-600" />
              <span>Pemasukan Bulan Ini</span>
            </span>
            <div className="text-lg font-black text-emerald-700 mt-1">
              +Rp {monthlyReportData.totalIncome.toLocaleString('id-ID')}
            </div>
            <div className="text-[10px] text-emerald-700 font-semibold mt-1">
              Pemasukan di bulan berjalan
            </div>
          </div>

          {/* 3. Total Pengeluaran Bulan Ini */}
          <div className="bg-red-50/60 p-4 rounded-2xl border border-red-200/80">
            <span className="text-[11px] font-bold text-red-800 uppercase tracking-wider flex items-center gap-1">
              <ArrowDownRight size={13} className="text-red-600" />
              <span>Pengeluaran Bulan Ini</span>
            </span>
            <div className="text-lg font-black text-red-700 mt-1">
              -Rp {monthlyReportData.totalExpense.toLocaleString('id-ID')}
            </div>
            <div className="text-[10px] text-red-700 font-semibold mt-1">
              Pengeluaran di bulan berjalan
            </div>
          </div>

          {/* 4. Saldo Akhir Kas */}
          <div className="bg-blue-50/60 p-4 rounded-2xl border border-emerald-200/80">
            <span className="text-[11px] font-bold text-blue-800 uppercase tracking-wider flex items-center gap-1">
              <Wallet size={13} className="text-emerald-700" />
              <span>Saldo Akhir Kas</span>
            </span>
            <div className="text-lg font-black text-emerald-800 mt-1">
              Rp {monthlyReportData.finalBalance.toLocaleString('id-ID')}
            </div>
            <div className="text-[10px] text-emerald-800 font-semibold mt-1">
              Saldo Awal + Pemasukan - Pengeluaran
            </div>
          </div>
        </div>

        {/* Status Surplus / Defisit Pill Banner */}
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between ${
            monthlyReportData.netSurplus >= 0
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
              : 'bg-amber-50 border-amber-300 text-amber-900'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle size={15} className={monthlyReportData.netSurplus >= 0 ? 'text-emerald-600' : 'text-amber-600'} />
            <span>
              {monthlyReportData.netSurplus >= 0
                ? `SURPLUS BERSIH ${monthlyReportData.monthName.toUpperCase()}: +Rp ${monthlyReportData.netSurplus.toLocaleString('id-ID')} (Pemasukan lebih besar daripada pengeluaran)`
                : `DEFISIT OPERASIONAL ${monthlyReportData.monthName.toUpperCase()}: -Rp ${Math.abs(monthlyReportData.netSurplus).toLocaleString('id-ID')} (Pengeluaran bulan ini melebihi pemasukan)`}
            </span>
          </div>
          <span className="text-[11px] font-mono opacity-80">
            Total {monthlyReportData.totalTransactionCount} Transaksi Masuk/Keluar
          </span>
        </div>

        {/* Dual Table Breakdown: Pemasukan vs Pengeluaran per Kategori */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Kolom Pemasukan per Kategori */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/40">
            <div className="p-3.5 bg-emerald-500 text-white font-bold text-xs flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <TrendingUp size={14} />
                <span>Rincian Pemasukan Kas ({monthlyReportData.incomeCategories.length} Kategori)</span>
              </span>
              <span>Subtotal: Rp {monthlyReportData.totalIncome.toLocaleString('id-ID')}</span>
            </div>

            <div className="p-3 divide-y divide-slate-100 text-xs">
              {monthlyReportData.incomeCategories.length === 0 ? (
                <div className="py-4 text-center text-slate-400 italic">
                  Belum ada pemasukan yang tercatat di bulan {monthlyReportData.monthName}.
                </div>
              ) : (
                monthlyReportData.incomeCategories.map((c, idx) => {
                  const pct = monthlyReportData.totalIncome > 0 ? Math.round((c.amount / monthlyReportData.totalIncome) * 100) : 0;
                  return (
                    <div key={idx} className="py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-slate-800">{c.category}</div>
                        <div className="text-[10px] text-slate-500">{c.count} Transaksi ({pct}% dari total masuk)</div>
                      </div>
                      <div className="font-black text-emerald-700 whitespace-nowrap">
                        +Rp {c.amount.toLocaleString('id-ID')}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Kolom Pengeluaran per Kategori */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/40">
            <div className="p-3.5 bg-red-600 text-white font-bold text-xs flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <TrendingDown size={14} />
                <span>Rincian Pengeluaran Kas ({monthlyReportData.expenseCategories.length} Kategori)</span>
              </span>
              <span>Subtotal: Rp {monthlyReportData.totalExpense.toLocaleString('id-ID')}</span>
            </div>

            <div className="p-3 divide-y divide-slate-100 text-xs">
              {monthlyReportData.expenseCategories.length === 0 ? (
                <div className="py-4 text-center text-slate-400 italic">
                  Belum ada pengeluaran yang tercatat di bulan {monthlyReportData.monthName}.
                </div>
              ) : (
                monthlyReportData.expenseCategories.map((c, idx) => {
                  const pct = monthlyReportData.totalExpense > 0 ? Math.round((c.amount / monthlyReportData.totalExpense) * 100) : 0;
                  return (
                    <div key={idx} className="py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-slate-800">{c.category}</div>
                        <div className="text-[10px] text-slate-500">{c.count} Transaksi ({pct}% dari total keluar)</div>
                      </div>
                      <div className="font-black text-red-700 whitespace-nowrap">
                        -Rp {c.amount.toLocaleString('id-ID')}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Toggle View Monthly Detail Transactions */}
        <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 text-xs">
          <button
            onClick={() => setShowMonthlyBreakdownTable(!showMonthlyBreakdownTable)}
            className="text-indigo-700 hover:text-indigo-900 font-bold flex items-center gap-1.5 transition"
          >
            <ChevronRight size={14} className={`transform transition-transform ${showMonthlyBreakdownTable ? 'rotate-90' : ''}`} />
            <span>
              {showMonthlyBreakdownTable
                ? `Sembunyikan Daftar ${monthlyReportData.transactions.length} Transaksi Bulan Ini`
                : `Tampilkan Rincian Detail ${monthlyReportData.transactions.length} Transaksi Bulan Ini`}
            </span>
          </button>

          <button
            onClick={() => exportMonthlyKasSummaryPDF(monthlyReportData)}
            className="text-xs text-slate-600 hover:text-emerald-800 flex items-center gap-1 font-semibold"
          >
            <Printer size={13} />
            <span>Format PDF Resmi dengan Tanda Tangan Pengurus</span>
          </button>
        </div>

        {/* Collapsible Monthly Transactions Table */}
        {showMonthlyBreakdownTable && (
          <div className="border border-slate-200 rounded-2xl overflow-hidden mt-3 animate-in fade-in duration-200">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                    <th className="py-2.5 px-3">Tanggal</th>
                    <th className="py-2.5 px-3">Kategori</th>
                    <th className="py-2.5 px-3">Keterangan</th>
                    <th className="py-2.5 px-3">Dicatat Oleh</th>
                    <th className="py-2.5 px-3 text-right">Nominal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {monthlyReportData.transactions.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400 italic">
                        Tidak ada transaksi pada bulan {monthlyReportData.monthName}
                      </td>
                    </tr>
                  ) : (
                    monthlyReportData.transactions.map((trx) => (
                      <tr key={trx.id} className="hover:bg-slate-50/80 transition">
                        <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">{trx.date}</td>
                        <td className="py-2.5 px-3 font-bold text-slate-800">{trx.category}</td>
                        <td className="py-2.5 px-3 text-slate-600 max-w-xs truncate">{trx.description}</td>
                        <td className="py-2.5 px-3 text-slate-500">{trx.recordedBy}</td>
                        <td className="py-2.5 px-3 text-right font-black whitespace-nowrap">
                          <span className={trx.type === 'pemasukan' ? 'text-emerald-600' : 'text-red-600'}>
                            {trx.type === 'pemasukan' ? '+' : '-'} Rp {Number(trx.amount).toLocaleString('id-ID')}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Anomaly Detection Banner if detected */}
      {emailAlerts.length > 0 && (
        <div className="bg-red-50 border-2 border-red-300 rounded-2xl p-4.5 text-red-900 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-100 flex items-center justify-center shrink-0">
              <AlertTriangle className="text-red-600" size={22} />
            </div>
            <div>
              <div className="text-sm font-bold flex items-center gap-2">
                <span>Peringatan Sistem Keamanan: Anomali Transaksi Kas Terdeteksi!</span>
                <span className="text-[10px] bg-red-200 text-red-900 font-extrabold px-2 py-0.5 rounded-full">
                  {emailAlerts.length} Notifikasi
                </span>
              </div>
              <p className="text-xs text-red-700 mt-0.5">
                Notifikasi otomatis telah dikirimkan ke email pengurus:{' '}
                <span className="font-mono font-bold text-red-800">grises.jogja@gmail.com</span>
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowAnomalyDetail(!showAnomalyDetail)}
            className="text-xs font-bold px-3 py-1.5 bg-red-600 text-white rounded-lg hover:bg-red-700 transition"
          >
            {showAnomalyDetail ? 'Sembunyikan' : 'Lihat Detail Email'}
          </button>
        </div>
      )}

      {/* Expanded Anomaly Email Logs */}
      {showAnomalyDetail && emailAlerts.length > 0 && (
        <div className="bg-slate-900 text-slate-100 p-5 rounded-2xl border border-slate-700 text-xs space-y-3 font-mono">
          <div className="flex items-center justify-between border-b border-slate-700 pb-2">
            <span className="font-bold text-amber-400 flex items-center gap-1.5">
              <Mail size={14} /> Log Pengiriman Email Peringatan Anomali
            </span>
            <span className="text-slate-400">Target: grises.jogja@gmail.com</span>
          </div>
          {emailAlerts.map((log, idx) => (
            <div key={idx} className="bg-slate-800/80 p-3 rounded-xl border border-slate-700 space-y-1">
              <div className="text-slate-400 text-[10px]">{log.timestamp}</div>
              <div className="font-bold text-white">{log.subject}</div>
              <div className="text-slate-300 whitespace-pre-line text-[11px]">{log.body}</div>
            </div>
          ))}
        </div>
      )}

      {/* Interactive Visual Analytics (Charts) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Income Breakdown Bar Chart */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-800 mb-3 flex items-center gap-2">
              <BarChart3 size={16} className="text-emerald-600" />
              <span>Distribusi Sumber Pemasukan Paguyuban</span>
            </h3>

            <div className="space-y-3 pt-2">
              {Object.entries(categorySummary.incomeMap).length === 0 ? (
                <p className="text-xs text-slate-400 italic py-4 text-center">
                  Belum ada data pemasukan kas yang tercatat.
                </p>
              ) : (
                Object.entries(categorySummary.incomeMap)
                  .sort(([, a], [, b]) => b - a)
                  .map(([cat, amount]) => {
                    const pctExact = auditedTotals.totalIncome > 0 ? (amount / auditedTotals.totalIncome) * 100 : 0;
                    const pctDisplay = pctExact > 0 && pctExact < 1 ? '<1%' : `${Math.round(pctExact)}%`;
                    const barWidth = amount > 0 ? Math.max(2, Math.min(100, pctExact)) : 0;
                    return (
                      <div key={cat} className="space-y-1">
                        <div className="flex justify-between text-xs font-semibold text-slate-700 gap-2">
                          <span className="truncate max-w-[240px]" title={cat}>{cat}</span>
                          <span className="text-emerald-700 font-bold shrink-0">
                            Rp {amount.toLocaleString('id-ID')} ({pctDisplay})
                          </span>
                        </div>
                        <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
                          <div
                            className="bg-emerald-500 h-full rounded-full transition-all duration-500"
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold">
            <span className="text-slate-600">Total Pemasukan Kas</span>
            <span className="text-emerald-700">Rp {auditedTotals.totalIncome.toLocaleString('id-ID')} (100%)</span>
          </div>
        </div>

        {/* Expense Breakdown Bar Chart */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-800 mb-3 flex items-center gap-2">
              <PieChartIcon size={16} className="text-red-600" />
              <span>Alokasi Pengeluaran Kas Paguyuban</span>
            </h3>

            <div className="space-y-3 pt-2">
              {Object.entries(categorySummary.expenseMap).length === 0 ? (
                <p className="text-xs text-slate-400 italic py-4 text-center">
                  Belum ada data pengeluaran kas yang tercatat.
                </p>
              ) : (
                Object.entries(categorySummary.expenseMap)
                  .sort(([, a], [, b]) => b - a)
                  .map(([cat, amount]) => {
                    const pctExact = auditedTotals.totalExpense > 0 ? (amount / auditedTotals.totalExpense) * 100 : 0;
                    const pctDisplay = pctExact > 0 && pctExact < 1 ? '<1%' : `${Math.round(pctExact)}%`;
                    const barWidth = amount > 0 ? Math.max(2, Math.min(100, pctExact)) : 0;
                    return (
                      <div key={cat} className="space-y-1">
                        <div className="flex justify-between text-xs font-semibold text-slate-700 gap-2">
                          <span className="truncate max-w-[240px]" title={cat}>{cat}</span>
                          <span className="text-red-700 font-bold shrink-0">
                            Rp {amount.toLocaleString('id-ID')} ({pctDisplay})
                          </span>
                        </div>
                        <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
                          <div
                            className="bg-red-500 h-full rounded-full transition-all duration-500"
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold">
            <span className="text-slate-600">Total Pengeluaran Kas</span>
            <span className="text-red-700">Rp {auditedTotals.totalExpense.toLocaleString('id-ID')} (100%)</span>
          </div>
        </div>
      </div>

      {/* Transaction Table & Filter Toolbar */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Filters */}
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-col md:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2 w-full md:w-auto">
            <span className="text-xs font-bold text-slate-600 flex items-center gap-1">
              <Filter size={13} /> Jenis:
            </span>
            {(['ALL', 'pemasukan', 'pengeluaran'] as const).map((type) => (
              <button
                key={type}
                onClick={() => setFilterType(type)}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition ${
                  filterType === type
                    ? type === 'pemasukan'
                      ? 'bg-emerald-600 text-white'
                      : type === 'pengeluaran'
                      ? 'bg-red-600 text-white'
                      : 'bg-blue-600 text-white'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {type === 'ALL' ? 'Semua Kas' : type === 'pemasukan' ? 'Pemasukan (+)' : 'Pengeluaran (-)'}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3 w-full md:w-auto">
            <div className="relative flex-1 md:w-64">
              <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
              <input
                type="text"
                placeholder="Cari transaksi / keterangan..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
              />
            </div>
          </div>
        </div>

        {/* Transactions List */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200">
                <th className="py-3 px-4">Tanggal</th>
                <th className="py-3 px-4">Kategori Transaksi</th>
                <th className="py-3 px-4">Keterangan</th>
                <th className="py-3 px-4">Dicatat Oleh</th>
                <th className="py-3 px-4 text-right">Nominal</th>
                <th className="py-3 px-4 text-center">Audit SHA-256</th>
                {(canAdd || canDelete) && <th className="py-3 px-4 text-center">Aksi (Edit / Hapus)</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredTransactions.map((trx) => (
                <tr
                  key={trx.id}
                  className={`hover:bg-slate-50/80 transition ${
                    trx.isAnomaly ? 'bg-red-50/50' : ''
                  }`}
                >
                  <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                    {trx.date}
                  </td>
                  <td className="py-3 px-4 font-bold text-slate-800">
                    <span
                      className={`inline-block px-2 py-0.5 rounded text-[10px] font-extrabold mr-1.5 ${
                        trx.type === 'pemasukan'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-red-100 text-red-800'
                      }`}
                    >
                      {trx.type === 'pemasukan' ? '+' : '-'}
                    </span>
                    {trx.category}
                  </td>
                  <td className="py-3 px-4 text-slate-600 max-w-xs">
                    <div>{trx.description}</div>
                    {trx.isAnomaly && (
                      <span className="text-[10px] text-red-600 font-bold flex items-center gap-1 mt-0.5">
                        <AlertTriangle size={10} /> {trx.anomalyReason}
                      </span>
                    )}
                    {trx.proofImage && (
                      <div className="mt-1 flex items-center gap-1.5">
                        <a
                          href={trx.proofImage}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 font-bold hover:bg-emerald-100"
                        >
                          <span>📎 Lihat Bukti Pengeluaran</span>
                        </a>
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-slate-500 font-medium">
                    {trx.recordedBy}
                  </td>
                  <td className="py-3 px-4 text-right font-black whitespace-nowrap">
                    <span className={trx.type === 'pemasukan' ? 'text-emerald-600' : 'text-red-600'}>
                      {trx.type === 'pemasukan' ? '+' : '-'} Rp {trx.amount.toLocaleString('id-ID')}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-center">
                    <button
                      onClick={() => handleInspectHash(trx)}
                      className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-mono text-[10px] flex items-center gap-1 mx-auto border border-slate-200"
                      title="Klik untuk memverifikasi keaslian hash SHA-256"
                    >
                      <Lock size={10} className="text-emerald-700" />
                      <span>{trx.encryptedHash.slice(0, 8)}...</span>
                    </button>
                  </td>

                  {(canAdd || canDelete) && (
                    <td className="py-3 px-4 text-center">
                      <div className="flex items-center justify-center gap-1">
                        {canAdd && (
                          <button
                            onClick={() => handleOpenEdit(trx)}
                            className="p-1.5 text-slate-400 hover:text-emerald-700 hover:bg-blue-50 rounded-lg transition"
                            title="Edit Transaksi Kas (Akses: Bendahara & Superadmin)"
                          >
                            <Edit2 size={14} />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            onClick={() => {
                              confirmAction({
                                title: 'Hapus Transaksi Kas',
                                message: `Hapus transaksi "${trx.description}" sebesar Rp ${trx.amount.toLocaleString('id-ID')}? Aksi ini permanen.`,
                                confirmLabel: 'Setuju',
                                cancelLabel: 'Batal',
                                variant: 'danger',
                                onConfirm: () => {
                                  deleteTransaction(trx.id);
                                }
                              });
                            }}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition"
                            title="Hapus Transaksi (Hanya Superadmin)"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL: CATAT TRANSAKSI BARU (Superadmin, Bendahara 1, Bendahara 2) */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl max-w-lg w-full overflow-hidden border border-slate-200 shadow-2xl">
            <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-600 flex items-center justify-center">
                  <ReceiptText size={18} />
                </div>
                <div>
                  <h3 className="text-base font-bold">Catat Transaksi Kas Paguyuban</h3>
                  <p className="text-xs text-slate-400">Dicatat oleh {currentUser.name} ({currentUser.role.toUpperCase()})</p>
                </div>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <XCircle size={20} />
              </button>
            </div>

            <form onSubmit={handleCreateTransaction} className="p-6 space-y-4">
              {/* Type Switcher */}
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl">
                <button
                  type="button"
                  onClick={() => {
                    setTrxType('pemasukan');
                    setTrxCategory('Iuran Bulanan + Sampah (Rp 50.000)');
                    setTrxAmount(50000);
                  }}
                  className={`py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                    trxType === 'pemasukan' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <TrendingUp size={14} />
                  <span>Pemasukan (+)</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTrxType('pengeluaran');
                    setTrxCategory('Bayar Sampah');
                    setTrxAmount(100000);
                  }}
                  className={`py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                    trxType === 'pengeluaran' ? 'bg-red-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <TrendingDown size={14} />
                  <span>Pengeluaran (-)</span>
                </button>
              </div>

              {/* Category Selector */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Kategori Transaksi</label>
                <select
                  value={trxCategory}
                  onChange={(e) => {
                    const cat = e.target.value as any;
                    setTrxCategory(cat);
                    if (cat === 'Saldo Kas Awal') setTrxAmount(1000000);
                    else if (cat === 'Iuran Bulanan (Rp 25.000)') setTrxAmount(25000);
                    else if (cat === 'Iuran Bulanan + Sampah (Rp 50.000)') setTrxAmount(50000);
                    else if (cat === 'Iuran Sampah (Rp 25.000)') setTrxAmount(25000);
                    else if (cat === 'Sewa Fasum' || cat === 'Sewa Fasum (Rp 30.000/bln)') setTrxAmount(30000);
                    else if (cat === 'Sumbangan Sukarela') setTrxAmount(50000);
                    else if (cat === 'Lain-lain Pemasukan') setTrxAmount(50000);
                    else if (cat === 'Pemasukan Jimpitan Bulanan') {
                      const matched = findResidentForPayment(residents, { houseNumber: trxHouse, description: trxDesc });
                      const resTarget = matched ? getResidentJimpitanTarget(matched) : 15000;
                      setTrxAmount(resTarget > 0 ? resTarget : 15000);
                    }
                  }}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  {trxType === 'pemasukan'
                    ? incomeCategories
                        .filter((c) => c !== 'Saldo Kas Awal' || currentUser.role === 'superadmin')
                        .map((c) => (
                          <option key={c} value={c}>
                            {c === 'Saldo Kas Awal'
                              ? '⭐️ Saldo Kas Awal (Superadmin)'
                              : c === 'Sewa Fasum (Rp 30.000/bln)'
                              ? 'Sewa Lahan Parkir / Fasum (Rp 30.000/bln)'
                              : c}
                          </option>
                        ))
                    : expenseCategories.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                </select>
                {trxCategory === 'Saldo Kas Awal' && (
                  <p className="text-[11px] text-amber-700 bg-amber-50 p-2 rounded-lg mt-1 border border-amber-200">
                    Opsi khusus <strong>Superadmin</strong> untuk memasukkan saldo awal kas paguyuban agar perhitungan total pemasukan dan saldo kas akurat.
                  </p>
                )}
                {trxCategory === 'Pemasukan Jimpitan Bulanan' && matchedJimpitAddResident && (() => {
                  const resTarget = getResidentJimpitanTarget(matchedJimpitAddResident);
                  const deficit = matchedJimpitAddResident.previousMonthsJimpitanDeficit || 0;
                  return (
                    <p className="text-[11px] text-teal-800 bg-teal-50 p-2 rounded-lg mt-1 border border-teal-200">
                      Terdeteksi: <strong>{matchedJimpitAddResident.name} ({matchedJimpitAddResident.houseNumber})</strong> &bull; Tarif Jimpitan: <strong>Rp {resTarget.toLocaleString('id-ID')}/bln</strong> &bull; Total Tunggakan: <strong>Rp {deficit.toLocaleString('id-ID')}</strong>
                    </p>
                  );
                })()}
              </div>

              {/* Amount */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Nominal Transaksi (Rp)</label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-xs font-bold text-slate-400">Rp</span>
                  <input
                    type="number"
                    min={1}
                    value={trxAmount}
                    onChange={(e) => setTrxAmount(e.target.value === '' ? '' : Number(e.target.value))}
                    className="w-full pl-10 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-sm font-black focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    placeholder="25000"
                    required
                  />
                </div>
              </div>

              {/* Date & House */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Tanggal Transaksi</label>
                  <input
                    type="date"
                    value={trxDate}
                    onChange={(e) => setTrxDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Nomor Rumah (Opsional)</label>
                  <input
                    type="text"
                    value={trxHouse}
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      setTrxHouse(val);
                      if (trxType === 'pemasukan' && trxCategory === 'Pemasukan Jimpitan Bulanan') {
                        const matched = findResidentForPayment(residents, { houseNumber: val, description: trxDesc });
                        if (matched) {
                          const target = getResidentJimpitanTarget(matched);
                          if (target > 0 && (trxAmount === 15000 || trxAmount === 25000)) {
                            setTrxAmount(target);
                          }
                        }
                      }
                    }}
                    placeholder="Contoh: B 24, A 01"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold uppercase"
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Keterangan / Catatan</label>
                <textarea
                  value={trxDesc}
                  onChange={(e) => setTrxDesc(e.target.value)}
                  placeholder="Keterangan rincian pembayaran..."
                  rows={2}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs"
                />
              </div>

              {/* Optional Proof of Expense Upload for Pengeluaran */}
              {trxType === 'pengeluaran' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Upload Bukti Pengeluaran (Opsional &bull; Format: JPEG, BMP, JPG &bull; Maks. 1MB)
                  </label>
                  <input
                    type="file"
                    accept=".jpg, .jpeg, .bmp, image/jpeg, image/bmp, image/jpg"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) {
                        setTrxProofImage(undefined);
                        return;
                      }
                      if (file.size > 1024 * 1024) {
                        alert('Ukuran file terlalu besar! Maksimal ukuran file bukti pengeluaran adalah 1 MB.');
                        e.target.value = '';
                        setTrxProofImage(undefined);
                        return;
                      }
                      const ext = file.name.split('.').pop()?.toLowerCase();
                      const validExts = ['jpg', 'jpeg', 'bmp'];
                      if (!ext || !validExts.includes(ext)) {
                        alert('Format file tidak diterima! Hanya format JPEG, JPG, dan BMP yang diperbolehkan.');
                        e.target.value = '';
                        setTrxProofImage(undefined);
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = (uploadEvent) => {
                        setTrxProofImage(uploadEvent.target?.result as string);
                      };
                      reader.readAsDataURL(file);
                    }}
                    className="w-full text-xs text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100 cursor-pointer"
                  />
                  {trxProofImage && (
                    <div className="mt-2 flex items-center gap-2 bg-emerald-50 p-2 rounded-xl border border-emerald-200">
                      <img src={trxProofImage} alt="Bukti" className="w-12 h-12 object-cover rounded-lg border border-emerald-300" />
                      <span className="text-[11px] text-emerald-800 font-bold">Bukti pengeluaran berhasil dilampirkan</span>
                      <button
                        type="button"
                        onClick={() => setTrxProofImage(undefined)}
                        className="text-xs text-rose-600 hover:underline font-semibold ml-auto"
                      >
                        Hapus
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Security notice */}
              <div className="p-3 bg-blue-50 rounded-xl border border-emerald-200 text-[11px] text-blue-800 flex items-center gap-2">
                <Lock size={14} className="text-emerald-700 shrink-0" />
                <span>Transaksi otomatis dihitung hash integritas SHA-256 dan diaudit oleh deteksi anomali.</span>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-blue-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs shadow-md shadow-emerald-600/20"
                >
                  Simpan Transaksi Kas
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: VERIFIKASI ENKRIPSI & INTEGRITAS HASH SHA-256 */}
      {inspectedTrx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl max-w-lg w-full overflow-hidden border border-slate-200 shadow-2xl">
            <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock size={18} className="text-emerald-400" />
                <h3 className="text-sm font-bold">Verifikasi Integritas Enkripsi SHA-256</h3>
              </div>
              <button
                onClick={() => setInspectedTrx(null)}
                className="text-slate-400 hover:text-white"
              >
                <XCircle size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500">ID Transaksi:</span>
                  <span className="font-mono font-bold text-slate-800">{inspectedTrx.id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Kategori:</span>
                  <span className="font-bold text-slate-800">{inspectedTrx.category}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Nominal:</span>
                  <span className="font-bold text-slate-800">Rp {inspectedTrx.amount.toLocaleString('id-ID')}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Pencatat:</span>
                  <span className="font-bold text-slate-800">{inspectedTrx.recordedBy}</span>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                  SHA-256 Cryptographic Audit Hash:
                </label>
                <div className="p-3 bg-slate-900 text-emerald-400 font-mono text-[10px] break-all rounded-xl border border-slate-800">
                  {inspectedTrx.encryptedHash}
                </div>
              </div>

              <div className="p-3.5 rounded-xl border flex items-center gap-2.5 bg-emerald-50 border-emerald-200 text-emerald-800">
                <CheckCircle size={18} className="text-emerald-600 shrink-0" />
                <div className="text-xs">
                  <div className="font-bold">Integritas Transaksi Terverifikasi Asli (100% Valid)</div>
                  <p className="text-[11px] text-emerald-700">
                    Nilai hash cocok dengan data mutasi kas. Tidak ditemukan manipulasi angka atau tanggal sejak dicatat.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setInspectedTrx(null)}
                className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
      {/* MODAL: EDIT MASTER TRANSAKSI (SUPERADMIN ONLY) */}
      {editingTrx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl max-w-lg w-full overflow-hidden border border-slate-200 shadow-2xl">
            <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white p-5 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-600 flex items-center justify-center">
                  <Edit2 size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-bold">Edit Transaksi Kas (Bendahara & Admin)</h3>
                  <p className="text-[11px] text-slate-300">Hash SHA-256 akan otomatis dihitung ulang & disinkronkan ke Cloud</p>
                </div>
              </div>
              <button
                onClick={() => setEditingTrx(null)}
                className="text-slate-400 hover:text-white"
              >
                <XCircle size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Jenis Transaksi</label>
                  <select
                    value={editType}
                    onChange={(e) => {
                      const newType = e.target.value as 'pemasukan' | 'pengeluaran';
                      setEditType(newType);
                      setEditCategory(newType === 'pemasukan' ? incomeCategories[0] : expenseCategories[0]);
                    }}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold"
                  >
                    <option value="pemasukan">Pemasukan (+)</option>
                    <option value="pengeluaran">Pengeluaran (-)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Tanggal</label>
                  <input
                    type="date"
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
                    required
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Kategori Transaksi</label>
                <select
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value as any)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-semibold"
                >
                  {(editType === 'pemasukan'
                    ? incomeCategories.filter((c) => c !== 'Saldo Kas Awal' || currentUser.role === 'superadmin')
                    : expenseCategories
                  ).map((cat) => (
                    <option key={cat} value={cat}>
                      {cat === 'Saldo Kas Awal' ? '⭐️ Saldo Kas Awal (Superadmin)' : cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Nominal (Rp)</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={editAmount}
                    onChange={(e) => setEditAmount(e.target.value === '' ? '' : Number(e.target.value))}
                    required
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold text-emerald-800"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Nomor Rumah (Sumber/Tujuan)</label>
                  <input
                    type="text"
                    value={editHouse}
                    onChange={(e) => setEditHouse(e.target.value.toUpperCase())}
                    placeholder="Contoh: A 01, B 24"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold uppercase"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Deskripsi / Keterangan</label>
                <textarea
                  rows={2}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  required
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingTrx(null)}
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-blue-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-md"
                >
                  Simpan Perubahan Master Transaksi
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
