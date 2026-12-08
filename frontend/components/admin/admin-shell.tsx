"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { BrandMark } from "@/components/public-shell";
import { Icon, type IconName } from "@/components/icon";
import { Alert, Badge, Button, LoadingState, cx } from "@/components/ui";
import { api, clearAccessToken, getAccessToken, setStoredUser } from "@/lib/api";
import { formatAccountSubtitle } from "@/lib/format";
import type { Id, TicketStatus, User } from "@/lib/types";

export type Notice = { tone: "success" | "danger"; message: string };
export type StaffRole = "admin" | "staff";

export const ADMIN_NAVIGATION: Array<{ href: string; label: string; icon: IconName }> = [
  { href: "/admin", label: "Ringkasan", icon: "chart" },
  { href: "/admin/harga", label: "Harga Emas", icon: "goldBar" },
  { href: "/admin/tiket", label: "Tiket", icon: "ticket" },
  { href: "/admin/pelanggan", label: "Pelanggan", icon: "users" },
  { href: "/admin/layanan", label: "Layanan", icon: "route" },
  { href: "/admin/loket", label: "Counter", icon: "desktop" },
  { href: "/admin/staf", label: "Staf", icon: "users" },
  { href: "/admin/pengaturan", label: "Pengaturan", icon: "gauge" },
];

export const TICKET_STATUSES: Array<{ value: TicketStatus; label: string }> = [
  { value: "waiting", label: "Menunggu" },
  { value: "called", label: "Dipanggil" },
  { value: "serving", label: "Dilayani" },
  { value: "completed", label: "Selesai" },
  { value: "skipped", label: "Dilewati" },
  { value: "cancelled", label: "Dibatalkan" },
];

export const TABLE_HEAD = "px-4 py-3 text-left text-[10px] font-extrabold uppercase tracking-[0.12em] text-muted";
export const TABLE_CELL = "px-4 py-4 align-middle text-sm text-ink";

export function sameId(left: Id, right: Id): boolean {
  return String(left) === String(right);
}

