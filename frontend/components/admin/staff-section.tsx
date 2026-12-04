"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Icon } from "@/components/icon";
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
import {
  ActiveBadge,
  Checkbox,
  NoticeAlert,
  RefreshButton,
  TABLE_CELL,
  TABLE_HEAD,
  TICKET_STATUSES,
  businessDateInputValue,
  sameId,
  useAdminSession,
  useRemoteData,
  type Notice,
  type StaffRole,
} from "@/components/admin/admin-shell";
import { api } from "@/lib/api";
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


export function StaffSection({ currentUser }: { currentUser: User }) {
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

