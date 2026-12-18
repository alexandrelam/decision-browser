import { OPERATIONS, availableOperations, isCompatible, TARGET_HEADS } from "../core/actions.ts";
import { renderRow } from "../core/shortlist.ts";
import { MAX_CHOICES } from "../core/config.ts";
import type { StepRequest, Subgoal } from "../core/navigator.ts";
import type { Answers, DecisionQuestions, Observation, Row, ScrollState } from "../core/types.ts";
export const NONE = "NONE";
const DEFAULTS_NOTE =
  "Any valid option is acceptable for a choice field (select, combobox, radio, checkbox) that has no provided value. Free text still needs a provided value.";

/**
 * Build the decision request for one step: the state it reasons over and the four
 * questions, which are answered in parallel inside a single round trip.
 *
 * Rows are addressed as e1..eN, not as ref_N. The mapping back to refs stays in
 * this process, so a ref the model was not offered cannot come back out of it.
 */
export function buildRequest(
  obs: Pick<Observation, "url" | "title" | "excerpt"> & Partial<Observation>,
  rows: Row[],
  {
    goal,
    successCriteria,
    values,
    fillDefaults = false,
    history = [],
  }: {
    goal: string | undefined;
    successCriteria: string | undefined;
    values?: Record<string, string> | undefined;
    fillDefaults?: boolean;
    history?: unknown[];
  },
  next: Subgoal | null = null,
): StepRequest {
  const idMap = new Map<string, Row>();
  // Last line of defence against the provider's 255-option ceiling. The config
  // clamp normally keeps us well under it; this makes a malformed request
  // impossible to construct even from a caller that built its own cfg.
  const capped = rows.slice(0, MAX_CHOICES);
  const elements = capped.map((row, i) => {
    const id = `e${i + 1}`;
    idMap.set(id, row);
    return renderRow(row, id);
  });

  const valueKeys = Object.keys(values || {});

  // `elements` looks like a duplicate of the target question's criteria and is
  // not. Removing it to halve the payload was tried and reverted on 2026-09-25:
  // the criteria only describe the options for the TARGET question, so the
  // state listing is the only page context the OPERATION question ever sees.
  // Without it the model picked TYPE_TEXT three times in a row on a field it had
  // already filled, and a task that had been finishing in four steps escalated.
  const state: Record<string, unknown> = {
    goal,
    success_criteria: successCriteria,
    url: obs.url,
    title: obs.title,
    page_excerpt: obs.excerpt,
    elements,
    values: valueKeys,
    ...(valueKeys.length
      ? {
          value_hints: valueKeys.map((key) => {
            const value = values![key];
            return {
              key,
              characters: value.length,
              multiline: /[\r\n]/.test(value),
              matching_fields: [...idMap]
                .filter(([, r]) => r.name === key && /^(textbox|searchbox|textarea)$/.test(r.role))
                .map(([ref, r]) => ({
                  ref,
                  already_filled: r.valueKnown ? r.value === value : undefined,
                })),
            };
          }),
        }
      : {}),
  };
  // What this leg already did. Without it every decision is made from scratch,
  // and on the audited admin page the model clicked "New product" three times in a
  // row because each look at the open form still read as "not open yet".
  if (history.length) state.history = history;
  if (fillDefaults) state.defaults = DEFAULTS_NOTE;

  const questions = goalQuestions(idMap, obs.scroll, { successCriteria, values }, "", "");

  // Speculative questions for the NEXT subgoal, answered on this same page.
  //
  // A third of all decisions in the audited Wikipedia chain did nothing but
  // notice that a leg had finished; the next leg then observed the same page
  // and asked again. Questions in one request are evaluated in parallel, so
  // asking the next leg's questions here costs tokens, not time — and when
  // `satisfied` passes, the next leg's first action is already decided.
  // When it does not pass, the next_* answers are simply ignored.
  if (next) {
    const preamble =
      `Assume the current goal is already complete. The NEXT goal is: ${next.goal}. ` +
      `Its success criteria: ${next.successCriteria}. ` +
      (next.fillDefaults ? `${DEFAULTS_NOTE} ` : "") +
      `Answer for that NEXT goal. `;
    Object.assign(questions, goalQuestions(idMap, obs.scroll, next, "next_", preamble));
  }

  return { state, questions, idMap };
}

