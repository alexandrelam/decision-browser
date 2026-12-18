# Proposed research features

**Design ideas only.** The current CLI accepts the [plan schema](../src/core/tools.ts). The snippets below sketch possible extensions and will fail validation today. For working examples, see [multi-page research](research.md).

The design keeps planning, comparisons and synthesis with the parent agent. The decision model chooses actions and identifies relevant evidence. The runner executes browser commands, validates results and records where they came from.

## 1. Extract exact values

A question like “Is rent below €1,500?” fits a yes/no decision. “What is the monthly rent?” needs a value that the caller may not know in advance.

```json
{
  "extract": [
    { "key": "price", "type": "number", "description": "Monthly rent in euros" },
    { "key": "address", "type": "text", "description": "Full property address" },
    { "key": "listing_url", "type": "url", "description": "Canonical listing URL" }
  ]
}
```

Let the model select an observed passage or element. Have the runner read the original text or link, parse the requested type and preserve the source. If a listing shows both rent and deposit and the distinction is unclear, return an unresolved field. Keep free-form summaries with Astra.

**Today**, [typed questions](research.md#extract-values-from-the-current-page) return model-extracted values. Reading exact DOM values with source records remains a proposal.

## 2. Save findings as they arrive

A future output option could persist each finding before leaving its page. One record might look like this.

```json
{
  "key": "price",
  "value": 1450,
  "source_url": "https://example.com/listing/123",
  "evidence": "Monthly rent €1,450 including charges",
  "confidence": 0.99,
  "subgoal": 2
}
```

Astra could cite the source, revisit uncertain findings and resume after an interruption. Record run and item identifiers to distinguish retries. Keep saved data local by default and let callers control retention. A saved finding alone cannot establish that a browser action is safe to repeat.

**Today**, save stdout after each call. Split a long plan into separate calls when each page needs a durable result and its own final URL.

## 3. Repeat a plan over a collection

For a request such as “Compare the first ten apartments,” a bounded loop could gather the same fields and assessments for every listing.

```json
{
  "for_each": {
    "items": "Property listings in the search results",
    "limit": 10,
    "goal": "Open the listing details",
    "extract": [
      { "key": "price", "type": "number", "description": "Monthly rent in euros" },
      { "key": "area", "type": "number", "description": "Floor area in square metres" }
    ],
    "questions": [
      { "key": "balcony", "type": "yes_no", "question": "Does the listing mention a balcony?" }
    ],
    "return_to_results": true
  }
}
```

Identify items by stable links where possible, skip duplicates, preserve filters and report failures per item. Apply shared time and spend limits across the collection. Astra can then compare the results and explain tradeoffs.

**Today**, Astra controls iteration and keeps track of visited items.

## 4. Branch on earlier answers

A later subgoal could depend on an earlier finding. For example, open documentation only when the project provides a documentation link.

```json
{
  "when": { "key": "has_documentation", "equals": true },
  "goal": "Open the documentation",
  "success_criteria": "The project documentation is displayed"
}
```

The design would need to define which subgoal supplied the key, how a probability becomes a boolean and when uncertainty requires a handoff. Missing or ambiguous answers should remain distinguishable from a confident negative.

**Today**, Astra can inspect the first call's answers and choose the next plan. An optional subgoal controls failure handling only.

## Suggested order

Start with extraction and source records so a single finding can be checked and reused. Add collection handling once interrupted work can be recovered. Introduce branching after defining how missing, conflicting and low-confidence answers affect execution.

[Back to the decision loop](README.md) · [Current research workflow](research.md)
