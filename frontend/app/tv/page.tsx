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
  const recentCall =
    calls[1] ??
    (calls[0] && serving[0] && serving[0].id !== calls[0].id ? serving[0] : null);
  const nextTicket = display?.next[0] ?? null;
  const hasVideo = Boolean(display?.tv_video.enabled && videoUrl);

  return (
    <main className="tv-dashboard tv-pattern flex min-h-dvh flex-col text-white">
      <a href="#tv-content" className="skip-link">Lewati ke informasi antrian</a>
      <header className="tv-header border-b border-white/10 bg-[#140833]/85 text-white backdrop-blur-xl shadow-[0_12px_36px_-18px_rgba(0,0,0,0.75)]">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-1.5 sm:px-6 lg:px-10">
          <Brand inverse />
          <div className="order-4 flex items-center gap-2 rounded-xl border border-gold/30 bg-white/[0.08] px-3.5 py-1.5 backdrop-blur-md sm:order-none">
            <span className="text-[10px] font-black uppercase tracking-wider text-gold">Cabang</span>
            <span className="text-sm font-black text-white">{display?.branch?.name ?? branchCode}</span>
          </div>
          <div className="order-3 w-full text-center sm:order-none sm:w-auto sm:text-right">
            <p className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-slate-300">
              {now ? formatDate(now.toISOString(), { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "Waktu server"}
            </p>
            <p className="mt-0.5 font-mono text-2xl font-black tabular-nums tracking-tight text-white drop-shadow-[0_2px_10px_rgba(212,175,55,0.25)] sm:text-3xl">{now ? formatClock(now) : "--:--:--"}</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <ConnectionBadge status={socketStatus} />
            <span className="rounded-full border border-white/10 bg-white/[0.08] px-3 py-1.5 text-[11px] font-extrabold text-slate-200">Diperbarui {formatTime(lastUpdated)}</span>
            <Button
              variant="outline"
              size="sm"
              icon={muted ? "volumeOff" : "volume"}
              onClick={toggleMute}
              className={audioBlocked && !muted ? "animate-pulse border-amber-400 bg-amber-400/20 text-amber-100 hover:bg-amber-400/30" : "border-white/15 bg-white/[0.08] text-white hover:bg-white/15"}
              aria-label={muted ? "Aktifkan pengumuman suara" : audioBlocked ? "Izinkan suara panggilan" : "Bisukan pengumuman suara"}
            >
              {muted ? "Aktifkan suara" : audioBlocked ? "Klik aktifkan suara" : "Suara aktif"}
            </Button>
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
      </header>

      <div id="tv-content" className="tv-content mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-2 px-4 py-2 sm:px-6 lg:px-10">
        {loading ? <div className="flex flex-1 items-center justify-center"><LoadingState label="Menghubungkan ke layanan antrian..." /></div> : error && !display ? <div className="mx-auto w-full max-w-xl"><ErrorState error={error} onRetry={() => void loadDisplay()} /></div> : (
          <>
            {error ? <div className="rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-800" role="status">Menampilkan data terakhir. {errorMessage(error)}</div> : null}
            {speechError ? <div className="rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-800" role="status">{speechError}</div> : null}
            <div className="tv-overview tv-has-video grid gap-2.5 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1.85fr)_minmax(18.5rem,0.75fr)]">
              <section className="tv-video-panel flex min-h-0 flex-col overflow-hidden rounded-[1.5rem] border border-gold/25 bg-[#090318] shadow-[0_24px_60px_-20px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.08)]" aria-label="Video cabang">
                <div className="tv-video-stage">
                {display && hasVideo ? (
                  youtubeEmbedUrl ? (
                      <iframe
                        key={youtubeEmbedUrl}
                        ref={youtubeFrameRef}
                        src={youtubeEmbedUrl}
                        allow="autoplay; encrypted-media; picture-in-picture"
                        allowFullScreen
                        onLoad={() => setLoadedYouTubeUrl(youtubeEmbedUrl)}
                        className="tv-video-media"
                      />
                  ) : videoError ? (
                    <div className="flex h-full w-full items-center justify-center bg-slate-900 px-6 text-center text-sm font-bold text-amber-200" role="status">{videoError}</div>
                  ) : (
                    <video ref={videoElRef} key={videoUrl} src={mediaUrl(videoUrl)} autoPlay muted={effectiveVideoMuted} loop playsInline controls preload="metadata" onError={() => setFailedVideoUrl(videoUrl)} onEnded={() => { const el = videoElRef.current; if (el) { el.currentTime = 0; void el.play(); } }} id={`tv-video-${videoUrl}`} className="tv-video-media" />
                  )
                ) : (
                  <div className="dark-grid flex h-full w-full flex-col items-center justify-center px-6 text-center text-white">
                    <BrandMark className="h-16 w-16 rounded-2xl shadow-lg" />
                    <p className="mt-4 text-xs font-extrabold uppercase tracking-[0.22em] text-gold">Raja Emas Indonesia</p>
                    <p className="mt-1 text-xl font-black tracking-tight">{display?.branch.name || branchCode}</p>
                  </div>
                )}
                </div>
              </section>
              <section className="tv-queue-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[1.5rem] border border-white/15 bg-gradient-to-b from-[#281463]/95 via-[#1c0d47]/95 to-[#130733]/98 text-white shadow-[0_24px_60px_-20px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.12)] backdrop-blur-xl" aria-labelledby="queue-title">
                <div className="flex min-h-0 flex-1 flex-col gap-2.5">
                  {/* Hero Active Call Card */}
                  <div
                    className={cx(
                      "relative flex min-h-0 flex-1 flex-col justify-between overflow-hidden rounded-2xl border border-[#3a2468]/80 bg-gradient-to-br from-[#231347]/95 via-[#190e36]/98 to-[#120928] p-3 shadow-[0_20px_50px_-15px_rgba(0,0,0,0.65)] transition-all sm:p-3.5",
                      callFlash && "tv-call-flash ring-2 ring-[#E5A93C] border-[#E5A93C]/70"
                    )}
                  >
                    <div className="pointer-events-none absolute -top-16 -right-16 h-40 w-40 rounded-full bg-[#E5A93C]/10 blur-3xl" />

                    <div className="relative flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-[#E5A93C]" />
                        <h1 id="queue-title" className="text-[11px] font-black uppercase tracking-[0.14em] text-[#F3CA62]">
                          Sedang Dilayani Saat Ini
                        </h1>
                      </div>
                      <div className="flex items-center gap-2">
                        {refreshing ? <Icon name="refresh" spin className="text-[#E5A93C]" title="Memperbarui" /> : null}
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-bold text-slate-200">
                          <Icon name="bell" className="h-3.5 w-3.5 text-[#E5A93C]" />
                          Panggilan Suara
                        </span>
                      </div>
                    </div>

                    <div className="relative my-auto flex flex-col items-center justify-center py-1.5 text-center">
                      <p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-slate-400">
                        Nomor Antrian Aktif
                      </p>
                      <p className="mt-1 font-mono text-4xl font-black leading-none tracking-wider text-[#F3CA62] drop-shadow-[0_4px_20px_rgba(229,169,60,0.35)] sm:text-5xl">
                        {activeCall ? activeCall.ticket_code : "—"}
                      </p>
                      <div className="mt-2.5 inline-flex max-w-full items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.05] px-3 py-1 backdrop-blur-sm">
                        <span className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-300">
                          Silakan Menuju:
                        </span>
                        <span className="truncate text-xs font-black uppercase tracking-wide text-[#F3CA62] sm:text-sm">
                          {activeCall ? activeCall.counter_name || "Loket" : "Menunggu"}
                        </span>
                        {activeCall?.service_name ? (
                          <span className="truncate rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            {activeCall.service_name}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="relative flex items-center justify-between gap-2 border-t border-white/10 pt-2 text-[11px]">
                      <span className="truncate font-semibold text-slate-300">
                        {activeCall
                          ? activeCall.call_count > 1
                            ? `Panggilan ke-${activeCall.call_count}`
                            : `${activeCall.service_code} · ${activeCall.service_name}`
                          : "Belum ada nomor yang dipanggil"}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-slate-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#E5A93C]" />
                        Petugas Siap
                      </span>
                    </div>
                  </div>

                  {/* Bottom 2-Column Sub-cards */}
                  <div className="grid shrink-0 grid-cols-2 gap-2">
                    <div className="rounded-2xl border border-[#3a2468]/70 bg-[#1a0f35]/95 px-3 py-2 shadow-sm">
                      <div className="flex items-center justify-between gap-1.5">
                        <h2 id="latest-calls" className="truncate text-[10px] font-black uppercase tracking-[0.1em] text-slate-400">
                          Panggilan Terbaru
                        </h2>
                      </div>
                      {recentCall ? (
                        <div className="mt-1 flex items-baseline justify-between gap-1.5">
                          <p className="font-mono text-xl font-black leading-none tracking-tight text-white">
                            {recentCall.ticket_code}
                          </p>
                          <span className="truncate rounded-md border border-white/15 bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-bold text-slate-200">
                            {recentCall.counter_name || "Loket"}
                          </span>
                        </div>
                      ) : (
                        <p className="mt-1.5 text-[11px] font-bold text-slate-400">Menunggu panggilan</p>
                      )}
                      <p className="mt-1 truncate text-[10px] font-semibold text-slate-400">
                        {recentCall ? `${recentCall.service_code} · ${recentCall.service_name}` : "Riwayat panggilan sebelumnya"}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-[#3a2468]/70 bg-[#1a0f35]/95 px-3 py-2 shadow-sm">
                      <div className="flex items-center justify-between gap-1.5">
                        <p className="truncate text-[10px] font-black uppercase tracking-[0.1em] text-slate-400">
                          No. Antrian Berikutnya
                        </p>
                      </div>
                      <div className="mt-1 flex items-baseline justify-between gap-1.5">
                        <p className="font-mono text-xl font-black leading-none tracking-tight text-white">
                          {nextTicket?.ticket_code || "—"}
                        </p>
                        {nextTicket ? (
                          <span className="shrink-0 rounded-md border border-[#E5A93C]/40 bg-[#E5A93C]/15 px-1.5 py-0.5 text-[10px] font-black text-[#F3CA62]">
                            Siap
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 truncate text-[10px] font-semibold text-slate-400">
                        {nextTicket ? `${nextTicket.service_code} · ${nextTicket.service_name}` : "Belum ada nomor berikutnya"}
                      </p>
                    </div>
                  </div>
                </div>
              </section>
            </div>



            <section className="tv-price-panel flex min-h-0 flex-1 flex-col overflow-hidden" aria-label="Harga emas">
              <div className="tv-price-body flex min-h-0 flex-1 flex-col">
                {display?.gold_prices ? <GoldPrices data={display.gold_prices} compact showUpdated={false} /> : <p className="rounded-2xl border border-dashed border-white/20 bg-[#1a0f35]/80 px-4 py-8 text-center text-sm font-semibold text-slate-300">Harga emas sementara tidak tersedia. Data akan diperbarui otomatis.</p>}
              </div>
            </section>

            <section className="tv-services flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-1.5 pb-0.5" aria-label="Layanan aktif">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1.5 text-[10px] font-black uppercase tracking-wider text-slate-400">Layanan</span>
                {display?.services.filter((service) => service.active).map((service) => (
                  <span key={service.id} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-2.5 py-1 text-[11px] font-bold text-slate-200">
                    <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] font-black text-[#E5A93C]">{service.code}</span>
                    {service.name}
                  </span>
                ))}
              </div>
              <p className="text-[11px] font-semibold text-slate-300">
                <span className="mr-1.5 text-[#E5A93C]">✦</span>
                Selamat datang di <span className="font-bold text-white">Raja Emas Indonesia - Cabang {display?.branch?.name ?? branchCode}</span> · Pengecekan menggunakan XRF dan transparan.
              </p>
            </section>
          </>
        )}
      </div>
      <div className="sr-only" aria-live="assertive" aria-atomic="true">{announcement}</div>
    </main>
  );
}
