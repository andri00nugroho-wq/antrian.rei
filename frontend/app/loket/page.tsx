"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { KioskBackground } from "@/components/kiosk-background";
import { BrandMark } from "@/components/public-shell";
import { Icon } from "@/components/icon";
import { LoginScreen } from "@/components/login-screen";
import { Alert, Badge, Button, Card, ConnectionBadge, EmptyState, ErrorState, Field, LoadingState, Modal, Select, Textarea, TicketBadge } from "@/components/ui";
import { api, clearAccessToken, getAccessToken, setAccessToken, setStoredUser } from "@/lib/api";
import { elapsedMinutes, errorMessage, formatTime } from "@/lib/format";
import type { Counter, CounterDashboard, CrmTicketStatus, Service, Ticket, TicketActionResult, User } from "@/lib/types";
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
    <LoginScreen
      mode="counter"
      email={email}
      password={password}
      error={error}
      submitting={submitting}
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      onSubmit={submit}
    />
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
  const [services, setServices] = useState<Service[]>([]);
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
    }).catch(() => setServices([]));
  }, [session.branch?.code]);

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

  const active = dashboard?.active_ticket ?? null;
  const activeStatus = active?.status;
  const [crmStatus, setCrmStatus] = useState<CrmTicketStatus | null>(null);
  const [crmChecking, setCrmChecking] = useState(false);

  const checkCrmStatus = useCallback(async (ticketId: Ticket["id"], manual = false) => {
    if (manual) setCrmChecking(true);
    try {
      const res = await api.counterTicketCrmStatus(ticketId);
      setCrmStatus(res);
      if (manual) {
        await loadDashboard(true);
      }
    } catch {
      if (manual) {
        await loadDashboard(true);
      }
    } finally {
      if (manual) setCrmChecking(false);
    }
  }, [loadDashboard]);

  useEffect(() => {
    if (activeStatus !== "serving" || !active?.id) {
      setCrmStatus(null);
      return;
    }
    void checkCrmStatus(active.id);
    const timer = setInterval(() => {
      void checkCrmStatus(active.id);
    }, 8000);
    return () => clearInterval(timer);
  }, [activeStatus, active?.id, checkCrmStatus]);

  return (
    <main className="relative min-h-dvh overflow-x-hidden bg-[#f6f6ff] text-[#0f052c]">
      <KioskBackground />
      <header className="relative z-10 border-b border-purple-100/70 bg-white/90 backdrop-blur-xl">
        <div className="mx-auto flex min-h-[72px] max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <BrandMark className="h-10 w-10 rounded-xl bg-transparent" priority />
            <span className="gold-text text-sm font-black uppercase tracking-[0.12em] sm:text-base">Raja Emas Indonesia</span>
          </div>
          <div className="flex items-center gap-3 sm:gap-4">
            <ConnectionBadge status={socketStatus} />
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand"><Icon name="user" /></span>
            <div className="hidden min-w-0 sm:block">
              <p className="truncate text-sm font-extrabold text-ink">{session.name}</p>
              <p className="text-[10px] font-semibold text-muted">{session.role === "admin" ? "Administrator" : "Customer service"}</p>
            </div>
            <Button variant="ghost" size="sm" icon="logout" onClick={onLogout} className="text-brand-dark hover:bg-brand-soft">Keluar</Button>
          </div>
        </div>
      </header>
      <div className="relative z-[1] mx-auto max-w-[1440px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        <div className="mb-6 flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
          <div>
            <h1 className="text-2xl font-black tracking-tight text-brand-dark sm:text-3xl">{dashboard?.counter.name ?? "Loket Anda"}</h1>
            <p className="mt-1.5 flex items-center gap-2 text-sm font-semibold text-muted">
              <Icon name="location" className="text-gold-dark" />
              {session.branch?.name ?? "Lokasi cabang"}
            </p>
          </div>
          <div className="grid items-end gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap">
            {session.role === "admin" ? (
              <Field label="Loket" htmlFor="counter-select">
                <Select
                  id="counter-select"
                  aria-label="Pilih loket untuk administrator"
                  value={counterId}
                  onChange={(event) => { setCounterId(event.target.value); setDashboard(null); }}
                  className="min-w-[140px]"
                >
                  <option value="">Pilih loket</option>
                  {counters.map((counter) => <option key={counter.id} value={counter.id}>{counter.name}</option>)}
                </Select>
              </Field>
            ) : (
              <div className="min-w-[140px]">
                <p className="mb-1.5 text-xs font-bold text-muted">Loket</p>
                <p className="flex min-h-11 items-center rounded-xl border border-line bg-white px-3 text-sm font-extrabold text-ink">{dashboard?.counter.name ?? "Loket Anda"}</p>
              </div>
            )}
            <Field label="Layanan" htmlFor="service-select">
              <Select
                id="service-select"
                aria-label="Pilih layanan antrian"
                value={serviceFilter}
                onChange={(event) => { setServiceFilter(event.target.value); setDashboard(null); }}
                className="min-w-[180px]"
              >
                <option value="">Semua layanan</option>
                {services.map((service) => <option key={service.id} value={service.id}>{service.code} — {service.name}</option>)}
              </Select>
            </Field>
            <Button
              variant="outline"
              size="md"
              icon="refresh"
              loading={refreshing}
              onClick={() => void loadDashboard(true)}
              className="border-brand/30 text-brand-dark"
            >
              Segarkan
            </Button>
          </div>
        </div>
        {actionMessage ? <Alert tone="success" className="mb-4" title="Berhasil">{actionMessage}</Alert> : null}{actionError ? <Alert tone="danger" className="mb-4">{actionError}</Alert> : null}
        {session.role === "admin" && !counterId ? <Card className="p-6"><EmptyState icon="desktop" title="Pilih loket terlebih dahulu" description="Administrator dapat memilih loket aktif untuk membuka meja layanan." /></Card> : loading ? <Card><LoadingState label="Memuat data loket..." /></Card> : error ? <Card className="p-6"><ErrorState error={error} onRetry={() => void loadDashboard()} /></Card> : dashboard ? (
          <div className="grid items-stretch gap-5 xl:grid-cols-[minmax(0,1fr)_375px]">
            <Card className="min-h-[550px] overflow-hidden">
              <div className="flex items-center justify-between gap-3 border-b border-line bg-white px-5 py-4 sm:px-6">
                <h2 className="text-base font-black text-ink sm:text-lg">Tiket aktif</h2>
                <div className="flex items-center gap-2">
                  {active ? <TicketBadge status={active.status} /> : <Badge><Icon name="clock" />Standby</Badge>}
                </div>
              </div>
              {active ? (
                <>
                  <div className="bg-brand-soft/55 px-6 py-8 text-center sm:py-10">
                    <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-muted">Nomor antrian</p>
                    <p className="mt-1 text-7xl font-black tracking-tight text-brand sm:text-8xl">{active.ticket_code}</p>
                    <p className="mt-3 text-sm font-bold text-brand-dark">{active.service.name}</p>
                  </div>
                  <div className="grid divide-y divide-line bg-white sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                    {[
                      { label: "Pelanggan", value: active.customer_name || "Umum" },
                      { label: "Waktu ambil", value: formatTime(active.queued_at) },
                      { label: activeStatus === "serving" ? "Durasi layanan" : "Panggilan", value: activeStatus === "serving" ? `${Math.max(0, Math.floor((now - new Date(active.started_at ?? active.queued_at).getTime()) / 60000))} menit` : `${active.call_count} kali` },
                    ].map((item) => (
                      <div key={item.label} className="px-4 py-4 text-center">
                        <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">{item.label}</p>
                        <p className="mt-1 truncate text-sm font-extrabold text-ink" title={item.value}>{item.value}</p>
                      </div>
                    ))}
                  </div>
                  <div className="p-5 sm:p-6">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Button variant="primary" size="lg" icon="megaphone" loading={actionLoading === "call-next"} disabled={Boolean(active) || actionLoading !== null} onClick={() => void runAction("call-next")}>Panggil berikutnya</Button>
                      <Button variant="secondary" icon="bell" loading={actionLoading === "recall"} disabled={actionLoading !== null} onClick={() => void runAction("recall", active.id)}>Panggil ulang</Button>
                      <Button variant="primary" icon="play" loading={actionLoading === "start"} disabled={activeStatus !== "called" || actionLoading !== null} onClick={() => void runAction("start", active.id)}>Mulai layanan</Button>
                      {!crmStatus?.enabled || crmStatus.can_finish ? (
                        <Button variant="gold" icon="flag" loading={actionLoading === "finish"} disabled={activeStatus !== "serving" || actionLoading !== null} onClick={() => setFinishOpen(true)}>Selesaikan</Button>
                      ) : (
                        <Button variant="secondary" icon="refresh" loading={crmChecking} disabled={activeStatus !== "serving"} onClick={() => void checkCrmStatus(active.id, true)}>Cek status CS/XRF</Button>
                      )}
                    </div>
                    {activeStatus === "serving" && crmStatus?.enabled && !crmStatus.can_finish ? (
                      <Alert tone="info" className="mt-3" title="Menunggu proses CS / XRF selesai">
                        {crmStatus.message || "Antrian akan selesai otomatis setelah CS menekan 'Tutup & pelanggan berikutnya' di monitor-cs."}
                      </Alert>
                    ) : null}
                    <Button variant="ghost" icon="forward" loading={actionLoading === "skip"} disabled={activeStatus !== "called" || actionLoading !== null} onClick={() => { setSkipReason(""); setSkipReasonError(null); setSkipOpen(true); }} className="mt-2 w-full text-amber-700 hover:bg-amber-50">Lewati tiket ini</Button>
                  </div>
                </>
              ) : (
                <div className="flex min-h-[490px] flex-col items-center justify-center px-6 py-12 text-center">
                  <div className="mb-8 h-24 w-32">
                    <svg aria-hidden="true" viewBox="0 0 128 96" className="h-full w-full">
                      <defs>
                        <linearGradient id="loket-ticket-fill" x1="0" y1="0" x2="1" y2="1">
                          <stop offset="0" stopColor="#fff4bd" />
                          <stop offset="1" stopColor="#e6c45f" />
                        </linearGradient>
                      </defs>
                      <ellipse cx="67" cy="81" rx="54" ry="5" fill="#806000" opacity=".14" />
                      <path d="M39 21h59a6 6 0 0 1 6 6v8a8 8 0 0 0 0 16v8a6 6 0 0 1-6 6H39a6 6 0 0 1-6-6v-8a8 8 0 0 0 0-16v-8a6 6 0 0 1 6-6Z" fill="#fff9df" stroke="#b98a12" strokeWidth="1.5" />
                      <g transform="rotate(-7 65 51)">
                        <path d="M32 31h63a6 6 0 0 1 6 6v7a8 8 0 0 0 0 16v7a6 6 0 0 1-6 6H32a6 6 0 0 1-6-6v-7a8 8 0 0 0 0-16v-7a6 6 0 0 1 6-6Z" fill="url(#loket-ticket-fill)" stroke="#b98a12" strokeWidth="1.7" />
                        <rect x="38" y="43" width="35" height="13" rx="4" fill="#371f76" />
                        <circle cx="45" cy="49.5" r="1.8" fill="#f3d366" />
                        <circle cx="54" cy="49.5" r="1.8" fill="#f3d366" />
                        <circle cx="63" cy="49.5" r="1.8" fill="#f3d366" />
                        <path d="M78 40v27" stroke="#b98a12" strokeDasharray="3 3" strokeWidth="1.2" opacity=".75" />
                        <path d="M39 61h27M39 65h21" stroke="#9e7b20" strokeLinecap="round" strokeWidth="2" opacity=".45" />
                        <circle cx="89" cy="53" r="9" fill="#fff9df" />
                        <image href="/logo-rei-2.webp" x="81" y="45" width="16" height="16" preserveAspectRatio="xMidYMid meet" />
                      </g>
                      <path d="m25 28 1.8 4.2L31 34l-4.2 1.8L25 40l-1.8-4.2L19 34l4.2-1.8Z" fill="#e2bf50" />
                      <path d="m108 19 2.8 6.2L117 28l-6.2 2.8L108 37l-2.8-6.2L99 28l6.2-2.8Z" fill="#e2bf50" />
                    </svg>
                  </div>
                  <h3 className="text-lg font-black text-ink sm:text-xl">Siap memanggil antrian</h3>
                  <p className="mt-1 text-sm text-muted">Panggil nomor berikutnya ke {dashboard.counter.name}.</p>
                  <Button
                    variant="primary"
                    size="lg"
                    icon="megaphone"
                    loading={actionLoading === "call-next"}
                    disabled={actionLoading !== null}
                    onClick={() => void runAction("call-next")}
                    className="mt-6 min-w-64 rounded-full"
                  >
                    Panggil berikutnya
                  </Button>
                </div>
              )}
            </Card>
            <Card className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-line bg-white px-5 py-4">
                <h2 className="font-black text-ink">Daftar tunggu</h2>
                <span className="rounded-full bg-brand-soft px-3 py-1.5 text-xs font-black text-brand">{dashboard.waiting.length} tiket</span>
              </div>
              {dashboard.waiting.length ? (
                <ol className="max-h-[620px] divide-y divide-line overflow-y-auto">
                  {dashboard.waiting.map((ticket, index) => (
                    <li key={ticket.id} className={`flex items-center gap-3 px-4 py-4 sm:px-5 ${index === 0 ? "bg-brand-soft/70" : "bg-white"}`}>
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-xs font-bold text-muted shadow-sm">{index + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="font-black text-ink">{ticket.ticket_code}</p>
                          {index === 0 ? <Badge tone="gold" className="!px-2 !py-1 !text-[9px]">Berikutnya</Badge> : null}
                          {ticket.call_count > 0 ? <Icon name="rotateLeft" className="text-amber-500" title="Telah dipanggil sebelumnya" /> : null}
                        </div>
                        <p className="truncate text-xs font-semibold text-muted">{ticket.customer_name || "Pelanggan umum"} · {ticket.service.name}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-xs font-extrabold text-ink">{formatTime(ticket.queued_at)}</p>
                        <p className="mt-0.5 text-[10px] text-muted">{elapsedMinutes(ticket.queued_at)} menit lalu</p>
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <EmptyState icon="users" title="Daftar tunggu kosong" description="Semua tiket telah dipanggil atau tidak ada antrian baru untuk layanan ini." />
              )}
            </Card>
          </div>
        ) : null}

        <p className="mt-6 text-center text-[11px] font-semibold text-muted">Daftar antrean diperbarui secara otomatis.</p>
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
        title={`Selesaikan tiket ${active?.ticket_code ?? ""}?`}
        description={`Pelayanan untuk nomor ${active?.ticket_code ?? ""} akan dicatat selesai dan link tracking pelanggan akan hangus.`}
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={actionLoading !== null}
            onClick={() => setFinishOpen(false)}
          >
            Batal
          </Button>
          <Button
            type="button"
            variant="gold"
            icon="circleCheck"
            loading={actionLoading === "finish"}
            disabled={actionLoading !== null}
            onClick={() => active && void runAction("finish", active.id)}
          >
            Ya, Selesaikan
          </Button>
        </div>
      </Modal>
    </main>
  );
}
