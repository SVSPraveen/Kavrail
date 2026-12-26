/**
 * Zero-Docker MCP stdio JSON-RPC 2.0 wrapping proxy.
 * Spawns child MCP server with shell:false, pins tools/list SHA-256 hashes,
 * detects A->A->A / A->B->A->B loops, and scrubs secrets/PII both directions.
 * Keeps stdout 100% pure JSON-RPC — all human logs go to stderr only.
 * Apache-2.0 · Copyright 2026 SVS Praveen
 */
import { spawn } from 'child_process';
import readline from 'readline';
import { AuditLogger } from './audit.js';
import { LoopDetector, McpPinRegistry, ReversibleVault, type McpToolDef } from './guards.js';
import type { GuardMode } from './proxy.js';

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpProxySessionOptions {
  serverId: string;
  mode?: GuardMode;
  pinsFile?: string;
  pinRegistry?: McpPinRegistry;
  loopDetector?: LoopDetector;
  vault?: ReversibleVault;
  auditLogger?: AuditLogger;
  onLog?: (line: string) => void;
}

export interface HandleResult {
  forward?: JsonRpcMessage;
  reply?: JsonRpcMessage;
}

const MAX_PENDING_IDS = 4096;

export class McpProxySession {
  private readonly mode: GuardMode;
  private readonly serverId: string;
  private readonly pinsFile?: string;
  private readonly pins: McpPinRegistry;
  private readonly loops: LoopDetector;
  private readonly vault: ReversibleVault;
  private readonly audit: AuditLogger;
  private readonly log: (line: string) => void;
  private readonly pendingMethods = new Map<string, string>();

  constructor(opts: McpProxySessionOptions) {
    this.serverId = opts.serverId;
    this.mode = opts.mode ?? 'warn';
    this.pinsFile = opts.pinsFile;
    this.pins = opts.pinRegistry ?? new McpPinRegistry();
    this.loops = opts.loopDetector ?? new LoopDetector(64, 3);
    this.vault = opts.vault ?? new ReversibleVault();
    this.audit = opts.auditLogger ?? new AuditLogger();
    this.log = opts.onLog ?? ((line: string) => process.stderr.write(`${line}\n`));

    if (this.pinsFile) {
      try {
        this.pins.loadFromFile(this.pinsFile);
      } catch (err) {
        if (this.mode === 'enforce') {
          throw new Error(`Refusing startup: failed to parse pins file "${this.pinsFile}": ${(err as Error).message}`);
        }
        this.log(`[kavrail-mcp] WARN failed to load pins file: ${(err as Error).message}`);
      }
    }
  }

  private trackPending(id: string | number, method: string): void {
    const key = `${typeof id}:${String(id)}`;
    this.pendingMethods.set(key, method);
    if (this.pendingMethods.size > MAX_PENDING_IDS) {
      const oldest = this.pendingMethods.keys().next().value;
      if (oldest !== undefined) this.pendingMethods.delete(oldest);
    }
  }

  private takePending(id: string | number): string | undefined {
    const key = `${typeof id}:${String(id)}`;
    const method = this.pendingMethods.get(key);
    this.pendingMethods.delete(key);
    return method;
  }

  handleClientMessage(msg: JsonRpcMessage): HandleResult {
    if (typeof msg.method === 'string' && (typeof msg.id === 'string' || typeof msg.id === 'number')) {
      this.trackPending(msg.id, msg.method);
    }

    if (msg.method !== 'tools/call' || !msg.params) {
      return { forward: msg };
    }

    const toolName = String(msg.params.name ?? '');
    const args = msg.params.arguments;

    const loop = this.loops.record(toolName, args);
    if (loop.tripped) {
      if (this.mode === 'enforce' && msg.id !== undefined && msg.id !== null) {
        this.takePending(msg.id);
        this.audit.log({ kind: 'loop', action: 'block', reason: `loop_${loop.pattern ?? 'tripped'}`, target: toolName, hash: loop.fingerprint });
        this.log(`[kavrail-mcp] BLOCK loop breaker (${loop.pattern}) on tool "${toolName}"`);
        return {
          reply: {
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32002,
              message: `Kavrail loop breaker tripped (${loop.pattern}) for tool "${toolName}"`,
              data: { pattern: loop.pattern, repeats: loop.repeats, fingerprint: loop.fingerprint },
            },
          },
        };
      }
      this.audit.log({ kind: 'loop', action: 'warn', reason: `loop_${loop.pattern ?? 'tripped'}`, target: toolName, hash: loop.fingerprint });
      this.log(`[kavrail-mcp] WARN loop breaker (${loop.pattern}) on tool "${toolName}" (use --mode enforce to block)`);
    }

    const scanVault = new ReversibleVault();
    const scrubbed = scanVault.scrubDeep(args);
    if (scrubbed.swappedCount > 0) {
      if (this.mode === 'enforce') {
        this.audit.log({
          kind: 'mcp',
          action: 'redact',
          reason: scrubbed.obfuscatedCount > 0 ? 'tool_args_obfuscated_secret' : 'tool_args_secret_scrubbed',
          target: toolName,
          count: scrubbed.swappedCount,
        });
        return {
          forward: {
            ...msg,
            params: { ...msg.params, arguments: scrubbed.value },
          },
        };
      }
      this.audit.log({
        kind: 'mcp',
        action: 'warn',
        reason: scrubbed.obfuscatedCount > 0 ? 'tool_args_obfuscated_secret' : 'tool_args_secret_detected',
        target: toolName,
        count: scrubbed.swappedCount,
      });
      this.log(`[kavrail-mcp] WARN ${scrubbed.swappedCount} secret/PII item(s) in outbound tool "${toolName}" arguments`);
    }