export function businessDateInputValue(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export function useRemoteData<T>(load: () => Promise<T>, dependencies: unknown[]) {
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

export function NoticeAlert({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  return (
    <Alert tone={notice.tone} title={notice.tone === "success" ? "Berhasil" : "Tindakan gagal"} className="mb-4">
      <div className="flex items-start justify-between gap-4">
        <p>{notice.message}</p>
        <Button type="button" variant="ghost" size="sm" icon="xmark" onClick={onDismiss} aria-label="Tutup pemberitahuan" className="-mr-2 -mt-2 shrink-0" />
      </div>
    </Alert>
  );
}

export function ActiveBadge({ active }: { active: boolean }) {
  return <Badge tone={active ? "success" : "neutral"}>{active ? "Aktif" : "Nonaktif"}</Badge>;
}

export function Checkbox({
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

export function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return <Button type="button" variant="outline" icon="refresh" loading={loading} onClick={onClick}>Segarkan</Button>;
}

interface AdminSessionValue {
  session: User;
  logout: () => void;
}

const AdminSessionContext = createContext<AdminSessionValue | null>(null);

export function useAdminSession(): AdminSessionValue {
  const ctx = useContext(AdminSessionContext);
  if (!ctx) {
    throw new Error("useAdminSession harus dipanggil di dalam AdminLayout");
  }
  return ctx;
}

function isNavActive(pathname: string, href: string): boolean {
  if (href === "/admin") return pathname === "/admin";
  if (href === "/admin/tiket" && pathname.startsWith("/admin/tickets")) return true;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AdminShellLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname() || "/admin";
  const [session, setSession] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);

  const logout = useCallback(() => {
    clearAccessToken();
    setSession(null);
    setToken(null);
    void router.replace("/");
  }, [router]);

  useEffect(() => {
    const storedToken = getAccessToken();
    if (!storedToken) {
      setChecking(false);
      void router.replace("/");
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
          setStoredUser(user);
          void router.replace("/loket");
          return;
        }
        setSession(user);
        setStoredUser(user);
      })
      .catch(() => {
        if (!active) return;
        clearAccessToken();
        setToken(null);
        void router.replace("/");
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    const onExpired = () => logout();
    window.addEventListener("antrian:auth-expired", onExpired);
    return () => window.removeEventListener("antrian:auth-expired", onExpired);
  }, [logout]);

  if (checking) {
    return (
      <main className="dark-grid flex min-h-dvh items-center justify-center px-4">
        <LoadingState label="Memeriksa sesi administrator..." />
      </main>
    );
  }

  if (!session || !token) {
    return (
      <main className="dark-grid flex min-h-dvh items-center justify-center px-4">
        <LoadingState label="Mengalihkan ke halaman login..." />
      </main>
    );
  }

  const current = ADMIN_NAVIGATION.find((item) => isNavActive(pathname, item.href)) ?? ADMIN_NAVIGATION[0];

  return (
    <AdminSessionContext.Provider value={{ session, logout }}>
      <div className="admin-pattern min-h-dvh text-ink">
        <a href="#admin-content" className="skip-link">Lewati ke konten</a>
        <aside className="fixed inset-y-0 left-0 z-50 hidden w-72 flex-col bg-navy text-white lg:flex">
          <div className="relative border-b border-white/10 px-6 py-6">
            <div className="absolute -right-16 -top-20 h-52 w-52 rounded-full bg-brand/25 blur-3xl" />
            <div className="relative flex items-center gap-3">
              <BrandMark className="h-11 w-11 rounded-2xl" priority />
              <div>
                <p className="text-xl font-black tracking-tight">Antrian REI</p>
                <p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-gold">Internal REI</p>
              </div>
            </div>
          </div>
          {session.branch ? (
            <div className="px-4 pt-5">
              <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                <p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-slate-400">Cabang Anda</p>
                <p className="mt-2 truncate text-sm font-extrabold">{session.branch.name}</p>
                <p className="mt-1 text-[11px] font-semibold text-slate-400">{session.branch.code} · Data terisolasi</p>
              </div>
            </div>
          ) : null}
          <nav aria-label="Navigasi administrasi" className="flex-1 space-y-1 overflow-y-auto px-4 py-6">
            {ADMIN_NAVIGATION.map((item) => {
              const active = isNavActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cx(
                    "flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-extrabold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand/30",
                    active ? "bg-white/10 text-white shadow-inner" : "text-slate-400 hover:bg-white/5 hover:text-white",
                  )}
                >
                  <Icon name={item.icon} className={cx("w-5", active ? "text-gold" : "text-slate-500")} />
                  {item.label}
                  {active ? <Icon name="chevronRight" className="ml-auto text-slate-500" /> : null}
                </Link>
              );
            })}
          </nav>
          <div className="border-t border-white/10 p-4">
            <div className="flex items-center gap-3 rounded-2xl bg-white/5 p-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
                <Icon name="userShield" size="lg" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-extrabold">{session.name}</p>
                <p className="truncate text-[11px] font-semibold text-slate-400">{formatAccountSubtitle(session.email)}</p>
              </div>
              <Button type="button" variant="ghost" size="icon" icon="logout" onClick={logout} aria-label="Keluar dari akun" className="shrink-0 text-slate-400 hover:bg-white/10 hover:text-white" />
            </div>
          </div>
        </aside>

        <header className="sticky top-0 z-40 border-b border-line bg-white/90 backdrop-blur-xl lg:hidden">
          <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <BrandMark className="h-10 w-10 rounded-xl" priority />
              <div className="min-w-0">
                <p className="truncate text-sm font-black">Panel administrasi</p>
                <p className="truncate text-[11px] font-bold text-muted">{current.label}</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <Button type="button" variant="ghost" size="icon" icon="logout" onClick={logout} aria-label="Keluar dari akun" />
              <Button type="button" variant="outline" size="icon" icon={mobileOpen ? "xmark" : "bars"} onClick={() => setMobileOpen((open) => !open)} aria-label={mobileOpen ? "Tutup navigasi" : "Buka navigasi"} aria-expanded={mobileOpen} aria-controls="admin-mobile-nav" />
            </div>
          </div>
          {mobileOpen ? (
            <nav id="admin-mobile-nav" aria-label="Navigasi administrasi seluler" className="grid grid-cols-2 gap-2 border-t border-line bg-white p-4 sm:grid-cols-4">
              {ADMIN_NAVIGATION.map((item) => {
                const active = isNavActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={cx(
                      "flex items-center gap-2 rounded-xl border px-3 py-3 text-left text-xs font-extrabold",
                      active ? "border-brand bg-brand-soft text-brand-dark" : "border-line text-muted hover:bg-slate-50",
                    )}
                  >
                    <Icon name={item.icon} />
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          ) : null}
        </header>

        <div className="flex min-h-dvh flex-col lg:pl-72">
          <main id="admin-content" className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
            {children}
          </main>
          <footer className="border-t border-line bg-white/70 px-4 py-5 text-center text-xs font-bold text-muted sm:px-6 lg:px-8">
            © 2026 Raja Emas Indonesia | Sistem Antrian
          </footer>
        </div>
      </div>
    </AdminSessionContext.Provider>
  );
}
