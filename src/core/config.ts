import type { DecisionConfig } from "./types.ts";

const DEFAULTS: {
  provider: string;
  openrouter_base_url: string;
  model: string;
  max_steps: number;
  max_ms: number;
  min_confidence: number;
  max_rows: number;
  budget_usd: number;
  sensitive_threshold: number;
  allowed_domains: string[] | null;
  blocked_domains: string[];
  explore_beam: number;
  explore_max_rounds: number;
  explore_leaf_chars: number;
} = {
  provider: "openrouter",
  openrouter_base_url: "https://openrouter.ai/api/alpha",
  // ~typesafe/jev-latest tracks the newest release and can move under us; the
  // resolved id is written into every run trace so a silent bump is visible
  // after the fact. Pin a versioned model ID for repeatable runs.
  model: "~typesafe/jev-latest",
  max_steps: 20,
  max_ms: 60_000,
  min_confidence: 0.6,
  // The row count at which shortlisting kicks in. The token estimate against
  // the 32k-token budget is meant to be the real gate; this is a secondary cap on
  // how many options one Choice question should carry.
  //
  // Measured on a full Wikipedia article (2026-09-25): 401 usable rows
  // serialized to 1,142 tokens — 3.6% of the window. At 120 this cap bound
  // ~28x earlier than the token budget, cutting 281 rows that would have fit
  // comfortably and forcing the extra scoring round trip, which made that page
  // 3x slower and 7x more expensive than a single request.
  //
  // The provider caps a Choice at 255 options (MAX_CHOICES), so that — not the
  // token budget — is the real ceiling for the target question. 240 leaves a
  // little headroom under it. A page bigger than this still gets shortlisted,
  // which is correct: past a couple of hundred options probability mass spreads
  // thin enough that the min_confidence gate starts firing anyway.
  max_rows: 240,
  budget_usd: 0.5,
  sensitive_threshold: 0.5,
  allowed_domains: null,
  blocked_domains: [],
  // Page exploration (explore.ts). A page whose text fits explore_leaf_chars
  // is read in one request; a longer one is scored region by region, keeping
  // the clearly relevant regions plus the best explore_beam others each round,
  // for at most explore_max_rounds rounds. 24k characters is ~6k tokens: well
  // inside the 32k-token budget with room for the questions and the elements.
  explore_beam: 4,
  explore_max_rounds: 3,
  explore_leaf_chars: 24_000,
};

// Hard ceiling from the PRD: a caller may lower max_steps, never raise it past
// this. Runaway loops on someone's logged-in banking tab are the failure mode
// that matters, so the cap is not configurable.
export const MAX_STEPS_CEILING = 50;

// A hard provider limit, not a preference: the Decisions API rejects a Choice
// question with more than 255 options ("Too many choices. Must have at most 255
// choices.", HTTP 400). Found by exceeding it against the live API on
// 2026-09-25; it is not in the published docs. max_rows is clamped to it, so a
// user raising DECISION_MAX_ROWS gets a smaller action space rather than a 400.
export const MAX_CHOICES = 255;

function num(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function list<F>(raw: unknown, fallback: F): string[] | F {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string" && raw.trim())
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  return fallback;
}

// Older installs use the original model-specific prefix.
function setting(env: NodeJS.ProcessEnv, name: string) {
  return env["DECISION_" + name] ?? env["JEV_" + name];
}

export function configuredModel(env: NodeJS.ProcessEnv) {
  return env.DECISION_MODEL || env.JEV_MODEL;
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): DecisionConfig {
  return {
    provider: DEFAULTS.provider,
    apiKey: env.OPENROUTER_API_KEY || env.JEV_OPENROUTER_API_KEY || "",
    baseUrl: DEFAULTS.openrouter_base_url,
    model: configuredModel(env) || DEFAULTS.model,
    maxSteps: Math.min(num(setting(env, "MAX_STEPS"), DEFAULTS.max_steps), MAX_STEPS_CEILING),
    maxMs: num(setting(env, "MAX_MS"), DEFAULTS.max_ms),
    minConfidence: num(setting(env, "MIN_CONFIDENCE"), DEFAULTS.min_confidence),
    maxRows: Math.min(num(setting(env, "MAX_ROWS"), DEFAULTS.max_rows), MAX_CHOICES),
    budgetUsd: num(setting(env, "BUDGET_USD"), DEFAULTS.budget_usd),
    sensitiveThreshold: num(setting(env, "SENSITIVE_THRESHOLD"), DEFAULTS.sensitive_threshold),
    // null means "no allowlist" — every domain is permitted. An empty ARRAY is
    // a different thing and permits nothing, so don't collapse the two.
    allowedDomains: list(setting(env, "ALLOWED_DOMAINS"), DEFAULTS.allowed_domains),
    blockedDomains: list(setting(env, "BLOCKED_DOMAINS"), DEFAULTS.blocked_domains),
    tracesDir: "",
    exploreBeam: num(setting(env, "EXPLORE_BEAM"), DEFAULTS.explore_beam),
    exploreMaxRounds: num(setting(env, "EXPLORE_MAX_ROUNDS"), DEFAULTS.explore_max_rounds),
    exploreLeafChars: num(setting(env, "EXPLORE_LEAF_CHARS"), DEFAULTS.explore_leaf_chars),
  };
}
