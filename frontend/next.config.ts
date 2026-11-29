import type { NextConfig } from "next";

const backendApiUrl = (process.env.BACKEND_API_URL ?? "http://127.0.0.1:8000").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${backendApiUrl}/api/:path*` },
      { source: "/ws/:path*", destination: `${backendApiUrl}/ws/:path*` },
    ];
  },
};

export default nextConfig;
