"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { BrandLogo, BrandMark } from "@/components/public-shell";
import { GoldPrices } from "@/components/gold-prices";
import { Icon, type IconName } from "@/components/icon";
import {
  Alert,
  Badge,
  BookingBadge,
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  Select,
  StatCard,
  Textarea,
  TicketBadge,
  cx,
} from "@/components/ui";
import { api, clearAccessToken, getAccessToken, mediaUrl, setAccessToken, setStoredUser } from "@/lib/api";
import { errorMessage, formatBranchDisplayName, formatDate, formatTime } from "@/lib/format";
import type {
  AdminDashboard,
  AdminStaff,
  AdminTicketList,
  Booking,
  BookingStatus,
  BranchIdentity,
  Counter,
  GoldPriceData,
  Id,
  Service,
  Setting,
  Ticket,
  TicketStatus,
  User,
} from "@/lib/types";

type AdminSection = "ringkasan" | "harga" | "tiket" | "pelanggan" | "booking" | "layanan" | "loket" | "staf" | "pengaturan";
type Notice = { tone: "success" | "danger"; message: string };
type StaffRole = "admin" | "staff";

const NAVIGATION: Array<{ id: AdminSection; label: string; icon: IconName }> = [
  { id: "ringkasan", label: "Ringkasan", icon: "chart" },
  { id: "harga", label: "Harga Emas", icon: "goldBar" },
  { id: "tiket", label: "Tiket", icon: "ticket" },
  { id: "pelanggan", label: "Pelanggan", icon: "users" },
  { id: "booking", label: "Booking", icon: "calendarCheck" },
  { id: "layanan", label: "Layanan", icon: "route" },
  { id: "loket", label: "Loket", icon: "desktop" },
  { id: "staf", label: "Staf", icon: "users" },
  { id: "pengaturan", label: "Pengaturan", icon: "gauge" },
];

const TICKET_STATUSES: Array<{ value: TicketStatus; label: string }> = [
  { value: "waiting", label: "Menunggu" },
  { value: "called", label: "Dipanggil" },
  { value: "serving", label: "Dilayani" },
  { value: "completed", label: "Selesai" },
  { value: "skipped", label: "Dilewati" },
  { value: "cancelled", label: "Dibatalkan" },
];

const BOOKING_STATUSES: BookingStatus[] = ["scheduled", "confirmed", "cancelled", "completed"];

const WA_TEMPLATE_FIELDS = [
  {
    key: "services",
    label: "Pilihan layanan",
    description: "Dikirim saat pelanggan memilih layanan melalui WhatsApp.",
    variables: ["nama", "daftar_layanan"],
  },
  {
    key: "expired",
    label: "Sesi kedaluwarsa",
    description: "Dikirim ketika sesi pemilihan layanan telah berakhir.",
    variables: [],
  },
  {
    key: "ticket",
    label: "Tiket diterbitkan",
    description: "Berisi nomor antrian, posisi, estimasi, dan tautan pantauan.",
    variables: ["kode", "layanan", "posisi", "estimasi", "link", "nama"],
  },
  {
    key: "called",
    label: "Nomor dipanggil",
    description: "Menginformasikan nomor antrian dan loket tujuan.",
    variables: ["kode", "loket"],
  },
  {
    key: "reminder",
    label: "Pengingat antrian",
    description: "Dikirim sebelum nomor pelanggan dipanggil.",
    variables: ["nama", "posisi", "kode"],
  },
  {
    key: "completed",
    label: "Layanan selesai",
    description: "Mengirim ucapan terima kasih dan tautan penilaian.",
    variables: ["kode", "link"],
  },
  {
    key: "survey",
    label: "Survei kepuasan",
    description: "Meminta pelanggan memberi penilaian 1 sampai 5.",
    variables: ["kode"],
  },
  {
    key: "booking",
    label: "Booking tercatat",
    description: "Mengonfirmasi jadwal, layanan, dan nomor booking.",
    variables: ["layanan", "tanggal", "jam", "kode"],
  },
] as const;

type WaTemplateKey = (typeof WA_TEMPLATE_FIELDS)[number]["key"];

const DEFAULT_WA_TEMPLATES: Record<WaTemplateKey, string> = {
  services: "Halo {nama}! Silakan pilih layanan dengan membalas kode atau nomor:\n\n{daftar_layanan}",
  expired: "Sesi pilihan layanan telah kedaluwarsa. Silakan scan QR terbaru di kiosk.",
  ticket: "Nomor antrian Anda: *{kode}*\nLayanan: {layanan}\nPosisi: {posisi}\nEstimasi: {estimasi} menit\n\nPantau di: {link}",
  called: "*{kode}*, giliran Anda!\nSilakan menuju {loket} sekarang.",
  reminder: "Halo {nama}, tinggal {posisi} antrian lagi untuk nomor *{kode}*. Mohon bersiap.",
  completed: "Terima kasih, nomor *{kode}* telah selesai. Beri penilaian di: {link}",
  survey: "Bagaimana pelayanan untuk nomor *{kode}*? Balas dengan angka 1 (sangat kurang) sampai 5 (sangat puas).",
  booking: "Booking Anda untuk *{layanan}* pada {tanggal} pukul {jam} telah tercatat. Nomor: {kode}.",
};

const TABLE_HEAD = "px-4 py-3 text-left text-[10px] font-extrabold uppercase tracking-[0.12em] text-muted";
const TABLE_CELL = "px-4 py-4 align-middle text-sm text-ink";

function sameId(left: Id, right: Id): boolean {
  return String(left) === String(right);
}

