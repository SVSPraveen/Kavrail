'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { AlertCircle, Database, FlaskConical, Play, Plus, RefreshCw } from 'lucide-react';
import { EmptyState, ErrorBanner, formatInr, PageHeader, StatusBadge } from '@/components/ui';

interface PromptVersion {
  prompt_version_id: string;
  version: number;
  template: string;
  variables: string[];
  is_live: boolean;
}

interface PromptItem {
  prompt_id: string;
  name: string;
  team_id: string;
  versions: PromptVersion[];
}

interface TeamOption {
  team_id: string;
  name: string;
}

interface EvalCase {
  id: string;
  variables: Record<string, string>;
  expected_substring?: string;
  expected_json_keys?: string[];
}

interface EvalDataset {
  dataset_id: string;
  team_id: string;
  name: string;
  description: string | null;
  cases: EvalCase[];
  created_at: string;
}

interface EvalMatrixCell {
  version: number;
  model: string;
  total_cases: number;
  passed_cases: number;
  accuracy: number;
  avg_latency_ms: number;
  total_cost_micro_inr: number;
}

interface EvalRun {
  eval_run_id: string;
  team_id: string;
  dataset_id: string;
  prompt_id: string;
  v_from: number;
  v_to: number;
  models: string[];
  status: string;
  summary: {
    cells?: EvalMatrixCell[];
    error?: string;
  } | null;
  created_at: string;
  finished_at: string | null;
}

const DEFAULT_CASES_JSON = JSON.stringify(
  [
    {
      id: 'case-1',
      variables: { customer: 'Asha', question: 'What is my refund status?' },
      expected_substring: 'refund',
    },
    {
      id: 'case-2',
      variables: { customer: 'Rohan', question: 'Can I cancel my order?' },
      expected_substring: 'order',
    },
  ],
  null,
  2,
);

const MODEL_SUGGESTIONS = [
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'openai/gpt-oss-120b',
  'gemini-3.5-flash-lite',
  'openrouter/auto',
] as const;

