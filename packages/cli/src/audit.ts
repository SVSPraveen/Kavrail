/**
 * Append-only local JSONL audit logger for Kavrail CLI proxy & MCP wrapper.
 * Strictly secret-free: scrubs and truncates text fields before persisting.
 * Apache-2.0 · Copyright 2026 SVS Praveen
 */
import { appendFileSync, mkdirSync } from 'fs';
import path from 'path';
import { ReversibleVault } from './guards.js';

export type AuditAction = 'allow' | 'warn' | 'block' | 'redact';

export interface AuditEntry {
  ts: string;
  kind: 'http' | 'mcp' | 'budget' | 'loop' | 'canary' | 'system';
  action: AuditAction;
  reason: string;
  target: string;
  count?: number;
  cost_micro?: string;
  hash?: string;
}

const MAX_FIELD_LEN = 200;

export class AuditLogger {
  private readonly scrubber = new ReversibleVault();
  private readonly recent: AuditEntry[] = [];
  private dirReady = false;

  constructor(
    private readonly filePath?: string,
    private readonly maxMemoryEntries = 200,
  ) {}

  private sanitize(value: string): string {
    const scrubbed = this.scrubber.scrub(value).redacted;
    return scrubbed.replace(/[\r\n]+/g, ' ').slice(0, MAX_FIELD_LEN);
  }

  log(entry: Omit<AuditEntry, 'ts'>): AuditEntry {
    const clean: AuditEntry = {
      ts: new Date().toISOString(),
      kind: entry.kind,
      action: entry.action,
      reason: this.sanitize(entry.reason),
      target: this.sanitize(entry.target),
      ...(entry.count !== undefined ? { count: entry.count } : {}),
      ...(entry.cost_micro !== undefined ? { cost_micro: entry.cost_micro } : {}),
      ...(entry.hash !== undefined ? { hash: entry.hash.replace(/[^0-9a-f]/gi, '').slice(0, 64) } : {}),
    };

    this.recent.push(clean);
    if (this.recent.length > this.maxMemoryEntries) {
      this.recent.shift();
    }

    if (this.filePath) {
      try {
        if (!this.dirReady) {
          mkdirSync(path.dirname(this.filePath), { recursive: true });
          this.dirReady = true;
        }
        appendFileSync(this.filePath, JSON.stringify(clean) + '\n', {
          encoding: 'utf8',
          mode: 0o600,
        });
      } catch {
        // Never crash the proxy or pollute MCP stdout on audit write error.
      }
    }

    return clean;
  }

  getRecent(limit = 50): AuditEntry[] {
    return this.recent.slice(-Math.max(0, limit));
  }
}