function businessDateInputValue(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function useRemoteData<T>(load: () => Promise<T>, dependencies: unknown[]) {
  const loadRef = useRef(load);
  loadRef.current = load;
  const requestRef = useRef(0);
  const dataRef = useRef<T | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const reload = useCallback(async (background = false) => {
    const requestId = ++requestRef.current;
    setError(null);
    if (background && dataRef.current !== null) setRefreshing(true);
    else setLoading(true);
    try {
      const result = await loadRef.current();
      if (requestId !== requestRef.current) return;
      dataRef.current = result;
      setData(result);
    } catch (loadError) {
      if (requestId === requestRef.current) setError(loadError);
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      requestRef.current += 1;
    };
  }, [...dependencies, reload]);

  return { data, loading, refreshing, error, reload };
}

function NoticeAlert({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  return (
    <Alert tone={notice.tone} title={notice.tone === "success" ? "Berhasil" : "Tindakan gagal"} className="mb-4">
      <div className="flex items-start justify-between gap-4">
        <p>{notice.message}</p>
        <Button type="button" variant="ghost" size="sm" icon="xmark" onClick={onDismiss} aria-label="Tutup pemberitahuan" className="-mr-2 -mt-2 shrink-0" />
      </div>
    </Alert>
  );
}

function ActiveBadge({ active }: { active: boolean }) {
  return <Badge tone={active ? "success" : "neutral"}>{active ? "Aktif" : "Nonaktif"}</Badge>;
}

function Checkbox({
  id,
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <div className={cx("flex items-start gap-3 rounded-xl border border-line bg-slate-50/70 p-4", disabled && "opacity-70")}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-line text-brand focus:ring-brand"
      />
      <div>
        <label htmlFor={id} className="text-sm font-extrabold text-ink">{label}</label>
        {description ? <p className="mt-0.5 text-xs leading-relaxed text-muted">{description}</p> : null}
      </div>
    </div>
  );
}

function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return <Button type="button" variant="outline" icon="refresh" loading={loading} onClick={onClick}>Segarkan</Button>;
}

export default function AdminPage() {
  const router = useRouter();
  const [session, setSession] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const logout = useCallback(() => {
    clearAccessToken();
    setSession(null);
    setToken(null);
  }, []);

  useEffect(() => {
    const storedToken = getAccessToken();
    if (!storedToken) {
      setChecking(false);
      return;
    }
    let active = true;
    setToken(storedToken);
    api.me()
      .then((user) => {
        if (!active) return;
        if (!user.active) throw new Error("Akun Anda tidak aktif. Hubungi administrator.");
        if (user.role === "superadmin") {
          setStoredUser(user);
          void router.replace("/superadmin");
          return;
        }
        if (user.role !== "admin") {
          clearAccessToken();
          setToken(null);
          setAuthNotice("Akun ini bukan administrator. Masuk menggunakan akun admin.");
          return;
        }
        setSession(user);
        setStoredUser(user);
      })
      .catch(() => {
        if (!active) return;
        clearAccessToken();
        setToken(null);
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    const onExpired = () => {
      clearAccessToken();
      setSession(null);
      setToken(null);
      setAuthNotice("Sesi Anda telah berakhir. Silakan masuk kembali.");
    };
    window.addEventListener("antrian:auth-expired", onExpired);
    return () => window.removeEventListener("antrian:auth-expired", onExpired);
  }, []);

  if (checking) {
    return (
      <main className="dark-grid flex min-h-dvh items-center justify-center px-4">
        <LoadingState label="Memeriksa sesi administrator..." />
      </main>
    );
  }

  if (!session || !token) {
    return (
      <AdminLogin
        notice={authNotice}
        onSuccess={(accessToken, user) => {
          setAccessToken(accessToken);
          setStoredUser(user);
          setAuthNotice(null);
          if (user.role === "superadmin") {
            void router.replace("/superadmin");
            return;
          }
          setToken(accessToken);
          setSession(user);
        }}
      />
    );
  }

  return <AdminShell session={session} onLogout={logout} />;
}

function AdminLogin({ notice, onSuccess }: { notice: string | null; onSuccess: (token: string, user: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!email.trim() || !password) {
      setError("Masukkan email dan kata sandi.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await api.login(email.trim(), password);
      if (!result.user.active) throw new Error("Akun Anda tidak aktif. Hubungi administrator.");
      if (!["admin", "superadmin"].includes(result.user.role)) throw new Error("Akun ini tidak memiliki akses administrator.");
      onSuccess(result.access_token, result.user);
      setPassword("");
    } catch (loginError) {
      setError(errorMessage(loginError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="grid min-h-dvh w-full lg:grid-cols-2">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[#120729] p-12 text-white xl:p-16 lg:flex">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: [
              "radial-gradient(circle at 82% 48%, rgba(229, 169, 60, 0.18), transparent 26rem)",
              "radial-gradient(circle at 18% 14%, rgba(124, 58, 237, 0.34), transparent 32rem)",
              "radial-gradient(circle at 75% 88%, rgba(91, 33, 182, 0.32), transparent 28rem)",
              "linear-gradient(145deg, #100526 0%, #1d0f3f 48%, #2a145c 100%)",
            ].join(", "),
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-10 top-1/2 h-[28rem] w-[28rem] -translate-y-1/2 bg-[url('/logo-rei-2.png')] bg-contain bg-right bg-no-repeat opacity-[0.14] drop-shadow-[0_0_45px_rgba(229,169,60,0.22)]"
        />
        <div className="relative flex items-center justify-between gap-4">
          <BrandLogo />
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-extrabold text-emerald-300 backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]" />
            Sistem Aktif
          </span>
        </div>

        <div className="relative my-10 max-w-lg space-y-6">
          <span className="inline-flex items-center gap-2 rounded-full border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-3.5 py-1.5 text-xs font-extrabold text-[#FDE08B] backdrop-blur-md">
            <Icon name="shield" className="text-[#E5A93C]" />
            Akses Terproteksi
          </span>
          <h1 className="text-4xl font-black leading-[1.12] tracking-tight xl:text-5xl">
            Kelola layanan.<br />
            <span className="bg-gradient-to-r from-[#E5A93C] via-[#FDE08B] to-[#E5A93C] bg-clip-text text-transparent">
              Pantau setiap antrian.
            </span>
          </h1>
          <p className="max-w-md text-sm font-semibold leading-relaxed text-purple-100/80 xl:text-base">
            Satu ruang kerja terpadu untuk laporan harian, booking jadwal, manajemen tiket, staf, dan pengaturan operasional cabang.
          </p>

          <div className="grid grid-cols-3 gap-3 pt-2">
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#E5A93C]/15 text-[#E5A93C]"><Icon name="chart" /></span>
              <p className="mt-3 text-xs font-black text-white">Analitik Harian</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Pantau real-time</p>
            </div>
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#7C3AED]/30 text-purple-200"><Icon name="users" /></span>
              <p className="mt-3 text-xs font-black text-white">Kontrol Staf</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Loket &amp; layanan</p>
            </div>
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300"><Icon name="lock" /></span>
              <p className="mt-3 text-xs font-black text-white">Data Terisolasi</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Aman per cabang</p>
            </div>
          </div>
        </div>

        <div className="relative flex items-center justify-between border-t border-white/10 pt-6 text-xs font-bold text-purple-200/70">
          <span className="flex items-center gap-2.5"><Icon name="lock" className="text-emerald-400" />Hanya administrator yang dapat masuk</span>
          <span className="font-mono text-[11px] text-purple-300/50">RAJA EMAS INDONESIA</span>
        </div>
      </section>
      <section className="flex min-h-dvh items-center justify-center bg-[#FBFBFE] p-6 shadow-[-24px_0_60px_-30px_rgba(16,5,38,0.5)] sm:p-10 lg:p-16">
        <div className="w-full max-w-md">
          <div className="flex items-center gap-3 lg:hidden">
            <BrandMark className="h-11 w-11 rounded-2xl" priority />
            <div><p className="text-lg font-black text-ink">Antrian REI</p><p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-muted">Internal REI</p></div>
          </div>
          <div className="mt-8 lg:mt-0">
            <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-brand">Panel administrasi</p>
            <h2 className="mt-2 text-3xl font-black tracking-tight text-ink">Selamat datang kembali</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">Masuk menggunakan akun administrator untuk mengelola sistem antrian.</p>
          </div>
          {notice ? <Alert tone="warning" className="mt-6">{notice}</Alert> : null}
          <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
            <Field label="Email" htmlFor="admin-email" required>
              <Input id="admin-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="nama@instansi.id" autoComplete="username" required />
            </Field>
            <Field label="Kata sandi" htmlFor="admin-password" required>
              <Input id="admin-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Masukkan kata sandi" autoComplete="current-password" required />
            </Field>
            {error ? <Alert tone="danger">{error}</Alert> : null}
            <Button type="submit" size="lg" icon="lock" loading={submitting} className="w-full">Masuk ke dashboard</Button>
          </form>
          <div className="mt-6 flex justify-center">
            <ButtonLink href="/" variant="ghost" size="sm" icon="arrowLeft">Kembali ke tampilan antrian</ButtonLink>
          </div>
        </div>
      </section>
    </main>
  );
}

function AdminShell({ session, onLogout }: { session: User; onLogout: () => void }) {
  const [section, setSection] = useState<AdminSection>("ringkasan");
  const [mobileOpen, setMobileOpen] = useState(false);
  const current = NAVIGATION.find((item) => item.id === section) ?? NAVIGATION[0];

  const navigate = (next: AdminSection) => {
    setSection(next);
    setMobileOpen(false);
  };

  return (
    <div className="admin-pattern min-h-dvh text-ink">
      <a href="#admin-content" className="skip-link">Lewati ke konten</a>
      <aside className="fixed inset-y-0 left-0 z-50 hidden w-72 flex-col bg-navy text-white lg:flex">
        <div className="relative border-b border-white/10 px-6 py-6">
          <div className="absolute -right-16 -top-20 h-52 w-52 rounded-full bg-brand/25 blur-3xl" />
          <div className="relative flex items-center gap-3">
            <BrandMark className="h-11 w-11 rounded-2xl" priority />
            <div><p className="text-xl font-black tracking-tight">Antrian REI</p><p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-gold">Internal REI</p></div>
          </div>
        </div>
        {session.branch ? <div className="px-4 pt-5"><div className="rounded-2xl border border-white/10 bg-white/5 p-4"><p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-slate-400">Cabang Anda</p><p className="mt-2 truncate text-sm font-extrabold">{session.branch.name}</p><p className="mt-1 text-[11px] font-semibold text-slate-400">{session.branch.code} · Data terisolasi</p></div></div> : null}
        <nav aria-label="Navigasi administrasi" className="flex-1 space-y-1 overflow-y-auto px-4 py-6">
          {NAVIGATION.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              aria-current={section === item.id ? "page" : undefined}
              className={cx(
                "flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-extrabold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand/30",
                section === item.id ? "bg-white/10 text-white shadow-inner" : "text-slate-400 hover:bg-white/5 hover:text-white",
              )}
            >
              <Icon name={item.icon} className={cx("w-5", section === item.id ? "text-gold" : "text-slate-500")} />
              {item.label}
              {section === item.id ? <Icon name="chevronRight" className="ml-auto text-slate-500" /> : null}
            </button>
          ))}
        </nav>
        <div className="border-t border-white/10 p-4">
          <div className="flex items-center gap-3 rounded-2xl bg-white/5 p-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><Icon name="userShield" size="lg" /></span>
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-extrabold">{session.name}</p><p className="truncate text-[11px] font-semibold text-slate-400">{session.email}</p></div>
            <Button type="button" variant="ghost" size="icon" icon="logout" onClick={onLogout} aria-label="Keluar dari akun" className="shrink-0 text-slate-400 hover:bg-white/10 hover:text-white" />
          </div>
        </div>
      </aside>

      <header className="sticky top-0 z-40 border-b border-line bg-white/90 backdrop-blur-xl lg:hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <BrandMark className="h-10 w-10 rounded-xl" priority />
            <div className="min-w-0"><p className="truncate text-sm font-black">Panel administrasi</p><p className="truncate text-[11px] font-bold text-muted">{current.label}</p></div>
          </div>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" icon="logout" onClick={onLogout} aria-label="Keluar dari akun" />
            <Button type="button" variant="outline" size="icon" icon={mobileOpen ? "xmark" : "bars"} onClick={() => setMobileOpen((open) => !open)} aria-label={mobileOpen ? "Tutup navigasi" : "Buka navigasi"} aria-expanded={mobileOpen} aria-controls="admin-mobile-nav" />
          </div>
        </div>
        {mobileOpen ? (
          <nav id="admin-mobile-nav" aria-label="Navigasi administrasi seluler" className="grid grid-cols-2 gap-2 border-t border-line bg-white p-4 sm:grid-cols-4">
            {NAVIGATION.map((item) => (
              <button key={item.id} type="button" onClick={() => navigate(item.id)} aria-current={section === item.id ? "page" : undefined} className={cx("flex items-center gap-2 rounded-xl border px-3 py-3 text-left text-xs font-extrabold", section === item.id ? "border-brand bg-brand-soft text-brand-dark" : "border-line text-muted hover:bg-slate-50")}>
                <Icon name={item.icon} />{item.label}
              </button>
            ))}
          </nav>
        ) : null}
      </header>

      <div className="flex min-h-dvh flex-col lg:pl-72">
        <main id="admin-content" className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          {section === "ringkasan" ? <DashboardSection branch={session.branch} /> : null}
          {section === "harga" ? <GoldPricesSection /> : null}
          {section === "tiket" ? <TicketsSection /> : null}
          {section === "pelanggan" ? <CustomersSection branch={session.branch} /> : null}
          {section === "booking" ? <BookingsSection /> : null}
          {section === "layanan" ? <ServicesSection /> : null}
          {section === "loket" ? <CountersSection currentUser={session} /> : null}
          {section === "staf" ? <StaffSection currentUser={session} /> : null}
          {section === "pengaturan" ? <SettingsSection branch={session.branch} /> : null}
        </main>
        <footer className="border-t border-line bg-white/70 px-4 py-5 text-center text-xs font-bold text-muted sm:px-6 lg:px-8">© 2026 Raja Emas Indonesia | Sistem Antrian</footer>
      </div>
    </div>
  );
}

function DashboardSection({ branch }: { branch: User["branch"] }) {
  const [date, setDate] = useState(businessDateInputValue);
  const resource = useRemoteData<AdminDashboard>(() => api.adminDashboard(date), [date]);
  const dashboard = resource.data;
  const maxBusy = Math.max(1, ...(dashboard?.busy_hours.items.map((item) => item.count) ?? []));
  const branchCode = branch?.code ?? dashboard?.branch.code;

  return (
    <div>
      <section className="relative mb-5 overflow-hidden rounded-3xl bg-navy p-6 text-white shadow-xl sm:p-8">
        <div className="absolute -right-20 -top-24 h-72 w-72 rounded-full bg-brand/30 blur-3xl" />
        <div className="absolute bottom-0 right-1/4 h-32 w-32 rounded-full bg-gold/10 blur-2xl" />
        <div className="relative flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-gold">Operasional cabang</p>
            <h1 className="mt-2 text-2xl font-black tracking-tight sm:text-3xl">{branch?.name ?? dashboard?.branch.name ?? "Ringkasan antrian"}</h1>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-300">Pantau antrean, layanan, booking, dan status WhatsApp cabang Anda.</p>
            <div className="mt-4 flex flex-wrap gap-2"><Badge tone="gold">{branchCode ?? "PUSAT"}</Badge><Badge tone="success"><Icon name="shield" />Khusus cabang ini</Badge></div>
          </div>
          <div className="flex flex-wrap gap-2"><ButtonLink href={branchCode ? `/tv?branch=${encodeURIComponent(branchCode)}` : "/tv"} target="_blank" variant="gold" icon="desktop">Buka TV cabang</ButtonLink><ButtonLink href={branchCode ? `/kiosk?branch=${encodeURIComponent(branchCode)}` : "/kiosk"} target="_blank" variant="outline" icon="qrcode" className="border-white/15 bg-white/5 text-white hover:bg-white/10">Buka kiosk</ButtonLink><Button variant="ghost" size="icon" icon="refresh" loading={resource.refreshing} onClick={() => void resource.reload(true)} aria-label="Segarkan ringkasan" className="text-white hover:bg-white/10" /></div>
        </div>
      </section>
      <Card className="mb-5 p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <Field label="Tanggal laporan" htmlFor="dashboard-date" className="sm:max-w-56">
            <Input id="dashboard-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} required />
          </Field>
          <p className="text-xs font-semibold text-muted">Menampilkan rekap antrean sesuai tanggal yang dipilih.</p>
        </div>
      </Card>
      {resource.error && !dashboard ? <Card className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></Card> : resource.loading ? <Card><LoadingState label="Memuat ringkasan..." /></Card> : dashboard ? (
        <>
          {resource.error ? <Alert tone="danger" className="mb-4">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
            <StatCard icon="ticket" label="Total tiket" value={dashboard.daily.totals.total} detail={formatDate(dashboard.daily.date)} />
            <StatCard icon="circleCheck" label="Selesai" value={dashboard.daily.totals.completed} detail={`${dashboard.daily.totals.cancelled} dibatalkan`} tone="blue" />
            <StatCard icon="users" label="Menunggu" value={dashboard.active_waiting} detail="Antrian aktif" tone="gold" />
            <StatCard icon="headset" label="Dilayani" value={dashboard.active_serving} detail="Sedang berlangsung" tone="navy" />
            <StatCard icon="whatsapp" label="WhatsApp Cabang" value={dashboard.apico_id_enabled ? "Aktif" : "Nonaktif"} detail="Notifikasi otomatis" tone="brand" />
          </div>
          <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(320px,0.75fr)]">
            <Card className="overflow-hidden">
              <div className="border-b border-line px-5 py-4 sm:px-6">
                <h2 className="font-black text-ink">Laporan harian per layanan</h2>
                <p className="mt-1 text-xs text-muted">Rata-rata durasi hanya menghitung tiket yang telah selesai.</p>
              </div>
              {dashboard.daily.items.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[900px] border-collapse">
                    <caption className="sr-only">Laporan tiket harian per layanan</caption>
                    <thead className="bg-slate-50"><tr>{["Layanan", "Total", "Menunggu", "Dipanggil", "Dilayani", "Selesai", "Dilewati", "Batal", "Rata-rata"].map((label) => <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-line">
                      {dashboard.daily.items.map((item) => (
                        <tr key={item.service_id} className="hover:bg-slate-50/70">
                          <td className={TABLE_CELL}><p className="font-extrabold">{item.service_name}</p><p className="text-xs font-bold text-muted">{item.service_code}</p></td>
                          <td className={cx(TABLE_CELL, "font-black")}>{item.total}</td>
                          <td className={TABLE_CELL}>{item.waiting}</td>
                          <td className={TABLE_CELL}>{item.called}</td>
                          <td className={TABLE_CELL}>{item.serving}</td>
                          <td className={cx(TABLE_CELL, "font-bold text-emerald-700")}>{item.completed}</td>
                          <td className={TABLE_CELL}>{item.skipped}</td>
                          <td className={TABLE_CELL}>{item.cancelled}</td>
                          <td className={TABLE_CELL}>{Math.round(item.average_duration_minutes)} mnt</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-50"><tr><th scope="row" className={cx(TABLE_CELL, "font-black")}>Total</th><td className={cx(TABLE_CELL, "font-black")}>{dashboard.daily.totals.total}</td><td className={TABLE_CELL}>-</td><td className={TABLE_CELL}>-</td><td className={TABLE_CELL}>-</td><td className={cx(TABLE_CELL, "font-black text-emerald-700")}>{dashboard.daily.totals.completed}</td><td className={TABLE_CELL}>-</td><td className={TABLE_CELL}>{dashboard.daily.totals.cancelled}</td><td className={TABLE_CELL}>{Math.round(dashboard.daily.totals.average_duration_minutes)} mnt</td></tr></tfoot>
                  </table>
                </div>
              ) : <EmptyState icon="chart" title="Belum ada laporan" description="Tidak ada tiket yang tercatat pada tanggal ini." />}
            </Card>
            <Card className="p-5 sm:p-6">
              <div className="flex items-start justify-between gap-3">
                <div><h2 className="font-black text-ink">Jam tersibuk</h2><p className="mt-1 text-xs text-muted">Jumlah tiket berdasarkan waktu ambil.</p></div>
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600"><Icon name="clock" size="lg" /></span>
              </div>
              {dashboard.busy_hours.items.length ? (
                <div className="mt-6 space-y-4">
                  {dashboard.busy_hours.items.map((item) => (
                    <div key={item.hour} className="grid grid-cols-[54px_minmax(0,1fr)_28px] items-center gap-3">
                      <span className="text-xs font-extrabold text-muted">{String(item.hour).padStart(2, "0")}:00</span>
                      <div className="h-3 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`Pukul ${item.hour}: ${item.count} tiket`}>
                        <div className="h-full rounded-full bg-gradient-to-r from-brand to-blue transition-[width]" style={{ width: `${item.count ? Math.max(4, (item.count / maxBusy) * 100) : 0}%` }} />
                      </div>
                      <span className="text-right text-xs font-black text-ink">{item.count}</span>
                    </div>
                  ))}
                </div>
              ) : <EmptyState icon="clock" title="Belum ada data jam" description="Grafik akan muncul setelah ada tiket pada tanggal ini." />}
            </Card>
          </div>
        </>
      ) : <Card><EmptyState icon="chart" title="Ringkasan belum tersedia" description="Belum ada data yang dapat ditampilkan." /></Card>}
    </div>
  );
}

function GoldPricesSection() {
  const resource = useRemoteData<GoldPriceData>(() => api.prices(), []);
  const prices = resource.data;

  return (
    <div>
      <PageHeader eyebrow="Referensi pelanggan" title="Harga Emas" description="Harga jual dan harga kami beli sesuai pemetaan wilayah cabang Anda." actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />} />
      {resource.error && !prices ? <Card className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></Card> : resource.loading ? <Card><LoadingState label="Memuat harga emas..." /></Card> : prices ? (
        <Card className="p-5 sm:p-6">
          {resource.error ? <Alert tone="danger" className="mb-4">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D5D7DC] bg-gradient-to-r from-[#ECEEF2] via-[#F5F6F8] to-[#E5E7EB] px-4 py-3.5">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#D4AF37]/40 bg-white shadow-sm">
                <Icon name="goldBar" className="h-6 w-6" />
              </span>
              <div>
                <p className="font-black text-[#272A30]">Harga Emas Wilayah Cabang</p>
                <p className="mt-0.5 text-xs font-semibold text-[#8A6914]">Sumber: {prices.sumber || "API Harga REI"}</p>
              </div>
            </div>
            <Badge tone="gold">Diperbarui otomatis</Badge>
          </div>
          <GoldPrices data={prices} />
        </Card>
      ) : <Card><EmptyState icon="chart" title="Harga belum tersedia" description="Data harga emas belum dapat dimuat dari API REI." /></Card>}
    </div>
  );
}

function TicketsSection() {
  const [date, setDate] = useState(businessDateInputValue);
  const [status, setStatus] = useState<"" | TicketStatus>("");
  const [serviceId, setServiceId] = useState("");
  const [xrfTicket, setXrfTicket] = useState<Ticket | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const services = useRemoteData<Service[]>(() => api.adminServices(), []);
  const resource = useRemoteData<AdminTicketList>(
    () => api.adminTickets({ date: date || undefined, status: status || undefined, service_id: serviceId || undefined, limit: 200 }),
    [date, status, serviceId],
  );
  const tickets = resource.data;

  return (
    <div>
      <PageHeader eyebrow="Riwayat layanan" title="Tiket" description="Telusuri tiket berdasarkan tanggal, status, dan layanan, lalu lengkapi data XRF." actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      <Card className="mb-5 p-4 sm:p-5">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Tanggal" htmlFor="ticket-date"><Input id="ticket-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
          <Field label="Status" htmlFor="ticket-status">
            <Select id="ticket-status" value={status} onChange={(event) => setStatus(event.target.value as "" | TicketStatus)}>
              <option value="">Semua status</option>
              {TICKET_STATUSES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </Select>
          </Field>
          <Field label="Layanan" htmlFor="ticket-service">
            <Select id="ticket-service" value={serviceId} onChange={(event) => setServiceId(event.target.value)} disabled={services.loading}>
              <option value="">Semua layanan</option>
              {(services.data ?? []).map((service) => <option key={service.id} value={service.id}>{service.code} · {service.name}{service.active ? "" : " (nonaktif)"}</option>)}
            </Select>
          </Field>
        </div>
        {services.error ? <Alert tone="danger" className="mt-4">Daftar layanan belum dapat dimuat. Filter layanan mungkin tidak tersedia.</Alert> : null}
      </Card>
      <Card className="overflow-hidden">
        {resource.loading ? <LoadingState label="Memuat tiket..." /> : resource.error && !tickets ? <div className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></div> : tickets ? (
          <>
            {resource.error ? <Alert tone="danger" className="m-5">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div><h2 className="font-black">Daftar tiket</h2><p className="mt-0.5 text-xs text-muted">Menampilkan {tickets.items.length} dari {tickets.total} tiket</p></div>
              <Badge tone="info">{tickets.total} total</Badge>
            </div>
            {tickets.items.length ? (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[1050px] border-collapse">
                    <caption className="sr-only">Daftar tiket administrasi</caption>
                    <thead className="bg-slate-50"><tr>{["Tiket", "Pelanggan", "Layanan", "Waktu ambil", "Loket", "Status", "XRF", "Aksi"].map((label) => <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-line">
                      {tickets.items.map((ticket) => (
                        <tr key={ticket.id} className="hover:bg-slate-50/70">
                          <td className={TABLE_CELL}><p className="font-black text-navy">{ticket.ticket_code}</p><p className="text-xs text-muted">{ticket.service.code}</p></td>
                          <td className={TABLE_CELL}><p className="font-bold">{ticket.customer_name || "Pelanggan umum"}</p><p className="text-xs text-muted">{ticket.phone || "-"}</p></td>
                          <td className={TABLE_CELL}>{ticket.service.name}</td>
                          <td className={TABLE_CELL}><p className="font-bold">{formatTime(ticket.queued_at)}</p><p className="text-xs text-muted">{formatDate(ticket.ticket_date)}</p></td>
                          <td className={TABLE_CELL}>{ticket.counter?.name ?? "-"}</td>
                          <td className={TABLE_CELL}><TicketBadge status={ticket.status} /></td>
                          <td className={TABLE_CELL}><p className="max-w-40 truncate font-bold" title={ticket.xrf_reference ?? undefined}>{ticket.xrf_reference || "-"}</p>{ticket.xrf_result ? <p className="max-w-40 truncate text-xs text-muted" title={ticket.xrf_result}>{ticket.xrf_result}</p> : null}</td>
                          <td className={TABLE_CELL}><Button type="button" variant="outline" size="sm" icon="edit" onClick={() => setXrfTicket(ticket)}>Edit XRF</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="divide-y divide-line md:hidden">
                  {tickets.items.map((ticket) => (
                    <article key={ticket.id} className="space-y-4 p-5">
                      <div className="flex items-start justify-between gap-3"><div><p className="text-xl font-black text-navy">{ticket.ticket_code}</p><p className="text-xs font-bold text-muted">{ticket.service.code} · {ticket.service.name}</p></div><TicketBadge status={ticket.status} /></div>
                      <dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="text-xs text-muted">Pelanggan</dt><dd className="font-bold">{ticket.customer_name || "Pelanggan umum"}</dd><dd className="text-xs text-muted">{ticket.phone || "-"}</dd></div><div><dt className="text-xs text-muted">Waktu</dt><dd className="font-bold">{formatTime(ticket.queued_at)}</dd></div><div><dt className="text-xs text-muted">Loket</dt><dd className="font-bold">{ticket.counter?.name ?? "-"}</dd></div><div><dt className="text-xs text-muted">Referensi XRF</dt><dd className="truncate font-bold">{ticket.xrf_reference || "-"}</dd></div></dl>
                      <Button type="button" variant="outline" size="sm" icon="edit" onClick={() => setXrfTicket(ticket)} className="w-full">Edit XRF</Button>
                    </article>
                  ))}
                </div>
              </>
            ) : <EmptyState icon="ticket" title="Tiket tidak ditemukan" description="Ubah filter atau tanggal untuk melihat tiket lainnya." action={<Button type="button" variant="outline" size="sm" icon="refresh" onClick={() => void resource.reload()}>Muat ulang</Button>} />}
          </>
        ) : <EmptyState icon="ticket" title="Belum ada data tiket" description="Tiket akan tampil di sini setelah tersedia." />}
      </Card>
      {xrfTicket ? <XrfModal ticket={xrfTicket} onClose={() => setXrfTicket(null)} onSaved={(message) => { setXrfTicket(null); setNotice({ tone: "success", message }); void resource.reload(true); }} /> : null}
    </div>
  );
}

type TransactionFilter = "" | "completed" | "not_transacted" | "in_progress";

function TransactionBadge({ status, outcome }: { status: TicketStatus; outcome?: string | null }) {
  if (status === "completed") {
    if (outcome === "no_transaction") return <Badge tone="danger">Tidak transaksi</Badge>;
    return <Badge tone="success">Jadi transaksi</Badge>;
  }
  if (status === "skipped" || status === "cancelled") return <Badge tone="danger">Tidak transaksi</Badge>;
  return <Badge tone="gold">Dalam proses</Badge>;
}

function CustomersSection({ branch }: { branch?: BranchIdentity | null }) {
  const [search, setSearch] = useState("");
  const [txFilter, setTxFilter] = useState<TransactionFilter>("");
  const resource = useRemoteData<AdminTicketList>(
    () => api.adminTickets({ search: search.trim() || undefined, limit: 500 }),
    [search],
  );

  useEffect(() => {
    const timer = window.setInterval(() => void resource.reload(true), 10000);
    return () => window.clearInterval(timer);
  }, [resource.reload]);

  const allCustomerTickets = (resource.data?.items ?? []).filter((ticket) => {
    const isTransacted = ticket.status === "completed" && ticket.transaction_outcome !== "no_transaction";
    const isNotTransacted =
      ticket.status === "skipped" ||
      ticket.status === "cancelled" ||
      (ticket.status === "completed" && ticket.transaction_outcome === "no_transaction");
    if (txFilter === "completed") return isTransacted;
    if (txFilter === "not_transacted") return isNotTransacted;
    if (txFilter === "in_progress") return ticket.status === "waiting" || ticket.status === "called" || ticket.status === "serving";
    return true;
  });

  return (
    <div>
      <PageHeader
        eyebrow={branch ? `Cabang ${branch.name}` : "Pelanggan cabang"}
        title="Pelanggan"
        description="Detail nama, no. HP, nomor tiket, layanan (jual/beli), dan status transaksi pelanggan pada cabang ini."
        actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />}
      />
      <Card className="mb-5 p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="grid flex-1 gap-3 sm:grid-cols-2 sm:max-w-xl">
            <Field label="Cari pelanggan" htmlFor="customer-search">
              <Input
                id="customer-search"
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Cari nama, no. HP, atau no. tiket..."
              />
            </Field>
            <Field label="Status transaksi" htmlFor="customer-tx-filter">
              <Select id="customer-tx-filter" value={txFilter} onChange={(event) => setTxFilter(event.target.value as TransactionFilter)}>
                <option value="">Semua status</option>
                <option value="completed">Jadi transaksi</option>
                <option value="not_transacted">Tidak transaksi</option>
                <option value="in_progress">Dalam proses</option>
              </Select>
            </Field>
          </div>
          {branch ? (
            <Badge tone="info">Cabang: {branch.name} ({branch.code})</Badge>
          ) : null}
        </div>
      </Card>
      <Card className="overflow-hidden">
        {resource.loading ? (
          <LoadingState label="Memuat data pelanggan..." />
        ) : resource.error && !resource.data ? (
          <div className="p-6">
            <ErrorState error={resource.error} onRetry={() => void resource.reload()} />
          </div>
        ) : (
          <>
            {resource.error ? <Alert tone="danger" className="m-5">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div>
                <h2 className="font-black">Detail pelanggan cabang</h2>
                <p className="mt-0.5 text-xs text-muted">Menampilkan {allCustomerTickets.length} data kunjungan pelanggan pada cabang ini</p>
              </div>
              <Badge tone="info">{allCustomerTickets.length} data</Badge>
            </div>
            {allCustomerTickets.length ? (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[980px] border-collapse">
                    <caption className="sr-only">Daftar detail pelanggan cabang</caption>
                    <thead className="bg-slate-50">
                      <tr>
                        {["Nama", "No. HP", "No. Tiket", "Layanan", "Waktu", "Status antrean", "Status transaksi"].map((label) => (
                          <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {allCustomerTickets.map((ticket) => (
                        <tr key={ticket.id} className="hover:bg-slate-50/70">
                          <td className={TABLE_CELL}><p className="font-bold text-ink">{ticket.customer_name?.trim() || ticket.phone?.trim() || "Pelanggan umum"}</p></td>
                          <td className={TABLE_CELL}><span className="font-mono text-xs font-bold text-navy">{ticket.phone?.trim() || "-"}</span></td>
                          <td className={TABLE_CELL}><span className="font-black text-navy">{ticket.ticket_code}</span></td>
                          <td className={TABLE_CELL}>
                            <span className="font-bold text-ink">{ticket.service.name}</span>
                            <span className="ml-1.5 text-xs font-bold text-muted">({ticket.service.code})</span>
                          </td>
                          <td className={TABLE_CELL}>
                            <p className="font-bold">{formatTime(ticket.queued_at)}</p>
                            <p className="text-xs text-muted">{formatDate(ticket.ticket_date)}</p>
                          </td>
                          <td className={TABLE_CELL}><TicketBadge status={ticket.status} /></td>
                          <td className={TABLE_CELL}><TransactionBadge status={ticket.status} outcome={ticket.transaction_outcome} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="divide-y divide-line md:hidden">
                  {allCustomerTickets.map((ticket) => (
                    <article key={ticket.id} className="space-y-3 p-5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="font-black text-ink">{ticket.customer_name?.trim() || ticket.phone?.trim() || "Pelanggan umum"}</p>
                          <p className="font-mono text-xs font-bold text-muted">{ticket.phone?.trim() || "-"}</p>
                        </div>
                        <TransactionBadge status={ticket.status} outcome={ticket.transaction_outcome} />
                      </div>
                      <dl className="grid grid-cols-2 gap-3 text-sm">
                        <div><dt className="text-xs text-muted">No. Tiket</dt><dd className="font-black text-navy">{ticket.ticket_code}</dd></div>
                        <div><dt className="text-xs text-muted">Layanan</dt><dd className="font-bold">{ticket.service.name} ({ticket.service.code})</dd></div>
                        <div><dt className="text-xs text-muted">Status antrean</dt><dd><TicketBadge status={ticket.status} /></dd></div>
                        <div><dt className="text-xs text-muted">Waktu</dt><dd className="font-bold">{formatTime(ticket.queued_at)} · {formatDate(ticket.ticket_date)}</dd></div>
                      </dl>
                    </article>
                  ))}
                </div>
              </>
            ) : (
              <EmptyState
                icon="users"
                title="Belum ada data pelanggan"
                description="Pelanggan yang memasukkan nama atau no. HP saat mengambil antrean di cabang ini akan tampil di sini."
                action={<Button type="button" variant="outline" size="sm" icon="refresh" onClick={() => void resource.reload()}>Muat ulang</Button>}
              />
            )}
          </>
        )}
      </Card>
    </div>
  );
}

function XrfModal({ ticket, onClose, onSaved }: { ticket: Ticket; onClose: () => void; onSaved: (message: string) => void }) {
  const [reference, setReference] = useState(ticket.xrf_reference ?? "");
  const [result, setResult] = useState(ticket.xrf_result ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (reference.length > 160 || result.length > 5000) {
      setError("Referensi maksimal 160 karakter dan hasil maksimal 5.000 karakter.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.updateXrf(ticket.id, reference.trim(), result.trim());
      onSaved(`Data XRF tiket ${ticket.ticket_code} berhasil disimpan.`);
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={() => { if (!saving) onClose(); }} title={`Edit XRF · ${ticket.ticket_code}`} description={`${ticket.service.name} · ${ticket.customer_name || "Pelanggan umum"}`} size="lg" footer={<><Button type="button" variant="outline" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="xrf-form" icon="check" loading={saving}>Simpan XRF</Button></>}>
      <form id="xrf-form" onSubmit={submit} className="space-y-5">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <Field label="Referensi XRF" htmlFor="xrf-reference" hint="Maksimal 160 karakter. Kosongkan untuk menghapus nilai.">
          <Input id="xrf-reference" value={reference} onChange={(event) => setReference(event.target.value)} maxLength={160} placeholder="Nomor referensi pemeriksaan" />
        </Field>
        <Field label="Hasil XRF" htmlFor="xrf-result" hint="Maksimal 5.000 karakter. Kosongkan untuk menghapus nilai.">
          <Textarea id="xrf-result" value={result} onChange={(event) => setResult(event.target.value)} maxLength={5000} rows={7} placeholder="Catatan hasil pemeriksaan XRF" />
        </Field>
      </form>
    </Modal>
  );
}

function bookingCanConvert(booking: Booking): boolean {
  return !booking.ticket_id && (booking.status === "scheduled" || booking.status === "confirmed") && booking.booking_date === businessDateInputValue();
}

function bookingBlockReason(booking: Booking): string | null {
  if (booking.status === "cancelled" || booking.status === "completed") return "Booking berstatus final tidak dapat dikonversi.";
  if (booking.ticket_id) return "Booking sudah dikonversi menjadi tiket.";
  if (booking.booking_date !== businessDateInputValue()) return "Booking hanya dapat dikonversi pada tanggal booking.";
  return null;
}

function parseScannedBookingQuery(raw: string): { idOrPrefix: string; phone?: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("REI-BOOKING|")) {
    const parts = trimmed.split("|");
    return { idOrPrefix: (parts[1] ?? "").trim(), phone: parts[4]?.trim() };
  }
  return { idOrPrefix: trimmed.replace(/^#/, "").trim() };
}

function BookingsSection() {
  const [date, setDate] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | BookingStatus>("");
  const [actionId, setActionId] = useState<Id | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [scanInput, setScanInput] = useState("");
  const [scanLoading, setScanLoading] = useState(false);
  const [scanResult, setScanResult] = useState<{ found: boolean; booking?: Booking; message: string } | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const resource = useRemoteData<Booking[]>(() => api.adminBookings(date), [date]);
  const bookings = resource.data;

  const verifyScannedValue = useCallback(async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setScanLoading(true);
    setScanResult(null);
    try {
      const { idOrPrefix, phone } = parseScannedBookingQuery(trimmed);
      const needle = idOrPrefix.toLowerCase();
      let pool = bookings ?? [];
      let match = pool.find(
        (b) =>
          String(b.id).toLowerCase() === needle ||
          String(b.id).toLowerCase().startsWith(needle) ||
          (phone && b.phone === phone && String(b.id).toLowerCase().startsWith(needle)),
      );
      if (!match) {
        pool = await api.adminBookings("");
        match = pool.find(
          (b) =>
            String(b.id).toLowerCase() === needle ||
            String(b.id).toLowerCase().startsWith(needle),
        );
      }
      if (!match) {
        setScanResult({ found: false, message: `Kode booking "${idOrPrefix}" tidak ditemukan di sistem.` });
      } else if (match.ticket_id) {
        setScanResult({ found: true, booking: match, message: "Booking ini sudah pernah digunakan dan dikonversi menjadi tiket." });
      } else if (match.status === "cancelled" || match.status === "completed") {
        setScanResult({ found: true, booking: match, message: `Booking berstatus "${match.status}" dan tidak dapat digunakan.` });
      } else if (match.booking_date !== businessDateInputValue()) {
        setScanResult({ found: true, booking: match, message: `Jadwal booking adalah ${formatDate(match.booking_date)}, bukan hari ini.` });
      } else {
        setScanResult({ found: true, booking: match, message: "Booking valid untuk hari ini dan siap dikonversi menjadi tiket." });
      }
    } catch (failure) {
      setScanResult({ found: false, message: errorMessage(failure) });
    } finally {
      setScanLoading(false);
    }
  }, [bookings]);

  useEffect(() => {
    if (!cameraOpen) return;
    let active = true;
    let stream: MediaStream | null = null;
    let rafId = 0;

    const start = async () => {
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError("Browser tidak mendukung akses kamera. Gunakan scanner USB atau ketik kode booking.");
        return;
      }
      const Detector = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => { detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>> } }).BarcodeDetector;
      if (!Detector) {
        setCameraError("Browser ini belum mendukung pembaca QR kamera otomatis. Gunakan scanner USB atau masukkan kode booking.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!active || !videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const detector = new Detector({ formats: ["qr_code"] });
        const tick = async () => {
          if (!active || !videoRef.current) return;
          try {
            const codes = await detector.detect(videoRef.current);
            const value = codes.find((c) => c.rawValue)?.rawValue;
            if (value) {
              setScanInput(value);
              setCameraOpen(false);
              void verifyScannedValue(value);
              return;
            }
          } catch {
            // ignore transient frame errors
          }
          rafId = window.requestAnimationFrame(() => void tick());
        };
        rafId = window.requestAnimationFrame(() => void tick());
      } catch {
        setCameraError("Izin kamera ditolak atau kamera tidak tersedia.");
      }
    };

    void start();
    return () => {
      active = false;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [cameraOpen, verifyScannedValue]);
  const filteredBookings = (bookings ?? []).filter((booking) => {
    const term = search.trim().toLocaleLowerCase("id-ID");
    const matchesSearch = !term || booking.customer_name.toLocaleLowerCase("id-ID").includes(term) || booking.phone.includes(term) || booking.service.name.toLocaleLowerCase("id-ID").includes(term);
    return matchesSearch && (!statusFilter || booking.status === statusFilter);
  });
  const scheduledCount = (bookings ?? []).filter((booking) => booking.status === "scheduled").length;
  const confirmedCount = (bookings ?? []).filter((booking) => booking.status === "confirmed").length;
  const ticketCount = (bookings ?? []).filter((booking) => Boolean(booking.ticket_id)).length;

  const updateStatus = async (booking: Booking, status: BookingStatus) => {
    if (status === booking.status || booking.status === "cancelled" || booking.status === "completed") return;
    if (status === "completed" && !booking.ticket_id) {
      setNotice({ tone: "danger", message: "Booking belum memiliki tiket sehingga tidak dapat diselesaikan." });
      return;
    }
    setActionId(booking.id);
    setNotice(null);
    try {
      await api.updateBookingStatus(booking.id, status);
      setNotice({ tone: "success", message: `Status booking ${booking.customer_name} berhasil diperbarui.` });
      await resource.reload(true);
    } catch (failure) {
      setNotice({ tone: "danger", message: errorMessage(failure) });
    } finally {
      setActionId(null);
    }
  };

  const convert = async (booking: Booking) => {
    if (!bookingCanConvert(booking)) {
      setNotice({ tone: "danger", message: bookingBlockReason(booking) ?? "Booking tidak dapat dikonversi." });
      return;
    }
    setActionId(booking.id);
    setNotice(null);
    try {
      const updated = await api.convertBooking(booking.id);
      setNotice({ tone: "success", message: `Booking ${updated.customer_name} berhasil dikonversi menjadi tiket.` });
      setScanResult((prev) => (prev?.booking?.id === updated.id ? { found: true, booking: updated, message: "Booking berhasil dikonversi menjadi tiket antrian." } : prev));
      await resource.reload(true);
    } catch (failure) {
      setNotice({ tone: "danger", message: errorMessage(failure) });
    } finally {
      setActionId(null);
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Jadwal pelanggan" title="Booking" description="Konfirmasi jadwal, ubah status, dan konversikan booking menjadi tiket pada hari pelayanan." actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      <Card className="mb-5 border-purple-200/80 bg-gradient-to-r from-[#F5F3FF]/80 to-white p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="flex-1">
            <Field label="Scan QR / Kode Booking" htmlFor="booking-qr-scan">
              <Input
                id="booking-qr-scan"
                value={scanInput}
                onChange={(event) => setScanInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void verifyScannedValue(scanInput);
                  }
                }}
                placeholder="Scan QR atau masukkan kode booking..."
              />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" icon="check" loading={scanLoading} onClick={() => void verifyScannedValue(scanInput)}>
              Validasi Kode
            </Button>
            <Button type="button" variant="outline" icon="qrcode" onClick={() => setCameraOpen((v) => !v)}>
              {cameraOpen ? "Tutup Kamera" : "Scan Kamera"}
            </Button>
          </div>
        </div>
        {cameraOpen ? (
          <div className="mt-4 overflow-hidden rounded-2xl border border-purple-200 bg-black p-2">
            {cameraError ? (
              <p className="p-4 text-center text-xs font-semibold text-amber-200">{cameraError}</p>
            ) : (
              <video ref={videoRef} playsInline muted className="mx-auto max-h-64 w-full rounded-xl object-cover" />
            )}
          </div>
        ) : null}
        {scanResult ? (
          <div className={cx("mt-4 rounded-2xl border p-4 text-xs", scanResult.booking && bookingCanConvert(scanResult.booking) ? "border-emerald-200 bg-emerald-50/70" : "border-amber-200 bg-amber-50/70")}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-black text-ink">{scanResult.message}</p>
                {scanResult.booking ? (
                  <p className="mt-1 text-slate-600">
                    <span className="font-extrabold">{scanResult.booking.customer_name}</span> ({scanResult.booking.phone}) · {scanResult.booking.service.name} · {formatDate(scanResult.booking.booking_date)} {formatTime(scanResult.booking.booking_time)}
                  </p>
                ) : null}
              </div>
              {scanResult.booking && bookingCanConvert(scanResult.booking) ? (
                <Button type="button" size="sm" icon="forward" loading={actionId !== null && sameId(actionId, scanResult.booking.id)} onClick={() => void convert(scanResult.booking!)}>
                  Konversi ke Tiket
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Card>
      <Card className="mb-5 p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-[1.3fr_0.8fr_0.8fr_auto] xl:items-end">
          <Field label="Cari booking" htmlFor="booking-search" hint="Nama pelanggan, nomor WhatsApp, atau layanan."><Input id="booking-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Contoh: Siti atau 0812…" /></Field>
          <Field label="Tanggal booking" htmlFor="booking-date"><Input id="booking-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
          <Field label="Status" htmlFor="booking-status-filter"><Select id="booking-status-filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as "" | BookingStatus)}><option value="">Semua status</option><option value="scheduled">Terjadwal</option><option value="confirmed">Dikonfirmasi</option><option value="cancelled">Dibatalkan</option><option value="completed">Selesai</option></Select></Field>
          <Button type="button" variant="outline" icon="xmark" onClick={() => { setSearch(""); setStatusFilter(""); setDate(""); }}>Reset filter</Button>
        </div>
        <p className="mt-3 text-xs font-semibold text-muted">Tanpa tanggal, daftar menampilkan maksimal 500 booking sesuai urutan tanggal dan jam.</p>
      </Card>
      <Card className="overflow-hidden">
        {resource.loading ? <LoadingState label="Memuat booking..." /> : resource.error && !bookings ? <div className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></div> : bookings ? (
          <>
            {resource.error ? <Alert tone="danger" className="m-5">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
            <div className="flex flex-col gap-4 border-b border-line px-5 py-4 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="font-black">Daftar booking</h2><p className="mt-0.5 text-xs text-muted">Menampilkan {filteredBookings.length} dari {bookings.length} booking</p></div><div className="flex flex-wrap gap-2"><Badge tone="gold">{scheduledCount} terjadwal</Badge><Badge tone="info">{confirmedCount} dikonfirmasi</Badge><Badge tone="success">{ticketCount} jadi tiket</Badge></div></div>
            {filteredBookings.length ? (
              <>
                <div className="hidden overflow-x-auto lg:block">
                  <table className="w-full min-w-[980px] border-collapse">
                    <caption className="sr-only">Daftar booking pelanggan</caption>
                    <thead className="bg-slate-50"><tr>{["Pelanggan", "Layanan", "Jadwal", "Status", "Tiket", "Ubah status", "Konversi"].map((label) => <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-line">
                      {filteredBookings.map((booking) => {
                        const final = booking.status === "cancelled" || booking.status === "completed";
                        const busy = actionId !== null && sameId(actionId, booking.id);
                        const blockReason = bookingBlockReason(booking);
                        return (
                          <tr key={booking.id} className="hover:bg-slate-50/70">
                            <td className={TABLE_CELL}><p className="font-extrabold">{booking.customer_name}</p><p className="text-xs text-muted">{booking.phone}</p></td>
                            <td className={TABLE_CELL}><p className="font-bold">{booking.service.name}</p><p className="text-xs text-muted">{booking.service.code}</p></td>
                            <td className={TABLE_CELL}><p className="font-bold">{formatDate(booking.booking_date)}</p><p className="text-xs text-muted">{formatTime(booking.booking_time)}</p></td>
                            <td className={TABLE_CELL}><BookingBadge status={booking.status} /></td>
                            <td className={TABLE_CELL}>{booking.ticket_id ? <Badge tone="success"><Icon name="check" />Sudah dibuat</Badge> : <span className="text-muted">Belum</span>}</td>
                            <td className={TABLE_CELL}>
                              <Select aria-label={`Ubah status booking ${booking.customer_name}`} value={booking.status} disabled={final || busy} onChange={(event) => void updateStatus(booking, event.target.value as BookingStatus)} className="min-w-40">
                                {BOOKING_STATUSES.map((status) => <option key={status} value={status} disabled={status === "completed" && !booking.ticket_id}>{status === "scheduled" ? "Terjadwal" : status === "confirmed" ? "Dikonfirmasi" : status === "cancelled" ? "Dibatalkan" : "Selesai"}</option>)}
                              </Select>
                              {final ? <p className="mt-1 text-[11px] text-muted">Status final tidak dapat diubah.</p> : null}
                            </td>
                            <td className={TABLE_CELL}>
                              <Button type="button" variant={bookingCanConvert(booking) ? "primary" : "outline"} size="sm" icon="forward" loading={busy} disabled={!bookingCanConvert(booking) || actionId !== null} onClick={() => void convert(booking)} title={blockReason ?? "Konversikan booking menjadi tiket"}>Konversi</Button>
                              {blockReason ? <p className="mt-1 max-w-52 text-[11px] leading-relaxed text-muted">{blockReason}</p> : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="divide-y divide-line lg:hidden">
                  {filteredBookings.map((booking) => {
                    const final = booking.status === "cancelled" || booking.status === "completed";
                    const busy = actionId !== null && sameId(actionId, booking.id);
                    const blockReason = bookingBlockReason(booking);
                    return (
                      <article key={booking.id} className="space-y-4 p-5">
                        <div className="flex items-start justify-between gap-3"><div><h3 className="font-black">{booking.customer_name}</h3><p className="text-xs text-muted">{booking.phone}</p></div><BookingBadge status={booking.status} /></div>
                        <div className="rounded-xl bg-slate-50 p-3"><p className="text-sm font-bold">{booking.service.name}</p><p className="mt-1 text-xs text-muted">{formatDate(booking.booking_date)} · {formatTime(booking.booking_time)}</p></div>
                        <Field label="Ubah status" htmlFor={`booking-status-${booking.id}`}>
                          <Select id={`booking-status-${booking.id}`} value={booking.status} disabled={final || busy} onChange={(event) => void updateStatus(booking, event.target.value as BookingStatus)}>
                            {BOOKING_STATUSES.map((status) => <option key={status} value={status} disabled={status === "completed" && !booking.ticket_id}>{status === "scheduled" ? "Terjadwal" : status === "confirmed" ? "Dikonfirmasi" : status === "cancelled" ? "Dibatalkan" : "Selesai"}</option>)}
                          </Select>
                        </Field>
                        <Button type="button" variant={bookingCanConvert(booking) ? "primary" : "outline"} size="sm" icon="forward" loading={busy} disabled={!bookingCanConvert(booking) || actionId !== null} onClick={() => void convert(booking)} className="w-full">Konversi menjadi tiket</Button>
                        {blockReason ? <p className="text-xs leading-relaxed text-muted">{blockReason}</p> : null}
                      </article>
                    );
                  })}
                </div>
              </>
            ) : <EmptyState icon="calendarDays" title="Booking tidak ditemukan" description={bookings.length ? "Coba ubah kata pencarian atau filter status." : "Belum ada booking untuk tanggal yang dipilih."} />}
          </>
        ) : <EmptyState icon="calendarDays" title="Belum ada booking" description="Booking pelanggan akan tampil di sini." />}
      </Card>
    </div>
  );
}

type ServiceDraft = { duration: string; sortOrder: string; active: boolean };

function serviceDraft(service: Service): ServiceDraft {
  return {
    duration: String(service.avg_duration_minutes),
    sortOrder: String(service.sort_order),
    active: service.active,
  };
}

function ServicesSection() {
  const resource = useRemoteData<Service[]>(() => api.adminServices(), []);
  const [editing, setEditing] = useState<Service | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  return (
    <div>
      <PageHeader eyebrow="Katalog pelayanan" title="Layanan" description="Empat layanan standar REI. Atur estimasi durasi, urutan tampil, dan ketersediaan tanpa mengubah kode atau nama." actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      <Alert tone="info" className="mb-5">Katalog dikunci pada BELI, JUAL, CEK BARANG, dan TANYA HARGA. Layanan nonaktif tidak muncul di kiosk maupun WhatsApp.</Alert>
      <Card className="overflow-hidden">
        {resource.loading ? <LoadingState label="Memuat layanan..." /> : resource.error && !resource.data ? <div className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></div> : resource.data ? (
          <>
            {resource.error ? <Alert tone="danger" className="m-5">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
            {resource.data.length ? (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[680px] border-collapse">
                    <caption className="sr-only">Daftar layanan standar</caption>
                    <thead className="bg-slate-50"><tr>{["Kode", "Nama layanan", "Durasi", "Urutan", "Status", "Aksi"].map((label) => <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-line">{resource.data.map((service) => (
                      <tr key={service.id} className="hover:bg-slate-50/70">
                        <td className={TABLE_CELL}><Badge tone="gold">{service.code}</Badge></td>
                        <td className={cx(TABLE_CELL, "font-extrabold")}>{service.name}</td>
                        <td className={TABLE_CELL}>{service.avg_duration_minutes} menit</td>
                        <td className={TABLE_CELL}>{service.sort_order}</td>
                        <td className={TABLE_CELL}><ActiveBadge active={service.active} /></td>
                        <td className={TABLE_CELL}><Button type="button" variant="outline" size="sm" icon="edit" onClick={() => setEditing(service)}>Atur layanan</Button></td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <div className="divide-y divide-line md:hidden">{resource.data.map((service) => (
                  <article key={service.id} className="space-y-4 p-5">
                    <div className="flex items-start justify-between gap-3"><div><Badge tone="gold">{service.code}</Badge><h3 className="mt-2 font-black">{service.name}</h3></div><ActiveBadge active={service.active} /></div>
                    <div className="grid grid-cols-2 gap-3 text-sm"><div><p className="text-xs text-muted">Estimasi durasi</p><p className="font-bold">{service.avg_duration_minutes} menit</p></div><div><p className="text-xs text-muted">Urutan tampil</p><p className="font-bold">{service.sort_order}</p></div></div>
                    <Button type="button" variant="outline" size="sm" icon="edit" onClick={() => setEditing(service)} className="w-full">Atur layanan</Button>
                  </article>
                ))}</div>
              </>
            ) : <EmptyState icon="route" title="Layanan standar belum tersedia" description="Jalankan bootstrap backend untuk membuat BELI, JUAL, CEK BARANG, dan TANYA HARGA." />}
          </>
        ) : null}
      </Card>
      {editing ? <ServiceFormModal key={editing.id} service={editing} onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); setNotice({ tone: "success", message }); void resource.reload(true); }} /> : null}
    </div>
  );
}

function ServiceFormModal({ service, onClose, onSaved }: { service: Service; onClose: () => void; onSaved: (message: string) => void }) {
  const [draft, setDraft] = useState<ServiceDraft>(() => serviceDraft(service));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const duration = Number(draft.duration);
    const sortOrder = Number(draft.sortOrder);
    if (!Number.isInteger(duration) || duration < 1 || duration > 240) {
      setError("Durasi harus berupa angka bulat 1-240 menit.");
      return;
    }
    if (!Number.isInteger(sortOrder)) {
      setError("Urutan tampil harus berupa angka bulat.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.updateService(service.id, { avg_duration_minutes: duration, sort_order: sortOrder, active: draft.active });
      onSaved(`Layanan ${service.name} berhasil diperbarui.`);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={() => { if (!saving) onClose(); }} title={`Atur ${service.name}`} description={`${service.code} · Nama dan kode mengikuti katalog standar REI.`} footer={<><Button type="button" variant="outline" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="service-form" icon="check" loading={saving}>Simpan layanan</Button></>}>
      <form id="service-form" onSubmit={submit} className="space-y-5">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Durasi rata-rata" htmlFor="service-duration" required hint="1-240 menit"><Input id="service-duration" type="number" min={1} max={240} step={1} value={draft.duration} onChange={(event) => setDraft((current) => ({ ...current, duration: event.target.value }))} required /></Field>
          <Field label="Urutan tampil" htmlFor="service-order" required hint="Angka lebih kecil tampil lebih awal."><Input id="service-order" type="number" step={1} value={draft.sortOrder} onChange={(event) => setDraft((current) => ({ ...current, sortOrder: event.target.value }))} required /></Field>
        </div>
        <Checkbox id="service-active" checked={draft.active} onChange={(active) => setDraft((current) => ({ ...current, active }))} label="Layanan aktif" description="Layanan nonaktif tidak dapat dipilih pelanggan, tetapi riwayatnya tetap tersimpan." />
      </form>
    </Modal>
  );
}

type CounterDraft = { name: string; serviceId: string; active: boolean };

function counterDraft(counter?: Counter | null): CounterDraft {
  const serviceId = counter?.service_id ?? counter?.service?.id ?? null;
  return { name: counter?.name ?? "", serviceId: serviceId == null ? "" : String(serviceId), active: counter?.active ?? true };
}

function CountersSection({ currentUser }: { currentUser: User }) {
  const isSuperadmin = currentUser.role === "superadmin";
  const resource = useRemoteData<Counter[]>(() => api.adminCounters(), []);
  const services = useRemoteData<Service[]>(() => api.adminServices(), []);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Counter | null>(null);
  const [deleting, setDeleting] = useState<Counter | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const remove = async () => {
    if (!deleting) return;
    setDeleteLoading(true);
    setNotice(null);
    try {
      await api.deleteCounter(deleting.id);
      setNotice({ tone: "success", message: `Loket ${deleting.name} berhasil dihapus.` });
      setDeleting(null);
      await resource.reload(true);
    } catch (failure) {
      setNotice({ tone: "danger", message: errorMessage(failure) });
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Titik pelayanan" title="Loket" description="Kelola loket dan tentukan layanan yang ditangani oleh masing-masing loket." actions={<><RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} /><Button type="button" icon="plus" onClick={() => { setEditing(null); setFormOpen(true); }}>Tambah loket</Button></>} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      {services.error ? <Alert tone="danger" className="mb-4">Daftar layanan belum dapat dimuat. Pilihan layanan pada formulir mungkin kosong.</Alert> : null}
      <Card className="overflow-hidden">
        {resource.loading ? <LoadingState label="Memuat loket..." /> : resource.error && !resource.data ? <div className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></div> : resource.data ? (
          <>
            {resource.error ? <Alert tone="danger" className="m-5">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
            {resource.data.length ? (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[700px] border-collapse">
                    <caption className="sr-only">Daftar loket</caption>
                    <thead className="bg-slate-50"><tr>{(isSuperadmin ? ["Nama loket", "Layanan", "Status", "Aksi"] : ["Nama loket", "Layanan", "Status"]).map((label) => <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-line">{resource.data.map((counter) => (
                      <tr key={counter.id} className="hover:bg-slate-50/70">
                        <td className={cx(TABLE_CELL, "font-extrabold")}><span className="mr-2 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-brand-soft text-brand"><Icon name="desktop" /></span>{counter.name}</td>
                        <td className={TABLE_CELL}>{counter.service ? <><p className="font-bold">{counter.service.name}</p><p className="text-xs text-muted">{counter.service.code}</p></> : <span className="text-muted">Tanpa layanan</span>}</td>
                        <td className={TABLE_CELL}><ActiveBadge active={counter.active} /></td>
                        {isSuperadmin ? <td className={TABLE_CELL}><div className="flex gap-2"><Button type="button" variant="outline" size="sm" icon="edit" onClick={() => { setEditing(counter); setFormOpen(true); }}>Ubah</Button><Button type="button" variant="ghost" size="sm" icon="trash" onClick={() => setDeleting(counter)} className="text-red-600 hover:bg-red-50">Hapus</Button></div></td> : null}
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <div className="divide-y divide-line md:hidden">{resource.data.map((counter) => (
                  <article key={counter.id} className="space-y-4 p-5">
                    <div className="flex items-start justify-between gap-3"><div><h3 className="font-black">{counter.name}</h3><p className="mt-1 text-xs text-muted">{counter.service?.name ?? "Tanpa layanan"}</p></div><ActiveBadge active={counter.active} /></div>
                    {isSuperadmin ? <div className="grid grid-cols-2 gap-2"><Button type="button" variant="outline" size="sm" icon="edit" onClick={() => { setEditing(counter); setFormOpen(true); }}>Ubah</Button><Button type="button" variant="ghost" size="sm" icon="trash" onClick={() => setDeleting(counter)} className="text-red-600 hover:bg-red-50">Hapus</Button></div> : null}
                  </article>
                ))}</div>
              </>
            ) : <EmptyState icon="desktop" title="Belum ada loket" description="Tambahkan loket untuk mulai melayani antrian." action={<Button type="button" icon="plus" onClick={() => { setEditing(null); setFormOpen(true); }}>Tambah loket</Button>} />}
          </>
        ) : null}
      </Card>
      {formOpen ? <CounterFormModal key={editing?.id ?? "new"} counter={editing} services={services.data ?? []} onClose={() => setFormOpen(false)} onSaved={(message) => { setFormOpen(false); setNotice({ tone: "success", message }); void resource.reload(true); }} /> : null}
      <ConfirmDialog open={Boolean(deleting)} onClose={() => { if (!deleteLoading) setDeleting(null); }} onConfirm={() => void remove()} title={`Hapus ${deleting?.name ?? "loket"}?`} description="Loket yang masih memiliki riwayat tiket atau penugasan staf tidak dapat dihapus. Nonaktifkan loket sebagai alternatif." loading={deleteLoading} />
    </div>
  );
}

function CounterFormModal({ counter, services, onClose, onSaved }: { counter: Counter | null; services: Service[]; onClose: () => void; onSaved: (message: string) => void }) {
  const [draft, setDraft] = useState<CounterDraft>(() => counterDraft(counter));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = draft.name.trim();
    if (name.length < 2 || name.length > 80) {
      setError("Nama loket harus 2-80 karakter.");
      return;
    }
    setSaving(true);
    setError(null);
    const body: Omit<Counter, "id" | "branch_id" | "service"> = { name, service_id: draft.serviceId || null, active: draft.active };
    try {
      if (counter) await api.updateCounter(counter.id, body);
      else await api.createCounter(body);
      onSaved(`Loket ${name} berhasil ${counter ? "diperbarui" : "ditambahkan"}.`);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={() => { if (!saving) onClose(); }} title={counter ? "Ubah loket" : "Tambah loket"} description="Loket dapat digunakan tanpa layanan khusus." footer={<><Button type="button" variant="outline" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="counter-form" icon="check" loading={saving}>Simpan loket</Button></>}>
      <form id="counter-form" onSubmit={submit} className="space-y-5">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <Field label="Nama loket" htmlFor="counter-name" required><Input id="counter-name" value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} maxLength={80} placeholder="Contoh: Loket 1" required /></Field>
        <Field label="Layanan" htmlFor="counter-service" hint="Pilih tanpa layanan jika loket menangani berbagai layanan.">
          <Select id="counter-service" value={draft.serviceId} onChange={(event) => setDraft((current) => ({ ...current, serviceId: event.target.value }))}>
            <option value="">Tanpa layanan</option>
            {services.map((service) => <option key={service.id} value={service.id}>{service.code} · {service.name}{service.active ? "" : " (nonaktif)"}</option>)}
          </Select>
        </Field>
        <Checkbox id="counter-active" checked={draft.active} onChange={(active) => setDraft((current) => ({ ...current, active }))} label="Loket aktif" description="Loket nonaktif tidak dapat dipilih untuk melayani antrian." />
      </form>
    </Modal>
  );
}

type StaffDraft = { name: string; email: string; password: string; role: StaffRole; counterId: string; active: boolean };

function staffDraft(staff?: AdminStaff | null): StaffDraft {
  return {
    name: staff?.name ?? "",
    email: staff?.email ?? "",
    password: "",
    role: staff?.role === "admin" ? "admin" : "staff",
    counterId: staff?.counter_id == null ? "" : String(staff.counter_id),
    active: staff?.active ?? true,
  };
}

function StaffSection({ currentUser }: { currentUser: User }) {
  const resource = useRemoteData<AdminStaff[]>(() => api.adminStaff(), []);
  const counters = useRemoteData<Counter[]>(() => api.adminCounters(), []);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminStaff | null>(null);
  const [deleting, setDeleting] = useState<AdminStaff | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const isSuperadmin = currentUser.role === "superadmin";
  const activeAdmins = (resource.data ?? []).filter((staff) => staff.role === "admin" && staff.active).length;

  const lockedForDelete = (staff: AdminStaff) => !isSuperadmin || sameId(staff.id, currentUser.id) || (staff.role === "admin" && staff.active && activeAdmins <= 1);

  const toggleActive = async (staff: AdminStaff) => {
    const nextActive = !staff.active;
    setTogglingId(String(staff.id));
    setNotice(null);
    try {
      await api.updateStaff(staff.id, { active: nextActive });
      setNotice({ tone: "success", message: `${staff.name} berhasil di-${nextActive ? "aktifkan" : "nonaktifkan"}.` });
      void resource.reload(true);
    } catch (failure) {
      setNotice({ tone: "danger", message: errorMessage(failure) });
    } finally {
      setTogglingId(null);
    }
  };
  const deleteReason = (staff: AdminStaff) => sameId(staff.id, currentUser.id) ? "Akun sendiri tidak dapat dihapus." : staff.role === "admin" && staff.active && activeAdmins <= 1 ? "Minimal satu admin aktif harus tersisa." : "";

  const remove = async () => {
    if (!deleting || lockedForDelete(deleting)) return;
    setDeleteLoading(true);
    setNotice(null);
    try {
      await api.deleteStaff(deleting.id);
      setNotice({ tone: "success", message: `Akun ${deleting.name} berhasil dihapus.` });
      setDeleting(null);
      await resource.reload(true);
    } catch (failure) {
      setNotice({ tone: "danger", message: errorMessage(failure) });
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Akses pengguna" title="Staf" description="Kelola kata sandi, status aktif, dan penugasan loket staf cabang." actions={<><RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />{isSuperadmin ? <Button type="button" icon="plus" onClick={() => { setEditing(null); setFormOpen(true); }}>Tambah staf</Button> : null}</>} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      {counters.error ? <Alert tone="danger" className="mb-4">Daftar loket belum dapat dimuat. Penugasan loket pada formulir mungkin kosong.</Alert> : null}
      <Card className="overflow-hidden">
        {resource.loading ? <LoadingState label="Memuat staf..." /> : resource.error && !resource.data ? <div className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></div> : resource.data ? (
          <>
            {resource.error ? <Alert tone="danger" className="m-5">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
            {resource.data.length ? (
              <>
                <div className="hidden overflow-x-auto lg:block">
                  <table className="w-full min-w-[900px] border-collapse">
                    <caption className="sr-only">Daftar akun staf</caption>
                    <thead className="bg-slate-50"><tr>{["Nama", "Email", "Peran", "Loket", "Status", "Aksi"].map((label) => <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-line">{resource.data.map((staff) => {
                      const locked = lockedForDelete(staff);
                      return (
                        <tr key={staff.id} className="hover:bg-slate-50/70">
                          <td className={TABLE_CELL}><p className="font-extrabold">{staff.name}</p>{sameId(staff.id, currentUser.id) ? <p className="text-[11px] font-bold text-brand">Akun Anda</p> : null}</td>
                          <td className={TABLE_CELL}>{staff.email}</td>
                          <td className={TABLE_CELL}><Badge tone={staff.role === "admin" ? "gold" : "info"}><Icon name={staff.role === "admin" ? "userShield" : "user"} />{staff.role === "admin" ? "Administrator" : "Staf"}</Badge></td>
                          <td className={TABLE_CELL}>{(counters.data ?? []).find((counter) => sameId(counter.id, staff.counter_id ?? ""))?.name ?? "Tidak ditugaskan"}</td>
                          <td className={TABLE_CELL}><ActiveBadge active={staff.active} /></td>
                          <td className={TABLE_CELL}><div className="flex flex-wrap gap-2"><Button type="button" variant={staff.active ? "outline" : "primary"} size="sm" loading={togglingId === String(staff.id)} disabled={(sameId(staff.id, currentUser.id) || (staff.role === "admin" && staff.active && activeAdmins <= 1)) && staff.active} onClick={() => void toggleActive(staff)}>{staff.active ? "Nonaktifkan" : "Aktifkan"}</Button><Button type="button" variant="outline" size="sm" icon="edit" onClick={() => { setEditing(staff); setFormOpen(true); }}>Ubah</Button>{isSuperadmin ? <Button type="button" variant="ghost" size="sm" icon="trash" disabled={locked} title={deleteReason(staff)} onClick={() => setDeleting(staff)} className="text-red-600 hover:bg-red-50">Hapus</Button> : null}</div>{isSuperadmin && locked ? <p className="mt-1 max-w-56 text-[11px] text-muted">{deleteReason(staff)}</p> : null}</td>
                        </tr>
                      );
                    })}</tbody>
                  </table>
                </div>
                <div className="divide-y divide-line lg:hidden">{resource.data.map((staff) => {
                  const locked = lockedForDelete(staff);
                  return (
                    <article key={staff.id} className="space-y-4 p-5">
                      <div className="flex items-start justify-between gap-3"><div><h3 className="font-black">{staff.name}</h3><p className="mt-1 break-all text-xs text-muted">{staff.email}</p></div><ActiveBadge active={staff.active} /></div>
                      <div className="flex flex-wrap gap-2"><Badge tone={staff.role === "admin" ? "gold" : "info"}>{staff.role === "admin" ? "Administrator" : "Staf"}</Badge><Badge>{(counters.data ?? []).find((counter) => sameId(counter.id, staff.counter_id ?? ""))?.name ?? "Tanpa loket"}</Badge></div>
                      <div className={cx("grid gap-2", isSuperadmin ? "grid-cols-3" : "grid-cols-2")}><Button type="button" variant={staff.active ? "outline" : "primary"} size="sm" loading={togglingId === String(staff.id)} disabled={(sameId(staff.id, currentUser.id) || (staff.role === "admin" && staff.active && activeAdmins <= 1)) && staff.active} onClick={() => void toggleActive(staff)}>{staff.active ? "Nonaktifkan" : "Aktifkan"}</Button><Button type="button" variant="outline" size="sm" icon="edit" onClick={() => { setEditing(staff); setFormOpen(true); }}>Ubah</Button>{isSuperadmin ? <Button type="button" variant="ghost" size="sm" icon="trash" disabled={locked} onClick={() => setDeleting(staff)} className="text-red-600 hover:bg-red-50">Hapus</Button> : null}</div>
                      {isSuperadmin && locked ? <p className="text-xs text-muted">{deleteReason(staff)}</p> : null}
                    </article>
                  );
                })}</div>
              </>
            ) : <EmptyState icon="users" title="Belum ada staf" description={isSuperadmin ? "Tambahkan akun administrator atau petugas loket." : "Data staf akan disinkronkan otomatis dari pusat."} action={isSuperadmin ? <Button type="button" icon="plus" onClick={() => { setEditing(null); setFormOpen(true); }}>Tambah staf</Button> : undefined} />}
          </>
        ) : null}
      </Card>
      {formOpen ? <StaffFormModal key={editing?.id ?? "new"} staff={editing} counters={counters.data ?? []} currentUser={currentUser} activeAdmins={activeAdmins} onClose={() => setFormOpen(false)} onSaved={(message) => { setFormOpen(false); setNotice({ tone: "success", message }); void resource.reload(true); }} /> : null}
      <ConfirmDialog open={Boolean(deleting)} onClose={() => { if (!deleteLoading) setDeleting(null); }} onConfirm={() => void remove()} title={`Hapus akun ${deleting?.name ?? "staf"}?`} description="Akun akan dihapus permanen. Pastikan tidak ada akses aktif yang masih membutuhkan akun ini." loading={deleteLoading} />
    </div>
  );
}

function StaffFormModal({ staff, counters, currentUser, activeAdmins, onClose, onSaved }: { staff: AdminStaff | null; counters: Counter[]; currentUser: User; activeAdmins: number; onClose: () => void; onSaved: (message: string) => void }) {
  const [draft, setDraft] = useState<StaffDraft>(() => staffDraft(staff));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSelf = staff ? sameId(staff.id, currentUser.id) : false;
  const isLastAdmin = Boolean(staff && staff.role === "admin" && staff.active && activeAdmins <= 1);
  const isBranchRestricted = currentUser.role !== "superadmin";
  const roleLocked = isSelf || isLastAdmin || isBranchRestricted;
  const activeLocked = isSelf || isLastAdmin;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = draft.name.trim();
    const email = draft.email.trim();
    if (name.length < 2 || name.length > 120) {
      setError("Nama harus 2-120 karakter.");
      return;
    }
    if (!staff && !/^\S+@\S+\.\S+$/.test(email)) {
      setError("Masukkan alamat email yang valid.");
      return;
    }
    if ((!staff || draft.password) && (draft.password.length < 10 || draft.password.length > 200)) {
      setError(staff ? "Kata sandi baru minimal 10 karakter." : "Kata sandi minimal 10 karakter.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (staff) {
        const body: Partial<{ name: string; password: string; role: string; counter_id: Id | null; active: boolean }> = {
          counter_id: draft.counterId || null,
          active: draft.active,
        };
        if (!isBranchRestricted) {
          body.name = name;
          body.role = draft.role;
        }
        if (draft.password) body.password = draft.password;
        await api.updateStaff(staff.id, body);
      } else {
        await api.createStaff({ name, email, password: draft.password, role: draft.role, counter_id: draft.counterId || null, active: draft.active });
      }
      onSaved(`Akun ${name} berhasil ${staff ? "diperbarui" : "ditambahkan"}.`);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={() => { if (!saving) onClose(); }} title={staff ? "Ubah akun staf" : "Tambah staf"} description={staff ? "Email tidak dapat diubah. Kosongkan kata sandi baru jika tidak ingin menggantinya." : "Buat akun dengan kata sandi minimal 10 karakter."} size="lg" footer={<><Button type="button" variant="outline" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="staff-form" icon="check" loading={saving}>Simpan akun</Button></>}>
      <form id="staff-form" onSubmit={submit} className="space-y-5">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {isSelf ? <Alert tone="warning">Anda sedang mengedit akun sendiri. Peran dan status aktif akun tidak dapat diubah dari formulir ini.</Alert> : null}
        {isLastAdmin ? <Alert tone="warning">Ini adalah administrator aktif terakhir. Peran dan status aktif harus tetap dipertahankan.</Alert> : null}
        <Field label="Nama lengkap" htmlFor="staff-name" required={!isBranchRestricted} hint={isBranchRestricted ? "Nama disinkronkan dari pusat dan tidak dapat diubah." : undefined}><Input id="staff-name" value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} disabled={isBranchRestricted} maxLength={120} autoComplete="name" placeholder="Nama lengkap" required={!isBranchRestricted} /></Field>
        <Field label="Email" htmlFor="staff-email" required={!staff} hint={staff ? "Email tidak dapat diubah." : undefined}>
          <Input id="staff-email" type="email" value={draft.email} onChange={(event) => setDraft((current) => ({ ...current, email: event.target.value }))} disabled={Boolean(staff)} autoComplete="email" placeholder="nama@instansi.id" required={!staff} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={staff ? "Kata sandi baru" : "Kata sandi"} htmlFor="staff-password" required={!staff} hint={staff ? "Kosongkan jika tidak ingin mengganti kata sandi." : "Minimal 10 karakter."}>
            <Input id="staff-password" type="password" value={draft.password} onChange={(event) => setDraft((current) => ({ ...current, password: event.target.value }))} minLength={staff ? undefined : 10} maxLength={200} autoComplete="new-password" placeholder={staff ? "Kosongkan untuk mempertahankan" : "Minimal 10 karakter"} required={!staff} />
          </Field>
          <Field label="Peran" htmlFor="staff-role" required hint={roleLocked ? "Peran terkunci untuk melindungi akses administrator." : undefined}>
            <Select id="staff-role" value={draft.role} onChange={(event) => setDraft((current) => ({ ...current, role: event.target.value as StaffRole }))} disabled={roleLocked}>
              <option value="staff">Staf</option>
              <option value="admin">Administrator</option>
            </Select>
          </Field>
        </div>
        <Field label="Loket" htmlFor="staff-counter" hint="Penugasan loket bersifat opsional.">
          <Select id="staff-counter" value={draft.counterId} onChange={(event) => setDraft((current) => ({ ...current, counterId: event.target.value }))}>
            <option value="">Tidak ditugaskan</option>
            {counters.map((counter) => <option key={counter.id} value={counter.id}>{counter.name}{counter.active ? "" : " (nonaktif)"}</option>)}
          </Select>
        </Field>
        <Checkbox id="staff-active" checked={draft.active} onChange={(active) => setDraft((current) => ({ ...current, active }))} disabled={activeLocked} label="Akun aktif" description={activeLocked ? "Status aktif akun ini tidak dapat diubah dari formulir." : "Akun nonaktif tidak dapat masuk ke sistem."} />
      </form>
    </Modal>
  );
}

type SettingsDraft = {
  business_name: string;
  business_address: string;
  opening_time: string;
  closing_time: string;
  reminder_threshold: string;
  reminder_enabled: boolean;
  qr_ttl_seconds: string;
  session_ttl_seconds: string;
  booking_slot_capacity: string;
  tv_video_enabled: boolean;
  tv_video_url: string;
  tv_video_title: string;
  wa_templates: Record<WaTemplateKey, string>;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function settingMap(settings: Setting[]): Record<string, unknown> {
  return Object.fromEntries(settings.map((setting) => [setting.key, setting.value]));
}

function stringSetting(values: Record<string, unknown>, key: string, fallback: string): string {
  return typeof values[key] === "string" ? values[key] as string : fallback;
}

function numberSetting(values: Record<string, unknown>, key: string, fallback: number): string {
  const value = values[key];
  return typeof value === "number" || typeof value === "string" ? String(value) : String(fallback);
}

function booleanSetting(values: Record<string, unknown>, key: string, fallback: boolean): boolean {
  return typeof values[key] === "boolean" ? values[key] as boolean : fallback;
}

function settingsDraft(settings: Setting[]): SettingsDraft {
  const values = settingMap(settings);
  const templates = asRecord(values.wa_templates);
  const waTemplates = Object.fromEntries(WA_TEMPLATE_FIELDS.map((field) => [field.key, typeof templates[field.key] === "string" ? templates[field.key] as string : DEFAULT_WA_TEMPLATES[field.key]])) as Record<WaTemplateKey, string>;
  return {
    business_name: stringSetting(values, "business_name", "Sistem Antrian Emas"),
    business_address: stringSetting(values, "business_address", ""),
    opening_time: stringSetting(values, "opening_time", "08:00").slice(0, 5),
    closing_time: stringSetting(values, "closing_time", "17:00").slice(0, 5),
    reminder_threshold: numberSetting(values, "reminder_threshold", 3),
    reminder_enabled: booleanSetting(values, "reminder_enabled", true),
    qr_ttl_seconds: numberSetting(values, "qr_ttl_seconds", 300),
    session_ttl_seconds: numberSetting(values, "session_ttl_seconds", 600),
    booking_slot_capacity: numberSetting(values, "booking_slot_capacity", 10),
    tv_video_enabled: booleanSetting(values, "tv_video_enabled", false),
    tv_video_url: stringSetting(values, "tv_video_url", ""),
    tv_video_title: stringSetting(values, "tv_video_title", "Informasi Raja Emas Indonesia"),
    wa_templates: waTemplates,
  };
}

function SettingsSection({ branch }: { branch?: BranchIdentity | null }) {
  const resource = useRemoteData<Setting[]>(() => api.adminSettings(), []);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [templateBase, setTemplateBase] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!resource.data) return;
    setTemplateBase(asRecord(settingMap(resource.data).wa_templates));
    if (!dirtyRef.current) setDraft(settingsDraft(resource.data));
  }, [resource.data]);

  const update = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => {
    dirtyRef.current = true;
    setDraft((current) => current ? { ...current, [key]: value } : current);
  };

  const updateTemplate = (key: WaTemplateKey, value: string) => {
    dirtyRef.current = true;
    setDraft((current) => current ? { ...current, wa_templates: { ...current.wa_templates, [key]: value } } : current);
  };

  const uploadVideo = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!["video/mp4", "video/webm"].includes(file.type) || !/\.(mp4|webm)$/i.test(file.name)) {
      setError("Pilih berkas video MP4 atau WebM.");
      return;
    }
    if (file.size > 104857600) {
      setError("Ukuran video maksimal 100 MB.");
      return;
    }
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.uploadMedia(file);
      dirtyRef.current = true;
      setUploadName(`${result.filename} · ${(result.size_bytes / 1024 / 1024).toFixed(1)} MB`);
      setDraft((current) => current ? { ...current, tv_video_url: result.url } : current);
      setNotice({ tone: "success", message: "Video berhasil diunggah. Simpan pengaturan untuk menampilkannya di TV." });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setUploading(false);
    }
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    const limits = [
      { key: "reminder_threshold" as const, label: "Ambang pengingat", min: 1, max: 20 },
      { key: "qr_ttl_seconds" as const, label: "Masa berlaku QR", min: 30, max: 3600 },
      { key: "session_ttl_seconds" as const, label: "Masa berlaku sesi", min: 60, max: 3600 },
      { key: "booking_slot_capacity" as const, label: "Kapasitas slot booking", min: 1, max: 100 },
    ];
    for (const limit of limits) {
      const value = Number(draft[limit.key]);
      if (!Number.isInteger(value) || value < limit.min || value > limit.max) {
        setError(`${limit.label} harus berupa angka bulat ${limit.min}-${limit.max}.`);
        return;
      }
    }
    if (!/^\d{2}:\d{2}$/.test(draft.opening_time) || !/^\d{2}:\d{2}$/.test(draft.closing_time)) {
      setError("Jam buka dan jam tutup harus menggunakan format HH:MM.");
      return;
    }
    if (draft.opening_time >= draft.closing_time) {
      setError("Jam tutup harus setelah jam buka.");
      return;
    }
    const videoUrl = draft.tv_video_url.trim();
    if (draft.tv_video_enabled && !videoUrl) {
      setError("Video wajib diisi jika video TV aktif.");
      return;
    }
    const uploadedVideo = /^\/api\/media\/[a-f0-9]{32}\.(?:mp4|webm)$/.test(videoUrl);
    if (videoUrl && !uploadedVideo) {
      try {
        const parsed = new URL(videoUrl);
        const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
        if (parsed.username || parsed.password || (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && localHost))) {
          throw new Error("invalid");
        }
      } catch {
        setError("URL video harus menggunakan HTTPS, atau HTTP hanya untuk localhost.");
        return;
      }
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    const payload: Record<string, unknown> = {
      business_name: branch?.name ? formatBranchDisplayName(branch.name) : draft.business_name.trim(),
      business_address: draft.business_address.trim(),
      opening_time: draft.opening_time,
      closing_time: draft.closing_time,
      reminder_threshold: Number(draft.reminder_threshold),
      reminder_enabled: draft.reminder_enabled,
      qr_ttl_seconds: Number(draft.qr_ttl_seconds),
      session_ttl_seconds: Number(draft.session_ttl_seconds),
      booking_slot_capacity: Number(draft.booking_slot_capacity),
      tv_video_enabled: draft.tv_video_enabled,
      tv_video_url: videoUrl,
      tv_video_title: draft.tv_video_title.trim(),
      wa_templates: { ...templateBase, ...draft.wa_templates },
    };
    try {
      const result = await api.updateSettings(payload);
      dirtyRef.current = false;
      setTemplateBase(asRecord(settingMap(result).wa_templates));
      setDraft(settingsDraft(result));
      setNotice({ tone: "success", message: "Seluruh pengaturan berhasil disimpan dalam satu permintaan." });
      await resource.reload(true);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Konfigurasi sistem" title="Pengaturan" description="Atur identitas usaha, jam operasional, batas teknis, dan seluruh template WhatsApp." actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      {resource.loading ? <Card><LoadingState label="Memuat pengaturan..." /></Card> : resource.error && !draft ? <Card className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></Card> : draft ? (
        <form onSubmit={save} className="space-y-5">
          {resource.error ? <Alert tone="danger">Pengaturan terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <Card className="p-5 sm:p-6">
            <div className="mb-5 flex items-start gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><Icon name="store" size="lg" /></span><div><h2 className="font-black">Identitas dan jam operasional</h2><p className="mt-1 text-xs text-muted">Informasi ini digunakan pada tampilan publik dan aturan waktu layanan.</p></div></div>
            <div className="grid gap-5 lg:grid-cols-2">
              <Field label="Nama cabang" htmlFor="setting-business-name" hint="Otomatis mengikuti nama cabang yang aktif."><Input id="setting-business-name" value={branch?.name ? formatBranchDisplayName(branch.name) : draft.business_name} disabled className="cursor-not-allowed bg-slate-100 text-muted" /></Field>
              <Field label="Alamat" htmlFor="setting-business-address"><Textarea id="setting-business-address" value={draft.business_address} onChange={(event) => update("business_address", event.target.value)} rows={3} placeholder="Alamat lengkap" /></Field>
              <Field label="Jam buka" htmlFor="setting-opening" required><Input id="setting-opening" type="time" value={draft.opening_time} onChange={(event) => update("opening_time", event.target.value)} required /></Field>
              <Field label="Jam tutup" htmlFor="setting-closing" required hint="Harus setelah jam buka."><Input id="setting-closing" type="time" value={draft.closing_time} onChange={(event) => update("closing_time", event.target.value)} required /></Field>
            </div>
          </Card>
          <Card className="p-5 sm:p-6">
            <div className="mb-5 flex items-start gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600"><Icon name="clock" size="lg" /></span><div><h2 className="font-black">Otomasi dan kapasitas</h2><p className="mt-1 text-xs text-muted">Sesuaikan pengingat, masa berlaku, dan kuota booking.</p></div></div>
            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
              <Field label="Ambang pengingat" htmlFor="setting-reminder-threshold" required hint="1-20 antrian sebelum dipanggil."><Input id="setting-reminder-threshold" type="number" min={1} max={20} step={1} value={draft.reminder_threshold} onChange={(event) => update("reminder_threshold", event.target.value)} required /></Field>
              <Field label="Masa berlaku QR" htmlFor="setting-qr-ttl" required hint="30-3.600 detik."><Input id="setting-qr-ttl" type="number" min={30} max={3600} step={1} value={draft.qr_ttl_seconds} onChange={(event) => update("qr_ttl_seconds", event.target.value)} required /></Field>
              <Field label="Masa berlaku sesi" htmlFor="setting-session-ttl" required hint="60-3.600 detik."><Input id="setting-session-ttl" type="number" min={60} max={3600} step={1} value={draft.session_ttl_seconds} onChange={(event) => update("session_ttl_seconds", event.target.value)} required /></Field>
              <Field label="Kapasitas slot booking" htmlFor="setting-booking-capacity" required hint="1-100 booking per slot."><Input id="setting-booking-capacity" type="number" min={1} max={100} step={1} value={draft.booking_slot_capacity} onChange={(event) => update("booking_slot_capacity", event.target.value)} required /></Field>
            </div>
            <div className="mt-5"><Checkbox id="setting-reminder-enabled" checked={draft.reminder_enabled} onChange={(value) => update("reminder_enabled", value)} label="Aktifkan pengingat WhatsApp" description="Kirim pengingat ketika posisi antrian mencapai ambang yang ditentukan." /></div>
          </Card>
          <Card className="overflow-hidden p-5 sm:p-6">
            <div className="mb-5 flex items-start gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-purple-50 text-purple-700"><Icon name="play" size="lg" /></span><div><h2 className="font-black">Video TV</h2><p className="mt-1 text-xs text-muted">Unggah MP4/WebM maksimal 100 MB atau gunakan URL video dan YouTube. Berkas unggahan tersimpan permanen di server.</p></div></div>
            <Checkbox id="setting-tv-video-enabled" checked={draft.tv_video_enabled} onChange={(value) => update("tv_video_enabled", value)} label="Tampilkan video di TV" description="Video diputar berulang; tombol suara di TV juga mengatur audio video." />
            <div className="mt-5 rounded-2xl border border-dashed border-brand/30 bg-brand-soft/30 p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-brand shadow-sm"><Icon name="cloud" /></span>
                <div><p className="text-sm font-extrabold text-ink">Unggah video dari perangkat</p><p className="mt-1 text-xs leading-relaxed text-muted">MP4 atau WebM, maksimal 100 MB. Unggahan langsung menjadi sumber video cabang ini.</p>{uploadName ? <p className="mt-2 break-all text-[11px] font-bold text-brand">{uploadName}</p> : null}</div>
              </div>
              <div className="mt-4 flex shrink-0 gap-2 sm:mt-0">
                <input ref={uploadRef} type="file" accept="video/mp4,video/webm,.mp4,.webm" className="hidden" onChange={(event) => void uploadVideo(event)} />
                <Button type="button" variant="outline" icon="cloud" loading={uploading} onClick={() => uploadRef.current?.click()}>{uploading ? "Mengunggah" : "Pilih video"}</Button>
              </div>
            </div>
            <div className="mt-5 grid gap-5 lg:grid-cols-[1.6fr_0.7fr]">
              <Field label="URL video atau hasil unggahan" htmlFor="setting-tv-video-url" required={draft.tv_video_enabled} hint="Gunakan URL MP4/WebM langsung atau tautan YouTube. HTTP hanya boleh localhost saat pengujian."><Input id="setting-tv-video-url" type="text" inputMode="url" value={draft.tv_video_url} onChange={(event) => update("tv_video_url", event.target.value)} placeholder="https://contoh.com/video.mp4 atau /api/media/..." maxLength={2048} required={draft.tv_video_enabled} /></Field>
              <Field label="Judul video" htmlFor="setting-tv-video-title" required><Input id="setting-tv-video-title" value={draft.tv_video_title} onChange={(event) => update("tv_video_title", event.target.value)} placeholder="Informasi Raja Emas Indonesia" maxLength={120} required /></Field>
            </div>
            {/^\/api\/media\//.test(draft.tv_video_url) ? (
              <div className="mt-5 overflow-hidden rounded-2xl border border-line bg-navy">
                <video src={mediaUrl(draft.tv_video_url)} controls preload="metadata" className="aspect-video max-h-72 w-full bg-navy object-contain" aria-label="Pratinjau video TV" />
              </div>
            ) : null}
          </Card>
          <Card className="p-5 sm:p-6">
            <div className="mb-5 flex items-start gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gold-soft text-gold-dark"><Icon name="whatsapp" size="lg" /></span><div><h2 className="font-black">Template WhatsApp</h2><p className="mt-1 text-xs leading-relaxed text-muted">Jangan hapus teks di dalam tanda {"{ }"} (seperti {"{nama}"} atau {"{kode}"}) karena akan otomatis terisi data antrian saat pesan dikirim.</p></div></div>
            <div className="grid gap-5 xl:grid-cols-2">
              {WA_TEMPLATE_FIELDS.map((field) => (
                <div key={field.key} className="rounded-2xl border border-line bg-slate-50/50 p-4">
                  <Field label={field.label} htmlFor={`setting-template-${field.key}`} required hint={field.description}>
                    <Textarea id={`setting-template-${field.key}`} value={draft.wa_templates[field.key]} onChange={(event) => updateTemplate(field.key, event.target.value)} rows={5} required />
                  </Field>
                  <div className="mt-3 flex flex-wrap gap-1.5">{field.variables.length ? field.variables.map((variable) => <Badge key={variable}>{`{${variable}}`}</Badge>) : <span className="text-[11px] font-semibold text-muted">Tanpa variabel</span>}</div>
                </div>
              ))}
            </div>
          </Card>
          <div className="sticky bottom-4 z-20 flex flex-col gap-3 rounded-2xl border border-line bg-white/95 p-4 shadow-lg backdrop-blur sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs font-semibold text-muted">Semua bidang dan template disimpan sekaligus.</p>
            <Button type="submit" icon="check" loading={saving} disabled={resource.loading} className="sm:min-w-44">Simpan pengaturan</Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
