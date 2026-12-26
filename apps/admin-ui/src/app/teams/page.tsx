'use client';

import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { SlidersHorizontal } from 'lucide-react';
import { BudgetMeter, Drawer, EmptyState, ErrorBanner, formatInrBudget, formatTokens, PageHeader, StatusBadge } from '@/components/ui';

interface Team {
  team_id: string;
  name: string;
  budget_micro_inr: string;
  spent_micro_inr: string;
  token_budget: string | null;
  tokens_used: string;
  rpm: number;
  route_policy: string;
  blocked_topics: string[];
  pii_mode?: 'redact' | 'off';
  shadow_enabled: boolean;
  shadow_provider?: string | null;
  shadow_sample_rate?: number;
  config_version?: number;
}

interface TeamKey {
  kid: string;
  label: string | null;
  is_active: boolean;
  revoked_at: string | null;
  created_at: string;
}

const SHADOW_PROVIDERS = ['nvidia', 'groq', 'gemini', 'openrouter', 'openai', 'mock-fast'] as const;

export default function TeamsPage() {
  const [teams, setTeams] = useState<Team[]>([]);
  const [name, setName] = useState('');
  const [budget, setBudget] = useState('500');
  const [tokenBudget, setTokenBudget] = useState('');
  const [rpm, setRpm] = useState('60');
  const [topics, setTopics] = useState('weapons');
  const [shadowOptions, setShadowOptions] = useState<string[]>([...SHADOW_PROVIDERS]);
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [keys, setKeys] = useState<TeamKey[]>([]);
  const [editingTeam, setEditingTeam] = useState<Team | null>(null);
  const [editBudgetInr, setEditBudgetInr] = useState('500');
  const [editTokenBudget, setEditTokenBudget] = useState('');
  const [editRpm, setEditRpm] = useState('60');
  const [editTopics, setEditTopics] = useState('');
  const [editPiiMode, setEditPiiMode] = useState<'redact' | 'off'>('redact');
  const [editPolicy, setEditPolicy] = useState<'cheapest' | 'fastest' | 'best_quality'>('cheapest');
  const [editShadowEnabled, setEditShadowEnabled] = useState(false);
  const [editShadowProvider, setEditShadowProvider] = useState('');
  const [editShadowRate, setEditShadowRate] = useState('0');
  const [savingEdit, setSavingEdit] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      const r = await fetch('/api/teams');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = (await r.json()) as { teams: Team[] };
      setTeams(d.teams ?? []);
      setError(null);
    } catch {
      setError('Unable to load teams from /api/teams');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    fetch('/api/eval/providers')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { providers?: string[] } | null) => {
        if (d?.providers?.length) setShadowOptions(d.providers);
      })
      .catch(() => {});
  }, []);

  function openEditor(team: Team) {
    setEditingTeam(team);
    setEditBudgetInr(String(Number(team.budget_micro_inr) / 1_000_000));
    setEditTokenBudget(team.token_budget ?? '');
    setEditRpm(String(team.rpm));
    setEditTopics((team.blocked_topics ?? []).join(', '));
    setEditPiiMode(team.pii_mode ?? 'redact');
    setEditPolicy((team.route_policy as 'cheapest' | 'fastest' | 'best_quality') ?? 'cheapest');
    setEditShadowEnabled(Boolean(team.shadow_enabled));
    setEditShadowProvider(team.shadow_provider ?? '');
    setEditShadowRate(String(team.shadow_sample_rate ?? 0));
    setError(null);
    setNotice(null);
  }

  async function loadKeys(teamId: string) {
    setSelectedTeamId(teamId);
    try {
      const r = await fetch(`/api/teams/${encodeURIComponent(teamId)}/keys`);
      if (r.ok) {
        const d = (await r.json()) as { keys: TeamKey[] };
        setKeys(d.keys ?? []);
      }
    } catch {
      setError('Unable to fetch team keys');
    }
  }

  async function createTeam(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('Enter a team name before creating a team');
      return;
    }
    setSubmitting(true);
    try {
      const blocked_topics = topics.split(',').map((s) => s.trim()).filter(Boolean);
      const parsedTok = tokenBudget.trim() === '' ? null : Number(tokenBudget);
      const res = await fetch('/api/teams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          budget_inr: Number(budget) || 0,
          token_budget: parsedTok !== null && Number.isInteger(parsedTok) && parsedTok >= 0 ? parsedTok : null,
          rpm: Number(rpm) || 60,
          blocked_topics,
        }),
      });
      if (res.ok) {
        setName('');
        setNotice('Created team');
        setError(null);
        await refresh();
      } else {
        setError(`Failed to create team (HTTP ${res.status})`);
      }
    } catch {
      setError('Network error while creating team');
    } finally {
      setSubmitting(false);
    }
  }

  async function patchTeam(teamId: string, patch: Record<string, unknown>): Promise<boolean> {
    try {
      const res = await fetch(`/api/teams/${encodeURIComponent(teamId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        setError(null);
        await refresh();
        return true;
      }
      const errBody = (await res.json().catch(() => null)) as { error?: unknown } | null;
      const detail = typeof errBody?.error === 'string' ? ` — ${errBody.error}` : '';
      setError(`Failed to update team (HTTP ${res.status})${detail}`);
      return false;
    } catch {
      setError('Network error while updating team');
      return false;
    }
  }

  async function saveTeamEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTeam) return;

    const budgetVal = Number(editBudgetInr);
    if (!Number.isFinite(budgetVal) || budgetVal < 0) {
      setError('Budget (INR) must be a non-negative number');
      return;
    }
    const rpmVal = Math.floor(Number(editRpm));
    if (!Number.isFinite(rpmVal) || rpmVal < 1) {
      setError('RPM limit must be an integer >= 1');
      return;
    }
    const rateVal = Number(editShadowRate);
    if (!Number.isFinite(rateVal) || rateVal < 0 || rateVal > 1) {
      setError('Shadow sample rate must be between 0 and 1');
      return;
    }
    if (editShadowEnabled && !editShadowProvider) {
      setError('Select an allowlisted shadow provider when shadow traffic is enabled');
      return;
    }

    const parsedTokBudget = editTokenBudget.trim() === '' ? null : Math.floor(Number(editTokenBudget));
    if (parsedTokBudget !== null && (!Number.isFinite(parsedTokBudget) || parsedTokBudget < 0)) {
      setError('Token budget must be empty (unlimited) or an integer >= 0');
      return;
    }

    setSavingEdit(true);
    const ok = await patchTeam(editingTeam.team_id, {
      budget_inr: budgetVal,
      token_budget: parsedTokBudget,
      rpm: rpmVal,
      blocked_topics: editTopics.split(',').map((s) => s.trim()).filter(Boolean),
      pii_mode: editPiiMode,
      route_policy: editPolicy,
      shadow_enabled: editShadowEnabled,
      shadow_provider: editShadowProvider ? editShadowProvider : null,
      shadow_sample_rate: rateVal,
    });
    setSavingEdit(false);

    if (ok) {
      setNotice(`Saved settings for ${editingTeam.name}`);
      setEditingTeam(null);
    }
  }

  async function mintKey(teamId: string) {
    try {
      const res = await fetch(`/api/teams/${encodeURIComponent(teamId)}/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'admin-ui-key' }),
      });
      if (res.ok) {
        const data = (await res.json()) as { api_key: string };
        setRevealedKey(data.api_key);
        setCopied(false);
        setError(null);
        if (selectedTeamId === teamId) await loadKeys(teamId);
      } else {
        setError(`Failed to mint key (HTTP ${res.status})`);
      }
    } catch {
      setError('Network error while minting API key');
    }
  }

  async function revokeKey(kid: string) {
    try {
      const res = await fetch(`/api/keys/${encodeURIComponent(kid)}`, { method: 'DELETE' });
      if (res.ok && selectedTeamId) {
        await loadKeys(selectedTeamId);
      }
    } catch {
      setError('Failed to revoke key');
    }
  }

  async function copyKey() {
    if (!revealedKey) return;
    try {
      await navigator.clipboard.writeText(revealedKey);
      setCopied(true);
    } catch {
      setError('Clipboard copy unavailable — select and copy manually');
    }
  }

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <PageHeader title="Teams & keys" subtitle="Create teams, edit guardrails and shadow traffic, revoke keys, and tune routing policies" />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? (
        <div role="status" className="mb-4 rounded-[8px] border border-border-default bg-accent-soft px-4 py-3 text-[13px] text-primary">
          {notice}
        </div>
      ) : null}

      {revealedKey ? (
        <div role="status" className="mb-6 rounded-[8px] border border-border-default bg-elevated p-5">
          <div className="text-[13px] font-medium text-primary">API key created — copy now, it will not be shown again</div>
          <code className="mt-2 block break-all rounded-[8px] bg-inset p-3 font-mono text-[13px] text-accent">
            {revealedKey}
          </code>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => void copyKey()}
              className="min-h-[36px] rounded-[8px] bg-[var(--btn-primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] transition-colors"
            >
              {copied ? 'Copied' : 'Copy key'}
            </button>
            <button
              type="button"
              onClick={() => { setRevealedKey(null); setCopied(false); }}
              className="min-h-[36px] rounded-[8px] border border-border-default px-3 py-1.5 text-[13px] text-secondary hover:text-primary transition-colors"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <form onSubmit={createTeam} className="mb-6 grid grid-cols-1 gap-3 rounded-[8px] border border-border-subtle bg-surface p-5 sm:grid-cols-6">
        <label className="text-[12px] text-muted">
          Team name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Checkout squad" className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 text-[14px] text-primary" />
        </label>
        <label className="text-[12px] text-muted">
          Budget (INR)
          <input type="number" min="0" step="0.01" value={budget} onChange={(e) => setBudget(e.target.value)} className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[14px] text-primary" />
        </label>
        <label className="text-[12px] text-muted">
          Token budget
          <input type="number" min="0" placeholder="Unlimited" value={tokenBudget} onChange={(e) => setTokenBudget(e.target.value)} className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[14px] text-primary" />
        </label>
        <label className="text-[12px] text-muted">
          RPM limit
          <input type="number" min="1" value={rpm} onChange={(e) => setRpm(e.target.value)} className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[14px] text-primary" />
        </label>
        <label className="text-[12px] text-muted">
          Blocked topics
          <input value={topics} onChange={(e) => setTopics(e.target.value)} placeholder="weapons, crypto" className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 text-[14px] text-primary" />
        </label>
        <div className="flex items-end">
          <button type="submit" disabled={submitting} className="min-h-[40px] w-full rounded-[8px] bg-[var(--btn-primary-bg)] px-4 py-2 text-[13px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-60 transition-colors">
            {submitting ? 'Creating...' : 'Create team'}
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-[13px] text-muted">Loading teams...</p>
      ) : error && teams.length === 0 ? null : teams.length === 0 ? (
        <EmptyState title="No teams configured" description="Create your first team above to mint an HMAC-protected API key" />
      ) : (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-[8px] border border-border-subtle bg-surface">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-inset text-muted border-b border-border-subtle">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">Team</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Policy</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Guardrails & shadow</th>
                  <th scope="col" className="px-4 py-2.5 font-medium text-right">RPM</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">INR / Token budgets</th>
                  <th scope="col" className="px-4 py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {teams.map((t) => {
                  const isEditing = editingTeam?.team_id === t.team_id;
                  return (
                    <tr
                      key={t.team_id}
                      className={`border-b border-border-subtle transition-colors ${isEditing ? 'bg-accent-soft' : 'hover:bg-elevated'}`}
                    >
                      <td className="px-4 py-2.5 font-medium text-primary">
                        <div>{t.name}</div>
                        {t.blocked_topics?.length ? (
                          <div className="font-mono text-[11px] text-muted">blocks: {t.blocked_topics.join(', ')}</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5">
                        <select
                          aria-label={`Routing policy for ${t.name}`}
                          value={t.route_policy}
                          onChange={(e) => void patchTeam(t.team_id, { route_policy: e.target.value })}
                          className="min-h-[34px] rounded-[8px] border border-border-default bg-inset px-2 py-1 font-mono text-[12px] text-primary"
                        >
                          <option value="cheapest">cheapest</option>
                          <option value="fastest">fastest</option>
                          <option value="best_quality">best_quality</option>
                        </select>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge label={`pii:${t.pii_mode ?? 'redact'}`} tone={(t.pii_mode ?? 'redact') === 'redact' ? 'info' : 'warn'} />
                          {t.shadow_enabled ? (
                            <StatusBadge
                              label={`shadow:${t.shadow_provider ?? 'on'} ${Math.round((t.shadow_sample_rate ?? 0) * 100)}%`}
                              tone="ok"
                            />
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular text-right text-secondary">{t.rpm}</td>
                      <td className="px-4 py-2.5 min-w-[200px] space-y-2">
                        <BudgetMeter
                          used={Number(t.spent_micro_inr)}
                          limit={Number(t.budget_micro_inr)}
                          label={`${formatInrBudget(Number(t.spent_micro_inr) / 1_000_000)} / ${formatInrBudget(Number(t.budget_micro_inr) / 1_000_000)}`}
                        />
                        <BudgetMeter
                          used={Number(t.tokens_used ?? 0)}
                          limit={t.token_budget === null || t.token_budget === undefined ? null : Number(t.token_budget)}
                          label={
                            t.token_budget === null || t.token_budget === undefined
                              ? `${formatTokens(t.tokens_used ?? 0)} tok`
                              : `${formatTokens(t.tokens_used ?? 0)} / ${formatTokens(t.token_budget)} tok`
                          }
                        />
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          aria-label={`Edit settings for ${t.name}`}
                          onClick={() => (isEditing ? setEditingTeam(null) : openEditor(t))}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[8px] border border-border-subtle px-2.5 py-1 text-[12px] text-secondary hover:text-primary transition-colors"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                          <span>{isEditing ? 'Close' : 'Edit'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void loadKeys(t.team_id)}
                          className="min-h-[34px] rounded-[8px] border border-border-subtle px-2.5 py-1 text-[12px] text-muted hover:text-primary transition-colors"
                        >
                          Keys
                        </button>
                        <button
                          type="button"
                          aria-label={`Mint API key for ${t.name}`}
                          onClick={() => void mintKey(t.team_id)}
                          className="min-h-[34px] rounded-[8px] border border-border-default px-3 py-1 text-[12px] text-secondary hover:text-primary transition-colors"
                        >
                          Mint key
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <Drawer
            open={Boolean(editingTeam)}
            title={editingTeam ? `Edit ${editingTeam.name}` : 'Edit team'}
            subtitle={editingTeam ? `${editingTeam.team_id} · config v${editingTeam.config_version ?? 1}` : undefined}
            onClose={() => setEditingTeam(null)}
          >
            {editingTeam ? (
              <form onSubmit={saveTeamEdit} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="text-[12px] text-muted">
                    Budget (INR)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={editBudgetInr}
                      onChange={(e) => setEditBudgetInr(e.target.value)}
                      className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
                    />
                  </label>
                  <label className="text-[12px] text-muted">
                    Token budget (empty = unlimited, 0 = blocked)
                    <input
                      type="number"
                      min="0"
                      placeholder="Unlimited"
                      value={editTokenBudget}
                      onChange={(e) => setEditTokenBudget(e.target.value)}
                      className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
                    />
                  </label>
                  <label className="text-[12px] text-muted">
                    RPM limit
                    <input
                      type="number"
                      min="1"
                      value={editRpm}
                      onChange={(e) => setEditRpm(e.target.value)}
                      className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
                    />
                  </label>
                  <label className="text-[12px] text-muted">
                    Routing policy
                    <select
                      value={editPolicy}
                      onChange={(e) => setEditPolicy(e.target.value as 'cheapest' | 'fastest' | 'best_quality')}
                      className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
                    >
                      <option value="cheapest">cheapest</option>
                      <option value="fastest">fastest</option>
                      <option value="best_quality">best_quality</option>
                    </select>
                  </label>
                  <label className="text-[12px] text-muted">
                    PII mode
                    <select
                      value={editPiiMode}
                      onChange={(e) => setEditPiiMode(e.target.value as 'redact' | 'off')}
                      className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
                    >
                      <option value="redact">redact</option>
                      <option value="off">off</option>
                    </select>
                  </label>
                  <label className="text-[12px] text-muted">
                    Shadow provider
                    <select
                      value={editShadowProvider}
                      onChange={(e) => setEditShadowProvider(e.target.value)}
                      className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
                    >
                      <option value="">(none)</option>
                      {shadowOptions.map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="block text-[12px] text-muted">
                  Blocked topics (comma-separated)
                  <input
                    value={editTopics}
                    onChange={(e) => setEditTopics(e.target.value)}
                    placeholder="weapons, insider-trading"
                    className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 text-[13px] text-primary"
                  />
                </label>

                <label className="block text-[12px] text-muted">
                  Shadow sample rate (0–1)
                  <input
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    value={editShadowRate}
                    onChange={(e) => setEditShadowRate(e.target.value)}
                    className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 font-mono text-[13px] text-primary"
                  />
                </label>

                <label className="inline-flex items-center gap-2.5 text-[13px] text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editShadowEnabled}
                    onChange={(e) => setEditShadowEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-border-default bg-inset accent-[var(--accent)]"
                  />
                  <span>Enable fire-and-forget shadow traffic mirroring</span>
                </label>

                <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-4">
                  <button
                    type="button"
                    onClick={() => setEditingTeam(null)}
                    className="min-h-[36px] rounded-[8px] border border-border-default px-3 py-1.5 text-[13px] text-secondary hover:text-primary transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="min-h-[36px] rounded-[8px] bg-[var(--btn-primary-bg)] px-4 py-1.5 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-60 transition-colors"
                  >
                    {savingEdit ? 'Saving...' : 'Save changes'}
                  </button>
                </div>
              </form>
            ) : null}
          </Drawer>

          {selectedTeamId ? (
            <div className="rounded-[8px] border border-border-subtle bg-surface p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-[15px] font-medium text-primary">API keys · <span className="font-mono text-muted">{selectedTeamId}</span></h2>
                <button type="button" onClick={() => setSelectedTeamId(null)} className="text-[12px] text-muted hover:text-primary">Close</button>
              </div>
              {keys.length === 0 ? (
                <p className="text-[13px] text-muted">No keys issued for this team yet</p>
              ) : (
                <ul className="space-y-2">
                  {keys.map((k) => (
                    <li key={k.kid} className="flex items-center justify-between rounded-[8px] bg-inset px-3 py-2 text-[13px]">
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono text-primary">tm_live_{k.kid}_••••</span>
                        <StatusBadge label={k.is_active ? 'active' : 'revoked'} tone={k.is_active ? 'ok' : 'err'} />
                      </div>
                      {k.is_active ? (
                        <button type="button" onClick={() => void revokeKey(k.kid)} className="rounded-[8px] border border-border-default px-2.5 py-1 text-[12px] text-[var(--status-err-text)] hover:bg-[var(--status-err-soft)] transition-colors">
                          Revoke
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      )}
    </motion.div>
  );
}
