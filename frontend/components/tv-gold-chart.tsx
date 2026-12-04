"use client";

import type { GoldPriceHistoryPoint } from "@/lib/types";

interface TvGoldChartProps {
  history: GoldPriceHistoryPoint[];
}

function formatRupiah(value: number): string {
  return value.toLocaleString("id-ID");
}

function formatDayLabel(isoDate: string, isLast: boolean): string {
  if (isLast) return "Hari ini";
  const parsed = new Date(`${isoDate}T00:00:00+07:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  const weekday = parsed.toLocaleDateString("id-ID", { weekday: "short" });
  return `${weekday} ${parsed.getDate()}`;
}

function computeChange(values: number[]) {
  if (values.length < 2) {
    return {
      hasPrev: false,
      up: true,
      text: "Data hari ini",
      color: "#525252",
    };
  }
  const latest = values[values.length - 1];
  const prev = values[values.length - 2];
  const diff = latest - prev;
  const pct = prev > 0 ? ((Math.abs(diff) / prev) * 100).toFixed(2).replace(".", ",") : "0,00";
  const up = diff >= 0;
  return {
    hasPrev: true,
    up,
    text: `${up ? "Naik" : "Turun"} Rp${formatRupiah(Math.abs(diff))} (${pct}%)`,
    color: up ? "#15803d" : "#b91c1c",
  };
}

export function TvGoldChart({ history }: TvGoldChartProps) {
  if (!history.length) {
    return (
      <div className="tv-v1-glass flex h-full w-full items-center justify-center rounded-[1.5rem] border border-white/90 px-6 text-center text-sm font-semibold text-[#525252]">
        Grafik harga LM Antam baru belum tersedia.
      </div>
    );
  }

  const points = history.slice(-7);
  const jualSeries = points.map((p) => p.jual);
  const beliSeries = points.map((p) => p.beli);
  const jualToday = jualSeries[jualSeries.length - 1];
  const beliToday = beliSeries[beliSeries.length - 1];
  const jualChange = computeChange(jualSeries);
  const beliChange = computeChange(beliSeries);

  const allValues = [...jualSeries, ...beliSeries];
  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const step = 50_000;
  let yMin = Math.floor((rawMin - 20_000) / step) * step;
  let yMax = Math.ceil((rawMax + 20_000) / step) * step;
  if (yMax - yMin < 200_000) {
    const mid = Math.round(((yMin + yMax) / 2) / step) * step;
    yMin = mid - 100_000;
    yMax = mid + 100_000;
  }
  const span = Math.max(1, yMax - yMin);

  const yOf = (val: number) => +(300 - ((val - yMin) / span) * 284).toFixed(1);
  const xOf = (idx: number) => {
    if (points.length === 1) return 716;
    return +(84 + (idx * 632) / (points.length - 1)).toFixed(1);
  };
  const buildPath = (arr: number[]) =>
    arr.map((v, i) => `${i === 0 ? "M" : "L"}${xOf(i)} ${yOf(v)}`).join(" ");

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    y: +(16 + ratio * 284).toFixed(1),
    label: formatRupiah(Math.round(yMax - ratio * span)),
  }));

  return (
    <section
      aria-label="Grafik harga LM Raja Emas Indonesia"
      className="tv-v1-glass flex h-full w-full flex-col gap-3 rounded-[1.5rem] border border-white/90 px-5 py-4 text-[#0f052c] shadow-[0_18px_42px_-18px_rgba(39,19,88,0.16),0_2px_8px_rgba(15,5,44,0.04)] sm:px-7 sm:py-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold leading-6 sm:text-lg">
          Grafik LM Raja Emas Indonesia{" "}
          <span className="text-xs font-normal text-[#737373]">(per gram)</span>
        </h2>
        <p className="text-xs font-medium text-[#525252] sm:text-sm">
          {points.length > 1 ? `${points.length} hari terakhir` : "Hari ini"}
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row lg:gap-7">
        <div className="flex shrink-0 flex-col justify-center gap-3.5 lg:w-[245px]">
          <div className="flex flex-col gap-1">
            <p className="flex items-center gap-2 text-xs font-medium text-[#525252] sm:text-sm">
              <span aria-hidden="true" className="h-1 w-5 rounded-full bg-[#5532aa]" />
              LM Raja Emas 1g hari ini
            </p>
            <p className="text-2xl font-semibold tracking-tight text-[#5532aa] tabular-nums sm:text-3xl">
              Rp{formatRupiah(jualToday)}
            </p>
            <p className="flex items-center gap-1.5 text-xs font-medium sm:text-[13px]" style={{ color: jualChange.color }}>
              {jualChange.hasPrev ? (
                jualChange.up ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 17l6 -6l4 4l8 -8" />
                    <path d="M14 7l7 0l0 7" />
                  </svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 7l6 6l4 -4l8 8" />
                    <path d="M21 10l0 7l-7 0" />
                  </svg>
                )
              ) : null}
              <span>{jualChange.text}</span>
              {jualChange.hasPrev ? <span className="font-normal text-[#525252]">dari kemarin</span> : null}
            </p>
          </div>

          <div role="presentation" className="h-px bg-[#ede9fe]" />

          <div className="flex flex-col gap-1">
            <p className="flex items-center gap-2 text-xs font-medium text-[#525252] sm:text-sm">
              <span aria-hidden="true" className="h-1 w-5 rounded-full bg-[#b98a12]" />
              Kitkat Gold / gram hari ini
            </p>
            <p className="text-2xl font-semibold tracking-tight text-[#0f052c] tabular-nums sm:text-3xl">
              Rp{formatRupiah(beliToday)}
            </p>
            <p className="flex items-center gap-1.5 text-xs font-medium sm:text-[13px]" style={{ color: beliChange.color }}>
              {beliChange.hasPrev ? (
                beliChange.up ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 17l6 -6l4 4l8 -8" />
                    <path d="M14 7l7 0l0 7" />
                  </svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 7l6 6l4 -4l8 8" />
                    <path d="M21 10l0 7l-7 0" />
                  </svg>
                )
              ) : null}
              <span>{beliChange.text}</span>
              {beliChange.hasPrev ? <span className="font-normal text-[#525252]">dari kemarin</span> : null}
            </p>
          </div>
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center pb-14 pr-2 sm:pb-16">
          <svg
            role="img"
            aria-label="Grafik harga jual dan harga beli LM Antam baru"
            viewBox="0 0 740 340"
            className="h-full max-h-[300px] w-full overflow-visible tabular-nums"
          >
            <g stroke="#e9e2fb" strokeWidth="1">
              {yTicks.map((tick) => (
                <line key={tick.y} x1="84" y1={tick.y} x2="716" y2={tick.y} />
              ))}
            </g>
            <g fill="#525252" fontSize="13" textAnchor="end">
              {yTicks.map((tick) => (
                <text key={tick.y} x="72" y={tick.y + 4}>
                  {tick.label}
                </text>
              ))}
            </g>
            <line
              x1="716"
              y1="16"
              x2="716"
              y2="300"
              stroke="#c4b5fd"
              strokeWidth="1.5"
              strokeDasharray="4 5"
            />
            {points.length > 1 ? (
              <>
                <path
                  d={buildPath(beliSeries)}
                  fill="none"
                  stroke="#b98a12"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={buildPath(jualSeries)}
                  fill="none"
                  stroke="#5532aa"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            ) : null}
            <circle cx="716" cy={yOf(beliToday)} r="7" fill="#b98a12" stroke="#fff" strokeWidth="3" />
            <circle cx="716" cy={yOf(jualToday)} r="7" fill="#5532aa" stroke="#fff" strokeWidth="3" />
            <g fontSize="14" textAnchor="middle">
              {points.map((pt, idx) => {
                const isLast = idx === points.length - 1;
                return (
                  <text
                    key={pt.date}
                    x={xOf(idx)}
                    y="328"
                    fill={isLast ? "#5532aa" : "#525252"}
                    fontWeight={isLast ? "600" : "400"}
                  >
                    {formatDayLabel(pt.date, isLast)}
                  </text>
                );
              })}
            </g>
          </svg>
        </div>
      </div>
    </section>
  );
}
