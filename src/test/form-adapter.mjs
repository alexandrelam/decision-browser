import assert from "node:assert/strict";
export async function decide({ state, model, questions }) {
  assert.equal(new URL(state.url).hostname, "127.0.0.1");
  const fill = state.goal.startsWith("Fill");
  const head = fill ? "text_target" : "click_target";
  const target = Object.entries(questions[head].criteria).find(([, label]) =>
    label.includes(fill ? "textbox | Book titles" : "button | Preview"),
  );
  if (fill) {
    assert.equal(state.value_hints[0].multiline, true);
    assert.equal(state.value_hints[0].matching_fields[0].already_filled, false);
    assert.match(target[1], /empty/);
  }
  assert(!JSON.stringify(state).includes("North Wind"));
  const choice = (choice) => ({ choice, confidence: 1 });
  return {
    model,
    usage: { cost: 0 },
    answers: {
      operation: choice(fill ? "TYPE_TEXT" : "CLICK"),
      [head]: choice(target[0]),
      ...(fill ? { value_key: choice("Book titles") } : {}),
      satisfied: { noul: 0 },
      sensitive: { noul: 0 },
    },
  };
}
