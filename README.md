<div align="center">

# ![decision-browser](docs/assets/decision-browser.png)

**Give your agent a browser task. Get back answers, evidence, and a record of what happened.**

[![Node.js 22.13+](https://img.shields.io/badge/Node.js-22.13%2B-32664b)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178c6)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/License-PolyForm%20Noncommercial-60519b)](LICENSE)

[Quick start](#quick-start) · [GitHub example](#research-a-github-repository) · [CLI reference](docs/cli.md) · [Agent skill](skills/decision-browser/SKILL.md)

</div>

A coding agent needs to check a project's license, read its installation instructions, and find out how it controls Chrome. With **decision-browser**, it can hand off the whole investigation in one CLI call.

The agent sets the goals and decides what counts as success. A decision model picks the next action from the page. The CLI checks the target, drives [agent-browser](https://github.com/vercel-labs/agent-browser), and returns JSON your agent can use in its answer. No MCP server or browser extension is required.

## Quick start

You'll need Node.js 22.13+ and npm. Keep optional dependencies enabled so npm installs the native browser CLI for your platform.

```sh
git clone https://github.com/alexandrelam/decision-browser.git
cd decision-browser
npm ci
npx agent-browser install
npm run demo
```

The demo opens a local library in Chrome, follows two links, and verifies that the final URL ends in `/book`. Look for `"status": "done"` in the output. It uses a [scripted decision adapter](examples/fixture.mjs) for this site, so you can try the full loop **without an API key**.

### Run your first live goal

Set `OPENROUTER_API_KEY` in your shell. Live runs send page observations to the provider and may incur charges. The default decision model is `typesafe/jev-1.16`. You can [switch models, connect a compatible endpoint, or write a local adapter](docs/cli.md#choose-a-decision-model).

```sh
node --experimental-strip-types src/cli.ts --url https://example.com --goal "Check the page heading" --success "Example Domain is visible"
```

## Research a GitHub repository

The [included research plan](docs/github-research.json) visits the **agent-browser** repository. It checks the README for Chrome support and an installation command, identifies the license, then opens the agent skill to find the browser protocol.

```sh
node --experimental-strip-types src/cli.ts --plan docs/github-research.json --screenshots > result.json
```

One headless run took **8.0 seconds** and returned four answers across three subgoals. The provider reported **$0.001249** for eight requests. This is one observation on a live site. Timing, prices, and results can vary.

Here's an excerpt from that run. The protocol answer includes the text the model used to make its choice.

```json
{
  "status": "done",
  "answers": {
    "protocol": {
      "choice": "cdp",
      "p": 1,
      "evidence": "Chrome/Chromium via CDP with accessibility-tree snapshots and compact @eN element refs."
    }
  },
  "usage": {
    "requests": 8,
    "cost_usd": 0.001249,
    "wall_ms": 8005
  }
}
```

Page-specific answers live in `subgoals[i].answers`. The top-level `answers` cover the final page. The optional `screenshots` array points to local PNGs under `.traces/`. Screenshots stay on your machine and may contain private information.

[Follow the walkthrough](docs/research.md) to inspect all four answers, verify the evidence, and compare runs.

## What you can delegate

| Task | How to express it |
| --- | --- |
| Navigate a site | Give a single `--goal` or write an ordered [plan](docs/cli.md#run-a-plan) with success criteria for each step. |
| Collect structured data | Ask [page questions](docs/research.md#extract-values-from-the-current-page) for text, numbers, dates, lists, yes/no judgments, choices, or scores. |
| Verify an outcome | Add [assertions](docs/cli.md#deterministic-completion) for URLs, page text, or form state. A model's completion claim cannot override a failed check. |
| Review the next action | Use `--decide` on an existing session to preview one proposed action without executing it. |
| Limit a run | Set step, time, confidence, and [spending limits](docs/cli.md#boundaries). The final request can exceed the reported cost budget. |

With the default OpenRouter setup, typed extraction sends page text separately to `liquid/d1.2`. Select a different model with `--extraction-model`.

## Keep control of the browser

By default, tasks start headlessly with a dedicated Chrome profile at `~/.decision-browser/profile`. Closing the browser preserves the profile, so a site's login can carry across runs. Use a separate `--session` for disposable tasks or [attach to a running browser](docs/cli.md#attach-to-a-running-browser) explicitly.

When the CLI detects a login page, it skips that observation and screenshot, tries to open a visible window, and returns `needs_help` (exit code 2). Verify the address, sign in yourself, then [resume without a starting URL](docs/cli.md#persistent-sandbox-and-manual-sign-in).

> [!IMPORTANT]
> Login detection can miss a form. Signed-in page content and form values may reach the configured provider. Keep credentials out of plans, protect the profile and results, and review [what the safeguards cover](docs/cli.md#boundaries) before using private sites.

## Use it with your agent

Point your agent at [SKILL.md](skills/decision-browser/SKILL.md) or install the entire [skill folder](skills/decision-browser) in a compatible client. Keep this checkout available so the agent can run the CLI.

> Use $decision-browser to inspect vercel-labs/agent-browser on GitHub. Which license does it use, and what protocol does its skill use to control Chrome? Include evidence from each file.

## Documentation and development

- [How the decision loop works](docs/README.md) covers observation, action selection, verification, and recovery.
- [CLI reference](docs/cli.md) covers sessions, adapters, plan syntax, screenshots, and configuration.
- [Benchmark guide](docs/cli.md#benchmarks) explains how to repeat a trial and check the result independently.
- [Roadmap](docs/roadmap.md) describes proposed research features.

Run `npm run check` for lint, formatting, strict TypeScript, and offline tests. Husky runs the same checks before each commit. Use `npm run smoke` to test the browser integration or `npm run benchmark` to measure the local fixture. Neither requires a provider key.

## License and credits

Distributed under [PolyForm Noncommercial 1.0.0](LICENSE).

The navigation loop, supporting helpers, and navigator tests were adapted from [open-claude-in-chrome-jev at 3c96a28](https://github.com/alexandrelam/open-claude-in-chrome-jev/tree/3c96a287cb79863beb521a3af9cceba7960c92f7/host). This project narrows the schema to navigation, makes trace persistence optional, and updates provider diagnostics. The CLI adapter was written for this project, inspired by [forvela/jev-agent-browser](https://github.com/forvela/jev-agent-browser).
