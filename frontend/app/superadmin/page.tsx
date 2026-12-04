"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { BrandMark } from "@/components/public-shell";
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
import { api, clearAccessToken, getAccessToken, mediaUrl, setStoredUser } from "@/lib/api";
import { errorMessage, formatBranchDisplayName, formatDate, formatDateTime, formatTime } from "@/lib/format";
import type {
  ActivityLog,
  Branch,
  BranchAdminInput,
  BranchInput,
  BranchListResponse,
  BranchTrafficDetail,
  BranchTrafficSummary,
  CustomerApiConfig,
  CustomerListResponse,
  DialIdWebhookEvent,
  GlobalTicket,
  GoldPriceData,
  Id,
  ManagedUserInput,
  ReiBranchListResponse,
  Service,
  StaffDirectoryListResponse,
  StandardServiceCode,
  SuperadminDashboard,
  SuperadminQueueAutomation,
  SuperadminTvVideo,
  SuperadminWaOverview,
  SuperadminWaTemplates,
  TicketStatus,
  User,
} from "@/lib/types";

const GoldPrices = dynamic(
  () => import("@/components/gold-prices").then((mod) => mod.GoldPrices),
  { loading: () => <LoadingState label="Memuat harga emas..." /> },
);

type SuperadminSection = "ringkasan" | "harga" | "cabang" | "layanan" | "pengguna" | "antrian" | "aktivitas" | "webhooks" | "api_customer" | "pengaturan";
type Notice = { tone: "success" | "danger"; message: string };

const NAVIGATION: Array<{ id: SuperadminSection; label: string; icon: IconName }> = [
  { id: "ringkasan", label: "Ringkasan", icon: "chart" },
  { id: "harga", label: "Harga Emas", icon: "goldBar" },
  { id: "cabang", label: "Cabang", icon: "building" },
  { id: "layanan", label: "Layanan", icon: "route" },
  { id: "pengguna", label: "Pengguna", icon: "users" },
  { id: "antrian", label: "Antrian", icon: "ticket" },
  { id: "aktivitas", label: "Log Aktivitas", icon: "clockRotate" },
  { id: "webhooks", label: "Webhook Dial.id", icon: "clockRotate" },
  { id: "api_customer", label: "API", icon: "lock" },
  { id: "pengaturan", label: "Pengaturan", icon: "gear" },
];

const WA_TEMPLATE_FIELDS = [
  {
    key: "ticket",
    label: "Tiket diterbitkan",
    description: "Berisi nomor antrian, nama customer, no HP, jenis transaksi, dan link live tracking.",
    variables: ["nomor_antrian", "nama", "hp", "layanan", "link"],
  },
  {
    key: "called",
    label: "Nomor dipanggil",
    description: "Menginformasikan nomor antrian dan loket tujuan.",
    variables: ["nomor_antrian", "loket"],
  },
  {
    key: "completed",
    label: "Layanan selesai",
    description: "Mengirim informasi layanan selesai dan tautan halaman penilaian.",
    variables: ["nomor_antrian", "link_penilaian"],
  },
] as const;

const GOLD_REGIONS = [
  { value: "jawa", label: "Jawa" },
  { value: "bali-sumatera-lombok-bangka", label: "Bali, Sumatera, Lombok, Bangka" },
  { value: "kalimantan-sulawesi-indonesia-timur", label: "Kalimantan, Sulawesi, Indonesia Timur" },
  { value: "batam", label: "Batam" },
];

const BUYBACK_REGIONS = [
  { value: "jawa", label: "Jawa" },
  { value: "sumatera-bali", label: "Sumatera, Bali" },
  { value: "kalimantan-sulawesi-lombok", label: "Kalimantan, Sulawesi, Lombok" },
  { value: "batam", label: "Batam" },
];

const LIST_PAGE_SIZE = 50;

const TICKET_STATUS_OPTIONS: Array<{ value: TicketStatus; label: string }> = [
  { value: "waiting", label: "Menunggu" },
  { value: "called", label: "Dipanggil" },
  { value: "serving", label: "Dilayani" },
  { value: "completed", label: "Selesai" },
  { value: "skipped", label: "Dilewati" },
  { value: "cancelled", label: "Dibatalkan" },
];

const STANDARD_SERVICE_OPTIONS: Array<{ value: StandardServiceCode; label: string }> = [
  { value: "A", label: "A — JUAL" },
  { value: "B", label: "B — CEK BARANG" },
  { value: "C", label: "C — BELI" },
  { value: "D", label: "D — TANYA HARGA" },
];

const TABLE_HEAD = "px-4 py-3 text-left text-[10px] font-extrabold uppercase tracking-[0.12em] text-muted";
const TABLE_CELL = "px-4 py-4 align-middle text-sm text-ink";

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

function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return <Button type="button" variant="outline" icon="refresh" loading={loading} onClick={onClick}>Segarkan</Button>;
}

function ActiveBadge({ active }: { active: boolean }) {
  return <Badge tone={active ? "success" : "neutral"}>{active ? "Aktif" : "Nonaktif"}</Badge>;
}

function RoleBadge({ role }: { role: User["role"] | null }) {
  if (role === "superadmin") return <Badge tone="gold"><Icon name="shield" />SUPERADMIN</Badge>;
  if (role === "admin") return <Badge tone="info"><Icon name="userShield" />Admin cabang</Badge>;
  if (!role) return <Badge><Icon name="server" />Sistem / pelanggan</Badge>;
  return <Badge><Icon name="user" />Staff</Badge>;
}

function RegionLabel(value: string, options: typeof GOLD_REGIONS): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

export default function SuperadminPage() {
  const router = useRouter();
  const [session, setSession] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const token = getAccessToken();
    if (!token) {
      void router.replace("/admin");
      return;
    }
    let active = true;
    api.me()
      .then((user) => {
        if (!active) return;
        if (!user.active) throw new Error("Akun tidak aktif");
        if (user.role !== "superadmin") {
          void router.replace("/admin");
          return;
        }
        setSession(user);
        setStoredUser(user);
      })
      .catch(() => {
        if (!active) return;
        clearAccessToken();
        void router.replace("/admin");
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
      void router.replace("/admin");
    };
    window.addEventListener("antrian:auth-expired", onExpired);
    return () => window.removeEventListener("antrian:auth-expired", onExpired);
  }, [router]);

  const logout = useCallback(() => {
    clearAccessToken();
    setSession(null);
    void router.replace("/admin");
  }, [router]);

  if (checking || !session) {
    return (
      <main className="dark-grid flex min-h-dvh items-center justify-center px-4">
        <div className="rounded-3xl bg-white/95 px-8 py-6 shadow-2xl">
          <LoadingState label="Memeriksa akses SUPERADMIN..." />
        </div>
      </main>
    );
  }

  return <SuperadminShell session={session} onLogout={logout} />;
}

function SuperadminShell({ session, onLogout }: { session: User; onLogout: () => void }) {
  const [section, setSection] = useState<SuperadminSection>("ringkasan");
  const [mobileOpen, setMobileOpen] = useState(false);
  const current = NAVIGATION.find((item) => item.id === section) ?? NAVIGATION[0];

  const navigate = (next: SuperadminSection) => {
    setSection(next);
    setMobileOpen(false);
  };

  return (
    <div className="admin-pattern min-h-dvh text-ink">
      <a href="#superadmin-content" className="skip-link">Lewati ke konten</a>
      <aside className="fixed inset-y-0 left-0 z-50 hidden w-72 flex-col overflow-hidden bg-navy text-white lg:flex">
        <div className="relative border-b border-white/10 px-6 py-6">
          <div className="absolute -right-16 -top-20 h-52 w-52 rounded-full bg-brand/25 blur-3xl" />
          <div className="relative flex items-center gap-3">
            <BrandMark className="h-11 w-11 rounded-2xl" priority />
            <div><p className="text-xl font-black tracking-tight">Antrian REI</p><p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-gold">Superadmin</p></div>
          </div>
        </div>
        <div className="px-4 pt-5">
          <div className="rounded-2xl border border-white/10 bg-gradient-to-br from-white/10 to-white/[0.03] p-4">
            <p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-slate-400">Pusat kendali</p>
            <p className="mt-2 text-sm font-extrabold">Satu jaringan, data terpisah.</p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">Kelola cabang dan akses tanpa mencampur antrian pelanggan.</p>
          </div>
        </div>
        <nav aria-label="Navigasi SUPERADMIN" className="flex-1 space-y-1 overflow-y-auto px-4 py-6">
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
            <div className="min-w-0"><p className="truncate text-sm font-black">Pusat kendali</p><p className="truncate text-[11px] font-bold text-muted">{current.label}</p></div>
          </div>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" icon="logout" onClick={onLogout} aria-label="Keluar dari akun" />
            <Button type="button" variant="outline" size="icon" icon={mobileOpen ? "xmark" : "bars"} onClick={() => setMobileOpen((open) => !open)} aria-label={mobileOpen ? "Tutup navigasi" : "Buka navigasi"} aria-expanded={mobileOpen} aria-controls="superadmin-mobile-nav" />
          </div>
        </div>
        {mobileOpen ? (
          <nav id="superadmin-mobile-nav" aria-label="Navigasi SUPERADMIN seluler" className="grid grid-cols-2 gap-2 border-t border-line bg-white p-4 sm:grid-cols-5">
            {NAVIGATION.map((item) => (
              <button key={item.id} type="button" onClick={() => navigate(item.id)} aria-current={section === item.id ? "page" : undefined} className={cx("flex flex-col items-center gap-2 rounded-xl border px-3 py-3 text-xs font-extrabold", section === item.id ? "border-brand bg-brand-soft text-brand-dark" : "border-line text-muted hover:bg-slate-50")}>
                <Icon name={item.icon} />{item.label}
              </button>
            ))}
          </nav>
        ) : null}
      </header>

      <div className="flex min-h-dvh flex-col lg:pl-72">
        <main id="superadmin-content" className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          {section === "ringkasan" ? <OverviewSection onNavigate={navigate} /> : null}
          {section === "harga" ? <SuperadminGoldPricesSection /> : null}
          {section === "cabang" ? <BranchesSection /> : null}
          {section === "layanan" ? <SuperadminServicesSection /> : null}
          {section === "pengguna" ? <UsersSection currentUserId={session.id} /> : null}
          {section === "antrian" ? <GlobalTicketsSection /> : null}
          {section === "aktivitas" ? <ActivitySection /> : null}
          {section === "webhooks" ? <DialIdWebhooksSection /> : null}
          {section === "api_customer" ? <CustomerApiSection /> : null}
          {section === "pengaturan" ? <SuperadminSettingsSection /> : null}
        </main>
        <footer className="border-t border-line bg-white/70 px-4 py-5 text-center text-xs font-bold text-muted sm:px-6 lg:px-8">© 2026 Raja Emas Indonesia | Sistem Antrian</footer>
      </div>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="flex items-start justify-between gap-5 py-3 first:pt-0 last:pb-0"><dt className="shrink-0 text-muted">{label}</dt><dd className="text-right font-extrabold text-ink">{value}</dd></div>;
}

function ListPagination({ offset, total, limit, loading, onOffsetChange, label, noun }: { offset: number; total: number; limit: number; loading: boolean; onOffsetChange: (offset: number) => void; label: string; noun: string }) {
  if (total === 0) return null;
  const pageCount = Math.max(1, Math.ceil(total / limit));
  const page = Math.floor(offset / limit) + 1;
  const first = offset + 1;
  const last = Math.min(offset + limit, total);

  return (
    <nav aria-label={label} className="flex flex-col gap-3 border-t border-line px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs font-bold text-muted" role="status" aria-live="polite">Menampilkan {first}–{last} dari {total} {noun}</p>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" icon="arrowLeft" disabled={loading || offset === 0} onClick={() => onOffsetChange(Math.max(0, offset - limit))}>Sebelumnya</Button>
        <span className="min-w-28 text-center text-xs font-extrabold text-muted" aria-label={`Halaman ${page} dari ${pageCount}`}>Halaman {page} / {pageCount}</span>
        <Button type="button" variant="outline" size="sm" disabled={loading || offset + limit >= total} onClick={() => onOffsetChange(offset + limit)}>Berikutnya</Button>
      </div>
    </nav>
  );
}

function ActivityTimelineItem({ activity }: { activity: ActivityLog }) {
  return (
    <li className="relative pb-5 last:pb-0">
      <span className="absolute -left-[29px] top-0 flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-brand text-[8px] text-white"><Icon name="check" /></span>
      <div className="rounded-xl border border-line bg-slate-50/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge className="font-mono tracking-tight">{activity.action}</Badge>
          <time dateTime={activity.created_at} className="text-[11px] font-bold text-muted">{formatDateTime(activity.created_at)}</time>
        </div>
        <p className="mt-3 text-sm font-bold leading-relaxed text-ink">{activity.summary}</p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] font-semibold text-muted">
          <span className="inline-flex items-center gap-1.5"><Icon name="user" />{activity.actor_name || "-"}</span>
          {activity.actor_email ? <span className="inline-flex items-center gap-1.5"><Icon name="email" />{activity.actor_email}</span> : null}
          <span className="inline-flex items-center gap-1.5"><Icon name="building" />{activity.branch?.name ?? "Pusat / global"}</span>
          <RoleBadge role={activity.actor_role} />
        </div>
      </div>
    </li>
  );
}

