import assert from "node:assert/strict";
// Deterministic policy for the local reading list benchmark.
export async function decide({ state, questions, model }) {
  if (new URL(state.url).hostname !== "127.0.0.1") throw Error("Loopback only");
  const fill = state.goal.startsWith("Fill");
  const head = fill ? "text_target" : "click_target";
  const name = fill ? "Titles" : state.goal.split('"')[1];
  const found = Object.entries(questions[head]?.criteria ?? {}).find(([, label]) => label.split(" | ")[2] === name);
  if (name === "More" && found) assert.match(found[1], /haspopup=menu.*New list/);
  if (name === "New list" && found) assert.match(found[1], /in menu Library$/);
  if (fill) {
    assert.match(found[1], /in dialog Reading list \|/);
    assert.equal(state.field_check.matches_supplied_value, false);
    assert(!Object.hasOwn(questions.operation.criteria, "TYPE_AND_SUBMIT"));
  }
  const choice = (choice) => ({ choice, confidence: 1 });
  return {
    model,
    usage: { cost: 0 },
    answers: {
      operation: choice(found ? (fill ? "TYPE_TEXT" : "CLICK") : "WAIT"),
      sensitive: { noul: 0 },
      satisfied: { noul: 0 },
      ...(found ? { [head]: choice(found[0]) } : {}),
      ...(fill ? { value_key: choice("Titles") } : {}),
    },
  };
}
