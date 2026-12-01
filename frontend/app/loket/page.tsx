"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Brand, BrandMark } from "@/components/public-shell";
import { Icon } from "@/components/icon";
import { Alert, Badge, Button, ButtonLink, Card, ConnectionBadge, EmptyState, ErrorState, Field, Input, LoadingState, Modal, Select, Textarea, TicketBadge } from "@/components/ui";
import { api, clearAccessToken, getAccessToken, setAccessToken, setStoredUser } from "@/lib/api";
import { elapsedMinutes, errorMessage, formatDate, formatTime, toDateInputValue } from "@/lib/format";
import type { Counter, CounterDashboard, Service, Ticket, TicketActionResult, User } from "@/lib/types";
import { useQueueSocket } from "@/lib/ws";

type PanelAction = "call-next" | "recall" | "skip" | "start" | "finish";

export default function LoketPage() {
  const [session, setSession] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const storedToken = getAccessToken();
    if (!storedToken) {
      setChecking(false);
      return;
    }
    setToken(storedToken);
    api.me().then((user) => {
      if (!user.active) throw new Error("Akun Anda tidak aktif. Hubungi administrator.");
      setSession(user);
      setStoredUser(user);
    }).catch(() => clearAccessToken()).finally(() => setChecking(false));
  }, []);

  const logout = useCallback(() => {
    clearAccessToken();
    setSession(null);
    setToken(null);
  }, []);

  useEffect(() => {
    const onExpired = () => logout();
    window.addEventListener("antrian:auth-expired", onExpired);
    return () => window.removeEventListener("antrian:auth-expired", onExpired);
  }, [logout]);

  if (checking) return <div className="dark-grid flex min-h-dvh items-center justify-center px-4"><LoadingState label="Memeriksa sesi petugas..." /></div>;
  if (!session || !token) return <StaffLogin onSuccess={(accessToken, user) => { setAccessToken(accessToken); setStoredUser(user); setToken(accessToken); setSession(user); }} />;
  return <CounterPanel session={session} onLogout={logout} />;
}

