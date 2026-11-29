import type { Metadata, Viewport } from "next";
import { Nunito } from "next/font/google";
import "@fortawesome/fontawesome-svg-core/styles.css";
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
    icon: "/logo-rei-2.png",
    shortcut: "/logo-rei-2.png",
    apple: "/logo-rei-2.png",
  },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#371f76",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" className={nunito.variable} data-scroll-behavior="smooth" suppressHydrationWarning>
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
