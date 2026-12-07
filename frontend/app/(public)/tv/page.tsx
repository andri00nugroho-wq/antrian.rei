"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { BranchDeviceGate } from "@/components/branch-device-gate";
import { KioskBackground } from "@/components/kiosk-background";
import { Icon } from "@/components/icon";
import { TvGoldChart } from "@/components/tv-gold-chart";
import { ErrorState, LoadingState, cx } from "@/components/ui";
import { api, mediaUrl } from "@/lib/api";
import { errorMessage, formatClock, formatDate, formatGoldProductName, formatTime } from "@/lib/format";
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
  return (
    <BranchDeviceGate label="TV Display">
      {({ branchCode }) => <TvContent branchCode={branchCode} />}
    </BranchDeviceGate>
  );
}

function TvContent({ branchCode }: { branchCode: string }) {
  const [display, setDisplay] = useState<DisplayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [now, setNow] = useState<Date | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [failedVideoUrl, setFailedVideoUrl] = useState<string | null>(null);
  const [loadedYouTubeUrl, setLoadedYouTubeUrl] = useState<string | null>(null);
  const [rightPanelMode, setRightPanelMode] = useState<"video" | "chart">("video");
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
    if (!background) setLoading(true);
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
    }
  }, [branchCode]);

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
      } catch {
        // Ignore autoplay unlock errors until user interaction.
      }
    };
    unlockAudio();
    window.addEventListener("pointerdown", unlockAudio, { passive: true });
    window.addEventListener("touchstart", unlockAudio, { passive: true });
    window.addEventListener("keydown", unlockAudio, { passive: true });

    return () => {
      clearInterval(timer);
      clearInterval(refreshTimer);
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("touchstart", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
      window.speechSynthesis?.removeEventListener("voiceschanged", loadVoices);
      if (speakTimer.current) window.clearTimeout(speakTimer.current);
      window.speechSynthesis?.cancel();
    };
  }, [loadDisplay]);

  useQueueSocket<DisplayData>(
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

  const speechQueueRef = useRef<CalledTicket[]>([]);
  const isSpeakingRef = useRef(false);

  const playNextQueuedCall = useCallback(() => {
    if (mutedRef.current || isSpeakingRef.current) return;
    const nextCall = speechQueueRef.current.shift();
    if (!nextCall) {
      setIsSpeaking(false);
      return;
    }
    if (!("speechSynthesis" in window)) {
      setSpeechError("Browser ini tidak mendukung pengumuman suara.");
      speechQueueRef.current = [];
      isSpeakingRef.current = false;
      setIsSpeaking(false);
      return;
    }
    isSpeakingRef.current = true;
    setIsSpeaking(true);
    void playCallChime();

    const voices = voicesRef.current.length ? voicesRef.current : window.speechSynthesis.getVoices();
    const voice = voices.find((item) => item.lang.toLowerCase() === "id-id") ?? voices.find((item) => item.lang.toLowerCase().startsWith("id"));
    const spokenCode = nextCall.ticket_code
      .replace(/-/g, " ")
      .split("")
      .filter((char) => char.trim().length > 0)
      .join(", ");
    const text = `Nomor antrean ${spokenCode}, layanan ${nextCall.service_name}, silakan menuju ${nextCall.counter_name}.`;
    setAnnouncement(text);

    if (speakTimer.current) window.clearTimeout(speakTimer.current);
    speakTimer.current = window.setTimeout(() => {
      if (mutedRef.current) {
        speechQueueRef.current = [];
        isSpeakingRef.current = false;
        setIsSpeaking(false);
        return;
      }
      window.speechSynthesis.resume();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "id-ID";
      utterance.rate = 0.92;
      utterance.pitch = 1;
      if (voice) utterance.voice = voice;
      const finishCurrent = () => {
        isSpeakingRef.current = false;
        playNextQueuedCall();
      };
      utterance.onerror = (event) => {
        if (event.error !== "not-allowed" && event.error !== "canceled" && event.error !== "interrupted") {
          setSpeechError("Pengumuman suara tidak dapat diputar oleh browser.");
        }
        finishCurrent();
      };
      utterance.onend = finishCurrent;
      window.speechSynthesis.speak(utterance);
    }, 350);
  }, [playCallChime]);

  const speakCalls = useCallback((calls: CalledTicket[]) => {
    if (!calls.length || mutedRef.current) return;
    const sorted = [...calls].sort((a, b) => new Date(a.called_at ?? 0).getTime() - new Date(b.called_at ?? 0).getTime());
    const existingSigs = new Set(speechQueueRef.current.map(callSignature));
    for (const call of sorted) {
      const sig = callSignature(call);
      if (!existingSigs.has(sig)) {
        speechQueueRef.current.push(call);
        existingSigs.add(sig);
      }
    }
    if (speechQueueRef.current.length > 6) {
      speechQueueRef.current = speechQueueRef.current.slice(-6);
    }
    playNextQueuedCall();
  }, [playNextQueuedCall]);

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
  const nextTickets = display?.next.slice(0, 5) ?? [];
  const hasChartHistory = Boolean(display?.gold_price_history?.length);
  const hasLmReiPrices = Boolean(display?.lm_rei_prices?.items?.length);
  const hasVideo = Boolean(display?.tv_video.enabled && videoUrl);

  const canShowSecondPhase = hasChartHistory || hasLmReiPrices;

  useEffect(() => {
    if (!canShowSecondPhase) {
      setRightPanelMode("video");
      return;
    }
    const delayMs = rightPanelMode === "video" ? 5 * 60 * 1000 : 3 * 60 * 1000;
    const timer = window.setTimeout(() => {
      setRightPanelMode((prev) => (prev === "video" ? "chart" : "video"));
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [canShowSecondPhase, rightPanelMode]);

  useEffect(() => {
    if (rightPanelMode === "video" && videoElRef.current) {
      videoElRef.current.currentTime = 0;
      void videoElRef.current.play().catch(() => {});
    }
  }, [rightPanelMode]);

  const showChartSlide = rightPanelMode === "chart" && hasChartHistory;
  const activeBottomTab: "karat" | "lm_rei" = rightPanelMode === "chart" && hasLmReiPrices ? "lm_rei" : "karat";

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
  const lmReiItems = display?.lm_rei_prices?.items ?? [];
  const lmReiRows: Array<typeof lmReiItems> = [];
  for (let i = 0; i < lmReiItems.length; i += 5) {
    lmReiRows.push(lmReiItems.slice(i, i + 5));
  }
  const formatLmReiLabel = (item: (typeof lmReiItems)[number]) => {
    const formattedWeight = item.weight_grams.toLocaleString("id-ID", { maximumFractionDigits: 2 });
    return item.code === "LMK-20" ? `Kitkat Gold ${formattedWeight} gr` : `${formattedWeight} gr`;
  };
  const buybackItems = buybackEntry?.[1]?.wilayah?.[0]?.harga.slice(0, 6) ?? [];

  return (
    <main
      className="tv-target-root relative flex min-h-dvh flex-col overflow-x-hidden overflow-y-auto bg-[#f6f6ff] text-[#0f052c] tabular-nums md:h-dvh md:overflow-hidden"
    >
      <KioskBackground />
      <style>{`
        @keyframes tvCallIn { 0% { opacity: 0; transform: translateY(14px) scale(0.96); } 60% { opacity: 1; } 100% { opacity: 1; transform: none; } }
        @keyframes tvRingPulse { 0% { box-shadow: 0 0 0 0 rgba(114,85,215,0.35), 0 16px 48px rgba(15,5,44,0.06); } 100% { box-shadow: 0 0 0 24px rgba(114,85,215,0), 0 16px 48px rgba(15,5,44,0.06); } }
        .tv-v1-glass { background: rgba(255,255,255,0.62); -webkit-backdrop-filter: blur(32px) saturate(160%); backdrop-filter: blur(32px) saturate(160%); border: 1px solid rgba(255,255,255,0.88); box-shadow: 0 16px 48px rgba(15,5,44,0.06), inset 0 1px 0 rgba(255,255,255,0.9); }
        .tv-v1-navbar { background: rgba(255,255,255,0.32); -webkit-backdrop-filter: blur(16px) saturate(140%); backdrop-filter: blur(16px) saturate(140%); }
        .tv-v1-ring { animation: tvRingPulse 1.4s ease-out 2; }
        .tv-v1-call { animation: tvCallIn 0.7s cubic-bezier(0.2,0.8,0.2,1) both; }
        @media (prefers-reduced-motion: reduce) { .tv-v1-ring, .tv-v1-call { animation: none; } }
        @media (min-width: 768px) {
          .tv-target-root { height: 100dvh; min-height: 0; }
          .tv-target-header { min-height: clamp(46px, 6.8dvh, 96px); padding-block: clamp(4px, 0.75dvh, 14px); }
          .tv-target-header-inner { max-width: none; padding-inline: clamp(16px, 2.2vw, 48px); }
          .tv-target-brand { gap: clamp(6px, 0.8vw, 14px); }
          .tv-target-brand-mark { height: clamp(26px, 3.6dvh, 52px); width: clamp(26px, 3.6dvh, 52px); }
          .tv-target-brand-name { font-size: clamp(11px, 1.45dvh, 22px); }
          .tv-target-header-tools { gap: clamp(8px, 1vw, 18px); }
          .tv-target-clock { gap: clamp(8px, 1vw, 18px); font-size: clamp(10px, 1.35dvh, 20px); }
          .tv-target-time { font-size: clamp(16px, 2.4dvh, 38px); }
          .tv-target-content { max-width: none; gap: clamp(6px, 1dvh, 18px); padding: clamp(8px, 1.15dvh, 24px) clamp(16px, 2.2vw, 48px); }
          .tv-target-title-row h1 { font-size: clamp(14px, 2.1dvh, 34px); line-height: 1.2; }
          .tv-target-title-row p { font-size: clamp(10px, 1.3dvh, 20px); line-height: 1.25; }
          .tv-target-grid { grid-template-columns: clamp(240px, 27vw, 560px) minmax(0, 1fr); gap: clamp(10px, 1.35vw, 28px); min-height: 0; }
          .tv-target-left { display: grid; grid-template-rows: auto minmax(0, 1fr); gap: clamp(8px, 1.2dvh, 20px); min-height: 0; }
          .tv-target-right { display: grid; grid-template-rows: minmax(0, 1fr) auto; gap: clamp(8px, 1.2dvh, 20px); min-height: 0; }
          .tv-target-queue { min-height: 0; gap: clamp(6px, 1.1dvh, 18px); padding: clamp(10px, 1.45dvh, 28px) clamp(12px, 1.4vw, 30px); border-radius: clamp(14px, 1.8dvh, 28px); }
          .tv-target-ticket-label { font-size: clamp(10px, 1.3dvh, 20px); }
          .tv-target-ticket-code { margin-top: clamp(2px, 0.45dvh, 8px); font-size: clamp(2.6rem, 7.4dvh, 8.25rem); }
          .tv-target-counter { margin-top: clamp(4px, 0.6dvh, 12px); gap: clamp(6px, 0.8vw, 14px); font-size: clamp(0.95rem, 2.05dvh, 2.25rem); }
          .tv-target-counter-rule { width: clamp(12px, 1.4vw, 26px); }
          .tv-target-queue-list { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: clamp(8px, 1vw, 18px); padding: clamp(6px, 0.9dvh, 16px) clamp(10px, 1.1vw, 20px); border-radius: clamp(10px, 1.3dvh, 20px); }
          .tv-target-queue-recent { padding-left: clamp(8px, 1vw, 18px); }
          .tv-target-section-title { font-size: clamp(9px, 1.15dvh, 16px); }
          .tv-target-ticket-list { gap: clamp(6px, 0.8vw, 14px); }
          .tv-target-ticket-list li { gap: clamp(6px, 0.8vw, 14px); }
          .tv-target-queue-code { font-size: clamp(0.9rem, 1.95dvh, 2rem); }
          .tv-target-buyback { min-height: 0; overflow: hidden; gap: clamp(4px, 0.75dvh, 14px); padding: clamp(10px, 1.35dvh, 26px) clamp(12px, 1.4vw, 30px); border-radius: clamp(14px, 1.8dvh, 28px); }
          .tv-target-buyback-title { font-size: clamp(0.85rem, 1.75dvh, 1.75rem); }
          .tv-target-buyback-list { flex: 1; min-height: 0; justify-content: space-evenly; }
          .tv-target-buyback-row { padding-block: clamp(2px, 0.45dvh, 10px); }
          .tv-target-buyback-name, .tv-target-buyback-value { font-size: clamp(0.7rem, 1.45dvh, 1.45rem); line-height: 1.2; }
          .tv-target-video { min-height: 0; height: 100%; border-radius: clamp(14px, 1.8dvh, 28px); }
          .tv-target-karat { min-height: 0; gap: clamp(4px, 0.8dvh, 14px); padding: clamp(10px, 1.35dvh, 24px) clamp(12px, 1.4vw, 30px); border-radius: clamp(14px, 1.8dvh, 28px); }
          .tv-target-karat-title { font-size: clamp(0.85rem, 1.7dvh, 1.7rem); }
          .tv-target-updated { height: clamp(20px, 2.7dvh, 36px); padding-inline: clamp(8px, 0.9vw, 16px); font-size: clamp(9px, 1.15dvh, 15px); }
          .tv-target-karat-cell { padding: clamp(3px, 0.55dvh, 10px) clamp(6px, 0.65vw, 14px); border-radius: clamp(8px, 1dvh, 16px); }
          .tv-target-karat-name { font-size: clamp(0.625rem, 1.22dvh, 1.15rem); line-height: 1.2; }
          .tv-target-karat-value { font-size: clamp(0.72rem, 1.5dvh, 1.4rem); line-height: 1.2; }
        }
      `}</style>

      <a href="#tv-content" className="skip-link">Lewati ke informasi antrian</a>

      <header className="tv-target-header tv-v1-navbar relative z-10 min-h-[76px] shrink-0 border-b border-white/60 py-3">
        <div className="tv-target-header-inner mx-auto flex h-full w-full max-w-[1920px] items-center justify-between gap-2 px-4 sm:px-6 lg:px-10">
          <div className="tv-target-brand inline-flex min-w-0 items-center gap-2.5">
            <Image
              src="/logo-rei-2.webp"
              alt="Logo Raja Emas Indonesia"
              width={32}
              height={32}
              sizes="32px"
              className="tv-target-brand-mark h-8 w-8 shrink-0 object-contain"
              priority
            />
            <span
              className="tv-target-brand-name whitespace-nowrap text-sm font-bold uppercase tracking-[0.01em] text-[#966e0e] sm:text-base"
              style={{ fontFamily: "var(--font-open-sans), 'Open Sans', sans-serif" }}
            >
              Raja Emas Indonesia
            </span>
          </div>

          <div className="tv-target-header-tools flex flex-wrap items-center justify-end gap-2.5 sm:gap-3.5">
            {!fullscreen ? (
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#d4d4d4] bg-white/70 text-[#525252] transition hover:bg-white"
                aria-label="Tampilkan layar penuh"
                title="Layar penuh"
              >
                <Icon name="expand" />
              </button>
            ) : null}
            <p className="tv-target-clock flex items-baseline gap-2.5 text-xs text-[#525252] sm:gap-3 sm:text-sm">
              <span>{now ? formatDate(now.toISOString(), { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "Memuat tanggal"}</span>
              <span className="tv-target-time font-mono text-xl font-semibold tracking-tight text-[#0f052c] sm:text-2xl">
                {now ? formatClock(now).slice(0, 5).replace(":", ".") : "--.--"}
              </span>
            </p>
          </div>
        </div>
      </header>

      <div id="tv-content" className="tv-target-content relative z-10 mx-auto flex w-full max-w-[1920px] flex-1 flex-col gap-2.5 px-4 py-2.5 sm:px-6 md:min-h-0 md:px-6 md:py-3 lg:px-10">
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

            <div className="tv-target-title-row shrink-0 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#371f76] sm:text-2xl">
                  Selamat datang di Raja Emas Indonesia
                </h1>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#525252] sm:text-sm">
                  <svg className="h-4 w-4 shrink-0 text-[#525252]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 21s-6-5.686-6-10a6 6 0 1 1 12 0c0 4.314-6 10-6 10z" />
                    <circle cx="12" cy="11" r="2.5" />
                  </svg>
                  <span>{(display?.branch?.name ?? branchCode).replace(/\s*-\s*/g, " \u2013 ")}</span>
                </p>
              </div>
            </div>

            <div className="tv-target-grid grid flex-1 gap-4 md:min-h-0 md:grid-cols-[minmax(220px,0.47fr)_minmax(0,1fr)] lg:grid-cols-[minmax(330px,430px)_minmax(0,1fr)]">
              {/* LEFT COLUMN: Antrian + Harga Jual */}
              <div className="tv-target-left flex flex-col gap-3.5 md:min-h-0">
                <section
                  aria-label="Antrian"
                  aria-live="polite"
                  className={cx(
                    "tv-target-queue relative flex shrink-0 flex-col gap-3.5 overflow-hidden rounded-[1.5rem] border border-[#dfd8fb] bg-gradient-to-b from-white via-white to-[#f7f4ff] px-5 py-4 shadow-[0_20px_44px_-18px_rgba(55,31,118,0.22),0_4px_12px_rgba(15,5,44,0.05),inset_0_1px_0_#ffffff] sm:px-6",
                    callFlash && "tv-v1-ring border-[#b78e1a]"
                  )}
                >
                  <div className="tv-target-queue-main flex flex-col items-center text-center">
                    <span className="tv-target-ticket-label text-xs font-medium tracking-normal text-[#737373] sm:text-sm">
                      Nomor antrian
                    </span>
                    <p
                      key={activeCall ? `${activeCall.id}-${activeCall.call_count}` : "empty"}
                      className={cx(
                        "tv-target-ticket-code mt-1.5 font-mono text-6xl font-bold leading-none tracking-[-0.04em] text-[#5532aa] drop-shadow-[0_6px_18px_rgba(85,50,170,0.16)] sm:text-[5.5rem] xl:text-[6.25rem]",
                        callFlash && "tv-v1-call"
                      )}
                    >
                      {activeCall ? activeCall.ticket_code : "---"}
                    </p>
                    <p className={cx("tv-target-counter mt-2 inline-flex items-center gap-2.5 px-2 py-0.5 text-xl font-bold text-[#8f670c] sm:text-2xl", callFlash && "tv-v1-call")}>
                      <span aria-hidden="true" className="tv-target-counter-rule h-[2.5px] w-5 rounded-full bg-[#8f670c]" />
                      <span>{activeCall ? activeCall.counter_name || "Counter" : "Menunggu"}</span>
                      <span aria-hidden="true" className="tv-target-counter-rule h-[2.5px] w-5 rounded-full bg-[#8f670c]" />
                    </p>
                  </div>

                  <div className="tv-target-queue-list grid grid-cols-[130px_minmax(0,1fr)] gap-3.5 rounded-2xl border border-[#eceafe] bg-[#f8f7fe] px-4 py-2.5 shadow-[inset_0_1px_2px_rgba(15,5,44,0.04)]">
                    <div className="tv-target-queue-next flex flex-col gap-0.5">
                      <h2 className="tv-target-section-title text-[11px] font-medium text-[#525252] sm:text-xs">Antrian berikutnya</h2>
                      <ul className="tv-target-ticket-list flex flex-wrap items-stretch gap-3">
                        {nextTickets.length ? (
                          nextTickets.map((item, idx) => (
                            <li key={`${item.service_code}-${idx}`}>
                              <span className="tv-target-queue-code whitespace-nowrap font-mono text-xl font-semibold text-[#0f052c] sm:text-2xl">
                                {item.ticket_code}
                              </span>
                            </li>
                          ))
                        ) : (
                          <li className="flex h-7 items-center gap-1.5" aria-label="Kosong">
                            <span className="h-[3px] w-3.5 rounded-full bg-purple-200" />
                            <span className="h-[3px] w-3.5 rounded-full bg-purple-200" />
                            <span className="h-[3px] w-3.5 rounded-full bg-purple-200" />
                          </li>
                        )}
                      </ul>
                    </div>
                    <div className="tv-target-queue-recent flex flex-col gap-0.5 border-l border-[#e3dffb] pl-3.5">
                      <h2 className="tv-target-section-title text-[11px] font-medium text-[#525252] sm:text-xs">Panggilan terakhir</h2>
                      <ul className="tv-target-ticket-list flex flex-wrap items-stretch gap-3">
                        {recentCalls.length ? (
                          recentCalls.map((item, idx) => (
                            <li key={item.id} className="flex items-stretch gap-3">
                              {idx > 0 ? <span role="presentation" aria-hidden="true" className="w-px self-stretch bg-[#dcd7fa]" /> : null}
                              <span className="tv-target-queue-code whitespace-nowrap font-mono text-xl font-semibold text-[#0f052c] sm:text-2xl">
                                {item.ticket_code}
                              </span>
                            </li>
                          ))
                        ) : (
                          <li className="flex h-7 items-center gap-1.5" aria-label="Kosong">
                            <span className="h-[3px] w-3.5 rounded-full bg-purple-200" />
                            <span className="h-[3px] w-3.5 rounded-full bg-purple-200" />
                            <span className="h-[3px] w-3.5 rounded-full bg-purple-200" />
                          </li>
                        )}
                      </ul>
                    </div>
                  </div>
                </section>

                <section
                  aria-label="Harga beli per gram"
                  className="tv-target-buyback tv-v1-glass flex flex-col gap-2 rounded-[1.5rem] border border-white/90 px-5 py-3.5 shadow-[0_18px_42px_-18px_rgba(39,19,88,0.16),0_2px_8px_rgba(15,5,44,0.04)] sm:px-6 sm:py-4 md:min-h-0"
                >
                  <div className="flex shrink-0 items-baseline justify-between gap-2">
                    <h2 className="tv-target-buyback-title text-base font-bold text-[#0f052c] sm:text-lg">
                      Harga beli <span className="text-xs font-normal text-[#737373]">(per gram)</span>
                    </h2>
                  </div>
                  {buybackItems.length ? (
                    <ul className="tv-target-buyback-list flex flex-col divide-y divide-[#eceafe]">
                      {buybackItems.map((row, idx) => (
                        <li key={`${row.produk}-${idx}`} className="tv-target-buyback-row flex items-baseline justify-between gap-3 py-1.5">
                          <span className="tv-target-buyback-name truncate text-sm font-medium text-[#525252] sm:text-[0.9375rem]" title={row.produk}>
                            {formatGoldProductName(row.produk)}
                          </span>
                          <span className="tv-target-buyback-value shrink-0 font-mono text-sm font-bold text-[#371f76] sm:text-base">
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
              <div className="tv-target-right flex min-w-0 flex-col gap-3.5 md:min-h-0">
                <section
                  aria-label={showChartSlide ? "Grafik harga LM Raja Emas Indonesia" : "Video perusahaan"}
                  className="tv-target-video relative flex aspect-video min-h-[200px] flex-1 overflow-hidden rounded-[1.5rem] md:aspect-auto md:min-h-0"
                >
                  <div
                    className={cx(
                      "flex h-full w-[200%] shrink-0 transition-transform duration-[900ms] ease-[cubic-bezier(0.65,0,0.35,1)]",
                      showChartSlide ? "-translate-x-1/2" : "translate-x-0",
                    )}
                  >
                    <div className="h-full w-1/2 shrink-0 overflow-hidden rounded-[1.5rem] border border-[#4c2e8a]/35 bg-[#120729] text-[#eceafe] shadow-[0_22px_50px_-18px_rgba(39,19,88,0.48),inset_0_1px_0_rgba(255,255,255,0.16)]">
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
                            muted={effectiveVideoMuted || showChartSlide}
                            loop={!canShowSecondPhase}
                            playsInline
                            controls={!showChartSlide}
                            preload="metadata"
                            onError={() => setFailedVideoUrl(videoUrl)}
                            onEnded={() => {
                              if (canShowSecondPhase) {
                                setRightPanelMode("chart");
                                return;
                              }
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
                        <div className="tv-target-video-empty flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#2b155e] via-[#210f4a] to-[#160836] px-6 text-center text-[#eceafe]">
                          <span className="tv-target-play-icon flex h-[74px] w-[74px] items-center justify-center rounded-full border border-white/30 bg-white/[0.14] text-white shadow-[0_10px_30px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.3)] backdrop-blur-md">
                            <Icon name="play" size="lg" />
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="h-full w-1/2 shrink-0 overflow-hidden rounded-[1.5rem] border border-white/90">
                      <TvGoldChart history={display?.gold_price_history ?? []} />
                    </div>
                  </div>
                </section>

                <section
                  aria-label="Informasi harga"
                  className="tv-target-karat tv-v1-glass flex shrink-0 flex-col gap-2 rounded-[1.5rem] border border-white/90 px-5 py-3.5 shadow-[0_18px_42px_-18px_rgba(39,19,88,0.16),0_2px_8px_rgba(15,5,44,0.04)] sm:px-6 sm:py-4"
                >
                  <div className="tv-target-karat-header flex flex-wrap items-center justify-between gap-2">
                    <ul className="flex items-center gap-6" aria-label="Kategori harga">
                      <li className="relative pb-2">
                        <span
                          className={cx(
                            "text-base font-bold transition-colors duration-300 sm:text-lg",
                            activeBottomTab === "karat" ? "text-[#0f052c]" : "text-[#737373]",
                          )}
                        >
                          Harga emas per karat
                        </span>
                        <span
                          aria-hidden="true"
                          className={cx(
                            "absolute bottom-0 left-0 right-0 h-[3px] origin-left rounded-full bg-[#371f76] transition-transform duration-500",
                            activeBottomTab === "karat" ? "scale-x-100" : "scale-x-0",
                          )}
                        />
                      </li>
                      {hasLmReiPrices ? (
                        <li className="relative pb-2">
                          <span
                            className={cx(
                              "tv-target-karat-title text-base font-bold transition-colors duration-300 sm:text-lg",
                              activeBottomTab === "lm_rei" ? "text-[#0f052c]" : "text-[#737373]",
                            )}
                          >
                            Harga LM Raja Emas
                          </span>
                          <span
                            aria-hidden="true"
                            className={cx(
                              "absolute bottom-0 left-0 right-0 h-[3px] origin-left rounded-full bg-[#371f76] transition-transform duration-500",
                              activeBottomTab === "lm_rei" ? "scale-x-100" : "scale-x-0",
                            )}
                          />
                        </li>
                      ) : null}
                    </ul>
                    {(activeBottomTab === "lm_rei" ? display?.lm_rei_prices?.updated_at : display?.gold_prices?.diperbarui) ? (
                      <span className="tv-target-updated inline-flex h-7 items-center gap-1.5 rounded-full border border-[#ead48e] bg-gradient-to-r from-[#fbf7ec] to-[#f6efd9] px-3 text-xs font-semibold text-[#4a2f0c] shadow-sm">
                        <Icon name="refresh" className="text-[#966E0E]" />
                        Diperbarui{" "}
                        {formatTime(
                          (activeBottomTab === "lm_rei" ? display?.lm_rei_prices?.updated_at : display?.gold_prices?.diperbarui) ?? "",
                        ).replace(":", ".")}
                      </span>
                    ) : null}
                  </div>

                  {activeBottomTab === "lm_rei" ? (
                    <div className="tv-target-karat-rows flex flex-col">
                      {lmReiRows.map((rowGroup, rowIdx) => (
                        <div key={`lm-row-${rowIdx}`} className="tv-target-karat-row flex flex-col">
                          {rowIdx > 0 ? <div role="presentation" aria-hidden="true" className="my-1 h-px bg-[#eceafe]" /> : null}
                          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3 md:grid-cols-5">
                            {rowGroup.map((item) => {
                              const isKitkat = item.code === "LMK-20";
                              return (
                                <div
                                  key={item.code}
                                  className={cx(
                                    "tv-target-karat-cell flex min-w-0 flex-col justify-center rounded-xl border px-2.5 py-1",
                                    isKitkat
                                      ? "border-[#ead48e] bg-gradient-to-br from-[#fbf7ec] to-[#f6efd9] shadow-[0_4px_12px_-8px_rgba(150,110,14,0.45)]"
                                      : "border-transparent bg-white/45",
                                  )}
                                >
                                  <span
                                    className={cx(
                                      "tv-target-karat-name truncate text-xs sm:text-[0.8125rem]",
                                      isKitkat ? "font-bold text-[#966E0E]" : "font-medium text-[#525252]",
                                    )}
                                  >
                                    {formatLmReiLabel(item)}
                                  </span>
                                  <span className="tv-target-karat-value whitespace-nowrap font-mono text-sm font-bold text-[#371f76] sm:text-[0.9375rem]">
                                    {formatRpPrice(item.price_format, item.price)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : karatRows.length ? (
                    <div className="tv-target-karat-rows flex flex-col">
                      {karatRows.map((rowGroup, rowIdx) => (
                        <div key={`karat-row-${rowIdx}`} className="tv-target-karat-row flex flex-col">
                          {rowIdx > 0 ? <div role="presentation" aria-hidden="true" className="my-1 h-px bg-[#eceafe]" /> : null}
                          <div className="tv-target-karat-items grid grid-cols-3 gap-x-3 gap-y-1.5 sm:grid-cols-4 md:grid-cols-7">
                            {rowGroup.map((row, idx) => {
                              const isFirst = rowIdx === 0 && idx === 0;
                              return (
                                <div
                                  key={`${row.produk}-${idx}`}
                                  className={cx(
                                    "tv-target-karat-cell flex min-w-0 flex-col justify-center rounded-xl border px-2.5 py-1",
                                    isFirst
                                      ? "border-[#ead48e] bg-gradient-to-br from-[#fbf7ec] to-[#f6efd9] shadow-[0_4px_12px_-8px_rgba(150,110,14,0.45)]"
                                      : "border-transparent bg-white/45"
                                  )}
                                >
                                  <span
                                    className={cx(
                                      "tv-target-karat-name truncate text-xs sm:text-[0.8125rem]",
                                      isFirst ? "font-bold text-[#966E0E]" : "font-medium text-[#525252]"
                                    )}
                                    title={formatGoldProductName(row.produk)}
                                  >
                                    {formatGoldProductName(row.produk)}
                                  </span>
                                  <span className="tv-target-karat-value whitespace-nowrap font-mono text-sm font-bold text-[#371f76] sm:text-[0.9375rem]">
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
