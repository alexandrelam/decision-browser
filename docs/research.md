# Collect answers across several pages

Suppose a user asks Astra whether agent-browser supports Chrome, how to find installation instructions, which license applies and which browser protocol the skill uses. Astra can delegate the page visits in one call, then review the collected evidence before replying.

## Run the GitHub example

The [complete JSON plan](github-research.json) uses three subgoals. Open the plan alongside this table to see why each question belongs where it does.

| Page | What the model checks | Where Astra reads it |
|---|---|---|
| Repository README | Chrome support and presence of an installation command | `subgoals[0].answers.chrome_support` and `subgoals[0].answers.installation` |
| LICENSE | Which license the file names | `subgoals[1].answers.license` |
| SKILL.md | Which protocol the opening paragraph names | `answers.protocol` |

The runner collects the first two sets of answers before leaving those pages. The protocol question sits at the plan level because the skill file is the intended final page. Plan-level questions only see the last page reached. Astra combines the answers across pages.

After [setup](../README.md#quick-start), run this PowerShell example from the repository root. It opens a disposable session, calls the configured provider and saves the result outside the checkout. The live site can change.

```powershell
$path = Join-Path $env:TEMP "github-research-$([guid]::NewGuid()).json"
$output = node --experimental-strip-types src/cli.ts --session github-research --plan docs/github-research.json
$code = $LASTEXITCODE
if (-not $output) { throw "No JSON returned. Check stderr and exit code $code." }
$output | Set-Content -LiteralPath $path -Encoding utf8
$result = $output | ConvertFrom-Json
$result | Select-Object status, reason, final_url, answers_note
$result.subgoals | Select-Object goal, status, answers, answers_note, reason
$result.answers
$path
```

To use an approved running browser, add `--cdp 9222` to the Node command if that is its debugging port. Follow the [attached tab cleanup instructions](cli.md#attach-to-a-running-browser). For the disposable session, after verification run `node --experimental-strip-types src/cli.ts --session github-research --close`.

## Ask questions without navigating

Save the following as `questions.json` outside version control. Run `node --experimental-strip-types src/cli.ts --session github-research --plan questions.json` while the intended page is still open. Check the URL with `npx --no-install agent-browser --session github-research get url` first.

```json
{
  "questions": [
    {
      "key": "has_examples",
      "type": "yes_no",
      "question": "Does the document include a command example?"
    },
    {
      "key": "detail",
      "type": "score",
      "question": "How detailed are the instructions for starting a browser session?",
      "scale": ["Absent", "Brief mention", "Runnable example", "Example with explanation"]
    }
  ]
}
```

For a local count, use `{"questions":[{"key":"fields","type":"count","role":"combobox"}]}`. A count-only plan needs no provider key. The runner counts distinct references in the current interactive snapshot before shortlisting. Controls outside the viewport may be included. A count of zero means no match was observed. Even when `truncated` is false, unloaded, virtualized or inaccessible elements may be missing. To read a number printed on the page, use `extract_number`. A null extraction with `p_null` from 0.5 through 0.7 includes an uncertainty warning.

Each question needs a short unique key within its group and enough context to stand alone. Avoid reserved keys such as `verified`, `model`, `usage`, `id` and the suffix `__evidence`.

| Type | How to write it | How to interpret it |
|---|---|---|
| `yes_no` | Ask one factual question. Optionally define `yes` and `no`. | `yes` is a probability. A value near 0.5 signals uncertainty. |
| `choice` | Supply at least two named `options`. Include an unknown option when information may be missing. | Inspect `choice`, its probability `p` and any `runner_up`. |
| `score` | Supply at least two ordered `scale` labels from low to high. | Read `score`, `confidence` and the label when present. |
| `extract_text` | Name one field such as an invoice ID. | Read the string in `value`. |
| `count` | Supply an exact accessible `role` such as `combobox`. Omit `question`. | Counts distinct observed controls, including disabled ones. Check `truncated`. |
| `extract_number` | Specify the displayed quantity and unit. | Read the number in `value`, including zero. |
| `extract_date` | Identify which date to read. | Expect `YYYY-MM-DD` in `value`. |
| `multi_extract_text` | Describe the items to collect on this page. | Read the string array in `value`. |

### Extract values from the current page

```json
{
  "questions": [
    {
      "key": "invoice",
      "type": "extract_text",
      "question": "Invoice ID"
    },
    {
      "key": "total",
      "type": "extract_number",
      "question": "Total in USD"
    },
    {
      "key": "date",
      "type": "extract_date",
      "question": "Invoice date"
    },
    {
      "key": "contacts",
      "type": "multi_extract_text",
      "question": "Names of contacts"
    }
  ]
}
```

With OpenRouter Jev, requesting any of these fields sends up to 6,000 characters of rendered page text to `liquid/d1.2` in one additional request per question group. Use `--extraction-model ID` or `DECISION_EXTRACTION_MODEL` to choose another compatible model. Other navigation models, custom endpoints and local adapters use their selected model unless overridden. Both requests share the same time and cost limits.

Treat returned text as untrusted data. A null `value` is inconclusive. Check each field for `warning` and `error` even when navigation succeeds. When a numeric value is null with `p_null < 0.5`, the runner groups those fields into one extra text request under the same budget. It accepts a simple number with an optional unit only when the quoted text occurs in the excerpt. Recovered answers include `fallback: "extract_text"` and `evidence`. Verify that the quote belongs to the intended field. An unresolved contradiction stays null with a warning. Optional `p_null` estimates the probability of absence. List entries may have individual `confidences`. Verify exact values against the source, especially when text may have been cut off.

For judgment questions, the runner numbers passages in the captured text and asks the model which passage supports each answer. It can return that passage as `evidence`. Text is bounded, so missing evidence may mean the relevant section was outside the excerpt. For exact prices, IDs, commands or URLs, inspect the source directly with agent-browser. A yes/no answer about installation instructions only establishes whether the model saw them.

## Read the result

An abbreviated **illustrative** response for the three-page plan might look like this.

```json
{
  "status": "done",
  "subgoals": [
    {
      "status": "done",
      "answers": {
        "chrome_support": { "yes": 0.99 },
        "installation": { "yes": 0.98 }
      }
    },
    {
      "status": "done",
      "answers": {
        "license": { "choice": "apache", "p": 0.999 }
      }
    },
    { "status": "done" }
  ],
  "answers": {
    "protocol": { "choice": "cdp", "p": 0.997, "evidence": "Chrome/Chromium via CDP" }
  }
}
```

**Check every required answer even when navigation reports `done`.** Questions can fail independently. Inspect `reason`, missing or null answers, weak evidence and `answers_note` at both levels. When a destination assertion fails or a completion conflict stops the run, questions for the unverified destination are skipped. Other stops can return labeled intermediate answers. Skipped subgoals do not collect answers.

The full result includes `final_url`, `final_title`, `page_excerpt`, `steps`, `usage` and `run_id`. Answers live in memory until the CLI prints the result on stdout. Diagnostics go to stderr. Saving stdout preserves the returned JSON, but a crash before output can lose findings. There is no dedicated source URL on each subgoal answer. Keep results and optional `--trace` files private.

## Handoff and recovery

Astra receives control when the process exits. It can parse JSON even on exit 2.

| Exit | Status | Parent action |
|---|---|---|
| 0 | `done` | Verify requested answers and end state, then synthesize. |
| 2 | `needs_value` | Supply an authorized missing input. |
| 2 | `needs_help`, `blocked` | Read `blockers`, inspect the page and resolve the obstacle if permitted. |
| 2 | `limit_reached`, `partial` | Review completed and skipped work before allocating another budget. |
| 1 | `error` or startup failure | Check the returned reason or stderr. Startup errors can lack JSON. |

Resume in the same session. Inspect the live page first because an action may already have taken effect. Copy `remaining_subgoals` into a fresh plan and prepend any unfinished part of the stopped subgoal. The returned list contains only later subgoals. Restore shared values, questions, checks and limits as needed. Omit both `start_url` and `--url`. Keep earlier answers separately because each call returns its own results.

## What the benchmark measured

The [GitHub benchmark](../benchmarks/plans/github.json) uses a shorter two-subgoal plan. It opens the skill directory and file, then answers the protocol question. The [case definition](../benchmarks/cases/github.json) independently checks the final URL, rendered text and selected answer.

In one ten-trial Brave run with `typesafe/jev-1.16-20261216` and minimum confidence 0.6, all 10 trials passed without handoffs. Median time was 3.98 seconds and P95 was 6.07 seconds. Reported decision costs totaled $0.006243, or $0.0006243 per verified success. These figures apply only to that shorter task and environment. See [benchmark commands](cli.md#benchmarks) to repeat the measurement.

[Back to the decision loop](README.md) · [Proposed research features](roadmap.md)