export default function PromptsPage() {
  const [prompts, setPrompts] = useState<PromptItem[]>([]);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [datasets, setDatasets] = useState<EvalDataset[]>([]);
  const [runs, setRuns] = useState<EvalRun[]>([]);

  const [teamId, setTeamId] = useState('');
  const [promptName, setPromptName] = useState('');
  const [template, setTemplate] = useState('Answer briefly for {{customer}}: {{question}}');

  // Append version state per prompt
  const [addingVersionFor, setAddingVersionFor] = useState<string | null>(null);
  const [newVersionTemplate, setNewVersionTemplate] = useState('');
  const [savingVersion, setSavingVersion] = useState(false);

  // Create dataset state
  const [dsTeamId, setDsTeamId] = useState('');
  const [dsName, setDsName] = useState('');
  const [dsDescription, setDsDescription] = useState('');
  const [dsCasesJson, setDsCasesJson] = useState(DEFAULT_CASES_JSON);
  const [creatingDataset, setCreatingDataset] = useState(false);

  // Trigger eval run state
  const [runPromptId, setRunPromptId] = useState('');
  const [runDatasetId, setRunDatasetId] = useState('');
  const [vFrom, setVFrom] = useState<number>(1);
  const [vTo, setVTo] = useState<number>(1);
  const [runModelsInput, setRunModelsInput] = useState(
    'nvidia/nemotron-3.5-lightning-30b-a3b, gemini-3.5-flash-lite',
  );
  const [triggeringRun, setTriggeringRun] = useState(false);

  const [loading, setLoading] = useState(true);
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [pr, tr, dr, rr] = await Promise.all([
        fetch('/api/prompts'),
        fetch('/api/teams'),
        fetch('/api/evals/datasets'),
        fetch('/api/evals/runs'),
      ]);
      if (!pr.ok) throw new Error(`HTTP ${pr.status}`);
      const pd = (await pr.json()) as { prompts: PromptItem[] };
      const loadedPrompts = pd.prompts ?? [];
      setPrompts(loadedPrompts);

      if (tr.ok) {
        const td = (await tr.json()) as { teams: TeamOption[] };
        const loadedTeams = td.teams ?? [];
        setTeams(loadedTeams);
        const firstTeam = loadedTeams[0]?.team_id ?? '';
        setTeamId((prev) => prev || firstTeam);
        setDsTeamId((prev) => prev || firstTeam);
      }

      if (dr.ok) {
        const dd = (await dr.json()) as { datasets: EvalDataset[] };
        setDatasets(dd.datasets ?? []);
      }

      if (rr.ok) {
        const rd = (await rr.json()) as { runs: EvalRun[] };
        setRuns(rd.runs ?? []);
      }

      setRunPromptId((prev) => {
        if (prev && loadedPrompts.some((p) => p.prompt_id === prev)) return prev;
        return loadedPrompts[0]?.prompt_id ?? '';
      });

      setError(null);
    } catch {
      setError('Unable to load prompts and evals from control plane');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectedRunPrompt = useMemo(
    () => prompts.find((p) => p.prompt_id === runPromptId) ?? null,
    [prompts, runPromptId],
  );

  const matchingDatasets = useMemo(() => {
    if (!selectedRunPrompt) return datasets;
    return datasets.filter((d) => d.team_id === selectedRunPrompt.team_id);
  }, [datasets, selectedRunPrompt]);

  // Keep vFrom / vTo / runDatasetId synced when selected prompt or datasets change.
  useEffect(() => {
    if (!selectedRunPrompt) return;
    const versions = selectedRunPrompt.versions.map((v) => v.version).sort((a, b) => a - b);
    const minV = versions[0] ?? 1;
    const maxV = versions[versions.length - 1] ?? minV;
    setVFrom((prev) => (versions.includes(prev) ? prev : minV));
    setVTo((prev) => (versions.includes(prev) ? prev : maxV));
  }, [selectedRunPrompt]);

  useEffect(() => {
    if (matchingDatasets.length === 0) {
      setRunDatasetId('');
      return;
    }
    setRunDatasetId((prev) =>
      matchingDatasets.some((d) => d.dataset_id === prev) ? prev : matchingDatasets[0]!.dataset_id,
    );
  }, [matchingDatasets]);

  // Poll /api/evals/runs only while at least one run is queued or running.
  useEffect(() => {
    const hasActive = runs.some((r) => r.status === 'queued' || r.status === 'running');
    if (!hasActive) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/evals/runs');
        if (res.ok) {
          const rd = (await res.json()) as { runs: EvalRun[] };
          setRuns(rd.runs ?? []);
        }
      } catch {
        // ignore transient poll failures
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [runs]);

  async function createPrompt(e: React.FormEvent) {
    e.preventDefault();
    if (!teamId || !promptName.trim() || !template.trim()) {
      setError('Select a team and provide both prompt name and template');
      return;
    }
    try {
      const res = await fetch('/api/prompts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ team_id: teamId, name: promptName.trim(), template: template.trim() }),
      });
      if (res.ok) {
        setPromptName('');
        setNotice('Registered prompt v1');
        setError(null);
        await refresh();
      } else {
        setError(`Failed to register prompt (HTTP ${res.status})`);
      }
    } catch {
      setError('Network error while creating prompt');
    }
  }

  function openAddVersion(prompt: PromptItem) {
    const latest = prompt.versions[prompt.versions.length - 1];
    setAddingVersionFor(prompt.prompt_id);
    setNewVersionTemplate(latest?.template ?? '');
    setError(null);
  }

  async function appendVersion(e: React.FormEvent, prompt: PromptItem) {
    e.preventDefault();
    if (!newVersionTemplate.trim()) {
      setError('Template cannot be empty');
      return;
    }
    setSavingVersion(true);
    try {
      const res = await fetch(`/api/prompts/${encodeURIComponent(prompt.prompt_id)}/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template: newVersionTemplate.trim() }),
      });
      if (res.ok) {
        const created = (await res.json()) as PromptVersion;
        setAddingVersionFor(null);
        setNewVersionTemplate('');
        setNotice(`Added v${created.version} to ${prompt.name}`);
        setError(null);
        await refresh();
      } else {
        setError(`Failed to append version (HTTP ${res.status})`);
      }
    } catch {
      setError('Network error while appending prompt version');
    } finally {
      setSavingVersion(false);
    }
  }

  async function promote(prompt: PromptItem, version: number) {
    if (!window.confirm(`Promote ${prompt.name} v${version} to live traffic?`)) return;
    setPromotingId(`${prompt.prompt_id}:${version}`);
    try {
      const res = await fetch(`/api/prompts/${encodeURIComponent(prompt.prompt_id)}/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version }),
      });
      if (res.ok) {
        setError(null);
        setNotice(`Promoted ${prompt.name} v${version} to live traffic`);
        await refresh();
      } else {
        setError(`Failed to promote v${version} (HTTP ${res.status})`);
      }
    } catch {
      setError(`Network error while promoting v${version}`);
    } finally {
      setPromotingId(null);
    }
  }

  async function createDataset(e: React.FormEvent) {
    e.preventDefault();
    if (!dsTeamId || !dsName.trim()) {
      setError('Select a team and enter a dataset name');
      return;
    }
    let parsedCases: EvalCase[];
    try {
      const raw = JSON.parse(dsCasesJson) as unknown;
      if (!Array.isArray(raw) || raw.length === 0) {
        setError('Eval dataset cases must be a non-empty JSON array');
        return;
      }
      for (const item of raw) {
        if (
          !item ||
          typeof item !== 'object' ||
          typeof (item as EvalCase).id !== 'string' ||
          !(item as EvalCase).id.trim() ||
          typeof (item as EvalCase).variables !== 'object' ||
          (item as EvalCase).variables === null
        ) {
          setError('Each dataset case must include string "id" and object "variables"');
          return;
        }
      }
      parsedCases = raw as EvalCase[];
    } catch {
      setError('Cases must be valid JSON');
      return;
    }

    setCreatingDataset(true);
    try {
      const res = await fetch('/api/evals/datasets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          team_id: dsTeamId,
          name: dsName.trim(),
          description: dsDescription.trim() || undefined,
          cases: parsedCases,
        }),
      });
      if (res.ok) {
        const created = (await res.json()) as EvalDataset;
        setDsName('');
        setDsDescription('');
        setNotice(`Created eval dataset ${created.name} (${created.cases.length} cases)`);
        setError(null);
        await refresh();
      } else {
        setError(`Failed to create dataset (HTTP ${res.status})`);
      }
    } catch {
      setError('Network error while creating dataset');
    } finally {
      setCreatingDataset(false);
    }
  }

  function toggleModelSuggestion(modelId: string) {
    const current = runModelsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (current.includes(modelId)) {
      const next = current.filter((m) => m !== modelId);
      setRunModelsInput(next.join(', '));
    } else if (current.length < 4) {
      setRunModelsInput([...current, modelId].join(', '));
    }
  }

  async function triggerEvalRun(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedRunPrompt || !runDatasetId) {
      setError('Select both a prompt and a matching team dataset before launching an eval run');
      return;
    }
    const models = runModelsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (models.length === 0 || models.length > 4) {
      setError('Provide between 1 and 4 comma-separated models for comparison');
      return;
    }

    setTriggeringRun(true);
    try {
      const res = await fetch('/api/evals/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          team_id: selectedRunPrompt.team_id,
          dataset_id: runDatasetId,
          prompt_id: selectedRunPrompt.prompt_id,
          v_from: vFrom,
          v_to: vTo,
          models,
        }),
      });
      if (res.ok) {
        const created = (await res.json()) as EvalRun;
        setNotice(`Queued eval run ${created.eval_run_id} (v${vFrom} vs v${vTo})`);
        setError(null);
        await refresh();
      } else {
        const errBody = (await res.json().catch(() => null)) as { error?: unknown } | null;
        const detail = typeof errBody?.error === 'string' ? ` — ${errBody.error}` : '';
        setError(`Failed to trigger eval run (HTTP ${res.status})${detail}`);
      }
    } catch {
      setError('Network error while triggering eval run');
    } finally {
      setTriggeringRun(false);
    }
  }

  const promptNameById = useMemo(
    () => new Map(prompts.map((p) => [p.prompt_id, p.name])),
    [prompts],
  );
  const datasetNameById = useMemo(
    () => new Map(datasets.map((d) => [d.dataset_id, d.name])),
    [datasets],
  );

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <PageHeader title="Prompts & evals" subtitle="Register versioned templates, manage eval datasets, compare models, and promote live versions" />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? (
        <div role="status" className="mb-4 rounded-[8px] border border-border-default bg-accent-soft px-4 py-3 text-[13px] text-primary">
          {notice}
        </div>
      ) : null}

      <form onSubmit={createPrompt} className="mb-6 space-y-3 rounded-[8px] border border-border-subtle bg-surface p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="text-[12px] text-muted">
            Team
            <select value={teamId} onChange={(e) => setTeamId(e.target.value)} className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 text-[14px] text-primary">
              {teams.length === 0 ? <option value="">Create a team first</option> : null}
              {teams.map((t) => <option key={t.team_id} value={t.team_id}>{t.name}</option>)}
            </select>
          </label>
          <label className="text-[12px] text-muted">
            Prompt name
            <input value={promptName} onChange={(e) => setPromptName(e.target.value)} placeholder="refund-reply" className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[14px] text-primary" />
          </label>
          <div className="flex items-end">
            <button type="submit" className="min-h-[40px] w-full rounded-[8px] bg-[var(--btn-primary-bg)] px-4 py-2 text-[13px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] transition-colors">
              Register prompt v1
            </button>
          </div>
        </div>
        <label className="block text-[12px] text-muted">
          Template (supports {'{{variable}}'} placeholders)
          <textarea rows={2} value={template} onChange={(e) => setTemplate(e.target.value)} className="mt-1 w-full rounded-[8px] border border-border-default bg-inset p-3 font-mono text-[13px] text-primary" />
        </label>
      </form>

      {loading ? (
        <p className="text-[13px] text-muted mb-6">Loading prompts...</p>
      ) : error && prompts.length === 0 ? null : prompts.length === 0 ? (
        <div className="mb-6">
          <EmptyState title="No prompts registered" description="Register your first versioned prompt template above" />
        </div>
      ) : (
        <div className="mb-8 space-y-4">
          {prompts.map((p) => {
            const nextVer = p.versions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
            const isAdding = addingVersionFor === p.prompt_id;
            return (
              <div key={p.prompt_id} className="rounded-[8px] border border-border-subtle bg-surface p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h2 className="text-[15px] font-medium text-primary font-mono">{p.name}</h2>
                    <span className="text-[12px] font-mono text-muted">{p.prompt_id} · {p.team_id}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => (isAdding ? setAddingVersionFor(null) : openAddVersion(p))}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[8px] border border-border-default px-3 py-1.5 text-[12px] text-secondary hover:text-primary transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                    <span>{isAdding ? 'Cancel' : `Add v${nextVer}`}</span>
                  </button>
                </div>

                {isAdding ? (
                  <form onSubmit={(e) => void appendVersion(e, p)} className="mb-4 space-y-2 rounded-[8px] border border-border-default bg-elevated p-3">
                    <label className="block text-[12px] text-muted">
                      New template for v{nextVer}
                      <textarea
                        rows={3}
                        value={newVersionTemplate}
                        onChange={(e) => setNewVersionTemplate(e.target.value)}
                        className="mt-1 w-full rounded-[8px] border border-border-default bg-inset p-2.5 font-mono text-[13px] text-primary"
                      />
                    </label>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setAddingVersionFor(null)}
                        className="min-h-[34px] rounded-[8px] border border-border-default px-3 py-1 text-[12px] text-secondary hover:text-primary transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingVersion}
                        className="min-h-[34px] rounded-[8px] bg-[var(--btn-primary-bg)] px-3 py-1 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-60 transition-colors"
                      >
                        {savingVersion ? 'Saving...' : `Save v${nextVer}`}
                      </button>
                    </div>
                  </form>
                ) : null}

                <div className="space-y-2">
                  {p.versions.map((v) => {
                    const busy = promotingId === `${p.prompt_id}:${v.version}`;
                    return (
                      <div key={v.prompt_version_id} className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between rounded-[8px] bg-inset p-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[13px] text-primary">v{v.version}</span>
                            {v.is_live ? <StatusBadge label="live" tone="ok" /> : <StatusBadge label="draft" tone="neutral" />}
                            {v.variables?.length ? (
                              <span className="font-mono text-[11px] text-muted">
                                vars: {v.variables.join(', ')}
                              </span>
                            ) : null}
                          </div>
                          <pre className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[12px] text-secondary max-h-[120px] overflow-y-auto">
                            {v.template}
                          </pre>
                        </div>
                        {!v.is_live ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void promote(p, v.version)}
                            className="min-h-[36px] shrink-0 rounded-[8px] bg-[var(--btn-primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-60 transition-colors"
                          >
                            {busy ? 'Promoting...' : `Promote v${v.version}`}
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 mb-8">
        <form onSubmit={createDataset} className="rounded-[8px] border border-border-subtle bg-surface p-5 space-y-3">
          <div className="flex items-center gap-2 border-b border-border-subtle pb-3">
            <Database className="h-4 w-4 text-accent" strokeWidth={1.5} aria-hidden="true" />
            <h2 className="text-[15px] font-medium text-primary">Eval datasets</h2>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[12px] text-muted">
              Team
              <select
                value={dsTeamId}
                onChange={(e) => setDsTeamId(e.target.value)}
                className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 text-[13px] text-primary"
              >
                {teams.length === 0 ? <option value="">Create a team first</option> : null}
                {teams.map((t) => <option key={t.team_id} value={t.team_id}>{t.name}</option>)}
              </select>
            </label>
            <label className="text-[12px] text-muted">
              Dataset name
              <input
                value={dsName}
                onChange={(e) => setDsName(e.target.value)}
                placeholder="refund-accuracy-v1"
                className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
              />
            </label>
          </div>

          <label className="block text-[12px] text-muted">
            Description (optional)
            <input
              value={dsDescription}
              onChange={(e) => setDsDescription(e.target.value)}
              placeholder="Core customer refund cases"
              className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 text-[13px] text-primary"
            />
          </label>

          <label className="block text-[12px] text-muted">
            Cases JSON (id, variables, expected_substring / expected_json_keys)
            <textarea
              rows={7}
              value={dsCasesJson}
              onChange={(e) => setDsCasesJson(e.target.value)}
              className="mt-1 w-full rounded-[8px] border border-border-default bg-inset p-3 font-mono text-[12px] text-primary"
            />
          </label>

          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-muted">{datasets.length} saved datasets</span>
            <button
              type="submit"
              disabled={creatingDataset}
              className="min-h-[36px] rounded-[8px] bg-[var(--btn-primary-bg)] px-4 py-1.5 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-60 transition-colors"
            >
              {creatingDataset ? 'Creating...' : 'Create dataset'}
            </button>
          </div>

          {datasets.length > 0 ? (
            <ul className="space-y-1.5 pt-2 border-t border-border-subtle max-h-[140px] overflow-y-auto">
              {datasets.map((d) => (
                <li key={d.dataset_id} className="flex items-center justify-between rounded-[8px] bg-inset px-3 py-1.5 text-[12px]">
                  <span className="font-mono text-primary truncate">{d.name}</span>
                  <span className="font-mono text-muted shrink-0">{d.cases.length} cases · {d.dataset_id}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </form>

        <form onSubmit={triggerEvalRun} className="rounded-[8px] border border-border-subtle bg-surface p-5 space-y-3">
          <div className="flex items-center gap-2 border-b border-border-subtle pb-3">
            <FlaskConical className="h-4 w-4 text-accent" strokeWidth={1.5} aria-hidden="true" />
            <h2 className="text-[15px] font-medium text-primary">Run version vs model comparison</h2>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[12px] text-muted">
              Prompt
              <select
                value={runPromptId}
                onChange={(e) => setRunPromptId(e.target.value)}
                className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
              >
                {prompts.length === 0 ? <option value="">Register a prompt first</option> : null}
                {prompts.map((p) => (
                  <option key={p.prompt_id} value={p.prompt_id}>
                    {p.name} ({p.versions.length}v)
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[12px] text-muted">
              Dataset (same team)
              <select
                value={runDatasetId}
                onChange={(e) => setRunDatasetId(e.target.value)}
                className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
              >
                {matchingDatasets.length === 0 ? <option value="">Create dataset for this team</option> : null}
                {matchingDatasets.map((d) => (
                  <option key={d.dataset_id} value={d.dataset_id}>
                    {d.name} ({d.cases.length} cases)
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="text-[12px] text-muted">
              Version from
              <select
                value={vFrom}
                onChange={(e) => setVFrom(Number(e.target.value))}
                className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
              >
                {(selectedRunPrompt?.versions ?? [{ version: 1 }]).map((v) => (
                  <option key={v.version} value={v.version}>v{v.version}</option>
                ))}
              </select>
            </label>
            <label className="text-[12px] text-muted">
              Version to
              <select
                value={vTo}
                onChange={(e) => setVTo(Number(e.target.value))}
                className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
              >
                {(selectedRunPrompt?.versions ?? [{ version: 1 }]).map((v) => (
                  <option key={v.version} value={v.version}>v{v.version}</option>
                ))}
              </select>
            </label>
          </div>

          <label className="block text-[12px] text-muted">
            Models (1 to 4 comma-separated)
            <input
              value={runModelsInput}
              onChange={(e) => setRunModelsInput(e.target.value)}
              placeholder="nvidia/nemotron-3.5-lightning-30b-a3b, gemini-3.5-flash-lite"
              className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
            />
          </label>

          <div className="flex flex-wrap gap-1.5">
            {MODEL_SUGGESTIONS.map((m) => {
              const active = runModelsInput
                .split(',')
                .map((s) => s.trim())
                .includes(m);
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => toggleModelSuggestion(m)}
                  className={`rounded-md border px-2 py-1 font-mono text-[11px] transition-colors ${
                    active
                      ? 'border-border-default bg-accent-soft text-primary'
                      : 'border-border-subtle bg-inset text-muted hover:text-primary'
                  }`}
                >
                  {m}
                </button>
              );
            })}
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={triggeringRun || !selectedRunPrompt || !runDatasetId}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] bg-[var(--btn-primary-bg)] px-4 py-1.5 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-60 transition-colors"
            >
              <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} aria-hidden="true" />
              {triggeringRun ? 'Queueing eval...' : 'Run eval matrix'}
            </button>
          </div>
        </form>
      </div>

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-medium text-primary">Eval runs & comparison matrix</h2>
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[8px] border border-border-default px-3 py-1.5 text-[12px] text-secondary hover:text-primary transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            <span>Refresh runs</span>
          </button>
        </div>

        {runs.length === 0 ? (
          <EmptyState
            title="No eval runs yet"
            description="Create a dataset and trigger an eval run above to compare prompt versions across models"
          />
        ) : (
          <div className="space-y-4">
            {runs.map((run) => {
              const statusTone =
                run.status === 'completed'
                  ? 'ok'
                  : run.status === 'failed'
                    ? 'err'
                    : run.status === 'running'
                      ? 'info'
                      : 'warn';
              const cells = Array.isArray(run.summary?.cells) ? run.summary.cells : [];
              const failureMessage =
                run.status === 'failed'
                  ? (typeof run.summary?.error === 'string' && run.summary.error.trim()
                      ? run.summary.error
                      : 'Eval run failed on worker')
                  : null;

              return (
                <div key={run.eval_run_id} className="rounded-[8px] border border-border-subtle bg-surface p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] font-medium text-primary">{run.eval_run_id}</span>
                      <StatusBadge label={`status:${run.status}`} tone={statusTone} />
                      <span className="font-mono text-[12px] text-secondary">
                        {promptNameById.get(run.prompt_id) ?? run.prompt_id} (v{run.v_from} vs v{run.v_to})
                      </span>
                      <span className="font-mono text-[12px] text-muted">
                        · {datasetNameById.get(run.dataset_id) ?? run.dataset_id}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-muted">
                      models: {run.models.join(', ')}
                    </span>
                  </div>

                  {failureMessage ? (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-[8px] border border-border-default bg-[var(--status-err-soft)] px-3 py-2.5 text-[13px] text-[var(--status-err-text)]"
                    >
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" strokeWidth={1.5} aria-hidden="true" />
                      <div>
                        <span className="font-medium">Worker error: </span>
                        <span className="font-mono text-[12px]">{failureMessage}</span>
                      </div>
                    </div>
                  ) : null}

                  {cells.length > 0 ? (
                    <div className="overflow-x-auto rounded-[8px] border border-border-subtle bg-inset">
                      <table className="w-full text-left text-[13px]">
                        <thead className="border-b border-border-subtle text-muted">
                          <tr>
                            <th scope="col" className="px-4 py-2 font-medium">Version</th>
                            <th scope="col" className="px-4 py-2 font-medium">Model</th>
                            <th scope="col" className="px-4 py-2 font-medium text-right">Accuracy</th>
                            <th scope="col" className="px-4 py-2 font-medium text-right">Avg latency</th>
                            <th scope="col" className="px-4 py-2 font-medium text-right">Total cost</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cells.map((cell, idx) => (
                            <tr key={`${cell.version}-${cell.model}-${idx}`} className="border-b border-border-subtle last:border-b-0">
                              <td className="px-4 py-2 font-mono text-primary">v{cell.version}</td>
                              <td className="px-4 py-2 font-mono text-secondary">{cell.model}</td>
                              <td className="px-4 py-2 font-mono tabular text-right text-primary">
                                {(cell.accuracy * 100).toFixed(1)}% ({cell.passed_cases}/{cell.total_cases})
                              </td>
                              <td className="px-4 py-2 font-mono tabular text-right text-secondary">
                                {cell.avg_latency_ms.toFixed(1)} ms
                              </td>
                              <td className="px-4 py-2 font-mono tabular text-right text-primary">
                                {formatInr(cell.total_cost_micro_inr / 1_000_000, 6)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : !failureMessage ? (
                    <p className="font-mono text-[12px] text-muted">
                      {run.status === 'completed'
                        ? 'Run completed with 0 comparison cells'
                        : 'Waiting for background worker to execute comparison cases...'}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </motion.div>
  );
}
