/**
 * Background Eval Runner (M6): compares prompt v1 vs v2 across >= 2 models
 * by calling the Kavrail/Tomato gateway itself with cache bypass enabled.
 */

export interface EvalCaseInput {
  id: string;
  variables: Record<string, string>;
  expected_substring?: string;
  expected_json_keys?: string[];
}

export interface EvalMatrixCell {
  version: number;
  model: string;
  total_cases: number;
  passed_cases: number;
  accuracy: number;
  avg_latency_ms: number;
  total_cost_micro_inr: number;
}

export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_m, k: string) =>
    Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : `{{${k}}}`,
  );
}

export function scoreEvalOutput(output: string, c: EvalCaseInput): boolean {
  if (c.expected_substring && !output.toLowerCase().includes(c.expected_substring.toLowerCase())) {
    return false;
  }
  if (c.expected_json_keys?.length) {
    try {
      const stripped = output.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1').trim();
      const parsed = JSON.parse(stripped) as Record<string, unknown>;
      for (const k of c.expected_json_keys) {
        if (!(k in parsed)) return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export async function runEvalComparison(args: {
  gatewayUrl: string;
  apiKey: string;
  versions: Array<{ version: number; template: string }>;
  models: string[];
  cases: EvalCaseInput[];
  fetchImpl?: typeof fetch;
}): Promise<{ cells: EvalMatrixCell[] }> {
  const f = args.fetchImpl ?? fetch;
  const cells: EvalMatrixCell[] = [];

  for (const v of args.versions) {
    for (const model of args.models) {
      let passed = 0;
      let latencySum = 0;
      let costSum = 0;

      for (const c of args.cases) {
        const rendered = renderTemplate(v.template, c.variables);
        const t0 = performance.now();
        try {
          const res = await f(`${args.gatewayUrl.replace(/\/$/, '')}/v1/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${args.apiKey}`,
              'X-Kavrail-Cache': 'bypass',
              'X-Tomato-Cache': 'bypass',
            },
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: rendered }],
              temperature: 0,
            }),
            signal: AbortSignal.timeout(15_000),
          });
          latencySum += performance.now() - t0;
          if (!res.ok) continue;
          const json = (await res.json()) as {
            choices?: Array<{ message?: { content?: string | null } }>;
            usage?: { cost_micro_inr?: number };
          };
          const content = String(json.choices?.[0]?.message?.content ?? '');
          if (scoreEvalOutput(content, c)) passed += 1;
          const hdrCost = Number(res.headers?.get?.('x-kavrail-cost-micro-inr') ?? NaN);
          costSum += Number.isFinite(hdrCost) ? hdrCost : Number(json.usage?.cost_micro_inr ?? 0);
        } catch {
          latencySum += performance.now() - t0;
          continue;
        }
      }

      const n = args.cases.length;
      cells.push({
        version: v.version,
        model,
        total_cases: n,
        passed_cases: passed,
        accuracy: n === 0 ? 0 : Number((passed / n).toFixed(4)),
        avg_latency_ms: n === 0 ? 0 : Number((latencySum / n).toFixed(2)),
        total_cost_micro_inr: costSum,
      });
    }
  }
  return { cells };
}
