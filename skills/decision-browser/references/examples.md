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

If subgoal 2 stopped behind a banner, verify the current state after dismissing it. Use the original plan in the same session. Choose **one** of these routes.

- Filter still pending — use `--plan catalog.json --resume 2` to retry the filter and collect its answer.
- Filter already applied — verify the result and collect any missing answer first. Use `--plan catalog.json --resume 2 --skip-current` to continue with the last leg.

## Verify a form and capture two layouts

Start on a public reading-list form. The first check verifies the entire field before moving on. The second captures the preview only after its heading is present. Both screenshots are local. Review the PNGs before making visual claims.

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
