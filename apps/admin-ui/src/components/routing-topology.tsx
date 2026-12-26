'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Play, Radio, ShieldAlert } from 'lucide-react';
import { formatInrMicro, StatusBadge } from '@/components/ui';

export interface LiveTraceEvent {
  event_id: string;
  trace_id: string;
  provider: string;
  resolved_model: string;
  status_code: number;
  total_latency_ms: number;
  gateway_overhead_ms: number;
  cost_micro_inr: number;
  cache_hit: boolean;
  chaos_injected: boolean;
  pii_redacted_count: number;
  fallback_chain: string[];
  error_code?: string;
  created_at: string;
}

interface DemoBurstProbeResult {
  kind: string;
  status: number;
  provider: string;
  model: string;
  latency_ms: number;
  error?: string;
}

interface DemoBurstResponse {
  team_id: string;
  chaos_provider: string;
  providers_exercised?: string[];
  results: DemoBurstProbeResult[];
}

interface ProviderBadgeState {
  status: 'idle' | 'ok' | 'bypassed' | 'fail';
  lastCode?: number;
  latencyMs?: number;
}

interface Packet {
  id: string;
  pathId: string;
  color: string;
  startMs: number;
  durationMs: number;
}

const TRACKED_PROVIDERS = ['nvidia', 'groq', 'gemini', 'openrouter'] as const;

const PROVIDER_Y: Record<string, number> = {
  nvidia: 72,
  groq: 132,
  gemini: 192,
  openrouter: 252,
};

const EDGE_PATHS: Array<{ id: string; d: string }> = [
  { id: 'client-edge', d: 'M102,162 L182,162' },
  { id: 'edge-pii', d: 'M288,162 L352,162' },
  { id: 'pii-cache', d: 'M466,162 L526,162' },
  { id: 'cache-router', d: 'M622,162 L680,162' },
  { id: 'cache-hit-arc', d: 'M574,132 C500,32 140,32 58,132' },
  { id: 'router-nvidia', d: 'M776,148 C816,148 824,72 864,72' },
  { id: 'router-groq', d: 'M776,156 C816,156 824,132 864,132' },
  { id: 'router-gemini', d: 'M776,168 C816,168 824,192 864,192' },
  { id: 'router-openrouter', d: 'M776,176 C816,176 824,252 864,252' },
  { id: 'nvidia-pg', d: 'M978,72 C1018,72 1022,150 1054,150' },
  { id: 'groq-pg', d: 'M978,132 C1018,132 1022,156 1054,156' },
  { id: 'gemini-pg', d: 'M978,192 C1018,192 1022,168 1054,168' },
  { id: 'openrouter-pg', d: 'M978,252 C1018,252 1022,174 1054,174' },
];

const CORE_NODES = [
  { id: 'client', x: 18, y: 132, w: 84, h: 60, title: 'Client', sub: 'SDK / CLI' },
  { id: 'edge', x: 182, y: 132, w: 106, h: 60, title: 'Edge', sub: 'single origin' },
  { id: 'pii', x: 352, y: 132, w: 114, h: 60, title: 'Guardrail', sub: 'PII / topics' },
  { id: 'cache', x: 526, y: 132, w: 96, h: 60, title: 'Cache', sub: 'pgvector' },
  { id: 'router', x: 680, y: 132, w: 96, h: 60, title: 'Router', sub: 'policy + cb' },
  { id: 'pg', x: 1054, y: 132, w: 54, h: 60, title: 'PG', sub: 'traces' },
];

const PROVIDER_NODES = [
  { id: 'nvidia', x: 864, y: 48, w: 114, h: 48, title: 'NVIDIA NIM', sub: 'nemotron-120b' },
  { id: 'groq', x: 864, y: 108, w: 114, h: 48, title: 'Groq', sub: 'gpt-oss-120b' },
  { id: 'gemini', x: 864, y: 168, w: 114, h: 48, title: 'Gemini', sub: '3.5-flash-lite' },
  { id: 'openrouter', x: 864, y: 228, w: 114, h: 48, title: 'OpenRouter', sub: 'auto fallback' },
];

