# CLI reference

[Project overview](../README.md) · [Decision loop](README.md) · [Research walkthrough](research.md)

## Setup

Use Node 22.13+ and npm. From the repository root, install dependencies with `npm ci`. Keep optional dependencies enabled for the platform binary. If Chrome is missing, run `npx agent-browser install`.

### Compiled command

Run `npm run build` once after installation and after source changes. The command `node dist/cli.js` uses compiled JavaScript. Optionally run `npm link` from this checkout to expose `decision-browser` on your PATH. Keep the checkout and its dependencies in place. The package is private. All examples using `node --experimental-strip-types src/cli.ts` also work with the compiled command. Relative paths resolve from your working directory.

- `npm test` runs the navigator and adapter tests without a browser or key.
- `npm run smoke` uses a local fixture and real browser without a key.
- `npm run live` runs [this two-leg plan](../examples/plan.json) against that fixture through OpenRouter. It checks the final URL, sets a $0.02 decision budget and closes its isolated session.

For the default provider, set `OPENROUTER_API_KEY` in the environment. If the Windows user variable is set but the current shell predates it, refresh just that variable in PowerShell.

```powershell
$env:OPENROUTER_API_KEY = [Environment]::GetEnvironmentVariable('OPENROUTER_API_KEY','User')
npm run live
```

## Development

Run `npm ci` after cloning to install dependencies and activate the Husky pre-commit hook. Before each commit, the hook runs `npm run check` across the working tree, including unstaged changes. It blocks the commit if any check fails. It never rewrites or stages files. Browser smoke tests and paid live runs stay separate.

Run `npm run check` to check lint rules, formatting, strict TypeScript and offline tests. Use `npm run fix` to apply safe Oxlint fixes and format the project with Oxfmt. The individual commands are `npm run lint`, `npm run lint:fix`, `npm run format`, `npm run format:check` and `npm run typecheck`. The formatter covers code and JSON. It skips Markdown, YAML, generated results and the npm lockfile.

## Choose a decision model

Run `npm run demo` to exercise the full browser loop locally with the [deterministic fixture adapter](../examples/fixture.mjs). It uses no key and only understands the test site.

For OpenRouter Decisions v1, use `--model ID` or `DECISION_MODEL`. For another compatible service, provide the base URL without the final `/decisions` path. The client sends a POST with `{model, state, questions}`. Custom endpoints use only `DECISION_API_KEY` when set. HTTPS is required outside loopback. You can also set `DECISION_BASE_URL`.

```sh
node --experimental-strip-types src/cli.ts --endpoint http://localhost:9000/v1 --model my-model --url https://example.com --goal "Check the heading"
```

For a different API or local model, use `--adapter ./my-adapter.mjs --model my-model` instead of an endpoint. Only load trusted code. The adapter runs inside Node with access to the environment. Export an async `decide({model, state, questions}, {signal})` function that translates the request and returns `{answers, model, usage:{cost, input_tokens}}`. Budget tracking depends on accurate USD cost reporting.