/**
 * The questions that decide one step toward one goal, keyed with `prefix`.
 * The current goal is carried by `state`; a prefixed goal carries its own
 * description in `preamble`, because state can only describe one.
 */
function goalQuestions(
  idMap: Map<string, Row>,
  scroll: ScrollState | null | undefined,
  { successCriteria, values }: { successCriteria: string | undefined; values?: Record<string, string> | undefined },
  prefix: string,
  preamble: string,
): DecisionQuestions {
  const ops = availableOperations([...idMap.values()], scroll);
  const valueKeys = Object.keys(values || {});

  const operationCriteria: Record<string, string> = {};
  for (const op of ops) operationCriteria[op] = OPERATIONS[op].description;

  const questions: DecisionQuestions = {
    [`${prefix}operation`]: {
      type: "choice",
      instructions: `${preamble}What single operation should the browser agent take next to advance the goal? Opening a relevant overflow menu can be an intermediate step when the destination is hidden. Choose DONE only if the success criteria are already visibly met on this page.`,
      criteria: operationCriteria,
    },
  };

  // One head per kind of operation, each listing only the rows it can act on
  // (see TARGET_HEADS). A head with no legal rows is omitted: a Choice needs
  // something to choose between, and an empty criteria object is malformed.
  //
  // renderRow is the single row renderer, so what the model chooses between carries
  // the same detail the state listing does (value, type, options).
  for (const [head, spec] of Object.entries(TARGET_HEADS)) {
    const criteria: Record<string, string> = {};
    for (const [id, row] of idMap) {
      if (isCompatible(spec.accepts, row)) criteria[id] = renderRow(row, id);
    }
    if (Object.keys(criteria).length === 0) continue;
    questions[`${prefix}${head}`] = {
      type: "choice",
      instructions: `${preamble}${spec.instructions}`,
      criteria,
    };
  }

  if (valueKeys.length > 0) {
    const valueCriteria: Record<string, string> = { [NONE]: "None of the provided values belongs in this field" };
    for (const k of valueKeys) valueCriteria[k] = `The value provided under "${k}"`;
    questions[`${prefix}value_key`] = {
      type: "choice",
      instructions: `${preamble}If the operation types or selects, which provided value belongs in the target field?`,
      criteria: valueCriteria,
    };
  }

  // Asked on every step, not only when the model volunteers DONE.
  //
  // Questions in one Decisions request are evaluated in parallel, so this costs
  // essentially nothing — and it removes two round trips per task: the step the model
  // used to spend choosing DONE, and the separate confirmation request that
  // followed it. On a 4-step task those were 2 of the 5 decision requests.
  //
  // It also means completion is noticed the moment it happens, including when
  // the goal is already met on arrival.
  questions[`${prefix}satisfied`] = {
    type: "noul",
    instructions: `Judging only by what is on this page right now, are these success criteria met: ${successCriteria}`,
    criteria: {
      true: "The criteria are visibly satisfied by the current page",
      false: "They are not satisfied yet",
    },
  };

  questions[`${prefix}sensitive`] = {
    type: "noul",
    instructions: `${preamble}Would performing this action have a destructive, financial or otherwise irreversible effect?`,
    criteria: {
      true: "It pays, deletes, sends, publishes, submits or otherwise commits something that cannot simply be undone",
      false: "It only navigates, reads, filters or fills in a field, and is safe to undo",
    },
  };

  return questions;
}

/** The answers to one goal's questions, with `prefix` stripped off the keys. */
export function answersFor(answers: Answers, prefix: string): Answers {
  if (!prefix) return answers;
  const out: Answers = {};
  for (const [k, v] of Object.entries(answers || {})) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  }
  return out;
}
