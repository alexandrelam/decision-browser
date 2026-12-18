// Convert the caller's page questions to the provider's question format.
//
import { extractionTypes } from "./types.ts";
import type { Answer, PageQuestion, CompactAnswer, DecisionQuestions, Decide } from "./types.ts";

const RESERVED_KEYS = new Set(["__proto__", "model", "usage", "id"]);

/** The caller's question spec, as the Decisions API wants it. */
export function buildQuestions(questions: readonly PageQuestion[]): DecisionQuestions {
  const out: DecisionQuestions = {};
  for (const q of questions) {
    if (q.type === "count") continue;
    const instructions = q.question!;
    if (q.type === "yes_no") {
      out[q.key] = {
        type: "noul",
        instructions,
        criteria: { true: q.yes || "Yes", false: q.no || "No" },
      };
    } else if (q.type === "choice") {
      out[q.key] = { type: "choice", instructions, criteria: q.options ?? {} };
    } else if (q.type === "score") {
      out[q.key] = { type: "score", instructions, criteria: q.scale ?? [] };
    } else {
      out[q.key] = { type: q.type, instructions };
    }
  }
  return out;
}

/** Why the question list cannot be sent, or null. Checked before any browsing. */
export function questionsError(questions: unknown): string | null {
  if (!Array.isArray(questions) || questions.length === 0) return "At least one question is required.";
  const keys = new Set<string>();
  // Checked field by field below: this list comes straight off the wire.
  for (const q of questions as Partial<PageQuestion>[]) {
    if (!q.key || !/^[A-Za-z_][\w-]{0,40}$/.test(q.key)) return `Question key "${q.key}" must be a short identifier.`;
    if (keys.has(q.key)) return `Question key "${q.key}" is used twice.`;
    // The client reads a bare response's own fields under these names.
    if (RESERVED_KEYS.has(q.key)) return `Question key "${q.key}" is reserved; use another name.`;
    // Evidence rides along as a companion question under this suffix.
    if (q.key.endsWith("__evidence"))
      return `Question key "${q.key}" ends in "__evidence", which is reserved; use another name.`;
    keys.add(q.key);
    if (q.type === "count") {
      if (!q.role || !/^[a-z][a-z0-9-]*$/.test(q.role)) return "Count requires a role.";
      continue;
    }
    if (!q.question) return `Question "${q.key}" has no text.`;
    if (q.type === "choice" && (!q.options || Object.keys(q.options).length < 2)) {
      return `Choice question "${q.key}" needs at least two options.`;
    }
    if (q.type === "score" && (!Array.isArray(q.scale) || q.scale.length < 2)) {
      return `Score question "${q.key}" needs a scale of at least two labels.`;
    }
    if (!["yes_no", "choice", "score", ...extractionTypes].includes(q.type ?? ""))
      return `Question "${q.key}" has unknown type ${q.type}.`;
  }
  return null;
}

/**
 * One answer, compacted for the caller to read in a table.
 *
 * The full distributions stay out: across 30 items they are most of the
 * payload and almost all zeros. What is kept is what a decision needs — the
 * answer, how sure, and the runner-up when it was close.
 */
export function compactAnswer(a: Answer | null | undefined): CompactAnswer | null {
  if (!a) return null;
  if (a.error) return { error: a.error };
  if (a.value !== undefined) {
    const { value, confidence, confidences, p_null } = a;
    return {
      value,
      ...(value === null && p_null !== undefined && p_null < 0.5
        ? { warning: "No value returned despite low estimated absence probability (p_null=" + p_null + ")." }
        : value === null && p_null !== undefined && p_null <= 0.7
          ? { warning: "Uncertain absence. Verify against the page." }
          : {}),
      ...(confidence !== undefined ? { confidence } : {}),
      ...(confidences ? { confidences } : {}),
      ...(p_null !== undefined ? { p_null } : {}),
    };
  }
  const r3 = (x: unknown) => Number(Number(x).toFixed(3));
  if (a.type === "noul") return { yes: r3(a.noul) };
  if (a.type === "choice") {
    const ranked = Object.entries(a.probabilities || {}).sort((x, y) => y[1] - x[1]);
    const out: CompactAnswer = {
      choice: a.choice,
      p: r3((a.choice !== undefined ? a.probabilities?.[a.choice] : undefined) ?? a.confidence ?? 0),
    };
    const second = ranked[1];
    if (second && second[1] >= 0.15) out.runner_up = { choice: second[0], p: r3(second[1]) };
    return out;
  }
  if (a.type === "score") {
    const label = a.legend?.[Math.round(a.score ?? 0)];
    return { score: r3(a.score), ...(label ? { label } : {}), confidence: r3(a.confidence ?? 0) };
  }
  return null;
}

// One extra request per page, only for contradictions. Never take the first
// number from a sentence or let a retry discard another field's valid answer.
export async function recoverNumbers(
  decide: Decide,
  source: string,
  fields: PageQuestion[],
  answers: Record<string, CompactAnswer | null>,
) {
  const missing = fields.filter(
    (q) => q.type === "extract_number" && answers[q.key]?.value === null && (answers[q.key]?.p_null ?? 1) < 0.5,
  );
  if (!missing.length) return;
  const qs = buildQuestions(
    missing.map((q) => ({
      ...q,
      type: "extract_text",
      question:
        q.question +
        " Copy the exact single numeric value with any displayed unit from the page. Return null if ambiguous. Do not calculate.",
    })),
  );
  try {
    const retry = await decide(source, qs);
    for (const { key } of missing) {
      const a = retry.answers[key];
      if (a?.type !== "extract_text" || typeof a.value !== "string" || (a.p_null ?? 0) >= 0.5 || a.error) continue;
      const evidence = a.value.trim();
      const match = /^([+-]?(?:0|[1-9]\d*)(?:\.\d+)?)(?:\s+[\p{L}]{1,24})?$/u.exec(evidence);
      if (!match) continue;
      const value = Number(match[1]);
      if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) continue;
      const start = source.indexOf(evidence);
      if (
        start < 0 ||
        /(?:[\p{L}\d.,+−–/-]|\d\s*(?:to|[–/-])\s*)$/iu.test(source.slice(0, start)) ||
        /^(?:[\p{L}\d%–/-]|[.,]\d|\s*(?:to|[–/-])\s*\d)/iu.test(source.slice(start + evidence.length))
      )
        continue;
      answers[key] = { value, evidence, fallback: "extract_text" };
    }
  } catch {
    for (const { key } of missing) {
      const original = answers[key];
      if (original) original.warning += " Text fallback unavailable.";
    }
  }
}
