import { NONE } from "../prompts/navigation.ts";
import { termsFrom } from "./relevance.ts";
import {
  OPERATIONS,
  isCompatible,
  looksSensitive,
  DEMOTIONS,
  targetHead,
  isOperation,
  rowLabel,
  type Operation,
} from "./actions.ts";
import type { Answers, DecisionConfig, Row, RowOption } from "./types.ts";
import type { Verdict } from "./navigator.ts";
// How sure the model must be to type a value into a field whose name shares no word
// with the value's label. An optional leg asked to type into a comment box, on
// a page without one, typed into an unrelated field at 0.65, which passed the
// ordinary gate.
const MISMATCH_CONFIDENCE = 0.85;

/**
 * Does the field look like the one the value's label names? True when a word
 * of the label appears in the field's name or section, or when there is
 * nothing to compare (a short key like "q", an unnamed field).
 */
export function valueFitsField(key: string, row: Row | null | undefined): boolean {
  const label = `${row?.name ?? ""} ${row?.section ?? ""}`;
  // Whole words, not substrings: "add" from "Add a comment" is not in
  // "Shipping address". Hyphens are also read joined, so "E-mail" is "email".
  const words = termsFrom(label, label.replace(/[-_.]/g, ""));
  const terms = [...termsFrom(key, key.replace(/[-_.]/g, ""))];
  if (!terms.length || !words.size) return true;
  // Or a shared five-letter stem, so "settings" meets "setting".
  const stem = (w: string) => (w.length >= 5 ? w.slice(0, 5) : w);
  const stems = new Set([...words].map(stem));
  return terms.some((t) => words.has(t) || (t.length >= 5 && stems.has(stem(t))));
}

// An option that only asks to be replaced: "Select…", "-- choose --", "".
export const PLACEHOLDER = /^(|select\b.*|choose\b.*|pick\b.*|--.*|none|n\/a)$/i;

/**
 * The option fill_defaults picks for a native select given no value: the
 * first one that is a real choice and is not already chosen. Undefined when
 * there is none, in which case the step still asks the caller for a value.
 */
export function defaultOption(row: Row | null | undefined): RowOption | undefined {
  return (row?.options ?? []).find(
    (o) => !o.selected && (o.value ?? "").trim() !== "" && !PLACEHOLDER.test((o.label ?? "").trim()),
  );
}

/**
 * Apply every deterministic check to the model's answers.
 *
 * Never skipped, and deliberately ordered so the cheapest structural failures
 * (unknown operation, unknown ref) are caught before the judgement calls.
 */
