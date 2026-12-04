import type { Metadata, Viewport } from "next";
import { Nunito } from "next/font/google";
import { headers } from "next/headers";
import "@fortawesome/fontawesome-svg-core/styles.css";
import { TopLoader } from "@/components/top-loader";
import "./globals.css";

const nunito = Nunito({
  subsets: ["latin"],
  variable: "--font-nunito",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "Antrian REI — Raja Emas Indonesia", template: "%s | Antrian REI" },
  description: "Layanan antrian Raja Emas Indonesia untuk kiosk, booking, loket, dan TV.",
  applicationName: "Antrian REI",
  icons: {
    icon: "/logo-rei-2.webp",
    shortcut: "/logo-rei-2.webp",
    apple: "/logo-rei-2.webp",
  },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#371f76",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="id" className={nunito.variable} data-scroll-behavior="smooth" data-csp-nonce={nonce} suppressHydrationWarning>
      <body className="min-h-dvh antialiased">
        <TopLoader />
        {children}
      </body>
    </html>
  );
}
