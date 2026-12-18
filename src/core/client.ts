import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { extractionTypes, isExtraction } from "./types.ts";
import type {
  Answer,
  Answers,
  ClientTotals,
  Decide,
  DecisionClient,
  DecisionConfig,
  DecisionQuestions,
  DecisionUsage,
} from "./types.ts";

const probability = z.number().min(0).max(1);
const extraction = z
  .object({
    type: z.enum(extractionTypes),
    value: z.union([z.string(), z.number().finite(), z.array(z.string())]).nullable(),
    confidence: probability.optional(),
    p_null: probability.optional(),
    confidences: z.array(probability).optional(),
  })
  .refine(({ type, value, confidences }) => {
    if (value === null) return true;
    switch (type) {
      case "extract_text":
        return typeof value === "string";
      case "extract_number":
        return typeof value === "number";
      case "multi_extract_text":
        return Array.isArray(value) && (!confidences || confidences.length === value.length);
      case "extract_date":
        return z.string().date().safeParse(value).success;
    }
  });

export class DecisionError extends Error {
  status: number | null;
  retryable: boolean;

  constructor(
    message: string,
    { status = null, retryable = false }: { status?: number | null; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = "DecisionError";
    this.status = status;
    this.retryable = retryable;
  }
}

export class BudgetExceeded extends DecisionError {
  spent: number;
  budget: number;

  constructor(spent: number, budget: number) {
    super(`Decision budget exhausted: spent $${spent.toFixed(4)} of $${budget.toFixed(4)}.`);
    this.name = "BudgetExceeded";
    this.spent = spent;
    this.budget = budget;
  }
}

const RETRY_STATUSES = new Set([408, 409, 429, 500, 502, 503, 504]);

// Page content reaches OpenRouter and TypeSafe. Say so once per process, on
// stderr where it lands in the MCP client's server log rather than in a tool
// result the model would have to reason about.
let warnedPrivacy = false;
export function resetPrivacyWarning(): void {
  warnedPrivacy = false;
}
function warnPrivacyOnce(cfg: Pick<DecisionConfig, "provider">): void {
  if (warnedPrivacy) return;
  warnedPrivacy = true;
  process.stderr.write(
    `[decision-browser] Page content (URL, title, element labels, text excerpt) is being sent to ` +
      `${cfg.provider} for each decision. Restrict this with DECISION_ALLOWED_DOMAINS / ` +
      `DECISION_BLOCKED_DOMAINS.\n`,
  );
}

function maxProb(probabilities: unknown): number | null {
  if (!probabilities || typeof probabilities !== "object") return null;
  const vals = Object.values(probabilities).filter((v): v is number => typeof v === "number");
  return vals.length ? Math.max(...vals) : null;
}

/**
 * Put a single comparable `confidence` on every answer type.
 *
 * The API returns `confidence` (how peaked the distribution is) for choice and
 * score, but not for noul, where the probability itself carries the certainty:
 * 0.98 and 0.02 are both confident, 0.5 means "can't tell". Mapping noul onto
 * the same 0..1 scale with |p-0.5|*2 lets one min_confidence threshold govern
 * every gate in the loop.
 */
export function normalizeAnswer(value: unknown): Answer | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as RawAnswer;
  const out: Answer = { type: typeof raw.type === "string" ? raw.type : "", raw };
  if (raw.type === "noul" || typeof raw.noul === "number") {
    out.type = "noul";
    out.noul = Number(raw.noul);
    out.confidence = Math.abs(out.noul - 0.5) * 2;
    return out;
  }
  if (raw.type === "choice" || typeof raw.choice === "string") {
    out.type = "choice";
    out.choice = String(raw.choice);
    out.probabilities = raw.probabilities || {};
    out.confidence = typeof raw.confidence === "number" ? raw.confidence : (maxProb(raw.probabilities) ?? 0);
    return out;
  }
  if (raw.type === "score" || typeof raw.score === "number") {
    out.type = "score";
    out.score = Number(raw.score);
    out.legend = raw.legend || {};
    out.probabilities = raw.probabilities || {};
    out.confidence = typeof raw.confidence === "number" ? raw.confidence : (maxProb(raw.probabilities) ?? 0);
    return out;
  }
  return out;
}

/** An answer as the provider sends it, before normalizeAnswer. */
interface RawAnswer {
  type?: unknown;
  noul?: unknown;
  choice?: unknown;
  score?: unknown;
  confidence?: unknown;
  probabilities?: Record<string, number>;
  legend?: Record<string, string>;
}

/** A Decisions response: answers keyed by question, wrapped or bare. */
export interface DecisionsResponse {
  answers?: Record<string, unknown>;
  usage?: Record<string, unknown>;
  model?: string;
  [key: string]: unknown;
}

/**
 * A budget-scoped decision client. One per navigate run, so `spentUsd` is the
 * run's spend and the cap in cfg.budgetUsd bounds a single tool call rather
 * than the lifetime of the server.
 */
