# How decision-browser works

A parent agent such as Astra can delegate a sequence of browser actions in one call. It specifies what to accomplish, how to recognize success and what to learn along the way. The CLI returns JSON for the parent to review and synthesize.

- [Run a multi-page research plan](research.md) and inspect the answers.
- [Explore proposed features](roadmap.md) for DOM source records, persistence, iteration and conditional steps.
- [Install and configure the CLI](../README.md#try-it) or read the [parent agent skill](../skills/decision-browser/SKILL.md).

## Who does what?

```mermaid
flowchart TD
    A["Parent agent, e.g. Astra"] -->|Plan and permissions| B["decision-browser"]
    B -->|Observation and choices| C["Decision model, e.g. Jev"]
    C -->|Decisions and assessments| B
    B -->|Validated actions| D["agent-browser CLI"]
    D <-->|Commands and page state| E["Browser, e.g. Brave"]
    D -->|Snapshot| B
    B -->|Answers, evidence and status| A
```

**Astra** decides what the user needs, supplies permitted values and interprets the results. **decision-browser** owns the loop, checks proposed actions and tracks budgets. **Jev** is the default decision model through OpenRouter. You can [select another model, compatible endpoint or trusted adapter](../README.md#choose-a-decision-model).

**agent-browser** is a separate CLI installed as a project dependency. The [browser adapter](../src/browser.ts) sends JSON command batches over stdin. Both CLIs can address the same named session, so Astra can inspect or fix a blocker directly. The integration requires neither an MCP server nor a browser extension.

## Choose a task

Run commands from the repository root after installing dependencies. For a local demonstration without a provider key, run `npm run demo`. Live examples send page observations to the configured provider and may incur costs.

| Intent | Input |
|---|---|
| Reach one outcome | `--goal` and `--success`, or a plan with `goal` and `success_criteria` |
| Reach several outcomes in order | `--plan` with an array of `subgoals` |
| Read the current page | A plan with just `questions`, omitting the starting URL |
| Preview a single decision | `--decide --goal` on an existing session, without a starting URL |
| Verify the combined end state | Add `final_check` to a plan |

For example, open a repository and then ask for a proposed next action without executing it.

```sh
node --experimental-strip-types src/cli.ts --session repo-tour --url https://github.com/vercel-labs/agent-browser --goal "Open the project repository" --success "The project file list is visible"
node --experimental-strip-types src/cli.ts --session repo-tour --decide --goal "Open the releases page"
npx --no-install agent-browser --session repo-tour snapshot -i
```

Use `node --experimental-strip-types src/cli.ts --session repo-tour --close` to close this disposable session. For an existing Brave profile, follow the [attachment instructions](../README.md#attach-to-a-running-browser). With `--cdp` and a starting URL the CLI opens a dedicated pinned tab. Close only that tab by its target ID.

## From a plan to a browser action

A **subgoal** describes an outcome. A **step** is one browser action toward it. A single goal uses the same loop as one subgoal. Each subsequent subgoal starts on the page the previous one left open.

```mermaid
flowchart TD
    A[Start subgoal] --> B[Observe page and check limits]
    B --> C{All supplied assertions pass?}
    C -->|Yes| G[Collect subgoal answers]
    C -->|No or none supplied| D[Shortlist controls and ask model]
    D --> E{Completion accepted?}
    E -->|Yes| G
    E -->|No| F{Action passes validation?}
    F -->|Yes| H[Execute and wait for page changes]
    H --> B
    F -->|No| I{Can recover?}
    I -->|Yes| B
    I -->|No| J[Return blocker and progress]
    G --> K{Another subgoal?}
    K -->|Yes| A
    K -->|No| L[Final check and plan questions]
    L --> M[Return JSON]
```

1. **Observe.** Read the URL, page text and interactive controls. Shortlist likely targets using the current goal. Large pages can be truncated.
2. **Decide.** The [navigation prompt](../src/prompts/navigation.ts) asks whether the goal is satisfied, which operation and target to choose, and whether the action looks sensitive. For example, the model can select the Releases link from the observed controls. Sometimes the same request also asks for the next subgoal's first decision, which the runner can reuse if valid.
3. **Validate.** Check confidence, inputs, permissions and known destinations. Before acting on an element, refresh its context to catch stale references. The runner can retry recoverable failures or hand control back.
4. **Execute.** The adapter supports clicking, entering supplied text, pressing Enter, selecting native options, scrolling and waiting. It waits for URL and DOM changes to settle within bounds, then observes again.
5. **Verify and collect.** If supplied, [assertions](../README.md#deterministic-completion) define the entire completion condition. All must pass on one observation. They can finish a subgoal without a model call and the model cannot override a failure. Otherwise the runner evaluates the model's completion judgment. Questions collect information independently. A final check can catch a later action undoing an earlier one.

See the [navigator](../src/core/navigator.ts) and [plan schema](../src/core/tools.ts) for the implementation.

## Controls and limits

- Supply exact field text in `values`. A subgoal's map replaces the shared map. Use `fill_defaults` only when any valid choice is acceptable. Missing text can trigger `needs_value`.
- Use `optional: true` for independent subgoals or `continue_on_failure` for a plan of independent outcomes. A skip leaves the browser where the failed step stopped. Fatal errors and exhausted budgets still stop the run.
- Defaults are 20 actions per subgoal, 60 seconds and $0.50 reported spend per run, and 0.6 minimum decision confidence. Final verification can consume time and tokens after the last action. The last request can exceed the spend limit.
- Keep `allow_sensitive` disabled for research. The gate is heuristic. Domain filters cannot prevent every redirect or network request. Keep secrets and private page data away from external providers, including during previews.
- The runner follows a fixed sequence in one tab. Astra can split the work into calls when the next goal depends on a finding. See [handoff and recovery](research.md#handoff-and-recovery).
