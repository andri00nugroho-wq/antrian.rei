"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import PublicShell from "@/components/public-shell";
import { Icon } from "@/components/icon";
import { Alert, Button, Card, ConnectionBadge, ErrorState, LoadingState, cx } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage, formatBranchDisplayName, formatDateTime } from "@/lib/format";
import type { KioskQr, KioskTicketReceipt, Service } from "@/lib/types";
import { useQueueSocket } from "@/lib/ws";

export default function KioskPage() {
  const [branchCode, setBranchCode] = useState("PUSAT");
  const [branchReady, setBranchReady] = useState(false);
  const [services, setServices] = useState<Service[]>([]);
  const [branchLabel, setBranchLabel] = useState<string>("");
  const [qr, setQr] = useState<KioskQr | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [loadingServices, setLoadingServices] = useState(true);
  const [loadingQr, setLoadingQr] = useState(true);
  const [servicesError, setServicesError] = useState<unknown>(null);
  const [qrError, setQrError] = useState<unknown>(null);
  const [ticketError, setTicketError] = useState<string | null>(null);
  const [issuedTicket, setIssuedTicket] = useState<KioskTicketReceipt | null>(null);
  const [issuingServiceId, setIssuingServiceId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [lookupFound, setLookupFound] = useState(false);
  const [online, setOnline] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const qrRequest = useRef<Promise<void> | null>(null);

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

  const refreshQr = useCallback(async () => {
    if (qrRequest.current) return qrRequest.current;
    setLoadingQr(true);
    setQrError(null);
    const request = api.kioskQr("kiosk-1", branchCode).then((value) => {
      setQr(value);
    }).catch((error) => setQrError(error)).finally(() => {
      setLoadingQr(false);
      qrRequest.current = null;
    });
    qrRequest.current = request;
    return request;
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
    setQr(null);
    setIssuedTicket(null);
    void loadServices();
    void refreshQr();
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    setOnline(navigator.onLine);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [branchReady, branchCode, loadServices, refreshQr]);

  useEffect(() => {
    if (!qr) return;
    const update = () => {
      const seconds = Math.max(0, Math.ceil((new Date(qr.expires_at).getTime() - Date.now()) / 1000));
      setRemaining(seconds);
      if (seconds === 0) void refreshQr();
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [qr, refreshQr]);

  const socketStatus = useQueueSocket<Partial<KioskQr>>(
    branchReady ? `kiosk.${branchCode}.kiosk-1` : null,
    (message) => {
      if (message.event === "qr.refresh") {
        if (message.data?.token && message.data.qr_payload && message.data.expires_at) setQr(message.data as KioskQr);
        else void refreshQr();
      }
    },
    { pollInterval: 30000, fallback: async () => { if (!qr || remaining === 0) await refreshQr(); } },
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
    const timer = window.setTimeout(() => {
      void api
        .kioskCustomerLookup(digits, branchCode)
        .then((result) => {
          if (cancelled) return;
          if (result.found && result.customer_name) {
            setLookupFound(true);
            setCustomerName((current) => (current.trim() ? current : result.customer_name ?? ""));
          } else {
            setLookupFound(false);
          }
        })
        .catch(() => {
          if (!cancelled) setLookupFound(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customerPhone, branchCode, branchReady]);

  const takeTicket = async (service: Service) => {
    if (issuingServiceId) return;
    const trimmedName = customerName.trim();
    const trimmedPhone = customerPhone.trim();
    if (trimmedName.length < 2) {
      setTicketError("Masukkan nama lengkap pelanggan terlebih dahulu.");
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

  const countdown = remaining == null ? "--:--" : `${String(Math.floor(remaining / 60)).padStart(2, "0")}:${String(remaining % 60).padStart(2, "0")}`;
  const branchName = formatBranchDisplayName(qr?.branch.name || branchLabel || branchCode);

  return (
    <PublicShell kioskMode>
      <div className="kiosk-bg kiosk-page text-white">
        <section className="kiosk-layout">
          <div className="kiosk-heading">
            <div className="min-w-0">
              <p className="text-[11px] font-extrabold uppercase tracking-[0.16em] text-gold">{branchName}</p>
              <h1 className="mt-1 text-2xl font-black tracking-tight text-white sm:text-3xl">Ambil nomor antrian</h1>
              <p className="mt-1 text-sm font-semibold text-slate-300">Pindai QR untuk tiket digital atau pilih layanan untuk mencetak tiket.</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              <ConnectionBadge status={socketStatus} />
              <span className={cx("inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-extrabold", online ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-200" : "border-amber-400/30 bg-amber-500/15 text-amber-200")}><Icon name={online ? "wifi" : "warning"} />{online ? "Online" : "Offline"}</span>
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

          <div className="kiosk-grid">
            <Card className="kiosk-qr-panel overflow-hidden border border-white/15 bg-gradient-to-b from-[#281463]/95 via-[#1c0d47]/95 to-[#130733]/98 text-white shadow-[0_24px_60px_-20px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.12)]">
              <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-gradient-to-r from-[#371f76]/95 to-[#241257]/90 px-5 py-3">
                <div><h2 className="font-black text-white">Tiket digital</h2><p className="text-xs font-semibold text-slate-300">Pindai dengan kamera ponsel</p></div>
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-gold/25 bg-gold/15 text-gold shadow-sm"><Icon name="qrcode" size="lg" /></span>
              </div>
              <div className="kiosk-qr-content">
                {loadingQr && !qr ? <LoadingState label="Menyiapkan QR..." /> : qrError && !qr ? (
                  errorMessage(qrError).toLowerCase().includes("belum dikonfigurasi") ? (
                    <div className="m-auto max-w-xs text-center">
                      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-gold/25 bg-gold/15 text-gold"><Icon name="qrcode" size="lg" /></span>
                      <p className="mt-3 text-sm font-black text-white">QR WhatsApp belum tersedia</p>
                      <p className="mt-1 text-xs leading-relaxed text-slate-300">Silakan ambil tiket cetak dengan mengisi Nomor HP &amp; Nama di sebelah kanan.</p>
                    </div>
                  ) : <ErrorState error={qrError} onRetry={() => void refreshQr()} />
                ) : qr ? (
                  <>
                    <figure className="kiosk-qr-code rounded-2xl border-2 border-gold/45 bg-white p-3 shadow-[0_14px_34px_-12px_rgba(212,175,55,0.45)]" role="img" aria-label={`QR kiosk ${qr.kiosk_id}. Pindai untuk membuka tiket digital.`}>
                      <QRCodeSVG value={qr.qr_payload} size={192} level="M" marginSize={2} bgColor="#ffffff" fgColor="#0f052c" />
                    </figure>
                    <div className="text-center">
                      <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.08] px-3 py-1.5 text-xs font-extrabold text-white"><Icon name="clock" className="text-gold" />QR diperbarui <span className="tabular-nums text-gold">{countdown}</span></p>
                      <p className="mt-2 text-xs text-slate-300">Pilih layanan di WhatsApp untuk menerima tiket digital.</p>
                    </div>
                    {qrError ? <Alert tone="warning" className="text-left">QR lama masih ditampilkan. <button type="button" onClick={() => void refreshQr()} className="font-black underline">Perbarui sekarang</button></Alert> : null}
                    <Button variant="ghost" size="sm" icon="refresh" loading={loadingQr} onClick={() => void refreshQr()} className="text-slate-200 hover:bg-white/10 hover:text-white">Perbarui QR</Button>
                  </>
                ) : null}
                {!online ? <Alert tone="warning" title="Koneksi terputus">Gunakan bantuan petugas jika tiket tidak dapat dibuat.</Alert> : null}
              </div>
            </Card>

            <Card className="kiosk-service-panel overflow-hidden border border-gold/35 bg-white/[0.97] text-ink shadow-[0_24px_60px_-20px_rgba(0,0,0,0.75),0_0_0_1px_rgba(212,175,55,0.15)]">
              <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-gradient-to-r from-[#281463] to-[#371f76] px-5 py-3 text-white">
                <div><h2 className="font-black text-white">Ambil tiket cetak</h2><p className="text-xs font-semibold text-slate-300">Pilih layanan di bawah ini</p></div>
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-gold/25 bg-gold/15 text-gold"><Icon name="ticket" size="lg" /></span>
              </div>
              <div className="kiosk-service-content" aria-live="polite">
                {!issuedTicket ? (
                  <div className="space-y-2.5 rounded-xl border border-line bg-slate-50/90 p-3.5">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">1. Informasi pelanggan</p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-extrabold text-ink">Nomor HP <span className="text-red-500">*</span></label>
                        <input
                          type="tel"
                          required
                          value={customerPhone}
                          onChange={(e) => setCustomerPhone(e.target.value)}
                          placeholder="08123456789"
                          className="w-full rounded-xl border border-line bg-white px-3 py-2 text-sm font-black focus:border-brand focus:outline-none"
                        />
                        {lookupFound ? <p className="mt-1 text-[11px] font-bold text-emerald-700">Nomor sudah terdaftar — nama otomatis terisi.</p> : null}
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-extrabold text-ink">Nama lengkap <span className="text-red-500">*</span></label>
                        <input
                          type="text"
                          required
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          placeholder="Masukkan nama"
                          className="w-full rounded-xl border border-line bg-white px-3 py-2 text-sm font-black focus:border-brand focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ) : null}
                {issuedTicket ? (
                  <div className="kiosk-ticket-success">
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700"><Icon name="circleCheck" size="lg" /></span>
                    <p className="mt-2 text-sm font-extrabold text-emerald-700">Tiket berhasil dibuat</p>
                    <p className="mt-1 text-xs font-semibold text-muted">{issuedTicket.service_name}</p>
                    <p className="kiosk-ticket-code">{issuedTicket.ticket_code}</p>
                    <p className="text-xs text-muted">Tiket sudah siap dicetak.</p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      <Button icon="print" size="lg" onClick={() => window.print()}>Cetak tiket</Button>
                      <Button variant="outline" size="lg" onClick={() => setIssuedTicket(null)}>Ambil nomor lagi</Button>
                    </div>
                    <Link href={`/antrian/${encodeURIComponent(issuedTicket.token)}`} className="mt-3 text-xs font-extrabold text-brand underline underline-offset-2">Buka status antrian</Link>
                  </div>
                ) : loadingServices ? <LoadingState label="Memuat layanan..." /> : servicesError ? <ErrorState error={servicesError} onRetry={() => void loadServices()} /> : services.length ? (
                  <div className="space-y-2">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">2. Pilih layanan</p>
                    <div className="kiosk-services-list">
                      {services.map((service) => (
                        <button key={service.id} type="button" disabled={!online || Boolean(issuingServiceId)} onClick={() => void takeTicket(service)} className="kiosk-service-button">
                          <span className="kiosk-service-code">{issuingServiceId === String(service.id) ? <Icon name="spinner" spin /> : service.code}</span>
                          <span className="min-w-0 flex-1 text-left"><span className="block text-sm font-extrabold leading-snug text-ink">{service.name}</span><span className="mt-1 block text-[11px] font-semibold text-muted">± {service.avg_duration_minutes} menit</span></span>
                          <Icon name="chevronRight" className="text-brand" />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : <div className="m-auto text-center"><Icon name="store" className="text-2xl text-slate-400" /><p className="mt-2 font-extrabold text-ink">Belum ada layanan aktif</p><p className="mt-1 text-xs text-muted">Hubungi petugas untuk mengaktifkan layanan.</p></div>}
                {ticketError ? <Alert tone="danger" className="mt-3">{ticketError}</Alert> : null}
              </div>
              {!issuedTicket ? <p className="border-t border-line bg-slate-50/70 px-5 py-2.5 text-center text-xs font-semibold text-muted">Isi <span className="font-extrabold text-ink">Nomor HP & Nama</span>, lalu pilih layanan.</p> : null}
            </Card>
          </div>
        </section>

        {issuedTicket ? <div className="print-ticket kiosk-print-ticket hidden rounded-xl bg-white p-5 text-center text-black">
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
        </div> : null}
      </div>
    </PublicShell>
  );
}
