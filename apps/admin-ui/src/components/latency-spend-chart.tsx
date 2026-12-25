'use client';

export interface LatencyPoint {
  label: string;
  p50: number;
  p95: number;
  overhead: number;
}

export function LatencySpendChart({ points }: { points: LatencyPoint[] }) {
  if (points.length === 0) {
    return (
      <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-medium text-primary">Latency & gateway overhead</h2>
          <span className="font-mono text-[12px] text-muted">ms</span>
        </div>
        <div className="h-[220px] flex items-center justify-center rounded-[8px] bg-inset text-[13px] text-muted px-4 text-center">
          Send requests to /v1/chat/completions to populate live p50, p95, and overhead metrics
        </div>
      </div>
    );
  }

  // Single-snapshot fallback: render crisp horizontal comparison bars so the card is never blank.
  if (points.length === 1) {
    const p = points[0]!;
    const maxV = Math.max(50, p.p95, p.p50, p.overhead);
    const rows = [
      { label: 'p95 latency', value: p.p95, color: 'var(--chart-1)' },
      { label: 'p50 latency', value: p.p50, color: 'var(--chart-2)' },
      { label: 'p95 overhead', value: p.overhead, color: 'var(--chart-3)' },
    ];
    return (
      <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-medium text-primary">Latency & gateway overhead</h2>
          <span className="font-mono text-[12px] text-muted">snapshot · ms</span>
        </div>
        <div className="space-y-4 py-4">
          {rows.map((r) => (
            <div key={r.label} className="space-y-1.5">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-secondary">{r.label}</span>
                <span className="font-mono tabular text-primary">{r.value.toFixed(2)} ms</span>
              </div>
              <div className="h-2.5 w-full rounded-[4px] bg-inset overflow-hidden">
                <div
                  className="h-full rounded-[4px]"
                  style={{
                    width: `${Math.max(2, Math.min(100, (r.value / maxV) * 100))}%`,
                    backgroundColor: r.color,
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const width = 760;
  const height = 220;
  const pad = 32;
  const maxY = Math.max(50, ...points.flatMap((p) => [p.p95, p.p50, p.overhead]));
  const xStep = (width - pad * 2) / (points.length - 1);
  const pathFor = (vals: number[]) =>
    vals
      .map((v, i) => {
        const x = pad + i * xStep;
        const y = height - pad - (v / maxY) * (height - pad * 2);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  return (
    <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-medium text-primary">Latency & gateway overhead</h2>
        <div className="flex items-center gap-4 text-[12px] font-mono text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[var(--chart-1)]" /> p95
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[var(--chart-2)]" /> p50
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[var(--chart-3)]" /> overhead
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[220px]"
        role="img"
        aria-label="p50 latency, p95 latency, and gateway overhead line chart in milliseconds"
      >
        {[0, 0.5, 1].map((t) => {
          const y = height - pad - t * (height - pad * 2);
          return (
            <g key={t}>
              <line x1={pad} x2={width - pad} y1={y} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
              <text x={pad - 6} y={y + 4} textAnchor="end" fill="var(--text-muted)" fontSize="11" fontFamily="monospace">
                {Math.round(t * maxY)}
              </text>
            </g>
          );
        })}
        <path d={pathFor(points.map((p) => p.p50))} fill="none" stroke="var(--chart-2)" strokeWidth="1.5" />
        <path d={pathFor(points.map((p) => p.overhead))} fill="none" stroke="var(--chart-3)" strokeWidth="1.5" />
        <path d={pathFor(points.map((p) => p.p95))} fill="none" stroke="var(--chart-1)" strokeWidth="2" />
      </svg>

      <table className="sr-only">
        <thead>
          <tr><th>Window</th><th>p50 ms</th><th>p95 ms</th><th>Overhead ms</th></tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.label}>
              <td>{p.label}</td><td>{p.p50}</td><td>{p.p95}</td><td>{p.overhead}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