function initialProviderStatuses(): Record<string, ProviderBadgeState> {
  return {
    nvidia: { status: 'idle' },
    groq: { status: 'idle' },
    gemini: { status: 'idle' },
    openrouter: { status: 'idle' },
  };
}

export function RoutingTopologyCanvas({
  onEvent,
}: {
  onEvent?: (evt: LiveTraceEvent) => void;
}) {
  const [connected, setConnected] = useState(false);
  const [recentEvents, setRecentEvents] = useState<LiveTraceEvent[]>([]);
  const [flashes, setFlashes] = useState<Record<string, string>>({});
  const [packetCoords, setPacketCoords] = useState<Array<{ id: string; x: number; y: number; color: string }>>([]);
  const [bursting, setBursting] = useState(false);
  const [chaosProvider, setChaosProvider] = useState('nvidia');
  const [burstError, setBurstError] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [retryReady, setRetryReady] = useState(false);
  const [burstSummary, setBurstSummary] = useState<DemoBurstResponse | null>(null);
  const [providerStatuses, setProviderStatuses] = useState<Record<string, ProviderBadgeState>>(initialProviderStatuses);

  const pathRefs = useRef<Record<string, SVGPathElement | null>>({});
  const packetsRef = useRef<Packet[]>([]);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    };
  }, []);

  const flashNode = useCallback((nodeId: string, color: string, ms = 650) => {
    setFlashes((prev) => ({ ...prev, [nodeId]: color }));
    scheduleTimer(() => {
      setFlashes((prev) => {
        if (prev[nodeId] !== color) return prev;
        const next = { ...prev };
        delete next[nodeId];
        return next;
      });
    }, ms);
  }, [scheduleTimer]);

  const spawnPacket = useCallback((pathId: string, color: string, delayMs: number, durationMs: number) => {
    const startMs = performance.now() + delayMs;
    const pkt: Packet = {
      id: `${pathId}-${Math.random().toString(36).slice(2, 8)}`,
      pathId,
      color,
      startMs,
      durationMs,
    };
    packetsRef.current = [...packetsRef.current.slice(-23), pkt];
  }, []);

  const visualizeEvent = useCallback(
    (evt: LiveTraceEvent) => {
      setRecentEvents((prev) => [evt, ...prev].slice(0, 6));
      onEventRef.current?.(evt);

      const okColor = 'var(--chart-1)';
      const piiColor = 'var(--chart-3)';
      const chaosColor = 'var(--status-warn)';
      const errColor = 'var(--status-err-text)';

      flashNode('client', okColor, 350);
      flashNode('edge', okColor, 420);
      spawnPacket('client-edge', okColor, 0, 220);
      spawnPacket('edge-pii', evt.pii_redacted_count > 0 ? piiColor : okColor, 140, 220);

      if (evt.status_code === 403 || evt.provider === 'guardrail') {
        scheduleTimer(() => flashNode('pii', errColor, 900), 280);
        return;
      }
      if (evt.pii_redacted_count > 0) {
        scheduleTimer(() => flashNode('pii', piiColor, 900), 280);
      }

      if (evt.cache_hit || evt.provider === 'semantic-cache') {
        scheduleTimer(() => flashNode('cache', okColor, 850), 420);
        spawnPacket('pii-cache', okColor, 280, 220);
        spawnPacket('cache-hit-arc', okColor, 440, 500);
        return;
      }

      spawnPacket('pii-cache', okColor, 280, 200);
      spawnPacket('cache-router', okColor, 420, 200);

      const bypassedProviders = Array.from(new Set(evt.fallback_chain ?? [])).filter(
        (p) => p !== evt.provider && PROVIDER_Y[p] !== undefined,
      );
      const hasFallback = evt.chaos_injected || bypassedProviders.length > 0;
      const routerColor = evt.status_code >= 400 ? errColor : hasFallback ? chaosColor : okColor;
      scheduleTimer(() => flashNode('router', routerColor, 800), 560);

      // Animate bypassed/failed providers for both chaos simulation and real upstream fallbacks.
      const bypassColor = evt.chaos_injected ? chaosColor : errColor;
      for (const failed of bypassedProviders) {
        scheduleTimer(() => flashNode(failed, bypassColor, 1100), 660);
        spawnPacket(`router-${failed}`, bypassColor, 560, 240);
      }

      setProviderStatuses((prev) => {
        const next = { ...prev };
        for (const failed of bypassedProviders) {
          next[failed] = {
            ...prev[failed],
            status: evt.chaos_injected ? 'bypassed' : 'fail',
          };
        }
        if (PROVIDER_Y[evt.provider] !== undefined) {
          next[evt.provider] = {
            status: evt.status_code >= 400 ? 'fail' : 'ok',
            lastCode: evt.status_code,
            latencyMs: evt.total_latency_ms,
          };
        }
        return next;
      });

      // Only animate a provider lane when evt.provider is one of the rendered topology lanes.
      // Never attribute semantic-cache, openai, mock-*, or error events to gemini.
      const winner = PROVIDER_Y[evt.provider] !== undefined ? evt.provider : null;
      if (winner === null) {
        if (evt.status_code >= 400) {
          scheduleTimer(() => flashNode('router', errColor, 950), 680);
        }
        scheduleTimer(() => flashNode('pg', evt.status_code >= 400 ? errColor : okColor, 700), 840);
        return;
      }

      const legColor = evt.status_code >= 400 ? errColor : hasFallback ? chaosColor : okColor;
      const travelMs = Math.min(720, Math.max(360, Math.round(evt.total_latency_ms * 0.25)));
      spawnPacket(`router-${winner}`, legColor, 620, travelMs * 0.55);
      scheduleTimer(() => flashNode(winner, legColor, 950), 680 + travelMs * 0.3);
      spawnPacket(`${winner}-pg`, evt.status_code >= 400 ? errColor : okColor, 760 + travelMs * 0.45, 320);
      scheduleTimer(() => flashNode('pg', okColor, 700), 960 + travelMs * 0.45);
    },
    [flashNode, scheduleTimer, spawnPacket],
  );

  // Subscribe to real SSE events from /api/stream (zero fake timers).
  useEffect(() => {
    const es = new EventSource('/api/stream');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as LiveTraceEvent;
        if (parsed && parsed.event_id) visualizeEvent(parsed);
      } catch {
        // ignore keepalive comments or non-JSON frames
      }
    };
    return () => {
      es.close();
      setConnected(false);
    };
  }, [visualizeEvent]);

  // Animate active packets smoothly along SVG Bezier paths via rAF.
  useEffect(() => {
    let rafId = 0;
    const tick = (now: number) => {
      const alive: Packet[] = [];
      const coords: Array<{ id: string; x: number; y: number; color: string }> = [];
      for (const pkt of packetsRef.current) {
        if (now < pkt.startMs) {
          alive.push(pkt);
          continue;
        }
        const t = (now - pkt.startMs) / pkt.durationMs;
        if (t >= 1) continue;
        alive.push(pkt);
        const el = pathRefs.current[pkt.pathId];
        if (el) {
          const eased = 1 - Math.pow(1 - t, 3);
          const pt = el.getPointAtLength(eased * el.getTotalLength());
          coords.push({ id: pkt.id, x: pt.x, y: pt.y, color: pkt.color });
        }
      }
      packetsRef.current = alive;
      setPacketCoords(coords);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const id = setTimeout(() => {
      setCooldownSec((prev) => {
        if (prev <= 1) {
          setRetryReady(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1_000);
    return () => clearTimeout(id);
  }, [cooldownSec]);

  async function triggerDemoBurst() {
    if (bursting || cooldownSec > 0) return;
    setBursting(true);
    setBurstError(null);
    setRetryReady(false);
    try {
      const res = await fetch('/api/demo/burst', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chaos_provider: chaosProvider }),
      });
      if (res.status === 429) {
        const raw = Number(res.headers.get('retry-after'));
        const secs = Number.isFinite(raw) && raw > 0 ? Math.min(10, Math.ceil(raw)) : 3;
        setCooldownSec(secs);
        return;
      }
      if (!res.ok) {
        setBurstError(`Demo burst failed (HTTP ${res.status})`);
        return;
      }
      const data = (await res.json()) as DemoBurstResponse;
      setBurstSummary(data);

      setProviderStatuses((prev) => {
        const next = { ...prev };
        const succeededInBurst = new Set<string>();
        for (const r of data.results ?? []) {
          if (PROVIDER_Y[r.provider] !== undefined && r.status >= 200 && r.status < 400) {
            succeededInBurst.add(r.provider);
            next[r.provider] = {
              status: 'ok',
              lastCode: r.status,
              latencyMs: r.latency_ms,
            };
          }
        }
        for (const r of data.results ?? []) {
          if (PROVIDER_Y[r.provider] !== undefined && !succeededInBurst.has(r.provider) && (r.status >= 400 || r.status === 0)) {
            next[r.provider] = {
              status: 'fail',
              lastCode: r.status,
              latencyMs: r.latency_ms,
            };
          }
        }
        return next;
      });
    } catch {
      setBurstError('Control plane unreachable — unable to fire demo burst');
    } finally {
      setBursting(false);
    }
  }

  const exercisedProviders =
    burstSummary?.providers_exercised && burstSummary.providers_exercised.length > 0
      ? burstSummary.providers_exercised
      : Array.from(
          new Set(
            (burstSummary?.results ?? [])
              .map((r) => r.provider)
              .filter((p) => PROVIDER_Y[p] !== undefined),
          ),
        );

  return (
    <div className="mb-5 rounded-[8px] border border-border-subtle bg-surface overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-5 py-3">
        <div className="flex items-center gap-3">
          <h2 className="text-[14px] font-medium text-primary">Live routing switchboard</h2>
          <span className="inline-flex items-center gap-1.5 rounded-[4px] bg-inset border border-border-subtle px-2 py-0.5 font-mono text-[11px] text-secondary">
            <Radio className={`h-3 w-3 ${connected ? 'text-accent' : 'text-muted'}`} strokeWidth={1.5} aria-hidden="true" />
            {connected ? 'live' : 'connecting'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 rounded-[6px] border border-border-subtle bg-inset px-2.5 py-1.5 font-mono text-[11px] text-secondary">
            <ShieldAlert className="h-3.5 w-3.5 text-status-warn" strokeWidth={1.5} aria-hidden="true" />
            <span>Chaos fail</span>
            <select
              aria-label="Chaos provider to fail during demo burst"
              value={chaosProvider}
              onChange={(e) => setChaosProvider(e.target.value)}
              className="rounded-[4px] bg-transparent text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)] focus-visible:outline-offset-2"
            >
              <option value="nvidia" className="bg-surface">nvidia</option>
              <option value="groq" className="bg-surface">groq</option>
              <option value="gemini" className="bg-surface">gemini</option>
              <option value="openrouter" className="bg-surface">openrouter</option>
            </select>
          </label>
          <button
            type="button"
            disabled={bursting || cooldownSec > 0}
            onClick={() => void triggerDemoBurst()}
            className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[6px] bg-[var(--btn-primary-bg)] px-3 py-1 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-60 transition-colors"
          >
            <Play className="h-3 w-3 fill-current" strokeWidth={1.5} aria-hidden="true" />
            {bursting ? 'Running burst...' : cooldownSec > 0 ? `Retry in ${cooldownSec}s` : 'Replay burst'}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle bg-surface px-5 py-2">
        <span className="font-mono text-[11px] text-muted">providers:</span>
        {TRACKED_PROVIDERS.map((pid) => {
          const st = providerStatuses[pid] ?? { status: 'idle' };
          const tone =
            st.status === 'ok'
              ? 'ok'
              : st.status === 'bypassed'
                ? 'warn'
                : st.status === 'fail'
                  ? 'err'
                  : 'neutral';
          const detail =
            st.status === 'idle'
              ? `${pid}:idle`
              : st.status === 'bypassed'
                ? `${pid}:bypassed`
                : st.lastCode !== undefined
                  ? `${pid}:${st.lastCode}${st.latencyMs !== undefined ? ` · ${Math.round(st.latencyMs)}ms` : ''}`
                  : `${pid}:${st.status}`;
          return <StatusBadge key={pid} label={detail} tone={tone} />;
        })}
      </div>

      {cooldownSec > 0 ? (
        <div role="status" className="flex items-center gap-2 border-b border-border-subtle bg-[var(--status-warn-soft)] px-5 py-2 font-mono text-[12px] text-status-warn">
          <span className="h-1.5 w-1.5 rounded-full bg-status-warn" aria-hidden="true" />
          <span className="tabular">Cooling down — retry in {cooldownSec}</span>
        </div>
      ) : retryReady ? (
        <div role="status" className="flex items-center gap-2 border-b border-border-subtle bg-accent-soft px-5 py-2 font-mono text-[12px] text-status-ok">
          <span className="h-1.5 w-1.5 rounded-full bg-status-ok" aria-hidden="true" />
          <span>Ready — click Replay burst to try again</span>
        </div>
      ) : burstError ? (
        <div role="alert" className="border-b border-border-subtle bg-[var(--status-err-soft)] px-5 py-2 text-[12px] text-[var(--status-err-text)]">
          {burstError}
        </div>
      ) : null}

      <div className="relative bg-inset px-3 py-2">
        <svg
          viewBox="0 0 1120 300"
          className="w-full h-auto max-h-[300px]"
          role="img"
          aria-label="Live request routing topology from client through Caddy, Guardrail, Cache, Router, LLM providers, and Postgres trace store"
        >
          <defs>
            <pattern id="kv-grid" width="20" height="20" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r="0.8" fill="var(--border-default)" fillOpacity="0.55" />
            </pattern>
          </defs>
          <rect x="0" y="0" width="1120" height="300" fill="url(#kv-grid)" />

          {EDGE_PATHS.map((e) => (
            <path
              key={e.id}
              ref={(el) => { pathRefs.current[e.id] = el; }}
              d={e.d}
              fill="none"
              stroke={e.id === 'cache-hit-arc' ? 'var(--accent)' : 'var(--border-default)'}
              strokeOpacity={e.id === 'cache-hit-arc' ? 0.25 : 0.85}
              strokeWidth={e.id === 'cache-hit-arc' ? 1.25 : 1.5}
              strokeDasharray={e.id === 'cache-hit-arc' ? '4 4' : undefined}
            />
          ))}

          {CORE_NODES.map((n) => {
            const flash = flashes[n.id];
            return (
              <g key={n.id}>
                <rect
                  x={n.x}
                  y={n.y}
                  width={n.w}
                  height={n.h}
                  rx="6"
                  fill="var(--bg-surface)"
                  stroke={flash ?? 'var(--border-default)'}
                  strokeWidth={flash ? 2 : 1}
                  style={{ transition: 'stroke 180ms ease, stroke-width 180ms ease' }}
                />
                <text x={n.x + n.w / 2} y={n.y + 27} textAnchor="middle" fill="var(--text-primary)" fontSize="13" fontWeight="500">
                  {n.title}
                </text>
                <text x={n.x + n.w / 2} y={n.y + 45} textAnchor="middle" fill="var(--text-muted)" fontSize="11" fontFamily="monospace">
                  {n.sub}
                </text>
              </g>
            );
          })}

          {PROVIDER_NODES.map((n) => {
            const flash = flashes[n.id];
            return (
              <g key={n.id}>
                <rect
                  x={n.x}
                  y={n.y}
                  width={n.w}
                  height={n.h}
                  rx="6"
                  fill="var(--bg-surface)"
                  stroke={flash ?? 'var(--border-default)'}
                  strokeWidth={flash ? 2 : 1}
                  style={{ transition: 'stroke 180ms ease, stroke-width 180ms ease' }}
                />
                <circle
                  cx={n.x + 12}
                  cy={n.y + 18}
                  r="3.5"
                  fill={flash ?? 'var(--text-muted)'}
                  opacity={flash ? 1 : 0.5}
                />
                <text x={n.x + 22} y={n.y + 22} fill="var(--text-primary)" fontSize="12" fontWeight="500">
                  {n.title}
                </text>
                <text x={n.x + 12} y={n.y + 39} fill="var(--text-muted)" fontSize="10" fontFamily="monospace">
                  {n.sub}
                </text>
              </g>
            );
          })}

          {packetCoords.map((p) => (
            <g key={p.id}>
              <circle cx={p.x} cy={p.y} r="7" fill={p.color} opacity="0.22" />
              <circle cx={p.x} cy={p.y} r="3.5" fill={p.color} />
            </g>
          ))}
        </svg>
      </div>

      <div className="border-t border-border-subtle px-5 py-2.5 min-h-[44px] flex items-center gap-3 overflow-x-auto">
        <span className="font-mono text-[11px] text-muted shrink-0">stream:</span>
        {recentEvents.length === 0 ? (
          <span className="text-[12px] text-muted">
            Waiting for live traffic — press Replay demo burst to send live requests across configured providers
          </span>
        ) : (
          <div className="flex items-center gap-2">
            <AnimatePresence initial={false}>
              {recentEvents.map((e) => (
                <motion.div
                  key={e.event_id}
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-inset px-2 py-1 font-mono text-[11px] whitespace-nowrap"
                >
                  <StatusBadge
                    label={e.provider}
                    tone={e.status_code >= 400 ? 'err' : e.chaos_injected || e.fallback_chain?.some((p) => p !== e.provider) ? 'warn' : e.cache_hit ? 'ok' : 'neutral'}
                  />
                  <span className="text-secondary tabular">{e.status_code}</span>
                  <span className="text-muted tabular">{e.gateway_overhead_ms.toFixed(1)}ms</span>
                  {e.pii_redacted_count > 0 ? <span className="text-status-info">pii:{e.pii_redacted_count}</span> : null}
                  {e.cost_micro_inr > 0 ? <span className="text-primary tabular">{formatInrMicro(e.cost_micro_inr)}</span> : null}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>

      {burstSummary ? (
        <div
          aria-live="polite"
          className="border-t border-border-subtle bg-inset px-5 py-2.5 flex flex-wrap items-center gap-2 text-[11px] font-mono"
        >
          <span className="text-muted shrink-0">burst summary:</span>
          <StatusBadge
            label={`exercised:${exercisedProviders.length > 0 ? exercisedProviders.join(',') : 'none'}`}
            tone={exercisedProviders.length >= 4 ? 'ok' : exercisedProviders.length > 0 ? 'info' : 'warn'}
          />
          <StatusBadge label={`chaos:${burstSummary.chaos_provider}`} tone="warn" />
          <div className="flex flex-wrap items-center gap-1.5">
            {burstSummary.results.map((r) => {
              const tone =
                r.kind === 'blocked_topic'
                  ? r.status === 403
                    ? 'ok'
                    : 'err'
                  : r.status >= 200 && r.status < 400
                    ? 'ok'
                    : 'err';
              return (
                <span
                  key={r.kind}
                  title={r.error ? `${r.model}: ${r.error}` : r.model}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-surface px-2 py-0.5 text-secondary"
                >
                  <span className="text-muted">{r.kind}</span>
                  <StatusBadge label={`${r.provider}:${r.status}`} tone={tone} />
                  <span className="text-muted tabular">{r.latency_ms.toFixed(0)}ms</span>
                  {r.error ? <span className="text-[var(--status-err-text)] truncate max-w-[140px]">{r.error}</span> : null}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
