"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import PublicShell from "@/components/public-shell";
import { Icon } from "@/components/icon";
import { Alert, Button, Card, ConnectionBadge, ErrorState, LoadingState, cx } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage, formatBranchDisplayName, formatDateTime } from "@/lib/format";
import type { KioskTicketReceipt, Service } from "@/lib/types";
import { useQueueSocket } from "@/lib/ws";

export default function KioskPage() {
  const [branchCode, setBranchCode] = useState("PUSAT");
  const [branchReady, setBranchReady] = useState(false);
  const [services, setServices] = useState<Service[]>([]);
  const [branchLabel, setBranchLabel] = useState<string>("");
  const [loadingServices, setLoadingServices] = useState(true);
  const [servicesError, setServicesError] = useState<unknown>(null);
  const [ticketError, setTicketError] = useState<string | null>(null);
  const [issuedTicket, setIssuedTicket] = useState<KioskTicketReceipt | null>(null);
  const [issuingServiceId, setIssuingServiceId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [lookupFound, setLookupFound] = useState(false);
  const [online, setOnline] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);

  const loadServices = useCallback(async () => {
    setLoadingServices(true);
    setServicesError(null);
    try {
      const display = await api.display(branchCode);
      setBranchLabel(display.branch.name);
      setServices(display.services.filter((service) => service.active));
    } catch (error) {
      setServicesError(error);
    } finally {
      setLoadingServices(false);
    }
  }, [branchCode]);

  useEffect(() => {
    const requestedBranch = new URLSearchParams(window.location.search).get("branch")?.toUpperCase();
    if (requestedBranch) setBranchCode(requestedBranch);
    setBranchReady(true);
    const onPopState = () => {
      const nextBranch = new URLSearchParams(window.location.search).get("branch")?.toUpperCase();
      setBranchCode(nextBranch || "PUSAT");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!branchReady) return;
    setIssuedTicket(null);
    void loadServices();
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    setOnline(navigator.onLine);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [branchReady, branchCode, loadServices]);

  const socketStatus = useQueueSocket(
    branchReady ? `display.${branchCode}` : null,
    () => {
      // keep realtime connection badge live
    },
    { pollInterval: 30000, fallback: async () => undefined },
  );

  useEffect(() => {
    if (!branchReady) {
      setLookupFound(false);
      return;
    }
    const digits = customerPhone.replace(/\D/g, "");
    if (digits.length < 8) {
      setLookupFound(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.kioskCustomerLookup(digits, branchCode);
        if (cancelled) return;
        if (res.found && res.customer_name) {
          setCustomerName(res.customer_name);
          setLookupFound(true);
        } else {
          setLookupFound(false);
        }
      } catch {
        if (!cancelled) setLookupFound(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customerPhone, branchCode, branchReady]);

  const takeTicket = async (service: Service) => {
    if (!online) return;
    const trimmedName = customerName.trim();
    const trimmedPhone = customerPhone.trim();
    if (!trimmedName) {
      setTicketError("Masukkan nama lengkap terlebih dahulu.");
      return;
    }
    if (trimmedPhone.replace(/\D/g, "").length < 8) {
      setTicketError("Masukkan nomor HP yang valid (minimal 8 digit).");
      return;
    }
    setIssuingServiceId(String(service.id));
    setTicketError(null);
    try {
      setIssuedTicket(await api.createKioskTicket(service.id, branchCode, trimmedName, trimmedPhone));
      setCustomerName("");
      setCustomerPhone("");
      setLookupFound(false);
    } catch (error) {
      setTicketError(errorMessage(error));
    } finally {
      setIssuingServiceId(null);
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      // Ignore browser fullscreen restrictions
    }
  };

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const branchName = formatBranchDisplayName(branchLabel || branchCode);

  return (
    <PublicShell kioskMode>
      <div className="kiosk-bg kiosk-page text-white">
        <section className="kiosk-layout">
          <div className="kiosk-heading">
            <div className="min-w-0">
              <p className="text-[11px] font-extrabold uppercase tracking-[0.16em] text-gold">{branchName}</p>
              <h1 className="mt-1 text-2xl font-black tracking-tight text-white sm:text-3xl">Ambil nomor antrian</h1>
              <p className="mt-1 text-sm font-semibold text-slate-300">
                Masukkan nomor HP &amp; nama, pilih transaksi, lalu cetak tiket. Link live tracking otomatis dikirim ke WhatsApp jika nomor aktif.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              <ConnectionBadge status={socketStatus} />
              <span className={cx("inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-extrabold", online ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-200" : "border-amber-400/30 bg-amber-500/15 text-amber-200")}>
                <Icon name={online ? "wifi" : "warning"} />
                {online ? "Online" : "Offline"}
              </span>
              <Button
                variant="outline"
                size="icon"
                icon={fullscreen ? "compress" : "expand"}
                onClick={() => void toggleFullscreen()}
                className="border-white/15 bg-white/[0.08] text-white hover:bg-white/15"
                aria-label={fullscreen ? "Keluar dari layar penuh" : "Tampilkan layar penuh"}
                title={fullscreen ? "Keluar layar penuh" : "Layar penuh"}
              />
            </div>
          </div>

          <div className="mx-auto w-full max-w-4xl">
            <Card className="kiosk-service-panel overflow-hidden border border-gold/35 bg-white/[0.97] text-ink shadow-[0_24px_60px_-20px_rgba(0,0,0,0.75),0_0_0_1px_rgba(212,175,55,0.15)]">
              <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-gradient-to-r from-[#281463] to-[#371f76] px-5 py-3.5 text-white">
                <div>
                  <h2 className="font-black text-white">Ambil &amp; Cetak Tiket Antrian</h2>
                  <p className="text-xs font-semibold text-slate-300">Isi data diri lalu pilih jenis transaksi di bawah ini</p>
                </div>
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-gold/25 bg-gold/15 text-gold">
                  <Icon name="ticket" size="lg" />
                </span>
              </div>
              <div className="kiosk-service-content" aria-live="polite">
                {!issuedTicket ? (
                  <div className="space-y-2.5 rounded-xl border border-line bg-slate-50/90 p-4">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">1. Informasi pelanggan</p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-extrabold text-ink">
                          Nomor HP / WhatsApp <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="tel"
                          required
                          value={customerPhone}
                          onChange={(e) => setCustomerPhone(e.target.value)}
                          placeholder="08123456789"
                          className="w-full rounded-xl border border-line bg-white px-3.5 py-2.5 text-sm font-black focus:border-brand focus:outline-none"
                        />
                        {lookupFound ? (
                          <p className="mt-1 text-[11px] font-bold text-emerald-700">Nomor sudah terdaftar — nama otomatis terisi.</p>
                        ) : (
                          <p className="mt-1 text-[11px] text-muted">Jika tidak ada WhatsApp, tiket tetap dapat dicetak.</p>
                        )}
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-extrabold text-ink">
                          Nama lengkap <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="text"
                          required
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          placeholder="Masukkan nama"
                          className="w-full rounded-xl border border-line bg-white px-3.5 py-2.5 text-sm font-black focus:border-brand focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ) : null}

                {issuedTicket ? (
                  <div className="kiosk-ticket-success">
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                      <Icon name="circleCheck" size="lg" />
                    </span>
                    <p className="mt-2 text-sm font-extrabold text-emerald-700">Tiket berhasil dibuat</p>
                    <p className="mt-1 text-xs font-semibold text-muted">{issuedTicket.service_name}</p>
                    <p className="kiosk-ticket-code">{issuedTicket.ticket_code}</p>
                    <p className="max-w-md text-center text-xs text-muted">
                      Tiket siap dicetak. Link live tracking otomatis dikirim ke WhatsApp{" "}
                      <span className="font-bold text-ink">{issuedTicket.phone}</span> (jika terdaftar di WA).
                    </p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      <Button icon="print" size="lg" onClick={() => window.print()}>
                        Cetak tiket
                      </Button>
                      <Button variant="outline" size="lg" onClick={() => setIssuedTicket(null)}>
                        Ambil nomor lagi
                      </Button>
                    </div>
                    <Link
                      href={
                        process.env.NEXT_PUBLIC_TRACKING_BASE_URL
                          ? `${process.env.NEXT_PUBLIC_TRACKING_BASE_URL.replace(/\/+$/, "")}/t/${encodeURIComponent(issuedTicket.token)}`
                          : `/t/${encodeURIComponent(issuedTicket.token)}`
                      }
                      className="mt-3 text-xs font-extrabold text-brand underline underline-offset-2"
                    >
                      Buka live tracking antrian
                    </Link>
                  </div>
                ) : loadingServices ? (
                  <LoadingState label="Memuat layanan..." />
                ) : servicesError ? (
                  <ErrorState error={servicesError} onRetry={() => void loadServices()} />
                ) : services.length ? (
                  <div className="space-y-2">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">2. Pilih transaksi</p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {services.map((service) => (
                        <button
                          key={service.id}
                          type="button"
                          disabled={!online || Boolean(issuingServiceId)}
                          onClick={() => void takeTicket(service)}
                          className="kiosk-service-button"
                        >
                          <span className="kiosk-service-code">
                            {issuingServiceId === String(service.id) ? <Icon name="spinner" spin /> : service.code}
                          </span>
                          <span className="min-w-0 flex-1 text-left">
                            <span className="block text-sm font-extrabold leading-snug text-ink">{service.name}</span>
                            <span className="mt-1 block text-[11px] font-semibold text-muted">± {service.avg_duration_minutes} menit</span>
                          </span>
                          <Icon name="chevronRight" className="text-brand" />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="m-auto text-center">
                    <Icon name="store" className="text-2xl text-slate-400" />
                    <p className="mt-2 font-extrabold text-ink">Belum ada layanan aktif</p>
                    <p className="mt-1 text-xs text-muted">Hubungi petugas untuk mengaktifkan layanan.</p>
                  </div>
                )}

                {ticketError ? <Alert tone="danger" className="mt-3">{ticketError}</Alert> : null}
              </div>
              {!issuedTicket ? (
                <p className="border-t border-line bg-slate-50/70 px-5 py-2.5 text-center text-xs font-semibold text-muted">
                  Isi <span className="font-extrabold text-ink">Nomor HP &amp; Nama</span>, lalu pilih transaksi untuk mencetak nomor antrian.
                </p>
              ) : null}
            </Card>
          </div>
        </section>

        {issuedTicket ? (
          <div className="print-ticket kiosk-print-ticket hidden rounded-xl bg-white p-5 text-center text-black">
            <p className="text-xs font-extrabold uppercase tracking-[0.16em]">Raja Emas Indonesia</p>
            <p className="mt-1 text-xs">{issuedTicket.branch_name}</p>
            {issuedTicket.customer_name ? <p className="mt-1 text-xs font-semibold text-ink">{issuedTicket.customer_name}</p> : null}
            {issuedTicket.phone ? <p className="mt-1 text-xs text-muted">{issuedTicket.phone}</p> : null}
            <div className="my-4 border-y border-dashed border-slate-400 py-4">
              <p className="text-xs font-bold uppercase tracking-wider">Nomor antrian</p>
              <p className="mt-1 text-5xl font-black">{issuedTicket.ticket_code}</p>
            </div>
            <p className="text-base font-extrabold">{issuedTicket.service_name}</p>
            <p className="mt-2 text-xs">{formatDateTime(issuedTicket.queued_at)}</p>
            <p className="mt-4 border-t border-slate-300 pt-3 text-xs">Mohon menunggu nomor dipanggil di layar.</p>
          </div>
        ) : null}
      </div>
    </PublicShell>
  );
}
