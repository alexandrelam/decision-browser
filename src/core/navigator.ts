import { buildRequest, answersFor } from "../prompts/navigation.ts";
import { validate, PLACEHOLDER } from "./validation.ts";
import { domainAllowed, hostOf, urlContradicts, navigatesAway } from "./verification.ts";
export { buildRequest, answersFor } from "../prompts/navigation.ts";
export { validate, valueFitsField, defaultOption } from "./validation.ts";
export { domainAllowed, hostOf, urlContradicts, navigatesAway } from "./verification.ts";
import { boundedRun } from "./budgets.ts";
import { assessPage, navigationCandidate } from "./completion.ts";
import { type Assertion } from "./verification.ts";
import { retryTarget } from "./recovery.ts";
// The caller supplies the plan and values. The decision model chooses an operation
// and target per step. The navigator validates both before invoking the browser.

import { observe, observationSignature, type ObserveOptions, isToolError, resultText, usableRows } from "./observe.ts";
import { planToolCalls, rowLabel, SUBMITTING_OPERATIONS, targetHead } from "./actions.ts";
import { shortlistRows, renderRow } from "./shortlist.ts";
import {
  buildGraph,
  exploreForAction,
  exploreSettings,
  readForQuestions,
  rethink,
  traceOf,
  type Coverage,
  type PageReading,
} from "./explore.ts";
import { termsFrom, lexicalScore, prefilter } from "./relevance.ts";
import { buildQuestions, questionsError, compactAnswer, recoverNumbers } from "./questions.ts";
import { EVIDENCE_SUFFIX, splitPassages, numberedText, evidenceQuestions, pickEvidence } from "./evidence.ts";

import { createTrace } from "./trace.ts";
import { BudgetExceeded } from "./client.ts";
import { errorMessage } from "../errors.ts";
import { isExtraction } from "./types.ts";
import type { Operation } from "./actions.ts";
import type { Shortlist } from "./shortlist.ts";
import type { Trace, TraceUsage } from "./trace.ts";
import type { DecideArgs, SubgoalArgs } from "./tools.ts";
import type {
  Answers,
  CallTool,
  PageQuestion,
  CompactAnswer,
  Decide,
  ExploreMode,
  DecisionClient,
  DecisionConfig,
  DecisionQuestions,
  Observation,
  PlannedCall,
  Row,
} from "./types.ts";

/** One leg of a run, normalized from either input shape. */
export interface Subgoal {
  capture?: string;
  capture_scroll_panel?: boolean;
  capture_full_page?: boolean;
  viewport?: { width: number; height: number };
  assertions?: Assertion[];
  goal: string | undefined;
  successCriteria: string | undefined;
  values: Record<string, string>;
  optional?: boolean | null;
  fillDefaults: boolean;
  /** Asked of the page this leg ends on, once it is done. */
  questions?: PageQuestion[] | null;
}

/** A leg as a caller may write it: the tool's snake_case, or camelCase. */
export type SubgoalInput = Partial<SubgoalArgs> & { successCriteria?: string | undefined };

/**
 * What navigate() accepts: navigate's arguments, plus the camelCase
 * spellings and the per-call step cap that internal callers pass.
 */
export interface NavigateInput {
  subgoalOffset?: number;
  assertions?: Assertion[];
  tabId: number;
  goal?: string | undefined;
  success_criteria?: string | undefined;
  successCriteria?: string | undefined;
  subgoals?: SubgoalInput[] | undefined;
  values?: Record<string, string> | undefined;
  fill_defaults?: boolean | undefined;
  continue_on_failure?: boolean | undefined;
  continueOnFailure?: boolean | undefined;
  questions?: PageQuestion[] | undefined;
  start_url?: string | undefined;
  final_check?: string | undefined;
  finalCheck?: string | undefined;
  max_steps?: number | undefined;
  max_ms?: number | undefined;
  min_confidence?: number | undefined;
  allow_sensitive?: boolean | undefined;
  explore?: ExploreMode | undefined;
}

/** Why a step or run stopped short. */
interface Failure {
  status: string;
  reason: string;
}

/** The gate's verdict on one decision. */
export type Verdict =
  | {
      ok: true;
      operation: Operation;
      row: Row | null;
      value: string | undefined;
      confidence: number;
      sensitive: boolean;
      demotedFrom: Operation | null;
      defaulted?: boolean;
      status?: undefined;
      reason?: undefined;
    }
  | {
      ok: false;
      status: string;
      reason: string;
      operation?: string | undefined;
      row?: Row | null;
      confidence?: number;
      sensitive?: boolean;
      value?: undefined;
      demotedFrom?: undefined;
      defaulted?: undefined;
    };

/** One decision request for one step, and how to map its answer back to rows. */
export interface StepRequest {
  state: Record<string, unknown>;
  questions: DecisionQuestions;
  idMap: Map<string, Row>;
}

/** What the loop remembers across the legs of one call. */
interface RunContext {
  timing?: () => Record<string, number>;
  obs: Observation | null;
  deadline: number;
  decisionNo: number;
  actionNo: number;
  /** When a page too big for one request is explored region by region. */
  explore: ExploreMode;
}

/** The next leg's first decision, answered by this leg's last request. */
interface Carry {
  obs: Observation;
  short: Shortlist;
  request: StepRequest;
  answers: Answers;
  verdict: Verdict;
}

interface ActionStep {
  decision_source?: string;
  timing?: Record<string, number>;
  operation_alternative?: { choice: string; p: number };
  alternatives?: ReturnType<typeof topTargets>;
  i: number;
  operation: string;
  target_ref: string | null;
  target_label: string;
  confidence: number | undefined;
  demoted_from?: Operation;
  defaulted_value?: string | undefined;
  ms: number;
}

interface BriefRow {
  ref: string;
  role: string;
  name: string;
  section?: string;
  required?: true;
}

interface Blockers {
  disabled: BriefRow[];
  empty: BriefRow[];
}

interface CompletionConflict {
  operation?: string;
  confidence?: number;
  satisfied: number;
  operations: ReturnType<typeof topN>;
  targets: ReturnType<typeof topTargets>;
  reason: string;
}
interface LegResult {
  completion_conflict?: CompletionConflict;
  alternatives?: ReturnType<typeof topTargets>;
  status: string;
  reason: string | null;
  steps: ActionStep[];
  recovered: string[];
  fatal?: boolean;
  blockers?: Blockers;
  satisfied?: number;
  carry?: Carry | null;
}

interface LegSummary {
  completion_conflict?: CompletionConflict;
  capture_warning?: string;
  screenshot?: string;
  alternatives?: ReturnType<typeof topTargets>;
  i: number;
  goal: string | undefined;
  status: string;
  steps: ActionStep[];
  reason: string | null;
  blockers?: Blockers;
  recovered?: string[];
  skipped?: true;
  /** Answers to this leg's own questions, about the page it ended on. */
  answers?: Record<string, CompactAnswer | null>;
  /** Set when the answers describe a page the leg did not finish on. */
  answers_note?: string;
  /** How much of the page the answers rest on. */
  coverage?: Coverage;
}

/** What navigate returns. */
export interface NavigateResult {
  status: string;
  reason: string | null;
  steps?: ActionStep[];
  subgoals?: LegSummary[];
  final_url?: string;
  final_title?: string;
  answers?: Record<string, CompactAnswer | null>;
  /** Set when `answers` describe the page where a leg stopped the run. */
  answers_note?: string;
  /** How much of the page `answers` rest on: all of it, the regions explored, or passages chosen from them. */
  coverage?: Coverage;
  blockers?: Blockers;
  remaining_subgoals?: SubgoalInput[];
  page_excerpt?: { url: string; title: string; text: string; interactive: string[] } | null;
  usage?: TraceUsage;
  run_id?: string;
}

/** What decideOnce returns: the proposal, and how sure the model was of it. */
export interface DecideOnceResult {
  status: string;
  reason: string | null;
  operation?: string | undefined;
  target_ref?: string | null;
  target_label?: string;
  value?: string | undefined;
  confidence?: number | null;
  sensitive_probability?: number | null;
  probabilities?: {
    operation: Array<{ choice: string; p: number }>;
    target: Array<{ ref: string; label: string; p: number }>;
  };
  rows_offered?: number;
  rows_cut?: number;
  truncated?: boolean;
  url?: string;
  title?: string;
  decision_ms?: number;
  /** The proposal came from a second look over the regions the goal is about. */
  explored?: boolean;
  usage?: unknown;
}

type ObserveOutcome = { obs: Observation; failure: null } | { obs: Observation | null; failure: Failure };

// How many times one subgoal may recover from a failure on its own before it
// hands back. Each recovery is a fresh look at the page and a fresh decision,
// so this bounds the extra decision requests a flaky page can cost.
const MAX_RECOVERIES = 2;

// The longest one WAIT holds for the page to change before the model looks again.
const WAIT_MS = 350;

