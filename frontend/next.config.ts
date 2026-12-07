import type { NextConfig } from "next";

const backendApiUrl = (process.env.BACKEND_API_URL ?? "http://127.0.0.1:8000").replace(/\/+$/, "");
const buildId = process.env.NEXT_PUBLIC_BUILD_ID || String(Date.now());

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  compress: false,
  env: {
    NEXT_PUBLIC_BUILD_ID: buildId,
  },
  experimental: {
    proxyClientMaxBodySize: "105mb",
    optimizePackageImports: [
      "@fortawesome/free-solid-svg-icons",
      "@fortawesome/free-regular-svg-icons",
      "@fortawesome/free-brands-svg-icons",
    ],
  },
  async headers() {
    return [
      {
        source: "/:asset(login-background-685055ff3366\\.webp|logo-rei\\.webp|logo-rei-2\\.webp|emas-rei\\.webp|kiosk-emas\\.webp|favicon\\.ico)",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/((?!_next/static|_next/image|api|ws|.*\\.(?:webp|png|jpg|jpeg|svg|ico|woff2?|mp4|webm|css|js)$).*)",
        headers: [
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, proxy-revalidate" },
          { key: "Pragma", value: "no-cache" },
          { key: "Expires", value: "0" },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${backendApiUrl}/api/:path*` },
      { source: "/ws/:path*", destination: `${backendApiUrl}/ws/:path*` },
    ];
  },
};

export default nextConfig;
