"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { LoginScreen, type LoginAuthMethod } from "@/components/login-screen";
import { LoadingState } from "@/components/ui";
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
  const [authMethod, setAuthMethod] = useState<LoginAuthMethod>("monitor_cs");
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
      setError(authMethod === "monitor_cs" ? "Masukkan username dan PIN Monitoring CS." : "Masukkan email dan kata sandi.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result =
        authMethod === "monitor_cs"
          ? await api.staffLogin(email.trim(), password)
          : await api.login(email.trim(), password);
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
    <LoginScreen
      mode="portal"
      authMethod={authMethod}
      onAuthMethodChange={(method) => {
        setAuthMethod(method);
        setError(null);
        setPassword("");
      }}
      email={email}
      password={password}
      error={error}
      submitting={submitting}
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      onSubmit={submit}
    />
  );
}
