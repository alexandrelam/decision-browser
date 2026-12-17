import { z } from "zod";



// One question Claude asks Jev, shared by jev_assess (per item) and
// jev_navigate (about the page the run ends on).
const QUESTION = z.object({
  key: z.string().describe("Short identifier used in the results, e.g. good_deal."),
  type: z.enum(["yes_no", "choice", "score"]),
  question: z.string().describe("The question, stated fully — Jev sees nothing else of your intent."),
  yes: z.string().optional().describe("yes_no: what counts as yes. Default 'Yes'."),
  no: z.string().optional().describe("yes_no: what counts as no. Default 'No'."),
  options: z.record(z.string()).optional().describe("choice: {key: description}, at least two."),
  scale: z
    .array(z.string())
    .optional()
    .describe("score: ordered labels, low to high, e.g. ['Poor','Fair','Good','Great']."),
});

const EXPLORE = z
  .enum(["auto", "always", "never"])
  .optional()
  .describe(
    "How a page too long for one Jev request is read. auto (default): read whole when it fits, else explored — the page is mapped into regions (sections, cards, panels), Jev scores them, opens the promising ones and answers from those, or from the passages it picked out of them; unsure answers get one wider look. The answer then carries `coverage` (regions and characters read of the total). always: explore even a short page. never: the old single read, cut at the length limit.",
  );

const FILL_DEFAULTS =
  "Where a choice field (select, combobox, radio, checkbox) has no value in `values`, any valid option is acceptable and Jev picks the first real one. Never applies to free-text fields, which still return needs_value. Use it for forms whose choices you don't care about, e.g. test data.";

const NAVIGATE_SHAPE = {
  goal: z
    .string()
    .optional()
    .describe(
      'A single subgoal in natural language, e.g. "open the most recent invoice". Use this or `subgoals`, not both. Leave both out to only answer `questions` about the page as it is.',
    ),
  subgoals: z
    .array(
      z.object({
        goal: z.string().describe("This leg's objective."),
        success_criteria: z.string().describe("Observable condition that means this leg is finished."),
        values: z.record(z.string()).optional().describe("Text for this leg's fields, as {label: value}."),
        fill_defaults: z.boolean().optional().describe(`This leg only. ${FILL_DEFAULTS}`),
        optional: z
          .boolean()
          .optional()
          .describe(
            "If this leg fails, skip it and run the next one from wherever the page was left. Use for legs nothing later depends on, like dismissing a banner. Overrides continue_on_failure for this leg.",
          ),
        questions: z
          .array(QUESTION)
          .optional()
          .describe(
            "Checks for the page this leg ends on, answered as soon as it is done and returned under this leg's `answers`, each with its evidence. Use them to verify every step of a test plan in one call: 'open Details' then 'is the order list shown?', 'go back' then 'is the draft kept?'. Keys only need to be unique within the leg.",
          ),
      }),
    )
    .optional()
    .describe(
      "Several subgoals run in sequence in ONE call — prefer this for any multi-part task, and put as much of the plan in it as you can write without seeing the pages, since it collapses what would be several of your turns into one. Each leg starts from the page the previous one left. The run stops at the first leg that does not finish (unless it is optional), and `reason` names which, so you can take that step yourself and call again with the rest.",
    ),
  continue_on_failure: z
    .boolean()
    .optional()
    .describe(
      "Treat every leg as optional: a leg that fails is skipped and the run continues, returning status partial with the skipped legs listed. Only for independent legs — a later leg that needs an earlier one's page will then start from the wrong place. Running out of time or budget still stops the run. Default false.",
    ),
  tabId: z.number().describe("Internal session ID."),
  success_criteria: z
    .string()
    .optional()
    .describe(
      'Observable condition for `goal`, e.g. "an invoice detail page with a total is shown". Checked on every step. Prefer criteria about WHERE you are over criteria about page content — "the revision history view is open" reads far more reliably than "a list of revisions with dates is shown", because the check sees the page\'s controls plus a short text excerpt rather than the full body (use `questions` for content: they read the whole page). When the app puts state in the URL, say so as key=value ("new=true in the URL"): that part is checked exactly. Required with `goal`; use the per-leg field inside `subgoals` instead.',
    ),
  values: z
    .record(z.string())
    .optional()
    .describe(
      "Text you supply for any field that has to be filled, as {label: value}. Jev picks which value belongs in which field but never invents one — if a field needs a value you did not provide, the call returns needs_value.",
    ),
  fill_defaults: z.boolean().optional().describe(`Every leg, unless a leg sets its own. ${FILL_DEFAULTS}`),
  questions: z
    .array(QUESTION)
    .optional()
    .describe(
      'Your questions about the page the run ends on, answered by Jev once every leg has finished (in the same request as final_check), and returned under `answers` as probabilities, each with `evidence`: the passage of the page it rests on, quoted verbatim. Use them for verification — "is the Enable switch off?", "does the list show the new item?" — instead of taking a screenshot or reading the page yourself. When a leg stops the run they are still answered, about the page it stopped on, and `answers_note` says so. With no `goal` or `subgoals`, the call only answers these about the current page.',
    ),
  start_url: z.string().optional().describe("Navigate here before the first step. The loop itself can never navigate."),
  final_check: z
    .string()
    .optional()
    .describe(
      "One sentence describing the WHOLE intended end state, checked once after every subgoal has finished. Worth setting whenever later steps can undo earlier ones — some forms reset a section's style when a toggle changes, and a per-step check cannot see that because it only ever asks whether the current step is done. Costs one extra request.",
    ),
  max_steps: z.number().optional().describe("Maximum browser actions per subgoal (default 20, hard cap 50)."),
  max_ms: z
    .number()
    .optional()
    .describe(
      "Wall-clock budget in milliseconds for the whole call, across every subgoal (default 60000). Raise it for a long chain of subgoals — the default is sized for a few.",
    ),
  min_confidence: z
    .number()
    .optional()
    .describe(
      "Minimum decision confidence, 0..1 (default 0.6). Below this the loop hands back with needs_help rather than guessing.",
    ),
  allow_sensitive: z
    .boolean()
    .optional()
    .describe(
      "Permit actions that look destructive or irreversible (pay, delete, send, publish, submit). Default false, which stops and asks instead. Only set this when the user has asked for that specific action.",
    ),
  explore: EXPLORE.describe(
    `${EXPLORE.description} For steps: when Jev is unsure or sees nothing that helps on screen, it maps the whole page and decides again with the controls of the regions the goal is about, on screen or not, before handing back.`,
  ),
} satisfies z.ZodRawShape;

export const planSchema = z.object(NAVIGATE_SHAPE).strict();
export type NavigateArgs = z.infer<typeof planSchema>;
export type SubgoalArgs = NonNullable<NavigateArgs["subgoals"]>[number];
export type DecideArgs = NavigateArgs & {goal:string; success_criteria:string};
