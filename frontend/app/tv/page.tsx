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
    controls: "0",
    playsinline: "1",
    enablejsapi: "1",
    rel: "0",
    iv_load_policy: "3",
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
    window.localStorage.removeItem("antrian_tv_muted");
    mutedRef.current = false;
    setMuted(false);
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

  const ensureAudioEnabled = () => {
    mutedRef.current = false;
    setMuted(false);
    setAudioBlocked(false);
    setSpeechError(null);
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
        if (audioCtxRef.current.state === "suspended") void audioCtxRef.current.resume();
      }
      if ("speechSynthesis" in window && window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
    } catch {
      // Ignore unlock errors.
    }
    if (display?.called.length) {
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
  const karatItems = karatEntry?.[1]?.wilayah?.[0]?.harga ?? [];
  const karatRows: Array<typeof karatItems> = [];
  for (let i = 0; i < karatItems.length; i += 7) {
    karatRows.push(karatItems.slice(i, i + 7));
  }
  const buybackItems = buybackEntry?.[1]?.wilayah?.[0]?.harga.slice(0, 6) ?? [];

  return (
    <main
      className="relative flex min-h-dvh flex-col overflow-hidden bg-[#f6f6ff] text-[#0f052c] tabular-nums lg:h-dvh"
    >
      <style>{`
        @keyframes tvDrift1 { 0%,100% { transform: translate(0,0); } 50% { transform: translate(180px,110px); } }
        @keyframes tvDrift2 { 0%,100% { transform: translate(0,0); } 50% { transform: translate(-190px,-100px); } }
        @keyframes tvDrift3 { 0%,100% { transform: translate(0,0); } 50% { transform: translate(-130px,130px); } }
        @keyframes tvCallIn { 0% { opacity: 0; transform: translateY(14px) scale(0.96); } 60% { opacity: 1; } 100% { opacity: 1; transform: none; } }
        @keyframes tvRingPulse { 0% { box-shadow: 0 0 0 0 rgba(114,85,215,0.35), 0 16px 48px rgba(15,5,44,0.06); } 100% { box-shadow: 0 0 0 24px rgba(114,85,215,0), 0 16px 48px rgba(15,5,44,0.06); } }
        .tv-v1-glass { background: rgba(255,255,255,0.62); -webkit-backdrop-filter: blur(32px) saturate(160%); backdrop-filter: blur(32px) saturate(160%); border: 1px solid rgba(255,255,255,0.88); box-shadow: 0 16px 48px rgba(15,5,44,0.06), inset 0 1px 0 rgba(255,255,255,0.9); }
        .tv-v1-navbar { background: rgba(255,255,255,0.32); -webkit-backdrop-filter: blur(16px) saturate(140%); backdrop-filter: blur(16px) saturate(140%); }
        .tv-v1-drift-1 { animation: tvDrift1 15s ease-in-out infinite; }
        .tv-v1-drift-2 { animation: tvDrift2 17s ease-in-out infinite; }
        .tv-v1-drift-3 { animation: tvDrift3 16s ease-in-out infinite; }
        .tv-v1-ring { animation: tvRingPulse 1.4s ease-out 2; }
        .tv-v1-call { animation: tvCallIn 0.7s cubic-bezier(0.2,0.8,0.2,1) both; }
        @media (prefers-reduced-motion: reduce) { .tv-v1-drift-1, .tv-v1-drift-2, .tv-v1-drift-3, .tv-v1-ring, .tv-v1-call { animation: none; } }
      `}</style>

      {/* Ambient drifting orbs */}
      <div
        className="tv-v1-drift-1 pointer-events-none absolute -left-48 -top-64 h-[760px] w-[760px] rounded-full"
        aria-hidden="true"
        style={{ background: "radial-gradient(circle, rgba(146,128,238,.18) 0%, rgba(146,128,238,.08) 35%, rgba(146,128,238,0) 70%)" }}
      />
      <div
        className="tv-v1-drift-2 pointer-events-none absolute -bottom-72 -right-52 h-[760px] w-[760px] rounded-full"
        aria-hidden="true"
        style={{ background: "radial-gradient(circle, rgba(225,193,98,.16) 0%, rgba(225,193,98,.07) 35%, rgba(225,193,98,0) 70%)" }}
      />
      <div
        className="tv-v1-drift-3 pointer-events-none absolute -top-72 right-40 h-[560px] w-[560px] rounded-full"
        aria-hidden="true"
        style={{ background: "radial-gradient(circle, rgba(215,212,252,.45) 0%, rgba(215,212,252,.2) 35%, rgba(215,212,252,0) 72%)" }}
      />

      <a href="#tv-content" className="skip-link">Lewati ke informasi antrian</a>

      <div id="tv-content" className="relative z-10 mx-auto flex w-full max-w-[1920px] flex-1 flex-col gap-2.5 px-4 py-2.5 sm:px-6 lg:min-h-0 lg:px-10 lg:py-3.5">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <BrandMark className="h-10 w-10 rounded-xl shadow-sm" priority />
            <span className="text-base font-bold tracking-[0.02em] text-[#966E0E] sm:text-lg">
              RAJA EMAS INDONESIA
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 sm:gap-3.5">
            {audioBlocked ? (
              <button
                type="button"
                onClick={ensureAudioEnabled}
                className="inline-flex animate-pulse items-center gap-1.5 rounded-full border border-amber-400 bg-amber-50 px-3 py-1 text-xs font-bold text-amber-800 transition hover:bg-amber-100"
              >
                <Icon name="volume" />
                Klik untuk aktifkan suara
              </button>
            ) : null}
            <ConnectionBadge status={socketStatus} />
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#d4d4d4] bg-white/70 text-[#525252] transition hover:bg-white"
              aria-label={fullscreen ? "Keluar dari layar penuh" : "Tampilkan layar penuh"}
              title={fullscreen ? "Keluar layar penuh" : "Layar penuh"}
            >
              <Icon name={fullscreen ? "compress" : "expand"} />
            </button>
            <p className="flex items-baseline gap-2.5 text-xs text-[#525252] sm:gap-3 sm:text-sm">
              <span>{now ? formatDate(now.toISOString(), { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "Memuat tanggal"}</span>
              <span className="font-mono text-xl font-semibold tracking-tight text-[#0f052c] sm:text-2xl">
                {now ? formatClock(now).slice(0, 5).replace(":", ".") : "--.--"}
              </span>
            </p>
          </div>
        </div>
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
              <div className="shrink-0 rounded-xl border border-amber-300/70 bg-amber-50 px-4 py-1.5 text-xs font-bold text-amber-800" role="status">
                Menampilkan data terakhir. {errorMessage(error)}
              </div>
            ) : null}
            {speechError ? (
              <div className="shrink-0 rounded-xl border border-amber-300/70 bg-amber-50 px-4 py-1.5 text-xs font-bold text-amber-800" role="status">
                {speechError}
              </div>
            ) : null}

            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#371f76] sm:text-2xl">
                  Selamat datang di Raja Emas Indonesia
                </h1>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#525252] sm:text-sm">
                  <Icon name="location" className="text-[#525252]" />
                  <span>{display?.branch?.name ?? branchCode}</span>
                </p>
              </div>
              {refreshing ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#737373]">
                  <Icon name="refresh" spin /> Memperbarui
                </span>
              ) : null}
            </div>

            <div className="grid flex-1 gap-4 lg:min-h-0 lg:grid-cols-[minmax(330px,460px)_minmax(0,1fr)]">
              {/* LEFT COLUMN: Antrian + Harga Jual */}
              <div className="flex flex-col gap-3.5 lg:min-h-0">
                <section
                  aria-label="Antrian"
                  aria-live="polite"
                  className={cx(
                    "relative flex shrink-0 flex-col gap-3.5 overflow-hidden rounded-[1.5rem] border border-[#dfd8fb] bg-gradient-to-b from-white via-white to-[#f7f4ff] px-5 py-4 shadow-[0_20px_44px_-18px_rgba(55,31,118,0.22),0_4px_12px_rgba(15,5,44,0.05),inset_0_1px_0_#ffffff] sm:px-6",
                    callFlash && "tv-v1-ring border-[#b78e1a]"
                  )}
                >
                  <div className="flex flex-col items-center text-center">
                    <span className="inline-flex items-center rounded-full border border-[#eceafe] bg-[#f6f6ff] px-3 py-0.5 text-[11px] font-bold uppercase tracking-[0.14em] text-[#5436aa] sm:text-xs">
                      Nomor antrian
                    </span>
                    <p
                      key={activeCall ? `${activeCall.id}-${activeCall.call_count}` : "empty"}
                      className={cx(
                        "mt-1.5 font-mono text-6xl font-bold leading-none tracking-[-0.04em] text-[#371f76] drop-shadow-[0_6px_18px_rgba(55,31,118,0.16)] sm:text-[5.5rem] xl:text-[6.25rem]",
                        callFlash && "tv-v1-call"
                      )}
                    >
                      {activeCall ? activeCall.ticket_code : "—"}
                    </p>
                    <p className={cx("mt-2 inline-flex items-center gap-2.5 rounded-full border border-[#ead48e]/70 bg-gradient-to-r from-[#fbf7ec] to-[#f6efd9] px-4 py-1 text-xl font-bold text-[#724f10] shadow-sm sm:text-2xl", callFlash && "tv-v1-call")}>
                      <span aria-hidden="true" className="h-[2.5px] w-5 rounded-full bg-[#966E0E]" />
                      <span>{activeCall ? activeCall.counter_name || "Loket" : "Menunggu"}</span>
                      <span aria-hidden="true" className="h-[2.5px] w-5 rounded-full bg-[#966E0E]" />
                    </p>
                  </div>

                  <div className="grid grid-cols-[130px_minmax(0,1fr)] gap-3.5 rounded-2xl border border-[#eceafe] bg-[#f8f7fe] px-4 py-2.5 shadow-[inset_0_1px_2px_rgba(15,5,44,0.04)]">
                    <div className="flex flex-col gap-0.5">
                      <h2 className="text-[11px] font-medium text-[#525252] sm:text-xs">Antrian berikutnya</h2>
                      <p className="font-mono text-xl font-semibold text-[#0f052c] sm:text-2xl">
                        {nextTicket?.ticket_code || "—"}
                      </p>
                    </div>
                    <div className="flex flex-col gap-0.5 border-l border-[#e3dffb] pl-3.5">
                      <h2 className="text-[11px] font-medium text-[#525252] sm:text-xs">Panggilan terakhir</h2>
                      <ul className="flex flex-wrap items-stretch gap-3">
                        {recentCalls.length ? (
                          recentCalls.map((item, idx) => (
                            <li key={item.id} className="flex items-stretch gap-3">
                              {idx > 0 ? <span role="presentation" aria-hidden="true" className="w-px self-stretch bg-[#dcd7fa]" /> : null}
                              <span className="whitespace-nowrap font-mono text-xl font-semibold text-[#0f052c] sm:text-2xl">
                                {item.ticket_code}
                              </span>
                            </li>
                          ))
                        ) : (
                          <li className="font-mono text-xl font-semibold text-[#a3a3a3] sm:text-2xl">—</li>
                        )}
                      </ul>
                    </div>
                  </div>
                </section>

                <section
                  aria-label="Harga jual per gram"
                  className="tv-v1-glass flex flex-1 flex-col justify-between gap-1.5 rounded-[1.5rem] border border-white/90 px-5 py-3.5 shadow-[0_18px_42px_-18px_rgba(39,19,88,0.16),0_2px_8px_rgba(15,5,44,0.04)] sm:px-6 sm:py-4 lg:min-h-0"
                >
                  <div className="flex shrink-0 items-baseline justify-between gap-2">
                    <h2 className="text-base font-bold text-[#0f052c] sm:text-lg">
                      Harga jual <span className="text-xs font-normal text-[#737373]">(per gram)</span>
                    </h2>
                  </div>
                  {buybackItems.length ? (
                    <ul className="flex flex-1 flex-col justify-evenly divide-y divide-[#eceafe]">
                      {buybackItems.map((row, idx) => (
                        <li key={`${row.produk}-${idx}`} className="flex items-baseline justify-between gap-3 py-1">
                          <span className="truncate text-sm font-medium text-[#525252] sm:text-[0.9375rem]" title={row.produk}>
                            {row.produk.replace(/\s*\([^)]*\)/g, "")}
                          </span>
                          <span className="shrink-0 font-mono text-sm font-bold text-[#0f052c] sm:text-base">
                            {formatRpPrice(row.harga_format, row.harga)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="my-auto text-center text-sm font-semibold text-[#737373]">
                      Data harga jual belum tersedia.
                    </p>
                  )}
                </section>
              </div>

              {/* RIGHT COLUMN: Video Perusahaan + Harga Emas Per Karat */}
              <div className="flex min-w-0 flex-col gap-3.5 lg:min-h-0">
                <section
                  aria-label="Video perusahaan"
                  className="relative flex min-h-[260px] flex-1 items-center justify-center overflow-hidden rounded-[1.5rem] border border-[#4c2e8a]/35 bg-[#120729] text-[#eceafe] shadow-[0_22px_50px_-18px_rgba(39,19,88,0.48),inset_0_1px_0_rgba(255,255,255,0.16)] lg:min-h-0"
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
                        className="h-full w-full bg-[#120729] object-contain"
                      />
                    )
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-3.5 bg-gradient-to-br from-[#2b155e] via-[#210f4a] to-[#160836] px-6 text-center text-[#eceafe]">
                      <span className="flex h-[74px] w-[74px] items-center justify-center rounded-full border border-white/30 bg-white/[0.14] text-white shadow-[0_10px_30px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.3)] backdrop-blur-md">
                        <Icon name="play" size="lg" />
                      </span>
                      <p className="text-base font-medium tracking-wide text-purple-100/90 sm:text-lg">Video perusahaan</p>
                    </div>
                  )}
                </section>

                <section
                  aria-label="Harga emas per karat"
                  className="tv-v1-glass flex shrink-0 flex-col gap-2 rounded-[1.5rem] border border-white/90 px-5 py-3.5 shadow-[0_18px_42px_-18px_rgba(39,19,88,0.16),0_2px_8px_rgba(15,5,44,0.04)] sm:px-6 sm:py-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-[#0f052c] sm:text-lg">
                      Harga emas per karat <span className="text-xs font-normal text-[#737373]">(Rupiah per gram)</span>
                    </h2>
                    {display?.gold_prices?.diperbarui ? (
                      <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[#ead48e] bg-gradient-to-r from-[#fbf7ec] to-[#f6efd9] px-3 text-xs font-semibold text-[#4a2f0c] shadow-sm">
                        <Icon name="refresh" className="text-[#966E0E]" />
                        Diperbarui {formatTime(display.gold_prices.diperbarui).replace(":", ".")}
                      </span>
                    ) : null}
                  </div>

                  {karatRows.length ? (
                    <div className="flex flex-col">
                      {karatRows.map((rowGroup, rowIdx) => (
                        <div key={`karat-row-${rowIdx}`} className="flex flex-col">
                          {rowIdx > 0 ? <div role="presentation" aria-hidden="true" className="my-1 h-px bg-[#eceafe]" /> : null}
                          <div className="grid grid-cols-3 gap-x-3 gap-y-1.5 sm:grid-cols-4 lg:grid-cols-7">
                            {rowGroup.map((row, idx) => {
                              const isFirst = rowIdx === 0 && idx === 0;
                              return (
                                <div
                                  key={`${row.produk}-${idx}`}
                                  className={cx(
                                    "flex min-w-0 flex-col justify-center rounded-xl border px-2.5 py-1",
                                    isFirst
                                      ? "border-[#ead48e] bg-gradient-to-br from-[#fbf7ec] to-[#f6efd9] shadow-[0_4px_12px_-8px_rgba(150,110,14,0.45)]"
                                      : "border-transparent bg-white/45"
                                  )}
                                >
                                  <span
                                    className={cx(
                                      "truncate text-xs sm:text-[0.8125rem]",
                                      isFirst ? "font-bold text-[#966E0E]" : "font-medium text-[#525252]"
                                    )}
                                    title={row.produk}
                                  >
                                    {row.produk.replace(/\s*\([^)]*\)/g, "")}
                                  </span>
                                  <span className="whitespace-nowrap font-mono text-sm font-bold text-[#0f052c] sm:text-[0.9375rem]">
                                    {formatKaratPrice(row.harga_format || goldCurrency.format(row.harga))}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="py-3 text-center text-sm font-semibold text-[#737373]">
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
