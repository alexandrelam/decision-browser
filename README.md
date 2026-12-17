# jev-runner

Give Jev a browser goal or a JSON plan. The runner calls OpenRouter for decisions and drives a named agent-browser session through the native CLI. No MCP server or Chrome extension is required.

## Try it

Use Node 22.13+ and npm. From this folder, install dependencies with `npm ci`. Keep optional dependencies enabled for the platform binary. If Chrome is missing, run `npx agent-browser install`.

- `npm test` runs the navigator and adapter tests without a browser or key.
- `npm run smoke` uses a local fixture and real browser without a key.
- `npm run live` runs [this two-leg plan](examples/plan.json) against that fixture through OpenRouter. It checks the final URL, sets a $0.02 decision budget and closes its isolated session.

Set either `OPENROUTER_API_KEY` or `JEV_OPENROUTER_API_KEY` in the environment. The first takes precedence. If the Windows user variable is set but the current shell predates it, refresh just that variable in PowerShell.

```powershell
$env:JEV_OPENROUTER_API_KEY = [Environment]::GetEnvironmentVariable('JEV_OPENROUTER_API_KEY','User')
npm run live
```

## Run a goal

```sh
node --experimental-strip-types src/cli.ts --session docs --url https://example.com --goal "Check the page heading" --success "Example Domain is visible"
node --experimental-strip-types src/cli.ts --session docs --decide --goal "Open the Learn more link"
node --experimental-strip-types src/cli.ts --session docs --close
```

The first command opens a page. The second proposes one step without acting. A session stays open for inspection or intervention until closed. Use a unique session per concurrent task. The default name is `jev-runner`. To inspect the same session manually use `npx agent-browser --session docs snapshot -i` before closing it.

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

Use a leg's own `values` to replace the shared values. A leg with `optional: true` may be skipped. See [the input schema](src/jev/tools.ts) for questions and final checks. Sensitive actions are gated by default. Keep `allow_sensitive` off unless you intend to authorize sensitive actions across the run. The gate is heuristic.

Read JSON on stdout and diagnostics on stderr. Navigation exits 0 for done, 2 for handoff or partial completion and 1 for errors. Inspect `reason`, `steps`, `page_excerpt` and `usage`. After resolving the stopped leg manually, pass `remaining_subgoals` as the new plan's `subgoals` on the same session, retaining any shared values. These are the legs **after** the stopped one. If it still needs work, include it again. Omit the original start URL when resuming.

## Boundaries

- The default model is `~typesafe/jev-latest`. Configure `JEV_MODEL`, `JEV_MAX_STEPS` (20 per leg), `JEV_MAX_MS` (60000 per run), `JEV_BUDGET_USD` (0.50 per run) and `JEV_MIN_CONFIDENCE` (0.6). Time and spend checks cannot interrupt every in-flight operation.
- URLs, labels, page excerpts and potentially form data go to OpenRouter. Use non-sensitive pages and values. Comma-separated `JEV_ALLOWED_DOMAINS` and `JEV_BLOCKED_DOMAINS` restrict decisions, not browser network traffic. Treat plans as trusted input. Detailed traces are off unless you pass `--trace`. Keep output and traces private.
- [The adapter](src/browser.ts) uses JSON batches over stdin. It refreshes the snapshot and checks the URL, reference, role, name and heading before target actions. Identical controls and changes between checking and acting can still cause mistakes. It supports clicks, text, Enter, native selection, scroll and waits. It uses short waits and re-observation instead of extension events. Region maps, multi-tab orchestration and the standalone bulk assessment tool are outside this version.
- [The navigator](src/jev/navigator.ts) retains the upstream subgoal loop, shortlisting, validation, recovery, verification and handoffs. Its internal browser callback is implemented locally. The numeric tab ID is a placeholder for one active session.

## Provenance

Adapted from [alexandrelam/open-claude-in-chrome-jev at 3c96a28](https://github.com/alexandrelam/open-claude-in-chrome-jev/tree/3c96a287cb79863beb521a3af9cceba7960c92f7/host), including the Jev modules, supporting text and error helpers and navigator tests. The schema was trimmed to navigation, trace persistence made optional and provider diagnostics updated. This project carries the upstream [PolyForm Noncommercial 1.0.0 license](LICENSE). The CLI adapter was written for this project, inspired by [forvela/jev-agent-browser](https://github.com/forvela/jev-agent-browser).