async function observeOrFail(
  callTool: CallTool,
  tabId: number,
  cfg: Pick<DecisionConfig, "allowedDomains" | "blockedDomains">,
  opts: ObserveOptions = {},
): Promise<ObserveOutcome> {
  const obs = await observe(callTool, tabId, opts);
  if ("error" in obs) return { obs: null, failure: { status: "blocked", reason: obs.error } };
  if (!domainAllowed(obs.url, cfg)) {
    return {
      obs,
      failure: {
        status: "blocked",
        reason: `${hostOf(obs.url)} is outside the domains permitted by DECISION_ALLOWED_DOMAINS and DECISION_BLOCKED_DOMAINS, so no page content was sent and no action was taken.`,
      },
    };
  }
  return { obs, failure: null };
}

function topN(probabilities: Record<string, number> | undefined, n: number): Array<{ choice: string; p: number }> {
  return Object.entries(probabilities ?? {})
    .filter(([, p]) => p > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k, p]) => ({ choice: k, p: Number(p.toFixed(3)) }));
}

function topTargets(
  probabilities: Record<string, number> | undefined,
  idMap: Map<string, Row>,
  n: number,
): Array<{ ref: string; label: string; scope?: string; p: number }> {
  return Object.entries(probabilities ?? {})
    .filter(([, p]) => p > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([id, p]) => {
      const row = idMap.get(id);
      return { ref: row?.ref ?? id, scope: row?.section, label: rowLabel(row), p: Number(p.toFixed(3)) };
    });
}

/** One observation + one decision, with no action. */
export async function decideOnce(
  callTool: CallTool,
  client: DecisionClient,
  cfg: DecisionConfig,
  args: DecideArgs & { fill_defaults?: boolean | undefined },
): Promise<DecideOnceResult> {
  const { tabId, goal, success_criteria: successCriteria, values, allow_sensitive } = args;
  const budget = boundedRun(callTool, client, cfg.maxMs);
  callTool = budget.call;
  client = budget.client;
  const fillDefaults = Boolean(args.fill_defaults);
  const observed = await observeOrFail(callTool, tabId, cfg);
  if (observed.failure) return { status: observed.failure.status, reason: observed.failure.reason };
  let obs = observed.obs;

  let short = await shortlistRows(obs.rows, {
    goal,
    successCriteria,
    values,
    maxRows: cfg.maxRows,
    pageUrl: obs.url,
    decide: (s, q) => client.decide(s, q),
  });
  const first = buildRequest(obs, short.rows, { goal, successCriteria, values, fillDefaults });
  assessPage(obs, args.assertions, successCriteria).guide(first, false);
  let idMap = first.idMap;
  const firstRes = await client.decide(first.state, first.questions);
  let { answers } = firstRes;
  let verdict = validate(answers, idMap, cfg, { allowSensitive: allow_sensitive, values, fillDefaults });
  // The same second look the loop takes before handing back (decideExplored).
  let explored = false;
  if (!verdict.ok && (verdict.status === "blocked" || (verdict.confidence ?? 1) < cfg.minConfidence)) {
    const ctx: RunContext = {
      obs,
      deadline: Date.now() + cfg.maxMs,
      decisionNo: 0,
      actionNo: 0,
      explore: "auto",
    };
    const sub: Subgoal = { goal, successCriteria, values: values ?? {}, fillDefaults };
    const deeper = await decideExplored(callTool, client, cfg, ctx, tabId, sub, {
      allowSensitive: Boolean(allow_sensitive),
      history: [],
    });
    if (deeper && (deeper.verdict.ok || (deeper.verdict.confidence ?? 0) > (verdict.confidence ?? 0))) {
      ({ obs, short, answers, verdict } = deeper);
      idMap = deeper.request.idMap;
      explored = true;
    }
  }

  return {
    status: verdict.ok ? "proposed" : verdict.status,
    operation: verdict.operation ?? answers.operation?.choice,
    target_ref: verdict.row?.ref ?? null,
    target_label: rowLabel(verdict.row),
    value: verdict.value,
    confidence: verdict.confidence ?? answers.operation?.confidence ?? null,
    sensitive_probability: answers.sensitive?.noul ?? null,
    reason: verdict.ok ? null : verdict.reason,
    // Top few only, and in refs — the same id space as target_ref above.
    // The full target distribution is ~240 entries of almost entirely zero
    // (about 6KB), keyed eN while target_ref is ref_N, so the two halves of the
    // same answer could not be lined up.
    probabilities: {
      operation: topN(answers.operation?.probabilities, 5),
      target: topTargets(answers[targetHead(answers.operation?.choice) ?? "click_target"]?.probabilities, idMap, 5),
    },
    rows_offered: short.rows.length,
    rows_cut: short.cut,
    truncated: obs.truncated,
    url: obs.url,
    title: obs.title,
    decision_ms: budget.timing().decision_ms,
    ...(explored ? { explored: true } : {}),
    usage: { ...firstRes.usage, ...client.totals },
  };
}

/** Normalise the two input shapes into one list. A bare goal is a list of one. */
export function normalizeSubgoals(args: Omit<NavigateInput, "tabId">): Subgoal[] {
  if (Array.isArray(args.subgoals) && args.subgoals.length) {
    return args.subgoals.map((sg): Subgoal => ({
      capture: sg.capture,
      capture_scroll_panel: sg.capture_scroll_panel,
      capture_full_page: sg.capture_full_page,
      viewport: sg.viewport,
      ...(sg.assertions ? { assertions: sg.assertions } : {}),
      goal: sg.goal,
      successCriteria: sg.success_criteria ?? sg.successCriteria,
      values: sg.values ?? args.values ?? {},
      optional: sg.optional ?? null,
      fillDefaults: sg.fill_defaults ?? args.fill_defaults ?? false,
      questions: Array.isArray(sg.questions) && sg.questions.length ? sg.questions : null,
    }));
  }
  return [
    {
      ...(args.assertions ? { assertions: args.assertions } : {}),
      goal: args.goal,
      successCriteria: args.success_criteria ?? args.successCriteria,
      values: args.values ?? {},
      fillDefaults: args.fill_defaults ?? false,
    },
  ];
}

const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "select", "spinbutton", "textarea"]);

function isField(row: Row): boolean {
  const role = (row.role || "").toLowerCase();
  if (["checkbox", "radio", "switch", "button", "submit", "reset", "hidden"].includes((row.type || "").toLowerCase()))
    return false;
  return FIELD_ROLES.has(role) || Array.isArray(row.options) || Boolean(row.type);
}

function looksEmpty(row: Row): boolean {
  if (row.valueKnown === false) return false;
  const selected = row.options?.find((o) => o.selected);
  if (selected) return PLACEHOLDER.test((selected.label ?? "").trim()) || (selected.value ?? "") === "";
  return PLACEHOLDER.test((row.value ?? "").trim());
}

const brief = (r: Row): BriefRow => ({
  ref: r.ref,
  role: r.role,
  name: r.name,
  ...(r.section ? { section: r.section } : {}),
  ...(r.required ? { required: true } : {}),
});

/**
 * Why a leg is stuck, when the page shows it: the disabled controls its goal
 * names, and the empty fields around them.
 *
 * The audited run stopped with "Confidence 0.52 is below the 0.6 threshold for
 * CLICK on button New product" while the real story was on screen: Save was
 * disabled because Category and Format were empty. The caller had to take a
 * screenshot to learn that, then finished the form by hand. Said in the
 * reason, it is a one-call fix: add legs for the fields, then retry.
 *
 * Returns null when nothing on the page explains the stop.
 */