function GlobalTicketsSection() {
  const [branchFilter, setBranchFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<TicketStatus | "">("");
  const [serviceFilter, setServiceFilter] = useState<StandardServiceCode | "">("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedTicket, setSelectedTicket] = useState<GlobalTicket | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteConfirm, setDeleteConfirm] = useState<
    | { mode: "single"; ticket: GlobalTicket }
    | { mode: "selected"; ids: string[] }
    | { mode: "all" }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteNotice, setDeleteNotice] = useState<{ tone: "success" | "danger"; message: string } | null>(null);
  const branches = useRemoteData<BranchListResponse>(() => api.superadminBranches(), []);
  const tickets = useRemoteData(() => api.superadminTickets({
    branch_id: branchFilter || undefined,
    date: dateFilter || undefined,
    status: statusFilter || undefined,
    service_code: serviceFilter || undefined,
    search: search || undefined,
    limit: LIST_PAGE_SIZE,
    offset,
  }), [branchFilter, dateFilter, statusFilter, serviceFilter, search, offset]);
  const hasFilters = Boolean(branchFilter || dateFilter || statusFilter || serviceFilter || search);
  const total = tickets.data?.total ?? 0;
  const pageItems = tickets.data?.items ?? [];
  const selectedSet = new Set(selectedIds);
  const allOnPageSelected = pageItems.length > 0 && pageItems.every((item) => selectedSet.has(String(item.id)));

  useEffect(() => {
    setSelectedIds([]);
  }, [tickets.data]);

  useEffect(() => {
    if (!tickets.data) return;
    const lastOffset = Math.max(0, (Math.ceil(tickets.data.total / LIST_PAGE_SIZE) - 1) * LIST_PAGE_SIZE);
    if (offset > lastOffset) setOffset(lastOffset);
  }, [tickets.data, offset]);

  const resetFilters = () => {
    setBranchFilter("");
    setDateFilter("");
    setStatusFilter("");
    setServiceFilter("");
    setSearchInput("");
    setSearch("");
    setOffset(0);
  };

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSearch(searchInput.trim());
    setOffset(0);
  };

  const toggleSelectAllOnPage = () => {
    if (allOnPageSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(pageItems.map((item) => String(item.id)));
    }
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const executeDelete = async () => {
    if (!deleteConfirm) return;
    setDeleting(true);
    setDeleteNotice(null);
    try {
      let res: { deleted_count: number };
      if (deleteConfirm.mode === "single") {
        res = await api.superadminDeleteTicket(deleteConfirm.ticket.id);
        if (selectedTicket && String(selectedTicket.id) === String(deleteConfirm.ticket.id)) {
          setSelectedTicket(null);
        }
      } else if (deleteConfirm.mode === "selected") {
        res = await api.superadminBulkDeleteTickets({ ticket_ids: deleteConfirm.ids });
      } else {
        res = await api.superadminBulkDeleteTickets({
          delete_all: true,
          branch_id: branchFilter || undefined,
          ticket_date: dateFilter || undefined,
          status: statusFilter || undefined,
          service_code: serviceFilter || undefined,
          search: search || undefined,
        });
      }
      setDeleteConfirm(null);
      setSelectedIds([]);
      setDeleteNotice({ tone: "success", message: `${res.deleted_count} data antrian pelanggan berhasil dihapus.` });
      await tickets.reload(true);
    } catch (err) {
      setDeleteNotice({ tone: "danger", message: errorMessage(err) });
      setDeleteConfirm(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div>
      <PageHeader
        eyebrow="Antrian seluruh cabang"
        title="Antrian global"
        description="Pantau dan kelola data antrian pelanggan di seluruh cabang."
        actions={<RefreshButton loading={tickets.refreshing || branches.refreshing} onClick={() => { void tickets.reload(true); void branches.reload(true); }} />}
      />
      {deleteNotice ? <div className="mb-4"><Alert tone={deleteNotice.tone}>{deleteNotice.message}</Alert></div> : null}
      {branches.error ? <div className="mb-4"><ErrorState error={branches.error} onRetry={() => void branches.reload()} /></div> : null}
      <Card className="overflow-hidden">
        <form onSubmit={submitSearch} className="space-y-4 border-b border-line p-4 sm:p-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="Cabang" htmlFor="global-ticket-branch">
              <Select id="global-ticket-branch" value={branchFilter} onChange={(event) => { setBranchFilter(event.target.value); setOffset(0); }} disabled={branches.loading} aria-busy={branches.loading}>
                <option value="">Semua cabang</option>
                {branches.data?.items.map((branch) => <option key={branch.id} value={String(branch.id)}>{formatBranchDisplayName(branch.name)} ({branch.code})</option>)}
              </Select>
            </Field>
            <Field label="Tanggal" htmlFor="global-ticket-date">
              <Input id="global-ticket-date" type="date" value={dateFilter} onChange={(event) => { setDateFilter(event.target.value); setOffset(0); }} />
            </Field>
            <Field label="Status" htmlFor="global-ticket-status">
              <Select id="global-ticket-status" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as TicketStatus | ""); setOffset(0); }}>
                <option value="">Semua status</option>
                {TICKET_STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </Select>
            </Field>
            <Field label="Layanan" htmlFor="global-ticket-service">
              <Select id="global-ticket-service" value={serviceFilter} onChange={(event) => { setServiceFilter(event.target.value as StandardServiceCode | ""); setOffset(0); }}>
                <option value="">Semua layanan</option>
                {STANDARD_SERVICE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </Select>
            </Field>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field label="Pencarian" htmlFor="global-ticket-search" className="min-w-0 flex-1">
              <div className="relative">
                <Input id="global-ticket-search" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Kode tiket, nama, atau nomor telepon" maxLength={120} className="!pl-11" />
                <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" />
              </div>
            </Field>
            <div className="flex gap-2">
              <Button type="submit" icon="search">Cari</Button>
              {hasFilters ? <Button type="button" variant="outline" onClick={resetFilters}>Reset</Button> : null}
            </div>
          </div>
        </form>
        {tickets.loading ? <LoadingState label="Memuat antrian global..." /> : tickets.error ? <div className="p-6"><ErrorState error={tickets.error} onRetry={() => void tickets.reload()} /></div> : tickets.data?.items.length ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-slate-50/60 px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-muted">
                <label className="inline-flex cursor-pointer items-center gap-2 text-ink">
                  <input
                    type="checkbox"
                    checked={allOnPageSelected}
                    onChange={toggleSelectAllOnPage}
                    className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                  />
                  <span>Pilih semua di halaman ({pageItems.length})</span>
                </label>
                {selectedIds.length > 0 ? <Badge tone="info">{selectedIds.length} dipilih</Badge> : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  icon="trash"
                  disabled={selectedIds.length === 0 || deleting}
                  onClick={() => setDeleteConfirm({ mode: "selected", ids: selectedIds })}
                >
                  Hapus terpilih ({selectedIds.length})
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  icon="trash"
                  disabled={total === 0 || deleting}
                  className="border-red-200 text-red-700 hover:bg-red-50"
                  onClick={() => setDeleteConfirm({ mode: "all" })}
                >
                  {hasFilters ? `Hapus semua hasil filter (${total})` : `Hapus semua (${total})`}
                </Button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px]">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="w-10 px-4 py-3 text-left">
                      <input
                        type="checkbox"
                        aria-label="Pilih semua antrian di halaman ini"
                        checked={allOnPageSelected}
                        onChange={toggleSelectAllOnPage}
                        className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                      />
                    </th>
                    <th className={TABLE_HEAD}>Tiket</th>
                    <th className={TABLE_HEAD}>Cabang</th>
                    <th className={TABLE_HEAD}>Layanan</th>
                    <th className={TABLE_HEAD}>Pelanggan</th>
                    <th className={TABLE_HEAD}>Status</th>
                    <th className={TABLE_HEAD}>Waktu</th>
                    <th className={`${TABLE_HEAD} text-right`}>Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {tickets.data.items.map((ticket) => {
                    const checked = selectedSet.has(String(ticket.id));
                    return (
                      <tr key={ticket.id} onClick={() => setSelectedTicket(ticket)} className={cx("cursor-pointer hover:bg-slate-50/70", checked && "bg-red-50/40")}>
                        <td className="w-10 px-4 py-3" onClick={(event) => event.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Pilih tiket ${ticket.ticket_code}`}
                            checked={checked}
                            onChange={() => toggleSelectRow(String(ticket.id))}
                            className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                          />
                        </td>
                        <td className={TABLE_CELL}><p className="font-mono font-black text-brand">{ticket.ticket_code}</p><p className="text-[11px] text-muted">{formatDate(ticket.ticket_date)}</p></td>
                        <td className={TABLE_CELL}><p className="font-bold">{formatBranchDisplayName(ticket.branch.name)}</p><p className="text-[11px] text-muted">{ticket.branch.code}</p></td>
                        <td className={TABLE_CELL}>{ticket.service.name}</td>
                        <td className={TABLE_CELL}><p className="font-bold">{ticket.customer_name || "-"}</p><p className="font-mono text-[11px] text-muted">{ticket.phone || "-"}</p></td>
                        <td className={TABLE_CELL}><TicketBadge status={ticket.status} /></td>
                        <td className={TABLE_CELL}><p className="text-xs font-bold">{formatTime(ticket.queued_at)}</p></td>
                        <td className={`${TABLE_CELL} text-right`} onClick={(event) => event.stopPropagation()}>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            icon="trash"
                            className="text-red-600 hover:bg-red-50 hover:text-red-700"
                            onClick={() => setDeleteConfirm({ mode: "single", ticket })}
                            aria-label={`Hapus tiket ${ticket.ticket_code}`}
                          >
                            Hapus
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        ) : <EmptyState icon="ticket" title="Belum ada tiket" description="Tidak ada antrian yang sesuai dengan filter." />}
        <ListPagination offset={offset} total={total} limit={LIST_PAGE_SIZE} loading={tickets.loading} onOffsetChange={setOffset} label="Paginasi antrian global" noun="tiket" />
      </Card>
      {selectedTicket ? (
        <Modal
          open
          onClose={() => setSelectedTicket(null)}
          title={`Tiket ${selectedTicket.ticket_code}`}
          description={`${selectedTicket.branch.name} · ${selectedTicket.service.name}`}
          footer={
            <>
              <Button variant="outline" onClick={() => setSelectedTicket(null)}>Tutup</Button>
              <Button variant="danger" icon="trash" onClick={() => setDeleteConfirm({ mode: "single", ticket: selectedTicket })}>Hapus Data</Button>
            </>
          }
        >
          <dl className="divide-y divide-line text-sm">
            <Detail label="Pelanggan" value={selectedTicket.customer_name || "-"} />
            <Detail label="Telepon" value={selectedTicket.phone || "-"} />
            <Detail label="Status" value={selectedTicket.status} />
            <Detail label="Waktu ambil" value={formatDateTime(selectedTicket.queued_at)} />
            <Detail label="Hasil XRF" value={selectedTicket.xrf_result || "-"} />
          </dl>
        </Modal>
      ) : null}
      <ConfirmDialog
        open={Boolean(deleteConfirm)}
        onClose={() => { if (!deleting) setDeleteConfirm(null); }}
        onConfirm={() => void executeDelete()}
        loading={deleting}
        confirmLabel={deleteConfirm?.mode === "all" ? "Ya, Hapus Semua" : "Ya, Hapus"}
        title={
          deleteConfirm?.mode === "single"
            ? `Hapus tiket ${deleteConfirm.ticket.ticket_code}?`
            : deleteConfirm?.mode === "selected"
              ? `Hapus ${deleteConfirm.ids.length} data antrian terpilih?`
              : hasFilters
                ? `Hapus semua ${total} data antrian sesuai filter?`
                : `Hapus semua ${total} data antrian pelanggan?`
        }
        description={
          deleteConfirm?.mode === "single"
            ? `Data pelanggan ${deleteConfirm.ticket.customer_name || "-"} (${deleteConfirm.ticket.phone || "-"}) untuk tiket ini akan dihapus permanen.`
            : deleteConfirm?.mode === "selected"
              ? `${deleteConfirm.ids.length} data antrian pelanggan yang diceklis akan dihapus permanen.`
              : `Seluruh ${total} data antrian pelanggan${hasFilters ? " yang cocok dengan filter saat ini" : ""} akan dihapus permanen.`
        }
      />
    </div>
  );
}

function ActivitySection() {
  const [branchFilter, setBranchFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [entityFilter, setEntityFilter] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const branches = useRemoteData<BranchListResponse>(() => api.superadminBranches(), []);
  const logs = useRemoteData(() => api.superadminActivity({
    branch_id: branchFilter || undefined,
    date: dateFilter || undefined,
    action: actionFilter || undefined,
    entity_type: entityFilter || undefined,
    search: search || undefined,
    limit: LIST_PAGE_SIZE,
    offset,
  }), [branchFilter, dateFilter, actionFilter, entityFilter, search, offset]);
  const total = logs.data?.total ?? 0;

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSearch(searchInput.trim());
    setOffset(0);
  };

  return (
    <div>
      <PageHeader
        eyebrow="Audit trail"
        title="Log aktivitas"
        description="Rekam jejak perubahan konfigurasi, cabang, pengguna, dan operasional."
        actions={<RefreshButton loading={logs.refreshing || branches.refreshing} onClick={() => { void logs.reload(true); void branches.reload(true); }} />}
      />
      <Card className="overflow-hidden">
        <form onSubmit={submitSearch} className="space-y-4 border-b border-line p-4 sm:p-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="Cabang" htmlFor="global-activity-branch">
              <Select id="global-activity-branch" value={branchFilter} onChange={(event) => { setBranchFilter(event.target.value); setOffset(0); }} disabled={branches.loading}>
                <option value="">Semua cabang</option>
                {branches.data?.items.map((branch) => <option key={branch.id} value={String(branch.id)}>{formatBranchDisplayName(branch.name)} ({branch.code})</option>)}
              </Select>
            </Field>
            <Field label="Tanggal" htmlFor="global-activity-date">
              <Input id="global-activity-date" type="date" value={dateFilter} onChange={(event) => { setDateFilter(event.target.value); setOffset(0); }} />
            </Field>
            <Field label="Aksi" htmlFor="global-activity-action">
              <Input id="global-activity-action" value={actionFilter} onChange={(event) => { setActionFilter(event.target.value); setOffset(0); }} placeholder="Misal: branch.created" />
            </Field>
            <Field label="Entitas" htmlFor="global-activity-entity">
              <Input id="global-activity-entity" value={entityFilter} onChange={(event) => { setEntityFilter(event.target.value); setOffset(0); }} placeholder="Misal: branch, user" />
            </Field>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field label="Pencarian" htmlFor="global-activity-search" className="min-w-0 flex-1">
              <div className="relative">
                <Input id="global-activity-search" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Ringkasan, aktor, atau aksi" maxLength={120} className="!pl-11" />
                <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" />
              </div>
            </Field>
            <Button type="submit" icon="search">Cari</Button>
          </div>
        </form>
        {logs.loading ? <LoadingState label="Memuat log aktivitas..." /> : logs.error ? <div className="p-6"><ErrorState error={logs.error} onRetry={() => void logs.reload()} /></div> : logs.data?.items.length ? (
          <div className="p-5 sm:p-6">
            <ol className="relative ml-3 border-l-2 border-purple-100 pl-6">
              {logs.data.items.map((activity) => <ActivityTimelineItem key={activity.id} activity={activity} />)}
            </ol>
          </div>
        ) : <EmptyState icon="clockRotate" title="Belum ada log" description="Belum ada aktivitas yang tercatat." />}
        <ListPagination offset={offset} total={total} limit={LIST_PAGE_SIZE} loading={logs.loading} onOffsetChange={setOffset} label="Paginasi log aktivitas" noun="aktivitas" />
      </Card>
    </div>
  );
}

function maskedWebhookPhone(phone: string | null): string {
  if (!phone) return "-";
  return `${"*".repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`;
}

function DialIdWebhooksSection() {
  const [offset, setOffset] = useState(0);
  const events = useRemoteData(
    () => api.superadminDialIdWebhooks({ limit: LIST_PAGE_SIZE, offset }),
    [offset],
  );
  const total = events.data?.total ?? 0;

  return (
    <div>
      <PageHeader
        eyebrow="Integrasi inbound"
        title="Webhook Dial.id"
        description="Event yang berhasil diterima dan disimpan. Nomor pelanggan ditampilkan tersamarkan."
        actions={<RefreshButton loading={events.refreshing} onClick={() => void events.reload(true)} />}
      />
      <Card className="overflow-hidden">
        {events.loading ? <LoadingState label="Memuat event Dial.id..." /> : events.error ? (
          <div className="p-6"><ErrorState error={events.error} onRetry={() => void events.reload()} /></div>
        ) : events.data?.items.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px]">
              <thead className="bg-slate-50">
                <tr>
                  <th className={TABLE_HEAD}>Status</th>
                  <th className={TABLE_HEAD}>Waktu</th>
                  <th className={TABLE_HEAD}>Event</th>
                  <th className={TABLE_HEAD}>ID Pesan</th>
                  <th className={TABLE_HEAD}>Nomor pelanggan</th>
                  <th className={TABLE_HEAD}>Pesan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {events.data.items.map((event) => <DialIdWebhookRow key={event.id} event={event} />)}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon="clockRotate"
            title="Belum ada event Dial.id"
            description="Event yang lolos verifikasi signature akan tampil di sini setelah tersimpan."
          />
        )}
        <ListPagination
          offset={offset}
          total={total}
          limit={LIST_PAGE_SIZE}
          loading={events.loading}
          onOffsetChange={setOffset}
          label="Paginasi webhook Dial.id"
          noun="event"
        />
      </Card>
    </div>
  );
}

function DialIdWebhookRow({ event }: { event: DialIdWebhookEvent }) {
  return (
    <tr>
      <td className={TABLE_CELL}><Badge tone="success">Tersimpan</Badge></td>
      <td className={TABLE_CELL}><time dateTime={event.created_at} className="whitespace-nowrap text-xs font-bold">{formatDateTime(event.created_at)}</time></td>
      <td className={TABLE_CELL}><span className="font-mono text-xs">{event.event_type}</span></td>
      <td className={TABLE_CELL}><span className="font-mono text-xs">{event.message_id || event.provider_event_id}</span></td>
      <td className={TABLE_CELL}><span className="font-mono text-xs">{maskedWebhookPhone(event.customer_phone)}</span></td>
      <td className={TABLE_CELL}><p className="max-w-[280px] truncate" title={event.content || undefined}>{event.content || "-"}</p></td>
    </tr>
  );
}

function OverviewSection({ onNavigate }: { onNavigate: (section: SuperadminSection) => void }) {
  const dashboard = useRemoteData<SuperadminDashboard>(() => api.superadminDashboard(), []);
  const branches = useRemoteData<BranchListResponse>(() => api.superadminBranches(), []);
  const [trafficOpen, setTrafficOpen] = useState(false);
  const [trafficBranch, setTrafficBranch] = useState<BranchTrafficSummary | null>(null);
  const [trafficDetail, setTrafficDetail] = useState<BranchTrafficDetail | null>(null);
  const [trafficLoading, setTrafficLoading] = useState(false);
  const [trafficError, setTrafficError] = useState<unknown>(null);

  const openTrafficDetail = async (branch: BranchTrafficSummary) => {
    setTrafficBranch(branch);
    setTrafficDetail(null);
    setTrafficError(null);
    setTrafficLoading(true);
    setTrafficOpen(true);
    try {
      const detail = await api.superadminBranchTraffic(branch.branch_id);
      setTrafficDetail(detail);
    } catch (err) {
      setTrafficError(err);
    } finally {
      setTrafficLoading(false);
    }
  };

  if (dashboard.loading && !dashboard.data) return <LoadingState label="Memuat ringkasan pusat..." />;
  if (dashboard.error && !dashboard.data) return <ErrorState error={dashboard.error} onRetry={() => void dashboard.reload()} />;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Pusat kendali"
        title="Ringkasan jaringan cabang"
        description="Pantau seluruh cabang Raja Emas Indonesia tanpa mencampur data operasional harian."
        actions={<><RefreshButton loading={dashboard.refreshing || branches.refreshing} onClick={() => { void dashboard.reload(true); void branches.reload(true); }} /><Button icon="plus" onClick={() => onNavigate("cabang")}>Kelola cabang</Button></>}
      />
      {dashboard.data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard icon="building" label="Total cabang" value={dashboard.data.branches} detail={`${dashboard.data.active_branches} cabang aktif`} tone="navy" />
          <StatCard icon="users" label="Admin & staf" value={dashboard.data.branch_admins + dashboard.data.staff} detail={`${dashboard.data.branch_admins} admin · ${dashboard.data.staff} staf`} tone="gold" />
          <StatCard icon="ticket" label="Tiket hari ini" value={dashboard.data.tickets_today} detail="Seluruh cabang" tone="brand" />
          <StatCard icon="server" label="Antrean job" value={dashboard.data.pending_jobs} detail="Menunggu diproses" tone="blue" />
        </div>
      ) : null}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <h2 className="font-black">Cabang paling ramai hari ini</h2>
            <p className="mt-1 text-xs text-muted">Diurutkan berdasarkan jumlah antrean aktif (menunggu, dipanggil, dilayani) dan total tiket hari ini.</p>
          </div>
          <Badge tone="warning"><Icon name="chart" />Live monitoring</Badge>
        </div>
        {dashboard.data?.busiest_branches?.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px]">
              <thead className="bg-slate-50">
                <tr>
                  <th className={TABLE_HEAD}>Peringkat &amp; Cabang</th>
                  <th className={TABLE_HEAD}>Antrean Aktif</th>
                  <th className={TABLE_HEAD}>Menunggu</th>
                  <th className={TABLE_HEAD}>Dipanggil / Dilayani</th>
                  <th className={TABLE_HEAD}>Selesai</th>
                  <th className={TABLE_HEAD}>Total Hari Ini</th>
                  <th className={TABLE_HEAD}>Rata Tunggu</th>
                  <th className={TABLE_HEAD}>Aksi &amp; Akses</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {dashboard.data.busiest_branches.map((item, idx) => (
                  <tr key={String(item.branch_id)} className="hover:bg-slate-50/70">
                    <td className={TABLE_CELL}>
                      <div className="flex items-center gap-3">
                        <span className={cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-black", idx === 0 && item.total_today > 0 ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-muted")}>
                          #{idx + 1}
                        </span>
                        <div>
                          <p className="font-extrabold">{formatBranchDisplayName(item.branch_name)}</p>
                          <p className="mt-0.5 text-[11px] font-bold text-muted">{item.branch_code}</p>
                        </div>
                      </div>
                    </td>
                    <td className={TABLE_CELL}>
                      <Badge tone={item.active_queue_count > 0 ? "warning" : "neutral"}>{item.active_queue_count} aktif</Badge>
                    </td>
                    <td className={TABLE_CELL}><span className="font-black text-ink">{item.waiting_count}</span></td>
                    <td className={TABLE_CELL}><span className="font-bold text-brand">{item.called_count + item.serving_count}</span></td>
                    <td className={TABLE_CELL}><span className="font-bold text-emerald-700">{item.completed_count}</span></td>
                    <td className={TABLE_CELL}><span className="font-black text-ink">{item.total_today}</span></td>
                    <td className={TABLE_CELL}><span className="text-xs font-bold text-muted">{item.avg_wait_minutes !== null ? `${item.avg_wait_minutes} mnt` : "-"}</span></td>
                    <td className={TABLE_CELL}>
                      <div className="flex flex-wrap gap-1.5">
                        <Button variant="primary" size="sm" icon="search" onClick={() => void openTrafficDetail(item)}>Detail</Button>
                        <ButtonLink href={`/tv?branch=${encodeURIComponent(item.branch_code)}`} target="_blank" variant="outline" size="sm" icon="desktop">TV</ButtonLink>
                        <ButtonLink href={`/kiosk?branch=${encodeURIComponent(item.branch_code)}`} target="_blank" variant="outline" size="sm" icon="qrcode">Kiosk</ButtonLink>
                        <ButtonLink href="/loket" target="_blank" variant="ghost" size="sm" icon="users">Loket</ButtonLink>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState icon="building" title="Belum ada data cabang" description="Data kepadatan cabang hari ini akan muncul di sini." />}
      </Card>

      <Card className="overflow-hidden">
          <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
            <div><h2 className="font-black">Kesiapan cabang</h2><p className="mt-1 text-xs text-muted">Status operasional, wilayah harga, serta akses TV, Kiosk, dan Loket.</p></div>
            <Badge tone="success"><Icon name="wifi" />Terhubung otomatis</Badge>
          </div>
          {branches.loading ? <LoadingState label="Memuat cabang..." /> : branches.error ? <div className="p-5"><ErrorState error={branches.error} onRetry={() => void branches.reload()} /></div> : branches.data?.items.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px]">
                <thead className="bg-slate-50"><tr><th className={TABLE_HEAD}>Cabang</th><th className={TABLE_HEAD}>Status</th><th className={TABLE_HEAD}>Wilayah harga</th><th className={TABLE_HEAD}>Akses Cabang</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {branches.data.items.map((branch) => (
                    <tr key={branch.id} className="hover:bg-slate-50/70">
                      <td className={TABLE_CELL}><p className="font-extrabold">{formatBranchDisplayName(branch.name)}</p><p className="mt-0.5 text-[11px] font-bold text-muted">{branch.code}</p></td>
                      <td className={TABLE_CELL}><ActiveBadge active={branch.active} /></td>
                      <td className={TABLE_CELL}><p className="text-xs font-bold">{RegionLabel(branch.gold_karat_region, GOLD_REGIONS)}</p><p className="mt-1 text-[11px] text-muted">Beli: {RegionLabel(branch.gold_buyback_region, BUYBACK_REGIONS)}</p></td>
                      <td className={TABLE_CELL}><div className="flex flex-wrap gap-1.5"><ButtonLink href={`/tv?branch=${encodeURIComponent(branch.code)}`} target="_blank" variant="outline" size="sm" icon="desktop">TV</ButtonLink><ButtonLink href={`/kiosk?branch=${encodeURIComponent(branch.code)}`} target="_blank" variant="outline" size="sm" icon="qrcode">Kiosk</ButtonLink><ButtonLink href="/loket" target="_blank" variant="ghost" size="sm" icon="users">Loket</ButtonLink></div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        ) : <EmptyState icon="building" title="Belum ada cabang" description="Tambahkan cabang pertama untuk mulai melayani pelanggan." />}
      </Card>

      <Modal
        open={trafficOpen}
        onClose={() => setTrafficOpen(false)}
        title={trafficBranch ? `Detail Antrian — ${formatBranchDisplayName(trafficBranch.branch_name)}` : "Detail Antrian Cabang"}
        description={trafficBranch ? `Kode cabang: ${trafficBranch.branch_code} · Kondisi antrian hari ini` : undefined}
        size="lg"
      >
        {trafficLoading ? <LoadingState label="Memuat detail antrian cabang..." /> : trafficError ? <ErrorState error={trafficError} onRetry={() => trafficBranch && void openTrafficDetail(trafficBranch)} /> : trafficDetail ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="rounded-xl border border-line bg-slate-50 p-3 text-center">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">Menunggu</p>
                <p className="mt-1 text-xl font-black text-ink">{trafficDetail.summary.waiting_count}</p>
              </div>
              <div className="rounded-xl border border-line bg-slate-50 p-3 text-center">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">Dipanggil</p>
                <p className="mt-1 text-xl font-black text-amber-600">{trafficDetail.summary.called_count}</p>
              </div>
              <div className="rounded-xl border border-line bg-slate-50 p-3 text-center">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">Dilayani</p>
                <p className="mt-1 text-xl font-black text-brand">{trafficDetail.summary.serving_count}</p>
              </div>
              <div className="rounded-xl border border-line bg-slate-50 p-3 text-center">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">Selesai</p>
                <p className="mt-1 text-xl font-black text-emerald-700">{trafficDetail.summary.completed_count}</p>
              </div>
              <div className="rounded-xl border border-line bg-slate-50 p-3 text-center">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">Rata Tunggu</p>
                <p className="mt-1 text-xl font-black text-ink">{trafficDetail.summary.avg_wait_minutes !== null ? `${trafficDetail.summary.avg_wait_minutes}m` : "-"}</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <ButtonLink href={`/tv?branch=${encodeURIComponent(trafficDetail.summary.branch_code)}`} target="_blank" variant="outline" size="sm" icon="desktop">Buka TV Cabang</ButtonLink>
              <ButtonLink href={`/kiosk?branch=${encodeURIComponent(trafficDetail.summary.branch_code)}`} target="_blank" variant="outline" size="sm" icon="qrcode">Buka Kiosk Cabang</ButtonLink>
              <ButtonLink href="/loket" target="_blank" variant="outline" size="sm" icon="users">Buka Loket</ButtonLink>
              <Button type="button" variant="ghost" size="sm" icon="refresh" onClick={() => trafficBranch && void openTrafficDetail(trafficBranch)}>Segarkan</Button>
            </div>

            <div>
              <h3 className="text-sm font-black text-ink">Rincian per Layanan</h3>
              <div className="mt-2 overflow-x-auto rounded-xl border border-line">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className={TABLE_HEAD}>Layanan</th>
                      <th className={TABLE_HEAD}>Menunggu</th>
                      <th className={TABLE_HEAD}>Dipanggil</th>
                      <th className={TABLE_HEAD}>Dilayani</th>
                      <th className={TABLE_HEAD}>Selesai</th>
                      <th className={TABLE_HEAD}>Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {trafficDetail.services.map((svc) => (
                      <tr key={String(svc.service_id)}>
                        <td className={TABLE_CELL}><span className="font-extrabold">{svc.service_code}</span> — {svc.service_name}</td>
                        <td className={TABLE_CELL}>{svc.waiting_count}</td>
                        <td className={TABLE_CELL}>{svc.called_count}</td>
                        <td className={TABLE_CELL}>{svc.serving_count}</td>
                        <td className={TABLE_CELL}>{svc.completed_count}</td>
                        <td className={TABLE_CELL}><strong>{svc.total_today}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-black text-ink">Antrean Aktif Saat Ini ({trafficDetail.active_tickets.length})</h3>
              {trafficDetail.active_tickets.length ? (
                <div className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-line">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50">
                      <tr>
                        <th className={TABLE_HEAD}>Nomor</th>
                        <th className={TABLE_HEAD}>Status</th>
                        <th className={TABLE_HEAD}>Pelanggan</th>
                        <th className={TABLE_HEAD}>Layanan</th>
                        <th className={TABLE_HEAD}>Loket</th>
                        <th className={TABLE_HEAD}>Ambil</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {trafficDetail.active_tickets.map((t) => (
                        <tr key={String(t.id)}>
                          <td className={TABLE_CELL}><strong>{t.ticket_code}</strong></td>
                          <td className={TABLE_CELL}><TicketBadge status={t.status} /></td>
                          <td className={TABLE_CELL}>{t.customer_name || "Umum"}</td>
                          <td className={TABLE_CELL}>{t.service_code}</td>
                          <td className={TABLE_CELL}>{t.counter_name || "-"}</td>
                          <td className={TABLE_CELL}>{formatTime(t.queued_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="mt-2 text-xs text-muted">Tidak ada tiket yang sedang menunggu atau dilayani saat ini.</p>}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function SuperadminGoldPricesSection() {
  const branches = useRemoteData<BranchListResponse>(() => api.superadminBranches(), []);
  const [branchCode, setBranchCode] = useState("");
  const resource = useRemoteData<GoldPriceData>(() => api.prices(branchCode || undefined, !branchCode), [branchCode]);
  const prices = resource.data;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Referensi nasional & cabang"
        title="Harga Emas"
        description="Pantau harga jual dan harga beli kembali dari API Harga REI."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter wilayah cabang"
              value={branchCode}
              onChange={(event) => setBranchCode(event.target.value)}
              className="min-w-52"
            >
              <option value="">Semua Wilayah (Umum)</option>
              {(branches.data?.items ?? []).map((branch) => (
                <option key={branch.id} value={branch.code}>
                  {formatBranchDisplayName(branch.name)} ({branch.code})
                </option>
              ))}
            </Select>
            <Button variant="outline" icon="refresh" loading={resource.refreshing} onClick={() => void resource.reload(true)}>
              Segarkan
            </Button>
          </div>
        }
      />
      {resource.error && !prices ? (
        <Card className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></Card>
      ) : resource.loading ? (
        <Card><LoadingState label="Memuat harga emas..." /></Card>
      ) : prices ? (
        <Card className="p-5 sm:p-6">
          {resource.error ? <Alert tone="danger" className="mb-4">Data terakhir masih ditampilkan. {errorMessage(resource.error)}</Alert> : null}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D5D7DC] bg-gradient-to-r from-[#ECEEF2] via-[#F5F6F8] to-[#E5E7EB] px-4 py-3.5">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#D4AF37]/40 bg-white shadow-sm">
                <Icon name="goldBar" className="h-6 w-6" />
              </span>
              <div>
                <p className="font-black text-[#272A30]">
                  {branchCode ? `Harga Emas Cabang ${branches.data?.items.find((b) => b.code === branchCode)?.name ?? branchCode}` : "Harga Emas Seluruh Wilayah"}
                </p>
                <p className="mt-0.5 text-xs font-semibold text-[#8A6914]">Sumber: {prices.sumber || "API Harga REI"}</p>
              </div>
            </div>
            <Badge tone="gold">Diperbarui otomatis</Badge>
          </div>
          <GoldPrices data={prices} />
        </Card>
      ) : (
        <Card><EmptyState icon="goldBar" title="Harga belum tersedia" description="Data harga emas belum dapat dimuat dari API REI." /></Card>
      )}
    </div>
  );
}

function BranchesSection() {
  const resource = useRemoteData<{ items: Branch[] }>(() => api.superadminBranches(), []);
  const [search, setSearch] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Branch | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const filtered = (resource.data?.items ?? []).filter((branch) => `${branch.name} ${branch.code}`.toLowerCase().includes(search.toLowerCase().trim()));

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (branch: Branch) => {
    setEditing(branch);
    setFormOpen(true);
  };

  return (
    <div>
      <PageHeader eyebrow="Struktur operasional" title="Cabang" description="Pilih cabang dari direktori REI, tetapkan wilayah harga, dan buat akun admin tanpa mencampur data cabang." actions={<><Button variant="outline" icon="refresh" loading={resource.refreshing} onClick={() => void resource.reload(true)}>Segarkan</Button><Button icon="plus" onClick={openCreate}>Tambah cabang</Button></>} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      {resource.error ? <ErrorState error={resource.error} onRetry={() => void resource.reload()} /> : null}
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-sm"><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cari nama atau kode cabang" aria-label="Cari cabang" className="!pl-11" /><Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" /></div>
          <p className="text-xs font-bold text-muted">{filtered.length} cabang</p>
        </div>
        {resource.loading ? <LoadingState label="Memuat daftar cabang..." /> : filtered.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px]">
              <thead className="bg-slate-50"><tr><th className={TABLE_HEAD}>Cabang</th><th className={TABLE_HEAD}>Status</th><th className={TABLE_HEAD}>Harga karat</th><th className={TABLE_HEAD}>Harga beli kembali</th><th className={TABLE_HEAD}>Aksi</th></tr></thead>
              <tbody className="divide-y divide-line">
                {filtered.map((branch) => (
                  <tr key={branch.id} className="hover:bg-slate-50/70">
                    <td className={TABLE_CELL}><div className="flex items-center gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><Icon name="building" size="lg" /></span><div><p className="font-extrabold">{formatBranchDisplayName(branch.name)}</p><p className="mt-0.5 text-[11px] font-bold text-muted">{branch.code}</p></div></div></td>
                    <td className={TABLE_CELL}><ActiveBadge active={branch.active} /></td>
                    <td className={TABLE_CELL}><p className="text-xs font-bold">{RegionLabel(branch.gold_karat_region, GOLD_REGIONS)}</p></td>
                    <td className={TABLE_CELL}><p className="text-xs font-bold">{RegionLabel(branch.gold_buyback_region, BUYBACK_REGIONS)}</p></td>
                    <td className={TABLE_CELL}><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" icon="edit" onClick={() => openEdit(branch)}>Ubah</Button><ButtonLink href={`/tv?branch=${encodeURIComponent(branch.code)}`} target="_blank" variant="ghost" size="sm" icon="desktop" aria-label={`Buka TV ${branch.name}`}>TV</ButtonLink><ButtonLink href={`/kiosk?branch=${encodeURIComponent(branch.code)}`} target="_blank" variant="ghost" size="sm" icon="qrcode" aria-label={`Buka Kiosk ${branch.name}`}>Kiosk</ButtonLink><ButtonLink href="/loket" target="_blank" variant="ghost" size="sm" icon="users" aria-label={`Buka Loket ${branch.name}`}>Loket</ButtonLink></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState icon="building" title={search ? "Cabang tidak ditemukan" : "Belum ada cabang"} description={search ? "Coba kata kunci lain." : "Tambahkan cabang baru; empat layanan standar akan dibuat otomatis."} action={search ? undefined : <Button icon="plus" onClick={openCreate}>Tambah cabang</Button>} />}
      </Card>
      {formOpen ? <BranchFormModal branch={editing} branches={resource.data?.items ?? []} onClose={() => setFormOpen(false)} onSaved={async (message) => { setFormOpen(false); setNotice({ tone: "success", message }); await resource.reload(true); }} /> : null}
    </div>
  );
}

function BranchFormModal({ branch, branches, onClose, onSaved }: { branch: Branch | null; branches: Branch[]; onClose: () => void; onSaved: (message: string) => Promise<void> }) {
  const [draft, setDraft] = useState<BranchInput>({
    code: branch?.code ?? "",
    name: branch?.name ?? "",
    gold_karat_region: branch?.gold_karat_region ?? "jawa",
    gold_buyback_region: branch?.gold_buyback_region ?? "jawa",
    active: branch?.active ?? true,
  });
  const [source, setSource] = useState<"rei" | "manual">(branch ? "manual" : "rei");
  const directory = useRemoteData<ReiBranchListResponse>(() => api.superadminReiBranches(), []);
  const [selectedCode, setSelectedCode] = useState("");
  const [branchSearch, setBranchSearch] = useState("");
  const [createAdmin, setCreateAdmin] = useState(false);
  const [admin, setAdmin] = useState<BranchAdminInput>({ name: "", email: "", password: "", active: true });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remoteItems = directory.data?.items ?? [];
  const filteredRemoteItems = remoteItems.filter((item) => `${item.name} ${item.code}`.toLowerCase().includes(branchSearch.trim().toLowerCase()));
  const selectedRemote = remoteItems.find((item) => item.code === selectedCode) ?? null;
  const remoteLocked = source === "rei" && Boolean(selectedRemote);
  const existingLinked = Boolean(selectedRemote?.linked);

  const selectRemote = (code: string) => {
    setSelectedCode(code);
    const remote = remoteItems.find((item) => item.code === code);
    if (!remote) return;
    const local = remote.local_branch_id ? branches.find((item) => String(item.id) === String(remote.local_branch_id)) ?? null : null;
    setDraft({
      code: local?.code ?? remote.code,
      name: local?.name ?? remote.name,
      gold_karat_region: local?.gold_karat_region ?? "jawa",
      gold_buyback_region: local?.gold_buyback_region ?? "jawa",
      active: local?.active ?? true,
    });
    if (remote.linked) setCreateAdmin(true);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!branch && source === "rei" && !selectedRemote) {
      setError("Pilih cabang dari direktori REI atau gunakan input manual.");
      return;
    }
    if (!branch && !/^[A-Z0-9][A-Z0-9_-]+$/.test(draft.code.trim().toUpperCase())) {
      setError("Kode cabang minimal 2 karakter, hanya huruf, angka, tanda hubung, atau garis bawah.");
      return;
    }
    if (!branch && selectedRemote?.linked && !createAdmin) {
      setError("Cabang sudah terdaftar. Aktifkan pembuatan akun admin untuk cabang ini.");
      return;
    }
    if (!branch && createAdmin && (!admin.name.trim() || !admin.email.trim() || admin.password.length < 10)) {
      setError("Lengkapi nama, email, dan kata sandi admin minimal 10 karakter.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const branchPayload = { ...draft, code: draft.code.trim().toUpperCase(), name: draft.name.trim() };
      if (branch) {
        await api.updateBranch(branch.id, { name: branchPayload.name, gold_karat_region: draft.gold_karat_region, gold_buyback_region: draft.gold_buyback_region, active: draft.active });
        await onSaved(`Cabang ${draft.name.trim()} berhasil diperbarui.`);
      } else if (createAdmin) {
        const result = await api.onboardBranchAdmin({
          branch: branchPayload,
          admin: { ...admin, name: admin.name.trim(), email: admin.email.trim().toLowerCase() },
        });
        await onSaved(
          result.branch_created
            ? `Cabang ${result.branch.name} dan akun admin ${result.user.name} berhasil dibuat.`
            : `Akun admin ${result.user.name} berhasil ditambahkan ke cabang ${result.branch.name}.`,
        );
      } else {
        await api.createBranch(branchPayload);
        await onSaved(`Cabang ${draft.name.trim()} berhasil dibuat bersama empat layanan standar.`);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  const submitLabel = branch ? "Simpan perubahan" : existingLinked ? "Simpan admin cabang" : createAdmin ? "Buat cabang & admin" : "Buat cabang";

  return (
    <Modal open onClose={onClose} title={branch ? "Ubah cabang" : "Tambah cabang & admin"} description="Pilih cabang REI, tetapkan wilayah harga yang berlaku, lalu buat akses admin cabang." size="lg" footer={<><Button variant="outline" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="branch-form" icon="check" loading={saving} disabled={existingLinked && !createAdmin}>{submitLabel}</Button></>}>
      <form id="branch-form" onSubmit={submit} className="space-y-5">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {!branch ? (
          <div className="space-y-3 rounded-2xl border border-line bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><p className="text-sm font-extrabold text-ink">Sumber cabang</p><p className="mt-0.5 text-xs text-muted">Kode cabang REI dicocokkan dengan data lokal.</p></div>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant={source === "rei" ? "primary" : "outline"} icon="cloud" onClick={() => setSource("rei")}>Direktori REI</Button>
                <Button type="button" size="sm" variant={source === "manual" ? "primary" : "outline"} icon="edit" onClick={() => { setSource("manual"); setSelectedCode(""); }}>Input manual</Button>
              </div>
            </div>
            {source === "rei" ? (
              directory.loading ? (
                <p className="flex items-center gap-2 py-3 text-sm font-bold text-muted" role="status"><Icon name="spinner" spin className="text-brand" />Memuat direktori cabang REI...</p>
              ) : directory.error ? (
                <div className="space-y-3">
                  <Alert tone="danger">{errorMessage(directory.error)}</Alert>
                  <Button type="button" size="sm" variant="outline" onClick={() => void directory.reload(true)}>Coba lagi</Button>
                </div>
              ) : (
                <div className="space-y-3">
                  <Input value={branchSearch} onChange={(e) => setBranchSearch(e.target.value)} placeholder="Cari cabang REI..." aria-label="Cari cabang REI" />
                  <Select value={selectedCode} onChange={(e) => selectRemote(e.target.value)} aria-label="Pilih cabang REI">
                    <option value="">Pilih cabang REI</option>
                    {filteredRemoteItems.map((item) => (
                      <option key={item.code} value={item.code}>{item.name} ({item.code}){item.linked ? " · Sudah terdaftar" : ""}</option>
                    ))}
                  </Select>
                </div>
              )
            ) : null}
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kode cabang" htmlFor="branch-code" required><Input id="branch-code" value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })} disabled={Boolean(branch) || remoteLocked} maxLength={24} required /></Field>
          <Field label="Nama cabang" htmlFor="branch-name" required><Input id="branch-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} disabled={remoteLocked} maxLength={120} required /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Wilayah harga karat" htmlFor="branch-karat"><Select id="branch-karat" value={draft.gold_karat_region} onChange={(e) => setDraft({ ...draft, gold_karat_region: e.target.value })} disabled={existingLinked}>{GOLD_REGIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select></Field>
          <Field label="Wilayah beli kembali" htmlFor="branch-buyback"><Select id="branch-buyback" value={draft.gold_buyback_region} onChange={(e) => setDraft({ ...draft, gold_buyback_region: e.target.value })} disabled={existingLinked}>{BUYBACK_REGIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select></Field>
        </div>
        <label className="flex items-start gap-3 rounded-xl border border-line bg-slate-50/70 p-4"><input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} disabled={existingLinked} className="mt-0.5 h-4 w-4 rounded border-line text-brand focus:ring-brand" /><span><span className="text-sm font-extrabold text-ink">Cabang aktif</span><span className="mt-0.5 block text-xs text-muted">Cabang nonaktif tidak muncul di halaman publik.</span></span></label>
        {!branch ? (
          <div className="space-y-4 rounded-2xl border border-line p-4">
            <label className="flex items-start gap-3">
              <input type="checkbox" checked={createAdmin} onChange={(e) => setCreateAdmin(e.target.checked)} disabled={existingLinked} className="mt-0.5 h-4 w-4 rounded border-line text-brand focus:ring-brand" />
              <span><span className="text-sm font-extrabold text-ink">Buat akun admin cabang sekaligus</span><span className="mt-0.5 block text-xs text-muted">Admin cabang dapat mengelola staf, loket, dan antrean cabang ini.</span></span>
            </label>
            {createAdmin ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Nama admin" htmlFor="branch-admin-name" required><Input id="branch-admin-name" value={admin.name} onChange={(e) => setAdmin({ ...admin, name: e.target.value })} required /></Field>
                <Field label="Email admin" htmlFor="branch-admin-email" required><Input id="branch-admin-email" type="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} required /></Field>
                <Field label="Kata sandi admin" htmlFor="branch-admin-password" required className="sm:col-span-2"><Input id="branch-admin-password" type="password" value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} minLength={10} required /></Field>
              </div>
            ) : null}
          </div>
        ) : null}
        {!branch ? <Alert tone="info">Cabang baru otomatis mendapat layanan standar dan data staf cabang (berstatus Nonaktif).</Alert> : null}
      </form>
    </Modal>
  );
}

function UsersSection({ currentUserId }: { currentUserId: Id | null }) {
  const [branchFilter, setBranchFilter] = useState("all");
  const branches = useRemoteData<BranchListResponse>(() => api.superadminBranches(), []);
  const users = useRemoteData<User[]>(() => api.superadminUsers(branchFilter === "all" ? undefined : { branch_id: branchFilter }), [branchFilter]);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [deleting, setDeleting] = useState<User | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [unblockingId, setUnblockingId] = useState<Id | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (user: User) => {
    setEditing(user);
    setFormOpen(true);
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteLoading(true);
    try {
      await api.deleteManagedUser(deleting.id);
      setNotice({ tone: "success", message: `Pengguna ${deleting.name} berhasil dihapus.` });
      setDeleting(null);
      await users.reload(true);
    } catch (deleteError) {
      setNotice({ tone: "danger", message: errorMessage(deleteError) });
    } finally {
      setDeleteLoading(false);
    }
  };
  const unblockLogin = async (user: User) => {
    setUnblockingId(user.id);
    try {
      await api.unblockManagedUserLogin(user.id);
      setNotice({ tone: "success", message: `Blokir login ${user.name} berhasil dibuka.` });
      await users.reload(true);
    } catch (unblockError) {
      setNotice({ tone: "danger", message: errorMessage(unblockError) });
    } finally {
      setUnblockingId(null);
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Akses pusat & cabang" title="Pengguna" description="Kelola akun SUPERADMIN, admin cabang, dan staf." actions={<><RefreshButton loading={users.refreshing} onClick={() => void users.reload(true)} /><Button icon="plus" onClick={openCreate}>Tambah pengguna</Button></>} />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      {users.error ? <ErrorState error={users.error} onRetry={() => void users.reload()} /> : null}
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="w-full sm:max-w-xs"><Field label="Filter cabang" htmlFor="user-branch-filter"><Select id="user-branch-filter" value={branchFilter} onChange={(event) => setBranchFilter(event.target.value)}><option value="all">Semua cabang & SUPERADMIN</option>{branches.data?.items.map((branch) => <option key={branch.id} value={String(branch.id)}>{formatBranchDisplayName(branch.name)}</option>)}</Select></Field></div>
          <p className="text-xs font-bold text-muted">{users.data?.length ?? 0} pengguna</p>
        </div>
        {users.loading ? <LoadingState label="Memuat pengguna..." /> : users.data?.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px]">
              <thead className="bg-slate-50"><tr><th className={TABLE_HEAD}>Pengguna</th><th className={TABLE_HEAD}>Peran</th><th className={TABLE_HEAD}>Cabang</th><th className={TABLE_HEAD}>Status</th><th className={TABLE_HEAD}>Aksi</th></tr></thead>
              <tbody className="divide-y divide-line">
                {users.data.map((user) => (
                  <tr key={user.id} className="hover:bg-slate-50/70">
                    <td className={TABLE_CELL}><div className="flex items-center gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-navy"><Icon name={user.role === "superadmin" ? "userShield" : "user"} size="lg" /></span><div><p className="font-extrabold">{user.name}</p><p className="mt-0.5 text-[11px] text-muted">{user.email}</p></div></div></td>
                    <td className={TABLE_CELL}><RoleBadge role={user.role} /></td>
                    <td className={TABLE_CELL}>{user.branch ? <><p className="text-xs font-bold">{formatBranchDisplayName(user.branch.name)}</p><p className="mt-0.5 text-[11px] text-muted">{user.branch.code}</p></> : <span className="text-xs font-semibold text-muted">Akses seluruh cabang</span>}</td>
                    <td className={TABLE_CELL}><div className="flex flex-col items-start gap-1"><ActiveBadge active={user.active} />{user.login_blocked ? <Badge tone="danger">Login diblokir</Badge> : null}{user.login_locked_until && Date.parse(user.login_locked_until) > Date.now() ? <Badge tone="warning">Jeda hingga {formatDateTime(user.login_locked_until)}</Badge> : null}</div></td>
                    <td className={TABLE_CELL}><div className="flex flex-wrap gap-2">{user.login_blocked ? <Button variant="secondary" size="sm" loading={unblockingId === user.id} onClick={() => void unblockLogin(user)}>Buka blokir</Button> : null}<Button variant="outline" size="sm" icon="edit" onClick={() => openEdit(user)}>Ubah</Button><Button variant="ghost" size="sm" icon="trash" onClick={() => setDeleting(user)} className="text-red-600 hover:bg-red-50">Hapus</Button></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState icon="users" title="Belum ada pengguna" description="Tambahkan admin untuk cabang atau SUPERADMIN baru." action={<Button icon="plus" onClick={openCreate}>Tambah pengguna</Button>} />}
      </Card>
      {formOpen ? <UserFormModal user={editing} branches={branches.data?.items ?? []} currentUserId={currentUserId} onClose={() => setFormOpen(false)} onSaved={async (message) => { setFormOpen(false); setNotice({ tone: "success", message }); await users.reload(true); }} /> : null}
      <ConfirmDialog open={Boolean(deleting)} onClose={() => setDeleting(null)} onConfirm={() => void confirmDelete()} title="Hapus pengguna" description={deleting ? `Akun ${deleting.name} akan dihapus. Akun sendiri dan admin aktif terakhir tidak dapat dihapus.` : ""} loading={deleteLoading} />
    </div>
  );
}

function UserFormModal({ user, branches, currentUserId, onClose, onSaved }: { user: User | null; branches: Branch[]; currentUserId: Id | null; onClose: () => void; onSaved: (message: string) => Promise<void> }) {
  const [draft, setDraft] = useState<ManagedUserInput>({
    name: user?.name ?? "",
    email: user?.email ?? "",
    password: "",
    role: (user?.role as ManagedUserInput["role"]) ?? "staff",
    branch_id: user?.branch_id ?? (branchFilterDefault(branches)),
    counter_id: user?.counter_id ?? null,
    active: user?.active ?? true,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const self = user ? String(user.id) === String(currentUserId) : false;

  const updateRole = (role: ManagedUserInput["role"]) => {
    setDraft((current) => ({ ...current, role, branch_id: role === "superadmin" ? null : current.branch_id, counter_id: null }));
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user && (!draft.password || draft.password.length < 10)) {
      setError("Kata sandi minimal 10 karakter.");
      return;
    }
    if (draft.password && draft.password.length < 10) {
      setError("Kata sandi minimal 10 karakter.");
      return;
    }
    if (draft.role !== "superadmin" && !draft.branch_id) {
      setError("Pilih cabang untuk admin atau staff.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (user) {
        await api.updateManagedUser(user.id, {
          name: draft.name.trim(),
          password: draft.password || undefined,
          role: draft.role,
          branch_id: draft.branch_id,
          counter_id: draft.role === "staff" && String(draft.branch_id) === String(user.branch_id) ? user.counter_id : null,
          active: draft.active,
        });
        await onSaved(`Akun ${draft.name.trim()} berhasil diperbarui.`);
      } else {
        await api.createManagedUser({ ...draft, name: draft.name.trim(), email: draft.email.trim().toLowerCase(), password: draft.password });
        await onSaved(`Akun ${draft.name.trim()} berhasil dibuat.`);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={user ? "Ubah pengguna" : "Tambah pengguna"} description="Atur peran dan cabang dengan cermat. Admin tidak dapat berpindah cabang sendiri." size="lg" footer={<><Button variant="outline" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="user-form" icon="check" loading={saving}>{user ? "Simpan perubahan" : "Buat pengguna"}</Button></>}>
      <form id="user-form" onSubmit={submit} className="space-y-5">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {self ? <Alert tone="info">Anda sedang mengubah akun sendiri. Sistem memastikan minimal satu SUPERADMIN aktif tetap tersedia.</Alert> : null}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Nama lengkap" htmlFor="managed-user-name" required><Input id="managed-user-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Nama pengguna" maxLength={120} required /></Field>
          <Field label="Email" htmlFor="managed-user-email" required><Input id="managed-user-email" type="email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} placeholder="nama@rajaemas.id" disabled={Boolean(user)} autoComplete="off" required /></Field>
        </div>
        <Field label={user ? "Kata sandi baru" : "Kata sandi"} htmlFor="managed-user-password" required={!user} hint={user ? "Kosongkan jika tidak ingin mengganti kata sandi." : "Minimal 10 karakter."}><Input id="managed-user-password" type="password" value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} placeholder={user ? "Biarkan kosong untuk mempertahankan" : "Minimal 10 karakter"} autoComplete="new-password" maxLength={200} required={!user} /></Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Peran" htmlFor="managed-user-role" required><Select id="managed-user-role" value={draft.role} onChange={(event) => updateRole(event.target.value as ManagedUserInput["role"])}><option value="superadmin">SUPERADMIN</option><option value="admin">Admin cabang</option><option value="staff">Staff</option></Select></Field>
          {draft.role !== "superadmin" ? <Field label="Cabang" htmlFor="managed-user-branch" required><Select id="managed-user-branch" value={draft.branch_id ? String(draft.branch_id) : ""} onChange={(event) => setDraft({ ...draft, branch_id: event.target.value || null, counter_id: null })} required><option value="">Pilih cabang</option>{branches.map((branch) => <option key={branch.id} value={String(branch.id)}>{formatBranchDisplayName(branch.name)} ({branch.code})</option>)}</Select></Field> : <div className="flex items-end"><Alert tone="warning" className="w-full">SUPERADMIN memiliki akses pusat dan tidak terikat cabang.</Alert></div>}
        </div>
        {draft.role === "staff" ? <Alert tone="info">Penugasan loket dapat diatur oleh admin cabang setelah akun staff dibuat.</Alert> : null}
        <label className="flex items-start gap-3 rounded-xl border border-line bg-slate-50/70 p-4"><input type="checkbox" checked={draft.active} onChange={(event) => setDraft({ ...draft, active: event.target.checked })} className="mt-0.5 h-4 w-4 rounded border-line text-brand focus:ring-brand" /><span><span className="text-sm font-extrabold text-ink">Akun aktif</span><span className="mt-0.5 block text-xs text-muted">Akun nonaktif tidak dapat masuk ke sistem.</span></span></label>
      </form>
    </Modal>
  );
}

function branchFilterDefault(branches: Branch[]): Id | null {
  return branches[0]?.id ?? null;
}

function SuperadminServicesSection() {
  const branchesResource = useRemoteData<BranchListResponse>(() => api.superadminBranches(), []);
  const branches = branchesResource.data?.items ?? [];
  const [branchId, setBranchId] = useState<string>("");
  const [editing, setEditing] = useState<Service | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Service | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    if (!branchId && branches.length) {
      setBranchId(String(branches[0].id));
    }
  }, [branchId, branches]);

  const servicesResource = useRemoteData<Service[]>(
    () => (branchId ? api.superadminBranchServices(branchId) : Promise.resolve([])),
    [branchId],
  );
  const services = servicesResource.data ?? [];

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteLoading(true);
    setNotice(null);
    try {
      await api.deleteSuperadminService(deleting.id);
      setNotice({ tone: "success", message: `Layanan ${deleting.code} · ${deleting.name} berhasil dihapus.` });
      setDeleting(null);
      await servicesResource.reload(true);
    } catch (failure) {
      setNotice({ tone: "danger", message: errorMessage(failure) });
      setDeleting(null);
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <div>
      <PageHeader
        eyebrow="Manajemen layanan"
        title="Layanan Cabang"
        description="Tambah, ubah, aktif/nonaktifkan, dan hapus layanan antrean untuk setiap cabang."
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Pilih cabang layanan" value={branchId} onChange={(e) => setBranchId(e.target.value)} className="w-56">
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
            </Select>
            <RefreshButton loading={servicesResource.refreshing} onClick={() => void servicesResource.reload(true)} />
            <Button type="button" icon="plus" disabled={!branchId} onClick={() => setCreating(true)}>Tambah layanan</Button>
          </div>
        )}
      />
      {notice ? <NoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}
      <Card className="overflow-hidden">
        {branchesResource.loading || servicesResource.loading ? (
          <LoadingState label="Memuat daftar layanan..." />
        ) : servicesResource.error ? (
          <div className="p-6">
            <ErrorState error={servicesResource.error} onRetry={() => void servicesResource.reload()} />
          </div>
        ) : services.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse">
              <caption className="sr-only">Daftar layanan cabang</caption>
              <thead className="bg-slate-50">
                <tr>
                  {["Kode", "Nama layanan", "Estimasi", "Urutan", "Status", "Aksi"].map((label) => (
                    <th key={label} scope="col" className="px-4 py-3 text-left text-[10px] font-black uppercase tracking-wider text-muted">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {services.map((service) => (
                  <tr key={service.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3.5 text-sm font-black text-brand">{service.code}</td>
                    <td className="px-4 py-3.5 text-sm font-bold text-ink">{service.name}</td>
                    <td className="px-4 py-3.5 text-sm font-semibold text-muted">{service.avg_duration_minutes} menit</td>
                    <td className="px-4 py-3.5 text-sm font-semibold text-muted">{service.sort_order}</td>
                    <td className="px-4 py-3.5"><ActiveBadge active={service.active} /></td>
                    <td className="px-4 py-3.5">
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="outline" size="sm" icon="edit" onClick={() => setEditing(service)}>Edit</Button>
                        <Button type="button" variant="danger" size="sm" icon="trash" onClick={() => setDeleting(service)}>Hapus</Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon="route"
            title="Belum ada layanan"
            description="Tambahkan layanan pertama untuk cabang ini."
            action={<Button type="button" icon="plus" disabled={!branchId} onClick={() => setCreating(true)}>Tambah layanan</Button>}
          />
        )}
      </Card>
      {creating && branchId ? (
        <SuperadminServiceModal
          branchId={branchId}
          branches={branches}
          service={null}
          onClose={() => setCreating(false)}
          onSaved={(message) => {
            setCreating(false);
            setNotice({ tone: "success", message });
            void servicesResource.reload(true);
          }}
        />
      ) : null}
      {editing && branchId ? (
        <SuperadminServiceModal
          branchId={branchId}
          branches={branches}
          service={editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            setNotice({ tone: "success", message });
            void servicesResource.reload(true);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => { if (!deleteLoading) setDeleting(null); }}
        onConfirm={() => void handleDelete()}
        title="Hapus layanan?"
        description={`Layanan ${deleting ? `${deleting.code} · ${deleting.name}` : ""} akan dihapus permanen jika belum memiliki tiket atau loket terkait.`}
        confirmLabel="Ya, hapus"
        loading={deleteLoading}
      />
    </div>
  );
}

function SuperadminServiceModal({
  branchId,
  branches,
  service,
  onClose,
  onSaved,
}: {
  branchId: Id;
  branches: Branch[];
  service: Service | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [code, setCode] = useState(service?.code ?? "");
  const [name, setName] = useState(service?.name ?? "");
  const [avgDuration, setAvgDuration] = useState(String(service?.avg_duration_minutes ?? 10));
  const [sortOrder, setSortOrder] = useState(String(service?.sort_order ?? 1));
  const [active, setActive] = useState(service?.active ?? true);
  const [applyAll, setApplyAll] = useState(false);
  const [selectedBranchIds, setSelectedBranchIds] = useState<string[]>([String(branchId)]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleBranch = (id: string) => {
    setSelectedBranchIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    const duration = Number(avgDuration);
    const order = Number(sortOrder);
    if (!/^[A-Z0-9]{1,8}$/.test(cleanCode)) {
      setError("Kode layanan harus 1-8 huruf/angka tanpa spasi.");
      return;
    }
    if (cleanName.length < 2) {
      setError("Nama layanan minimal 2 karakter.");
      return;
    }
    if (!Number.isFinite(duration) || duration < 1 || duration > 240) {
      setError("Estimasi durasi harus 1-240 menit.");
      return;
    }
    if (!service && !applyAll && selectedBranchIds.length === 0) {
      setError("Pilih minimal satu cabang atau pilih Semua cabang.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (service) {
        await api.updateSuperadminService(service.id, {
          code: cleanCode,
          name: cleanName,
          avg_duration_minutes: Math.round(duration),
          sort_order: Number.isFinite(order) ? Math.round(order) : 0,
          active,
        });
        onSaved(`Layanan ${cleanCode} · ${cleanName} berhasil diperbarui.`);
      } else {
        const result = await api.createSuperadminServiceBatch({
          code: cleanCode,
          name: cleanName,
          avg_duration_minutes: Math.round(duration),
          sort_order: Number.isFinite(order) ? Math.round(order) : 0,
          active,
          apply_all: applyAll,
          branch_ids: applyAll ? [] : selectedBranchIds,
        });
        const skippedNote = result.skipped_branches.length
          ? ` (dilewati di ${result.skipped_branches.join(", ")} karena kode sudah ada)`
          : "";
        onSaved(`Layanan ${cleanCode} · ${cleanName} ditambahkan ke ${result.created.length} cabang${skippedNote}.`);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={service ? "Edit layanan" : "Tambah layanan"}
      description="Atur kode, nama, estimasi durasi, dan cabang tujuan layanan."
      footer={(
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Batal</Button>
          <Button type="submit" form="superadmin-service-form" loading={saving}>{service ? "Simpan perubahan" : "Tambah layanan"}</Button>
        </>
      )}
    >
      <form id="superadmin-service-form" onSubmit={submit} className="space-y-4">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {!service ? (
          <div className="space-y-2 rounded-xl border border-brand/15 bg-brand-soft/40 p-3.5">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-brand">Katalog standar pusat</p>
            <div className="flex flex-wrap gap-1.5">
              {[
                { code: "A", name: "JUAL", order: "1", duration: "10" },
                { code: "B", name: "CEK BARANG", order: "2", duration: "8" },
                { code: "C", name: "BELI", order: "3", duration: "12" },
                { code: "D", name: "TANYA HARGA", order: "4", duration: "6" },
              ].map((preset) => (
                <button
                  key={preset.code}
                  type="button"
                  onClick={() => {
                    setCode(preset.code);
                    setName(preset.name);
                    setSortOrder(preset.order);
                    setAvgDuration(preset.duration);
                  }}
                  className="rounded-lg border border-brand/20 bg-white px-2.5 py-1 text-xs font-extrabold text-brand hover:bg-brand-soft"
                >
                  {preset.code} · {preset.name}
                </button>
              ))}
            </div>
            <p className="text-[11px] font-semibold text-muted">Gunakan kode & nama yang seragam antar cabang agar laporan analitik pusat tetap konsisten.</p>
          </div>
        ) : null}
        {!service ? (
          <div className="space-y-2.5 rounded-xl border border-line bg-slate-50/70 p-4">
            <p className="text-xs font-extrabold uppercase tracking-wider text-muted">Berlaku untuk cabang</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setApplyAll(true)}
                className={cx(
                  "rounded-xl border px-3 py-2 text-xs font-extrabold transition",
                  applyAll ? "border-brand bg-brand text-white" : "border-line bg-white text-ink hover:bg-slate-50",
                )}
              >
                Semua cabang (All)
              </button>
              <button
                type="button"
                onClick={() => setApplyAll(false)}
                className={cx(
                  "rounded-xl border px-3 py-2 text-xs font-extrabold transition",
                  !applyAll ? "border-brand bg-brand text-white" : "border-line bg-white text-ink hover:bg-slate-50",
                )}
              >
                Pilih beberapa cabang
              </button>
            </div>
            {!applyAll ? (
              <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto rounded-xl border border-line bg-white p-2.5">
                {branches.map((branch) => {
                  const id = String(branch.id);
                  const checked = selectedBranchIds.includes(id);
                  return (
                    <label key={id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBranch(id)}
                        className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                      />
                      <span className="font-bold text-ink">{formatBranchDisplayName(branch.name)}</span>
                      <span className="ml-auto text-xs font-bold text-muted">{branch.code}</span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs font-semibold text-muted">Layanan akan ditambahkan ke seluruh cabang ({branches.length} cabang).</p>
            )}
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kode layanan" htmlFor="sa-service-code" required hint="Maksimal 8 huruf/angka, contoh: A, E, VIP.">
            <Input id="sa-service-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} required />
          </Field>
          <Field label="Urutan tampil" htmlFor="sa-service-order" required>
            <Input id="sa-service-order" type="number" min={0} max={999} value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} required />
          </Field>
        </div>
        <Field label="Nama layanan" htmlFor="sa-service-name" required>
          <Input id="sa-service-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Contoh: JUAL, BELI, KONSULTASI" required />
        </Field>
        <Field label="Estimasi durasi (menit)" htmlFor="sa-service-duration" required>
          <Input id="sa-service-duration" type="number" min={1} max={240} value={avgDuration} onChange={(e) => setAvgDuration(e.target.value)} required />
        </Field>
        <label className="flex items-start gap-3 rounded-xl border border-line bg-slate-50/70 p-4">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-line text-brand focus:ring-brand" />
          <span>
            <span className="text-sm font-extrabold text-ink">Layanan aktif</span>
            <span className="mt-0.5 block text-xs text-muted">Layanan nonaktif tidak ditampilkan di kiosk maupun antrean baru.</span>
          </span>
        </label>
      </form>
    </Modal>
  );
}

function CustomerApiSection() {
  const [config, setConfig] = useState<CustomerApiConfig | null>(null);
  const [customers, setCustomers] = useState<CustomerListResponse | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<unknown>(null);

  const [enabled, setEnabled] = useState(false);
  const [label, setLabel] = useState("Integrasi Eksternal");
  const [notes, setNotes] = useState("");
  const [rateLimitRpm, setRateLimitRpm] = useState("60");
  const [dailyQuota, setDailyQuota] = useState("5000");
  const [maxLimitRows, setMaxLimitRows] = useState("100");
  const [maxResponseKb, setMaxResponseKb] = useState("512");
  const [allowedIps, setAllowedIps] = useState("");
  const [manualKey, setManualKey] = useState("");
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  const [dataTab, setDataTab] = useState<"customers" | "staff">("customers");
  const [branchId, setBranchId] = useState("");
  const [search, setSearch] = useState("");
  const [outcome, setOutcome] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedCustomerKeys, setSelectedCustomerKeys] = useState<string[]>([]);
  const [deleteCustomerConfirm, setDeleteCustomerConfirm] = useState<
    | { mode: "single"; item: CustomerListResponse["items"][number] }
    | { mode: "selected"; keys: string[] }
    | { mode: "all" }
    | null
  >(null);
  const [deletingCustomers, setDeletingCustomers] = useState(false);

  const [staffList, setStaffList] = useState<StaffDirectoryListResponse | null>(null);
  const [loadingStaff, setLoadingStaff] = useState(false);
  const [staffBranchFilter, setStaffBranchFilter] = useState("");
  const [staffSearch, setStaffSearch] = useState("");
  const [staffOffset, setStaffOffset] = useState(0);
  const [syncBranchId, setSyncBranchId] = useState("");
  const [syncingStaff, setSyncingStaff] = useState(false);
  const [syncingDirectory, setSyncingDirectory] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cfg, branchList, cust] = await Promise.all([
        api.superadminCustomerApiConfig(),
        api.superadminBranches(),
        api.superadminCustomers({ limit: LIST_PAGE_SIZE, offset: 0 }),
      ]);
      setConfig(cfg);
      setEnabled(cfg.enabled);
      setLabel(cfg.api_key_label);
      setNotes(cfg.notes);
      setRateLimitRpm(String(cfg.rate_limit_per_minute ?? 60));
      setDailyQuota(String(cfg.daily_quota ?? 5000));
      setMaxLimitRows(String(cfg.max_limit_per_request ?? 100));
      setMaxResponseKb(String(cfg.max_response_kb ?? 512));
      setAllowedIps(cfg.allowed_ips ?? "");
      setBranches(branchList.items);
      if (branchList.items.length && !syncBranchId) setSyncBranchId(String(branchList.items[0].id));
      setCustomers(cust);
    } catch (loadError) {
      setError(loadError);
    } finally {
      setLoading(false);
    }
  }, [syncBranchId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadCustomers = useCallback(async (nextOffset = offset) => {
    setLoadingCustomers(true);
    try {
      const cust = await api.superadminCustomers({
        branch_id: branchId || undefined,
        search: search.trim() || undefined,
        transaction_outcome: outcome || undefined,
        limit: LIST_PAGE_SIZE,
        offset: nextOffset,
      });
      setCustomers(cust);
    } catch (loadError) {
      setNotice({ tone: "danger", message: errorMessage(loadError) });
    } finally {
      setLoadingCustomers(false);
    }
  }, [branchId, outcome, offset, search]);

  useEffect(() => {
    setSelectedCustomerKeys([]);
  }, [customers]);

  const customerRowKey = (item: CustomerListResponse["items"][number]) =>
    `${item.branch_id}::${item.phone ?? ""}::${item.customer_name ?? ""}`;

  const customerItems = customers?.items ?? [];
  const selectedCustomerSet = new Set(selectedCustomerKeys);
  const allCustomersSelected =
    customerItems.length > 0 && customerItems.every((item) => selectedCustomerSet.has(customerRowKey(item)));

  const toggleSelectAllCustomers = () => {
    if (allCustomersSelected) {
      setSelectedCustomerKeys([]);
    } else {
      setSelectedCustomerKeys(customerItems.map(customerRowKey));
    }
  };

  const toggleSelectCustomer = (key: string) => {
    setSelectedCustomerKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const executeDeleteCustomers = async () => {
    if (!deleteCustomerConfirm) return;
    setDeletingCustomers(true);
    setNotice(null);
    try {
      let res: { deleted_count: number };
      if (deleteCustomerConfirm.mode === "single") {
        const item = deleteCustomerConfirm.item;
        res = await api.superadminBulkDeleteCustomers({
          customers: [{ branch_id: item.branch_id, phone: item.phone, customer_name: item.customer_name }],
        });
      } else if (deleteCustomerConfirm.mode === "selected") {
        const chosen = customerItems.filter((item) => deleteCustomerConfirm.keys.includes(customerRowKey(item)));
        res = await api.superadminBulkDeleteCustomers({
          customers: chosen.map((item) => ({
            branch_id: item.branch_id,
            phone: item.phone,
            customer_name: item.customer_name,
          })),
        });
      } else {
        res = await api.superadminBulkDeleteCustomers({
          delete_all: true,
          branch_id: branchId || undefined,
          search: search.trim() || undefined,
          transaction_outcome: outcome || undefined,
        });
      }
      setDeleteCustomerConfirm(null);
      setSelectedCustomerKeys([]);
      setNotice({ tone: "success", message: `${res.deleted_count} riwayat data customer berhasil dihapus.` });
      await loadCustomers(0);
      setOffset(0);
    } catch (delError) {
      setNotice({ tone: "danger", message: errorMessage(delError) });
      setDeleteCustomerConfirm(null);
    } finally {
      setDeletingCustomers(false);
    }
  };

  const loadStaffDirectory = useCallback(async (nextOffset = staffOffset) => {
    setLoadingStaff(true);
    try {
      const res = await api.superadminStaffDirectory({
        branch: staffBranchFilter.trim() || undefined,
        search: staffSearch.trim() || undefined,
        limit: LIST_PAGE_SIZE,
        offset: nextOffset,
      });
      setStaffList(res);
    } catch (loadError) {
      setNotice({ tone: "danger", message: errorMessage(loadError) });
    } finally {
      setLoadingStaff(false);
    }
  }, [staffBranchFilter, staffOffset, staffSearch]);

  useEffect(() => {
    if (dataTab === "staff" && staffList === null && !loadingStaff) {
      void loadStaffDirectory(0);
    }
  }, [dataTab, loadStaffDirectory, loadingStaff, staffList]);

  const syncBranchStaffNow = async () => {
    if (!syncBranchId) return;
    setSyncingStaff(true);
    setNotice(null);
    try {
      const res = await api.superadminSyncBranchStaff(syncBranchId);
      const matchedText = res.matched_branch_labels.length ? ` (${res.matched_branch_labels.join(", ")})` : "";
      setNotice({
        tone: "success",
        message: `Sinkronisasi ${res.branch_name}${matchedText}: ${res.created_count} staf baru ditambahkan berstatus Nonaktif (${res.skipped_count} sudah ada). Password default: ${res.default_password}`,
      });
    } catch (syncError) {
      setNotice({ tone: "danger", message: errorMessage(syncError) });
    } finally {
      setSyncingStaff(false);
    }
  };

  const syncDirectoryNow = async () => {
    setSyncingDirectory(true);
    setNotice(null);
    try {
      const res = await api.superadminSyncStaffDirectory();
      setNotice({
        tone: "success",
        message: `Sinkronisasi Data Staff ke PostgreSQL selesai: ${res.total} total (${res.created} baru, ${res.updated} diperbarui, ${res.deleted} dihapus).`,
      });
      await loadStaffDirectory(staffOffset);
    } catch (syncError) {
      setNotice({ tone: "danger", message: errorMessage(syncError) });
    } finally {
      setSyncingDirectory(false);
    }
  };

  const copyText = async (value: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedText(tag);
      window.setTimeout(() => setCopiedText((prev) => (prev === tag ? null : prev)), 2000);
    } catch {
      setNotice({ tone: "danger", message: "Gagal menyalin ke clipboard." });
    }
  };

  const saveConfig = async (opts: { generateNewKey?: boolean; clearKey?: boolean } = {}) => {
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.superadminUpdateCustomerApiConfig({
        enabled: opts.clearKey ? false : enabled,
        api_key_label: label.trim() || "Integrasi Eksternal",
        notes: notes.trim(),
        rate_limit_per_minute: Math.max(1, Math.min(10000, Number(rateLimitRpm) || 60)),
        daily_quota: Math.max(0, Math.min(1000000, Number(dailyQuota) || 0)),
        max_limit_per_request: Math.max(1, Math.min(500, Number(maxLimitRows) || 100)),
        max_response_kb: Math.max(32, Math.min(10240, Number(maxResponseKb) || 512)),
        allowed_ips: allowedIps.trim(),
        api_key: !opts.generateNewKey && !opts.clearKey && manualKey.trim() ? manualKey.trim() : undefined,
        generate_new_key: Boolean(opts.generateNewKey),
        clear_key: Boolean(opts.clearKey),
      });
      setConfig(updated);
      setEnabled(updated.enabled);
      setLabel(updated.api_key_label);
      setNotes(updated.notes);
      setRateLimitRpm(String(updated.rate_limit_per_minute));
      setDailyQuota(String(updated.daily_quota));
      setMaxLimitRows(String(updated.max_limit_per_request));
      setMaxResponseKb(String(updated.max_response_kb));
      setAllowedIps(updated.allowed_ips);
      setManualKey("");
      setRevealedKey(updated.plain_api_key ?? null);
      setNotice({
        tone: "success",
        message: opts.generateNewKey
          ? "API Key baru berhasil dibuat dan disimpan. Segera salin key di bawah."
          : opts.clearKey
            ? "API Key dihapus dan akses eksternal dinonaktifkan."
            : "Pengaturan API Data Customer berhasil disimpan.",
      });
    } catch (saveError) {
      setNotice({ tone: "danger", message: errorMessage(saveError) });
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    const items = customers?.items ?? [];
    if (!items.length) return;
    const headers = ["Cabang", "Kode Cabang", "Nama Customer", "No WA/HP", "Total Kunjungan", "Selesai", "Bertransaksi", "Tidak Transaksi", "Kunjungan Terakhir", "Tiket Terakhir", "Layanan Terakhir", "Hasil XRF", "Rating"];
    const escape = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = items.map((c) => [
      c.branch_name,
      c.branch_code,
      c.customer_name ?? "",
      c.phone ?? "",
      c.total_visits,
      c.completed_visits,
      c.transacted_count,
      c.no_transaction_count,
      c.last_visit_at,
      c.last_ticket_code ?? "",
      c.last_service_name ?? "",
      c.last_xrf_result ?? "",
      c.last_rating ?? "",
    ].map(escape).join(","));
    const csv = [headers.map(escape).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `data-customer-rei-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return <LoadingState label="Memuat pengaturan API & data customer..." />;
  if (error) return <ErrorState error={error} onRetry={() => void loadAll()} />;

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const fullEndpoint = `${origin}${config?.endpoint_path ?? "/api/external/customers"}`;
  const fullStaffEndpoint = `${origin}${config?.staff_endpoint_path ?? "/api/external/staff"}`;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Khusus Superadmin"
        title="API"
        description="Simpan dan kelola API Key khusus Superadmin untuk akses integrasi data lintas cabang."
        actions={
          <div className="flex flex-wrap gap-2">
            <Badge tone="gold"><Icon name="lock" />Akses Superadmin</Badge>
            <Badge tone={config?.enabled ? "success" : "neutral"}>{config?.enabled ? "API Aktif" : "API Nonaktif"}</Badge>
          </div>
        }
      />

      {notice ? <Alert tone={notice.tone}>{notice.message}</Alert> : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="p-6 lg:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-black text-ink">Simpan &amp; Kelola API Key</h2>
              <p className="mt-1 text-xs text-muted">Key dienkripsi di database dan hanya dapat dilihat atau diubah oleh akun Superadmin.</p>
            </div>
            {config?.has_api_key ? <Badge tone="info">{config.api_key_masked}</Badge> : <Badge tone="neutral">Belum ada key</Badge>}
          </div>

          <form
            className="mt-5 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void saveConfig();
            }}
          >
            <label className="flex items-start gap-3 rounded-xl border border-line bg-slate-50/70 p-4">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-line text-brand focus:ring-brand"
              />
              <span>
                <span className="text-sm font-extrabold text-ink">Aktifkan API Eksternal</span>
                <span className="mt-0.5 block text-xs text-muted">Jika nonaktif, seluruh request ke endpoint eksternal otomatis ditolak meskipun membawa key lama.</span>
              </span>
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Label integrasi" htmlFor="sa-api-label">
                <Input id="sa-api-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="Contoh: CRM / ERP Pusat" />
              </Field>
              <Field label="API Key baru (opsional)" htmlFor="sa-api-key" hint="Minimal 16 karakter jika isi manual, atau klik Generate Key Baru.">
                <Input id="sa-api-key" type="password" value={manualKey} onChange={(e) => setManualKey(e.target.value)} maxLength={200} placeholder="Kosongkan jika tetap pakai key saat ini" />
              </Field>
            </div>

            <Field label="Catatan sistem / penggunaan" htmlFor="sa-api-notes">
              <Input id="sa-api-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Misal: Dipakai untuk sinkronisasi CRM harian" />
            </Field>

            <div className="rounded-2xl border border-line bg-slate-50/70 p-4 space-y-4">
              <div>
                <p className="text-xs font-black uppercase tracking-wider text-ink">Pembatasan API &amp; Bandwidth</p>
                <p className="mt-0.5 text-xs text-muted">Batasi kecepatan request, kuota harian, ukuran payload/bandwidth, dan IP yang diizinkan agar server tetap ringan.</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Rate limit (req/menit)" htmlFor="sa-api-rpm">
                  <Input id="sa-api-rpm" type="number" min={1} max={10000} value={rateLimitRpm} onChange={(e) => setRateLimitRpm(e.target.value)} />
                </Field>
                <Field label="Kuota harian (req/hari)" htmlFor="sa-api-quota" hint="Isi 0 jika tanpa batas harian.">
                  <Input id="sa-api-quota" type="number" min={0} max={1000000} value={dailyQuota} onChange={(e) => setDailyQuota(e.target.value)} />
                </Field>
                <Field label="Maks baris per request" htmlFor="sa-api-max-rows" hint="Maksimal 500 baris.">
                  <Input id="sa-api-max-rows" type="number" min={1} max={500} value={maxLimitRows} onChange={(e) => setMaxLimitRows(e.target.value)} />
                </Field>
                <Field label="Batas bandwidth / response (KB)" htmlFor="sa-api-max-kb" hint="32 KB – 10240 KB per request.">
                  <Input id="sa-api-max-kb" type="number" min={32} max={10240} value={maxResponseKb} onChange={(e) => setMaxResponseKb(e.target.value)} />
                </Field>
              </div>
              <Field label="Whitelist IP (opsional)" htmlFor="sa-api-ips" hint="Pisahkan dengan koma, contoh: 103.10.20.30, 127.0.0.1. Kosongkan untuk izinkan semua IP dengan key valid.">
                <Input id="sa-api-ips" value={allowedIps} onChange={(e) => setAllowedIps(e.target.value)} maxLength={500} placeholder="Semua IP (kosong)" />
              </Field>
            </div>

            {revealedKey ? (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                <p className="text-xs font-extrabold uppercase tracking-wider text-emerald-900">API Key Baru (Simpan sekarang, hanya tampil 1x)</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="flex-1 break-all rounded-xl bg-white px-3 py-2 font-mono text-xs font-bold text-ink">{revealedKey}</code>
                  <Button type="button" size="sm" variant="outline" onClick={() => void copyText(revealedKey, "key")}>
                    {copiedText === "key" ? "Tersalin" : "Salin Key"}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2 pt-2">
              <Button type="submit" loading={saving}>Simpan Pengaturan API</Button>
              <Button type="button" variant="gold" loading={saving} onClick={() => void saveConfig({ generateNewKey: true })}>
                Generate Key Baru
              </Button>
              {config?.has_api_key ? (
                <Button type="button" variant="danger" loading={saving} onClick={() => void saveConfig({ clearKey: true })}>
                  Hapus Key
                </Button>
              ) : null}
            </div>
          </form>
        </Card>

        <Card className="p-6 lg:col-span-5">
          <h2 className="text-base font-black text-ink">Endpoint &amp; Dokumentasi Singkat</h2>
          <p className="mt-1 text-xs text-muted">Gunakan endpoint berikut dari aplikasi eksternal dengan header <code className="font-mono font-bold">X-API-Key</code>.</p>

          <div className="mt-4 space-y-3 text-xs">
            <div className="rounded-xl border border-line bg-slate-50 p-3">
              <p className="font-extrabold uppercase tracking-wider text-muted">Endpoint GET Customer</p>
              <div className="mt-1.5 flex items-center gap-2">
                <code className="flex-1 break-all font-mono font-bold text-brand">{fullEndpoint}</code>
                <Button type="button" size="sm" variant="ghost" onClick={() => void copyText(fullEndpoint, "url")}>
                  {copiedText === "url" ? "Tersalin" : "Salin"}
                </Button>
              </div>
            </div>

            <div className="rounded-xl border border-line bg-slate-50 p-3">
              <p className="font-extrabold uppercase tracking-wider text-muted">Endpoint GET Staff</p>
              <div className="mt-1.5 flex items-center gap-2">
                <code className="flex-1 break-all font-mono font-bold text-brand">{fullStaffEndpoint}</code>
                <Button type="button" size="sm" variant="ghost" onClick={() => void copyText(fullStaffEndpoint, "staff-url")}>
                  {copiedText === "staff-url" ? "Tersalin" : "Salin"}
                </Button>
              </div>
            </div>

            <div className="rounded-xl border border-line bg-slate-50 p-3">
              <p className="font-extrabold uppercase tracking-wider text-muted">Parameter Opsional</p>
              <p className="mt-1 font-mono text-[11px] text-ink">?branch_id=&amp;search=&amp;date_from=YYYY-MM-DD&amp;date_to=YYYY-MM-DD&amp;transaction_outcome=transacted|no_transaction&amp;limit=50&amp;offset=0</p>
            </div>

            <div className="rounded-xl border border-line bg-navy p-3 text-slate-100">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-gold">Contoh cURL</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-white hover:bg-white/10"
                  onClick={() => void copyText(`curl -H "X-API-Key: ${revealedKey ?? "<API_KEY_ANDA>"}" "${fullEndpoint}?limit=50"`, "curl")}
                >
                  {copiedText === "curl" ? "Tersalin" : "Salin"}
                </Button>
              </div>
              <pre className="mt-2 overflow-x-auto font-mono text-[11px] leading-relaxed text-slate-200">{`curl -H "X-API-Key: ${revealedKey ?? "<API_KEY_ANDA>"}" \\\n  "${fullEndpoint}?limit=50"`}</pre>
            </div>

            <dl className="divide-y divide-line pt-1">
              <Detail label="Request hari ini" value={`${config?.daily_requests_used ?? 0} / ${(config?.daily_quota ?? 0) > 0 ? config?.daily_quota : "Tanpa batas"}`} />
              <Detail label="Bandwidth hari ini" value={`${((config?.daily_bytes_used ?? 0) / 1024).toFixed(1)} KB`} />
              <Detail label="Batas saat ini" value={`${config?.rate_limit_per_minute ?? 60} req/mnt · ${config?.max_response_kb ?? 512} KB/req`} />
              <Detail label="Terakhir diperbarui" value={config?.updated_at ? formatDateTime(config.updated_at) : "Belum pernah"} />
              <Detail label="Terakhir dipakai API" value={config?.last_used_at ? formatDateTime(config.last_used_at) : "Belum pernah"} />
            </dl>
          </div>
        </Card>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={dataTab === "customers" ? "primary" : "outline"} size="sm" onClick={() => setDataTab("customers")}>
          Data Customer
        </Button>
        <Button type="button" variant={dataTab === "staff" ? "primary" : "outline"} size="sm" onClick={() => setDataTab("staff")}>
          Data Staff
        </Button>
      </div>

      {dataTab === "customers" ? (
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-4 border-b border-line p-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-base font-black text-ink">Data Customer Lintas Cabang</h2>
            <p className="mt-1 text-xs text-muted">Data teragregasi per pelanggan dari seluruh cabang (hanya dapat diakses Superadmin).</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="danger"
              size="sm"
              icon="trash"
              disabled={selectedCustomerKeys.length === 0 || deletingCustomers}
              onClick={() => setDeleteCustomerConfirm({ mode: "selected", keys: selectedCustomerKeys })}
            >
              Hapus terpilih ({selectedCustomerKeys.length})
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              icon="trash"
              disabled={!customers?.total || deletingCustomers}
              className="border-red-200 text-red-700 hover:bg-red-50"
              onClick={() => setDeleteCustomerConfirm({ mode: "all" })}
            >
              Hapus semua ({customers?.total ?? 0})
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={exportCsv} disabled={!customers?.items.length}>
              Export CSV
            </Button>
            <Button type="button" variant="outline" size="sm" icon="refresh" loading={loadingCustomers} onClick={() => void loadCustomers(offset)}>
              Segarkan
            </Button>
          </div>
        </div>

        <div className="grid gap-3 border-b border-line bg-slate-50/70 p-4 sm:grid-cols-4">
          <Select
            aria-label="Filter cabang customer"
            value={branchId}
            onChange={(e) => {
              setBranchId(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">Semua cabang</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
          <Select
            aria-label="Filter hasil transaksi"
            value={outcome}
            onChange={(e) => {
              setOutcome(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">Semua hasil transaksi</option>
            <option value="transacted">Bertransaksi</option>
            <option value="no_transaction">Tidak bertransaksi</option>
          </Select>
          <Input
            aria-label="Cari nama atau no WA"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama atau no HP/WA..."
          />
          <Button
            type="button"
            onClick={() => {
              setOffset(0);
              void loadCustomers(0);
            }}
            loading={loadingCustomers}
          >
            Terapkan Filter
          </Button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse">
            <thead>
              <tr className="border-b border-line bg-slate-50/70">
                <th className="w-10 px-4 py-3 text-left">
                  <input
                    type="checkbox"
                    aria-label="Pilih semua customer di halaman ini"
                    checked={allCustomersSelected}
                    onChange={toggleSelectAllCustomers}
                    className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                  />
                </th>
                <th className={TABLE_HEAD}>Customer</th>
                <th className={TABLE_HEAD}>Cabang</th>
                <th className={TABLE_HEAD}>Kunjungan</th>
                <th className={TABLE_HEAD}>Transaksi</th>
                <th className={TABLE_HEAD}>Terakhir</th>
                <th className={TABLE_HEAD}>Hasil / Rating</th>
                <th className={`${TABLE_HEAD} text-right`}>Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {customers?.items.length ? customers.items.map((item) => {
                const rowKey = customerRowKey(item);
                const checked = selectedCustomerSet.has(rowKey);
                return (
                <tr key={rowKey} className={cx("hover:bg-slate-50/60", checked && "bg-red-50/40")}>
                  <td className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label={`Pilih customer ${item.customer_name || item.phone || "tanpa nama"}`}
                      checked={checked}
                      onChange={() => toggleSelectCustomer(rowKey)}
                      className="h-4 w-4 rounded border-line text-brand focus:ring-brand"
                    />
                  </td>
                  <td className={TABLE_CELL}>
                    <p className="font-extrabold text-ink">{item.customer_name || "Tanpa nama"}</p>
                    <p className="font-mono text-xs text-muted">{item.phone || "-"}</p>
                  </td>
                  <td className={TABLE_CELL}>
                    <p className="font-bold text-ink">{formatBranchDisplayName(item.branch_name)}</p>
                    <p className="text-xs text-muted">{item.branch_code}</p>
                  </td>
                  <td className={TABLE_CELL}>
                    <p className="font-extrabold text-ink">{item.total_visits}x</p>
                    <p className="text-xs text-muted">{item.completed_visits} selesai</p>
                  </td>
                  <td className={TABLE_CELL}>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge tone="success">{item.transacted_count} transaksi</Badge>
                      {item.no_transaction_count > 0 ? <Badge tone="neutral">{item.no_transaction_count} batal/tidak</Badge> : null}
                    </div>
                  </td>
                  <td className={TABLE_CELL}>
                    <p className="font-bold text-ink">{item.last_ticket_code || "-"} · {item.last_service_name || "-"}</p>
                    <p className="text-xs text-muted">{formatDateTime(item.last_visit_at)}</p>
                  </td>
                  <td className={TABLE_CELL}>
                    <p className="text-xs font-bold text-ink">{item.last_xrf_result ? `XRF: ${item.last_xrf_result}` : "-"}</p>
                    <p className="text-xs text-muted">{item.last_rating ? `Rating: ${item.last_rating}/5` : "Belum ada rating"}</p>
                  </td>
                  <td className={`${TABLE_CELL} text-right`}>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      icon="trash"
                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                      onClick={() => setDeleteCustomerConfirm({ mode: "single", item })}
                    >
                      Hapus
                    </Button>
                  </td>
                </tr>
                );
              }) : (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-sm font-semibold text-muted">
                    Belum ada data customer sesuai filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <ConfirmDialog
          open={Boolean(deleteCustomerConfirm)}
          onClose={() => { if (!deletingCustomers) setDeleteCustomerConfirm(null); }}
          onConfirm={() => void executeDeleteCustomers()}
          loading={deletingCustomers}
          confirmLabel={deleteCustomerConfirm?.mode === "all" ? "Ya, Hapus Semua" : "Ya, Hapus"}
          title={
            deleteCustomerConfirm?.mode === "single"
              ? `Hapus data customer ${deleteCustomerConfirm.item.customer_name || deleteCustomerConfirm.item.phone || "ini"}?`
              : deleteCustomerConfirm?.mode === "selected"
                ? `Hapus ${deleteCustomerConfirm.keys.length} customer terpilih?`
                : `Hapus semua ${customers?.total ?? 0} data customer?`
          }
          description={
            deleteCustomerConfirm?.mode === "single"
              ? `Seluruh riwayat antrian milik ${deleteCustomerConfirm.item.customer_name || "-"} (${deleteCustomerConfirm.item.phone || "-"}) di ${deleteCustomerConfirm.item.branch_name} akan dihapus permanen.`
              : deleteCustomerConfirm?.mode === "selected"
                ? `Seluruh riwayat antrian untuk ${deleteCustomerConfirm.keys.length} customer yang diceklis akan dihapus permanen.`
                : `Seluruh riwayat antrian untuk ${customers?.total ?? 0} customer sesuai filter saat ini akan dihapus permanen.`
          }
        />
        <ListPagination
          offset={offset}
          total={customers?.total ?? 0}
          limit={LIST_PAGE_SIZE}
          loading={loadingCustomers}
          onOffsetChange={(next) => {
            setOffset(next);
            void loadCustomers(next);
          }}
          label="Paginasi data customer"
          noun="customer"
        />
      </Card>
      ) : (
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-4 border-b border-line p-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-black text-ink">Data Staff &amp; Sinkronisasi Cabang</h2>
              {staffList?.source === "postgres_fallback" ? (
                <Badge tone="warning">Cadangan PostgreSQL</Badge>
              ) : staffList?.synced_at ? (
                <Badge tone="success">Tersinkron · {formatDateTime(staffList.synced_at)}</Badge>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" size="sm" icon="refresh" loading={syncingDirectory} onClick={() => void syncDirectoryNow()}>
              Sinkronkan Sekarang
            </Button>
            <Button type="button" variant="outline" size="sm" icon="refresh" loading={loadingStaff} onClick={() => void loadStaffDirectory(staffOffset)}>
              Muat Ulang
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-b border-line bg-amber-50/60 p-4 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label htmlFor="sa-sync-branch" className="mb-1 block text-xs font-extrabold text-ink">Sinkronkan staf ke cabang (untuk cabang yang sudah ada)</label>
            <Select id="sa-sync-branch" value={syncBranchId} onChange={(e) => setSyncBranchId(e.target.value)}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
            </Select>
          </div>
          <Button type="button" variant="gold" loading={syncingStaff} disabled={!syncBranchId} onClick={() => void syncBranchStaffNow()}>
            Sinkronkan Staf (Nonaktif)
          </Button>
        </div>

        <div className="grid gap-3 border-b border-line bg-slate-50/70 p-4 sm:grid-cols-3">
          <Input
            aria-label="Filter cabang staff"
            value={staffBranchFilter}
            onChange={(e) => setStaffBranchFilter(e.target.value)}
            placeholder="Filter cabang (mis. Petojo, Cikini)..."
          />
          <Input
            aria-label="Cari nama, NIP, atau email"
            value={staffSearch}
            onChange={(e) => setStaffSearch(e.target.value)}
            placeholder="Cari nama, NIP, posisi, email..."
          />
          <Button
            type="button"
            onClick={() => {
              setStaffOffset(0);
              void loadStaffDirectory(0);
            }}
            loading={loadingStaff}
          >
            Cari Data Staff
          </Button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse">
            <thead>
              <tr className="border-b border-line bg-slate-50/70">
                <th className={TABLE_HEAD}>NIP &amp; Nama</th>
                <th className={TABLE_HEAD}>Cabang / Divisi</th>
                <th className={TABLE_HEAD}>Posisi</th>
                <th className={TABLE_HEAD}>Email &amp; No HP</th>
                <th className={TABLE_HEAD}>Perusahaan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {staffList?.items.length ? staffList.items.map((item) => (
                <tr key={`${item.nip}-${item.email}`} className="hover:bg-slate-50/60">
                  <td className={TABLE_CELL}>
                    <p className="font-extrabold text-ink">{item.name}</p>
                    <p className="font-mono text-xs text-muted">{item.nip}</p>
                  </td>
                  <td className={TABLE_CELL}>
                    <p className="font-bold text-ink">{item.branch_label || "-"}</p>
                    <p className="text-xs text-muted">{item.sub_division || "-"}</p>
                  </td>
                  <td className={TABLE_CELL}>{item.position || "-"}</td>
                  <td className={TABLE_CELL}>
                    <p className="text-xs font-bold text-ink">{item.email}</p>
                    <p className="font-mono text-xs text-muted">{item.phone || "-"}</p>
                  </td>
                  <td className={TABLE_CELL}><Badge tone="info">{item.company || "-"}</Badge></td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm font-semibold text-muted">
                    {loadingStaff ? "Memuat data staff..." : "Tidak ada data staff sesuai filter."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <ListPagination
          offset={staffOffset}
          total={staffList?.total ?? 0}
          limit={LIST_PAGE_SIZE}
          loading={loadingStaff}
          onOffsetChange={(next) => {
            setStaffOffset(next);
            void loadStaffDirectory(next);
          }}
          label="Paginasi data staff"
          noun="staf"
        />
      </Card>
      )}
    </div>
  );
}

function WaTemplatesEditorCard({ branches }: { branches: Array<{ branch_id: Id; branch_code: string; branch_name: string }> }) {
  const [selectedBranchId, setSelectedBranchId] = useState<string>("global");
  const [templateState, setTemplateState] = useState<SuperadminWaTemplates | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [metaDraft, setMetaDraft] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const loadTemplates = useCallback(async (target: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.superadminWaTemplates(target === "global" ? null : target);
      setTemplateState(result);
      setDraft({ ...result.defaults, ...result.templates });
      setMetaDraft({ ticket: "", called: "", reminder: "", completed: "", ...(result.meta_templates ?? {}) });
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTemplates(selectedBranchId);
  }, [loadTemplates, selectedBranchId]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.updateSuperadminWaTemplates({
        branch_id: selectedBranchId === "global" ? null : selectedBranchId,
        templates: draft,
        meta_templates: metaDraft,
      });
      setTemplateState(updated);
      setDraft({ ...updated.defaults, ...updated.templates });
      setMetaDraft({ ticket: "", called: "", reminder: "", completed: "", ...(updated.meta_templates ?? {}) });
      setNotice({
        tone: "success",
        message:
          selectedBranchId === "global"
            ? "Template pesan WhatsApp global berhasil disimpan."
            : "Template pesan WhatsApp cabang berhasil disimpan.",
      });
    } catch (err) {
      setNotice({ tone: "danger", message: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setNotice(null);
    try {
      const updated = await api.updateSuperadminWaTemplates({
        branch_id: selectedBranchId === "global" ? null : selectedBranchId,
        reset_to_default: true,
      });
      setTemplateState(updated);
      setDraft({ ...updated.defaults, ...updated.templates });
      setMetaDraft({ ticket: "", called: "", reminder: "", completed: "", ...(updated.meta_templates ?? {}) });
      setNotice({
        tone: "success",
        message:
          selectedBranchId === "global"
            ? "Template WhatsApp global dikembalikan ke bawaan sistem."
            : "Template cabang dikembalikan mengikuti default global.",
      });
    } catch (err) {
      setNotice({ tone: "danger", message: errorMessage(err) });
    } finally {
      setResetting(false);
    }
  };

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gold-soft text-gold-dark">
            <Icon name="whatsapp" size="lg" />
          </span>
          <div>
            <h2 className="text-base font-black text-ink">Pengaturan Template Pesan WhatsApp</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              Atur format pesan WhatsApp untuk default seluruh cabang atau khusus cabang tertentu. Jangan hapus teks di dalam tanda {"{ }"}.
            </p>
          </div>
        </div>
        {templateState ? (
          selectedBranchId === "global" ? (
            <Badge tone="info">Default Global</Badge>
          ) : templateState.is_branch_override ? (
            <Badge tone="gold">Override Cabang</Badge>
          ) : (
            <Badge tone="success">Mengikuti Global</Badge>
          )
        ) : null}
      </div>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="w-full sm:max-w-sm">
          <Field label="Target Pengaturan Template" htmlFor="superadmin-wa-template-scope">
            <Select
              id="superadmin-wa-template-scope"
              value={selectedBranchId}
              onChange={(event) => {
                setNotice(null);
                setSelectedBranchId(event.target.value);
              }}
            >
              <option value="global">Global (Default Semua Cabang)</option>
              {branches.map((branch) => (
                <option key={branch.branch_id} value={String(branch.branch_id)}>
                  {formatBranchDisplayName(branch.branch_name)} ({branch.branch_code})
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Button
          type="button"
          variant="outline"
          loading={resetting}
          disabled={loading || saving}
          onClick={() => void handleReset()}
        >
          {selectedBranchId === "global" ? "Reset ke Default Sistem" : "Ikuti Default Global"}
        </Button>
      </div>

      {notice ? (
        <div className="mt-4">
          <Alert tone={notice.tone}>{notice.message}</Alert>
        </div>
      ) : null}

      {loading ? (
        <div className="mt-5">
          <LoadingState label="Memuat template pesan WhatsApp..." />
        </div>
      ) : error ? (
        <div className="mt-5">
          <ErrorState error={error} onRetry={() => void loadTemplates(selectedBranchId)} />
        </div>
      ) : (
        <form className="mt-5 space-y-5" onSubmit={handleSave}>
          <div className="grid gap-4 xl:grid-cols-2">
            {WA_TEMPLATE_FIELDS.map((field) => (
              <div key={field.key} className="rounded-2xl border border-line bg-slate-50/50 p-4">
                <Field label={field.label} htmlFor={`superadmin-wa-tpl-${field.key}`} required hint={field.description}>
                  <Textarea
                    id={`superadmin-wa-tpl-${field.key}`}
                    value={draft[field.key] ?? ""}
                    onChange={(event) => setDraft((current) => ({ ...current, [field.key]: event.target.value }))}
                    rows={4}
                    required
                  />
                </Field>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {field.variables.length ? (
                    field.variables.map((variable) => <Badge key={variable}>{`{${variable}}`}</Badge>)
                  ) : (
                    <span className="text-[11px] font-semibold text-muted">Tanpa variabel</span>
                  )}
                </div>
                {field.key === "ticket" || field.key === "called" || field.key === "completed" ? (
                  <div className="mt-3 border-t border-line/70 pt-3">
                    <Field
                      label="Nama Template Meta"
                      htmlFor={`superadmin-wa-meta-${field.key}`}
                      hint="Opsional: isi nama template WhatsApp yang sudah disetujui (APPROVED)."
                    >
                      <Input
                        id={`superadmin-wa-meta-${field.key}`}
                        value={metaDraft[field.key] ?? ""}
                        onChange={(event) => setMetaDraft((current) => ({ ...current, [field.key]: event.target.value }))}
                        placeholder="Contoh: tiket_antrian_rei"
                        maxLength={120}
                      />
                    </Field>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          <div className="flex justify-end">
            <Button type="submit" icon="check" loading={saving} disabled={resetting}>
              Simpan Template Pesan
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function TvVideoEditorCard({ branches }: { branches: Array<{ branch_id: Id; branch_code: string; branch_name: string }> }) {
  const [selectedBranchId, setSelectedBranchId] = useState<string>("global");
  const [videoState, setVideoState] = useState<SuperadminTvVideo | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("Informasi Raja Emas Indonesia");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const loadVideo = useCallback(async (target: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.superadminTvVideo(target === "global" ? null : target);
      setVideoState(result);
      setEnabled(result.enabled);
      setUrl(result.url);
      setTitle(result.title || "Informasi Raja Emas Indonesia");
      setUploadName(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadVideo(selectedBranchId);
  }, [loadVideo, selectedBranchId]);

  const uploadVideo = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!["video/mp4", "video/webm"].includes(file.type) || !/\.(mp4|webm)$/i.test(file.name)) {
      setNotice({ tone: "danger", message: "Pilih berkas video MP4 atau WebM." });
      return;
    }
    if (file.size > 104857600) {
      setNotice({ tone: "danger", message: "Ukuran video maksimal 100 MB." });
      return;
    }
    setUploading(true);
    setNotice(null);
    try {
      const result = await api.uploadSuperadminMedia(file);
      setUploadName(`${result.filename} · ${(result.size_bytes / 1024 / 1024).toFixed(1)} MB`);
      setUrl(result.url);
      setNotice({ tone: "success", message: "Video berhasil diunggah. Klik Simpan Video TV untuk menerapkannya." });
    } catch (err) {
      setNotice({ tone: "danger", message: errorMessage(err) });
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    const cleanUrl = url.trim();
    if (enabled && !cleanUrl) {
      setNotice({ tone: "danger", message: "URL atau unggahan video wajib diisi jika video TV aktif." });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.updateSuperadminTvVideo({
        branch_id: selectedBranchId === "global" ? null : selectedBranchId,
        enabled,
        url: cleanUrl,
        title: title.trim() || "Informasi Raja Emas Indonesia",
      });
      setVideoState(updated);
      setEnabled(updated.enabled);
      setUrl(updated.url);
      setTitle(updated.title);
      setNotice({
        tone: "success",
        message:
          selectedBranchId === "global"
            ? "Pengaturan video TV global berhasil disimpan."
            : "Pengaturan video TV cabang berhasil disimpan.",
      });
    } catch (err) {
      setNotice({ tone: "danger", message: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setNotice(null);
    try {
      const updated = await api.updateSuperadminTvVideo({
        branch_id: selectedBranchId === "global" ? null : selectedBranchId,
        reset_to_default: true,
      });
      setVideoState(updated);
      setEnabled(updated.enabled);
      setUrl(updated.url);
      setTitle(updated.title);
      setUploadName(null);
      setNotice({
        tone: "success",
        message:
          selectedBranchId === "global"
            ? "Video TV global dinonaktifkan dan dikembalikan ke default."
            : "Video TV cabang dikembalikan mengikuti default global.",
      });
    } catch (err) {
      setNotice({ tone: "danger", message: errorMessage(err) });
    } finally {
      setResetting(false);
    }
  };

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-purple-50 text-purple-700">
            <Icon name="play" size="lg" />
          </span>
          <div>
            <h2 className="text-base font-black text-ink">Pengaturan Video TV</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              Unggah MP4/WebM maksimal 100 MB atau masukkan URL video/YouTube untuk ditampilkan di layar TV cabang.
            </p>
          </div>
        </div>
        {videoState ? (
          selectedBranchId === "global" ? (
            <Badge tone="info">Default Global</Badge>
          ) : videoState.is_branch_override ? (
            <Badge tone="gold">Override Cabang</Badge>
          ) : (
            <Badge tone="success">Mengikuti Global</Badge>
          )
        ) : null}
      </div>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="w-full sm:max-w-sm">
          <Field label="Target Pengaturan Video TV" htmlFor="superadmin-tv-video-scope">
            <Select
              id="superadmin-tv-video-scope"
              value={selectedBranchId}
              onChange={(event) => {
                setNotice(null);
                setSelectedBranchId(event.target.value);
              }}
            >
              <option value="global">Global (Default Semua Cabang)</option>
              {branches.map((branch) => (
                <option key={branch.branch_id} value={String(branch.branch_id)}>
                  {formatBranchDisplayName(branch.branch_name)} ({branch.branch_code})
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Button
          type="button"
          variant="outline"
          loading={resetting}
          disabled={loading || saving || uploading}
          onClick={() => void handleReset()}
        >
          {selectedBranchId === "global" ? "Reset ke Default" : "Ikuti Default Global"}
        </Button>
      </div>

      {notice ? (
        <div className="mt-4">
          <Alert tone={notice.tone}>{notice.message}</Alert>
        </div>
      ) : null}

      {loading ? (
        <div className="mt-5">
          <LoadingState label="Memuat pengaturan video TV..." />
        </div>
      ) : error ? (
        <div className="mt-5">
          <ErrorState error={error} onRetry={() => void loadVideo(selectedBranchId)} />
        </div>
      ) : (
        <form className="mt-5 space-y-5" onSubmit={handleSave}>
          <label className="flex items-start gap-3 rounded-xl border border-line bg-slate-50/70 p-4">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-line text-brand focus:ring-brand"
            />
            <span>
              <span className="block text-sm font-extrabold text-ink">Tampilkan video di TV</span>
              <span className="mt-0.5 block text-xs text-muted">
                Video diputar berulang; tombol suara di TV juga mengatur audio video.
              </span>
            </span>
          </label>

          <div className="rounded-2xl border border-dashed border-brand/30 bg-brand-soft/30 p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-brand shadow-sm">
                <Icon name="cloud" />
              </span>
              <div>
                <p className="text-sm font-extrabold text-ink">Unggah video dari perangkat</p>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  MP4 atau WebM, maksimal 100 MB. Berkas tersimpan permanen di server.
                </p>
                {uploadName ? <p className="mt-2 break-all text-[11px] font-bold text-brand">{uploadName}</p> : null}
              </div>
            </div>
            <div className="mt-4 flex shrink-0 gap-2 sm:mt-0">
              <input
                ref={uploadRef}
                type="file"
                accept="video/mp4,video/webm,.mp4,.webm"
                className="hidden"
                onChange={(event) => void uploadVideo(event)}
              />
              <Button
                type="button"
                variant="outline"
                icon="cloud"
                loading={uploading}
                onClick={() => uploadRef.current?.click()}
              >
                {uploading ? "Mengunggah" : "Pilih video"}
              </Button>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.6fr_0.8fr]">
            <Field
              label="URL video atau hasil unggahan"
              htmlFor="superadmin-tv-video-url"
              required={enabled}
              hint="Gunakan URL MP4/WebM langsung atau tautan YouTube. HTTP hanya boleh localhost saat pengujian."
            >
              <Input
                id="superadmin-tv-video-url"
                type="text"
                inputMode="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://contoh.com/video.mp4 atau /api/media/..."
                maxLength={2048}
                required={enabled}
              />
            </Field>
            <Field label="Judul video" htmlFor="superadmin-tv-video-title" required>
              <Input
                id="superadmin-tv-video-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Informasi Raja Emas Indonesia"
                maxLength={120}
                required
              />
            </Field>
          </div>

          {/^\/api\/media\//.test(url) ? (
            <div className="overflow-hidden rounded-2xl border border-line bg-navy">
              <video
                src={mediaUrl(url)}
                controls
                preload="metadata"
                className="aspect-video max-h-72 w-full bg-navy object-contain"
                aria-label="Pratinjau video TV"
              />
            </div>
          ) : null}

          <div className="flex justify-end">
            <Button type="submit" icon="check" loading={saving} disabled={resetting || uploading}>
              Simpan Video TV
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function QueueAutomationEditorCard({ branches }: { branches: Array<{ branch_id: Id; branch_code: string; branch_name: string }> }) {
  const [selectedBranchId, setSelectedBranchId] = useState<string>("global");
  const [state, setState] = useState<SuperadminQueueAutomation | null>(null);
  const [reminderEnabled, setReminderEnabled] = useState(true);
  const [reminderThreshold, setReminderThreshold] = useState("3");
  const [qrTtlSeconds, setQrTtlSeconds] = useState("300");
  const [sessionTtlSeconds, setSessionTtlSeconds] = useState("600");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const loadAutomation = useCallback(async (target: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.superadminQueueAutomation(target === "global" ? null : target);
      setState(result);
      setReminderEnabled(result.reminder_enabled);
      setReminderThreshold(String(result.reminder_threshold));
      setQrTtlSeconds(String(result.qr_ttl_seconds));
      setSessionTtlSeconds(String(result.session_ttl_seconds));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAutomation(selectedBranchId);
  }, [loadAutomation, selectedBranchId]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    const threshold = Number(reminderThreshold);
    const qrTtl = Number(qrTtlSeconds);
    const sessionTtl = Number(sessionTtlSeconds);
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 20) {
      setNotice({ tone: "danger", message: "Ambang pengingat harus berupa angka bulat 1-20." });
      return;
    }
    if (!Number.isInteger(qrTtl) || qrTtl < 30 || qrTtl > 3600) {
      setNotice({ tone: "danger", message: "Masa berlaku QR harus berupa angka bulat 30-3.600 detik." });
      return;
    }
    if (!Number.isInteger(sessionTtl) || sessionTtl < 60 || sessionTtl > 3600) {
      setNotice({ tone: "danger", message: "Masa berlaku sesi harus berupa angka bulat 60-3.600 detik." });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.updateSuperadminQueueAutomation({
        branch_id: selectedBranchId === "global" ? null : selectedBranchId,
        reminder_enabled: reminderEnabled,
        reminder_threshold: threshold,
        qr_ttl_seconds: qrTtl,
        session_ttl_seconds: sessionTtl,
      });
      setState(updated);
      setReminderEnabled(updated.reminder_enabled);
      setReminderThreshold(String(updated.reminder_threshold));
      setQrTtlSeconds(String(updated.qr_ttl_seconds));
      setSessionTtlSeconds(String(updated.session_ttl_seconds));
      setNotice({
        tone: "success",
        message:
          selectedBranchId === "global"
            ? "Pengaturan otomasi & masa berlaku QR/sesi global berhasil disimpan."
            : "Pengaturan otomasi & masa berlaku QR/sesi cabang berhasil disimpan.",
      });
    } catch (err) {
      setNotice({ tone: "danger", message: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setNotice(null);
    try {
      const updated = await api.updateSuperadminQueueAutomation({
        branch_id: selectedBranchId === "global" ? null : selectedBranchId,
        reset_to_default: true,
      });
      setState(updated);
      setReminderEnabled(updated.reminder_enabled);
      setReminderThreshold(String(updated.reminder_threshold));
      setQrTtlSeconds(String(updated.qr_ttl_seconds));
      setSessionTtlSeconds(String(updated.session_ttl_seconds));
      setNotice({
        tone: "success",
        message:
          selectedBranchId === "global"
            ? "Pengaturan otomasi global dikembalikan ke bawaan sistem."
            : "Pengaturan otomasi cabang dikembalikan mengikuti default global.",
      });
    } catch (err) {
      setNotice({ tone: "danger", message: errorMessage(err) });
    } finally {
      setResetting(false);
    }
  };

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
            <Icon name="clock" size="lg" />
          </span>
          <div>
            <h2 className="text-base font-black text-ink">Otomasi Pengingat &amp; Masa Berlaku Sesi</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              Atur pengingat WhatsApp, ambang pengingat antrian, dan batas waktu sesi untuk seluruh cabang atau cabang tertentu.
            </p>
          </div>
        </div>
        {state ? (
          selectedBranchId === "global" ? (
            <Badge tone="info">Default Global</Badge>
          ) : state.is_branch_override ? (
            <Badge tone="gold">Override Cabang</Badge>
          ) : (
            <Badge tone="success">Mengikuti Global</Badge>
          )
        ) : null}
      </div>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="w-full sm:max-w-sm">
          <Field label="Target Pengaturan Otomasi" htmlFor="superadmin-automation-scope">
            <Select
              id="superadmin-automation-scope"
              value={selectedBranchId}
              onChange={(event) => {
                setNotice(null);
                setSelectedBranchId(event.target.value);
              }}
            >
              <option value="global">Global (Default Semua Cabang)</option>
              {branches.map((branch) => (
                <option key={branch.branch_id} value={String(branch.branch_id)}>
                  {formatBranchDisplayName(branch.branch_name)} ({branch.branch_code})
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Button
          type="button"
          variant="outline"
          loading={resetting}
          disabled={loading || saving}
          onClick={() => void handleReset()}
        >
          {selectedBranchId === "global" ? "Reset ke Default Sistem" : "Ikuti Default Global"}
        </Button>
      </div>

      {notice ? (
        <div className="mt-4">
          <Alert tone={notice.tone}>{notice.message}</Alert>
        </div>
      ) : null}

      {loading ? (
        <div className="mt-5">
          <LoadingState label="Memuat pengaturan otomasi..." />
        </div>
      ) : error ? (
        <div className="mt-5">
          <ErrorState error={error} onRetry={() => void loadAutomation(selectedBranchId)} />
        </div>
      ) : (
        <form className="mt-5 space-y-5" onSubmit={handleSave}>
          <label className="flex items-start gap-3 rounded-xl border border-line bg-slate-50/70 p-4">
            <input
              type="checkbox"
              checked={reminderEnabled}
              onChange={(event) => setReminderEnabled(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-line text-brand focus:ring-brand"
            />
            <span>
              <span className="block text-sm font-extrabold text-ink">Aktifkan pengingat WhatsApp</span>
              <span className="mt-0.5 block text-xs text-muted">
                Kirim pengingat otomatis ketika posisi antrian mencapai ambang yang ditentukan.
              </span>
            </span>
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Ambang pengingat" htmlFor="superadmin-reminder-threshold" required hint="1-20 antrian sebelum dipanggil.">
              <Input
                id="superadmin-reminder-threshold"
                type="number"
                min={1}
                max={20}
                step={1}
                value={reminderThreshold}
                onChange={(event) => setReminderThreshold(event.target.value)}
                required
              />
            </Field>
            <Field label="Masa berlaku sesi" htmlFor="superadmin-session-ttl" required hint="60-3.600 detik.">
              <Input
                id="superadmin-session-ttl"
                type="number"
                min={60}
                max={3600}
                step={1}
                value={sessionTtlSeconds}
                onChange={(event) => setSessionTtlSeconds(event.target.value)}
                required
              />
            </Field>
          </div>

          <div className="flex justify-end">
            <Button type="submit" icon="check" loading={saving} disabled={resetting}>
              Simpan Otomasi
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function SuperadminSettingsSection() {
  const resource = useRemoteData<SuperadminWaOverview>(() => api.superadminWaOverview(), []);
  const data = resource.data;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Integrasi & Monitoring"
        title="Pengaturan & Pantauan WhatsApp"
        description="Kelola template pesan WhatsApp, video TV, otomasi antrian, dan pantau penggunaan layanan WhatsApp di seluruh cabang."
        actions={<RefreshButton loading={resource.refreshing} onClick={() => void resource.reload(true)} />}
      />

      {resource.loading && !data ? (
        <Card><LoadingState label="Memuat status dan statistik WhatsApp..." /></Card>
      ) : resource.error && !data ? (
        <Card className="p-6"><ErrorState error={resource.error} onRetry={() => void resource.reload()} /></Card>
      ) : data ? (
        <>
          <WaTemplatesEditorCard branches={data.branches} />

          <TvVideoEditorCard branches={data.branches} />

          <QueueAutomationEditorCard branches={data.branches} />

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Tiket via WhatsApp"
              value={data.total_wa_tickets}
              detail={`${data.total_wa_sessions} sesi QR tercatat`}
              icon="whatsapp"
              tone="brand"
            />
            <StatCard
              label="Pesan Keluar Terkirim"
              value={data.outbound_sent}
              detail={`Dari total ${data.total_outbound} pesan keluar`}
              icon="checkDouble"
              tone="blue"
            />
            <StatCard
              label="Pesan Pending / Antri"
              value={data.outbound_pending}
              detail="Menunggu proses worker"
              icon="clock"
              tone="gold"
            />
            <StatCard
              label="Pesan Masuk / Gagal"
              value={data.total_inbound}
              detail={`${data.outbound_failed} pesan keluar gagal`}
              icon="bell"
              tone="navy"
            />
          </div>

          {data.by_kind.length ? (
            <Card className="p-5 sm:p-6">
              <h2 className="font-black text-ink">Rincian Penggunaan per Jenis Pesan</h2>
              <p className="mt-0.5 text-xs text-muted">Distribusi pesan keluar berdasarkan kategori notifikasi.</p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {data.by_kind.map((item) => (
                  <div key={item.kind} className="flex items-center justify-between rounded-xl border border-line bg-slate-50/60 px-4 py-3">
                    <div>
                      <p className="font-mono text-xs font-black uppercase text-ink">{item.kind}</p>
                      <p className="mt-0.5 text-[11px] font-semibold text-muted">
                        Terkirim: {item.sent} · Gagal: {item.failed}
                      </p>
                    </div>
                    <span className="rounded-lg bg-brand-soft px-2.5 py-1 text-sm font-black text-brand">{item.total}</span>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}

        </>
      ) : null}
    </div>
  );
}
