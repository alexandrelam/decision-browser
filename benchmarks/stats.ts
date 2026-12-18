import type { TraceUsage } from "../src/core/trace.ts";
export interface Trial {
  round: number;
  pass: boolean;
  false_success: boolean;
  status: string;
  elapsed_ms: number;
  url_ok: boolean;
  proof_ok: boolean;
  answer_ok: boolean;
  actions: number;
  usage: TraceUsage;
}
export function summarize(rows: Trial[]) {
  const n = rows.length;
  if (!n) throw Error("No benchmark trials");
  const passed = rows.filter((t) => t.pass).length;
  const elapsed = rows.map((t) => t.elapsed_ms).sort((a, b) => a - b);
  const sum = (key: string) => rows.reduce((s, t) => s + Number(t.usage[key] ?? 0), 0);
  const cost = sum("cost_usd");
  return {
    runs: n,
    verified_passes: passed,
    autonomous_rate: passed / n,
    false_successes: rows.filter((t) => t.false_success).length,
    handoffs: rows.filter((t) => t.status !== "done").length,
    median_ms: (elapsed[Math.floor((n - 1) / 2)] + elapsed[Math.floor(n / 2)]) / 2,
    p95_ms: elapsed[Math.ceil(0.95 * n) - 1],
    total_cost_usd: Number(cost.toFixed(6)),
    cost_per_verified_success: passed ? Number((cost / passed).toFixed(7)) : null,
    actions: rows.reduce((s, t) => s + t.actions, 0),
    requests: sum("requests"),
    cli_invocations: sum("cli_invocations"),
    recoveries: sum("recovery_count"),
    recovered_runs: rows.filter((t) => t.pass && Number(t.usage.recovery_count) > 0).length,
    input_tokens: sum("input_tokens"),
    models: [...new Set(rows.map((t) => t.usage.resolved_model))],
  };
}
