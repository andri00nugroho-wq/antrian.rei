"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import PublicShell from "@/components/public-shell";
import { Icon } from "@/components/icon";
import { Alert, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Select, cx } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage, formatDate, toDateInputValue } from "@/lib/format";
import type { Booking, BranchIdentity, Service } from "@/lib/types";

interface FormValues {
  branch_code: string;
  service_id: string;
  booking_date: string;
  booking_time: string;
  customer_name: string;
  phone: string;
}

type FormErrors = Partial<Record<keyof FormValues, string>>;

interface UserCoords {
  lat: number;
  lng: number;
}

function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * sinLng * sinLng;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export default function BookingPage() {
  const [branches, setBranches] = useState<BranchIdentity[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [form, setForm] = useState<FormValues>({ branch_code: "", service_id: "", booking_date: "", booking_time: "09:00", customer_name: "", phone: "" });
  const [errors, setErrors] = useState<FormErrors>({});
  const [loadingBranches, setLoadingBranches] = useState(true);
  const [loadingServices, setLoadingServices] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [userCoords, setUserCoords] = useState<UserCoords | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [showBranchList, setShowBranchList] = useState(false);
  const [liveTime, setLiveTime] = useState<string>("");

  useEffect(() => {
    if (!booking) return;
    const updateClock = () => {
      setLiveTime(
        new Intl.DateTimeFormat("id-ID", {
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          timeZone: "Asia/Jakarta",
        }).format(new Date()),
      );
    };
    updateClock();
    const timer = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(timer);
  }, [booking]);

  const loadBranches = useCallback(async () => {
    setLoadingBranches(true);
    setLoadError(null);
    try {
      const items = await api.publicBranches();
      setBranches(items);
      const queryBranch = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("branch")?.trim() : null;
      const matched = queryBranch
        ? items.find((b) => b.code.toLowerCase() === queryBranch.toLowerCase())
        : undefined;
      if (matched) {
        setForm((current) => ({ ...current, branch_code: current.branch_code || matched.code }));
      }
    } catch (error) {
      setLoadError(error);
    } finally {
      setLoadingBranches(false);
    }
  }, []);

  const loadServices = useCallback(async (branchCode: string) => {
    if (!branchCode) {
      setServices([]);
      return;
    }
    setLoadingServices(true);
    setLoadError(null);
    try {
      const display = await api.display(branchCode);
      const activeServices = display.services.filter((service) => service.active);
      setServices(activeServices);
      setForm((current) => ({
        ...current,
        service_id: activeServices.some((s) => String(s.id) === String(current.service_id)) ? current.service_id : "",
      }));
    } catch (error) {
      setLoadError(error);
    } finally {
      setLoadingServices(false);
    }
  }, []);

  useEffect(() => {
    void loadBranches();
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    setForm((current) => ({ ...current, booking_date: toDateInputValue(tomorrow) }));
  }, [loadBranches]);

  useEffect(() => {
    if (form.branch_code) {
      void loadServices(form.branch_code);
    }
  }, [form.branch_code, loadServices]);

  const branchDistances = useMemo(() => {
    const map = new Map<string, number>();
    if (!userCoords) return map;
    for (const b of branches) {
      if (typeof b.latitude === "number" && typeof b.longitude === "number") {
        map.set(b.code, haversineKm(userCoords.lat, userCoords.lng, b.latitude, b.longitude));
      }
    }
    return map;
  }, [branches, userCoords]);

  const sortedBranches = useMemo(() => {
    if (!userCoords) return branches;
    return [...branches].sort((a, b) => {
      const distA = branchDistances.get(a.code);
      const distB = branchDistances.get(b.code);
      if (distA != null && distB != null) return distA - distB;
      if (distA != null) return -1;
      if (distB != null) return 1;
      return a.name.localeCompare(b.name);
    });
  }, [branches, branchDistances, userCoords]);

  const selectedBranch = useMemo(
    () => branches.find((b) => b.code === form.branch_code) ?? null,
    [branches, form.branch_code],
  );

  const findNearestBranch = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setShowBranchList(true);
      setLocationMessage("Browser Anda tidak mendukung deteksi lokasi. Silakan pilih cabang secara manual.");
      return;
    }
    setLocating(true);
    setLocationMessage(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setUserCoords(coords);
        let nearest: BranchIdentity | null = null;
        let minDist = Number.POSITIVE_INFINITY;
        for (const b of branches) {
          if (typeof b.latitude === "number" && typeof b.longitude === "number") {
            const dist = haversineKm(coords.lat, coords.lng, b.latitude, b.longitude);
            if (dist < minDist) {
              minDist = dist;
              nearest = b;
            }
          }
        }
        if (nearest) {
          setShowBranchList(false);
          setForm((current) => ({ ...current, branch_code: nearest.code }));
          setErrors((current) => ({ ...current, branch_code: undefined }));
          setLocationMessage(`Cabang terdekat dari lokasi Anda: ${nearest.name} (~${minDist.toFixed(1)} km).`);
        } else {
          setLocationMessage("Koordinat cabang belum tersedia.");
        }
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        if (err.code === err.PERMISSION_DENIED) {
          setLocationMessage("Izin lokasi ditolak. Aktifkan izin lokasi di browser Anda atau pilih cabang secara manual.");
        } else {
          setLocationMessage("Lokasi tidak dapat dideteksi saat ini. Coba lagi atau pilih cabang secara manual.");
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  };

  const update = (key: keyof FormValues, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const validate = (): FormErrors => {
    const next: FormErrors = {};
    if (!form.branch_code) next.branch_code = "Pilih cabang tujuan.";
    if (!form.service_id) next.service_id = "Pilih layanan yang akan dibooking.";
    if (!form.booking_date) next.booking_date = "Pilih tanggal kedatangan.";
    else if (form.booking_date < toDateInputValue()) next.booking_date = "Tanggal booking tidak boleh berada di masa lalu.";
    if (!form.booking_time) next.booking_time = "Pilih waktu kedatangan.";
    if (form.customer_name.trim().length < 2) next.customer_name = "Nama minimal 2 karakter.";
    const phone = form.phone.replace(/[\s()-]/g, "");
    if (!/^(?:\+62|62|0)8[1-9]\d{6,10}$/.test(phone)) next.phone = "Masukkan nomor ponsel Indonesia yang valid, contoh 081234567890.";
    return next;
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const validation = validate();
    setErrors(validation);
    if (Object.keys(validation).length) {
      document.getElementById(`booking-${Object.keys(validation)[0]}`)?.focus();
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await api.createBooking({
        branch_code: form.branch_code,
        service_id: form.service_id,
        customer_name: form.customer_name.trim(),
        phone: form.phone.replace(/[\s()-]/g, ""),
        booking_date: form.booking_date,
        booking_time: form.booking_time,
      });
      setBooking(result);
      window.setTimeout(() => document.getElementById("booking-success")?.focus(), 50);
    } catch (error) {
      setSubmitError(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  if (booking) {
    const shortCode = String(booking.id).slice(0, 8).toUpperCase();
    const watermarkText = `RAJA EMAS INDONESIA · #${shortCode} · ${booking.booking_date}`;
    const qrPayload = `REI-BOOKING|${booking.id}|${booking.booking_date}|${booking.booking_time}|${booking.phone}`;

    return (
      <PublicShell bookingMode>
        <div className="min-h-[calc(100dvh-150px)] bg-[#FBFBFE] px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
          <Card id="booking-success" tabIndex={-1} className="mx-auto w-full max-w-2xl overflow-hidden rounded-3xl border border-purple-100/80 shadow-[0_24px_60px_-20px_rgba(25,15,46,0.22)] focus:outline-none">
            <div className="relative overflow-hidden bg-gradient-to-br from-[#190F2E] via-[#1F1338] to-[#241442] px-6 py-9 text-center text-white sm:px-10">
              <div className="pointer-events-none absolute -top-16 -right-16 h-40 w-40 rounded-full bg-[#E5A93C]/15 blur-3xl" />
              <span className="relative mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-[#E5A93C]/40 bg-[#E5A93C]/15 text-2xl text-[#E5A93C]">
                <Icon name="circleCheck" size="xl" />
              </span>
              <p className="relative mt-5 text-xs font-extrabold uppercase tracking-[0.2em] text-[#E5A93C]">Booking berhasil</p>
              <h1 className="relative mt-2 text-2xl font-black sm:text-3xl">Jadwal Anda sudah tercatat</h1>
              <p className="relative mx-auto mt-2.5 max-w-md text-sm font-medium leading-relaxed text-purple-100/80">
                Simpan detail berikut dan datang tepat waktu. Petugas akan memvalidasi booking langsung di sistem saat Anda tiba.
              </p>
            </div>
            <div className="bg-white p-6 sm:p-8">
              <div className="relative overflow-hidden rounded-2xl border border-purple-200/80 bg-[#F5F3FF]/60 p-5">
                {/* Anti-tamper watermark layer */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 select-none overflow-hidden"
                >
                  <div
                    className="absolute inset-0 bg-center bg-no-repeat opacity-[0.045]"
                    style={{ backgroundImage: 'url("/logo-rei-2.png")', backgroundSize: "190px" }}
                  />
                  <div className="absolute -inset-12 flex -rotate-12 flex-col justify-around gap-5 opacity-[0.08]">
                    {[0, 1, 2, 3].map((row) => (
                      <p key={row} className="whitespace-nowrap text-center text-[11px] font-black uppercase tracking-[0.25em] text-[#190F2E]">
                        {watermarkText} &nbsp;&nbsp; {watermarkText}
                      </p>
                    ))}
                  </div>
                </div>

                <div className="relative z-10">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-200/60 pb-3">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-700">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                      Terverifikasi Sistem · {liveTime || "WIB"}
                    </span>
                    {selectedBranch ? (
                      <span className="rounded-full border border-[#E5A93C]/50 bg-[#FEF8EB] px-3 py-0.5 text-xs font-extrabold text-[#190F2E]">
                        {selectedBranch.name}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <p className="text-[10px] font-black uppercase tracking-[0.18em] text-purple-900/60">Layanan</p>
                      <p className="mt-1 text-lg font-black text-[#1E1035]">{booking.service.name}</p>
                      <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
                        <div className="flex gap-3"><Icon name="calendarDays" className="mt-0.5 text-[#7C3AED]" /><div><p className="text-xs text-slate-500">Tanggal</p><p className="text-sm font-extrabold text-[#1E1035]">{formatDate(booking.booking_date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p></div></div>
                        <div className="flex gap-3"><Icon name="clock" className="mt-0.5 text-[#7C3AED]" /><div><p className="text-xs text-slate-500">Waktu</p><p className="text-sm font-extrabold text-[#1E1035]">{booking.booking_time} WIB</p></div></div>
                        <div className="flex gap-3"><Icon name="user" className="mt-0.5 text-[#7C3AED]" /><div><p className="text-xs text-slate-500">Nama</p><p className="text-sm font-extrabold text-[#1E1035]">{booking.customer_name}</p></div></div>
                        <div className="flex gap-3"><Icon name="phone" className="mt-0.5 text-[#7C3AED]" /><div><p className="text-xs text-slate-500">Nomor ponsel</p><p className="text-sm font-extrabold text-[#1E1035]">{booking.phone}</p></div></div>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-center rounded-2xl border border-[#FDE2A7] bg-white p-2.5 shadow-sm">
                      <QRCodeSVG value={qrPayload} size={88} level="M" bgColor="#ffffff" fgColor="#190F2E" />
                      <span className="mt-1.5 text-[9px] font-extrabold uppercase tracking-wider text-slate-500">Validasi Petugas</span>
                    </div>
                  </div>

                  <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-purple-200/70 pt-3.5 text-xs">
                    <div>
                      <span className="text-slate-500">Kode booking</span>
                      <p className="font-mono text-[10px] text-slate-400">ID: {String(booking.id)}</p>
                    </div>
                    <strong className="rounded-lg bg-[#190F2E] px-3 py-1.5 font-mono text-sm font-black tracking-wider text-[#E5A93C]">#{shortCode}</strong>
                  </div>
                </div>
              </div>
              <div className="mt-4 rounded-xl border border-[#FDE2A7] bg-[#FEF8EB] px-4 py-3 text-xs font-medium leading-relaxed text-amber-900">
                Bukti ini hanya berlaku <strong>1x kedatangan</strong> sesuai jadwal dan wajib tervalidasi di sistem cabang (tangkapan layar yang diubah/kedaluwarsa tidak berlaku). Datang sekitar 10 menit sebelum jadwal.
              </div>
              <div className="mt-6 flex flex-col gap-2 sm:flex-row">
                <Button variant="outline" icon="plus" onClick={() => { setBooking(null); setForm((current) => ({ ...current, customer_name: "", phone: "" })); }}>Buat booking lain</Button>
              </div>
            </div>
          </Card>
        </div>
      </PublicShell>
    );
  }

  const selectedDistance = selectedBranch ? branchDistances.get(selectedBranch.code) : undefined;

  return (
    <PublicShell bookingMode>
      <div className="bg-[#FBFBFE]">
        {/* Hero Header */}
        <section className="relative overflow-hidden bg-gradient-to-b from-[#190F2E] via-[#1F1338] to-[#241442] px-4 pt-10 pb-20 text-white sm:px-6 sm:pt-12 sm:pb-24 lg:px-8">
          <div className="pointer-events-none absolute -top-24 -left-24 h-72 w-72 rounded-full bg-purple-600/20 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-24 right-0 h-80 w-80 rounded-full bg-[#E5A93C]/10 blur-3xl" />
          <div className="relative mx-auto max-w-5xl text-center">
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-purple-400/30 bg-purple-900/50 px-3.5 py-1.5 text-xs font-semibold text-purple-100">
              <Icon name="calendarCheck" className="text-[#E5A93C]" />
              Reservasi Waktu Layanan
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
              Booking Antrian <span className="text-[#E5A93C]">Raja Emas</span>
            </h1>
            <p className="mx-auto mt-3 max-w-xl text-sm font-medium leading-relaxed text-purple-100/80 sm:text-base">
              Cek cabang terdekat dari lokasi Anda, pilih layanan, dan tentukan jadwal kedatangan agar tidak perlu menunggu lama.
            </p>
          </div>
        </section>

        {/* Main Content overlapping hero */}
        <div className="relative z-10 mx-auto -mt-12 max-w-6xl px-4 pb-14 sm:px-6 lg:px-8">
          <div className="grid items-start gap-6 lg:grid-cols-[1.25fr_0.75fr]">
            <Card className="overflow-hidden rounded-3xl border border-purple-100/80 bg-white shadow-[0_18px_45px_-15px_rgba(30,16,53,0.12)]">
              <div className="border-b border-purple-100/80 bg-[#F5F3FF]/60 px-6 py-4 sm:px-8">
                <h2 className="text-base font-extrabold text-[#1E1035]">Formulir Reservasi</h2>
                <p className="mt-0.5 text-xs font-medium text-slate-500">Lengkapi data di bawah ini untuk mendapatkan jadwal antrian.</p>
              </div>
              <div className="p-6 sm:p-8">
                {loadingBranches ? <LoadingState label="Memuat daftar cabang..." /> : loadError ? <ErrorState error={loadError} onRetry={() => void loadBranches()} /> : !branches.length ? <EmptyState icon="store" title="Belum ada cabang tersedia" description="Booking belum dapat dibuat karena belum ada cabang aktif." /> : (
                  <form onSubmit={submit} noValidate className="space-y-6">
                    <div className="space-y-3 rounded-2xl border border-purple-200/70 bg-[#F5F3FF]/50 p-4 sm:p-5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <span className="text-xs font-extrabold uppercase tracking-wider text-[#1E1035]">1. Cabang Tujuan</span>
                          {!selectedBranch && !showBranchList ? (
                            <p className="mt-1 text-xs font-medium text-slate-600">Cek cabang terdekat dari lokasi Anda terlebih dahulu.</p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          disabled={locating}
                          onClick={findNearestBranch}
                          className={cx(
                            "inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition-all disabled:opacity-60",
                            selectedBranch
                              ? "border border-purple-200 bg-white text-[#190F2E] hover:border-[#E5A93C] hover:bg-[#FEF8EB]"
                              : "bg-gradient-to-r from-[#E5A93C] to-amber-500 text-[#190F2E] shadow-sm hover:from-amber-400 hover:to-[#E5A93C]",
                          )}
                        >
                          <Icon name={locating ? "spinner" : "location"} spin={locating} />
                          {locating ? "Mendeteksi lokasi..." : "Cek cabang terdekat"}
                        </button>
                      </div>
                      {locationMessage ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/80 px-3 py-2">
                          <p className="text-xs font-semibold text-[#190F2E]">{locationMessage}</p>
                          {!showBranchList && !selectedBranch ? (
                            <button type="button" onClick={() => setShowBranchList(true)} className="text-xs font-extrabold text-[#7C3AED] underline underline-offset-2">
                              Pilih cabang manual
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                      {showBranchList ? (
                        <Field label="Pilih cabang" htmlFor="booking-branch_code" required error={errors.branch_code}>
                          <Select id="booking-branch_code" value={form.branch_code} onChange={(event) => update("branch_code", event.target.value)} aria-invalid={Boolean(errors.branch_code)} required>
                            <option value="">Pilih cabang</option>
                            {sortedBranches.map((branch) => {
                              const dist = branchDistances.get(branch.code);
                              return (
                                <option key={branch.id} value={branch.code}>
                                  {branch.name}{dist != null ? ` (~${dist.toFixed(1)} km)` : ""}
                                </option>
                              );
                            })}
                          </Select>
                        </Field>
                      ) : null}
                      {selectedBranch ? (
                        <div className="rounded-xl border border-[#FDE2A7] bg-white px-4 py-3 text-xs shadow-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-sm font-extrabold text-[#1E1035]">{selectedBranch.name}</p>
                            {selectedDistance != null ? (
                              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-700">
                                ~{selectedDistance.toFixed(1)} km dari Anda
                              </span>
                            ) : null}
                          </div>
                          {selectedBranch.address ? <p className="mt-1.5 leading-relaxed text-slate-600">{selectedBranch.address}</p> : null}
                          <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] font-semibold text-slate-500">
                            {selectedBranch.hours ? <span>{selectedBranch.hours}</span> : null}
                            {selectedBranch.map_link ? (
                              <a href={selectedBranch.map_link} target="_blank" rel="noopener noreferrer" className="font-extrabold text-[#7C3AED] underline underline-offset-2 hover:text-[#190F2E]">
                                Lihat di Google Maps
                              </a>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>

                    {!form.branch_code ? (
                      <div className="rounded-2xl border border-dashed border-purple-200 bg-[#FBFBFE] px-4 py-6 text-center text-xs font-medium text-slate-600">
                        Silakan klik <strong className="font-extrabold text-[#190F2E]">Cek cabang terdekat</strong> terlebih dahulu untuk mendeteksi cabang dan melihat layanan yang tersedia.
                      </div>
                    ) : loadingServices ? <LoadingState label="Memuat layanan cabang..." /> : !services.length ? (
                      <EmptyState icon="calendarDays" title="Belum ada layanan tersedia" description="Cabang ini belum memiliki layanan aktif." />
                    ) : (
                      <>
                        <div className="space-y-5">
                          <p className="text-xs font-extrabold uppercase tracking-wider text-[#1E1035]">2. Layanan &amp; Jadwal Kedatangan</p>
                          <Field label="Pilih layanan" htmlFor="booking-service_id" required error={errors.service_id} hint="Durasi perkiraan waktu layanan untuk setiap pilihan.">
                            <Select id="booking-service_id" value={form.service_id} onChange={(event) => update("service_id", event.target.value)} aria-invalid={Boolean(errors.service_id)} required><option value="">Pilih layanan</option>{services.map((service) => <option key={service.id} value={service.id}>{service.code} — {service.name} (± {service.avg_duration_minutes} menit)</option>)}</Select>
                          </Field>
                          <div className="grid gap-5 sm:grid-cols-2"><Field label="Tanggal kedatangan" htmlFor="booking-booking_date" required error={errors.booking_date}><Input id="booking-booking_date" type="date" min={toDateInputValue()} value={form.booking_date} onChange={(event) => update("booking_date", event.target.value)} aria-invalid={Boolean(errors.booking_date)} required /></Field><Field label="Waktu kedatangan" htmlFor="booking-booking_time" required error={errors.booking_time} hint="Gunakan waktu setempat (WIB)."><Input id="booking-booking_time" type="time" value={form.booking_time} onChange={(event) => update("booking_time", event.target.value)} aria-invalid={Boolean(errors.booking_time)} required /></Field></div>
                          <Field label="Nama lengkap" htmlFor="booking-customer_name" required error={errors.customer_name}><Input id="booking-customer_name" value={form.customer_name} onChange={(event) => update("customer_name", event.target.value)} placeholder="Nama sesuai identitas" autoComplete="name" maxLength={100} aria-invalid={Boolean(errors.customer_name)} required /></Field>
                          <Field label="Nomor ponsel" htmlFor="booking-phone" required error={errors.phone} hint="Nomor digunakan untuk validasi booking dan pengingat bila layanan telah mengaktifkannya."><Input id="booking-phone" type="tel" inputMode="tel" value={form.phone} onChange={(event) => update("phone", event.target.value)} placeholder="081234567890" autoComplete="tel" maxLength={20} aria-invalid={Boolean(errors.phone)} required /></Field>
                        </div>
                        {submitError ? <Alert tone="danger" title="Booking belum berhasil">{submitError}</Alert> : null}
                        <div className="rounded-xl border border-purple-100 bg-[#F5F3FF]/50 p-4"><label className="flex items-start gap-3 text-xs leading-relaxed text-slate-600"><input type="checkbox" required className="mt-0.5 h-4 w-4 rounded border-purple-200 accent-[#7C3AED]" />Saya menyetujui penggunaan nama dan nomor WhatsApp untuk mengelola booking serta menerima konfirmasi dan pengingat terkait jadwal ini.</label></div>
                        <button
                          type="submit"
                          disabled={submitting}
                          className="inline-flex w-full items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-[#190F2E] to-[#241442] px-6 py-3.5 text-sm font-extrabold text-white shadow-lg transition-all hover:from-[#241442] hover:to-[#371f76] disabled:opacity-60"
                        >
                          <Icon name={submitting ? "spinner" : "calendarCheck"} spin={submitting} className="text-[#E5A93C]" />
                          {submitting ? "Menyimpan booking..." : "Konfirmasi Booking"}
                        </button>
                      </>
                    )}
                  </form>
                )}
              </div>
            </Card>
            <aside className="space-y-5">
              <Card className="rounded-3xl border border-purple-100/80 bg-white p-6 shadow-[0_4px_20px_-2px_rgba(30,16,53,0.05)]">
                <h2 className="text-base font-black text-[#1E1035]">Sebelum datang</h2>
                <ol className="mt-5 space-y-5">
                  {[
                    { icon: "calendarCheck" as const, title: "Pilih jadwal", text: "Pastikan tanggal dan waktu sesuai dengan rencana Anda." },
                    { icon: "clock" as const, title: "Datang lebih awal", text: "Tiba sekitar 10 menit sebelum jadwal untuk proses validasi." },
                    { icon: "idCard" as const, title: "Siapkan identitas", text: "Sebutkan nama dan kode booking kepada petugas." },
                  ].map((item, index) => (
                    <li key={item.title} className="flex gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-purple-200/70 bg-[#F5F3FF] text-[#7C3AED]">
                        <Icon name={item.icon} />
                      </span>
                      <div>
                        <p className="text-sm font-extrabold text-[#1E1035]">{index + 1}. {item.title}</p>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600">{item.text}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </Card>
              <Card className="relative overflow-hidden rounded-3xl border border-purple-800/40 bg-gradient-to-br from-[#190F2E] via-[#1F1338] to-[#241442] p-6 text-white shadow-lg">
                <div className="pointer-events-none absolute -top-10 -right-10 h-28 w-28 rounded-full bg-[#E5A93C]/15 blur-2xl" />
                <span className="relative flex h-11 w-11 items-center justify-center rounded-xl border border-[#E5A93C]/30 bg-[#E5A93C]/15 text-[#E5A93C]">
                  <Icon name="whatsapp" size="lg" />
                </span>
                <h2 className="relative mt-4 text-base font-black">Tidak perlu chat ulang</h2>
                <p className="relative mt-2 text-xs font-medium leading-relaxed text-purple-100/80">
                  Booking tidak memerlukan konfirmasi manual lewat WhatsApp. Cukup simpan detail booking dan tunjukkan kode kepada petugas saat kedatangan.
                </p>
              </Card>
              <div className="rounded-2xl border border-[#FDE2A7] bg-[#FEF8EB] px-4 py-3.5 text-xs font-medium leading-relaxed text-amber-900">
                Kuota jadwal mengikuti pengaturan layanan cabang. Bila jadwal penuh, pilih waktu lain atau ambil nomor antrian langsung di cabang.
              </div>
            </aside>
          </div>
        </div>
      </div>
    </PublicShell>
  );
}
