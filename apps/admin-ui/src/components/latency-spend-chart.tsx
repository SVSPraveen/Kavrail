'use client';

import { useState } from 'react';

export interface LatencyPoint {
  label: string;
  p50: number;
  p95: number;
  overhead: number;
}

export function LatencySpendChart({ points }: { points: LatencyPoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (points.length === 0) {
    return (
      <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[14px] font-medium text-primary">Latency & gateway overhead</h2>
          <span className="font-mono text-[11px] text-muted">SLO &lt;50 ms overhead</span>
        </div>
        <div className="h-[240px] flex items-center justify-center rounded-[8px] bg-inset text-[13px] text-muted px-4 text-center">
          Send requests to /v1/chat/completions to populate live p50, p95, and overhead metrics
        </div>
      </div>
    );
  }

  if (points.length === 1) {
    const p = points[0]!;
    const maxV = Math.max(60, p.p95, p.p50, p.overhead);
    const rows = [
      { label: 'p95 latency', value: p.p95, color: 'var(--chart-1)' },
      { label: 'p50 latency', value: p.p50, color: 'var(--chart-2)' },
      { label: 'p95 overhead', value: p.overhead, color: 'var(--chart-3)' },
    ];
    return (
      <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[14px] font-medium text-primary">Latency & gateway overhead</h2>
          <span className="font-mono text-[11px] text-muted">snapshot · ms · SLO &lt;50 ms</span>
        </div>
        <div className="space-y-4 py-6">
          {rows.map((r) => (
            <div key={r.label} className="space-y-1.5">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-secondary">{r.label}</span>
                <span className="font-mono tabular text-primary">{r.value.toFixed(2)} ms</span>
              </div>
              <div className="relative h-2.5 w-full rounded-[4px] bg-inset overflow-hidden">
                <div
                  className="h-full rounded-[4px]"
                  style={{
                    width: `${Math.max(2, Math.min(100, (r.value / maxV) * 100))}%`,
                    backgroundColor: r.color,
                  }}
                />
                {r.label === 'p95 overhead' ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 w-px bg-status-warn"
                    style={{ left: `${Math.min(100, (50 / maxV) * 100)}%` }}
                  />
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const width = 760;
  const height = 240;
  const padLeft = 44;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const maxY = Math.max(60, ...points.flatMap((p) => [p.p95, p.p50, p.overhead])) * 1.08;
  const xAt = (i: number) => padLeft + (i / (points.length - 1)) * plotW;
  const yAt = (v: number) => padTop + plotH - (v / maxY) * plotH;
  const sloY = yAt(50);

  const pathFor = (vals: number[]) =>
    vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');

  const hovered = hoverIdx !== null ? points[hoverIdx] : null;
  const labelStep = Math.max(1, Math.floor((points.length - 1) / 5));

  return (
    <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[14px] font-medium text-primary">Latency & gateway overhead</h2>
          <p className="text-[11px] font-mono text-muted">
            {hovered
              ? `${hovered.label} · p95 ${hovered.p95.toFixed(1)} ms · p50 ${hovered.p50.toFixed(1)} ms · overhead ${hovered.overhead.toFixed(2)} ms`
              : 'Hover plot for exact window telemetry'}
          </p>
        </div>
        <div className="flex items-center gap-4 text-[11px] font-mono text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-[var(--chart-1)]" /> p95
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 border-t border-dashed border-[var(--chart-2)]" /> p50
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-[var(--chart-3)]" /> overhead
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 border-t border-dotted border-status-warn" /> 50 ms SLO
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[240px]"
        role="img"
        aria-label="p50 latency, p95 latency, and gateway overhead line chart in milliseconds with 50 ms overhead SLO"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {[0, 0.33, 0.66, 1].map((t) => {
          const y = padTop + plotH - t * plotH;
          return (
            <g key={t}>
              <line x1={padLeft} x2={width - padRight} y1={y} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
              <text x={padLeft - 8} y={y + 3.5} textAnchor="end" fill="var(--text-muted)" fontSize="10" fontFamily="monospace">
                {Math.round(t * maxY)}
              </text>
            </g>
          );
        })}

        {sloY >= padTop && sloY <= padTop + plotH ? (
          <g>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={sloY}
              y2={sloY}
              stroke="var(--status-warn)"
              strokeOpacity="0.65"
              strokeWidth="1"
              strokeDasharray="2 4"
            />
            <text x={width - padRight} y={sloY - 4} textAnchor="end" fill="var(--status-warn)" fontSize="9.5" fontFamily="monospace">
              50ms SLO
            </text>
          </g>
        ) : null}

        {points.map((pt, i) =>
          i === 0 || i === points.length - 1 || i % labelStep === 0 ? (
            <text key={`${pt.label}-${i}`} x={xAt(i)} y={height - 8} textAnchor="middle" fill="var(--text-muted)" fontSize="10" fontFamily="monospace">
              {pt.label}
            </text>
          ) : null,
        )}

        <path d={pathFor(points.map((p) => p.p50))} fill="none" stroke="var(--chart-2)" strokeWidth="1.5" strokeDasharray="4 3" />
        <path d={pathFor(points.map((p) => p.overhead))} fill="none" stroke="var(--chart-3)" strokeWidth="1.6" />
        <path d={pathFor(points.map((p) => p.p95))} fill="none" stroke="var(--chart-1)" strokeWidth="2.2" />

        {hoverIdx !== null && points[hoverIdx] ? (
          <g>
            <line
              x1={xAt(hoverIdx)}
              x2={xAt(hoverIdx)}
              y1={padTop}
              y2={padTop + plotH}
              stroke="var(--border-default)"
              strokeWidth="1"
            />
            <circle cx={xAt(hoverIdx)} cy={yAt(points[hoverIdx]!.p95)} r="3.5" fill="var(--chart-1)" />
            <circle cx={xAt(hoverIdx)} cy={yAt(points[hoverIdx]!.p50)} r="3" fill="var(--chart-2)" />
            <circle cx={xAt(hoverIdx)} cy={yAt(points[hoverIdx]!.overhead)} r="3" fill="var(--chart-3)" />
          </g>
        ) : null}

        {points.map((_, i) => {
          const half = plotW / Math.max(2, (points.length - 1) * 2);
          return (
            <rect
              key={`hit-${i}`}
              x={Math.max(padLeft, xAt(i) - half)}
              y={padTop}
              width={half * 2}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(i)}
            />
          );
        })}
      </svg>

      <table className="sr-only">
        <thead>
          <tr><th>Window</th><th>p50 ms</th><th>p95 ms</th><th>Overhead ms</th></tr>
        </thead>
        <tbody>
          {points.map((p, i) => (
            <tr key={`${p.label}-${i}`}>
              <td>{p.label}</td><td>{p.p50}</td><td>{p.p95}</td><td>{p.overhead}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
