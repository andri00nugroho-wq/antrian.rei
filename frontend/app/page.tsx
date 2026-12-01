"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { BrandLogo, BrandMark } from "@/components/public-shell";
import { Icon } from "@/components/icon";
import { Alert, Button, Field, Input, LoadingState } from "@/components/ui";
import { api, clearAccessToken, getAccessToken, setAccessToken, setStoredUser } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import type { User } from "@/lib/types";

function roleHomePath(role: User["role"]): string {
  if (role === "superadmin") return "/superadmin";
  if (role === "admin") return "/admin";
  return "/loket";
}

export default function HomePage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = getAccessToken();
    if (!token) {
      setChecking(false);
      return;
    }
    api.me()
      .then((user) => {
        if (!user.active) throw new Error("Akun Anda tidak aktif.");
        setStoredUser(user);
        router.replace(roleHomePath(user.role));
      })
      .catch(() => {
        clearAccessToken();
        setChecking(false);
      });
  }, [router]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!email.trim() || !password) {
      setError("Masukkan email dan kata sandi.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await api.login(email.trim(), password);
      if (!result.user.active) throw new Error("Akun Anda tidak aktif. Hubungi administrator.");
      setAccessToken(result.access_token);
      setStoredUser(result.user);
      setPassword("");
      router.replace(roleHomePath(result.user.role));
    } catch (loginError) {
      setError(errorMessage(loginError));
    } finally {
      setSubmitting(false);
    }
  };

  if (checking) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#120729] px-4 text-white">
        <LoadingState label="Memeriksa sesi login..." />
      </main>
    );
  }

  return (
    <main className="grid min-h-dvh w-full lg:grid-cols-2">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[#120729] p-12 text-white xl:p-16 lg:flex">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: [
              "radial-gradient(circle at 82% 48%, rgba(229, 169, 60, 0.18), transparent 26rem)",
              "radial-gradient(circle at 18% 14%, rgba(124, 58, 237, 0.34), transparent 32rem)",
              "radial-gradient(circle at 75% 88%, rgba(91, 33, 182, 0.32), transparent 28rem)",
              "linear-gradient(145deg, #100526 0%, #1d0f3f 48%, #2a145c 100%)",
            ].join(", "),
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-10 top-1/2 h-[28rem] w-[28rem] -translate-y-1/2 bg-[url('/logo-rei-2.png')] bg-contain bg-right bg-no-repeat opacity-[0.14] drop-shadow-[0_0_45px_rgba(229,169,60,0.22)]"
        />
        <div className="relative flex items-center justify-between gap-4">
          <BrandLogo />
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-extrabold text-emerald-300 backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]" />
            Sistem Aktif
          </span>
        </div>

        <div className="relative my-10 max-w-lg space-y-6">
          <span className="inline-flex items-center gap-2 rounded-full border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-3.5 py-1.5 text-xs font-extrabold text-[#FDE08B] backdrop-blur-md">
            <Icon name="shield" className="text-[#E5A93C]" />
            Portal Internal Terproteksi
          </span>
          <h1 className="text-4xl font-black leading-[1.12] tracking-tight xl:text-5xl">
            Sistem Antrian<br />
            <span className="bg-gradient-to-r from-[#E5A93C] via-[#FDE08B] to-[#E5A93C] bg-clip-text text-transparent">
              Raja Emas Indonesia
            </span>
          </h1>
          <p className="max-w-md text-sm font-semibold leading-relaxed text-purple-100/80 xl:text-base">
            Masuk dengan akun petugas, admin cabang, atau superadmin untuk mengakses loket layanan, kiosk cabang, TV display, dan monitoring antrian.
          </p>

          <div className="grid grid-cols-3 gap-3 pt-2">
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#E5A93C]/15 text-[#E5A93C]"><Icon name="desktop" /></span>
              <p className="mt-3 text-xs font-black text-white">Loket &amp; Kiosk</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Akses per cabang</p>
            </div>
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#7C3AED]/30 text-purple-200"><Icon name="chart" /></span>
              <p className="mt-3 text-xs font-black text-white">TV &amp; Analitik</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Pantau real-time</p>
            </div>
            <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-4 shadow-[0_16px_40px_-18px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300"><Icon name="lock" /></span>
              <p className="mt-3 text-xs font-black text-white">Akses Terbatas</p>
              <p className="mt-0.5 text-[11px] text-purple-200/70">Khusus internal</p>
            </div>
          </div>
        </div>

        <div className="relative flex items-center justify-between border-t border-white/10 pt-6 text-xs font-bold text-purple-200/70">
          <span className="flex items-center gap-2.5"><Icon name="lock" className="text-emerald-400" />Hanya staf &amp; administrator berwenang</span>
          <span className="font-mono text-[11px] text-purple-300/50">RAJA EMAS INDONESIA</span>
        </div>
      </section>

      <section className="flex min-h-dvh items-center justify-center bg-[#FBFBFE] p-6 shadow-[-24px_0_60px_-30px_rgba(16,5,38,0.5)] sm:p-10 lg:p-16">
        <div className="w-full max-w-md">
          <div className="flex items-center gap-3 lg:hidden">
            <BrandMark className="h-11 w-11 rounded-2xl" priority />
            <div><p className="text-lg font-black text-ink">Antrian REI</p><p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-muted">Internal REI</p></div>
          </div>
          <div className="mt-8 lg:mt-0">
            <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-brand">Portal Login</p>
            <h2 className="mt-2 text-3xl font-black tracking-tight text-ink">Masuk ke sistem antrian</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">Gunakan akun Anda untuk membuka dashboard admin cabang, loket petugas, atau pusat kendali superadmin.</p>
          </div>
          <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
            <Field label="Email" htmlFor="home-login-email" required>
              <Input id="home-login-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="nama@rajaemasindonesia.co.id" autoComplete="username" required />
            </Field>
            <Field label="Kata sandi" htmlFor="home-login-password" required>
              <Input id="home-login-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Masukkan kata sandi" autoComplete="current-password" required />
            </Field>
            {error ? <Alert tone="danger">{error}</Alert> : null}
            <Button type="submit" size="lg" icon="lock" loading={submitting} className="w-full">Masuk</Button>
          </form>
        </div>
      </section>
    </main>
  );
}
