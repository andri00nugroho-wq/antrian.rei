import Link from "next/link";
import PublicShell, { BrandMark } from "@/components/public-shell";
import { Icon, type IconName } from "@/components/icon";
import { Card } from "@/components/ui";

const portalMenus: Array<{
  href: string;
  title: string;
  description: string;
  cta: string;
  icon: IconName;
  iconTone: string;
  tag: string;
  tagTone?: string;
  spanClass?: string;
}> = [
  {
    href: "/kiosk",
    title: "Kiosk Antrian Mandiri",
    description: "Pindai QR atau cetak nomor tiket mandiri setibanya di gerai Raja Emas Indonesia tanpa antri manual.",
    cta: "Buka Kiosk Cabang",
    icon: "qrcode",
    iconTone: "bg-purple-50 text-[#7C3AED] border border-purple-100 group-hover:bg-[#7C3AED] group-hover:text-white",
    tag: "Untuk Pengunjung",
    spanClass: "lg:col-span-2",
  },
  {
    href: "/booking",
    title: "Booking Jadwal Online",
    description: "Reservasi hari & jam kunjungan dari rumah. Datang langsung tepat waktu dengan jalur prioritas terjadwal.",
    cta: "Reservasi Kunjungan",
    icon: "calendarCheck",
    iconTone: "bg-purple-50 text-[#7C3AED] border border-purple-100 group-hover:bg-[#7C3AED] group-hover:text-white",
    tag: "Untuk Pengunjung",
    spanClass: "lg:col-span-2",
  },
  {
    href: "/loket",
    title: "Loket Petugas",
    description: "Panggil nomor antrian, verifikasi transaksi emas nasabah, dan selesaikan pelayanan dalam satu dasbor.",
    cta: "Masuk Loket Kerja",
    icon: "desktop",
    iconTone: "bg-purple-100/60 text-[#190F2E] group-hover:bg-[#190F2E] group-hover:text-[#E5A93C]",
    tag: "Teller & CS",
    spanClass: "lg:col-span-2",
  },
  {
    href: "/tv",
    title: "Layar TV Antrian",
    description: "Tampilan display nomor antrian layar besar lengkap dengan pemanggilan suara audio otomatis di galeri.",
    cta: "Buka Display Layar TV",
    icon: "chart",
    iconTone: "bg-purple-50 text-[#7C3AED] border border-purple-100 group-hover:bg-[#7C3AED] group-hover:text-white",
    tag: "Ruang Tunggu",
    spanClass: "lg:col-span-2",
  },
  {
    href: "/admin",
    title: "Dashboard Analitik & Manajemen Cabang",
    description: "Pantau performa layanan harian, kecepatan penanganan teller, waktu tunggu rata-rata, kuota booking, serta konfigurasi loket secara menyeluruh.",
    cta: "Buka Panel Manajemen",
    icon: "shield",
    iconTone: "bg-purple-100/70 text-[#190F2E] group-hover:bg-[#190F2E] group-hover:text-[#E5A93C]",
    tag: "Pengelola Cabang",
    tagTone: "bg-[#190F2E] text-[#E5A93C] border-[#E5A93C]/30",
    spanClass: "sm:col-span-2 lg:col-span-4",
  },
];

const steps = [
  {
    number: "01",
    title: "Ambil / Booking Tiket",
    description: "Gunakan layar kiosk di cabang atau booking jadwal kunjungan secara online langsung dari smartphone.",
    badgeTone: "bg-purple-50 text-[#7C3AED] border-purple-200/80",
    labelTone: "text-[#7C3AED]",
  },
  {
    number: "02",
    title: "Pantau Antrian Live",
    description: "Buka link tiket digital untuk memantau sisa antrian di depan Anda dan estimasi waktu menit tersisa.",
    badgeTone: "bg-amber-50 text-amber-700 border-amber-200/80",
    labelTone: "text-amber-700",
  },
  {
    number: "03",
    title: "Menuju Loket Petugas",
    description: "Saat nomor Anda dipanggil melalui audio & notifikasi, segera menuju ke loket untuk dilayani staf kami.",
    badgeTone: "bg-[#190F2E] text-[#E5A93C] border-[#E5A93C]/60",
    labelTone: "text-[#7C3AED]",
  },
];

