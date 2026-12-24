import { useId, useState } from "react";
import { trpc } from "@/lib/trpc";

export function Trend({ raw }: { raw: string }) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const { data, error } = trpc.callLoss.getLineTrend.useQuery(
    { calledNumberRaw: raw, days: 30 },
    { refetchInterval: 60000 },
  );
  if (error) return <p role="alert">{error.message}</p>;
  if (!data) return <p>正在加载趋势…</p>;
  const peak = Math.max(1, data.peak);
  const pts = data.points.map((d, i) => ({
    ...d,
    x: 20 + (i * 960) / 29,
    y: 158 - (d.count * 136) / peak,
  }));
  const line = pts.map((p) => p.x + "," + p.y).join(" ");
  const p = hover === null ? null : pts[hover];
  return (
    <section className="min-w-0">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Object.entries({
          今日: data.today,
          "30 天累计": data.total,
          日均: data.dailyAverage.toFixed(1),
          峰值: data.peak,
        }).map(([k, v]) => (
          <div key={k} className="rounded-lg border bg-muted/30 px-4 py-3">
            <div className="text-xs text-muted-foreground">{k}</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{v}</div>
          </div>
        ))}
      </div>
      <div className="relative mt-3" onPointerLeave={() => setHover(null)}>
        <svg
          viewBox="0 0 1000 175"
          preserveAspectRatio="none"
          className="block h-44 w-full"
          aria-label="每日呼损量折线图"
          role="img"
        >
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="#18181b" stopOpacity=".14" />
              <stop offset="100%" stopColor="#18181b" stopOpacity=".01" />
            </linearGradient>
          </defs>
          {[22, 90, 158].map((y) => (
            <path key={y} d={"M20 " + y + "H980"} stroke="#dedee2" strokeDasharray="4 5" />
          ))}
          <polygon points={"20,158 " + line + " 980,158"} fill={"url(#" + id + ")"} />
          <polyline
            points={line}
            fill="none"
            stroke="#18181b"
            strokeLinejoin="round"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
          {pts.map((pt, i) => (
            <g key={pt.date}>
              <circle cx={pt.x} cy={pt.y} r={i === hover ? 5 : 2.6} fill="#18181b" />
              <rect
                x={pt.x - 16.55}
                width="33.1"
                height="175"
                fill="transparent"
                onPointerEnter={() => setHover(i)}
                onPointerDown={() => setHover(i)}
              >
                <title>
                  {pt.date} · {pt.count} 次
                </title>
              </rect>
            </g>
          ))}
        </svg>
        {p && (
          <div
            className="pointer-events-none absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-md bg-zinc-950 px-2 py-1 text-xs text-white"
            style={{ left: "clamp(66px," + p.x / 10 + "%,calc(100% - 66px))" }}
          >
            {p.date} · {p.count} 次
          </div>
        )}
      </div>
      <div className="flex justify-between text-xs text-zinc-500">
        {[0, 7, 14, 21, 29].map((i) => (
          <span key={i}>{pts[i]?.date.slice(5)}</span>
        ))}
      </div>
    </section>
  );
}