export function validate(
  answers: Answers,
  idMap: Map<string, Row>,
  cfg: Pick<DecisionConfig, "minConfidence" | "sensitiveThreshold">,
  {
    allowSensitive,
    values,
    fillDefaults = false,
  }: { allowSensitive?: boolean | undefined; values?: Record<string, string> | undefined; fillDefaults?: boolean },
): Verdict {
  const opAns = answers["operation"];
  if (!opAns?.choice || !isOperation(opAns.choice)) {
    return { ok: false, status: "needs_help", reason: `The model returned an unknown operation: ${opAns?.choice}` };
  }
  let operation: Operation = opAns.choice;
  let spec = OPERATIONS[operation];
  let demotedFrom: Operation | null = null;

  if (operation === "BLOCKED") {
    return {
      ok: false,
      status: "blocked",
      operation,
      reason: "The model reports no offered operation can advance the goal from this page.",
    };
  }

  let row: Row | null = null;
  let confidence = opAns.confidence ?? 0;

  // Unsure whether the page is finished or still coming in: wait and look
  // again. Waiting touches nothing, so doubt about it is no reason to hand
  // back. The first real run stopped after 5 s of a 240 s budget, with WAIT
  // at 0.62 against DONE at 0.38, while a report was still being built.
  if ((operation === "WAIT" || operation === "DONE") && confidence < cfg.minConfidence) {
    return {
      ok: true,
      operation: "WAIT",
      row: null,
      value: undefined,
      confidence,
      sensitive: false,
      demotedFrom: operation === "DONE" ? "DONE" : null,
    };
  }

  if (spec.needsTarget) {
    const head = targetHead(operation);
    const targetAns = head ? answers[head] : undefined;
    row = (targetAns?.choice ? idMap.get(targetAns.choice) : null) ?? null;
    if (!targetAns || !row) {
      return {
        ok: false,
        status: "needs_help",
        operation,
        reason: `The model chose target "${targetAns?.choice}", which is not in this observation.`,
      };
    }
    // Still checked: a head is shared by operations with different rules
    // (TYPE_AND_SUBMIT refuses a combobox that TYPE_TEXT accepts).
    if (!isCompatible(operation, row)) {
      const lesser = DEMOTIONS[operation];
      if (!lesser || !isCompatible(lesser, row)) {
        return {
          ok: false,
          status: "needs_help",
          operation,
          reason: `Operation ${operation} is not valid on ${rowLabel(row)}.`,
        };
      }
      // Both operations say "act on this field through this head"; they differ
      // only in the part the element refuses. So the mass the model split between
      // them is all confidence in the part that survives.
      confidence = (opAns.probabilities?.[operation] ?? opAns.confidence ?? 0) + (opAns.probabilities?.[lesser] ?? 0);
      demotedFrom = operation;
      operation = lesser;
      spec = OPERATIONS[operation];
    }
    // Every option in the head is legal for its operation, so the chosen
    // option's probability already is the confidence in the target given the
    // operation. Nothing is left to renormalize.
    const targetConfidence =
      (targetAns.choice !== undefined ? targetAns.probabilities?.[targetAns.choice] : undefined) ??
      targetAns.confidence ??
      0;

    // The step is only as certain as its least certain half: a confident
    // operation aimed at a coin-flip target is not a confident action.
    confidence = Math.min(confidence, targetConfidence);
    if (
      operation === "CLICK" &&
      row.name &&
      Object.entries(targetAns.probabilities ?? {}).some(([id, p]) => {
        const other = idMap.get(id);
        return other && other !== row && other.name === row!.name && p >= 0.25 && targetConfidence - p < 0.3;
      })
    )
      return {
        ok: false,
        status: "needs_help",
        operation,
        row,
        confidence,
        reason: "Ambiguous click on " + row.name + ". Specify the role and location of the intended control.",
      };
  }

  if (!Number.isFinite(confidence) || confidence < cfg.minConfidence) {
    return {
      ok: false,
      status: "needs_help",
      operation,
      row,
      confidence,
      reason: `Confidence ${confidence.toFixed(2)} is below the ${cfg.minConfidence} threshold for ${operation}${row ? ` on ${rowLabel(row)}` : ""}.`,
    };
  }

  const sensitiveByModel = (answers["sensitive"]?.noul ?? 0) > cfg.sensitiveThreshold;
  const sensitiveByLabel = looksSensitive(row);
  if ((sensitiveByModel || sensitiveByLabel) && !allowSensitive) {
    return {
      ok: false,
      status: "needs_help",
      operation,
      row,
      confidence,
      sensitive: true,
      reason: `Refusing a possibly irreversible action: ${operation} on ${rowLabel(row)} (model p=${(answers["sensitive"]?.noul ?? 0).toFixed(2)}${sensitiveByLabel ? ", label matched a sensitive keyword" : ""}). Re-run with allow_sensitive: true, or do this step yourself.`,
    };
  }

  let value: string | undefined;
  if (spec.needsValue) {
    const key = answers["value_key"]?.choice;
    const provided =
      key !== undefined && key !== NONE && values && Object.hasOwn(values, key) ? values[key] : undefined;
    const fits = provided !== undefined;
    // Choice fields only. A select's options are the page's own values, so
    // picking one invents nothing; a text field would need the model to write text,
    // which it never does.
    const fallback = !fits && fillDefaults && operation === "SELECT" ? defaultOption(row) : undefined;
    if (fallback) {
      return {
        ok: true,
        operation,
        row,
        value: fallback.value,
        confidence,
        sensitive: sensitiveByModel || sensitiveByLabel,
        demotedFrom,
        defaulted: true,
      };
    }
    if (!fits) {
      return {
        ok: false,
        status: "needs_value",
        operation,
        row,
        confidence,
        reason: `${operation} needs a value for ${rowLabel(row)} (role ${row?.role || "unknown"}${row?.type ? `, type ${row.type}` : ""}), and none of the provided values fits. Supply one in \`values\` and call again.`,
      };
    }
    if (key !== undefined && !valueFitsField(key, row) && confidence < MISMATCH_CONFIDENCE) {
      return {
        ok: false,
        status: "needs_help",
        operation,
        row,
        confidence,
        reason: `The value for "${key}" does not look like it belongs in ${rowLabel(row)}, and The model was only ${confidence.toFixed(2)} sure (${MISMATCH_CONFIDENCE} needed when the names do not match). The field "${key}" may not be on this page.`,
      };
    }
    value = provided;
  }

  return { ok: true, operation, row, value, confidence, sensitive: sensitiveByModel || sensitiveByLabel, demotedFrom };
}
