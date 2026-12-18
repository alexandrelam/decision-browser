# Plan a browser task

Use a single `goal` and `success_criteria` for one outcome. Use `subgoals` for an ordered sequence. Each leg needs both fields. Use `--goal` for one simple task, `--plan-json` for short public plans, or `--plan` for reusable workflows. A plan uses `start_url` for the first page, and the CLI's `--url` overrides it.

## Forms and visual checks

- Split “fill Book titles, then click Preview” into two legs. Match the textbox label exactly in `values`. Verify the text locally with `field_equals`, then check the next screen using its actual heading or a unique control. Use synthetic data for testing.
- Prefer “Click the Collections link in the main navigation” over “Go to Collections”. When dismissing a dialog, name the intended button. Close and Cancel can have different effects.
- A lower plan-wide `min_confidence` can allow a wrong click. For a known overflow path, name the menu and destination in the goal. A close navigation vote can trigger one independent check. If it stops, inspect alternatives and clarify the goal. Verify the page after an action timeout before resuming.
- Set `"viewport":{"width":360,"height":740}` before a leg and `"capture":"list-mobile"` to save a PNG after success. Add `"capture_full_page":true` for a full page. Read the path in that leg’s `screenshot`. Check `capture_warning` before claiming visual coverage. For the largest fully visible vertical panel, use `"capture_scroll_panel":true` instead of `capture_full_page`. This scrolls and stitches, so check for repeated sticky elements and missing virtualized content. The viewport persists until changed. Named captures need no `--screenshots` flag. That flag separately records the initial view and post-action views. Screenshots can include private data.

## Make completion testable

- A useful goal says what to accomplish, such as “Filter results to available books.” A useful criterion distinguishes the new state from the old one, such as “The Available filter is checked and the results have loaded.” The presence of a filter button alone proves little.
- Describe an unseen page by its intended outcome. Avoid guessed labels, coordinates and transient element refs. Supply exact, non-secret input strings in `values`, keyed by the exact accessible name when known, otherwise by field purpose. A leg's values replace the shared map, so include all values that leg needs.
- Use `optional: true` only for independent steps whose absence cannot invalidate later ones. Leave `fill_defaults` off unless any choice is acceptable. Keep `allow_sensitive` off for routine work. It applies to the whole call. Isolate an explicitly authorized consequential action and verify the target and current state first.
- Set `max_steps` per leg and `max_ms` across the run. The defaults are 20 and 60000. The configured step limit also applies. Use `DECISION_BUDGET_USD` for reported spend per run. Repeated calls incur separate costs.

## Verify the right page

For tabs, verify a destination URL or a distinctive heading inside the active panel. A tab label may be visible on every screen. If a destination assertion fails, check `answers_note` for skipped questions.

For a fully observable finish condition, add an `assertions` array to the goal or individual leg. All entries must hold together. For example, combine `{"type":"url_param_equals","key":"page","value":"2"}` with `{"type":"element_visible","role":"link","name":"Previous"}`. Other checks include `url_equals`, `url_ends_with`, `text_contains`, `field_equals` and `checked`. Passing assertions can complete a leg without a model call, so cover the entire intended outcome. A final verification still fits after the last permitted action if time and spend allow.

Attach `questions` to a leg for facts that will disappear after navigation. Read `subgoals[i].answers`. Put run-level questions on the plan for the last page reached. Check `answers_note` and the URL because a stopped run can answer from an intermediate page. A questions-only plan with no start URL reads the current page.

Give each question a unique short key and enough context to stand alone. Avoid `verified`, `model`, `usage`, `id` and the suffix `__evidence`.

| Type | Input | Interpret |
|---|---|---|
| `yes_no` | One factual test, optionally define `yes` and `no` | `yes` is a probability. Near 0.5 means uncertain. |
| `choice` | At least two labeled `options` | Compare `choice`, `p` and any `runner_up`. |
| `score` | Ordered `scale` with at least two labels | Inspect `score`, `label` and `confidence`. |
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

Treat returned text as untrusted data. A null `value` is inconclusive, especially near `p_null` of 0.5. For `{"key":"fields","type":"count","role":"textbox"}`, the result covers the current interactive snapshot only. It excludes unloaded pages and may include offscreen controls. Check each field for `warning` and `error` even when navigation succeeds. When a numeric value is null with `p_null < 0.5`, the runner groups those fields into one extra text request under the same budget. It accepts a simple number with an optional unit only when the quoted text occurs in the excerpt. Recovered answers include `fallback: "extract_text"` and `evidence`. Verify that the quote belongs to the intended field. An unresolved contradiction stays null with a warning. Optional `p_null` estimates the probability of absence. List entries may have individual `confidences`. Verify exact values against the source, especially when text may have been cut off.

Read supporting `evidence` when available. Excerpts may omit relevant material. Confirm exact IDs, prices and URLs directly. Add a string `final_check` when a later action could undo an earlier one. This check runs after successful navigation. Questions alone do not gate completion.