Use [typed page questions](research.md#extract-values-from-the-current-page) for text, numbers, dates and lists of strings. With OpenRouter Jev, these send page text separately to `liquid/d1.2` by default. Override with `--extraction-model ID`. The response reports `usage.extraction_model`. For adapters, extraction requests carry plain text state and expect `{type, value}` per field.

Each question has instructions, optional criteria and a type. Return answers keyed by the same identifiers, including any speculative `next_` questions. For `choice` return `{choice, confidence}` using an offered key. For `noul` return `{noul: probability}` between 0 and 1. For `score` return `{score, confidence}`. Include sensitivity probabilities for proposed operations. See [the client contract](../src/core/client.ts).

The legacy key `JEV_OPENROUTER_API_KEY` still works. Existing `JEV_*` loop settings remain fallbacks for `DECISION_*`. Timing is now reported as `decision_ms`. Use `--session jev-runner` to access a session started under the old default.

## Run a goal

```sh
node --experimental-strip-types src/cli.ts --session docs --url https://example.com --goal "Check the page heading" --success "Example Domain is visible"
node --experimental-strip-types src/cli.ts --session docs --decide --goal "Open the Learn more link"
node --experimental-strip-types src/cli.ts --session docs --close
```

The first command opens a page. The second proposes one step without acting. A session stays open for inspection or intervention until closed. Use a unique session per concurrent task. The default name is `decision-browser`. To inspect the same session manually use `npx agent-browser --session docs snapshot -i` before closing it.

## Persistent sandbox and manual sign-in

Omit `--session` for everyday tasks. The default `decision-browser` session uses a dedicated Chrome profile in `~/.decision-browser/profile`. Starting with a URL runs headlessly. Closing with `--close` keeps the profile. Sites control when cookies expire. Use a different session name for disposable or concurrent tasks. Browser attachments use a separate session.

When the CLI detects a sign-in form or verification challenge, it withholds that observation from the model and skips its screenshot. It opens the page visibly in the same profile and returns `needs_help` with `login_required: true` (exit 2). Check `window_opened`, verify the address and sign in yourself. Leave the window open. Resume the unfinished work without a starting URL to keep the current tab.

```sh
node --experimental-strip-types src/cli.ts --url https://example.com/account --goal "Check the account heading"
# After manual sign-in, if needed
node --experimental-strip-types src/cli.ts --goal "Check the account heading"
```

Switching to a visible window restarts Chrome and reopens the URL. A temporary dialog or single-use SSO link may need to be reopened manually. Detection is heuristic and requires a desktop for handoff. Treat the profile as private. Later tasks can access signed-in sites, and ordinary observations may send account content to the configured provider. Keep secrets out of plans and traces.

## Attach to a running browser

With a browser already accepting local CDP connections, pass `--cdp 9222` or its browser WebSocket URL. Use `--auto-connect` only when automatic selection is appropriate. Both modes pin the session. A starting URL opens a dedicated tab when attaching. With no starting URL the CLI works on the bound tab, so verify its identity before sending observations to a provider. You can also add `--pin-tab` to a session that you connected manually.

```sh
node --experimental-strip-types src/cli.ts --session research --cdp 9222 --url https://example.com --goal "Check the heading" --success "Example Domain is visible"
npx --no-install agent-browser --session research get url
```

Some browsers require an approval prompt and a browser-specific endpoint. Treat that endpoint as private. Close only the dedicated tab with `npx --no-install agent-browser --session research tab close TARGET_ID` using the ID printed to stderr. Keep `--close` for disposable sessions. Set `DECISION_BROWSER_BIN` to an absolute native executable path to override the local agent-browser dependency.

## Run a plan

Pass `--plan plan.json` instead of `--goal`. Set `start_url` in the plan or pass `--url` to override it. Omit both to continue in the current session. A plan for a hypothetical catalog might look like this.

```json
{
  "values": {"search": "North Wind"},
  "subgoals": [
    {"goal":"Search the catalog for North Wind","success_criteria":"Search results show North Wind"},
    {"goal":"Open the North Wind book","success_criteria":"The book detail shows its author"}
  ],
  "max_steps": 6,
  "max_ms": 45000,
  "min_confidence": 0.7
}
```

Use a leg's own `values` to replace the shared values. A leg with `optional: true` may be skipped. See [the input schema](../src/core/tools.ts) for questions and final checks. Sensitive actions are gated by default. Keep `allow_sensitive` off unless you intend to authorize sensitive actions across the run. The gate is heuristic.

Read JSON on stdout and diagnostics on stderr. Navigation exits 0 for done, 2 for handoff or partial completion and 1 for errors. Inspect `reason`, `steps`, `page_excerpt` and `usage`. After resolving the stopped leg manually, pass `remaining_subgoals` as the new plan's `subgoals` on the same session, retaining any shared values. These are the legs **after** the stopped one. If it still needs work, include it again. Omit the original start URL when resuming.

## Fast feedback and recovery

Use `--decide --brief` for a proposal with target probabilities and timing. For navigation, `--compact` keeps the full top-level steps and replaces each leg's repeated steps with `step_indices` referencing the global 1-based action numbers. Default JSON stays compatible. Choose either compact or brief. Successful actions below 0.9 confidence can include up to two alternative targets when probabilities are available. Brief mode shows the first. These are review hints, never authorization to replay an action. The probability of a target is distinct from the probability of an operation.

Use `--quiet` to suppress the provider notice only. Page content still goes to the configured provider and errors still reach stderr.

Use `--brief` for compact JSON with one timed line per executed step. Timings include the decision, action and subsequent settling and observation on successful steps. Full JSON includes usage totals. Use `--plan-json` instead of a file for short public plans. Inline arguments can appear in process listings and shell history.

```sh
node --disable-warning=ExperimentalWarning --experimental-strip-types src/cli.ts --plan-json '{"goal":"Open the Collections link in the main navigation"}' --brief
node --experimental-strip-types src/cli.ts --session qa --plan catalog.json --resume 3 --brief
```

Use the original plan and the same session. `--resume 3` starts at the third subgoal without reopening the starting URL. Verify the current tab first. Add `--skip-current` to start at the fourth if you completed the third manually. For an attached session reuse its name and `--pin-tab` without reconnecting. This is a new run with fresh budgets. Keep prior answers separately. The CLI does not need to store a second plan containing your input values.

A model WAIT or uncertain DONE gets a short probe capped at 350 ms of browser-side waiting. On a quiet loaded page it can finish earlier. Another WAIT on the same unchanged page triggers a handoff unless a verified navigation retry is available. A loading document or busy indicator allows up to three consecutive unchanged probes. Browser startup, model calls, snapshots and navigations have separate timings. A slow application without a loading indicator may need a later retry.

For duplicate names specify the role and location, such as the Collections link in the navigation. A close split between same-name click targets can stop the run even above `min_confidence`. Inspect `subgoals[i].alternatives` for target refs, scopes and probabilities when the provider supplies them. Confirm the page is unchanged before acting. Avoid lowering confidence to force an ambiguous action.

## Capture screenshots

Use `--capture-dir PATH` on the original and resumed runs to group named and automatic screenshots in one private folder. The CLI creates it as needed and appends numeric suffixes to avoid overwriting captures. This option only sets the destination. Request captures with a leg's `capture` or the run's `--screenshots`. The default remains a unique folder in `.traces/`.

The first leg's viewport is applied before opening a starting URL. Later viewport changes invalidate the previous observation. A named capture checks the URL and, in the persistent sandbox, checks for a login gate again. Content can still change between verification and capture.

To capture only verified screens, set `capture` on individual subgoals. Each path is returned in `subgoals[i].screenshot` under a unique run directory. Use an alphanumeric first character followed by letters, digits, underscores or hyphens (80 characters total). An explicit capture failure stops the plan. A viewport takes effect before the leg and persists until changed. Run `npm run smoke:form` to exercise this workflow in Chrome with a local adapter.

```json
{
  "subgoals": [
    {
      "goal": "Fill the Book titles textbox with the supplied Book titles text",
      "success_criteria": "Book titles contains the supplied example",
      "values": {"Book titles": "North Wind\nSouth Shore"},
      "assertions": [{"type":"field_equals","role":"textbox","name":"Book titles","value":"North Wind\nSouth Shore"}],
      "viewport": {"width":360,"height":740},
      "capture": "reading-list"
    },
    {
      "goal": "Click Preview",
      "success_criteria": "The reading list preview heading is visible",
      "assertions": [{"type":"element_visible","role":"heading","name":"Reading list preview"}],
      "capture": "preview",
      "capture_full_page": true
    }
  ]
}
```

Match value keys to field labels. The runner provides length, multiline status and exact-match hints for known fields. The page itself may still expose private input. Only use data appropriate for your provider.

### Automatic action screenshots

Add `--screenshots` to a goal or plan to save viewport PNGs in a unique, Git-ignored folder under `.traces/`. For example, with a configured provider, run the [GitHub research plan](research.md).

```sh
node --experimental-strip-types src/cli.ts --session research --plan docs/github-research.json --screenshots
```

The runner captures the first observation and the next observation after each successful click, text entry, selection, Enter or scroll. Waits and repeated reads do not trigger extra images. An action without a subsequent observation may have no image. The JSON `screenshots` array records the operation, observed URL and absolute path or capture error. A capture failure does not retry the action.

Screenshots are local and optional, independent of `--trace`. They add browser time and may include private content such as filled fields. Keep them private. The model still receives text observations only.

Full-page capture covers the document. An independently scrolling panel can still be clipped. Check `subgoals[i].capture_warning` and inspect additional views when needed. Detection is heuristic and the runner leaves panel layout and scroll positions untouched in full-page mode.

For a separate image of the largest fully visible vertical scroll panel, set `"capture":"list","capture_scroll_panel":true` on a leg. Omit `capture_full_page`. The browser scrolls in viewport-sized increments and restores the original position after capture. The CLI stitches up to 24 frames and 24 megapixels locally. Layout changes or no eligible panel can stop the run. Scrolling may trigger lazy loading. Check images for overlays, repeated sticky headers and virtualized rows.

## Deterministic completion

Prefer a destination URL or a unique panel heading for tab navigation. A visible tab label does not prove that the tab is selected. When a check fails, the planner gets its type and relevant control or URL path, without the expected field value. Matching assertions still finish immediately.

When the planner claims success despite a failed check, the runner can make one fresh decision before any interaction. This requires a unique, enabled, unselected tab or navigation link named in the goal with at least 0.9 target probability. A retry must independently authorize a click on the same target under the usual confidence, safety and domain checks. The destination must then pass verification. A failed check after a click never authorizes replaying that click.

Without assertions, initial completion needs a satisfaction probability of at least 0.85. If the proposed operation is DONE, it must also reach 0.85. This extra check applies before any non-wait action. It cannot guarantee that an unverified claim is correct.

A leg's `completion_conflict` records conflicting model evidence separately from executed `steps`. Check the operation distribution, conditional target scores and verification reason. `--decide --brief` includes both `operations` and `targets`. A target score alone cannot authorize an action. Run `npm run smoke:completion` for a local Chrome test with a scripted conflict, numeric fallback and nested scroll panel.

For a single goal or each individual subgoal, use `assertions` to define the complete finish condition. All must match the same observation. Passing checks can finish the leg without an extra decision. A model's completion claim cannot override a failed assertion. Keep `success_criteria` consistent with the assertions since it guides the model. Put any additional semantic requirements in `final_check`.

```json
{
  "goal": "Open the project license",
  "success_criteria": "The project LICENSE file is open and shows the Apache License",
  "assertions": [
    {"type": "url_ends_with", "value": "/blob/main/LICENSE"},
    {"type": "text_contains", "value": "Apache License"}
  ]
}
```

| Type | Fields and semantics |
|---|---|
| `url_equals`, `url_ends_with` | `value` compares the full URL or its suffix |
| `url_param_equals` | `key` and `value` match the first decoded parameter exactly |
| `text_contains` | `value` occurs in the captured rendered text, up to 12,000 characters for a navigation snapshot |
| `element_visible` | Exact `role` and accessible `name` in the interactive snapshot. Offscreen controls can be included |
| `field_equals`, `checked` | Unique `role` and `name` with a string or boolean `value`, respectively |

## Measure local performance

Run `npm run benchmark:performance` for a three-trial comparison on a synthetic library page in an isolated browser. After building, invoke the benchmark directly for other combinations.

```sh
node --experimental-strip-types benchmarks/performance.ts --runs 10
node --experimental-strip-types benchmarks/performance.ts --source --runs 10
node --experimental-strip-types benchmarks/performance.ts --live --runs 3
```

The direct baseline batches known selectors. The fixture runs the decision loop with a deterministic local adapter. Only `--live` adds paid Jev 1.16 calls via OpenRouter, with a reported-spend limit of $0.01 per trial. Each trial starts from a blank page in a warm session. The timed task opens a delayed menu, enters multiline text, previews it and captures a mobile PNG. Independent checks verify the result, dialog state, viewport and PNG width. Untimed checks exercise preview, handoff, resume and filename collisions. Exit 2 flags failed trials.

Compare pass counts before median and nearest-rank P95 times, which include failed trials. Small samples are noisy. Each row reports elapsed milliseconds, browser CLI invocations, model WAIT count and reported USD cost. Runner times include the child process. The direct baseline has no decision runner and no per-action validation. `outside` measures external elapsed time minus the navigation loop.

Browser batches have separate deadlines. Reads get 1.5 seconds, interactions 2 seconds, screenshots 3 seconds and opening a URL 5 seconds. The run budget still applies. A timed-out snapshot gets one fresh read without repeating its settle probe. A named single screenshot can retry once after checking the page again, using a distinct filename because the first write might still complete. Check the browser before resuming an uncertain action. Terminating the CLI process cannot cancel work already accepted by the browser.

For an eligible tab, link or menu button up to 0.05 below the target threshold and at least 0.15 ahead of the runner-up, the runner can ask once about just the current goal. The same target must pass the normal threshold and safety checks. Explicit menu relationships may supply short menu labels to the provider even when the menu is closed. Hidden items are hints only.

Steps show `decision_source` (standalone, combined with next goal, speculative, exploration or recovery). Steps lasting at least two seconds or recording a timeout include `timing`. Use `--trace` to see it on all actions. The browser total includes validation, action, snapshot and capture work. A timed-out combined read includes any unfinished settling time. Look for `browser_timeouts` and `snapshot_retries` in usage. The performance benchmark reports maximum time, success rate and timing distributions for snapshot batches (including any settle probe), action steps and decision time per action with a model call.

Full and compact CLI JSON include `usage` timings. `startup_ms` measures Node startup through module loading, `provider_setup_ms` covers provider initialization, and `ready_ms` measures elapsed time through all setup. `wall_ms` covers navigation. `total_ms` runs from Node startup through completion of the decision or navigation call, excluding final output, login handoff and process shutdown. These numbers overlap. `cli_ms` and `slowest_cli_ms` measure browser batches including browser work. `capture_ms` includes successful captures. Add `--trace` for command names and durations in `usage.cli_batches`. Traces may contain sensitive observations.

## Benchmarks

Run `npm run benchmark` for a deterministic browser fixture with no provider charge. Run [the GitHub task](../benchmarks/plans/github.json) against an approved browser with the following command.

```sh
node --experimental-strip-types benchmarks/runner.ts --case github --cdp 9222 --runs 10 --out results.json
```

You can omit `--cdp` to launch a disposable browser, or set `DECISION_BENCH_CDP` to the browser endpoint. Pin `--model` and `DECISION_MIN_CONFIDENCE` when comparing runs. Other live plans include `github-license`, `github-releases`, `wikipedia` and `huggingface`. Check [the expected pages](../benchmarks/cases/) for site changes before comparing results. Live plans send public page observations to the configured provider and set a $0.02 reported-spend budget per trial.

Each trial uses a fresh pinned tab in the same profile. The timer spans the CLI process, excluding initial page setup and independent verification. Passing requires a done status, exact URL, expected rendered text and any required answer. Exit 2 indicates a failed trial. The report includes all attempted decision costs for completed trials, median and nearest-rank P95 latency, handoffs, false successes and recoveries. Browser timing includes snapshot, target validation and action times. Settling and model calls are timed separately. Setup failures stop the benchmark and preserve previously written trials.

## Boundaries

- The default model is `typesafe/jev-1.16`. To follow new releases automatically, set `DECISION_MODEL=~typesafe/jev-latest`. Configure `DECISION_MODEL`, `DECISION_MAX_STEPS` (20 per leg), `DECISION_MAX_MS` (60000 per run), `DECISION_BUDGET_USD` (0.50 per run) and `DECISION_MIN_CONFIDENCE` (0.6). The step limit counts actions per leg. A final read-only verification can still consume time and tokens. Deadlines signal cancellation to providers and CLI processes. Actions already dispatched may still complete. Check the live page before retrying. Spend caps depend on provider-reported costs and may be exceeded by the last request.
- URLs, labels, page excerpts and potentially form data go to the selected provider or adapter. Use non-sensitive pages and values. Comma-separated `DECISION_ALLOWED_DOMAINS` and `DECISION_BLOCKED_DOMAINS` restrict observations sent for decisions, starting URLs and known link destinations. They cannot prevent redirects or all browser network traffic. Treat plans as trusted input. Detailed traces are off unless you pass `--trace`. Keep output and traces private.
- [The adapter](../src/browser.ts) uses JSON batches over stdin. It refreshes the snapshot and checks the URL, reference, role, name and heading before target actions. Identical controls and changes between checking and acting can still cause mistakes. It supports clicks, text, Enter, native selection, scroll and waits. It observes URL changes and DOM mutations within bounded waits. Region maps, multi-tab orchestration and the standalone bulk assessment tool are outside this version.
- [The navigator](../src/core/navigator.ts) retains the upstream subgoal loop, shortlisting, validation, recovery, verification and handoffs. Its internal browser callback is implemented locally. The numeric tab ID is a placeholder for one active session.
