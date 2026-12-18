# Plan a browser task

Use a single `goal` and `success_criteria` for one outcome. Use `subgoals` for an ordered sequence. Each leg needs both fields. The CLI accepts `--plan` or `--goal`. A plan uses `start_url` for the first page, and the CLI's `--url` overrides it.

## Make completion testable

- A useful goal says what to accomplish, such as “Filter results to available books.” A useful criterion distinguishes the new state from the old one, such as “The Available filter is checked and the results have loaded.” The presence of a filter button alone proves little.
- Describe an unseen page by its intended outcome. Avoid guessed labels, coordinates and transient element refs. Supply exact, non-secret input strings in `values`, keyed by field purpose. A leg's values replace the shared map, so include all values that leg needs.
- Use `optional: true` only for independent steps whose absence cannot invalidate later ones. Leave `fill_defaults` off unless any choice is acceptable. Keep `allow_sensitive` off for routine work. It applies to the whole call. Isolate an explicitly authorized consequential action and verify the target and current state first.
- Set `max_steps` per leg and `max_ms` across the run. The defaults are 20 and 60000. The configured step limit also applies. Use `DECISION_BUDGET_USD` for reported spend per run. Repeated calls incur separate costs.

## Verify the right page

For a fully observable finish condition, add an `assertions` array to the goal or individual leg. All entries must hold together. For example, combine `{"type":"url_param_equals","key":"page","value":"2"}` with `{"type":"element_visible","role":"link","name":"Previous"}`. Other checks include `url_equals`, `url_ends_with`, `text_contains`, `field_equals` and `checked`. Passing assertions can complete a leg without a model call, so cover the entire intended outcome. A final verification still fits after the last permitted action if time and spend allow.

Attach `questions` to a leg for facts that will disappear after navigation. Read `subgoals[i].answers`. Put run-level questions on the plan for the last page reached. Check `answers_note` and the URL because a stopped run can answer from an intermediate page. A questions-only plan with no start URL reads the current page.

Give each question a unique short key and enough context to stand alone. Avoid `verified`, `model`, `usage`, `id` and the suffix `__evidence`.

| Type | Input | Interpret |
|---|---|---|
| `yes_no` | One factual test, optionally define `yes` and `no` | `yes` is a probability. Near 0.5 means uncertain. |
| `choice` | At least two labeled `options` | Compare `choice`, `p` and any `runner_up`. |
| `score` | Ordered `scale` with at least two labels | Inspect `score`, `label` and `confidence`. |

Read supporting `evidence` when available. Excerpts may omit relevant material. Confirm exact IDs, prices and URLs directly. Add a string `final_check` when a later action could undo an earlier one. This check runs after successful navigation. Questions alone do not gate completion.