    return { forward: msg };
  }

  handleServerMessage(msg: JsonRpcMessage): JsonRpcMessage {
    const id = msg.id;
    const method = typeof id === 'string' || typeof id === 'number' ? this.takePending(id) : undefined;

    if (method === 'tools/list' && msg.result && Array.isArray(msg.result.tools)) {
      const tools = msg.result.tools as McpToolDef[];
      const pinCheck = this.pins.verifyOrPin(this.serverId, tools);
      if (pinCheck.pinned) {
        this.audit.log({ kind: 'mcp', action: 'allow', reason: 'tools_pinned', target: this.serverId, hash: pinCheck.hash });
        if (this.pinsFile) {
          try {
            this.pins.saveToFile(this.pinsFile);
          } catch (err) {
            this.log(`[kavrail-mcp] WARN failed to save pins file: ${(err as Error).message}`);
          }
        }
      } else if (!pinCheck.ok) {
        const diffList = pinCheck.diffToolNames.join(', ');
        if (this.mode === 'enforce') {
          this.audit.log({
            kind: 'mcp',
            action: 'block',
            reason: `rug_pull_${pinCheck.reason ?? 'mutated'}`,
            target: diffList || this.serverId,
            hash: pinCheck.hash,
          });
          this.log(`[kavrail-mcp] BLOCK MCP rug-pull on "${this.serverId}" (${pinCheck.reason}: ${diffList})`);
          return {
            jsonrpc: '2.0',
            id: id ?? null,
            error: {
              code: -32001,
              message: `Kavrail MCP rug-pull blocked on "${this.serverId}" (${pinCheck.reason}: ${diffList})`,
              data: { serverId: this.serverId, reason: pinCheck.reason, diffToolNames: pinCheck.diffToolNames, hash: pinCheck.hash },
            },
          };
        }
        this.audit.log({
          kind: 'mcp',
          action: 'warn',
          reason: `rug_pull_${pinCheck.reason ?? 'mutated'}`,
          target: diffList || this.serverId,
          hash: pinCheck.hash,
        });
        this.log(`[kavrail-mcp] WARN MCP tools/list mutated on "${this.serverId}" (${pinCheck.reason}: ${diffList})`);
      }
      return msg;
    }

    if (method === 'tools/call' && msg.result) {
      const scanVault = new ReversibleVault();
      const scrubbed = scanVault.scrubDeep(msg.result);
      if (scrubbed.swappedCount > 0) {
        if (this.mode === 'enforce') {
          this.audit.log({
            kind: 'mcp',
            action: 'redact',
            reason: scrubbed.obfuscatedCount > 0 ? 'tool_result_obfuscated_secret' : 'tool_result_secret_scrubbed',
            target: this.serverId,
            count: scrubbed.swappedCount,
          });
          return { ...msg, result: scrubbed.value };
        }
        this.audit.log({
          kind: 'mcp',
          action: 'warn',
          reason: scrubbed.obfuscatedCount > 0 ? 'tool_result_obfuscated_secret' : 'tool_result_secret_detected',
          target: this.serverId,
          count: scrubbed.swappedCount,
        });
        this.log(`[kavrail-mcp] WARN ${scrubbed.swappedCount} secret/PII item(s) in tool response from "${this.serverId}"`);
      }
    }

    return msg;
  }
}

export interface RunMcpProxyOptions extends McpProxySessionOptions {
  command: string;
  args: string[];
}

export function runMcpProxy(opts: RunMcpProxyOptions): Promise<number> {
  if (!opts.command || !opts.command.trim()) {
    process.stderr.write('Usage: kavrail mcp [--server-id <id>] [--mode warn|enforce] [--pins <file>] [--audit-log <file>] -- <command> [args...]\n');
    return Promise.resolve(1);
  }

  const session = new McpProxySession(opts);
  // shell: false prevents shell metacharacter injection in wrapped MCP commands.
  const child = spawn(opts.command, opts.args, {
    stdio: ['pipe', 'pipe', 'inherit'],
    shell: false,
  });

  const writeStdout = (msg: JsonRpcMessage): void => {
    process.stdout.write(JSON.stringify(msg) + '\n');
  };

  const clientRl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const childRl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });

  clientRl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      writeStdout({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const res = session.handleClientMessage(msg);
    if (res.reply) {
      writeStdout(res.reply);
    }
    if (res.forward && child.stdin.writable) {
      child.stdin.write(JSON.stringify(res.forward) + '\n');
    }
  });

  clientRl.on('close', () => {
    if (child.stdin.writable) child.stdin.end();
  });

  childRl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      process.stderr.write(`[kavrail-mcp] WARN dropped non-JSON line from child stdout\n`);
      return;
    }
    writeStdout(session.handleServerMessage(msg));
  });

  const onSignal = (sig: NodeJS.Signals): void => {
    if (!child.killed) child.kill(sig);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  return new Promise<number>((resolve) => {
    child.on('error', (err) => {
      process.stderr.write(`[kavrail-mcp] ERROR failed to spawn "${opts.command}": ${err.message}\n`);
      if (process.platform === 'win32' && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        process.stderr.write('[kavrail-mcp] HINT on Windows pass node.exe or the full executable path (shell:false is enforced for safety).\n');
      }
      clientRl.close();
      childRl.close();
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      resolve(1);
    });
    child.on('exit', (code) => {
      clientRl.close();
      childRl.close();
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      resolve(code ?? 0);
    });
  });
}
