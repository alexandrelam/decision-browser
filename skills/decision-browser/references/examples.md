# Example plans

## Search and verify

Adapt these illustrative plans to the observed site. Start the first plan on the catalog page with `--url`. Keep the same session throughout.

```json
{
  "values": {"search": "North Wind"},
  "subgoals": [
    {
      "goal": "Search the catalog for North Wind",
      "success_criteria": "Results for North Wind are displayed"
    },
    {
      "goal": "Show only available books",
      "success_criteria": "Available is selected and the results have refreshed",
      "questions": [
        {"key": "listed", "type": "yes_no", "question": "Is North Wind listed as available?"}
      ]
    },
    {
      "goal": "Open the North Wind book details",
      "success_criteria": "The details page shows North Wind and its author"
    }
  ],
  "max_steps": 6,
  "max_ms": 45000,
  "final_check": "The open book is North Wind and it is available"
}
```

If availability determines whether opening the book is permitted, end the first run after the filter and inspect the answer before continuing. Questions record observations and do not implement branching.

## Resume after the filter step stops

Suppose the second leg stops behind a banner. Inspect the live page. If you only dismissed the banner, retry the filter leg with its question and append the returned remaining legs. If you also applied the filter, verify availability and collect any missing answer before running just the last leg. In that case the resume file is:

```json
{
  "subgoals": [
    {
      "goal": "Open the North Wind book details",
      "success_criteria": "The details page shows North Wind and its author"
    }
  ],
  "max_steps": 6,
  "max_ms": 20000,
  "final_check": "The open book is North Wind and it is available"
}
```

## Inspect the current page without navigation

```json
{
  "questions": [
    {
      "key": "format",
      "type": "choice",
      "question": "Which format is selected for North Wind?",
      "options": {"print": "Printed book", "digital": "Ebook", "unknown": "No clear selection"}
    }
  ]
}
```
