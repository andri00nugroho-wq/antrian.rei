"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Brand, BrandMark } from "@/components/public-shell";
import { GoldPrices } from "@/components/gold-prices";
import { Icon } from "@/components/icon";
import { Button, ConnectionBadge, ErrorState, LoadingState, cx } from "@/components/ui";
import { api, mediaUrl } from "@/lib/api";
import { errorMessage, formatClock, formatDate, formatTime } from "@/lib/format";
import type { CalledTicket, DisplayData } from "@/lib/types";
import { useQueueSocket } from "@/lib/ws";

function callSignature(call: CalledTicket): string {
  return `${call.id}:${call.call_count}`;
}

function getYouTubeVideoId(value: string): string | null {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    let id: string | null = null;
    if (hostname === "youtu.be") id = url.pathname.split("/").filter(Boolean)[0] ?? null;
    else if (hostname === "youtube.com" || hostname === "m.youtube.com") {
      if (url.pathname === "/watch") id = url.searchParams.get("v");
      else if (["/embed/", "/shorts/", "/live/"].some((prefix) => url.pathname.startsWith(prefix))) id = url.pathname.split("/")[2] ?? null;
    }
    return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function getYouTubeEmbedUrl(id: string): string {
  const params = new URLSearchParams({
    autoplay: "1",
    mute: "1",
    loop: "1",
    playlist: id,
    controls: "1",
    playsinline: "1",
    enablejsapi: "1",
    rel: "0",
  });
  return `https://www.youtube-nocookie.com/embed/${id}?${params.toString()}`;
}

export default function TvPage() {
  const [display, setDisplay] = useState<DisplayData | null>(null);
  const [branchCode, setBranchCode] = useState("PUSAT");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [now, setNow] = useState<Date | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [failedVideoUrl, setFailedVideoUrl] = useState<string | null>(null);
  const [loadedYouTubeUrl, setLoadedYouTubeUrl] = useState<string | null>(null);
  const [callFlash, setCallFlash] = useState<CalledTicket | null>(null);
  const callFlashTimer = useRef<number | null>(null);
  const speakTimer = useRef<number | null>(null);
  const initialized = useRef(false);
  const previousCalls = useRef<Set<string>>(new Set());
  const mutedRef = useRef(false);
  const serverOffset = useRef(0);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const youtubeFrameRef = useRef<HTMLIFrameElement>(null);
  const videoElRef = useRef<HTMLVideoElement>(null);

  const loadDisplay = useCallback(async (background = false) => {
    if (background) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await api.display(branchCode);
      if (!initialized.current) serverOffset.current = new Date(result.server_time).getTime() - Date.now();
      setDisplay(result);
      setLastUpdated(result.server_time);
    } catch (loadError) {
      setError(loadError);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [branchCode]);

  useEffect(() => {
    const requestedBranch = new URLSearchParams(window.location.search).get("branch")?.toUpperCase();
    if (requestedBranch) setBranchCode(requestedBranch);
  }, []);

  useEffect(() => {
    initialized.current = false;
    previousCalls.current.clear();
    if (callFlashTimer.current) window.clearTimeout(callFlashTimer.current);
    if (speakTimer.current) window.clearTimeout(speakTimer.current);
    setCallFlash(null);
    setIsSpeaking(false);
    setAnnouncement("");
    setDisplay(null);
    void loadDisplay();
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date(Date.now() + serverOffset.current)), 1000);
    const refreshTimer = setInterval(() => void loadDisplay(true), 300000);
    const storedMute = window.localStorage.getItem("antrian_tv_muted");
    if (storedMute === "true" || storedMute === "false") {
      const nextMuted = storedMute === "true";
      mutedRef.current = nextMuted;
      setMuted(nextMuted);
    }
    const loadVoices = () => { voicesRef.current = window.speechSynthesis?.getVoices() ?? []; };
    loadVoices();
    window.speechSynthesis?.addEventListener("voiceschanged", loadVoices);

    const unlockAudio = () => {
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
          if (audioCtxRef.current.state === "suspended") void audioCtxRef.current.resume();
        }
        if ("speechSynthesis" in window && window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        setAudioBlocked(false);
      } catch {
        // Ignore unlock errors; user can still use the sound toggle button.
      }
    };
    window.addEventListener("pointerdown", unlockAudio, { passive: true });
    window.addEventListener("keydown", unlockAudio, { passive: true });

    return () => {
      clearInterval(timer);
      clearInterval(refreshTimer);
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
      window.speechSynthesis?.removeEventListener("voiceschanged", loadVoices);
      if (speakTimer.current) window.clearTimeout(speakTimer.current);
      window.speechSynthesis?.cancel();
    };
  }, [loadDisplay]);

  const socketStatus = useQueueSocket<DisplayData>(
    `display.${branchCode}`,
    (message) => {
      if (["connected", "pong"].includes(message.event)) return;
      if (message.data && Array.isArray(message.data.called) && Array.isArray(message.data.next)) {
        if (!initialized.current) serverOffset.current = new Date(message.data.server_time).getTime() - Date.now();
        setDisplay(message.data);
        setLastUpdated(message.data.server_time);
      } else {
        void loadDisplay(true);
      }
    },
    { pollInterval: 5000, fallback: () => loadDisplay(true) },
  );

  const playCallChime = useCallback(async () => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      if (ctx.state !== "running") {
        setAudioBlocked(true);
        return;
      }
      const nowTime = ctx.currentTime;
      const notes = [
        { freq: 587.33, start: 0, duration: 0.22 },
        { freq: 880, start: 0.18, duration: 0.36 },
      ];
      notes.forEach(({ freq, start, duration }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, nowTime + start);
        gain.gain.setValueAtTime(0.001, nowTime + start);
        gain.gain.exponentialRampToValueAtTime(0.18, nowTime + start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, nowTime + start + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(nowTime + start);
        osc.stop(nowTime + start + duration + 0.02);
      });
    } catch {
      // Fall back to SpeechSynthesis directly if Web Audio is unavailable.
    }
  }, []);

  const speakWithBrowserFallback = useCallback((batch: CalledTicket[]) => {
    if (!("speechSynthesis" in window)) {
      setSpeechError("Browser ini tidak mendukung pengumuman suara.");
      setIsSpeaking(false);
      return;
    }
    const voices = voicesRef.current.length ? voicesRef.current : window.speechSynthesis.getVoices();
    const voice = voices.find((item) => item.lang.toLowerCase() === "id-id") ?? voices.find((item) => item.lang.toLowerCase().startsWith("id"));
    window.speechSynthesis.resume();
    batch.forEach((call, index) => {
      const spokenCode = call.ticket_code
        .replace(/-/g, " ")
        .split("")
        .filter((char) => char.trim().length > 0)
        .join(", ");
      const text = `Nomor antrean ${spokenCode}, layanan ${call.service_name}, silakan menuju ${call.counter_name}.`;
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "id-ID";
      utterance.rate = 0.92;
      utterance.pitch = 1;
      if (voice) utterance.voice = voice;
      if (index === 0) setAnnouncement(text);
      utterance.onerror = (event) => {
        if (event.error === "not-allowed") {
          setAudioBlocked(true);
        } else if (event.error !== "canceled" && event.error !== "interrupted") {
          setSpeechError("Pengumuman suara gagal diputar. Klik tombol suara untuk mencoba lagi.");
        }
        if (index === batch.length - 1) setIsSpeaking(false);
      };
      if (index === batch.length - 1) {
        utterance.onend = () => setIsSpeaking(false);
      }
      window.speechSynthesis.speak(utterance);
    });
  }, []);

  const speakCalls = useCallback((calls: CalledTicket[]) => {
    if (!calls.length || mutedRef.current) return;
    const sorted = [...calls].sort((a, b) => new Date(b.called_at ?? 0).getTime() - new Date(a.called_at ?? 0).getTime());
    const batch = sorted.slice(0, 3);

    if (speakTimer.current) window.clearTimeout(speakTimer.current);
    window.speechSynthesis?.cancel();
    setIsSpeaking(true);
    void playCallChime();

    const firstText = batch
      .map((call) => {
        const spokenCode = call.ticket_code
          .replace(/-/g, " ")
          .split("")
          .filter((char) => char.trim().length > 0)
          .join(", ");
        return `Nomor antrean ${spokenCode}, layanan ${call.service_name}, silakan menuju ${call.counter_name}.`;
      })
      .join(" ");
    setAnnouncement(firstText);

    speakTimer.current = window.setTimeout(() => {
      if (mutedRef.current) {
        setIsSpeaking(false);
        return;
      }
      speakWithBrowserFallback(batch);
    }, 420);
  }, [playCallChime, speakWithBrowserFallback]);

  useEffect(() => {
    if (!display) return;
    const signatures = new Set(display.called.map(callSignature));
    if (!initialized.current) {
      initialized.current = true;
      previousCalls.current = signatures;
      return;
    }
    const newCalls = display.called
      .filter((call) => !previousCalls.current.has(callSignature(call)))
      .sort((a, b) => new Date(b.called_at ?? 0).getTime() - new Date(a.called_at ?? 0).getTime());
    if (newCalls.length) {
      setAnnouncement(newCalls.map((call) => `${call.ticket_code} menuju ${call.counter_name}`).join(". "));
      speakCalls(newCalls);
      setCallFlash(newCalls[0]);
      if (callFlashTimer.current) window.clearTimeout(callFlashTimer.current);
      callFlashTimer.current = window.setTimeout(() => setCallFlash(null), 6500);
    } else {
      setCallFlash((current) => (current && display.called.some((call) => call.id === current.id) ? current : null));
    }
    previousCalls.current = signatures;
  }, [display, speakCalls]);

  useEffect(() => () => {
    if (callFlashTimer.current) window.clearTimeout(callFlashTimer.current);
    if (speakTimer.current) window.clearTimeout(speakTimer.current);
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const videoUrl = display?.tv_video.url ?? "";
  const youtubeVideoId = display?.tv_video.enabled ? getYouTubeVideoId(videoUrl) : null;
  const youtubeEmbedUrl = youtubeVideoId ? getYouTubeEmbedUrl(youtubeVideoId) : "";
  const videoError = youtubeVideoId ? null : failedVideoUrl === videoUrl ? "Video tidak dapat diputar. Periksa URL dan koneksi internet TV." : null;
  const effectiveVideoMuted = muted || isSpeaking;

  useEffect(() => {
    if (videoElRef.current) {
      videoElRef.current.muted = effectiveVideoMuted;
    }
    const frame = youtubeFrameRef.current;
    if (!frame || !youtubeEmbedUrl || loadedYouTubeUrl !== youtubeEmbedUrl) return;
    frame.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func: "setMute", args: [effectiveVideoMuted] }),
      "https://www.youtube-nocookie.com",
    );
    if (!effectiveVideoMuted) {
      frame.contentWindow?.postMessage(
        JSON.stringify({ event: "command", func: "playVideo", args: [] }),
        "https://www.youtube-nocookie.com",
      );
    }
  }, [youtubeEmbedUrl, loadedYouTubeUrl, effectiveVideoMuted]);

  const toggleMute = () => {
    const next = audioBlocked ? false : !muted;
    mutedRef.current = next;
    setMuted(next);
    setAudioBlocked(false);
    window.localStorage.setItem("antrian_tv_muted", String(next));
    setSpeechError(null);
    if (next) {
      if (speakTimer.current) window.clearTimeout(speakTimer.current);
      setIsSpeaking(false);
      window.speechSynthesis?.cancel();
    } else if (display?.called.length) {
      speakCalls(display.called.slice(0, 1));
    } else {
      void playCallChime();
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setSpeechError("Mode layar penuh tidak tersedia pada browser ini.");
    }
  };

  const calls = [...(display?.called ?? [])].sort((a, b) => new Date(b.called_at ?? 0).getTime() - new Date(a.called_at ?? 0).getTime());
  const serving = display?.serving ?? [];
  const activeCall = calls[0] ?? serving[0] ?? null;
  const recentCalls = calls.filter((c) => c.id !== activeCall?.id).slice(0, 3);
  const nextTicket = display?.next[0] ?? null;
  const hasVideo = Boolean(display?.tv_video.enabled && videoUrl);

  const goldTables = display?.gold_prices ? Object.entries(display.gold_prices.tabel) : [];
  const karatEntry = goldTables.find(([, t]) => !t.kolom.includes("kadar")) ?? goldTables[0];
  const buybackEntry = goldTables.find(([, t]) => t.kolom.includes("kadar")) ?? goldTables[1];
  const goldCurrency = new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: display?.gold_prices?.mata_uang || "IDR",
    maximumFractionDigits: 0,
  });
  const formatKaratPrice = (value: string) => value.replace(/^Rp\s*/i, "");
  const formatRpPrice = (value: string | null | undefined, raw: number) => {
    const base = value || goldCurrency.format(raw);
    return base.replace(/^Rp\s+/i, "Rp");
  };

  return (
    <main
      className="flex min-h-dvh flex-col text-[#1F1235] lg:h-dvh lg:overflow-hidden"
      style={{
        background:
          "radial-gradient(circle at 12% 18%, rgba(236, 229, 252, 0.75), transparent 36rem), radial-gradient(circle at 88% 82%, rgba(232, 224, 249, 0.7), transparent 38rem), linear-gradient(180deg, #FBF9FE 0%, #F4F1FA 100%)",
      }}
    >
      <a href="#tv-content" className="skip-link">Lewati ke informasi antrian</a>

      <header className="shrink-0 border-b border-purple-100/90 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-10">
          <div className="flex items-center gap-3">
            <BrandMark className="h-9 w-9 rounded-xl shadow-sm" priority />
            <span className="text-sm font-black uppercase tracking-[0.16em] text-[#9B782A] sm:text-base">
              Raja Emas Indonesia
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 sm:gap-4">
            <div className="flex items-center gap-2">
              <ConnectionBadge status={socketStatus} />
              <button
                type="button"
                onClick={toggleMute}
                className={cx(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold transition",
                  audioBlocked && !muted
                    ? "animate-pulse border-amber-400 bg-amber-50 text-amber-800"
                    : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                )}
                aria-label={muted ? "Aktifkan pengumuman suara" : audioBlocked ? "Izinkan suara panggilan" : "Bisukan pengumuman suara"}
              >
                <Icon name={muted ? "volumeOff" : "volume"} />
                <span className="hidden sm:inline">{muted ? "Suara mati" : audioBlocked ? "Aktifkan suara" : "Suara aktif"}</span>
              </button>
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-600 transition hover:bg-slate-100"
                aria-label={fullscreen ? "Keluar dari layar penuh" : "Tampilkan layar penuh"}
                title={fullscreen ? "Keluar layar penuh" : "Layar penuh"}
              >
                <Icon name={fullscreen ? "compress" : "expand"} />
              </button>
            </div>

            <div className="flex items-baseline gap-3 border-l border-slate-200 pl-3 sm:pl-4">
              <p className="text-xs font-semibold text-slate-500 sm:text-sm">
                {now ? formatDate(now.toISOString(), { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "Memuat tanggal"}
              </p>
              <p className="font-mono text-2xl font-extrabold tabular-nums tracking-tight text-[#1F1235] sm:text-[1.75rem]">
                {now ? formatClock(now).slice(0, 5).replace(":", ".") : "--.--"}
              </p>
            </div>
          </div>
        </div>
      </header>

      <div id="tv-content" className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-3 px-4 py-3 sm:px-6 lg:min-h-0 lg:px-10 lg:py-4">
        {loading ? (
          <div className="flex flex-1 items-center justify-center">
            <LoadingState label="Menghubungkan ke layanan antrian..." />
          </div>
        ) : error && !display ? (
          <div className="mx-auto w-full max-w-xl">
            <ErrorState error={error} onRetry={() => void loadDisplay()} />
          </div>
        ) : (
          <>
            {error ? (
              <div className="shrink-0 rounded-xl border border-amber-300/70 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-800" role="status">
                Menampilkan data terakhir. {errorMessage(error)}
              </div>
            ) : null}
            {speechError ? (
              <div className="shrink-0 rounded-xl border border-amber-300/70 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-800" role="status">
                {speechError}
              </div>
            ) : null}

            <div className="shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h1 className="text-xl font-extrabold tracking-tight text-[#2B174D] sm:text-2xl">
                    Selamat datang di Raja Emas Indonesia
                  </h1>
                  <p className="mt-0.5 flex items-center gap-1.5 text-xs font-semibold text-slate-500 sm:text-sm">
                    <Icon name="location" className="text-slate-400" />
                    <span>{display?.branch?.name ?? branchCode}</span>
                  </p>
                </div>
                {refreshing ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-400">
                    <Icon name="refresh" spin /> Memperbarui
                  </span>
                ) : null}
              </div>
            </div>

            <div className="grid flex-1 gap-4 lg:min-h-0 lg:grid-cols-[minmax(300px,0.9fr)_minmax(0,2.1fr)]">
              {/* LEFT COLUMN: Nomor Antrian + Harga Jual */}
              <div className="flex flex-col gap-4 lg:min-h-0">
                <section
                  aria-labelledby="queue-title"
                  className={cx(
                    "flex flex-col justify-between rounded-[1.5rem] border border-purple-100/90 bg-white px-6 py-5 shadow-[0_14px_35px_-18px_rgba(49,27,91,0.18)] transition-all",
                    callFlash && "ring-2 ring-[#9B782A] border-[#9B782A]"
                  )}
                >
                  <div className="text-center">
                    <p id="queue-title" className="text-xs font-semibold text-slate-500 sm:text-sm">
                      Nomor antrian
                    </p>
                    <p className="mt-1 font-mono text-6xl font-black leading-none tracking-tight text-[#311B5B] sm:text-[4.5rem]">
                      {activeCall ? activeCall.ticket_code : "—"}
                    </p>
                    <div className="mt-2.5 flex items-center justify-center gap-3">
                      <span className="h-[2px] w-7 rounded-full bg-[#B59241]/70" />
                      <span className="text-xl font-extrabold tracking-tight text-[#9B782A] sm:text-2xl">
                        {activeCall ? activeCall.counter_name || "Loket" : "Menunggu"}
                      </span>
                      <span className="h-[2px] w-7 rounded-full bg-[#B59241]/70" />
                    </div>
                  </div>

                  <div className="mt-5 grid grid-cols-[auto_1fr] items-end gap-5 border-t border-slate-100 pt-4">
                    <div>
                      <p className="text-[11px] font-semibold text-slate-500">Antrian berikutnya</p>
                      <p className="mt-1 font-mono text-xl font-black tracking-tight text-[#1F1235] sm:text-2xl">
                        {nextTicket?.ticket_code || "—"}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold text-slate-500">Panggilan terakhir</p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xl font-black tracking-tight text-[#1F1235] sm:text-2xl">
                        {recentCalls.length ? (
                          recentCalls.map((item) => (
                            <span key={item.id}>{item.ticket_code}</span>
                          ))
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                <section
                  aria-label="Harga jual per gram"
                  className="flex flex-1 flex-col justify-between rounded-[1.5rem] border border-purple-100/90 bg-white px-6 py-5 shadow-[0_14px_35px_-18px_rgba(49,27,91,0.16)] lg:min-h-0"
                >
                  <div className="mb-2 flex items-baseline gap-1.5">
                    <h2 className="text-sm font-extrabold text-[#1F1235] sm:text-base">Harga jual</h2>
                    <span className="text-xs font-medium text-slate-400">(per gram)</span>
                  </div>
                  {buybackEntry?.[1]?.wilayah?.[0]?.harga?.length ? (
                    <div className="flex flex-1 flex-col justify-between divide-y divide-slate-100">
                      {buybackEntry[1].wilayah[0].harga.slice(0, 6).map((row, idx) => (
                        <div key={`${row.produk}-${idx}`} className="flex items-center justify-between gap-3 py-2 first:pt-1 last:pb-0">
                          <span className="truncate text-xs font-medium text-slate-600 sm:text-sm" title={row.produk}>
                            {row.produk.replace(/\s*\([^)]*\)/g, "")}
                          </span>
                          <span className="shrink-0 font-mono text-xs font-extrabold tabular-nums text-[#1F1235] sm:text-sm">
                            {formatRpPrice(row.harga_format, row.harga)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="my-auto text-center text-xs font-semibold text-slate-400">
                      Data harga jual belum tersedia.
                    </p>
                  )}
                </section>
              </div>

              {/* RIGHT COLUMN: Video Perusahaan + Harga Emas Per Karat */}
              <div className="flex flex-col gap-4 lg:min-h-0">
                <section
                  aria-label="Video perusahaan"
                  className="relative flex min-h-[220px] flex-1 overflow-hidden rounded-[1.5rem] bg-[#331B5B] shadow-[0_18px_45px_-20px_rgba(49,27,91,0.45)]"
                >
                  {display && hasVideo ? (
                    youtubeEmbedUrl ? (
                      <iframe
                        key={youtubeEmbedUrl}
                        ref={youtubeFrameRef}
                        src={youtubeEmbedUrl}
                        allow="autoplay; encrypted-media; picture-in-picture"
                        allowFullScreen
                        onLoad={() => setLoadedYouTubeUrl(youtubeEmbedUrl)}
                        className="h-full w-full border-0"
                      />
                    ) : videoError ? (
                      <div className="flex h-full w-full items-center justify-center px-6 text-center text-sm font-bold text-amber-200" role="status">
                        {videoError}
                      </div>
                    ) : (
                      <video
                        ref={videoElRef}
                        key={videoUrl}
                        src={mediaUrl(videoUrl)}
                        autoPlay
                        muted={effectiveVideoMuted}
                        loop
                        playsInline
                        controls
                        preload="metadata"
                        onError={() => setFailedVideoUrl(videoUrl)}
                        onEnded={() => {
                          const el = videoElRef.current;
                          if (el) {
                            el.currentTime = 0;
                            void el.play();
                          }
                        }}
                        id={`tv-video-${videoUrl}`}
                        className="h-full w-full object-cover"
                      />
                    )
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#3B2168] via-[#311A58] to-[#261347] px-6 text-center text-white">
                      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/15 text-white shadow-inner backdrop-blur-sm">
                        <Icon name="play" size="lg" />
                      </span>
                      <p className="mt-3 text-xs font-semibold tracking-wide text-purple-100/85">
                        Video perusahaan
                      </p>
                    </div>
                  )}
                </section>

                <section
                  aria-label="Harga emas per karat"
                  className="shrink-0 rounded-[1.5rem] border border-purple-100/90 bg-white px-6 py-4 shadow-[0_14px_35px_-18px_rgba(49,27,91,0.16)]"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-baseline gap-1.5">
                      <h2 className="text-sm font-extrabold text-[#1F1235] sm:text-base">Harga emas per karat</h2>
                      <span className="text-xs font-medium text-slate-400">(Rupiah per gram)</span>
                    </div>
                    {display?.gold_prices?.diperbarui ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#EADFC6] bg-[#FAF6EC] px-3 py-1 text-[11px] font-bold text-[#7D6328]">
                        <Icon name="refresh" className="text-[#9B782A]" />
                        Diperbarui {formatTime(display.gold_prices.diperbarui)}
                      </span>
                    ) : null}
                  </div>

                  {karatEntry?.[1]?.wilayah?.[0]?.harga?.length ? (
                    <div className="grid grid-cols-3 gap-x-4 gap-y-3 sm:grid-cols-4 lg:grid-cols-7">
                      {karatEntry[1].wilayah[0].harga.map((row, idx) => (
                        <div key={`${row.produk}-${idx}`} className="min-w-0">
                          <p
                            className={cx(
                              "truncate text-xs font-semibold",
                              idx === 0 ? "font-extrabold text-[#9B782A]" : "text-slate-500"
                            )}
                            title={row.produk}
                          >
                            {row.produk.replace(/\s*\([^)]*\)/g, "")}
                          </p>
                          <p className="mt-0.5 font-mono text-sm font-extrabold tabular-nums text-[#1F1235] sm:text-base">
                            {formatKaratPrice(row.harga_format || goldCurrency.format(row.harga))}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="py-4 text-center text-xs font-semibold text-slate-400">
                      Data harga emas per karat belum tersedia.
                    </p>
                  )}
                </section>
              </div>
            </div>
          </>
        )}
      </div>
      <div className="sr-only" aria-live="assertive" aria-atomic="true">{announcement}</div>
    </main>
  );
}
