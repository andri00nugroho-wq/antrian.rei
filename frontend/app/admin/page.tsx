"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { BrandLogo, BrandMark } from "@/components/public-shell";
import { Icon, type IconName } from "@/components/icon";
import {
  Alert,
  Badge,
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
import { api, clearAccessToken, getAccessToken, setAccessToken, setStoredUser } from "@/lib/api";
import { errorMessage, formatBranchDisplayName, formatDate, formatDateTime, formatTime } from "@/lib/format";
import type {
  AdminDashboard,
  AdminStaff,
  AdminTicketList,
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

const GoldPrices = dynamic(
  () => import("@/components/gold-prices").then((mod) => mod.GoldPrices),
  { loading: () => <LoadingState label="Memuat harga emas..." /> },
);

type AdminSection = "ringkasan" | "harga" | "tiket" | "pelanggan" | "layanan" | "loket" | "staf" | "pengaturan";
type Notice = { tone: "success" | "danger"; message: string };
type StaffRole = "admin" | "staff";

const NAVIGATION: Array<{ id: AdminSection; label: string; icon: IconName }> = [
  { id: "ringkasan", label: "Ringkasan", icon: "chart" },
  { id: "harga", label: "Harga Emas", icon: "goldBar" },
  { id: "tiket", label: "Tiket", icon: "ticket" },
  { id: "pelanggan", label: "Pelanggan", icon: "users" },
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
          {section === "layanan" ? <ServicesSection /> : null}
          {section === "loket" ? <CountersSection currentUser={session} /> : null}
          {section === "staf" ? <StaffSection currentUser={session} /> : null}
          {section === "pengaturan" ? <SettingsSection branch={session.branch} currentUser={session} /> : null}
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
          <div className="flex flex-wrap gap-2"><ButtonLink href="/loket" target="_blank" variant="outline" icon="desktop" className="border-white/15 bg-white/5 text-white hover:bg-white/10">Buka loket</ButtonLink><ButtonLink href={branchCode ? `/tv?branch=${encodeURIComponent(branchCode)}` : "/tv"} target="_blank" variant="gold" icon="desktop">Buka TV cabang</ButtonLink><ButtonLink href={branchCode ? `/kiosk?branch=${encodeURIComponent(branchCode)}` : "/kiosk"} target="_blank" variant="outline" icon="qrcode" className="border-white/15 bg-white/5 text-white hover:bg-white/10">Buka kiosk</ButtonLink><Button variant="ghost" size="icon" icon="refresh" loading={resource.refreshing} onClick={() => void resource.reload(true)} aria-label="Segarkan ringkasan" className="text-white hover:bg-white/10" /></div>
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
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard icon="ticket" label="Total tiket" value={dashboard.daily.totals.total} detail={formatDate(dashboard.daily.date)} />
            <StatCard icon="circleCheck" label="Selesai" value={dashboard.daily.totals.completed} detail={`${dashboard.daily.totals.cancelled} dibatalkan`} tone="blue" />
            <StatCard icon="users" label="Menunggu" value={dashboard.active_waiting} detail="Antrian aktif" tone="gold" />
            <StatCard icon="headset" label="Dilayani" value={dashboard.active_serving} detail="Sedang berlangsung" tone="navy" />
          </div>
          <div className="mt-5 grid items-start gap-5 2xl:grid-cols-[minmax(0,1.65fr)_minmax(320px,0.75fr)]">
            <Card className="overflow-hidden">
              <div className="border-b border-line px-5 py-4 sm:px-6">
                <h2 className="font-black text-ink">Laporan harian per layanan</h2>
                <p className="mt-1 text-xs text-muted">Rata-rata durasi hanya menghitung tiket yang telah selesai.</p>
              </div>
              {dashboard.daily.items.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] border-collapse">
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
  const [detailTicket, setDetailTicket] = useState<Ticket | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const services = useRemoteData<Service[]>(() => api.adminServices(), []);
  const resource = useRemoteData<AdminTicketList>(
    () => api.adminTickets({ date: date || undefined, status: status || undefined, service_id: serviceId || undefined, limit: 200 }),
    [date, status, serviceId],
  );
  const tickets = resource.data;

  return (
    <div>
      <PageHeader eyebrow="Riwayat layanan" title="Tiket" description="Telusuri tiket berdasarkan tanggal, status, dan layanan." actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />} />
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
                  <table className="w-full min-w-[920px] border-collapse">
                    <caption className="sr-only">Daftar tiket administrasi</caption>
                    <thead className="bg-slate-50"><tr>{["Tiket", "Pelanggan", "Layanan", "Waktu ambil", "Loket", "Status", "Aksi"].map((label) => <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-line">
                      {tickets.items.map((ticket) => (
                        <tr key={ticket.id} className="hover:bg-slate-50/70">
                          <td className={TABLE_CELL}><p className="font-black text-navy">{ticket.ticket_code}</p><p className="text-xs text-muted">{ticket.service.code}</p></td>
                          <td className={TABLE_CELL}><p className="font-bold">{ticket.customer_name || "Pelanggan umum"}</p><p className="text-xs text-muted">{ticket.phone || "-"}</p></td>
                          <td className={TABLE_CELL}>{ticket.service.name}</td>
                          <td className={TABLE_CELL}><p className="font-bold">{formatTime(ticket.queued_at)}</p><p className="text-xs text-muted">{formatDate(ticket.ticket_date)}</p></td>
                          <td className={TABLE_CELL}>{ticket.counter?.name ?? "-"}</td>
                          <td className={TABLE_CELL}><TicketBadge status={ticket.status} /></td>
                          <td className={TABLE_CELL}><Button type="button" variant="outline" size="sm" icon="circleInfo" onClick={() => setDetailTicket(ticket)}>Lihat detail</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="divide-y divide-line md:hidden">
                  {tickets.items.map((ticket) => (
                    <article key={ticket.id} className="space-y-4 p-5">
                      <div className="flex items-start justify-between gap-3"><div><p className="text-xl font-black text-navy">{ticket.ticket_code}</p><p className="text-xs font-bold text-muted">{ticket.service.code} · {ticket.service.name}</p></div><TicketBadge status={ticket.status} /></div>
                      <dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="text-xs text-muted">Pelanggan</dt><dd className="font-bold">{ticket.customer_name || "Pelanggan umum"}</dd><dd className="text-xs text-muted">{ticket.phone || "-"}</dd></div><div><dt className="text-xs text-muted">Waktu</dt><dd className="font-bold">{formatTime(ticket.queued_at)}</dd></div><div><dt className="text-xs text-muted">Loket</dt><dd className="font-bold">{ticket.counter?.name ?? "-"}</dd></div></dl>
                      <Button type="button" variant="outline" size="sm" icon="circleInfo" onClick={() => setDetailTicket(ticket)} className="w-full">Lihat detail</Button>
                    </article>
                  ))}
                </div>
              </>
            ) : <EmptyState icon="ticket" title="Tiket tidak ditemukan" description="Ubah filter atau tanggal untuk melihat tiket lainnya." action={<Button type="button" variant="outline" size="sm" icon="refresh" onClick={() => void resource.reload()}>Muat ulang</Button>} />}
          </>
        ) : <EmptyState icon="ticket" title="Belum ada data tiket" description="Tiket akan tampil di sini setelah tersedia." />}
      </Card>
      {detailTicket ? <TicketDetailModal ticket={detailTicket} onClose={() => setDetailTicket(null)} /> : null}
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
                        {["Nama", "No. HP", "No. Tiket", "Layanan", "Waktu", "Status antrean"].map((label) => (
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
                        <TicketBadge status={ticket.status} />
                      </div>
                      <dl className="grid grid-cols-2 gap-3 text-sm">
                        <div><dt className="text-xs text-muted">No. Tiket</dt><dd className="font-black text-navy">{ticket.ticket_code}</dd></div>
                        <div><dt className="text-xs text-muted">Layanan</dt><dd className="font-bold">{ticket.service.name} ({ticket.service.code})</dd></div>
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

function formatServiceDuration(ticket: Ticket): string {
  if (ticket.started_at && ticket.completed_at) {
    const startMs = new Date(ticket.started_at).getTime();
    const endMs = new Date(ticket.completed_at).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      const totalSeconds = Math.round((endMs - startMs) / 1000);
      const mins = Math.floor(totalSeconds / 60);
      const secs = totalSeconds % 60;
      if (mins === 0) return `${secs} detik`;
      return secs > 0 ? `${mins} menit ${secs} detik` : `${mins} menit`;
    }
  }
  if (ticket.started_at && ticket.status === "serving") {
    return `Sedang dilayani (mulai ${formatTime(ticket.started_at)})`;
  }
  return `± ${ticket.service.avg_duration_minutes} menit (estimasi)`;
}

function TicketDetailModal({ ticket, onClose }: { ticket: Ticket; onClose: () => void }) {
  const details: Array<{ label: string; value: React.ReactNode }> = [
    { label: "Nama customer", value: ticket.customer_name || "Pelanggan umum" },
    { label: "Jenis layanan", value: `${ticket.service.code} · ${ticket.service.name}` },
    { label: "No tiket", value: <span className="font-black text-navy">{ticket.ticket_code}</span> },
    { label: "No HP", value: <span className="font-mono">{ticket.phone || "-"}</span> },
    { label: "Waktu ambil tiket", value: formatDateTime(ticket.queued_at) },
    { label: "Durasi pelayanan", value: formatServiceDuration(ticket) },
    { label: "Status", value: <TicketBadge status={ticket.status} /> },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      title={`Detail Tiket · ${ticket.ticket_code}`}
      description={ticket.counter?.name ? `Dilayani di ${ticket.counter.name}` : "Informasi lengkap tiket antrian"}
      footer={<Button type="button" onClick={onClose}>Tutup</Button>}
    >
      <dl className="divide-y divide-line text-sm">
        {details.map((item) => (
          <div key={item.label} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
            <dt className="shrink-0 text-muted">{item.label}</dt>
            <dd className="text-right font-bold text-ink">{item.value}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}

type ServiceDraft = { duration: string; active: boolean };

function serviceDraft(service: Service): ServiceDraft {
  return {
    duration: String(service.avg_duration_minutes),
    active: service.active,
  };
}

function ServicesSection() {
  const resource = useRemoteData<Service[]>(() => api.adminServices(), []);
  const [editing, setEditing] = useState<Service | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  return (
    <div>
      <PageHeader eyebrow="Katalog pelayanan" title="Layanan" description="Empat layanan standar REI. Atur estimasi durasi dan ketersediaan tanpa mengubah kode atau nama." actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      <Alert tone="info" className="mb-5">Katalog dikunci pada BELI, JUAL, CEK BARANG, dan TANYA HARGA. Layanan nonaktif tidak muncul di kiosk maupun WhatsApp.</Alert>
      <Card className="overflow-hidden">
        {resource.loading ? <LoadingState label="Memuat layanan..." /> : resource.error && !resource.data ? <div className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></div> : resource.data ? (
          <>
            {resource.error ? <Alert tone="danger" className="m-5">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
            {resource.data.length ? (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[600px] border-collapse">
                    <caption className="sr-only">Daftar layanan standar</caption>
                    <thead className="bg-slate-50"><tr>{["Kode", "Nama layanan", "Durasi", "Status", "Aksi"].map((label) => <th key={label} scope="col" className={TABLE_HEAD}>{label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-line">{resource.data.map((service) => (
                      <tr key={service.id} className="hover:bg-slate-50/70">
                        <td className={TABLE_CELL}><Badge tone="gold">{service.code}</Badge></td>
                        <td className={cx(TABLE_CELL, "font-extrabold")}>{service.name}</td>
                        <td className={TABLE_CELL}>{service.avg_duration_minutes} menit</td>
                        <td className={TABLE_CELL}><ActiveBadge active={service.active} /></td>
                        <td className={TABLE_CELL}><Button type="button" variant="outline" size="sm" icon="edit" onClick={() => setEditing(service)}>Atur layanan</Button></td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <div className="divide-y divide-line md:hidden">{resource.data.map((service) => (
                  <article key={service.id} className="space-y-4 p-5">
                    <div className="flex items-start justify-between gap-3"><div><Badge tone="gold">{service.code}</Badge><h3 className="mt-2 font-black">{service.name}</h3></div><ActiveBadge active={service.active} /></div>
                    <div className="text-sm"><p className="text-xs text-muted">Estimasi durasi</p><p className="font-bold">{service.avg_duration_minutes} menit</p></div>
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
    if (!Number.isInteger(duration) || duration < 1 || duration > 240) {
      setError("Durasi harus berupa angka bulat 1-240 menit.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.updateService(service.id, { avg_duration_minutes: duration, active: draft.active });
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
        <Field label="Durasi rata-rata" htmlFor="service-duration" required hint="1-240 menit"><Input id="service-duration" type="number" min={1} max={240} step={1} value={draft.duration} onChange={(event) => setDraft((current) => ({ ...current, duration: event.target.value }))} required /></Field>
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
                          <td className={TABLE_CELL}><div className="flex flex-nowrap items-center gap-1.5 whitespace-nowrap"><Button type="button" variant={staff.active ? "outline" : "primary"} size="sm" loading={togglingId === String(staff.id)} disabled={(sameId(staff.id, currentUser.id) || (staff.role === "admin" && staff.active && activeAdmins <= 1)) && staff.active} onClick={() => void toggleActive(staff)}>{staff.active ? "Nonaktifkan" : "Aktifkan"}</Button><Button type="button" variant="outline" size="sm" icon="edit" onClick={() => { setEditing(staff); setFormOpen(true); }}>Ubah</Button>{isSuperadmin ? <Button type="button" variant="ghost" size="sm" icon="trash" disabled={locked} title={deleteReason(staff)} onClick={() => setDeleting(staff)} className="text-red-600 hover:bg-red-50">Hapus</Button> : null}</div>{isSuperadmin && locked ? <p className="mt-1 max-w-56 text-[11px] text-muted">{deleteReason(staff)}</p> : null}</td>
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
  booking_slot_capacity: string;
};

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

function settingsDraft(settings: Setting[]): SettingsDraft {
  const values = settingMap(settings);
  return {
    business_name: stringSetting(values, "business_name", "Sistem Antrian Emas"),
    business_address: stringSetting(values, "business_address", ""),
    opening_time: stringSetting(values, "opening_time", "08:00").slice(0, 5),
    closing_time: stringSetting(values, "closing_time", "17:00").slice(0, 5),
    booking_slot_capacity: numberSetting(values, "booking_slot_capacity", 10),
  };
}

function SettingsSection({ branch, currentUser }: { branch?: BranchIdentity | null; currentUser: User }) {
  const resource = useRemoteData<Setting[]>(() => api.adminSettings(), []);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const dirtyRef = useRef(false);

  const [passwordChangeCount, setPasswordChangeCount] = useState<number>(currentUser.password_change_count ?? 0);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null);

  useEffect(() => {
    setPasswordChangeCount(currentUser.password_change_count ?? 0);
  }, [currentUser.password_change_count]);

  const maxPasswordChanges = 3;
  const remainingPasswordChanges = Math.max(0, maxPasswordChanges - passwordChangeCount);
  const passwordLimitReached = passwordChangeCount >= maxPasswordChanges;

  useEffect(() => {
    if (!resource.data) return;
    if (!dirtyRef.current) setDraft(settingsDraft(resource.data));
  }, [resource.data]);

  const update = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => {
    dirtyRef.current = true;
    setDraft((current) => current ? { ...current, [key]: value } : current);
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    if (!/^\d{2}:\d{2}$/.test(draft.opening_time) || !/^\d{2}:\d{2}$/.test(draft.closing_time)) {
      setError("Jam buka dan jam tutup harus menggunakan format HH:MM.");
      return;
    }
    if (draft.opening_time >= draft.closing_time) {
      setError("Jam tutup harus setelah jam buka.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    const payload: Record<string, unknown> = {
      business_name: branch?.name ? formatBranchDisplayName(branch.name) : draft.business_name.trim(),
      business_address: draft.business_address.trim(),
      opening_time: draft.opening_time,
      closing_time: draft.closing_time,
    };
    try {
      const result = await api.updateSettings(payload);
      dirtyRef.current = false;
      setDraft(settingsDraft(result));
      setNotice({ tone: "success", message: "Pengaturan cabang berhasil disimpan." });
      await resource.reload(true);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  const submitPasswordChange = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (passwordLimitReached) return;
    if (!currentPassword) {
      setPasswordError("Masukkan password saat ini.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("Password baru minimal 8 karakter.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("Konfirmasi password baru tidak sama.");
      return;
    }
    setChangingPassword(true);
    setPasswordError(null);
    setPasswordNotice(null);
    try {
      const updatedUser = await api.changePassword(currentPassword, newPassword);
      setStoredUser(updatedUser);
      const nextCount = updatedUser.password_change_count ?? passwordChangeCount + 1;
      setPasswordChangeCount(nextCount);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      const sisa = Math.max(0, maxPasswordChanges - nextCount);
      setPasswordNotice(
        sisa > 0
          ? `Password berhasil diubah. Sisa kesempatan ubah password: ${sisa} dari ${maxPasswordChanges} kali.`
          : "Password berhasil diubah. Batas 3 kali ubah password kini telah tercapai.",
      );
    } catch (failure) {
      setPasswordError(errorMessage(failure));
    } finally {
      setChangingPassword(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Konfigurasi sistem" title="Pengaturan" description="Atur identitas cabang, jam operasional, dan keamanan password akun." actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />} />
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
          <div className="sticky bottom-4 z-20 flex flex-col gap-3 rounded-2xl border border-line bg-white/95 p-4 shadow-lg backdrop-blur sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs font-semibold text-muted">Simpan pengaturan operasional cabang.</p>
            <Button type="submit" icon="check" loading={saving} disabled={resource.loading} className="sm:min-w-44">Simpan pengaturan</Button>
          </div>
        </form>
      ) : null}

      <Card className="p-5 sm:p-6">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700"><Icon name="lock" size="lg" /></span>
            <div>
              <h2 className="font-black">Ubah Password</h2>
              <p className="mt-1 text-xs text-muted">Maksimal 3 kali perubahan password mandiri. Setelah 3 kali, hubungi Admin IT untuk mengubah password.</p>
            </div>
          </div>
          <Badge tone={passwordLimitReached ? "danger" : "info"}>
            {passwordLimitReached ? `Batas tercapai (${maxPasswordChanges}/${maxPasswordChanges})` : `Sisa ${remainingPasswordChanges} dari ${maxPasswordChanges} kali`}
          </Badge>
        </div>

        {passwordNotice ? <Alert tone="success" className="mb-4">{passwordNotice}</Alert> : null}
        {passwordError ? <Alert tone="danger" className="mb-4">{passwordError}</Alert> : null}

        {passwordLimitReached ? (
          <Alert tone="warning" title="Batas ubah password tercapai">
            Anda sudah mengubah password sebanyak 3 kali. Jika ingin mengubah password lebih dari 3 kali, silakan hubungi Admin IT untuk membuka batas atau mereset password Anda.
          </Alert>
        ) : (
          <form onSubmit={submitPasswordChange} className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-3">
              <Field label="Password saat ini" htmlFor="current-password" required>
                <Input id="current-password" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" placeholder="Masukkan password saat ini" required />
              </Field>
              <Field label="Password baru" htmlFor="new-password" required hint="Minimal 8 karakter.">
                <Input id="new-password" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" placeholder="Masukkan password baru" required />
              </Field>
              <Field label="Konfirmasi password baru" htmlFor="confirm-password" required>
                <Input id="confirm-password" type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" placeholder="Ulangi password baru" required />
              </Field>
            </div>
            <div className="flex justify-end">
              <Button type="submit" icon="lock" loading={changingPassword}>Ubah password</Button>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}