/** The part of fetch() the client uses, so a test can stand in for it. */
export type FetchLike = (
  url: string,
  init: { method: string; signal: AbortSignal | null; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export type DecisionRequest = { model: string; state: unknown; questions: DecisionQuestions };
export type Adapter = (
  request: DecisionRequest,
  options: { signal?: AbortSignal | undefined },
) => Promise<DecisionsResponse>;

export type ClientConfig = Pick<
  DecisionConfig,
  "provider" | "apiKey" | "baseUrl" | "model" | "extractionModel" | "budgetUsd"
>;

export function createClient(
  cfg: ClientConfig,
  { fetchImpl = globalThis.fetch, adapter, quiet }: { fetchImpl?: FetchLike; adapter?: Adapter; quiet?: boolean } = {},
): DecisionClient {
  let resolvedExtraction: string | undefined;
  const state = { spentUsd: 0, requests: 0, inputTokens: 0, resolvedModel: null as string | null };

  async function post(body: DecisionRequest, signal: AbortSignal | undefined): Promise<DecisionsResponse | null> {
    signal?.throwIfAborted();
    state.requests++;
    if (adapter) return adapter(body, { signal });
    const url = `${cfg.baseUrl.replace(/\/+$/, "")}/decisions`;
    const res = await fetchImpl(url, {
      method: "POST",
      signal: signal ?? null,
      headers: {
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
        "Content-Type": "application/json",
        "X-Title": "decision-browser",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new DecisionError(`Decision provider returned ${res.status}: ${text.slice(0, 400)}`, {
        status: res.status,
        retryable: RETRY_STATUSES.has(res.status),
      });
    }
    return (await res.json()) as DecisionsResponse | null;
  }

  /**
   * Ask the model one set of typed questions about one state.
   *
   * @param {string|object|Array} state  What the model reasons over.
   * @param {Record<string, {type, instructions, criteria}>} questions
   * @returns {{answers, usage, model, ms, raw}}
   */
  const decide: Decide = async (stateArg: unknown, questions: DecisionQuestions, { signal } = {}) => {
    if (!quiet) warnPrivacyOnce(cfg);
    if (cfg.budgetUsd > 0 && state.spentUsd >= cfg.budgetUsd) {
      throw new BudgetExceeded(state.spentUsd, cfg.budgetUsd);
    }

    const extracting = Object.values(questions).some(isExtraction);
    if (extracting && !Object.values(questions).every(isExtraction))
      throw new DecisionError("Send extraction questions separately from judgments");
    const model = extracting ? (cfg.extractionModel ?? cfg.model) : cfg.model;
    const body = { model, state: stateArg, questions };
    const started = Date.now();

    let json: DecisionsResponse | null;
    try {
      json = await post(body, signal);
    } catch (err) {
      // One retry, jittered. A 4xx that isn't rate limiting is a request we
      // built wrong — retrying it just spends the budget twice.
      if (!(err instanceof DecisionError) || !err.retryable) throw err;
      await sleep(400 + Math.random() * 400, undefined, { signal });
      json = await post(body, signal);
    }

    const ms = Date.now() - started;
    const usage = json?.usage || {};
    const cost =
      typeof usage["cost"] === "number" && Number.isFinite(usage["cost"]) && usage["cost"] >= 0 ? usage["cost"] : 0;
    state.spentUsd += cost;
    state.inputTokens += Number(usage["input_tokens"] ?? usage["prompt_tokens"] ?? 0) || 0;
    const resolved = json?.model || model;
    if (extracting) resolvedExtraction = resolved;
    else state.resolvedModel = resolved;

    const answers: Answers = {};
    // Tolerate both {answers:{...}} and a bare answers object at the top level:
    // Custom adapters can return either shape.
    const wrapped = Boolean(json && typeof json.answers === "object" && json.answers);
    const rawAnswers = wrapped ? json?.answers : json;
    if (!extracting) {
      for (const [key, val] of Object.entries(rawAnswers || {})) {
        // Only the bare shape mixes answers with the response's own fields. In
        // the wrapped shape every key is a question, and skipping these there
        // silently dropped a page question the caller had keyed "model".
        if (!wrapped && (key === "usage" || key === "model" || key === "id")) continue;

        const norm = normalizeAnswer(val);
        if (!norm) continue;
        const probabilities = [norm.noul, norm.confidence, ...Object.values(norm.probabilities ?? {})];
        if (probabilities.some((p) => p !== undefined && (!Number.isFinite(p) || p < 0 || p > 1)))
          throw new DecisionError("Invalid decision probability for " + key);
        answers[key] = norm;
      }
    } else {
      for (const [key, q] of Object.entries(questions)) {
        const parsed = extraction.safeParse(rawAnswers?.[key]);
        if (!parsed.success || parsed.data.type !== q.type) {
          answers[key] = { type: q.type, error: "Missing or invalid extraction for " + key };
          continue;
        }
        const { type, value, confidence, confidences, p_null } = parsed.data;
        answers[key] = {
          type,
          value,
          ...(confidence !== undefined ? { confidence } : {}),
          ...(confidences ? { confidences } : {}),
          ...(p_null !== undefined ? { p_null } : {}),
        };
      }
    }
    // Never interpret absent safety answers from a new provider as permission.
    for (const prefix of ["", "next_"]) {
      if (extracting || !questions[prefix + "sensitive"] || !answers[prefix + "operation"]) continue;
      const risk = answers[prefix + "sensitive"]?.noul;
      if (risk === undefined || !Number.isFinite(risk) || risk < 0 || risk > 1)
        throw new DecisionError("Missing or invalid sensitivity probability");
    }

    const fullUsage: DecisionUsage = { ...usage, cost };
    return { answers, usage: fullUsage, model: resolved, ms, raw: json };
  };

  return {
    decide,
    get totals(): ClientTotals {
      return {
        requests: state.requests,
        input_tokens: state.inputTokens,
        cost_usd: Number(state.spentUsd.toFixed(6)),
        budget_usd: cfg.budgetUsd,
        resolved_model: state.resolvedModel,
        ...(resolvedExtraction ? { extraction_model: resolvedExtraction } : {}),
      };
    },
  };
}