function StaffLogin({ onSuccess }: { onSuccess: (token: string, user: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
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
      onSuccess(result.access_token, result.user);
    } catch (loginError) {
      setError(errorMessage(loginError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="grid min-h-dvh w-full lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-[#120729] p-12 text-white xl:p-16 lg:flex">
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
          <Brand inverse />
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-extrabold text-emerald-300 backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]" />
            Loket Siap
          </span>
        </div>

        <div className="relative my-10 max-w-lg space-y-6">
          <span className="inline-flex items-center gap-2 rounded-full border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-3.5 py-1.5 text-xs font-extrabold text-[#FDE08B] backdrop-blur-md">
            <Icon name="desktop" className="text-[#E5A93C]" />
            Ruang Kerja Petugas
          </span>
          <h1 className="text-4xl font-black leading-[1.12] tracking-tight xl:text-5xl">
            Layani antrian<br />
            <span className="bg-gradient-to-r from-[#E5A93C] via-[#FDE08B] to-[#E5A93C] bg-clip-text text-transparent">
              dengan fokus.
            </span>
          </h1>
          <p className="max-w-md text-sm font-semibold leading-relaxed text-purple-100/80 xl:text-base">
            Panggil nomor berikutnya, catat proses transaksi, dan pantau daftar tunggu dalam satu panel kerja yang cepat.
          </p>

          <div className="grid grid-cols-3 gap-3 pt-2">
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#E5A93C]/15 text-[#E5A93C]"><Icon name="volume" /></span>
              <p className="mt-3 text-xs font-black text-white">Panggil Suara</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Tampil di TV</p>
            </div>
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#7C3AED]/30 text-purple-200"><Icon name="wifi" /></span>
              <p className="mt-3 text-xs font-black text-white">Status Live</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Sinkron ke HP</p>
            </div>
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300"><Icon name="check" /></span>
              <p className="mt-3 text-xs font-black text-white">Hasil Layanan</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Catat transaksi</p>
            </div>
          </div>
        </div>

        <div className="relative flex items-center justify-between border-t border-white/10 pt-6 text-xs font-bold text-purple-200/70">
          <span className="flex items-center gap-2.5"><Icon name="shield" className="text-emerald-400" />Akses petugas terproteksi</span>
          <span className="font-mono text-[11px] text-purple-300/50">RAJA EMAS INDONESIA</span>
        </div>
      </div>
      <div className="flex min-h-dvh items-center justify-center bg-[#FBFBFE] p-6 shadow-[-24px_0_60px_-30px_rgba(16,5,38,0.5)] sm:p-10 lg:p-16">
        <div className="w-full max-w-md">
          <div className="lg:hidden"><Brand /></div>
          <div className="mt-8 lg:mt-0">
            <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-purple-700">Loket petugas</p>
            <h2 className="mt-2 text-3xl font-black tracking-tight text-ink">Selamat datang kembali</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">Masuk menggunakan akun petugas yang telah diberikan administrator.</p>
          </div>
          <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
            <Field label="Email" htmlFor="staff-email" required><Input id="staff-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="nama@instansi.id" autoComplete="username" required /></Field>
            <Field label="Kata sandi" htmlFor="staff-password" required><Input id="staff-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Masukkan kata sandi" autoComplete="current-password" required /></Field>
            {error ? <Alert tone="danger">{error}</Alert> : null}
            <Button type="submit" size="lg" icon="lock" loading={submitting} className="w-full">Masuk ke Loket</Button>
          </form>
          <p className="mt-6 text-center text-xs text-muted">Lupa kata sandi? Hubungi administrator sistem.</p>
        </div>
      </div>
    </main>
  );
}

function CounterPanel({ session, onLogout }: { session: User; onLogout: () => void }) {
  const [counterId, setCounterId] = useState<string>(session.counter_id == null ? "" : String(session.counter_id));
  const [serviceFilter, setServiceFilter] = useState<string>("");
  const [counters, setCounters] = useState<Counter[]>([]);
  const [dashboard, setDashboard] = useState<CounterDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [actionLoading, setActionLoading] = useState<PanelAction | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [skipOpen, setSkipOpen] = useState(false);
  const [skipReason, setSkipReason] = useState("");
  const [skipReasonError, setSkipReasonError] = useState<string | null>(null);
  const [finishOpen, setFinishOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [services, setServices] = useState<Service[]>([]);
  const [backupServiceId, setBackupServiceId] = useState("");
  const [backupName, setBackupName] = useState("");
  const [backupPhone, setBackupPhone] = useState("");
  const [backupTicket, setBackupTicket] = useState<Ticket | null>(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (session.role !== "admin") return;
    api.adminCounters().then((items) => {
      setCounters(items.filter((counter) => counter.active));
      setCounterId((current) => current || String(items.find((counter) => counter.active)?.id ?? ""));
    }).catch(() => setCounters([]));
  }, [session.role]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    api.display(session.branch?.code).then((display) => {
      const activeServices = display.services.filter((service) => service.active);
      setServices(activeServices);
      setBackupServiceId((current) => current || String(dashboard?.counter.service_id ?? activeServices[0]?.id ?? ""));
    }).catch(() => setServices([]));
  }, [dashboard?.counter.service_id, session.branch?.code]);

  const loadDashboard = useCallback(async (background = false) => {
    if (!session) return;
    if (background) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await api.counterMine(session.role === "admin" && counterId ? counterId : undefined, serviceFilter || undefined, !serviceFilter);
      setDashboard(result);
      if (session.role === "admin") setCounterId(String(result.counter.id));
    } catch (loadError) {
      setError(loadError);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [session, counterId, serviceFilter]);

  useEffect(() => {
    if (session.role !== "admin" || counterId) void loadDashboard();
  }, [loadDashboard, session.role, counterId]);

  const socketStatus = useQueueSocket(
    dashboard ? `counter.${dashboard.counter.id}` : null,
    (message) => { if (!["connected", "pong"].includes(message.event)) void loadDashboard(true); },
    {
      getToken: () => dashboard ? api.realtimeTicket(`counter.${dashboard.counter.id}`).then((result) => result.ticket) : Promise.resolve(null),
      pollInterval: 8000,
      fallback: () => loadDashboard(true),
    },
  );

  const runAction = async (action: PanelAction, ticketId?: Ticket["id"], body?: Record<string, unknown>) => {
    if (!dashboard) return;
    setActionLoading(action);
    setActionError(null);
    setActionMessage(null);
    try {
      let result: TicketActionResult;
      if (action === "call-next") result = await api.callNext(dashboard.counter.id, serviceFilter || undefined, !serviceFilter);
      else if (ticketId != null) result = await api.ticketAction(ticketId, action, body);
      else return;
      setActionMessage(result.message ?? "Status antrian berhasil diperbarui.");
      setSkipOpen(false);
      setFinishOpen(false);
      await loadDashboard(true);
    } catch (failure) {
      setActionError(errorMessage(failure));
    } finally {
      setActionLoading(null);
    }
  };

  const createBackupTicket = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!backupServiceId) {
      setBackupError("Pilih layanan terlebih dahulu.");
      return;
    }
    if (backupName.trim().length < 2) {
      setBackupError("Masukkan nama pelanggan terlebih dahulu.");
      return;
    }
    setBackupLoading(true);
    setBackupError(null);
    try {
      const result = await api.backupTicket(backupServiceId, backupName.trim(), backupPhone.trim() || undefined);
      setBackupTicket(result);
      await loadDashboard(true);
    } catch (failure) {
      setBackupError(errorMessage(failure));
    } finally {
      setBackupLoading(false);
    }
  };

  const closeBackup = () => {
    if (backupLoading) return;
    setBackupOpen(false);
    setBackupTicket(null);
    setBackupName("");
    setBackupPhone("");
    setBackupError(null);
  };

  const active = dashboard?.active_ticket ?? null;
  const activeStatus = active?.status;

  return (
    <main className="dark-grid min-h-dvh text-white">
      <header className="border-b border-white/10 bg-navy/80 backdrop-blur-xl"><div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8"><Brand inverse /><div className="flex items-center gap-3"><div className="hidden text-right sm:block"><p className="text-sm font-extrabold">{session.name}</p><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{session.role === "admin" ? "Administrator" : "Petugas loket"}</p></div><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-gold"><Icon name="user" /></span><Button variant="ghost" size="sm" icon="logout" onClick={onLogout} className="text-slate-300 hover:bg-white/10 hover:text-white">Keluar</Button></div></div></header>
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        <div className="mb-6 flex flex-col justify-between gap-4 lg:flex-row lg:items-end"><div><p className="text-xs font-extrabold uppercase tracking-[0.18em] text-purple-300">Meja layanan</p><h1 className="mt-1 text-2xl font-black tracking-tight sm:text-3xl">{dashboard?.counter.name ?? "Loket Anda"}</h1><p className="mt-1 text-sm font-semibold text-slate-400">{dashboard?.counter.service?.name ?? "Kelola panggilan dan proses layanan antrian."}</p></div><div className="flex flex-wrap items-center gap-2"><ConnectionBadge status={socketStatus} />{session.role === "admin" ? <Select aria-label="Pilih loket untuk administrator" value={counterId} onChange={(event) => { setCounterId(event.target.value); setDashboard(null); }} className="min-w-44 border-white/10 bg-white/10 text-white"><option value="" className="text-ink">Pilih loket</option>{counters.map((counter) => <option key={counter.id} value={counter.id} className="text-ink">{counter.name}</option>)}</Select> : null}<Select aria-label="Pilih layanan antrian" value={serviceFilter} onChange={(event) => { setServiceFilter(event.target.value); setDashboard(null); }} className="min-w-44 border-white/10 bg-white/10 text-white"><option value="" className="text-ink">Semua layanan</option>{services.map((service) => <option key={service.id} value={service.id} className="text-ink">{service.code} — {service.name}</option>)}</Select><Button variant="outline" size="sm" icon="refresh" loading={refreshing} onClick={() => void loadDashboard(true)} className="border-white/15 bg-white/5 text-white hover:bg-white/10">Segarkan</Button><Button variant="gold" size="sm" icon="ticket" onClick={() => { setBackupTicket(null); setBackupError(null); setBackupOpen(true); }}>Tiket cadangan</Button></div></div>
        {actionMessage ? <Alert tone="success" className="mb-4" title="Berhasil">{actionMessage}</Alert> : null}{actionError ? <Alert tone="danger" className="mb-4">{actionError}</Alert> : null}
        {session.role === "admin" && !counterId ? <Card className="border-white/10 bg-white/5 p-6"><EmptyState icon="desktop" title="Pilih loket terlebih dahulu" description="Administrator dapat memilih loket aktif untuk membuka meja layanan." /></Card> : loading ? <Card className="border-white/10 bg-white/5"><LoadingState label="Memuat data loket..." /></Card> : error ? <Card className="border-white/10 bg-white/5 p-6"><ErrorState error={error} onRetry={() => void loadDashboard()} /></Card> : dashboard ? (
          <div className="grid items-start gap-6 xl:grid-cols-[1.15fr_0.85fr]">
            <Card className="overflow-hidden border-white/10 bg-white text-ink">
              <div className="flex items-center justify-between gap-3 border-b border-line bg-slate-50 px-6 py-4"><div><p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-muted">Sedang dilayani</p><h2 className="mt-1 text-lg font-black">Tiket aktif</h2></div>{active ? <TicketBadge status={active.status} /> : <Badge>Standby</Badge>}</div>
              {active ? <div><div className="bg-navy px-6 py-8 text-center text-white sm:px-8 sm:py-10"><p className="text-xs font-extrabold uppercase tracking-[0.2em] text-slate-400">Nomor antrian</p><p className="mt-1 text-7xl font-black tracking-tight text-gold sm:text-8xl">{active.ticket_code}</p><p className="mt-3 text-sm font-bold text-slate-300">{active.service.name}</p></div><div className="grid gap-px bg-line sm:grid-cols-3">{[{ label: "Pelanggan", value: active.customer_name || "Umum" }, { label: "Waktu ambil", value: formatTime(active.queued_at) }, { label: activeStatus === "serving" ? "Durasi layanan" : "Panggilan", value: activeStatus === "serving" ? `${Math.max(0, Math.floor((now - new Date(active.started_at ?? active.queued_at).getTime()) / 60000))} menit` : `${active.call_count} kali` }].map((item) => <div key={item.label} className="bg-white px-4 py-4 text-center"><p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">{item.label}</p><p className="mt-1 truncate text-sm font-extrabold text-ink" title={item.value}>{item.value}</p></div>)}</div><div className="p-5 sm:p-6"><div className="grid gap-2 sm:grid-cols-2"><Button variant="dark" size="lg" icon="bolt" loading={actionLoading === "call-next"} disabled={Boolean(active) || actionLoading !== null} onClick={() => void runAction("call-next")}>Panggil berikutnya</Button><Button variant="secondary" icon="bell" loading={actionLoading === "recall"} disabled={actionLoading !== null} onClick={() => void runAction("recall", active.id)}>Panggil ulang</Button><Button variant="primary" icon="play" loading={actionLoading === "start"} disabled={activeStatus !== "called" || actionLoading !== null} onClick={() => void runAction("start", active.id)}>Mulai layanan</Button><Button variant="gold" icon="flag" loading={actionLoading === "finish"} disabled={activeStatus !== "serving" || actionLoading !== null} onClick={() => setFinishOpen(true)}>Selesaikan</Button></div><Button variant="ghost" icon="forward" loading={actionLoading === "skip"} disabled={activeStatus !== "called" || actionLoading !== null} onClick={() => { setSkipReason(""); setSkipReasonError(null); setSkipOpen(true); }} className="mt-2 w-full text-amber-700 hover:bg-amber-50">Lewati tiket ini</Button></div></div> : <EmptyState icon="ticket" title="Siap menerima antrian" description="Belum ada tiket aktif. Panggil nomor berikutnya untuk memulai layanan." action={<Button size="lg" icon="bolt" loading={actionLoading === "call-next"} disabled={actionLoading !== null} onClick={() => void runAction("call-next")}>Panggil berikutnya</Button>} />}
            </Card>
            <Card className="overflow-hidden text-ink"><div className="flex items-center justify-between border-b border-line px-5 py-4"><div><h2 className="font-black">Daftar tunggu</h2><p className="mt-0.5 text-xs text-muted">Diperbarui secara otomatis</p></div><span className="rounded-full bg-brand-soft px-3 py-1.5 text-xs font-black text-brand">{dashboard.waiting.length} tiket</span></div>{dashboard.waiting.length ? <ol className="max-h-[620px] divide-y divide-line overflow-y-auto">{dashboard.waiting.map((ticket, index) => <li key={ticket.id} className="flex items-center gap-3 px-5 py-4"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-xs font-black text-muted">{index + 1}</span><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><p className="font-black text-ink">{ticket.ticket_code}</p>{ticket.call_count > 0 ? <Icon name="rotateLeft" className="text-amber-500" title="Telah dipanggil sebelumnya" /> : null}</div><p className="truncate text-xs font-semibold text-muted">{ticket.customer_name || "Pelanggan umum"} · {ticket.service.code}</p></div><div className="text-right"><p className="text-xs font-extrabold text-ink">{formatTime(ticket.queued_at)}</p><p className="mt-0.5 text-[10px] text-muted">{elapsedMinutes(ticket.queued_at)} menit lalu</p></div></li>)}</ol> : <EmptyState icon="users" title="Daftar tunggu kosong" description="Semua tiket telah dipanggil atau tidak ada antrian baru untuk layanan ini." />}</Card>
          </div>
        ) : null}

        <p className="mt-6 text-center text-[11px] font-semibold text-slate-500">Daftar antrean diperbarui secara otomatis.</p>
      </div>
      <Modal
        open={skipOpen}
        onClose={() => { if (!actionLoading) setSkipOpen(false); }}
        title={`Lewati tiket ${active?.ticket_code ?? ""}?`}
        description="Masukkan keterangan alasan melewati tiket. Setelah klik Yakin, tiket dilewati dan link tracking pelanggan akan langsung hangus."
        size="sm"
      >
        <div className="space-y-4">
          <Field label="Keterangan" htmlFor="skip-reason" required>
            <Textarea
              id="skip-reason"
              value={skipReason}
              onChange={(event) => {
                setSkipReason(event.target.value);
                if (skipReasonError) setSkipReasonError(null);
              }}
              maxLength={500}
              placeholder="Contoh: Customer tidak ada di tempat setelah dipanggil"
            />
          </Field>
          {skipReasonError ? <Alert tone="danger">{skipReasonError}</Alert> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setSkipOpen(false)} disabled={actionLoading !== null}>
              Batal
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={actionLoading === "skip"}
              disabled={actionLoading !== null}
              onClick={() => {
                const reason = skipReason.trim();
                if (!reason) {
                  setSkipReasonError("Keterangan wajib diisi sebelum melewati tiket.");
                  return;
                }
                if (active) void runAction("skip", active.id, { reason });
              }}
            >
              Yakin
            </Button>
          </div>
        </div>
      </Modal>
      <Modal
        open={finishOpen}
        onClose={() => { if (!actionLoading) setFinishOpen(false); }}
        title={`Selesaikan ${active?.ticket_code ?? "tiket"}`}
        description="Catat apakah pelanggan ini jadi bertransaksi atau selesai tanpa transaksi."
        size="sm"
      >
        <div className="space-y-3">
          <Button
            type="button"
            variant="gold"
            size="lg"
            icon="circleCheck"
            loading={actionLoading === "finish"}
            disabled={actionLoading !== null}
            onClick={() => active && void runAction("finish", active.id, { transaction_outcome: "transacted" })}
            className="w-full"
          >
            Jadi Transaksi
          </Button>
          <Button
            type="button"
            variant="outline"
            size="lg"
            loading={actionLoading === "finish"}
            disabled={actionLoading !== null}
            onClick={() => active && void runAction("finish", active.id, { transaction_outcome: "no_transaction" })}
            className="w-full"
          >
            Selesai (Tanpa Transaksi / Batal)
          </Button>
        </div>
      </Modal>
      <Modal open={backupOpen} onClose={closeBackup} title={backupTicket ? "Tiket cadangan berhasil dibuat" : "Buat tiket cadangan"} description={backupTicket ? "Cetak tiket atau buka tautan status untuk pelanggan." : "Gunakan saat pelanggan tidak dapat melanjutkan melalui WhatsApp."} size="sm" footer={backupTicket ? <><Button variant="outline" onClick={closeBackup}>Selesai</Button><Button icon="print" onClick={() => window.print()}>Cetak tiket</Button></> : <><Button variant="outline" onClick={closeBackup} disabled={backupLoading}>Batal</Button><Button type="submit" form="backup-ticket-form" icon="ticket" loading={backupLoading} disabled={!backupServiceId || !services.length}>Buat tiket</Button></>}>
        {backupTicket ? (
          <div>
            <div className="print-ticket mx-auto max-w-sm rounded-2xl border border-ink bg-white p-6 text-center text-ink">
              <div className="flex items-center justify-center gap-2 border-b border-dashed border-line pb-4"><BrandMark className="h-9 w-9 rounded-lg" /><span className="text-lg font-black text-ink">antrian.</span><span className="ml-2 text-[10px] font-extrabold uppercase tracking-widest text-muted">Tiket cadangan</span></div>
              <p className="mt-6 text-xs font-extrabold uppercase tracking-[0.18em] text-muted">Nomor antrian</p><p className="mt-1 text-6xl font-black tracking-tight text-brand">{backupTicket.ticket_code}</p><p className="mt-2 text-base font-extrabold text-ink">{backupTicket.service.name}</p>
              <div className="mx-auto my-6 max-w-xs border-y border-dashed border-line py-4 text-sm"><div className="flex justify-between gap-4"><span className="text-muted">Tanggal</span><strong>{formatDate(backupTicket.ticket_date)}</strong></div><div className="mt-2 flex justify-between gap-4"><span className="text-muted">Waktu ambil</span><strong>{formatTime(backupTicket.queued_at)}</strong></div>{backupTicket.customer_name ? <div className="mt-2 flex justify-between gap-4"><span className="text-muted">Nama</span><strong className="text-right">{backupTicket.customer_name}</strong></div> : null}</div>
              <p className="text-xs font-bold leading-relaxed text-muted">Tunjukkan nomor ini kepada petugas. Status dapat dipantau melalui tautan berikut.</p><p className="mt-2 break-all text-[10px] text-muted">{process.env.NEXT_PUBLIC_TRACKING_BASE_URL ? `${process.env.NEXT_PUBLIC_TRACKING_BASE_URL.replace(/\/+$/, "")}/t/${backupTicket.token}` : typeof window !== "undefined" ? `${window.location.origin}/t/${backupTicket.token}` : `/t/${backupTicket.token}`}</p>
              <p className="mt-4 text-[10px] font-semibold text-muted">Dicetak {formatDate(toDateInputValue())}, {formatTime(new Date().toISOString())}</p>
            </div>
            <div className="print-hidden mt-5"><ButtonLink href={process.env.NEXT_PUBLIC_TRACKING_BASE_URL ? `${process.env.NEXT_PUBLIC_TRACKING_BASE_URL.replace(/\/+$/, "")}/t/${encodeURIComponent(backupTicket.token)}` : `/t/${encodeURIComponent(backupTicket.token)}`} variant="outline" icon="arrowRight" className="w-full">Pantau antrian</ButtonLink></div>
          </div>
        ) : (
          <form id="backup-ticket-form" onSubmit={createBackupTicket} className="space-y-5">
            <Field label="Layanan" htmlFor="backup-service" required><Select id="backup-service" value={backupServiceId} onChange={(event) => setBackupServiceId(event.target.value)} required><option value="">Pilih layanan</option>{services.map((service) => <option key={service.id} value={service.id}>{service.code} — {service.name}</option>)}</Select></Field>
            <Field label="Nama pelanggan" htmlFor="backup-name" required hint="Akan tercetak pada tiket dan tampil di data pelanggan."><Input id="backup-name" value={backupName} onChange={(event) => setBackupName(event.target.value)} placeholder="Nama pelanggan" maxLength={120} autoComplete="name" required /></Field>
            <Field label="Nomor HP" htmlFor="backup-phone" hint="Opsional, untuk dicatat pada data pelanggan."><Input id="backup-phone" type="tel" value={backupPhone} onChange={(event) => setBackupPhone(event.target.value)} placeholder="08123456789" maxLength={32} autoComplete="tel" /></Field>
            {!services.length ? <Alert tone="warning">Tidak ada layanan aktif. Hubungi administrator untuk mengaktifkan layanan.</Alert> : null}
            {backupError ? <Alert tone="danger">{backupError}</Alert> : null}
          </form>
        )}
      </Modal>
    </main>
  );
}
