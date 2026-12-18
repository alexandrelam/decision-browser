// Deterministic test policy for the local reading-room fixture only.
export async function decide({ model, state, questions }) {
  const url = new URL(state.url);
  if (url.hostname !== "127.0.0.1") throw Error("Fixture requires loopback");
  const answers = {};
  for (const prefix of ["", "next_"]) {
    if (!questions[prefix + "operation"]) continue;
    const library = questions[prefix + "satisfied"].instructions.includes("library shows");
    const done = url.pathname === (library ? "/library" : "/book");
    const target = Object.entries(questions[prefix + "click_target"]?.criteria ?? {}).find(([, label]) =>
      label.includes(library ? "Open library" : "North Wind"),
    );
    answers[prefix + "satisfied"] = { noul: Number(done) };
    answers[prefix + "sensitive"] = { noul: 0 };
    answers[prefix + "operation"] = { choice: done ? "DONE" : target ? "CLICK" : "BLOCKED", confidence: 1 };
    if (target) answers[prefix + "click_target"] = { choice: target[0], confidence: 1 };
  }
  return { answers, model, usage: { cost: 0 } };
}
