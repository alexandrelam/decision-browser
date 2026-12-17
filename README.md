# decision-browser

Give a decision model a browser goal or a JSON plan. The runner drives a named agent-browser session through the native CLI. Jev via OpenRouter is the default. No MCP server or Chrome extension is required.

## Agent skill

The [decision-browser skill](skills/decision-browser/SKILL.md) teaches a parent agent to write a plan, verify each outcome and resume in the same agent-browser session after a blocker. To use it directly, ask the agent to read the skill file from this checkout. If your client supports skill installation, install the entire `skills/decision-browser` folder and keep the CLI checkout available.

> Use $decision-browser to find North Wind in the public library catalog, check availability and report the author. Stop before placing a hold.

## Try it

Use Node 22.13+ and npm. From this folder, install dependencies with `npm ci`. Keep optional dependencies enabled for the platform binary. If Chrome is missing, run `npx agent-browser install`.

- `npm test` runs the navigator and adapter tests without a browser or key.
- `npm run smoke` uses a local fixture and real browser without a key.
- `npm run live` runs [this two-leg plan](examples/plan.json) against that fixture through OpenRouter. It checks the final URL, sets a $0.02 decision budget and closes its isolated session.

For the default provider, set `OPENROUTER_API_KEY` in the environment. If the Windows user variable is set but the current shell predates it, refresh just that variable in PowerShell.

```powershell
$env:OPENROUTER_API_KEY = [Environment]::GetEnvironmentVariable('OPENROUTER_API_KEY','User')
npm run live
```

## Choose a decision model

Run `npm run demo` to exercise the full browser loop locally with the [deterministic fixture adapter](examples/fixture.mjs). It uses no key and only understands the test site.

For OpenRouter Decisions, use `--model ID` or `DECISION_MODEL`. For another compatible service, provide the base URL without the final `/decisions` path. The client sends a POST with `{model, state, questions}`. Custom endpoints use only `DECISION_API_KEY` when set. HTTPS is required outside loopback. You can also set `DECISION_BASE_URL`.

```sh
node --experimental-strip-types src/cli.ts --endpoint http://localhost:9000/v1 --model my-model --url https://example.com --goal "Check the heading"
```

For a different API or local model, use `--adapter ./my-adapter.mjs --model my-model` instead of an endpoint. Only load trusted code. The adapter runs inside Node with access to the environment. Export an async `decide({model, state, questions}, {signal})` function that translates the request and returns `{answers, model, usage:{cost, input_tokens}}`. Budget tracking depends on accurate USD cost reporting.

Each question has instructions, criteria and a type. Return answers keyed by the same identifiers, including any speculative `next_` questions. For `choice` return `{choice, confidence}` using an offered key. For `noul` return `{noul: probability}` between 0 and 1. For `score` return `{score, confidence}`. Include sensitivity probabilities for proposed operations. See [the client contract](src/core/client.ts).

The legacy key `JEV_OPENROUTER_API_KEY` still works. Existing `JEV_*` loop settings remain fallbacks for `DECISION_*`. Timing is now reported as `decision_ms`. Use `--session jev-runner` to access a session started under the old default.

## Run a goal

```sh
node --experimental-strip-types src/cli.ts --session docs --url https://example.com --goal "Check the page heading" --success "Example Domain is visible"
node --experimental-strip-types src/cli.ts --session docs --decide --goal "Open the Learn more link"
node --experimental-strip-types src/cli.ts --session docs --close
```

The first command opens a page. The second proposes one step without acting. A session stays open for inspection or intervention until closed. Use a unique session per concurrent task. The default name is `decision-browser`. To inspect the same session manually use `npx agent-browser --session docs snapshot -i` before closing it.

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

Use a leg's own `values` to replace the shared values. A leg with `optional: true` may be skipped. See [the input schema](src/core/tools.ts) for questions and final checks. Sensitive actions are gated by default. Keep `allow_sensitive` off unless you intend to authorize sensitive actions across the run. The gate is heuristic.

Read JSON on stdout and diagnostics on stderr. Navigation exits 0 for done, 2 for handoff or partial completion and 1 for errors. Inspect `reason`, `steps`, `page_excerpt` and `usage`. After resolving the stopped leg manually, pass `remaining_subgoals` as the new plan's `subgoals` on the same session, retaining any shared values. These are the legs **after** the stopped one. If it still needs work, include it again. Omit the original start URL when resuming.

## Boundaries

- The default model is `~typesafe/jev-latest`. Configure `DECISION_MODEL`, `DECISION_MAX_STEPS` (20 per leg), `DECISION_MAX_MS` (60000 per run), `DECISION_BUDGET_USD` (0.50 per run) and `DECISION_MIN_CONFIDENCE` (0.6). Time and spend checks cannot interrupt every in-flight operation.
- URLs, labels, page excerpts and potentially form data go to the selected provider or adapter. Use non-sensitive pages and values. Comma-separated `DECISION_ALLOWED_DOMAINS` and `DECISION_BLOCKED_DOMAINS` restrict decisions, not browser network traffic. Treat plans as trusted input. Detailed traces are off unless you pass `--trace`. Keep output and traces private.
- [The adapter](src/browser.ts) uses JSON batches over stdin. It refreshes the snapshot and checks the URL, reference, role, name and heading before target actions. Identical controls and changes between checking and acting can still cause mistakes. It supports clicks, text, Enter, native selection, scroll and waits. It uses short waits and re-observation instead of extension events. Region maps, multi-tab orchestration and the standalone bulk assessment tool are outside this version.
- [The navigator](src/core/navigator.ts) retains the upstream subgoal loop, shortlisting, validation, recovery, verification and handoffs. Its internal browser callback is implemented locally. The numeric tab ID is a placeholder for one active session.

## Provenance

Adapted from [alexandrelam/open-claude-in-chrome-jev at 3c96a28](https://github.com/alexandrelam/open-claude-in-chrome-jev/tree/3c96a287cb79863beb521a3af9cceba7960c92f7/host), including the Jev modules, supporting text and error helpers and navigator tests. The schema was trimmed to navigation, trace persistence made optional and provider diagnostics updated. This project carries the upstream [PolyForm Noncommercial 1.0.0 license](LICENSE). The CLI adapter was written for this project, inspired by [forvela/jev-agent-browser](https://github.com/forvela/jev-agent-browser).
