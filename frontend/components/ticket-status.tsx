"use client";

import { useCallback, useEffect, useState } from "react";
import PublicShell, { BrandMark } from "./public-shell";
import { Icon } from "./icon";
import { Alert, Button, Card, ConfirmDialog, ConnectionBadge, EmptyState, ErrorState, Field, LoadingState, Textarea, TicketBadge, cx } from "./ui";
import { ApiError, api } from "@/lib/api";
import { errorMessage, formatDateTime, minutesLabel } from "@/lib/format";
import type { TicketDetail } from "@/lib/types";
import { useQueueSocket } from "@/lib/ws";

const steps = [
  { status: "waiting", label: "Menunggu", icon: "clock" },
  { status: "called", label: "Dipanggil", icon: "bell" },
  { status: "serving", label: "Dilayani", icon: "headset" },
  { status: "completed", label: "Selesai", icon: "circleCheck" },
] as const;

export default function TicketStatus({ token }: { token: string }) {
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [submittingSurvey, setSubmittingSurvey] = useState(false);
  const [surveyError, setSurveyError] = useState<string | null>(null);
  const [surveySent, setSurveySent] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadTicket = useCallback(async (background = false) => {
    if (background) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await api.ticket(token);
      setTicket(result);
      setRating(result.satisfaction_rating ?? 0);
      setComment(result.satisfaction_comment ?? "");
      setSurveySent(Boolean(result.satisfaction_rating));
    } catch (loadError) {
      setTicket(null);
      setError(loadError);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => { void loadTicket(); }, [loadTicket]);

  const socketStatus = useQueueSocket(
    `ticket.${token}`,
    (message) => {
      if (!["connected", "pong"].includes(message.event)) void loadTicket(true);
    },
    { pollInterval: 15000, fallback: () => loadTicket(true) },
  );

  const cancelTicket = async () => {
    setCancelling(true);
    setActionError(null);
    try {
      const result = await api.cancelTicket(token);
      setTicket((current) => current ? { ...current, ...result.ticket } : current);
      setCancelOpen(false);
    } catch (cancelError) {
      setActionError(errorMessage(cancelError));
    } finally {
      setCancelling(false);
    }
  };

  const submitSurvey = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!rating) {
      setSurveyError("Pilih penilaian dari 1 sampai 5 bintang.");
      return;
    }
    setSubmittingSurvey(true);
    setSurveyError(null);
    try {
      const result = await api.surveyTicket(token, rating, comment.trim() || undefined);
      setTicket((current) => current ? { ...current, ...result } : current);
      setSurveySent(true);
    } catch (surveyFailure) {
      setSurveyError(errorMessage(surveyFailure));
    } finally {
      setSubmittingSurvey(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setActionError("Tautan tidak dapat disalin. Salin alamat dari bilah peramban Anda.");
    }
  };

  const currentStep = ticket ? ticket.status === "completed" ? 4 : ticket.status === "serving" ? 3 : ticket.status === "called" ? 2 : ticket.status === "waiting" ? 1 : 0 : 0;

  const isExpiredOrGone = error instanceof ApiError && error.status === 410
    ? true
    : Boolean(error) && (
      errorMessage(error).toLowerCase().includes("hangus")
      || errorMessage(error).toLowerCase().includes("kedaluwarsa")
    );

  return (
    <PublicShell trackingMode>
      <div className="public-pattern">
        <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
          <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><span className="text-xs font-extrabold uppercase tracking-[0.16em] text-muted">Pantauan Antrian Pelanggan</span><div className="flex flex-wrap items-center gap-2"><ConnectionBadge status={socketStatus} />{ticket ? <><Button variant="outline" size="sm" icon="print" onClick={() => window.print()}>Cetak tiket</Button><Button variant="outline" size="sm" icon={copied ? "check" : "link"} onClick={() => void copyLink()}>{copied ? "Tautan disalin" : "Salin tautan"}</Button></> : null}</div></div>

          {loading ? <Card><LoadingState label="Mencari tiket Anda..." /></Card> : error ? (
            isExpiredOrGone ? (
              <Card>
                <EmptyState
                  icon="clock"
                  title="Link Tracking Sudah Hangus"
                  description={errorMessage(error)}
                />
              </Card>
            ) : (
              <Card className="p-6"><ErrorState error={error} onRetry={() => void loadTicket()} /></Card>
            )
          ) : !ticket ? <Card><EmptyState icon="ticket" title="Tiket tidak ditemukan" description="Periksa kembali tautan yang Anda buka atau hubungi petugas di cabang." /></Card> : (
            <>
              <div className="print-ticket hidden rounded-2xl border border-ink bg-white p-8 text-center text-ink">
                <div className="flex items-center justify-center gap-3 border-b border-dashed border-line pb-5"><BrandMark className="h-11 w-11 rounded-xl" /><div className="text-left"><p className="text-xl font-black">Raja Emas Indonesia</p><p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-muted">Tiket antrian</p></div></div>
                <p className="mt-8 text-xs font-extrabold uppercase tracking-[0.2em] text-muted">Nomor antrian Anda</p>
                <p className="mt-2 text-7xl font-black tracking-tight text-brand">{ticket.ticket_code}</p>
                <p className="mt-3 text-xl font-black">{ticket.service.name}</p>
                <div className="mx-auto my-7 max-w-sm border-y border-dashed border-line py-5 text-left text-sm">
                  <div className="flex justify-between gap-5"><span className="text-muted">Tanggal</span><strong>{formatDateTime(ticket.queued_at)}</strong></div>
                  {ticket.customer_name ? <div className="mt-3 flex justify-between gap-5"><span className="text-muted">Pelanggan</span><strong className="text-right">{ticket.customer_name}</strong></div> : null}
                  <div className="mt-3 flex justify-between gap-5"><span className="text-muted">Loket</span><strong>{ticket.counter?.name ?? "Belum ditentukan"}</strong></div>
                </div>
                <p className="text-sm font-bold leading-relaxed">Tunjukkan nomor ini kepada petugas dan pantau pemanggilan di area layanan.</p>
                <p className="mt-5 break-all text-[10px] text-muted">{typeof window !== "undefined" ? window.location.href : `/antrian/${token}`}</p>
              </div>
              <Card className="overflow-hidden border-0 bg-navy text-white shadow-[0_28px_70px_-35px_rgba(15,5,44,0.7)]">
                <div className="absolute" />
                <div className="relative flex flex-col justify-between gap-5 border-b border-white/10 px-6 py-5 sm:flex-row sm:items-center sm:px-8"><div><p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-slate-400">Tiket antrian digital</p><h1 className="mt-1 text-lg font-black">{ticket.service.name}</h1><p className="mt-1 text-xs font-semibold text-slate-400">{formatDateTime(ticket.queued_at)}</p></div><TicketBadge status={ticket.status} /></div>
                <div className="relative px-6 py-9 text-center sm:px-8 sm:py-12"><p className="text-xs font-extrabold uppercase tracking-[0.22em] text-slate-400">Nomor antrian Anda</p><p className="mt-2 text-7xl font-black tracking-tight text-gold sm:text-8xl">{ticket.ticket_code}</p>{ticket.customer_name ? <p className="mt-3 text-sm font-bold text-slate-300">{ticket.customer_name}</p> : null}{refreshing ? <p className="mt-3 inline-flex items-center gap-2 text-[11px] font-bold text-slate-400"><Icon name="refresh" spin />Memperbarui status</p> : null}</div>
                <div className="relative grid gap-px overflow-hidden border-t border-white/10 bg-white/10 sm:grid-cols-3">
                  <div className="bg-navy-soft px-5 py-5 text-center"><p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Posisi antrian</p><p className="mt-1.5 text-xl font-black">{ticket.status === "waiting" ? `${ticket.position}` : "-"}{ticket.status === "waiting" ? <span className="ml-1 text-xs font-bold text-slate-400">dari {ticket.waiting_count}</span> : null}</p></div>
                  <div className="bg-navy-soft px-5 py-5 text-center"><p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Estimasi dipanggil</p><p className="mt-1.5 text-xl font-black">{ticket.status === "waiting" ? minutesLabel(ticket.estimate_minutes) : "-"}</p></div>
                  <div className="bg-navy-soft px-5 py-5 text-center"><p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Loket tujuan</p><p className="mt-1.5 text-xl font-black">{ticket.counter?.name ?? "Belum ditentukan"}</p></div>
                </div>
              </Card>

              <div aria-live="polite" className="mt-5">
                {ticket.status === "waiting" ? <Alert tone="info" title="Nomor Anda sudah terdaftar">Tetap pantau halaman ini. Estimasi dapat berubah mengikuti kondisi layanan di loket.</Alert> : null}
                {ticket.status === "called" ? <Alert tone="warning" title={`Silakan menuju ${ticket.counter?.name ?? "loket tujuan"}`}>Nomor {ticket.ticket_code} sedang dipanggil{ticket.call_count > 1 ? ` untuk panggilan ke-${ticket.call_count}` : ""}. Segera hadir di loket agar layanan dapat dimulai.</Alert> : null}
                {ticket.status === "serving" ? <Alert tone="info" title="Layanan sedang berlangsung">Petugas {ticket.counter?.name ?? "loket"} sedang melayani nomor Anda. Mohon tetap berada di area layanan.</Alert> : null}
                {ticket.status === "completed" ? <Alert tone="success" title="Layanan telah selesai">Terima kasih telah menggunakan layanan kami. Sampaikan penilaian Anda untuk membantu meningkatkan kualitas pelayanan.</Alert> : null}
                {ticket.status === "skipped" ? <Alert tone="warning" title="Nomor antrian dilewati">Hubungi petugas loket untuk mendapatkan arahan lebih lanjut. Nomor ini mungkin akan dipanggil kembali.</Alert> : null}
                {ticket.status === "cancelled" ? <Alert tone="danger" title="Tiket telah dibatalkan">Nomor antrian ini tidak dapat digunakan kembali. Silakan ambil tiket baru bila masih membutuhkan layanan.</Alert> : null}
              </div>
              {actionError ? <Alert tone="danger" className="mt-4">{actionError}</Alert> : null}

              <Card className="mt-5 p-6 sm:p-8">
                <h2 className="text-base font-black text-ink">Perjalanan layanan</h2>
                <ol className="mt-6 grid gap-4 sm:grid-cols-4">
                  {steps.map((step, index) => {
                    const complete = index + 1 < currentStep;
                    const active = index + 1 === currentStep;
                    return <li key={step.status} className="relative flex items-center gap-3 sm:flex-col sm:text-center"><span className={cx("relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border", complete ? "border-brand bg-brand text-white" : active ? "border-gold bg-gold-soft text-gold-dark" : "border-line bg-slate-50 text-slate-400")}><Icon name={complete ? "check" : step.icon} /></span><div><p className={cx("text-sm font-extrabold", active || complete ? "text-ink" : "text-muted")}>{step.label}</p>{active ? <p className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-gold-dark">Status saat ini</p> : null}</div>{index < steps.length - 1 ? <span className={cx("absolute left-12 right-0 top-5 hidden h-px sm:block", complete ? "bg-brand" : "bg-line")} /> : null}</li>;
                  })}
                </ol>
              </Card>

              <div className="mt-5 grid gap-5 md:grid-cols-[1.1fr_0.9fr]">
                <Card className="p-6"><h2 className="text-base font-black text-ink">Detail tiket</h2><dl className="mt-4 divide-y divide-line text-sm"><Detail label="Layanan" value={`${ticket.service.code} — ${ticket.service.name}`} /><Detail label="Tanggal antrian" value={formatDateTime(ticket.queued_at)} /><Detail label="Loket" value={ticket.counter?.name ?? "Belum ditentukan"} /><Detail label="Jumlah panggilan" value={ticket.call_count ? `${ticket.call_count} kali` : "Belum dipanggil"} />{ticket.xrf_reference ? <Detail label="Referensi XRF" value={ticket.xrf_reference} /> : null}{ticket.xrf_result ? <Detail label="Hasil XRF" value={ticket.xrf_result} /> : null}</dl></Card>
                <Card className="p-6"><h2 className="text-base font-black text-ink">Informasi layanan</h2><div className="mt-4 rounded-xl bg-brand-soft/60 p-4"><p className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-brand"><Icon name="clock" />Durasi per layanan</p><p className="mt-2 text-2xl font-black text-ink">± {ticket.service.avg_duration_minutes} menit</p><p className="mt-1 text-xs leading-relaxed text-muted">Estimasi dapat berbeda sesuai kebutuhan dan kondisi antrian.</p></div><p className="mt-4 text-xs leading-relaxed text-muted">Simpan tautan halaman ini. Anda dapat membukanya kembali tanpa memasukkan data pribadi apa pun.</p></Card>
              </div>

              {ticket.status === "waiting" ? <Card className="mt-5 flex flex-col justify-between gap-4 p-6 sm:flex-row sm:items-center"><div><h2 className="text-sm font-black text-ink">Tidak dapat melanjutkan?</h2><p className="mt-1 text-xs text-muted">Batalkan tiket hanya jika Anda tidak lagi membutuhkan layanan ini.</p></div><Button variant="outline" icon="xmark" onClick={() => setCancelOpen(true)} className="text-red-600">Batalkan tiket</Button></Card> : null}

              {ticket.status === "completed" ? <Card className="mt-5 p-6 sm:p-8"><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-gold-soft text-gold-dark"><Icon name="star" size="lg" /></span><div><h2 className="text-lg font-black text-ink">Bagaimana pengalaman Anda?</h2><p className="text-xs text-muted">Penilaian Anda membantu kami meningkatkan kualitas layanan.</p></div></div>{surveySent ? <Alert tone="success" className="mt-5" title="Terima kasih atas penilaian Anda">Anda telah memberikan {rating} dari 5 bintang{ticket.satisfaction_comment ? ` dengan komentar: “${ticket.satisfaction_comment}”` : ""}.</Alert> : <form onSubmit={submitSurvey} className="mt-6 space-y-5"><fieldset><legend className="text-sm font-extrabold text-ink">Penilaian layanan <span className="text-red-500" aria-hidden="true">*</span></legend><div className="mt-3 flex gap-2">{[1, 2, 3, 4, 5].map((value) => <button key={value} type="button" onClick={() => setRating(value)} aria-label={`Beri ${value} bintang`} aria-pressed={rating === value} className={cx("flex h-12 w-12 items-center justify-center rounded-xl border text-xl transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-gold/25", value <= rating ? "border-gold bg-gold-soft text-gold-dark" : "border-line bg-white text-slate-300 hover:border-gold/50")}><Icon name={value <= rating ? "star" : "starRegular"} size="lg" /></button>)}</div></fieldset><Field label="Komentar" htmlFor="survey-comment" hint="Ceritakan hal yang berjalan baik atau perlu diperbaiki (maksimal 500 karakter)."><Textarea id="survey-comment" value={comment} onChange={(event) => setComment(event.target.value)} maxLength={500} placeholder="Tulis komentar Anda" /></Field>{surveyError ? <Alert tone="danger">{surveyError}</Alert> : null}<Button type="submit" icon="check" loading={submittingSurvey}>Kirim penilaian</Button></form>}</Card> : null}
            </>
          )}
        </div>
      </div>
      <ConfirmDialog open={cancelOpen} onClose={() => { if (!cancelling) setCancelOpen(false); }} onConfirm={() => void cancelTicket()} title="Batalkan tiket antrian?" description={`Nomor ${ticket?.ticket_code ?? ""} akan dikeluarkan dari daftar tunggu dan tidak dapat dipulihkan.`} confirmLabel="Ya, batalkan" loading={cancelling} />
    </PublicShell>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="flex items-start justify-between gap-5 py-3 first:pt-0 last:pb-0"><dt className="shrink-0 text-muted">{label}</dt><dd className="text-right font-extrabold text-ink">{value}</dd></div>;
}