export function diagnoseStop(
  obs: (Pick<Observation, "rows"> & { allRows?: Row[] }) | null | undefined,
  sub: Pick<Subgoal, "goal" | "successCriteria"> | null | undefined,
): (Blockers & { summary: string }) | null {
  const rows = obs?.allRows ?? obs?.rows ?? [];
  const terms = termsFrom(sub?.goal, sub?.successCriteria);
  const disabled = rows
    .filter((r) => r.disabled && r.name && lexicalScore({ ...r, section: "", href: "" }, terms) > 0)
    .slice(0, 3);
  if (!disabled.length) return null;

  const sections = new Set(disabled.map((r) => r.section).filter(Boolean));
  const empty = rows
    .filter(
      (r) =>
        !r.disabled &&
        isField(r) &&
        looksEmpty(r) &&
        (r.required ||
          sections.has(r.section) ||
          lexicalScore(r, terms) > 0 ||
          ((r.options?.length || r.role === "combobox") && !sections.size)),
    )
    .map((r, i) => ({ r, rank: (r.required ? 0 : 2) + (sections.size && !sections.has(r.section) ? 1 : 0), i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .slice(0, 8)
    .map(({ r }) => r);

  const names = (list: Row[]) => list.map((r) => `"${r.name || r.ref}" (${r.role || "field"}, ${r.ref})`).join(", ");
  const summary =
    `${disabled.map((r) => `"${r.name}"`).join(", ")} ${disabled.length > 1 ? "are" : "is"} disabled on this page.` +
    (empty.length
      ? ` Fields that look empty: ${names(empty)}. Add legs that fill them (or set fill_defaults for choice fields) before the leg that stopped, then call again.`
      : " Check the prerequisites for this control.");
  return { disabled: disabled.map(brief), empty: empty.map(brief), summary };
}

/**
 * Run one subgoal to completion, escalation or a limit.
 *
 * `ctx` is shared across the subgoals of a call: it carries the observation
 * (so a subgoal starts from the page the previous one left), the wall-clock
 * deadline, the running step number and the browser/model time split.
 */
async function runSubgoal(
  callTool: CallTool,
  client: DecisionClient,
  cfg: DecisionConfig,
  sub: Subgoal,
  opts: {
    tabId: number;
    allowSensitive: boolean;
    maxSteps: number;
    trace: Trace;
    next: Subgoal | null;
    carry: Carry | null;
  },
  ctx: RunContext,
): Promise<LegResult> {
  const { tabId, allowSensitive, maxSteps, trace, next } = opts;
  let carry = opts.carry ?? null;
  const { goal, successCriteria, values, fillDefaults } = sub;

  const steps: ActionStep[] = [];
  // The last few actions, fed back to the model on every decision (see buildRequest).
  const history: Array<Record<string, unknown>> = [];
  let lastSignature: string | null = null;
  let unchangedStreak = 0;
  let idleWaits = 0;
  let conflictRetried = false;
  let conflict: CompletionConflict | undefined;
  let retry: { obs: Observation; target: Row } | undefined;
  const actionCounts = new Map<string, number>();

  // Failures the loop gets past on its own, instead of handing each one to
  // the caller. Most hand-backs in real runs were not doubt, they were a page
  // mid-flight: an action that failed on a re-render, or a page that took
  // longer to update than the settle window. A fresh look and a fresh decision
  // clears those. `failedActions` keeps it honest: an action that already
  // failed from this page is never tried a second time.
  const recovered: string[] = [];
  const failedActions = new Map<string, string>();
  // Page states already explored, so an unsure page is explored once, not per step.
  const explored = new Set<string>();
  const canRecover = (why: string): boolean => {
    if (recovered.length >= MAX_RECOVERIES) return false;
    recovered.push(why);
    return true;
  };
  const stop = (status: string, reason: string | null, extra: Partial<LegResult> = {}): LegResult => {
    // A leg that stops without finishing says what is in the way when the page
    // shows it: a disabled control the goal names, and the empty fields that
    // are probably why. Not for a fatal stop (time, budget, a lost page),
    // where the page is beside the point.
    if (status !== "done" && !extra.fatal && ctx.obs) {
      const blockers = diagnoseStop(ctx.obs, sub);
      if (blockers) {
        reason = reason ? `${reason} ${blockers.summary}` : blockers.summary;
        extra = { ...extra, blockers: { disabled: blockers.disabled, empty: blockers.empty } };
      }
    }
    return { status, reason, steps, recovered, ...(conflict ? { completion_conflict: conflict } : {}), ...extra };
  };

  // Observing is read-only and idempotent, so a failure is worth retrying.
  //
  // The post-action observation routinely lands while the page is still
  // navigating, and the content script then answers "Could not generate
  // accessibility tree" — which is not a dead run, it is a page mid-flight.
  // Treating it as terminal ended a task that was otherwise succeeding. A
  // domain refusal is a decision, not a failure, so it is never retried.
  const observeNow = async (): Promise<ObserveOutcome> => {
    let r = await observeOrFail(callTool, tabId, cfg);
    for (
      let attempt = 0;
      attempt < 2 &&
      r.failure &&
      !r.obs &&
      !/Manual login required|Browser batch timed out|Time limit reached/.test(r.failure.reason);
      attempt++
    ) {
      await settle(callTool, tabId, { expect: "wait", timeoutMs: 200 * (attempt + 1) });
      r = await observeOrFail(callTool, tabId, cfg);
    }
    return r;
  };

  // Verification does not spend an action. Recovery attempts have a separate cap.
  for (let n = 1; n <= maxSteps + MAX_RECOVERIES + 1; n++) {
    if (Date.now() >= ctx.deadline) {
      return stop("limit_reached", `Time limit reached after ${steps.length} steps of this subgoal.`, { fatal: true });
    }
    const stepStart = Date.now();
    const baseline = ctx.timing?.();
    const finishStep = () => {
      const step = steps.at(-1)!;
      step.ms = Date.now() - stepStart;
      if (!baseline || !ctx.timing) return;
      const elapsed = Object.fromEntries(Object.entries(ctx.timing()).map(([k, v]) => [k, v - baseline[k]]));
      if (step.ms >= 2000 || elapsed.browser_timeouts || cfg.tracesDir) step.timing = elapsed;
    };
    // Two counters on purpose: `decisionNo` numbers every decision for the
    // trace, while a step in the result is numbered only when an action is
    // actually taken. The iteration that spots completion makes a decision and
    // performs nothing, and would otherwise leave a gap in the step numbering
    // that the caller reads.
    const i = ++ctx.decisionNo;

    // Reuse the observation taken after the previous action instead of taking
    // the same one again. The loop used to observe twice per step and throw the
    // second away.
    let obs = ctx.obs;
    if (!obs) {
      const { obs: fresh, failure } = await observeNow();
      if (failure) {
        ctx.obs = null;
        return stop(failure.status, failure.reason, { fatal: true });
      }
      obs = fresh;
    }
    ctx.obs = obs;
    const proof = assessPage(obs, sub.assertions, successCriteria);
    if (proof.proven) return stop("done", null, { satisfied: 1 });
    if (conflictRetried && steps.some((s) => s.operation === "CLICK"))
      return stop("needs_help", "Navigation retry did not verify the destination. " + proof.reason);
    const retrying = retry;
    retry = undefined;
    const confirmed = retrying && retryTarget(retrying.obs, obs, retrying.target, "CLICK");
    if (retrying && !confirmed) return stop("needs_help", "Navigation target changed during completion verification.");

    // Describe a verified mismatch without sending the expected field value.
    const check = sub.assertions?.length === 1 ? sub.assertions[0] : undefined;
    const field =
      check?.type === "field_equals" &&
      check.value &&
      Object.hasOwn(values, check.name) &&
      values[check.name] === check.value
        ? obs.allRows.filter((r) => r.role === check.role && r.name === check.name)
        : [];
    const emptyField =
      field.length === 1 &&
      field[0].valueKnown &&
      !field[0].value &&
      !field[0].disabled &&
      !field[0].readonly &&
      /^(textbox|searchbox|textarea)$/.test(field[0].role);
    let short,
      request,
      answers,
      decisionMs = 0,
      verdict,
      inputTokens = 0;
    const carried = !emptyField && carry && carry.obs === obs ? carry : null;
    carry = null;
    // The next leg's questions ride along only once this leg has acted: they
    // double the target heads, and a leg is almost never finished before its
    // first action (the previous leg's next_satisfied covers that case).
    const ask = steps.length > 0 ? next : null;
    if (carried) {
      // Decided by the previous leg's request, on this very observation.
      ({ short, request, answers, verdict } = carried);
    } else {
      try {
        // Shortlist for both goals when the next one rides along, so the rows
        // its first action needs are on offer too.
        short = await shortlistRows(obs.rows, {
          goal: ask ? `${goal} ${ask.goal}` : goal,
          successCriteria: ask ? `${successCriteria} ${ask.successCriteria}` : successCriteria,
          values: ask ? { ...ask.values, ...values } : values,
          maxRows: cfg.maxRows,
          pageUrl: obs.url,
          decide: (st, q) => client.decide(st, q),
        });
        request = buildRequest(
          obs,
          short.rows,
          { goal, successCriteria, values, fillDefaults, history: history.slice(-3) },
          ask,
        );
        proof.guide(request, !!retrying);
        if (emptyField && short.rows.includes(field[0])) {
          request.state.field_check = {
            role: field[0].role,
            name: field[0].name,
            empty: true,
            matches_supplied_value: false,
          };
          request.questions.operation.instructions =
            "The named field is empty. If the goal is to fill this field, choose TYPE_TEXT with its supplied value. Do not submit or advance. " +
            request.questions.operation.instructions;
          request.questions.satisfied.instructions =
            "The field is still empty and the required nonempty value has not been entered. " +
            request.questions.satisfied.instructions;
        }
        const res = await client.decide(request.state, request.questions);
        answers = res.answers;
        decisionMs = res.ms;
        inputTokens = tokensOf(res.usage);
      } catch (err) {
        if (err instanceof BudgetExceeded) return stop("limit_reached", err.message, { fatal: true });
        return stop("needs_help", `Decision request failed: ${errorMessage(err)}`);
      }
      verdict = validate(answers, request.idMap, cfg, { allowSensitive, values, fillDefaults });
    }

    let source = carried ? "speculative" : retrying ? "recovery" : ask ? "combined" : "standalone";
    const top = answers.click_target;
    const candidate = verdict.row;
    const score = top?.probabilities?.[top.choice ?? ""];
    const runnerUp = Math.max(
      0,
      ...Object.entries(top?.probabilities ?? {})
        .filter(([id]) => id !== top.choice)
        .map(([, p]) => p),
    );
    // Ask only about this leg. Never execute a below-threshold vote or switch targets.
    if (
      !carried &&
      !retrying &&
      !verdict.ok &&
      steps.length < maxSteps &&
      verdict.operation === "CLICK" &&
      candidate?.name &&
      !candidate.disabled &&
      candidate.selected !== true &&
      (candidate.role === "tab" ||
        candidate.role === "link" ||
        (candidate.role === "button" &&
          (candidate.popup === "menu" || candidate.popup === "true") &&
          candidate.expanded !== true)) &&
      score !== undefined &&
      score >= cfg.minConfidence - 0.05 &&
      score < cfg.minConfidence &&
      score - runnerUp >= 0.15 &&
      (answers.operation?.confidence ?? 0) >= cfg.minConfidence &&
      (answers.satisfied?.noul ?? 0) <= 0.5 &&
      validate(answers, request.idMap, { ...cfg, minConfidence: score }, { allowSensitive: false, values }).ok &&
      canRecover("Requested an independent navigation decision near the confidence threshold")
    ) {
      const second = buildRequest(obs, short.rows, { goal, successCriteria, values, fillDefaults });
      proof.guide(second, false);
      second.questions.click_target.instructions +=
        " Choose the next navigation control. A closed menu may reveal the destination.";
      try {
        const vote = await client.decide(second.state, second.questions);
        const check = validate(vote.answers, second.idMap, cfg, { allowSensitive: false, values, fillDefaults });
        trace.step({
          i,
          decision_source: source,
          operation: "CLICK",
          target_ref: candidate.ref,
          confidence: score,
          decision_ms: decisionMs,
          second_opinion: true,
        });
        if (
          !check.ok ||
          check.operation !== "CLICK" ||
          check.row !== candidate ||
          check.sensitive ||
          (vote.answers.satisfied?.noul ?? 0) > 0.5
        )
          return stop("needs_help", "Independent decision did not confirm the same safe navigation target.", {
            alternatives: topTargets(top.probabilities, request.idMap, 3),
          });
        source = "recovery";
        request = second;
        answers = vote.answers;
        verdict = check;
        decisionMs += vote.ms;
        inputTokens += tokensOf(vote.usage);
      } catch (err) {
        return stop(err instanceof BudgetExceeded ? "limit_reached" : "needs_help", errorMessage(err), { fatal: true });
      }
    }
    // Unsure, or sure that nothing offered helps: before handing back, map
    // the whole page, find the regions the goal is about, and decide again
    // with their controls on offer, on screen or not. Once per page state.
    let exploreTrace: Record<string, unknown> | null = null;
    if (
      !carried &&
      !proof.blocked &&
      !verdict.ok &&
      (verdict.status === "blocked" || (verdict.confidence ?? 1) < cfg.minConfidence) &&
      (answers.satisfied?.noul ?? 0) <= 0.5 &&
      ctx.explore !== "never" &&
      !explored.has(observationSignature(obs))
    ) {
      explored.add(observationSignature(obs));
      try {
        const deeper = await decideExplored(callTool, client, cfg, ctx, tabId, sub, {
          allowSensitive,
          history: history.slice(-3),
        });
        if (deeper) {
          exploreTrace = { ...deeper.trace, verdict: { ok: deeper.verdict.ok, reason: deeper.verdict.reason ?? null } };
          if (deeper.verdict.ok || (deeper.answers.satisfied?.noul ?? 0) > 0.5) {
            ({ short, request, answers, verdict } = deeper);
            source = "exploration";
            obs = deeper.obs;
            ctx.obs = obs;
            inputTokens += deeper.inputTokens;
          }
        }
      } catch (err) {
        if (err instanceof BudgetExceeded) return stop("limit_reached", err.message, { fatal: true });
        exploreTrace = { error: errorMessage(err) };
      }
    }

    const reported = answers.satisfied?.noul ?? 0;
    const satisfied = proof.blocked ? 0 : reported;

    trace.step({
      i,
      subgoal: goal,
      url: obs.url,
      title: obs.title,
      decision_source: source,
      carried: Boolean(carried),
      rows_offered: short.rows.length,
      rows_cut: short.cut,
      rows_offscreen: short.offscreen ?? null,
      truncated: obs.truncated,
      satisfied,
      url_check: proof.blocked ? proof.reason : null,
      answers: carried ? null : answers,
      verdict: { ok: verdict.ok, status: verdict.status ?? null, reason: verdict.reason ?? null },
      operation: verdict.operation,
      target_ref: verdict.row?.ref ?? null,
      decision_ms: decisionMs,
      input_tokens: inputTokens,
      ...(exploreTrace ? { explore: exploreTrace } : {}),
    });

    const noInteraction = steps.every((s) => s.operation === "WAIT");
    const weakStart =
      noInteraction &&
      !proof.blocked &&
      reported > 0.5 &&
      (reported < 0.85 || (answers.operation?.choice === "DONE" && (answers.operation.confidence ?? 0) < 0.85));
    const stalled = idleWaits > 0 && !obs.busy && verdict.operation === "WAIT";
    const disputed =
      proof.blocked &&
      ((!!sub.assertions?.length && reported > 0.5) || answers.operation?.choice === "DONE" || stalled);
    if (disputed || weakStart) {
      const reason = weakStart
        ? "Initial completion lacks strong evidence. Add an assertion or verify the page."
        : (stalled
            ? "Page unchanged and required assertions failed: "
            : "Model reported completion but required assertions failed: ") + proof.reason;
      conflict = {
        operation: answers.operation?.choice,
        confidence: answers.operation?.confidence,
        satisfied: reported,
        operations: topN(answers.operation?.probabilities, 3),
        targets: topTargets(answers.click_target?.probabilities, request.idMap, 3),
        reason,
      };
      const candidate =
        disputed &&
        !retrying &&
        noInteraction &&
        !conflictRetried &&
        steps.length < maxSteps &&
        verdict.ok &&
        !verdict.sensitive &&
        ["DONE", "WAIT", "CLICK"].includes(verdict.operation)
          ? navigationCandidate(obs, request, answers, goal)
          : undefined;
      if (candidate && canRecover("Rechecked disputed navigation against the current page")) {
        conflictRetried = true;
        retry = { obs, target: candidate };
        ctx.obs = null;
        continue;
      }
      return stop("needs_help", reason);
    }
    if (retrying && (!verdict.ok || verdict.sensitive || verdict.operation !== "CLICK" || verdict.row !== confirmed))
      return stop("needs_help", "Could not confirm a safe navigation action. " + proof.reason);
    if (satisfied > 0.5) {
      return stop("done", null, {
        satisfied,
        carry: ask && !carried ? carryFor(answers, request, short, obs, ask, cfg, allowSensitive) : null,
      });
    }

    if (steps.length >= maxSteps)
      return stop("limit_reached", "Step limit of " + maxSteps + " reached for this subgoal.");
    if (!verdict.ok)
      return stop(
        verdict.status,
        verdict.reason,
        verdict.operation === "CLICK"
          ? { alternatives: topTargets(answers.click_target?.probabilities, request.idMap, 3) }
          : {},
      );
    if (
      verdict.operation === "CLICK" &&
      verdict.row?.href &&
      (!URL.canParse(verdict.row.href, obs.url) || !domainAllowed(new URL(verdict.row.href, obs.url).href, cfg))
    )
      return stop("blocked", "Destination outside the permitted domains.", { fatal: true });

    if (verdict.operation === "DONE") {
      // The model says finished, the page says otherwise — exactly the disagreement
      // success_criteria exists to catch. DONE is now a signal, not a gate.
      unchangedStreak++;
      ctx.obs = null;
      if (unchangedStreak >= 2) {
        return stop(
          "needs_help",
          `The model reported DONE but the success criteria are not met (p=${satisfied.toFixed(2)}).`,
        );
      }
      continue;
    }

    // Key the repeat guard on the action AND the page it was taken from.
    //
    // Keying on the action alone cannot tell two opposite situations apart.
    // Paging through a list re-clicks "Next" at the same ref on every page —
    // the renderer restarts refs at ref_1 on each load — so the action key is
    // identical every time while the loop works perfectly. An oscillation
    // (click Filter, dropdown opens; click Filter, dropdown closes) also
    // changes the page every step, so the no-progress check never fires on it
    // either. Including the originating page separates them: paging starts each
    // click from a new state, oscillating keeps returning to the same one.
    const actionKey = `${observationSignature(obs)}|${verdict.operation}:${verdict.row?.ref ?? "-"}:${verdict.value ?? ""}`;
    const count = (actionCounts.get(actionKey) ?? 0) + 1;
    actionCounts.set(actionKey, count);
    if (verdict.operation === "WAIT" && idleWaits >= (obs.busy ? 3 : 1))
      return stop(
        "needs_help",
        "Page unchanged after a short wait. Check the current screen or refine the goal before retrying.",
      );
    if (verdict.operation !== "WAIT") idleWaits = 0;
    if (count > 2 && verdict.operation !== "WAIT") {
      return stop(
        "needs_help",
        `The same action (${verdict.operation} on ${rowLabel(verdict.row)}) came up three times without progress.`,
      );
    }
    if (failedActions.has(actionKey)) {
      return stop(
        "needs_help",
        `The action failed, and was chosen again after a fresh look at the page: ${failedActions.get(actionKey)}`,
      );
    }

    // Act. A ref can go stale between the observation and here — the decision call
    // sits in between — so a ref failure re-observes and retries the same
    // operation once against the row that now carries that label.
    // Cap every WAIT by both the short probe and the remaining run budget.
    const waitMs = Math.max(1, Math.min(WAIT_MS, ctx.deadline - Date.now()));
    if (Date.now() >= ctx.deadline) return stop("limit_reached", "Time limit reached.", { fatal: true });
    let acted = await runCalls(
      callTool,
      planToolCalls(verdict.operation, verdict.row, verdict.value, tabId, {
        waitMs,
      }),
    );
    // A covered target is not stale: re-finding it by name returns the same
    // covered element, so it goes straight back as the failure it is.
    let target = verdict.row;
    if (!retrying && target && acted.error && !/covered:/.test(acted.error) && /stale:/i.test(acted.error)) {
      const retry = await observeNow();
      if (retry.failure) {
        ctx.obs = null;
        return stop(retry.failure.status, retry.failure.reason, { fatal: true });
      }
      const again = retryTarget(obs, retry.obs, target, verdict.operation);
      if (
        again &&
        !verdict.sensitive &&
        !SUBMITTING_OPERATIONS.has(verdict.operation) &&
        recovered.length < MAX_RECOVERIES
      ) {
        target = again;
        recovered.push("Revalidated a stale target on the same page");
        acted = await runCalls(callTool, planToolCalls(verdict.operation, again, verdict.value, tabId, { waitMs }));
      }
    }
    if (acted.error && /Browser batch timed out/.test(acted.error))
      return stop("needs_help", "Browser batch timed out. Verify the page before resuming.", { fatal: true });
    if (retrying && acted.error)
      return stop("needs_help", "Navigation retry failed. Verify the page before resuming.", { fatal: true });
    if (acted.error && (verdict.sensitive || SUBMITTING_OPERATIONS.has(verdict.operation)))
      return stop("needs_help", "Submission outcome uncertain. Verify before retrying.", { fatal: true });
    if (acted.error) {
      // Look again and decide again. The page usually re-rendered or moved
      // under the action, and the new decision is made on what is there now.
      // Choosing the same action from the same page is caught above.
      failedActions.set(actionKey, acted.error);
      if (!canRecover(`${verdict.operation} on ${rowLabel(verdict.row)} failed: ${acted.error}`)) {
        return stop("needs_help", `The action failed: ${acted.error}`);
      }
      await settle(callTool, tabId, { expect: "wait", timeoutMs: 300 });
      ctx.obs = null;
      continue;
    }

    const head = targetHead(verdict.operation);
    const alternatives =
      head && target && target === verdict.row && verdict.confidence < 0.9
        ? topTargets(answers[head]?.probabilities, request.idMap, 3)
            .filter((a) => a.ref !== target.ref && a.label)
            .slice(0, 2)
        : [];
    const runner =
      verdict.confidence < 0.9
        ? topN(answers.operation?.probabilities, 2).find((a) => a.choice !== verdict.operation)
        : undefined;
    steps.push({
      ...(runner ? { operation_alternative: runner } : {}),
      ...(alternatives.length ? { alternatives } : {}),
      decision_source: source,
      i: ++ctx.actionNo,
      operation: verdict.operation,
      target_ref: target?.ref ?? null,
      target_label: rowLabel(target),
      confidence: Number(verdict.confidence.toFixed(3)),
      ...(verdict.demotedFrom ? { demoted_from: verdict.demotedFrom } : {}),
      ...(verdict.defaulted ? { defaulted_value: verdict.value } : {}),
      ms: Date.now() - stepStart,
    });

    if (verdict.operation === "WAIT") {
      const waited = await observeNow();
      if (waited.failure) {
        finishStep();
        ctx.obs = null;
        return stop(waited.failure.status, waited.failure.reason, { fatal: true });
      }
      const sig = observationSignature(waited.obs);
      idleWaits = sig === observationSignature(obs) ? idleWaits + 1 : 0;
      if (!idleWaits) unchangedStreak = 0;
      finishStep();
      lastSignature = sig;
      ctx.obs = waited.obs;
      history.push({ operation: "WAIT", target: "", page_changed: sig !== observationSignature(obs) });
      continue;
    }

    // Observe once, and keep it: it is both this step's did-anything-move check
    // and the next step's starting observation.
    //
    // Let the action land before judging it. A click or a submit starts a
    // navigation that is still in flight microseconds later, and the browser
    // calls themselves take ~20ms, so reading straight away can catch the old
    // page and conclude nothing happened. The loop used to get this settle time
    // by accident, from the ~400ms decision round trip of the following step;
    // TYPE_AND_SUBMIT does three calls back to back and removed it, which left
    // a successful search looking like a no-op.
    //
    // Only the unchanged case waits, so a page that already moved costs nothing.
    const before = observationSignature(obs);
    const beforeUrl = obs.url;
    // A submit is judged on the URL: it has already changed the signature by
    // putting text in the field, so the signature can no longer tell us whether
    // the navigation landed. Measured: the submit completes around +300ms, and
    // reading at +0ms caught the old page and looked like a no-op.
    // A click on a link that leaves the page is judged on the URL too.
    //
    // Signature change is the wrong test for it: clicking a link inside a
    // dropdown CLOSES the dropdown, which changes the signature immediately
    // while the navigation is still in flight. The loop then decided on a page
    // that was about to be replaced — twice in one audited run — and the next
    // action could have landed on the incoming page instead.
    //
    // A click with no href, or one that only moves to a fragment, does not
    // navigate, so the signature check stays right for it.
    const expectsNavigation =
      SUBMITTING_OPERATIONS.has(verdict.operation) ||
      (verdict.operation === "CLICK" && navigatesAway(verdict.row?.href, obs.url));

    const settled = (o: Observation) => (expectsNavigation ? o.url !== beforeUrl : observationSignature(o) !== before);

    // Wait on the event that means the action landed: the URL leaving for a
    // navigation, the suggestions appearing for a combobox, two frames for
    // anything else. The fixed 300 ms polls this replaces were most of the
    // time between one action and the next decision.
    //
    // A navigation gets one bounded wait and no polling after it: a submit
    // that only updates the page in place (an SPA filter) never changes the
    // URL, and must not cost more than the old 1.2 s poll did. Other actions
    // get two short re-checks for a page that updates after a fetch.
    const onCombobox = verdict.operation === "TYPE_TEXT" && (verdict.row?.role || "").toLowerCase() === "combobox";
    await settle(callTool, tabId, {
      expect: expectsNavigation ? "navigation" : onCombobox ? "combobox" : "dom",
      fromUrl: beforeUrl,
      ref: verdict.row?.ref,
      timeoutMs: expectsNavigation ? 850 : 350,
      readNext: true,
    });
    let outcome = await observeNow();
    const rechecks = expectsNavigation ? 1 : 2;
    for (let check = 0; check < rechecks && !outcome.failure && !settled(outcome.obs); check++) {
      await settle(callTool, tabId, { expect: "wait", timeoutMs: 120 });
      outcome = await observeNow();
    }
    if (outcome.failure) {
      finishStep();
      ctx.obs = null;
      return stop(outcome.failure.status, outcome.failure.reason, { fatal: true });
    }
    let after = outcome.obs;
    let sig = observationSignature(after);
    if (steps.length < maxSteps && lastSignature !== null && sig === lastSignature) {
      unchangedStreak++;
      // A slow page — an SPA waiting on a fetch — looks exactly like a dead
      // one inside the normal settle window. Give it one final short wait before
      // calling it no progress.
      if (
        unchangedStreak >= 2 &&
        canRecover(`the page looked unchanged after ${verdict.operation} on ${rowLabel(verdict.row)}; waited longer`)
      ) {
        await settle(callTool, tabId, { expect: "wait", timeoutMs: 350 });
        const { obs: later, failure: laterFail } = await observeNow();
        if (laterFail) {
          ctx.obs = null;
          return stop(laterFail.status, laterFail.reason, { fatal: true });
        }
        after = later;
        sig = observationSignature(after);
        if (sig !== lastSignature) unchangedStreak = 0;
      }
      if (unchangedStreak >= 2) {
        ctx.obs = after;
        return stop(
          "needs_help",
          `Two steps in a row left the page unchanged after ${verdict.operation} on ${rowLabel(verdict.row)}.`,
        );
      }
    } else {
      unchangedStreak = 0;
    }
    lastSignature = sig;
    ctx.obs = after;
    finishStep();
    history.push({
      operation: verdict.operation,
      target: rowLabel(verdict.row),
      ...(verdict.value !== undefined ? { value_key: answers.value_key?.choice } : {}),
      page_changed: sig !== before,
    });
  }

  return stop("limit_reached", `Step limit of ${maxSteps} reached for this subgoal.`);
}

/**
 * One decision made the long way: the whole page mapped into regions, the
 * regions the goal is about found by exploration (explore.ts), and the step
 * decided again with their controls on offer, on screen or not, and their
 * text as the excerpt. Refs are stable across observations, so the rows it
 * offers are acted on like any others. Null when the page cannot be mapped.
 */
async function decideExplored(
  callTool: CallTool,
  client: DecisionClient,
  cfg: DecisionConfig,
  ctx: RunContext,
  tabId: number,
  sub: Subgoal,
  { allowSensitive, history }: { allowSensitive: boolean; history: unknown[] },
): Promise<{
  obs: Observation;
  short: Shortlist;
  request: StepRequest;
  answers: Answers;
  verdict: Verdict;
  inputTokens: number;
  trace: Record<string, unknown>;
} | null> {
  const { goal, successCriteria, values, fillDefaults } = sub;
  const mapped = await observeOrFail(callTool, tabId, cfg, { map: true });
  if (mapped.failure || !mapped.obs.regions) return null;
  const obs = mapped.obs;
  let inputTokens = 0;
  const decide: Decide = async (state, qs) => {
    const res = await client.decide(state, qs);
    inputTokens += tokensOf(res.usage);
    return res;
  };
  const graph = buildGraph(obs.regions ?? [], obs.allRows, { title: obs.title, truncated: Boolean(obs.mapTruncated) });
  const found = await exploreForAction(decide, graph, {
    intent: `${goal ?? ""} Done when: ${successCriteria ?? ""}`.trim(),
    ...exploreSettings(cfg),
  });

  // The focus regions' controls, plus whatever is on screen, in page order.
  const inFocus = new Set(found.rows);
  let rows = usableRows(obs.allRows.filter((r) => inFocus.has(r) || r.inView));
  if (rows.length > cfg.maxRows) {
    // Narrowed by the goal's words, with on-screen-ness forgotten: being off
    // screen is exactly what these rows are allowed to be.
    const byRef = new Map(rows.map((r) => [r.ref, r]));
    const kept = prefilter(
      rows.map((r) => ({ ...r, inView: undefined })),
      { goal, successCriteria, values, limit: cfg.maxRows, pageUrl: obs.url },
    ).rows;
    rows = kept.map((r) => byRef.get(r.ref) as Row);
  }
  const request = buildRequest({ ...obs, excerpt: found.excerpt || obs.excerpt }, rows, {
    goal,
    successCriteria,
    values,
    fillDefaults,
    history,
  });
  const { answers } = await decide(request.state, request.questions);
  const verdict = validate(answers, request.idMap, cfg, { allowSensitive, values, fillDefaults });
  return {
    obs,
    short: {
      rows,
      cut: obs.allRows.length - rows.length,
      scored: true,
      sections: found.exploration.focus.length,
    },
    request,
    answers,
    verdict,
    inputTokens,
    trace: { ...traceOf({ exploration: found.exploration, text: found.excerpt }), rows_offered: rows.length },
  };
}

/**
 * The next leg's first decision, already answered by this leg's last request.
 *
 * Carried only when it is usable as-is: it passed the whole gate, or the next
 * leg is already satisfied on this page. Anything else — a refusal, low
 * confidence, a missing value — is dropped, and the next leg simply asks
 * again, so the gate's verdict always comes from a decision it can act on.
 */
function carryFor(
  allAnswers: Answers,
  request: StepRequest,
  short: Shortlist,
  obs: Observation,
  next: Subgoal,
  cfg: DecisionConfig,
  allowSensitive: boolean,
): Carry | null {
  const answers = answersFor(allAnswers, "next_");
  if (!answers["operation"]) return null;
  const verdict = validate(answers, request.idMap, cfg, {
    allowSensitive,
    values: next.values,
    fillDefaults: next.fillDefaults,
  });
  const satisfied = urlContradicts(next.successCriteria, obs.url) ? 0 : (answers["satisfied"]?.noul ?? 0);
  if (!verdict.ok && !(satisfied > 0.5)) return null;
  return { obs, short, request, answers, verdict };
}

/**
 * The page's controls as the caller should see them on hand-back: by real ref, so
 * a fallback click can use `ref` instead of reading coordinates off a
 * screenshot; disabled ones included and marked; the rows the stuck leg names
 * first, then what is on screen. Kept in document order.
 */
export function handbackRows(
  obs: (Pick<Observation, "rows"> & { allRows?: Row[] }) | null | undefined,
  sub: Pick<Subgoal, "goal" | "successCriteria"> | null | undefined,
  limit: number,
): string[] {
  const rows = obs?.allRows ?? obs?.rows ?? [];
  const terms = termsFrom(sub?.goal, sub?.successCriteria);
  const tier = (r: Row) => (lexicalScore(r, terms) > 0 ? 0 : r.inView === false ? 2 : 1);
  return rows
    .map((r, i) => ({ r, i, t: tier(r) }))
    .filter(({ r }) => r.role || r.name || r.href)
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .slice(0, limit)
    .sort((a, b) => a.i - b.i)
    .map(({ r }) => renderRow(r, r.ref));
}

// How much page text questions are asked of when the extension cannot map the
// page (one that predates browser_snapshot's `map`). With a map, the whole page is
// read when it fits exploreLeafChars and explored region by region when it
// does not (explore.ts), so a fact below the first few thousand characters,
// or in the twentieth card of a listing, is no longer out of reach.
const ANSWER_TEXT_CHARS = 6000;
// How much of that text comes back to the caller in page_excerpt.
const EXCERPT_RETURN_CHARS = 1500;

/** Compare two readings by the mean confidence of their answers. */
function meanConfidence(got: Answers, questions: readonly PageQuestion[]): number {
  if (!questions.length) return 1;
  return questions.reduce((a, q) => a + (got[q.key]?.confidence ?? 0), 0) / questions.length;
}

/**
 * Ask the caller's questions, and a final check, about the page as it is now. The
 * page is read whole, or explored when it is too long for one request, then
 * cut into numbered passages so each answer comes back with the passage it
 * rests on, quoted verbatim. An explored reading that
 * leaves an answer unsure gets one wider look. Throws when the page cannot be
 * read or the model cannot answer.
 */
async function answerOnPage(
  callTool: CallTool,
  client: DecisionClient,
  cfg: DecisionConfig,
  ctx: RunContext,
  trace: Trace,
  tabId: number,
  {
    questions: allQuestions,
    finalCheck,
    verifiedLeg,
    leg,
  }: { questions: PageQuestion[] | null; finalCheck: string | null; leg?: number; verifiedLeg?: Subgoal },
): Promise<{
  answers: Record<string, CompactAnswer | null> | null;
  verified: number | null;
  obs: Observation;
  coverage: Coverage | null;
}> {
  const { obs, failure } = await observeOrFail(callTool, tabId, cfg, {
    excerptChars: ANSWER_TEXT_CHARS,
    maxChars: verifiedLeg?.assertions?.length ? 12000 : ANSWER_TEXT_CHARS,
    fullText: true,
    map: ctx.explore !== "never",
  });
  if (!obs || failure) throw new Error(failure?.reason ?? "the page could not be read");
  if (verifiedLeg?.assertions?.length && !assessPage(obs, verifiedLeg.assertions, verifiedLeg.successCriteria).proven)
    throw Error("Destination changed before questions could be answered.");

  const decide: Decide = async (state, qs) => {
    return await client.decide(state, qs);
  };
  const fields = allQuestions?.filter(isExtraction) ?? [];
  const counts = allQuestions?.filter((q) => q.type === "count") ?? [];
  const judgments = allQuestions?.filter((q) => q.type !== "count" && !isExtraction(q));
  const questions = judgments?.length ? judgments : null;
  const intent = [finalCheck ? `Check whether: ${finalCheck}` : "", ...(allQuestions ?? []).map((q) => q.question)]
    .filter(Boolean)
    .join(" ");
  const graph = obs.regions
    ? buildGraph(obs.regions, obs.allRows, { title: obs.title, truncated: Boolean(obs.mapTruncated) })
    : null;
  const readOpts = {
    questions: allQuestions?.filter((q) => q.type !== "count"),
    intent,
    mode: ctx.explore,
    ...exploreSettings(cfg),
  };
  let page: PageReading | null =
    graph && (fields.length || questions || finalCheck) ? await readForQuestions(decide, graph, readOpts) : null;

  // The rows the questions name, when the page has more than fit.
  const rows = prefilter(obs.rows, { goal: intent, limit: cfg.maxRows, pageUrl: obs.url }).rows;
  const ask = async (text: string): Promise<{ got: Answers; passages: string[] }> => {
    if (!questions && !finalCheck) return { got: {}, passages: [] };
    const passages = questions ? splitPassages(text) : [];
    const decisionQuestions: DecisionQuestions = {};
    if (questions) {
      Object.assign(decisionQuestions, buildQuestions(questions));
      if (passages.length) Object.assign(decisionQuestions, evidenceQuestions(questions, passages.length));
    }
    if (finalCheck) {
      decisionQuestions["verified"] = {
        type: "noul",
        instructions: `Is ALL of this true of the page right now: ${finalCheck}`,
        criteria: {
          true: "Every part of the intended end state is visibly in place",
          false: "Some part of it is missing, or was undone",
        },
      };
    }
    const { answers: got } = await decide(
      {
        ...(finalCheck ? { intended_end_state: finalCheck } : {}),
        url: obs.url,
        title: obs.title,
        page_text: passages.length ? numberedText(passages) : text,
        elements: rows.map((r, k) => renderRow(r, `e${k + 1}`)),
      },
      decisionQuestions,
    );
    return { got, passages };
  };

  let { got, passages } = await ask(page?.text ?? obs.excerpt);
  // Still unsure after exploring: add the next-best regions and ask once more,
  // keeping whichever reading answered more surely.
  if (
    graph &&
    page?.exploration &&
    questions &&
    questions.some((q) => (got[q.key]?.confidence ?? 0) < cfg.minConfidence)
  ) {
    const wider = await rethink(decide, graph, page, readOpts);
    if (wider) {
      const again = await ask(wider.text);
      if (meanConfidence(again.got, questions) > meanConfidence(got, questions)) {
        page = wider;
        ({ got, passages } = again);
      }
    }
  }

  let answers: Record<string, CompactAnswer | null> | null = null;
  if (questions) {
    answers = {};
    for (const q of questions) {
      const answer = compactAnswer(got[q.key]);
      if (answer && passages.length) {
        const quote = pickEvidence(got[q.key + EVIDENCE_SUFFIX], passages);
        if (quote) answer.evidence = quote;
      }
      answers[q.key] = answer;
    }
  }
  if (fields.length) {
    answers ??= {};
    try {
      const source = page?.text ?? obs.visibleText?.slice(0, ANSWER_TEXT_CHARS) ?? obs.excerpt;
      const result = await decide(source, buildQuestions(fields));
      for (const field of fields) answers[field.key] = compactAnswer(result.answers[field.key]);
      await recoverNumbers(decide, source, fields, answers);
    } catch (err) {
      for (const field of fields) answers[field.key] = { error: errorMessage(err) };
    }
  }
  for (const q of counts) {
    answers ??= {};
    answers[q.key] = {
      method: "observed_elements",
      scope: "current_snapshot",
      value: new Set(obs.allRows.filter((r) => r.role === q.role).map((r) => r.ref)).size,
      truncated: obs.truncated,
      ...(obs.truncated ? { warning: "Partial snapshot. Count may be incomplete." } : {}),
    };
  }
  const verified = finalCheck ? (got["verified"]?.noul ?? 0) : null;
  trace.step({
    i: ++ctx.decisionNo,
    ...(leg ? { leg } : {}),
    final_check: finalCheck,
    verified,
    answers,
    url: obs.url,
    ...(page ? { explore: traceOf(page) } : {}),
  });
  return { answers, verified, obs, coverage: page?.coverage ?? null };
}

/** The full loop over one or more subgoals. */
export async function navigate(
  callTool: CallTool,
  client: DecisionClient,
  cfg: DecisionConfig,
  args: NavigateInput,
): Promise<NavigateResult> {
  const { tabId, values = {}, start_url: startUrl, allow_sensitive: allowSensitive = false } = args;
  const questions = Array.isArray(args.questions) && args.questions.length ? args.questions : null;
  const finalCheck = args.final_check ?? args.finalCheck ?? null;
  // No goal and no legs: only answer the questions about the page as it is.
  // It used to take a "stay on this page; do nothing" leg to get there.
  const questionsOnly = !args.goal && !(Array.isArray(args.subgoals) && args.subgoals.length);
  if (questionsOnly && !questions && !finalCheck) {
    return { status: "error", reason: "Nothing to do: give a goal, subgoals, or questions about the current page." };
  }

  // Refused before anything is opened or clicked.
  const questionsProblem = (list: PageQuestion[]) =>
    questionsError(list) ??
    (list.some((q) => q.key === "verified")
      ? 'Question key "verified" is reserved for final_check; use another name.'
      : null);
  if (questions) {
    const qErr = questionsProblem(questions);
    if (qErr) return { status: "error", reason: qErr };
  }

  if (args.assertions && (!args.goal || args.subgoals?.length))
    return { status: "error", reason: "Put assertions on each subgoal or use a single goal." };
  const offset = args.subgoalOffset ?? 0;
  const subgoals = questionsOnly ? [] : normalizeSubgoals(args);
  for (const [idx, sub] of subgoals.entries()) {
    if (sub.capture_scroll_panel && (!sub.capture || sub.capture_full_page))
      return { status: "error", reason: "capture_scroll_panel requires capture and excludes capture_full_page" };
    if (sub.capture_full_page && !sub.capture) return { status: "error", reason: "capture_full_page requires capture" };
    const qErr = sub.questions ? questionsProblem(sub.questions) : null;
    if (qErr) return { status: "error", reason: `Subgoal ${offset + idx + 1}: ${qErr}` };
  }
  // max_steps bounds each subgoal so one runaway leg cannot eat the whole call;
  // max_ms and the spend cap bound the call as a whole.
  const maxSteps = Math.min(args.max_steps ?? cfg.maxSteps, cfg.maxSteps);
  const maxMs = args.max_ms ?? cfg.maxMs;
  const metrics = (callTool as CallTool & { metrics?: Record<string, unknown> }).metrics;
  const budget = boundedRun(callTool, client, maxMs);
  callTool = budget.call;
  client = budget.client;
  const minConfidence = args.min_confidence ?? cfg.minConfidence;
  const runCfg = { ...cfg, minConfidence };

  const trace = createTrace(cfg.tracesDir, {
    goal: questionsOnly ? "(questions only)" : subgoals.map((s) => s.goal).join(" → "),
    subgoals: subgoals.map((s) => ({ goal: s.goal, success_criteria: s.successCriteria })),
    tab_id: tabId,
    model: cfg.model,
    max_steps: maxSteps,
    max_ms: maxMs,
    min_confidence: minConfidence,
    allow_sensitive: allowSensitive,
    value_keys: Object.keys(values),
  });

  const startedAt = Date.now();
  const ctx: RunContext = {
    obs: null,
    deadline: budget.deadline,
    timing: () => ({
      ...budget.timing(),
      ...Object.fromEntries(
        ["snapshot_retries", "snapshot_ms", "target_validation_ms", "action_ms", "capture_ms", "browser_timeouts"].map(
          (k) => [k, Number(metrics?.[k] ?? 0)],
        ),
      ),
    }),
    decisionNo: 0,
    actionNo: 0,
    explore: args.explore ?? "auto",
  };
  const legs: LegSummary[] = [];
  const allSteps: ActionStep[] = [];
  let status = "done";
  let reason: string | null = null;
  // Set when a leg stops the run: what is in the way, and the legs after it,
  // echoed verbatim so the caller can re-call with [fix-up legs, ...remaining].
  let blockers: Blockers | null = null;
  let remaining: SubgoalInput[] | null = null;
  let stoppedLeg: Subgoal | null = null;
  let answers: Record<string, CompactAnswer | null> | null = null;
  let answersNote: string | null = null;
  let coverage: Coverage | null = null;

  const finish = (): NavigateResult => {
    if (budget.expired()) {
      status = "limit_reached";
      reason = "Time limit reached. Verify the page before resuming.";
    }
    const obs = ctx.obs;
    // A truncated observation is a real possible cause of "nothing here can
    // help": read_page hit its own character cap, so rows were dropped before
    // the prefilter could even rank them. Saying so turns a confidently wrong
    // answer into a legible one — an Octopus article yields 1,412 rows and
    // truncates, and this was only ever recorded in the trace.
    if (status !== "done" && obs?.truncated) {
      reason = `${reason ?? "Stopped."} NOTE: the page was too large to read in full (read_page truncated it), so some controls were never observed and could not be chosen. Try a narrower start_url, or scroll to the relevant part first.`;
    }
    // wall ≈ decision + browser + settle. settle is time spent deliberately
    // waiting for the page, which neither of the other two counts.
    const usage: TraceUsage = {
      ...client.totals,
      ...budget.timing(),
      ...metrics,
      recovery_count: legs.reduce((n, leg) => n + (leg.recovered?.length ?? 0), 0),
      wall_ms: Date.now() - startedAt,
    };
    if (!cfg.tracesDir) delete usage.cli_batches;
    const out: NavigateResult = {
      status,
      steps: allSteps,
      subgoals: legs,
      final_url: obs?.url ?? "",
      final_title: obs?.title ?? "",
      reason,
      // The final page, so the caller can carry on without spending a turn on
      // read_page just to find out where the loop left the tab.
      ...(answers ? { answers } : {}),
      ...(answersNote ? { answers_note: answersNote } : {}),
      ...(answers && coverage ? { coverage } : {}),
      ...(blockers ? { blockers } : {}),
      ...(remaining ? { remaining_subgoals: remaining } : {}),
      page_excerpt: obs
        ? {
            url: obs.url,
            title: obs.title,
            text: obs.excerpt.slice(0, EXCERPT_RETURN_CHARS),
            // Rendered by ref, not e-id: these are what the caller acts on if it
            // has to take a step itself. More of them when it will.
            interactive: handbackRows(obs, stoppedLeg, status === "done" ? 40 : 80),
          }
        : null,
      usage,
      run_id: trace.runId,
    };
    trace.finish(
      { status, reason, final_url: out.final_url, subgoals: legs.map((l) => ({ goal: l.goal, status: l.status })) },
      usage,
    );
    return out;
  };

  // Only the caller navigates. `navigate` is not in the action space, so this is
  // the single point at which the loop can change the URL, and it happens
  // before any decision call.
  if (
    startUrl &&
    (!URL.canParse(startUrl) || !/^https?:/.test(new URL(startUrl).protocol) || !domainAllowed(startUrl, cfg))
  ) {
    status = "blocked";
    reason = "Starting URL outside the permitted domains.";
    return finish();
  }
  if (startUrl) {
    const res = await callTool("navigate", {
      url: startUrl,
      tabId,
      ...(subgoals[0]?.viewport ? { viewport: subgoals[0].viewport } : {}),
    });
    if (isToolError(res)) {
      status = "blocked";
      reason = resultText(res);
      return finish();
    }
    // Let the initial document settle before its first observation.
    await callTool("browser_settle", { tabId, expect: "quiet", readNext: !!subgoals.length });
  }

  const continueOnFailure = Boolean(args.continue_on_failure ?? args.continueOnFailure);

  let carry: Carry | null = null;
  const skipped: Array<{ i: number; goal: string | undefined; status: string; reason: string | null }> = [];
  let stopped = false;
  for (const [idx, sub] of subgoals.entries()) {
    if (sub.viewport && !(idx === 0 && startUrl)) {
      carry = null;
      ctx.obs = null;
      const resize = await callTool("browser_viewport", { ...sub.viewport });
      if (isToolError(resize)) {
        status = "needs_help";
        reason = resultText(resize);
        legs.push({ i: offset + idx + 1, goal: sub.goal, status, steps: [], reason });
        return finish();
      }
      await callTool("browser_settle", { expect: "dom", timeoutMs: 250, readNext: true });
    }
    const leg = await runSubgoal(
      callTool,
      client,
      runCfg,
      sub,
      {
        tabId,
        allowSensitive,
        maxSteps,
        trace,
        next: subgoals[idx + 1]?.viewport ? null : (subgoals[idx + 1] ?? null),
        carry,
      },
      ctx,
    );
    carry = leg.carry ?? null;
    // A leg that fails but may be skipped is recorded and passed over; the next
    // leg starts from wherever this one left the page. Running out of time or
    // budget, or losing the page, stops every leg alike, so those never skip.
    const skip = leg.status !== "done" && !leg.fatal && (sub.optional ?? continueOnFailure);
    const summary: LegSummary = {
      i: offset + idx + 1,
      goal: sub.goal,
      status: leg.status,
      steps: leg.steps,
      reason: leg.reason,
      ...(leg.completion_conflict ? { completion_conflict: leg.completion_conflict } : {}),
      ...(leg.alternatives ? { alternatives: leg.alternatives } : {}),
      ...(leg.blockers ? { blockers: leg.blockers } : {}),
      ...(leg.recovered?.length ? { recovered: leg.recovered } : {}),
      ...(skip ? { skipped: true } : {}),
    };
    if (leg.status === "done" && sub.capture) {
      const shot = await callTool("browser_capture", {
        name: sub.capture,
        index: offset + idx + 1,
        url: ctx.obs?.url,
        panel: sub.capture_scroll_panel,
        full: sub.capture_full_page,
      });
      if (isToolError(shot)) {
        summary.status = leg.status = "needs_help";
        summary.reason = leg.reason = resultText(shot);
        leg.fatal = true;
      } else {
        summary.screenshot = resultText(shot);
        if (sub.capture_scroll_panel && idx + 1 < subgoals.length) {
          carry = null;
          ctx.obs = null;
        }
        if (typeof shot === "object" && shot.capture_warning) summary.capture_warning = shot.capture_warning;
      }
    }
    legs.push(summary);
    allSteps.push(...leg.steps);
    // The leg's own checks, on the page it ended on. A test plan is a run of
    // "do this, then check that", and with checks only at the end of a run
    // every check cost a call of its own: ten calls for one plan in the run
    // that motivated this. Not asked of a skipped leg, whose page is whatever
    // an earlier leg left. The step observation is kept, not replaced, so the
    // next leg's carried decision still applies.
    if (sub.questions && leg.status !== "done" && (sub.assertions?.length || leg.completion_conflict))
      summary.answers_note = "Skipped questions because the destination was not verified.";
    if (sub.questions && !summary.answers_note && !skip && !leg.fatal && !budget.expired()) {
      try {
        const got = await answerOnPage(callTool, client, runCfg, ctx, trace, tabId, {
          questions: sub.questions,
          verifiedLeg: sub,
          finalCheck: null,
          leg: offset + idx + 1,
        });
        if (got.answers) summary.answers = got.answers;
        if (got.answers && got.coverage) summary.coverage = got.coverage;
        if (leg.status !== "done") summary.answers_note = "Answered about the page where this leg stopped.";
      } catch (err) {
        summary.reason = `${summary.reason ? `${summary.reason} ` : ""}Its questions could not be answered: ${errorMessage(err)}`;
      }
    }
    status = leg.status;
    reason = leg.reason;
    if (skip) {
      skipped.push({ i: offset + idx + 1, goal: sub.goal, status: leg.status, reason: leg.reason });
      continue;
    }
    // Stop at the first leg that does not finish, and say which one it was so
    // The caller knows where to pick the task back up.
    if (leg.status !== "done") {
      if (offset + subgoals.length > 1) {
        reason = `Subgoal ${offset + idx + 1} of ${offset + subgoals.length} ("${sub.goal}") stopped: ${leg.reason}`;
      }
      stoppedLeg = sub;
      blockers = leg.blockers ?? null;
      if (Array.isArray(args.subgoals) && idx + 1 < args.subgoals.length) {
        remaining = args.subgoals.slice(idx + 1);
      }
      stopped = true;
      break;
    }
  }

  // Every leg ran, but some were skipped. `partial` says the run went the whole
  // way; the reason lists exactly which legs the caller still owes.
  if (!stopped && skipped.length) {
    const list = skipped.map((s) => `${s.i} ("${s.goal}"): ${s.status} — ${s.reason}`).join("; ");
    if (skipped.length === subgoals.length) {
      status = skipped[0]?.status ?? status;
      reason = `No subgoal finished. Skipped ${list}`;
    } else {
      status = "partial";
      reason = `${subgoals.length - skipped.length} of ${subgoals.length} subgoals finished. Skipped ${list}`;
    }
  } else if (!stopped) {
    status = "done";
    reason = null;
  } else if (skipped.length) {
    reason += ` Earlier legs skipped: ${skipped.map((s) => `${s.i} ("${s.goal}")`).join(", ")}.`;
  }

  // Every leg reported done — but a per-leg check only ever asked "is THIS leg
  // finished", on the page as it stood at the time. It cannot notice a setting
  // from leg 2 being silently reset by leg 7, which is exactly what the audited
  // app does: turning on "Group by week" resets the chart style a previous
  // leg had just set. One question against the whole intended end state is the
  // only thing that catches it.
  //
  // The caller's judgments ride in the same request. They are how a task ends
  // in verification without the caller reading the page: "is the Enable switch
  // off?" was thirteen manual calls in the audited run. final_check only
  // judges a run that claims to be done. Skip questions on an unverified destination.
  const checkEnd = status === "done" ? finalCheck : null;
  if (
    questions &&
    status !== "done" &&
    (subgoals.at(-1)?.assertions?.length || stoppedLeg?.assertions?.length || legs.at(-1)?.completion_conflict)
  )
    answersNote = "Skipped questions because the destination was not verified.";
  if (!budget.expired() && !answersNote && (checkEnd || questions)) {
    try {
      const got = await answerOnPage(callTool, client, runCfg, ctx, trace, tabId, {
        questions,
        finalCheck: checkEnd,
        verifiedLeg: status === "done" ? subgoals.at(-1) : undefined,
      });
      ctx.obs = got.obs;
      answers = got.answers;
      coverage = got.coverage;
      if (status !== "done" && status !== "partial") {
        answersNote = stoppedLeg
          ? `Answered about the page where subgoal ${subgoals.indexOf(stoppedLeg) + 1} stopped, not the page the run was meant to reach.`
          : "Answered about the page the run stopped on, not the page it was meant to reach.";
      }
      const p = got.verified;
      if (checkEnd && (p === null || !Number.isFinite(p) || p <= 0.5)) {
        status = "needs_help";
        reason = `Every subgoal finished, but the final check did not hold (p=${p?.toFixed(2)}): ${checkEnd}. Something set earlier was probably undone by a later step — inspect the page before treating this as done.`;
      }
    } catch (err) {
      if (checkEnd) {
        status = "needs_help";
        reason = `Every subgoal finished, but the final check could not be run: ${errorMessage(err)}`;
      } else {
        reason = `${reason ? `${reason} ` : ""}The questions could not be answered: ${errorMessage(err)}`;
      }
    }
  }

  return finish();
}

async function settle(callTool: CallTool, tabId: number, args: Record<string, unknown>) {
  await callTool("browser_settle", { tabId, ...args });
}

function tokensOf(usage: { input_tokens?: unknown; prompt_tokens?: unknown } | null | undefined): number {
  return Number(usage?.input_tokens ?? usage?.prompt_tokens ?? 0) || 0;
}

async function runCalls(callTool: CallTool, calls: PlannedCall[]): Promise<{ error: string | null }> {
  for (const [name, args] of calls) {
    const res = await callTool(name, args);
    if (isToolError(res)) return { error: resultText(res) };
  }
  return { error: null };
}
