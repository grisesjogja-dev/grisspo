import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import { Transaction, JimpitDailyReport, Resident } from '../types';
import { getResidentJimpitanTarget, getResidentMonthlyFee, getResidentUnpaidMonthsCount } from './security';
import { MonthlyJimpitanSnapshot } from './jimpitan';
import { PaguyubanIuranArrearsSummary, getResidentIuranBreakdown } from './iuran';

/**
 * Export Financial Transactions to clean PDF
 */
export function exportFinanceToPDF(
  transactions: Transaction[],
  periodTitle: string,
  totalIncome: number,
  totalExpense: number,
  currentBalance: number,
  arrearsSummary?: PaguyubanIuranArrearsSummary
) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 297mm

  // Header
  doc.setFillColor(30, 58, 138); // Blue 900
  doc.rect(0, 0, pageWidth, 28, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text('GRISSPO - LAPORAN KEUANGAN PAGUYUBAN (RESPONSIF)', pageWidth / 2, 12, { align: 'center' });

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text('Perumahan Griya Sedayu Selaras 1 - Bantul, D.I. Yogyakarta', pageWidth / 2, 18, { align: 'center' });
  doc.text(`Periode Laporan: ${periodTitle} | Dicetak: ${new Date().toLocaleDateString('id-ID')}`, pageWidth / 2, 23, { align: 'center' });

  // Summary Cards (3 cards across landscape width: 85mm each)
  doc.setTextColor(30, 41, 59);
  doc.setFontSize(10);
  let y = 36;
  const cardW = 85;

  // Box 1: Total Pemasukan
  doc.setFillColor(240, 253, 244);
  doc.rect(14, y, cardW, 18, 'F');
  doc.setDrawColor(34, 197, 94);
  doc.rect(14, y, cardW, 18, 'D');
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(22, 101, 52);
  doc.text('TOTAL PEMASUKAN', 18, y + 6);
  doc.setFontSize(11);
  doc.text(`Rp ${totalIncome.toLocaleString('id-ID')}`, 18, y + 13);

  // Box 2: Total Pengeluaran
  doc.setFontSize(10);
  doc.setFillColor(254, 242, 242);
  doc.rect(14 + cardW + 8, y, cardW, 18, 'F');
  doc.setDrawColor(239, 68, 68);
  doc.rect(14 + cardW + 8, y, cardW, 18, 'D');
  doc.setTextColor(153, 27, 27);
  doc.text('TOTAL PENGELUARAN', 14 + cardW + 12, y + 6);
  doc.setFontSize(11);
  doc.text(`Rp ${totalExpense.toLocaleString('id-ID')}`, 14 + cardW + 12, y + 13);

  // Box 3: Saldo Kas Saat Ini
  doc.setFontSize(10);
  doc.setFillColor(239, 246, 255);
  doc.rect(14 + (cardW + 8) * 2, y, cardW, 18, 'F');
  doc.setDrawColor(59, 130, 246);
  doc.rect(14 + (cardW + 8) * 2, y, cardW, 18, 'D');
  doc.setTextColor(30, 64, 175);
  doc.text('SALDO KAS BERSIH', 14 + (cardW + 8) * 2 + 4, y + 6);
  doc.setFontSize(11);
  doc.text(`Rp ${currentBalance.toLocaleString('id-ID')}`, 14 + (cardW + 8) * 2 + 4, y + 13);

  // Table Header
  y = 62;
  doc.setFillColor(241, 245, 249);
  doc.rect(14, y, pageWidth - 28, 8, 'F');
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(51, 65, 85);

  doc.text('No', 16, y + 5.5);
  doc.text('Tanggal', 28, y + 5.5);
  doc.text('Kategori', 55, y + 5.5);
  doc.text('Keterangan', 102, y + 5.5);
  doc.text('Tipe', 215, y + 5.5);
  doc.text('Nominal (Rp)', pageWidth - 16, y + 5.5, { align: 'right' });

  y += 10;
  doc.setFont('helvetica', 'normal');

  transactions.forEach((trx, idx) => {
    const descLines = doc.splitTextToSize(trx.description, 110);
    const catLines = doc.splitTextToSize(trx.category, 42);
    const lineCount = Math.max(1, descLines.length, catLines.length);
    const rowHeight = lineCount * 5 + 4;

    if (y + rowHeight > 185) {
      doc.addPage();
      y = 20;
      doc.setFillColor(241, 245, 249);
      doc.rect(14, y, pageWidth - 28, 8, 'F');
      doc.setFontSize(9);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(51, 65, 85);
      doc.text('No', 16, y + 5.5);
      doc.text('Tanggal', 28, y + 5.5);
      doc.text('Kategori', 55, y + 5.5);
      doc.text('Keterangan', 102, y + 5.5);
      doc.text('Tipe', 215, y + 5.5);
      doc.text('Nominal (Rp)', pageWidth - 16, y + 5.5, { align: 'right' });
      y += 10;
      doc.setFont('helvetica', 'normal');
    }

    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(String(idx + 1), 16, y + 4);
    doc.text(trx.date, 28, y + 4);

    catLines.forEach((line: string, li: number) => {
      doc.text(line, 55, y + 4 + (li * 4.5));
    });

    descLines.forEach((line: string, li: number) => {
      doc.text(line, 102, y + 4 + (li * 4.5));
    });

    if (trx.type === 'pemasukan') {
      doc.setTextColor(22, 163, 74);
      doc.text('Masuk (+)', 215, y + 4);
    } else {
      doc.setTextColor(220, 38, 38);
      doc.text('Keluar (-)', 215, y + 4);
    }

    doc.setFont('helvetica', 'bold');
    doc.text(`Rp ${trx.amount.toLocaleString('id-ID')}`, pageWidth - 16, y + 4, { align: 'right' });
    doc.setFont('helvetica', 'normal');

    // Subtle line
    doc.setDrawColor(241, 245, 249);
    doc.line(14, y + rowHeight - 2, pageWidth - 14, y + rowHeight - 2);

    y += rowHeight;
  });

  // Section Tunggakan Warga (Sewa Parkir, Iuran Bulanan, Iuran Bulanan + Sampah)
  if (arrearsSummary) {
    if (y > 145) {
      doc.addPage();
      y = 20;
    } else {
      y += 10;
    }

    doc.setTextColor(153, 27, 27);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(
      `REKAP TUNGGAKAN KEWAJIBAN WARGA (BATAS BAYAR: ${arrearsSummary.deadlineStatus.deadlineText.toUpperCase()})`,
      14,
      y
    );
    y += 5;

    doc.setFillColor(254, 242, 242);
    doc.rect(14, y, pageWidth - 28, 12, 'F');
    doc.setDrawColor(239, 68, 68);
    doc.rect(14, y, pageWidth - 28, 12, 'D');
    doc.setFontSize(8);
    doc.setTextColor(127, 29, 29);
    doc.text(
      `Total Tunggakan (${arrearsSummary.totalDelinquentHouses} Rumah): Rp ${arrearsSummary.totalArrearsAmount.toLocaleString('id-ID')}`,
      18,
      y + 5
    );
    doc.setFont('helvetica', 'normal');
    doc.text(
      `Sewa Parkir 30rb: Rp ${arrearsSummary.totalSewaParkirArrears.toLocaleString('id-ID')}  |  Iuran Bulanan 25rb: Rp ${arrearsSummary.totalIuranBulananArrears.toLocaleString('id-ID')}  |  Bulanan + Sampah 50rb: Rp ${arrearsSummary.totalIuranBulananSampahArrears.toLocaleString('id-ID')}`,
      18,
      y + 10
    );
    y += 16;

    doc.setFillColor(241, 245, 249);
    doc.rect(14, y, pageWidth - 28, 7, 'F');
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(51, 65, 85);
    doc.text('No', 16, y + 4.8);
    doc.text('Rumah', 27, y + 4.8);
    doc.text('Nama Warga', 48, y + 4.8);
    doc.text('Kategori Kewajiban', 105, y + 4.8);
    doc.text('Lama', 180, y + 4.8);
    doc.text('Periode Menunggak', 198, y + 4.8);
    doc.text('Total Tunggakan', pageWidth - 16, y + 4.8, { align: 'right' });
    y += 9;

    if (arrearsSummary.rows.length === 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(22, 101, 52);
      doc.text('Seluruh warga sudah melunasi Sewa Parkir, Iuran Bulanan, dan Iuran Bulanan + Sampah (0 Tunggakan).', 16, y);
      y += 8;
    } else {
      doc.setFont('helvetica', 'normal');
      arrearsSummary.rows.forEach((row, idx) => {
        if (y > 185) {
          doc.addPage();
          y = 20;
          doc.setFillColor(241, 245, 249);
          doc.rect(14, y, pageWidth - 28, 7, 'F');
          doc.setFontSize(8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(51, 65, 85);
          doc.text('No', 16, y + 4.8);
          doc.text('Rumah', 27, y + 4.8);
          doc.text('Nama Warga', 48, y + 4.8);
          doc.text('Kategori Kewajiban', 105, y + 4.8);
          doc.text('Lama', 180, y + 4.8);
          doc.text('Periode Menunggak', 198, y + 4.8);
          doc.text('Total Tunggakan', pageWidth - 16, y + 4.8, { align: 'right' });
          y += 9;
          doc.setFont('helvetica', 'normal');
        }
        doc.setFontSize(7.8);
        doc.setTextColor(71, 85, 105);
        doc.text(String(idx + 1), 16, y);
        doc.setFont('helvetica', 'bold');
        doc.text(row.resident.houseNumber, 27, y);
        doc.setFont('helvetica', 'normal');
        const nm = row.resident.name.length > 26 ? row.resident.name.slice(0, 26) + '...' : row.resident.name;
        doc.text(nm, 48, y);
        const cat = row.breakdown.categoryLabel.length > 38 ? row.breakdown.categoryLabel.slice(0, 38) + '...' : row.breakdown.categoryLabel;
        doc.text(cat, 105, y);
        doc.text(`${row.unpaidMonths} bln`, 180, y);
        const mList = row.unpaidMonthNames.join(', ');
        const mTrunc = mList.length > 34 ? mList.slice(0, 34) + '...' : mList;
        doc.text(mTrunc, 198, y);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(185, 28, 28);
        doc.text(`Rp ${row.totalArrears.toLocaleString('id-ID')}`, pageWidth - 16, y, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.setDrawColor(241, 245, 249);
        doc.line(14, y + 2, pageWidth - 14, y + 2);
        y += 5.5;
      });
    }
  }

  // Footer Signatures
  if (y > 170) {
    doc.addPage();
    y = 20;
  } else {
    y += 12;
  }

  doc.setTextColor(71, 85, 105);
  doc.setFontSize(9);
  doc.text('Mengetahui / Mengesahkan,', 14, y);
  doc.text('Ketua Paguyuban GSS 1', 14, y + 5);
  doc.text('Bendahara 1 / Bendahara 2', pageWidth - 70, y + 5);

  doc.setFont('helvetica', 'bold');
  doc.text('Bpk. BENI', 14, y + 25);
  doc.setFont('helvetica', 'normal');
  doc.text('(Ketua / Superadmin)', 14, y + 29);

  doc.setFont('helvetica', 'bold');
  doc.text('Bpk. CATUR / AHMAD 2', pageWidth - 70, y + 25);
  doc.setFont('helvetica', 'normal');
  doc.text('(Bendahara Kas)', pageWidth - 70, y + 29);

  doc.save(`Laporan_Keuangan_GRISSPO_${new Date().toISOString().slice(0, 10)}.pdf`);
}

/**
 * Export Financial Transactions to Excel (.xlsx) with proper responsive column formatting
 */
export function exportFinanceToExcel(
  transactions: Transaction[],
  currentBalance: number,
  arrearsSummary?: PaguyubanIuranArrearsSummary
) {
  const data: any[] = transactions.map((t, idx) => ({
    No: idx + 1,
    Tanggal: t.date,
    Tipe: t.type === 'pemasukan' ? 'Pemasukan (+)' : 'Pengeluaran (-)',
    Kategori: t.category,
    Keterangan: t.description,
    'Nominal (Rp)': t.amount,
    'Dicatat Oleh': t.recordedBy,
    'Status Audit': t.isAnomaly ? 'Anomali Perlu Verifikasi' : 'Terverifikasi SHA-256',
    'Hash Integritas': t.encryptedHash
  }));

  // Add Summary row
  data.push({
    No: 0,
    Tanggal: 'TOTAL KAS',
    Tipe: 'SALDO BERSIH',
    Kategori: 'AKUMULASI',
    Keterangan: 'Total Saldo Kas Paguyuban Griya Sedayu Selaras',
    'Nominal (Rp)': currentBalance,
    'Dicatat Oleh': 'Sistem GRISSPO',
    'Status Audit': 'LENGKAP',
    'Hash Integritas': '-'
  });

  const worksheet = XLSX.utils.json_to_sheet(data);
  worksheet['!cols'] = [
    { wch: 6 },  // No
    { wch: 15 }, // Tanggal
    { wch: 18 }, // Tipe
    { wch: 25 }, // Kategori
    { wch: 60 }, // Keterangan (wide for full description readability)
    { wch: 18 }, // Nominal
    { wch: 25 }, // Dicatat Oleh
    { wch: 25 }, // Status Audit
    { wch: 35 }  // Hash
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Laporan Keuangan GSS');

  if (arrearsSummary) {
    const arrearsRows: any[] = arrearsSummary.rows.map((row, idx) => ({
      No: idx + 1,
      Rumah: row.resident.houseNumber,
      'Nama Warga': row.resident.name,
      'Kategori Kewajiban': row.breakdown.categoryLabel,
      'Sewa Parkir (Rp)': row.sewaParkirArrears,
      'Iuran Bulanan (Rp)': row.iuranBulananArrears,
      'Bulanan + Sampah (Rp)': row.iuranBulananSampahArrears,
      'Lama (Bln)': row.unpaidMonths,
      'Periode Menunggak': row.unpaidMonthNames.join(', '),
      'Total Tunggakan (Rp)': row.totalArrears,
      'Ketentuan Jatuh Tempo': arrearsSummary.deadlineStatus.deadlineText
    }));

    arrearsRows.push({
      No: 0,
      Rumah: 'TOTAL',
      'Nama Warga': `${arrearsSummary.totalDelinquentHouses} Rumah Menunggak`,
      'Kategori Kewajiban': 'Rekapitulasi Tunggakan Warga',
      'Sewa Parkir (Rp)': arrearsSummary.totalSewaParkirArrears,
      'Iuran Bulanan (Rp)': arrearsSummary.totalIuranBulananArrears,
      'Bulanan + Sampah (Rp)': arrearsSummary.totalIuranBulananSampahArrears,
      'Lama (Bln)': arrearsSummary.rows.reduce((a, b) => a + b.unpaidMonths, 0),
      'Periode Menunggak': `Batas Bayar: ${arrearsSummary.deadlineStatus.deadlineText}`,
      'Total Tunggakan (Rp)': arrearsSummary.totalArrearsAmount,
      'Ketentuan Jatuh Tempo': 'Otomatis tercatat jika belum bayar s.d. tgl 14 pkl 23:59 WIB'
    });

    const arrearsSheet = XLSX.utils.json_to_sheet(arrearsRows);
    arrearsSheet['!cols'] = [
      { wch: 6 },
      { wch: 10 },
      { wch: 24 },
      { wch: 36 },
      { wch: 18 },
      { wch: 18 },
      { wch: 20 },
      { wch: 12 },
      { wch: 28 },
      { wch: 20 },
      { wch: 32 }
    ];
    XLSX.utils.book_append_sheet(workbook, arrearsSheet, 'Tunggakan Warga');
  }

  XLSX.writeFile(workbook, `Laporan_Keuangan_GSS_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

/**
 * Export Jimpitan Monthly Deficit & Report to Excel
 */
export function exportJimpitanReportToExcel(
  residents: Resident[],
  reports: JimpitDailyReport[],
  snapshot?: MonthlyJimpitanSnapshot,
  monthTitle?: string
) {
  const rows = snapshot
    ? snapshot.rows
    : residents.map((r) => {
        const target = getResidentJimpitanTarget(r);
        const paid = r.jimpitanPaidMonth || 0;
        const curDeficit = target > 0 ? Math.max(0, target - paid) : 0;
        const prevDeficit = r.previousMonthsJimpitanDeficit || 0;
        return {
          resident: r,
          target,
          paid,
          curDeficit,
          prevDeficit,
          totalDeficit: prevDeficit,
          isLunas: prevDeficit === 0 && (target > 0 || prevDeficit === 0)
        };
      });

  const periodLabel = monthTitle || snapshot?.monthLabel || 'Bulan Berjalan';
  const prevEndLabel = snapshot?.prevEndDateLabel || 'Bulan Lalu';

  const data = rows.map((row, idx) => {
    const { resident: r, target, paid, curDeficit, prevDeficit, totalDeficit } = row;
    return {
      No: idx + 1,
      Periode: periodLabel,
      'No Rumah': r.houseNumber,
      'Nama Warga': r.name,
      Blok: r.block,
      'Status Rumah': r.statusRumah,
      'Target Bulanan (Rp)': target,
      [`Sudah Masuk ${periodLabel} (Rp)`]: paid,
      'Kurang Bulan Ini (Rp)': curDeficit,
      [`Akumulasi Lalu s.d ${prevEndLabel} (Rp)`]: prevDeficit,
      'Total Tunggakan (Rp)': totalDeficit,
      'Status Jimpitan':
        target === 0 && totalDeficit === 0
          ? 'Non-Wajib Jimpit (Rp 0)'
          : totalDeficit === 0
          ? 'LUNAS'
          : `TUNGGAKAN Rp ${totalDeficit.toLocaleString('id-ID')}`
    };
  });

  const wsResidents = XLSX.utils.json_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsResidents, 'Status Jimpitan Warga');

  // Sheet 2: Daily reports (filtered by selected month when snapshot is provided)
  const filteredReports = snapshot?.monthKey
    ? reports.filter((rep) => rep.date && rep.date.startsWith(snapshot.monthKey))
    : reports;

  const dailyData: any[] = [];
  filteredReports.forEach((rep) => {
    rep.entries.forEach((entry) => {
      dailyData.push({
        Tanggal: rep.date,
        Hari: rep.day,
        Jenis: rep.reportType === 'pelunasan' ? 'Pelunasan' : 'Jimpitan Harian',
        'No Rumah': entry.houseNumber,
        'Nama Warga': entry.residentName,
        'Nominal (Rp)': entry.nominal,
        Metode: entry.paymentMethod,
        'Petugas Pengambil': rep.collectedBy,
        'Waktu Input': entry.timestamp
      });
    });
  });

  if (dailyData.length > 0) {
    const wsDaily = XLSX.utils.json_to_sheet(dailyData);
    XLSX.utils.book_append_sheet(wb, wsDaily, 'Riwayat Jimpitan Harian');
  }

  const suffix = monthTitle ? monthTitle.replace(/\s+/g, '_') : new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `Laporan_Jimpitan_GSS_${suffix}.xlsx`);
}

/**
 * Export Single Daily Jimpitan Report to PDF
 */
export function exportDailyJimpitanToPDF(report: JimpitDailyReport) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Header Banner
  doc.setFillColor(180, 83, 9); // Amber 700
  doc.rect(0, 0, pageWidth, 28, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.setFont('helvetica', 'bold');
  doc.text('GRISSPO - LAPORAN JIMPITAN RONDA HARIAN', pageWidth / 2, 11, { align: 'center' });

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text('Paguyuban Warga Perumahan Griya Sedayu Selaras 1', pageWidth / 2, 17, { align: 'center' });
  doc.text(`Hari: ${report.day}, ${report.date} | Petugas: ${report.collectedBy}`, pageWidth / 2, 23, { align: 'center' });

  // Summary Metrics Box
  doc.setTextColor(30, 41, 59);
  const y = 35;

  doc.setFillColor(254, 243, 199); // Amber 100
  doc.rect(14, y, 88, 18, 'F');
  doc.setDrawColor(217, 119, 6);
  doc.rect(14, y, 88, 18, 'D');
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(146, 64, 14);
  doc.setFontSize(9);
  doc.text('TOTAL PEROLEHAN HARI INI', 18, y + 6);
  doc.setFontSize(13);
  doc.text(`Rp ${report.totalNominal.toLocaleString('id-ID')}`, 18, y + 14);

  doc.setFillColor(240, 253, 244); // Green 100
  doc.rect(108, y, 88, 18, 'F');
  doc.setDrawColor(34, 197, 94);
  doc.rect(108, y, 88, 18, 'D');
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(22, 101, 52);
  doc.setFontSize(9);
  doc.text('WARGA MENJIMPIT', 112, y + 6);
  doc.setFontSize(13);
  doc.text(`${report.entries.length} Rumah (Kelipatan Rp 500)`, 112, y + 14);

  // Table of entries
  let tableY = 60;
  doc.setFillColor(241, 245, 249);
  doc.rect(14, tableY, pageWidth - 28, 8, 'F');
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(51, 65, 85);

  doc.text('No', 16, tableY + 5.5);
  doc.text('No Rumah', 26, tableY + 5.5);
  doc.text('Nama Warga', 50, tableY + 5.5);
  doc.text('Metode', 110, tableY + 5.5);
  doc.text('Waktu', 138, tableY + 5.5);
  doc.text('Nominal (Rp)', 193, tableY + 5.5, { align: 'right' });

  tableY += 10;
  doc.setFont('helvetica', 'normal');

  report.entries.forEach((entry, idx) => {
    if (tableY > 265) {
      doc.addPage();
      tableY = 20;
    }

    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(String(idx + 1), 16, tableY);
    doc.setFont('helvetica', 'bold');
    doc.text(entry.houseNumber, 26, tableY);
    doc.setFont('helvetica', 'normal');
    doc.text(entry.residentName, 50, tableY);
    doc.text(entry.paymentMethod.toUpperCase(), 110, tableY);
    doc.text(entry.timestamp || '-', 138, tableY);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(22, 101, 52);
    doc.text(`Rp ${entry.nominal.toLocaleString('id-ID')}`, 193, tableY, { align: 'right' });
    doc.setFont('helvetica', 'normal');

    // line
    doc.setDrawColor(241, 245, 249);
    doc.line(14, tableY + 2.5, pageWidth - 14, tableY + 2.5);

    tableY += 6.5;
  });

  // Footer / Signatures
  if (tableY > 240) {
    doc.addPage();
    tableY = 20;
  } else {
    tableY += 10;
  }

  doc.setTextColor(71, 85, 105);
  doc.setFontSize(9);
  doc.text('Petugas Ronda Pengambil Jimpit,', 14, tableY);
  doc.text('Mengetahui / Mengesahkan,', pageWidth - 65, tableY);
  doc.text('Ketua Paguyuban GSS 1', pageWidth - 65, tableY + 5);

  doc.setFont('helvetica', 'bold');
  doc.text(report.collectedBy, 14, tableY + 24);
  doc.text('Bpk. BENI (Rumah B 24)', pageWidth - 65, tableY + 24);
  doc.setFont('helvetica', 'normal');
  doc.text('Petugas Ronda Malam', 14, tableY + 28);
  doc.text('Ketua Paguyuban & Superadmin', pageWidth - 65, tableY + 28);

  doc.save(`Laporan_Jimpitan_Harian_${report.day}_${report.date}.pdf`);
}

/**
 * Export Monthly Jimpitan Deficit & Master Table for all obliged residents to PDF
 */
export function exportMonthlyJimpitanToPDF(
  residents: Resident[],
  _reports: JimpitDailyReport[],
  monthTitle: string,
  snapshot?: MonthlyJimpitanSnapshot
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  const fallbackObliged = residents.filter((r) => getResidentJimpitanTarget(r) > 0);
  const fallbackList = fallbackObliged.length > 0 ? fallbackObliged : residents;
  const rows = snapshot
    ? snapshot.rows
    : fallbackList.map((r) => {
        const target = getResidentJimpitanTarget(r);
        const paid = r.jimpitanPaidMonth || 0;
        const curDeficit = target > 0 ? Math.max(0, target - paid) : 0;
        const prevDeficit = r.previousMonthsJimpitanDeficit || 0;
        return {
          resident: r,
          target,
          paid,
          curDeficit,
          prevDeficit,
          totalDeficit: prevDeficit,
          isLunas: prevDeficit === 0 && (target > 0 || prevDeficit === 0)
        };
      });

  const totalResidents = snapshot ? snapshot.totalResidentsCount : rows.length;
  const lunasCount = snapshot ? snapshot.lunasCount : rows.filter((row) => row.totalDeficit === 0).length;
  const totalTerkumpul = snapshot ? snapshot.totalJimpitanBulanIni : rows.reduce((acc, row) => acc + row.paid, 0);
  const totalTarget = snapshot ? snapshot.totalTargetBulanan : rows.reduce((acc, row) => acc + row.target, 0);
  const totalCurDeficit = snapshot ? snapshot.totalDefisitBulanIni : rows.reduce((acc, row) => acc + row.curDeficit, 0);
  const totalPrevDeficit = snapshot ? snapshot.totalAkumulasiLalu : rows.reduce((acc, row) => acc + row.prevDeficit, 0);
  const totalAkumulasiTunggakan = snapshot ? snapshot.totalAkumulasiDefisit : totalPrevDeficit;
  const prevEndLabel = snapshot?.prevEndDateLabel || 'Bulan Lalu';

  // Header Banner
  doc.setFillColor(30, 41, 59); // Slate 800
  doc.rect(0, 0, pageWidth, 28, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text(`GRISSPO - REKAPITULASI JIMPITAN BULANAN (${totalResidents} RUMAH)`, pageWidth / 2, 11, { align: 'center' });

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.text(`Periode: ${monthTitle} | Target: Rp 15.000 (Harian) / Rp 25.000 (Jimpit Bulanan)`, pageWidth / 2, 17, { align: 'center' });
  doc.text(`Akumulasi Lalu dihitung s.d ${prevEndLabel} | Perum Griya Sedayu Selaras 1`, pageWidth / 2, 22, { align: 'center' });

  // 3 Summary Boxes
  let y = 34;

  // Box 1: Total Terkumpul
  doc.setFillColor(240, 253, 244);
  doc.rect(14, y, 56, 17, 'F');
  doc.setDrawColor(34, 197, 94);
  doc.rect(14, y, 56, 17, 'D');
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(22, 101, 52);
  doc.setFontSize(7.5);
  doc.text(`TERKUMPUL (${monthTitle.toUpperCase()})`, 16, y + 5.5);
  doc.setFontSize(10.5);
  doc.text(`Rp ${totalTerkumpul.toLocaleString('id-ID')}`, 16, y + 12.5);

  // Box 2: Total Akumulasi Tunggakan
  doc.setFillColor(254, 242, 242);
  doc.rect(77, y, 56, 17, 'F');
  doc.setDrawColor(239, 68, 68);
  doc.rect(77, y, 56, 17, 'D');
  doc.setTextColor(153, 27, 27);
  doc.setFontSize(7.5);
  doc.text('TOTAL AKUMULASI TUNGGAKAN', 79, y + 5.5);
  doc.setFontSize(10.5);
  doc.text(`Rp ${totalAkumulasiTunggakan.toLocaleString('id-ID')}`, 79, y + 11.5);
  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'normal');
  doc.text(`Tdk termasuk bln ini (${totalCurDeficit.toLocaleString('id-ID')})`, 79, y + 15.2);

  // Box 3: Capaian & Status
  doc.setFillColor(239, 246, 255);
  doc.rect(140, y, 56, 17, 'F');
  doc.setDrawColor(59, 130, 246);
  doc.rect(140, y, 56, 17, 'D');
  doc.setTextColor(30, 64, 175);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text('STATUS WARGA LUNAS', 142, y + 5.5);
  doc.setFontSize(10.5);
  const percent = totalTarget > 0 ? Math.round((totalTerkumpul / totalTarget) * 100) : 0;
  doc.text(`${lunasCount} / ${totalResidents} KK (${percent}%)`, 142, y + 12.5);

  // Table Header
  y = 57;
  doc.setFillColor(241, 245, 249);
  doc.rect(14, y, pageWidth - 28, 7.5, 'F');
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(51, 65, 85);

  doc.text('No', 16, y + 5);
  doc.text('Rumah', 24, y + 5);
  doc.text('Nama Kepala Keluarga', 39, y + 5);
  doc.text('Target', 92, y + 5);
  doc.text('Masuk', 113, y + 5);
  doc.text('Kurang', 134, y + 5);
  doc.text('Akum. Lalu', 155, y + 5);
  doc.text('Total Tunggakan', 194, y + 5, { align: 'right' });

  y += 9.5;
  doc.setFont('helvetica', 'normal');

  rows.forEach((row, idx) => {
    if (y > 272) {
      doc.addPage();
      y = 18;
      doc.setFillColor(241, 245, 249);
      doc.rect(14, y, pageWidth - 28, 7, 'F');
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(51, 65, 85);
      doc.text('No', 16, y + 4.5);
      doc.text('Rumah', 24, y + 4.5);
      doc.text('Nama Kepala Keluarga', 39, y + 4.5);
      doc.text('Target', 92, y + 4.5);
      doc.text('Masuk', 113, y + 4.5);
      doc.text('Kurang', 134, y + 4.5);
      doc.text('Akum. Lalu', 155, y + 4.5);
      doc.text('Total Tunggakan', 194, y + 4.5, { align: 'right' });
      y += 8.5;
      doc.setFont('helvetica', 'normal');
    }

    const { resident: r, target: resTarget, paid, curDeficit, prevDeficit, totalDeficit } = row;

    doc.setFontSize(7.2);
    doc.setTextColor(71, 85, 105);
    doc.text(String(idx + 1), 16, y);

    doc.setFont('helvetica', 'bold');
    doc.text(r.houseNumber, 24, y);
    doc.setFont('helvetica', 'normal');

    const nameText = r.name.length > 22 ? r.name.substring(0, 22) + '...' : r.name;
    doc.text(nameText, 39, y);
    doc.text(`${resTarget.toLocaleString('id-ID')}`, 92, y);
    doc.text(`${paid.toLocaleString('id-ID')}`, 113, y);
    doc.text(`${curDeficit.toLocaleString('id-ID')}`, 134, y);
    doc.text(`${prevDeficit.toLocaleString('id-ID')}`, 155, y);

    doc.setFont('helvetica', 'bold');
    if (resTarget === 0 && totalDeficit === 0) {
      doc.setTextColor(100, 116, 139);
      doc.text('NON-WAJIB', 194, y, { align: 'right' });
    } else if (totalDeficit === 0) {
      doc.setTextColor(22, 101, 52);
      doc.text('LUNAS', 194, y, { align: 'right' });
    } else {
      doc.setTextColor(185, 28, 28);
      doc.text(`Rp ${totalDeficit.toLocaleString('id-ID')}`, 194, y, { align: 'right' });
    }
    doc.setFont('helvetica', 'normal');

    doc.setDrawColor(241, 245, 249);
    doc.line(14, y + 2, pageWidth - 14, y + 2);

    y += 5.5;
  });

  // Footer Signatures
  if (y > 245) {
    doc.addPage();
    y = 20;
  } else {
    y += 8;
  }

  doc.setTextColor(71, 85, 105);
  doc.setFontSize(8.5);
  doc.text('Mengetahui / Mengesahkan,', 14, y);
  doc.text('Ketua Paguyuban Perum GSS 1', 14, y + 4.5);
  doc.text('Bendahara Paguyuban Kas', pageWidth - 65, y + 4.5);

  doc.setFont('helvetica', 'bold');
  doc.text('Bpk. BENI (Rumah B 24)', 14, y + 22);
  doc.text('Bpk. AHMAD (B 02) / ROBY (C 15)', pageWidth - 65, y + 22);
  doc.setFont('helvetica', 'normal');
  doc.text('Ketua & Superadmin Portal', 14, y + 26);
  doc.text('Bendahara 1 & Bendahara 2', pageWidth - 65, y + 26);

  doc.save(`Rekap_Jimpitan_Bulanan_GSS_${monthTitle.replace(/\s+/g, '_')}.pdf`);
}

export interface MonthlyKasSummaryData {
  monthName: string;
  monthKey: string;
  initialBalance: number;
  totalIncome: number;
  totalExpense: number;
  netSurplus: number;
  finalBalance: number;
  incomeCategories: { category: string; amount: number; count: number }[];
  expenseCategories: { category: string; amount: number; count: number }[];
  transactions: Transaction[];
  printedBy?: string;
  iuranArrearsSummary?: PaguyubanIuranArrearsSummary;
}

/**
 * Export Official Monthly Cash Flow Summary Report to PDF (Responsive Landscape with Multi-line Descriptions)
 */
export function exportMonthlyKasSummaryPDF(data: MonthlyKasSummaryData) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 297mm

  // Header Banner
  doc.setFillColor(30, 58, 138); // Blue 900
  doc.rect(0, 0, pageWidth, 28, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.setFont('helvetica', 'bold');
  doc.text('GRISSPO - LAPORAN RINGKASAN KAS BULANAN (RESPONSIF)', pageWidth / 2, 11, { align: 'center' });

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.text('Paguyuban Warga Griya Sedayu Selaras 1 - Argorejo, Sedayu, Bantul, DIY', pageWidth / 2, 17, { align: 'center' });
  doc.text(`Periode: ${data.monthName} | Tanggal Cetak: ${new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}`, pageWidth / 2, 23, { align: 'center' });

  let y = 35;

  // Ringkasan Arus Kas Cards (4 cards across landscape width: 63mm each)
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('1. RINGKASAN REKAPITULASI ARUS KAS (CASH FLOW)', 14, y);
  y += 5;

  const boxW = 63;
  const boxH = 18;

  // Box 1: Saldo Awal
  doc.setFillColor(241, 245, 249);
  doc.rect(14, y, boxW, boxH, 'F');
  doc.setDrawColor(203, 213, 225);
  doc.rect(14, y, boxW, boxH, 'D');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text('SALDO AWAL BULAN', 16, y + 5.5);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(`Rp ${data.initialBalance.toLocaleString('id-ID')}`, 16, y + 13);

  // Box 2: Total Pemasukan
  doc.setFillColor(240, 253, 244);
  doc.rect(14 + boxW + 5, y, boxW, boxH, 'F');
  doc.setDrawColor(34, 197, 94);
  doc.rect(14 + boxW + 5, y, boxW, boxH, 'D');
  doc.setFontSize(7.5);
  doc.setTextColor(22, 101, 52);
  doc.text('TOTAL PEMASUKAN (+)', 14 + boxW + 8, y + 5.5);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text(`Rp ${data.totalIncome.toLocaleString('id-ID')}`, 14 + boxW + 8, y + 13);

  // Box 3: Total Pengeluaran
  doc.setFillColor(254, 242, 242);
  doc.rect(14 + (boxW + 5) * 2, y, boxW, boxH, 'F');
  doc.setDrawColor(239, 68, 68);
  doc.rect(14 + (boxW + 5) * 2, y, boxW, boxH, 'D');
  doc.setFontSize(7.5);
  doc.setTextColor(153, 27, 27);
  doc.text('TOTAL PENGELUARAN (-)', 14 + (boxW + 5) * 2 + 3, y + 5.5);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text(`Rp ${data.totalExpense.toLocaleString('id-ID')}`, 14 + (boxW + 5) * 2 + 3, y + 13);

  // Box 4: Saldo Akhir
  doc.setFillColor(239, 246, 255);
  doc.rect(14 + (boxW + 5) * 3, y, boxW, boxH, 'F');
  doc.setDrawColor(59, 130, 246);
  doc.rect(14 + (boxW + 5) * 3, y, boxW, boxH, 'D');
  doc.setFontSize(7.5);
  doc.setTextColor(30, 64, 175);
  doc.text('SALDO AKHIR KAS', 14 + (boxW + 5) * 3 + 3, y + 5.5);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text(`Rp ${data.finalBalance.toLocaleString('id-ID')}`, 14 + (boxW + 5) * 3 + 3, y + 13);

  y += 24;

  // Surplus / Defisit text highlight
  doc.setFillColor(data.netSurplus >= 0 ? 240 : 254, data.netSurplus >= 0 ? 253 : 242, data.netSurplus >= 0 ? 244 : 242);
  doc.rect(14, y, pageWidth - 28, 7.5, 'F');
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  if (data.netSurplus >= 0) {
    doc.setTextColor(22, 101, 52);
    doc.text(`SURPLUS KAS BULAN INI: +Rp ${data.netSurplus.toLocaleString('id-ID')} (Pemasukan melebihi pengeluaran kas)`, 18, y + 5);
  } else {
    doc.setTextColor(185, 28, 28);
    doc.text(`DEFISIT KAS BULAN INI: -Rp ${Math.abs(data.netSurplus).toLocaleString('id-ID')} (Pengeluaran melebihi pemasukan kas)`, 18, y + 5);
  }
  y += 12;

  // Section 2: Rincian Pemasukan per Kategori
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('2. RINCIAN SUMBER PEMASUKAN KAS (SEMUA KATEGORI TERVERIFIKASI)', 14, y);
  y += 4.5;

  doc.setFillColor(241, 245, 249);
  doc.rect(14, y, pageWidth - 28, 6.5, 'F');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(51, 65, 85);
  doc.text('No', 16, y + 4.5);
  doc.text('Kategori Pemasukan', 28, y + 4.5);
  doc.text('Frekuensi Transaksi', 140, y + 4.5);
  doc.text('Kontribusi %', 190, y + 4.5);
  doc.text('Jumlah Nominal (Rp)', pageWidth - 16, y + 4.5, { align: 'right' });
  y += 8.5;

  doc.setFont('helvetica', 'normal');
  if (data.incomeCategories.length === 0) {
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text('Belum ada transaksi pemasukan pada bulan ini.', 16, y);
    y += 6;
  } else {
    data.incomeCategories.forEach((inc, idx) => {
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(String(idx + 1), 16, y);
      doc.setFont('helvetica', 'bold');
      doc.text(inc.category, 28, y);
      doc.setFont('helvetica', 'normal');
      doc.text(`${inc.count} Transaksi`, 140, y);
      const pct = data.totalIncome > 0 ? ((inc.amount / data.totalIncome) * 100).toFixed(1) : '0';
      doc.text(`${pct}%`, 190, y);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(22, 101, 52);
      doc.text(`Rp ${inc.amount.toLocaleString('id-ID')}`, pageWidth - 16, y, { align: 'right' });

      doc.setDrawColor(241, 245, 249);
      doc.line(14, y + 2, pageWidth - 14, y + 2);
      y += 5.5;
    });

    doc.setFillColor(240, 253, 244);
    doc.rect(14, y, pageWidth - 28, 6, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(22, 101, 52);
    doc.text('SUBTOTAL PEMASUKAN', 28, y + 4);
    doc.text(`Rp ${data.totalIncome.toLocaleString('id-ID')}`, pageWidth - 16, y + 4, { align: 'right' });
    y += 10;
  }

  // Section 3: Rincian Pengeluaran per Kategori
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('3. RINCIAN ALOKASI PENGELUARAN KAS', 14, y);
  y += 4.5;

  doc.setFillColor(241, 245, 249);
  doc.rect(14, y, pageWidth - 28, 6.5, 'F');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(51, 65, 85);
  doc.text('No', 16, y + 4.5);
  doc.text('Kategori Pengeluaran', 28, y + 4.5);
  doc.text('Frekuensi Transaksi', 140, y + 4.5);
  doc.text('Porsi %', 190, y + 4.5);
  doc.text('Jumlah Nominal (Rp)', pageWidth - 16, y + 4.5, { align: 'right' });
  y += 8.5;

  doc.setFont('helvetica', 'normal');
  if (data.expenseCategories.length === 0) {
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text('Belum ada transaksi pengeluaran pada bulan ini.', 16, y);
    y += 6;
  } else {
    data.expenseCategories.forEach((exp, idx) => {
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(String(idx + 1), 16, y);
      doc.setFont('helvetica', 'bold');
      doc.text(exp.category, 28, y);
      doc.setFont('helvetica', 'normal');
      doc.text(`${exp.count} Transaksi`, 140, y);
      const pct = data.totalExpense > 0 ? ((exp.amount / data.totalExpense) * 100).toFixed(1) : '0';
      doc.text(`${pct}%`, 190, y);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(185, 28, 28);
      doc.text(`Rp ${exp.amount.toLocaleString('id-ID')}`, pageWidth - 16, y, { align: 'right' });

      doc.setDrawColor(241, 245, 249);
      doc.line(14, y + 2, pageWidth - 14, y + 2);
      y += 5.5;
    });

    doc.setFillColor(254, 242, 242);
    doc.rect(14, y, pageWidth - 28, 6, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(185, 28, 28);
    doc.text('SUBTOTAL PENGELUARAN', 28, y + 4);
    doc.text(`Rp ${data.totalExpense.toLocaleString('id-ID')}`, pageWidth - 16, y + 4, { align: 'right' });
    y += 12;
  }

  // Section 4: Log Transaksi Lengkap dalam Bulan Ini (Landscape, multi-line wrapping for description)
  if (y > 170) {
    doc.addPage();
    y = 20;
  }

  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(`4. BUKU KAS TRANSAKSI LENGKAP (${data.transactions.length} CATATAN)`, 14, y);
  y += 4.5;

  doc.setFillColor(241, 245, 249);
  doc.rect(14, y, pageWidth - 28, 6.5, 'F');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(51, 65, 85);
  doc.text('Tanggal', 16, y + 4.5);
  doc.text('Kategori', 42, y + 4.5);
  doc.text('Keterangan', 95, y + 4.5);
  doc.text('Pencatat', 210, y + 4.5);
  doc.text('Nominal (Rp)', pageWidth - 16, y + 4.5, { align: 'right' });
  y += 8.5;

  doc.setFont('helvetica', 'normal');
  data.transactions.forEach((t) => {
    const descLines = doc.splitTextToSize(t.description, 110);
    const catLines = doc.splitTextToSize(t.category, 50);
    const recLines = doc.splitTextToSize(t.recordedBy, 32);
    const lineCount = Math.max(1, descLines.length, catLines.length, recLines.length);
    const rowHeight = lineCount * 4.5 + 4;

    if (y + rowHeight > 185) {
      doc.addPage();
      y = 20;
      doc.setFillColor(241, 245, 249);
      doc.rect(14, y, pageWidth - 28, 6.5, 'F');
      doc.setFontSize(8);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(51, 65, 85);
      doc.text('Tanggal', 16, y + 4.5);
      doc.text('Kategori', 42, y + 4.5);
      doc.text('Keterangan', 95, y + 4.5);
      doc.text('Pencatat', 210, y + 4.5);
      doc.text('Nominal (Rp)', pageWidth - 16, y + 4.5, { align: 'right' });
      y += 8.5;
      doc.setFont('helvetica', 'normal');
    }

    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(t.date, 16, y + 4);

    catLines.forEach((line: string, li: number) => {
      doc.text(line, 42, y + 4 + (li * 4));
    });

    descLines.forEach((line: string, li: number) => {
      doc.text(line, 95, y + 4 + (li * 4));
    });

    recLines.forEach((line: string, li: number) => {
      doc.text(line, 210, y + 4 + (li * 4));
    });

    doc.setFont('helvetica', 'bold');
    if (t.type === 'pemasukan') {
      doc.setTextColor(22, 101, 52);
      doc.text(`+${Number(t.amount).toLocaleString('id-ID')}`, pageWidth - 16, y + 4, { align: 'right' });
    } else {
      doc.setTextColor(185, 28, 28);
      doc.text(`-${Number(t.amount).toLocaleString('id-ID')}`, pageWidth - 16, y + 4, { align: 'right' });
    }
    doc.setFont('helvetica', 'normal');

    doc.setDrawColor(241, 245, 249);
    doc.line(14, y + rowHeight - 2, pageWidth - 14, y + rowHeight - 2);
    y += rowHeight;
  });

  // Section 5: Tunggakan Kewajiban Warga (Sewa Parkir, Iuran Bulanan, Iuran Bulanan + Sampah)
  if (data.iuranArrearsSummary) {
    const arr = data.iuranArrearsSummary;
    if (y > 140) {
      doc.addPage();
      y = 20;
    } else {
      y += 10;
    }

    doc.setTextColor(153, 27, 27);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(
      `5. REKAP TUNGGAKAN WARGA: SEWA PARKIR, IURAN BULANAN & SAMPAH (BATAS BAYAR: ${arr.deadlineStatus.deadlineText.toUpperCase()})`,
      14,
      y
    );
    y += 4.5;

    doc.setFillColor(254, 242, 242);
    doc.rect(14, y, pageWidth - 28, 12, 'F');
    doc.setDrawColor(239, 68, 68);
    doc.rect(14, y, pageWidth - 28, 12, 'D');
    doc.setFontSize(8);
    doc.setTextColor(127, 29, 29);
    doc.text(
      `Total Tunggakan (${arr.totalDelinquentHouses} Rumah): Rp ${arr.totalArrearsAmount.toLocaleString('id-ID')}`,
      18,
      y + 5
    );
    doc.setFont('helvetica', 'normal');
    doc.text(
      `Sewa Parkir (30rb): Rp ${arr.totalSewaParkirArrears.toLocaleString('id-ID')}  |  Iuran Bulanan (25rb): Rp ${arr.totalIuranBulananArrears.toLocaleString('id-ID')}  |  Bulanan + Sampah (50rb): Rp ${arr.totalIuranBulananSampahArrears.toLocaleString('id-ID')}`,
      18,
      y + 10
    );
    y += 15;

    if (arr.rows.length > 0) {
      doc.setFillColor(241, 245, 249);
      doc.rect(14, y, pageWidth - 28, 6.5, 'F');
      doc.setFontSize(7.8);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(51, 65, 85);
      doc.text('No', 16, y + 4.5);
      doc.text('Rumah', 26, y + 4.5);
      doc.text('Nama Warga', 46, y + 4.5);
      doc.text('Kategori Kewajiban', 102, y + 4.5);
      doc.text('Lama', 178, y + 4.5);
      doc.text('Bulan Menunggak', 196, y + 4.5);
      doc.text('Total Tunggakan', pageWidth - 16, y + 4.5, { align: 'right' });
      y += 8.5;

      doc.setFont('helvetica', 'normal');
      arr.rows.forEach((row, idx) => {
        if (y > 185) {
          doc.addPage();
          y = 20;
          doc.setFillColor(241, 245, 249);
          doc.rect(14, y, pageWidth - 28, 6.5, 'F');
          doc.setFontSize(7.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(51, 65, 85);
          doc.text('No', 16, y + 4.5);
          doc.text('Rumah', 26, y + 4.5);
          doc.text('Nama Warga', 46, y + 4.5);
          doc.text('Kategori Kewajiban', 102, y + 4.5);
          doc.text('Lama', 178, y + 4.5);
          doc.text('Bulan Menunggak', 196, y + 4.5);
          doc.text('Total Tunggakan', pageWidth - 16, y + 4.5, { align: 'right' });
          y += 8.5;
          doc.setFont('helvetica', 'normal');
        }
        doc.setFontSize(7.5);
        doc.setTextColor(71, 85, 105);
        doc.text(String(idx + 1), 16, y);
        doc.setFont('helvetica', 'bold');
        doc.text(row.resident.houseNumber, 26, y);
        doc.setFont('helvetica', 'normal');
        doc.text(row.resident.name.slice(0, 26), 46, y);
        doc.text(row.breakdown.categoryLabel.slice(0, 38), 102, y);
        doc.text(`${row.unpaidMonths} bln`, 178, y);
        doc.text(row.unpaidMonthNames.join(', ').slice(0, 35), 196, y);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(185, 28, 28);
        doc.text(`Rp ${row.totalArrears.toLocaleString('id-ID')}`, pageWidth - 16, y, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.setDrawColor(241, 245, 249);
        doc.line(14, y + 2, pageWidth - 14, y + 2);
        y += 5.2;
      });
    }
  }

  // Footer Signatures
  if (y > 170) {
    doc.addPage();
    y = 20;
  } else {
    y += 12;
  }

  doc.setTextColor(71, 85, 105);
  doc.setFontSize(8.5);
  doc.text('Mengetahui / Mengesahkan,', 14, y);
  doc.text('Ketua Paguyuban Perum GSS 1', 14, y + 4.5);
  doc.text('Bendahara Paguyuban Kas', pageWidth - 70, y + 4.5);

  doc.setFont('helvetica', 'bold');
  doc.text('Bpk. BENI (Rumah B 24)', 14, y + 22);
  doc.text('Bpk. AHMAD (B 02) / ROBY (C 15)', pageWidth - 70, y + 22);
  doc.setFont('helvetica', 'normal');
  doc.text('Ketua Paguyuban & Superadmin', 14, y + 26);
  doc.text('Bendahara 1 & Bendahara 2', pageWidth - 70, y + 26);

  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text(`Dokumen ini di-generate otomatis oleh Portal Digital GRISSPO | Hash Verifikasi SHA-256 Valid`, pageWidth / 2, y + 34, { align: 'center' });

  doc.save(`Laporan_Kas_Bulanan_GSS_${data.monthKey}.pdf`);
}

/**
 * Export Data Warga Perumahan Griya Sedayu Selaras 1 to Excel (.xlsx)
 */
export function exportResidentsToExcel(
  residents: Resident[],
  arrearsSummary?: PaguyubanIuranArrearsSummary,
  filterLabel?: string
) {
  const rows: Record<string, string | number>[] = residents.map((r, idx) => {
    const fee = getResidentMonthlyFee(r);
    const unpaid = getResidentUnpaidMonthsCount(r);
    const partialPaid = Math.max(0, Number(r.partialIuranCreditRp) || 0);
    const arrearsNominal = fee > 0 ? Math.max(0, unpaid * fee - partialPaid) : 0;
    const jimpitTarget = getResidentJimpitanTarget(r);
    const breakdown = getResidentIuranBreakdown(r);
    const roleLabel = (r.role || 'warga').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

    return {
      No: idx + 1,
      'No. Rumah': r.houseNumber,
      Blok: `Blok ${r.block}`,
      'Nama Kepala Keluarga / Warga': r.name,
      'Anggota Keluarga': r.familyMembers || 0,
      'Status Rumah': r.statusRumah,
      'Kategori Kewajiban Iuran': fee > 0 ? breakdown.categoryLabel : 'Non-Wajib Iuran (Rp 0)',
      'Tarif Iuran / Bln (Rp)': fee,
      'Status Iuran':
        fee === 0
          ? 'Non-Wajib Iuran'
          : arrearsNominal > 0
          ? `Tunggakan ${unpaid} Bulan`
          : 'Lunas',
      'Tunggakan Iuran (Rp)': arrearsNominal,
      'Bulan Menunggak': (r.unpaidMonthNames || []).join(', ') || '-',
      'Target Jimpitan / Bln (Rp)': jimpitTarget,
      'Kurang Jimpitan Lalu (Rp)': r.previousMonthsJimpitanDeficit || 0,
      'Berkas Kependudukan (KTP/KK)': r.berkasKependudukan ? 'Sudah Serah' : 'Belum Serah',
      'Role Akses': roleLabel,
      'GRISS-Poin': r.points || 0,
      'Kontak WhatsApp': r.phone && r.phone !== '-' ? r.phone : '-'
    };
  });

  const totalArrears = rows.reduce((sum, item) => sum + (Number(item['Tunggakan Iuran (Rp)']) || 0), 0);
  const berkasLengkap = residents.filter((r) => !!r.berkasKependudukan).length;

  rows.push({
    No: 0,
    'No. Rumah': 'TOTAL',
    Blok: filterLabel || 'Semua Blok',
    'Nama Kepala Keluarga / Warga': `${residents.length} Rumah`,
    'Anggota Keluarga': residents.reduce((sum, r) => sum + (Number(r.familyMembers) || 0), 0),
    'Status Rumah': `Berkas Lengkap: ${berkasLengkap}/${residents.length}`,
    'Kategori Kewajiban Iuran': 'Rekapitulasi Data Warga Perum GSS 1',
    'Tarif Iuran / Bln (Rp)': rows.reduce((sum, item) => sum + (Number(item['Tarif Iuran / Bln (Rp)']) || 0), 0),
    'Status Iuran': '-',
    'Tunggakan Iuran (Rp)': totalArrears,
    'Bulan Menunggak': '-',
    'Target Jimpitan / Bln (Rp)': rows.reduce((sum, item) => sum + (Number(item['Target Jimpitan / Bln (Rp)']) || 0), 0),
    'Kurang Jimpitan Lalu (Rp)': rows.reduce((sum, item) => sum + (Number(item['Kurang Jimpitan Lalu (Rp)']) || 0), 0),
    'Berkas Kependudukan (KTP/KK)': `${berkasLengkap} Lengkap`,
    'Role Akses': '-',
    'GRISS-Poin': rows.reduce((sum, item) => sum + (Number(item['GRISS-Poin']) || 0), 0),
    'Kontak WhatsApp': '-'
  });

  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet['!cols'] = [
    { wch: 5 },  // No
    { wch: 11 }, // No. Rumah
    { wch: 10 }, // Blok
    { wch: 28 }, // Nama
    { wch: 16 }, // Anggota Keluarga
    { wch: 30 }, // Status Rumah
    { wch: 34 }, // Kategori Iuran
    { wch: 18 }, // Tarif Iuran
    { wch: 18 }, // Status Iuran
    { wch: 18 }, // Tunggakan
    { wch: 26 }, // Bulan Menunggak
    { wch: 20 }, // Target Jimpitan
    { wch: 20 }, // Kurang Jimpitan
    { wch: 24 }, // Berkas
    { wch: 18 }, // Role
    { wch: 12 }, // GRISS-Poin
    { wch: 18 }  // Kontak WA
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Data Warga GSS');

  if (arrearsSummary && arrearsSummary.rows.length > 0) {
    const arrearsRows = arrearsSummary.rows.map((row, idx) => ({
      No: idx + 1,
      'No. Rumah': row.resident.houseNumber,
      'Nama Warga': row.resident.name,
      'Status Rumah': row.resident.statusRumah,
      'Kategori Kewajiban': row.breakdown.categoryLabel,
      'No. WhatsApp': row.resident.phone || '-',
      'Lama (Bln)': row.unpaidMonths,
      'Bulan Menunggak': row.unpaidMonthNames.join(', '),
      'Total Tunggakan (Rp)': row.totalArrears
    }));
    const arrearsSheet = XLSX.utils.json_to_sheet(arrearsRows);
    arrearsSheet['!cols'] = [
      { wch: 5 },
      { wch: 11 },
      { wch: 26 },
      { wch: 28 },
      { wch: 34 },
      { wch: 18 },
      { wch: 12 },
      { wch: 28 },
      { wch: 20 }
    ];
    XLSX.utils.book_append_sheet(workbook, arrearsSheet, 'Rekap Tunggakan Iuran');
  }

  XLSX.writeFile(workbook, `Data_Warga_GSS_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

/**
 * Export Data Warga Perumahan Griya Sedayu Selaras 1 to clean Landscape PDF
 */
export function exportResidentsToPDF(
  residents: Resident[],
  filterLabel?: string
) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 297mm

  // Header
  doc.setFillColor(6, 78, 59); // Emerald 900
  doc.rect(0, 0, pageWidth, 28, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.setFont('helvetica', 'bold');
  doc.text('GRISSPO - DATABASE KEPENDUDUKAN WARGA PERUM GSS 1', pageWidth / 2, 11.5, { align: 'center' });

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.text('Perumahan Griya Sedayu Selaras 1 - Bantul, D.I. Yogyakarta', pageWidth / 2, 17.5, { align: 'center' });
  doc.text(
    `Cakupan Data: ${filterLabel || `Semua Warga (${residents.length} Rumah)`} | Dicetak: ${new Date().toLocaleDateString('id-ID')}`,
    pageWidth / 2,
    23,
    { align: 'center' }
  );

  // Summary KPI Cards (4 boxes across landscape width)
  const dihuniCount = residents.filter(
    (r) =>
      r.statusRumah === 'DI HUNI PEMILIK' ||
      r.statusRumah === 'DI HUNI PEMILIK (JIMPIT BULANAN)' ||
      r.statusRumah === 'DI HUNI KONTRAK'
  ).length;
  const berkasLengkapCount = residents.filter((r) => !!r.berkasKependudukan).length;
  const berkasBelumCount = residents.length - berkasLengkapCount;
  const totalTunggakanIuran = residents.reduce((sum, r) => {
    const fee = getResidentMonthlyFee(r);
    const unpaid = getResidentUnpaidMonthsCount(r);
    const partial = Math.max(0, Number(r.partialIuranCreditRp) || 0);
    return sum + (fee > 0 ? Math.max(0, unpaid * fee - partial) : 0);
  }, 0);

  let y = 34;
  const gap = 5;
  const boxW = (pageWidth - 28 - gap * 3) / 4;

  // Box 1: Total Unit
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(148, 163, 184);
  doc.rect(14, y, boxW, 15, 'FD');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(71, 85, 105);
  doc.text('TOTAL UNIT TERFILTER', 17, y + 5);
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(`${residents.length} Rumah (${dihuniCount} Dihuni)`, 17, y + 11.5);

  // Box 2: Berkas Lengkap
  const x2 = 14 + boxW + gap;
  doc.setFillColor(240, 253, 244);
  doc.setDrawColor(34, 197, 94);
  doc.rect(x2, y, boxW, 15, 'FD');
  doc.setFontSize(8);
  doc.setTextColor(22, 101, 52);
  doc.text('BERKAS KTP & KK LENGKAP', x2 + 3, y + 5);
  doc.setFontSize(11);
  doc.text(`${berkasLengkapCount} Rumah`, x2 + 3, y + 11.5);

  // Box 3: Belum Serah Berkas
  const x3 = 14 + (boxW + gap) * 2;
  doc.setFillColor(255, 251, 235);
  doc.setDrawColor(245, 158, 11);
  doc.rect(x3, y, boxW, 15, 'FD');
  doc.setFontSize(8);
  doc.setTextColor(180, 83, 9);
  doc.text('BELUM SERAH BERKAS', x3 + 3, y + 5);
  doc.setFontSize(11);
  doc.text(`${berkasBelumCount} Rumah`, x3 + 3, y + 11.5);

  // Box 4: Total Tunggakan Iuran
  const x4 = 14 + (boxW + gap) * 3;
  doc.setFillColor(254, 242, 242);
  doc.setDrawColor(239, 68, 68);
  doc.rect(x4, y, boxW, 15, 'FD');
  doc.setFontSize(8);
  doc.setTextColor(153, 27, 27);
  doc.text('TOTAL TUNGGAKAN IURAN', x4 + 3, y + 5);
  doc.setFontSize(11);
  doc.text(`Rp ${totalTunggakanIuran.toLocaleString('id-ID')}`, x4 + 3, y + 11.5);

  const drawTableHeader = (topY: number) => {
    doc.setFillColor(241, 245, 249);
    doc.rect(14, topY, pageWidth - 28, 7.5, 'F');
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(51, 65, 85);
    doc.text('No', 16, topY + 5);
    doc.text('Rumah', 25, topY + 5);
    doc.text('Nama Warga / KK', 42, topY + 5);
    doc.text('Status Hunian', 98, topY + 5);
    doc.text('Kewajiban Iuran & Status', 152, topY + 5);
    doc.text('Berkas', 222, topY + 5);
    doc.text('Role', 244, topY + 5);
    doc.text('No. WhatsApp', pageWidth - 16, topY + 5, { align: 'right' });
  };

  y = 55;
  drawTableHeader(y);
  y += 9.5;
  doc.setFont('helvetica', 'normal');

  residents.forEach((r, idx) => {
    const fee = getResidentMonthlyFee(r);
    const unpaid = getResidentUnpaidMonthsCount(r);
    const partial = Math.max(0, Number(r.partialIuranCreditRp) || 0);
    const arrearsNominal = fee > 0 ? Math.max(0, unpaid * fee - partial) : 0;
    const iuranText =
      fee === 0
        ? 'Non-Wajib Iuran (Rp 0)'
        : arrearsNominal > 0
        ? `Rp ${fee.toLocaleString('id-ID')} | Tunggakan ${unpaid} bln (Rp ${arrearsNominal.toLocaleString('id-ID')})`
        : `Rp ${fee.toLocaleString('id-ID')} | Lunas`;

    const nameLines = doc.splitTextToSize(r.name, 52);
    const statusLines = doc.splitTextToSize(r.statusRumah, 50);
    const iuranLines = doc.splitTextToSize(iuranText, 66);
    const lineCount = Math.max(1, nameLines.length, statusLines.length, iuranLines.length);
    const rowHeight = lineCount * 4.2 + 3.5;

    if (y + rowHeight > 186) {
      doc.addPage();
      y = 18;
      drawTableHeader(y);
      y += 9.5;
      doc.setFont('helvetica', 'normal');
    }

    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(String(idx + 1), 16, y + 3.5);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(r.houseNumber, 25, y + 3.5);

    doc.setFont('helvetica', 'bold');
    nameLines.forEach((line: string, li: number) => {
      doc.text(line, 42, y + 3.5 + li * 4);
    });

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85);
    statusLines.forEach((line: string, li: number) => {
      doc.text(line, 98, y + 3.5 + li * 4);
    });

    if (arrearsNominal > 0) {
      doc.setTextColor(185, 28, 28);
    } else if (fee > 0) {
      doc.setTextColor(22, 101, 52);
    } else {
      doc.setTextColor(71, 85, 105);
    }
    iuranLines.forEach((line: string, li: number) => {
      doc.text(line, 152, y + 3.5 + li * 4);
    });

    if (r.berkasKependudukan) {
      doc.setTextColor(22, 101, 52);
      doc.text('Sudah Serah', 222, y + 3.5);
    } else {
      doc.setTextColor(180, 83, 9);
      doc.text('Belum Serah', 222, y + 3.5);
    }

    doc.setTextColor(71, 85, 105);
    const roleShort = (r.role || 'warga').replace(/_/g, ' ');
    doc.text(roleShort.length > 13 ? roleShort.slice(0, 13) + '.' : roleShort, 244, y + 3.5);

    doc.text(r.phone && r.phone !== '-' ? r.phone : '-', pageWidth - 16, y + 3.5, { align: 'right' });

    doc.setDrawColor(241, 245, 249);
    doc.line(14, y + rowHeight - 1.5, pageWidth - 14, y + rowHeight - 1.5);
    y += rowHeight;
  });

  // Footer
  if (y > 175) {
    doc.addPage();
    y = 20;
  } else {
    y += 8;
  }
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text(
    'Dokumen ini di-generate otomatis oleh Portal Digital GRISSPO - Database Kependudukan Perumahan Griya Sedayu Selaras 1',
    pageWidth / 2,
    y,
    { align: 'center' }
  );

  doc.save(`Data_Warga_GSS_${new Date().toISOString().slice(0, 10)}.pdf`);
}



