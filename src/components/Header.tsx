import React, { useState, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { isResidentLockedByArrears } from '../utils/security';
import {
  Bell,
  Cloud,
  Coins,
  ShieldCheck,
  User,
  LogOut,
  LogIn,
  AlertTriangle,
  ChevronDown,
  Lock,
  Users,
  CheckCircle2,
  X,
  Edit3,
  ShieldAlert,
  PhoneCall
} from 'lucide-react';

interface HeaderProps {
  onOpenLogin: () => void;
  onOpenNotifications: () => void;
  onOpenEmailAlerts: () => void;
  onOpenEditProfile: () => void;
  onOpenMasterReset: () => void;
  onOpenActiveSessions?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  onOpenLogin,
  onOpenNotifications,
  onOpenEmailAlerts,
  onOpenEditProfile,
  onOpenMasterReset,
  onOpenActiveSessions
}) => {
  const {
    currentUser,
    residents,
    isCloudSynced,
    lastSyncedAt,
    triggerManualSync,
    emailAlerts,
    announcements,
    activeSessions,
    logout,
    setIsPengurusOpen,
    setActiveView,
    importantContacts
  } = useApp();

  const currentResident = useMemo(() => {
    if (!currentUser) return undefined;
    const cleanHouse = (currentUser.houseNumber || '').replace(/\s+/g, '').toUpperCase();
    return residents.find(
      (r) =>
        (cleanHouse && r.houseNumber.replace(/\s+/g, '').toUpperCase() === cleanHouse) ||
        (currentUser.id && r.id === currentUser.id)
    );
  }, [residents, currentUser]);

  const isArrearsLocked = !!currentUser && isResidentLockedByArrears(currentResident);

  const [showRoleMenu, setShowRoleMenu] = useState(false);

  // Synchronized quick dial emergency contacts from importantContacts
  const quickEmergencyContacts = React.useMemo(() => {
    const c112 = importantContacts.find((c) => c.phoneNumber.includes('112') || c.name.includes('112'));
    const polsek = importantContacts.find((c) => c.name.toLowerCase().includes('polsek'));
    const ambulans = importantContacts.find((c) => c.name.toLowerCase().includes('ambulans') || c.name.toLowerCase().includes('puskesmas'));
    const damkar = importantContacts.find((c) => c.name.toLowerCase().includes('damkar'));

    return [
      {
        label: 'Darurat',
        displayPhone: c112?.phoneNumber || '112',
        telNumber: (c112?.phoneNumber || '112').replace(/[^0-9]/g, ''),
        color: 'text-amber-200',
        visibility: 'flex'
      },
      {
        label: 'Polsek',
        displayPhone: polsek?.phoneNumber || '(0274) 6498549',
        telNumber: (polsek?.phoneNumber || '02746498549').replace(/[^0-9]/g, ''),
        color: 'text-amber-200',
        visibility: 'hidden sm:flex'
      },
      {
        label: 'Ambulans',
        displayPhone: ambulans?.phoneNumber || ambulans?.whatsappNumber || '0813-9389-0345',
        telNumber: (ambulans?.phoneNumber || ambulans?.whatsappNumber || '081393890345').replace(/[^0-9]/g, ''),
        color: 'text-emerald-200',
        visibility: 'hidden md:flex'
      },
      {
        label: 'Damkar',
        displayPhone: damkar?.phoneNumber || '(0274) 6462100',
        telNumber: (damkar?.phoneNumber || '02746462100').replace(/[^0-9]/g, ''),
        color: 'text-amber-200',
        visibility: 'hidden lg:flex'
      }
    ];
  }, [importantContacts]);

  const getRoleBadge = (role: string) => {
    switch (role) {
      case 'superadmin':
        return { label: 'SUPERADMIN', bg: 'bg-red-100 text-red-800 border-red-300' };
      case 'ketua':
        return { label: 'KETUA PAGUYUBAN', bg: 'bg-rose-100 text-rose-800 border-rose-300' };
      case 'wakil_ketua':
        return { label: 'WAKIL KETUA', bg: 'bg-indigo-100 text-indigo-800 border-indigo-300' };
      case 'sekretaris':
        return { label: 'SEKRETARIS', bg: 'bg-purple-100 text-purple-800 border-purple-300' };
      case 'bendahara1':
        return { label: 'BENDAHARA 1', bg: 'bg-emerald-100 text-emerald-800 border-emerald-300' };
      case 'bendahara2':
        return { label: 'BENDAHARA 2', bg: 'bg-teal-100 text-teal-800 border-teal-300' };
      case 'admin_inventaris':
        return { label: 'ADMIN INVENTARIS', bg: 'bg-amber-100 text-amber-800 border-amber-300' };
      case 'koordinator_kamtibmas':
        return { label: 'KOORDINATOR KAMTIBMAS', bg: 'bg-cyan-100 text-cyan-800 border-cyan-300' };
      default:
        return { label: 'WARGA GSS', bg: 'bg-blue-100 text-blue-800 border-emerald-300' };
    }
  };

  const badge = currentUser ? getRoleBadge(currentUser.role) : null;
  const unreadCount = announcements.length;

  return (
    <>
      {/* BILAH ATAS PORTAL: NOMOR TELEPON PENTING & DARURAT SEDAYU */}
      <div className="bg-gradient-to-r from-red-600 via-rose-600 to-amber-600 text-white text-[11px] font-bold py-1 px-3 sm:px-6 shadow-xs flex flex-wrap items-center justify-between gap-2 border-b border-red-500/30">
        <div className="flex items-center gap-2 overflow-x-auto py-0.5 no-scrollbar">
          <span className="inline-flex items-center gap-1 bg-white text-red-700 px-2 py-0.2 rounded-full text-[10px] font-black uppercase tracking-wider shrink-0 shadow-xs">
            <PhoneCall size={10} className="text-red-600 animate-pulse" />
            <span>Hotline Darurat Sedayu</span>
          </span>
          {quickEmergencyContacts.map((c, idx) => (
            <a
              key={idx}
              href={`tel:${c.telNumber}`}
              className={`hover:underline items-center gap-1 shrink-0 bg-red-800/40 px-2 py-0.5 rounded-lg border border-red-300/30 ${c.visibility}`}
            >
              <span className={c.color}>{c.label}:</span> <span className="font-mono font-bold text-white">{c.displayPhone}</span>
            </a>
          ))}
        </div>

        <button
          type="button"
          disabled={isArrearsLocked}
          onClick={() => {
            if (isArrearsLocked) return;
            setActiveView('kontak_penting');
          }}
          title={
            isArrearsLocked
              ? 'Terkunci otomatis oleh sistem karena tunggakan iuran >= 2 bulan'
              : 'Lihat Daftar Kontak Lengkap'
          }
          className={`text-[10px] font-black flex items-center gap-1 shrink-0 ml-auto ${
            isArrearsLocked
              ? 'text-amber-200/60 cursor-not-allowed'
              : 'text-amber-100 hover:text-white underline underline-offset-2'
          }`}
        >
          {isArrearsLocked && <Lock size={10} />}
          <span>Daftar Kontak Lengkap &raquo;</span>
        </button>
      </div>

      <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur-md border-b border-slate-800 text-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          {/* Brand */}
          <div
            className="flex items-center gap-3 cursor-pointer"
            onClick={() => currentUser && setActiveView(isArrearsLocked ? 'jimpitan' : 'dashboard')}
          >
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-600 via-teal-600 to-amber-500 p-0.5 flex items-center justify-center shadow-lg shadow-emerald-500/20">
              <div className="w-full h-full bg-stone-900 rounded-[10px] flex items-center justify-center">
                <span className="font-black text-transparent bg-clip-text bg-gradient-to-tr from-emerald-400 to-amber-300 text-sm tracking-tighter">
                  GSS
                </span>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base sm:text-lg font-black tracking-wider text-white">GRISSPO</h1>
                <span className="hidden sm:inline-flex items-center gap-1 text-[10px] uppercase font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  <Cloud size={10} className="text-emerald-400 animate-pulse" />
                  Firebase Cloud Real-Time
                </span>
                <button
                  onClick={triggerManualSync}
                  className="hidden md:inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full bg-stone-800 text-stone-300 border border-stone-700 hover:bg-stone-700 transition"
                  title="Klik untuk menyegarkan dan memperbarui timestamp sinkronisasi data"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                  <span>Sinkron: {lastSyncedAt}</span>
                </button>
              </div>
              <p className="text-[11px] text-stone-400 hidden sm:block truncate max-w-xs">
                Griya Sedayu Selaras Portal Online
              </p>
            </div>
          </div>

          {/* Right controls */}
          <div className="flex items-center gap-2 sm:gap-3">
            {/* Struktur Pengurus Paguyuban Button (Always visible) */}
            <button
              onClick={() => setIsPengurusOpen(true)}
              className="p-2 sm:px-3 sm:py-1.5 rounded-xl bg-emerald-950/40 hover:bg-emerald-900/60 text-emerald-300 border border-emerald-700/50 transition flex items-center gap-1.5 text-xs font-bold"
              title="Informasi Pengurus Paguyuban Warga Perum GSS"
            >
              <Users size={15} className="text-emerald-400" />
              <span className="hidden md:inline">Pengurus Paguyuban</span>
            </button>

            {!currentUser ? (
              /* Unauthenticated / Guest state: Only show Login Warga button */
              <button
                onClick={onOpenLogin}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 hover:from-emerald-700 hover:to-teal-800 text-white font-black text-xs flex items-center gap-2 shadow-lg shadow-emerald-600/25 border border-emerald-500/30 transition transform active:scale-95"
              >
                <LogIn size={15} />
                <span>Login Warga</span>
              </button>
            ) : (
              /* Authenticated state: Show points, notifications, and user profile menu */
              <>
                {/* Anomaly email notification indicator */}
                {emailAlerts.length > 0 && (
                  <button
                    onClick={onOpenEmailAlerts}
                    className="relative p-2 rounded-xl bg-red-900/40 text-red-400 border border-red-800 hover:bg-red-800/50 transition flex items-center gap-1.5 text-xs font-semibold"
                    title="Notifikasi Anomali Transaksi Kas (Terkirim ke Email)"
                  >
                    <AlertTriangle size={16} className="text-red-400 animate-bounce" />
                    <span className="hidden md:inline">Anomali Kas ({emailAlerts.length})</span>
                  </button>
                )}

                {/* Superadmin Active Sessions Monitor */}
                {currentUser.role === 'superadmin' && onOpenActiveSessions && (
                  <button
                    onClick={onOpenActiveSessions}
                    className="relative px-2.5 py-1.5 rounded-xl bg-emerald-950/60 hover:bg-emerald-900/80 text-emerald-300 border border-emerald-700/50 transition flex items-center gap-1.5 text-xs font-bold shadow-xs"
                    title="Monitoring Pengguna Sedang Login Portal (Superadmin)"
                  >
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                    </span>
                    <Users size={14} className="text-emerald-400" />
                    <span className="hidden lg:inline">Online:</span>
                    <span className="font-mono bg-emerald-900/80 px-1.5 py-0.5 rounded text-[11px] text-emerald-200">
                      {activeSessions.length}
                    </span>
                  </button>
                )}

                {/* GRISS-Poin Badge right next to the notification bell icon */}
                <button
                  onClick={() => setActiveView('poin')}
                  className="hidden md:flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-bold transition shadow-xs cursor-pointer"
                  title="GRISS-Poin Loyalitas Anda"
                >
                  <Coins size={15} className="text-amber-400" />
                  <span>{currentUser.points || 0} Poin</span>
                </button>

                {/* Announcements Notification */}
                <button
                  onClick={onOpenNotifications}
                  className="relative p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition border border-slate-700"
                  title="Pengumuman Warga"
                >
                  <Bell size={18} />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-white rounded-full text-[10px] font-bold flex items-center justify-center">
                      {unreadCount}
                    </span>
                  )}
                </button>

                {/* User profile / Role Switcher Menu */}
                <div className="relative">
                  <button
                    onClick={() => setShowRoleMenu(!showRoleMenu)}
                    className="flex items-center gap-2 p-1.5 sm:px-3 sm:py-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700 transition text-left"
                  >
                    <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center font-bold text-xs text-white uppercase">
                      {currentUser.name.slice(0, 2)}
                    </div>
                    <div className="hidden sm:block">
                      <div className="text-xs font-bold text-white flex items-center gap-1">
                        <span>{currentUser.name}</span>
                        <span className="text-[10px] text-slate-400 font-mono">({currentUser.houseNumber})</span>
                      </div>
                      <div className={`text-[9px] font-semibold tracking-wider px-1.5 py-0.2 rounded border ${badge?.bg || 'bg-slate-800 text-slate-300'} inline-block`}>
                        {badge?.label || 'WARGA GSS'}
                      </div>
                    </div>
                    <ChevronDown size={14} className="text-slate-400 ml-0.5" />
                  </button>

                  {/* Dropdown Menu */}
                  {showRoleMenu && (
                    <div className="absolute right-0 mt-2 w-72 bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-3.5 z-50 animate-in fade-in zoom-in-95 duration-150">
                      <div className="px-3 py-2 border-b border-slate-800 mb-2">
                        <p className="text-xs text-slate-400">Sedang aktif sebagai:</p>
                        <p className="text-sm font-bold text-white">{currentUser.name}</p>
                        <p className="text-xs text-emerald-400 font-mono">Rumah {currentUser.houseNumber} ({currentUser.role.toUpperCase()})</p>
                        <div className="mt-1 flex items-center gap-1 text-[11px] text-amber-400 font-semibold">
                          <Coins size={12} />
                          <span>{currentUser.points || 0} Poin Loyalitas</span>
                        </div>
                      </div>

                      {/* Profile & Superadmin Tools */}
                      <div className="space-y-1 mb-2 pb-2 border-b border-slate-800">
                        {/* Edit Profile Button for ALL roles */}
                        <button
                          onClick={() => {
                            setShowRoleMenu(false);
                            onOpenEditProfile();
                          }}
                          className="w-full text-left px-2.5 py-1.5 text-xs rounded-lg hover:bg-slate-800 text-emerald-300 font-bold flex items-center gap-2 transition"
                        >
                          <Edit3 size={13} className="text-emerald-400" />
                          <span>Edit Profil Saya</span>
                        </button>

                        {/* Master Reset Button for Superadmin */}
                        {currentUser.role === 'superadmin' && (
                          <>
                            {onOpenActiveSessions && (
                              <button
                                onClick={() => {
                                  setShowRoleMenu(false);
                                  onOpenActiveSessions();
                                }}
                                className="w-full text-left px-2.5 py-1.5 text-xs rounded-lg hover:bg-emerald-950/40 text-emerald-300 font-bold flex items-center justify-between transition"
                              >
                                <span className="flex items-center gap-2">
                                  <Users size={13} className="text-emerald-400" />
                                  <span>Pantau Pengguna Online</span>
                                </span>
                                <span className="text-[9px] bg-emerald-900 text-emerald-200 border border-emerald-700 px-1.5 py-0.2 rounded font-mono font-bold">
                                  {activeSessions.length} Online
                                </span>
                              </button>
                            )}

                            <button
                              onClick={() => {
                                setShowRoleMenu(false);
                                onOpenMasterReset();
                              }}
                              className="w-full text-left px-2.5 py-1.5 text-xs rounded-lg hover:bg-red-950/40 text-red-300 font-bold flex items-center justify-between transition"
                            >
                              <span className="flex items-center gap-2">
                                <ShieldAlert size={13} className="text-red-400" />
                                <span>Hapus / Reset Master Data</span>
                              </span>
                              <span className="text-[9px] bg-red-900/60 text-red-200 border border-red-700 px-1 rounded font-mono">SA</span>
                            </button>
                          </>
                        )}
                      </div>

                      <div className="pt-2 mt-2 border-t border-slate-800 flex items-center gap-1">
                        <button
                          onClick={() => {
                            setShowRoleMenu(false);
                            onOpenLogin();
                          }}
                          className="flex-1 px-3 py-2 text-xs font-semibold bg-blue-600 hover:bg-emerald-700 text-white rounded-lg flex items-center justify-center gap-1.5"
                        >
                          <LogIn size={13} />
                          <span>Ganti Akun / Login Warga</span>
                        </button>
                        <button
                          onClick={() => {
                            setShowRoleMenu(false);
                            logout();
                          }}
                          className="p-2 text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded-lg"
                          title="Keluar / Logout"
                        >
                          <LogOut size={15} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </header>
    </>
  );
};
