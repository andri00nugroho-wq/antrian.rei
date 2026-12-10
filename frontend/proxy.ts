import { NextRequest, NextResponse } from "next/server";

function getTrackingHosts(): Set<string> {
  const hosts = new Set<string>();
  const raw = process.env.TRACKING_HOSTS ?? "";
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase().split(":")[0];
    if (clean) hosts.add(clean);
  }
  const trackingUrl = process.env.NEXT_PUBLIC_TRACKING_BASE_URL ?? "";
  if (trackingUrl) {
    try {
      const parsed = new URL(trackingUrl);
      if (parsed.hostname) hosts.add(parsed.hostname.toLowerCase());
    } catch {
      // Ignore invalid URL in env.
    }
  }
  return hosts;
}

function isTrackingHost(request: NextRequest): boolean {
  const host = (request.headers.get("x-forwarded-host") || request.headers.get("host") || "")
    .split(",")[0]
    .trim()
    .split(":")[0]
    .toLowerCase();
  if (!host) return false;
  const configured = getTrackingHosts();
  if (configured.has(host)) return true;
  return host.startsWith("track.");
}

function isAllowedTrackingPath(pathname: string, method: string): boolean {
  if (pathname.startsWith("/t/") || pathname.startsWith("/r/") || pathname.startsWith("/antrian/")) return true;
  if (pathname.startsWith("/_next/") || pathname === "/logo-rei-2.webp" || pathname === "/favicon.ico") return true;
  if (pathname.startsWith("/api/ws/") || pathname.startsWith("/ws/")) return true;
  if (pathname.startsWith("/api/tickets/")) {
    const rest = pathname.slice("/api/tickets/".length);
    if (!rest || rest === "backup") return false;
    const parts = rest.split("/").filter(Boolean);
    if (parts.length === 1 && method === "GET") return true;
    if (parts.length === 2 && method === "GET" && parts[1] === "rating") return true;
    if (parts.length === 2 && method === "POST" && (parts[1] === "cancel" || parts[1] === "survey")) return true;
    return false;
  }
  return false;
}

function buildCspHeader(): string {
  const isDev = process.env.NODE_ENV !== "production";
  const scriptSrc = isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'";
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' ws: wss: https:",
    "media-src 'self' blob: https:",
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

const CSP_HEADER = buildCspHeader();

export default function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/healthz") {
    return NextResponse.next();
  }

  if (isTrackingHost(request) && !isAllowedTrackingPath(pathname, request.method)) {
    return new NextResponse("Not Found", { status: 404 });
  }

  if (pathname.startsWith("/api/") || pathname.startsWith("/ws/")) {
    const headers = new Headers(request.headers);
    headers.delete("origin");
    return NextResponse.next({ request: { headers } });
  }

  if (
    pathname.startsWith("/_next/") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt" ||
    pathname === "/manifest.webmanifest" ||
    pathname.startsWith("/logo-rei") ||
    pathname === "/login-background-685055ff3366.webp" ||
    pathname === "/kiosk-emas.webp" ||
    pathname === "/emas-rei.webp"
  ) {
    return NextResponse.next();
  }

  const response = NextResponse.next();
  response.headers.set("Content-Security-Policy", CSP_HEADER);
  response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "SAMEORIGIN");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(self), microphone=(), geolocation=(self)");
  return response;
}