export default function HomePage() {
  return (
    <PublicShell>
      <div className="bg-[#FBFBFE] text-slate-800">
        <section className="relative overflow-hidden bg-gradient-to-b from-[#190F2E] via-[#1F1338] to-[#241442] pt-16 pb-24 text-white lg:pt-20 lg:pb-32">
          <div className="pointer-events-none absolute -left-40 -top-40 h-96 w-96 rounded-full bg-purple-600/20 blur-3xl" />
          <div className="pointer-events-none absolute right-0 top-1/3 h-[550px] w-[550px] rounded-full bg-[#7C3AED]/15 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-20 left-1/3 h-80 w-80 rounded-full bg-[#E5A93C]/10 blur-3xl" />

          <div className="relative mx-auto grid max-w-7xl grid-cols-1 items-center gap-12 px-4 sm:px-6 lg:grid-cols-12 lg:gap-8 lg:px-8">
            <div className="space-y-7 lg:col-span-7">
              <div className="inline-flex items-center gap-2 rounded-full border border-purple-400/30 bg-purple-900/50 px-3.5 py-1.5 shadow-inner backdrop-blur-sm">
                <span className="h-2 w-2 rounded-full bg-[#E5A93C]" />
                <span className="text-xs font-semibold tracking-wide text-purple-100">Sistem Antrian Cerdas Raja Emas Indonesia</span>
              </div>

              <h1 className="text-4xl font-extrabold leading-[1.15] tracking-tight text-white sm:text-5xl lg:text-6xl">
                Layanan Emas Lebih Nyaman.<br />
                <span className="bg-gradient-to-r from-[#E5A93C] via-[#FDE08B] to-[#E5A93C] bg-clip-text text-transparent">
                  Antri Tanpa Menunggu Lama.
                </span>
              </h1>

              <p className="max-w-2xl text-base font-normal leading-relaxed text-purple-100/80 sm:text-lg">
                Ambil nomor antrian dari kiosk atau booking jadwal dari rumah. Pantau giliran langsung secara real-time di smartphone Anda dan segera menuju loket saat nomor dipanggil.
              </p>

              <div className="flex flex-wrap items-center gap-4 pt-2">
                <Link
                  href="/kiosk"
                  className="inline-flex items-center justify-center gap-3 rounded-xl bg-gradient-to-r from-[#E5A93C] via-amber-400 to-amber-500 px-7 py-4 text-sm font-bold text-[#190F2E] shadow-[0_10px_25px_-5px_rgba(229,169,60,0.35)] transition-all duration-200 hover:-translate-y-0.5 hover:from-amber-400 hover:to-[#E5A93C]"
                >
                  <Icon name="qrcode" />
                  Ambil Antrian Sekarang
                </Link>
                <Link
                  href="/booking"
                  className="inline-flex items-center justify-center gap-2.5 rounded-xl border border-purple-500/40 bg-purple-950/70 px-6 py-4 text-sm font-semibold text-white transition-all duration-200 hover:border-purple-300 hover:bg-purple-900/80"
                >
                  <Icon name="calendarCheck" className="text-[#E5A93C]" />
                  Booking Layanan
                </Link>
              </div>

              <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-purple-800/50 pt-4 text-xs font-medium text-purple-200/90 sm:text-sm">
                <span className="inline-flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">✓</span>
                  Tanpa aplikasi tambahan
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">✓</span>
                  Update status real-time
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">✓</span>
                  Praktis langsung di WhatsApp/HP
                </span>
              </div>
            </div>

            <div className="flex justify-center lg:col-span-5">
              <div className="relative w-full max-w-sm">
                <div className="absolute inset-0 rotate-2 rounded-3xl bg-gradient-to-tr from-[#7C3AED]/30 via-purple-600/20 to-[#E5A93C]/20 blur-2xl" />
                <Card className="relative rounded-3xl border border-purple-500/30 bg-gradient-to-b from-[#1C1236] to-[#140C27] p-6 text-white shadow-[0_25px_50px_-12px_rgba(18,10,34,0.45)] backdrop-blur-xl transition hover:shadow-2xl">
                  <div className="flex items-center justify-between border-b border-purple-800/50 pb-4">
                    <div className="flex items-center gap-2.5">
                      <BrandMark className="h-9 w-9 rounded-lg border border-[#E5A93C]/40" priority />
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-white">Antrian REI</p>
                        <p className="text-[10px] text-purple-200/60">Cabang Margonda Depok</p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-950/80 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-emerald-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      Live Aktif
                    </span>
                  </div>

                  <div className="py-6 text-center">
                    <span className="mb-1 block text-xs font-semibold uppercase tracking-widest text-purple-200/70">Nomor Antrian Anda</span>
                    <div className="py-1 font-mono text-6xl font-black tracking-tight text-[#E5A93C]">A-012</div>
                    <div className="mt-2 inline-block rounded-lg border border-purple-700/50 bg-purple-900/60 px-3 py-1 text-xs font-medium text-purple-100">
                      Layanan: <strong className="text-[#E5A93C]">A — Jual Emas Fisik</strong>
                    </div>
                  </div>

                  <div className="relative my-2 flex items-center py-2">
                    <div className="absolute -left-8.5 top-1/2 h-5 w-5 -translate-y-1/2 rounded-full bg-[#190F2E]" />
                    <div className="absolute -right-8.5 top-1/2 h-5 w-5 -translate-y-1/2 rounded-full bg-[#190F2E]" />
                    <div className="w-full border-t border-dashed border-purple-700/50" />
                  </div>

                  <div className="grid grid-cols-2 gap-3 pb-2 pt-3">
                    <div className="rounded-2xl border border-purple-700/40 bg-purple-950/60 p-3 text-center">
                      <span className="mb-0.5 block text-[11px] font-semibold text-purple-200/70">Sisa Giliran</span>
                      <span className="text-lg font-bold text-white">3 Antrian</span>
                    </div>
                    <div className="rounded-2xl border border-purple-700/40 bg-purple-950/60 p-3 text-center">
                      <span className="mb-0.5 block text-[11px] font-semibold text-purple-200/70">Estimasi Waktu</span>
                      <span className="text-lg font-bold text-amber-300">± 12 Menit</span>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-purple-800/50 pt-3 text-xs text-purple-200/60">
                    <span className="flex items-center gap-1.5">
                      <Icon name="circleCheck" className="text-emerald-400" />
                      Tiket Terkonfirmasi
                    </span>
                    <span className="font-mono text-[11px] text-purple-300/50">ID: REI-98421</span>
                  </div>
                </Card>

                <div className="mt-3 flex items-center gap-3 rounded-2xl border border-purple-100 bg-white px-4 py-2.5 text-slate-900 shadow-xl sm:absolute sm:-bottom-6 sm:-right-4 sm:mt-0">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-purple-100 text-[#7C3AED]">
                    <Icon name="bell" />
                  </div>
                  <div className="text-left">
                    <p className="text-[11px] font-bold leading-tight text-slate-800">Pengingat Otomatis</p>
                    <p className="text-[10px] text-slate-500">Notifikasi WA saat giliran tiba</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8 lg:py-24" aria-labelledby="menu-title">
          <div className="mb-12 flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div>
              <span className="mb-2 block text-xs font-extrabold uppercase tracking-widest text-[#7C3AED]">Akses Cepat</span>
              <h2 id="menu-title" className="text-3xl font-extrabold tracking-tight text-[#1E1035] lg:text-4xl">Pilih Portal Layanan</h2>
            </div>
            <p className="max-w-md text-sm text-slate-600">
              Akses praktis dan terintegrasi untuk nasabah pengunjung, petugas loket layanan, hingga pengelola cabang.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-6">
            {portalMenus.map((menu) => (
              <Link
                key={menu.href}
                href={menu.href}
                className={`group flex flex-col justify-between rounded-2xl border border-purple-100 bg-white p-6 shadow-[0_4px_20px_-2px_rgba(30,16,53,0.05)] transition-all duration-300 hover:border-purple-300 hover:shadow-[0_10px_25px_-5px_rgba(124,58,237,0.25)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#7C3AED]/20 ${menu.spanClass ?? ""}`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className={`flex h-12 w-12 items-center justify-center rounded-xl transition-colors duration-200 ${menu.iconTone}`}>
                      <Icon name={menu.icon} size="lg" />
                    </div>
                    <span className={`rounded-md border px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider ${menu.tagTone ?? "border-purple-100/80 bg-purple-50 text-purple-700"}`}>
                      {menu.tag}
                    </span>
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-[#1E1035] transition-colors group-hover:text-[#7C3AED]">{menu.title}</h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-500">{menu.description}</p>
                  </div>
                </div>
                <div className="mt-6 flex items-center justify-between border-t border-purple-50 pt-4 text-xs font-bold text-[#7C3AED] group-hover:text-purple-800">
                  <span>{menu.cta}</span>
                  <Icon name="arrowRight" className="transition-transform group-hover:translate-x-1.5" />
                </div>
              </Link>
            ))}
          </div>
        </section>

        <section className="border-y border-purple-100/70 bg-gradient-to-b from-purple-50/40 via-white to-purple-50/30 py-20" aria-labelledby="steps-title">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto mb-16 max-w-2xl text-center">
              <span className="mb-2 block text-xs font-extrabold uppercase tracking-widest text-[#7C3AED]">Sederhana &amp; Teratur</span>
              <h2 id="steps-title" className="text-3xl font-extrabold tracking-tight text-[#1E1035]">Tiga Langkah Mudah, Bebas Ribet</h2>
              <p className="mt-3 text-sm text-slate-600">
                Alur praktis yang dirancang khusus untuk kenyamanan Anda bertransaksi emas dengan efisiensi waktu maksimal.
              </p>
            </div>
            <div className="relative grid grid-cols-1 gap-8 md:grid-cols-3">
              <div className="absolute left-[16%] right-[16%] top-12 z-0 hidden h-0.5 border-t-2 border-dashed border-purple-200 md:block" />
              {steps.map((step) => (
                <div key={step.number} className="relative z-10 flex flex-col items-center rounded-2xl border border-purple-100 bg-white p-6 text-center shadow-sm transition hover:shadow-md">
                  <div className={`mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border-2 text-xl font-black shadow-sm ${step.badgeTone}`}>
                    {step.number}
                  </div>
                  <span className={`mb-1 text-[11px] font-bold uppercase tracking-wider ${step.labelTone}`}>Langkah {step.number}</span>
                  <h3 className="text-lg font-bold text-[#1E1035]">{step.title}</h3>
                  <p className="mt-2 text-xs leading-relaxed text-slate-500">{step.description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="relative overflow-hidden rounded-3xl border border-purple-400/30 bg-gradient-to-r from-[#1E1038] via-[#241344] to-[#2D1554] p-8 shadow-2xl sm:p-12">
            <div className="pointer-events-none absolute -bottom-20 -right-20 h-80 w-80 rounded-full bg-[#7C3AED]/20 blur-3xl" />
            <div className="pointer-events-none absolute right-1/4 top-0 h-60 w-60 rounded-full bg-[#E5A93C]/15 blur-3xl" />
            <div className="relative z-10 flex flex-col items-center justify-between gap-8 lg:flex-row">
              <div className="max-w-2xl space-y-3 text-center lg:text-left">
                <span className="text-xs font-extrabold uppercase tracking-widest text-[#E5A93C]">Solusi Antrian Terpercaya</span>
                <h2 className="text-2xl font-extrabold leading-snug tracking-tight text-white sm:text-3xl lg:text-4xl">
                  Pengalaman Menunggu Lebih Pasti,<br className="hidden sm:inline" /> Pelayanan Jual Beli Emas Lebih Tertib.
                </h2>
                <p className="text-sm text-purple-200/80">
                  Buka kiosk untuk melayani nasabah di gerai atau masuk ke loket petugas untuk memulai operasional hari ini.
                </p>
              </div>
              <div className="flex w-full flex-col items-center gap-3.5 sm:w-auto sm:flex-row">
                <Link
                  href="/kiosk"
                  className="w-full rounded-xl bg-[#E5A93C] px-6 py-3.5 text-center text-xs font-bold uppercase tracking-wider text-[#190F2E] shadow-[0_10px_25px_-5px_rgba(229,169,60,0.35)] transition duration-200 hover:bg-amber-400 sm:w-auto"
                >
                  Buka Kiosk Cabang
                </Link>
                <Link
                  href="/loket"
                  className="w-full rounded-xl border border-purple-400/40 bg-purple-950/80 px-6 py-3.5 text-center text-xs font-bold uppercase tracking-wider text-white transition duration-200 hover:border-[#E5A93C]/60 hover:bg-purple-900/90 sm:w-auto"
                >
                  Masuk Loket Petugas
                </Link>
              </div>
            </div>
          </div>
        </section>
      </div>
    </PublicShell>
  );
}
