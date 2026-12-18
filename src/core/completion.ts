import type { Assertion } from "./verification.ts";
import { matches, urlContradicts } from "./verification.ts";
import type { Observation, Answers } from "./types.ts";
import type { StepRequest } from "./navigator.ts";
import { looksSensitive } from "./actions.ts";

// Assertions are local proofs. Give the planner facts about failed checks,
// never the expected field contents or private URL parameters.
export function assessPage(obs: Observation, checks: Assertion[] | undefined, criteria?: string) {
  const failed = (checks ?? []).filter((a) => !matches(a, obs));
  const contradiction = urlContradicts(criteria, obs.url);
  const reasons = failed.map((a) =>
    a.type === "url_equals" || a.type === "url_ends_with"
      ? a.type + " expected " + JSON.stringify(a.value) + ", got " + JSON.stringify(obs.url)
      : a.type,
  );
  if (contradiction) reasons.push(contradiction);
  const blocked = reasons.length > 0;
  return {
    proven: !!checks?.length && !blocked,
    blocked,
    reason: reasons.join(", "),
    guide(request: StepRequest, retry: boolean) {
      if (!blocked) return;
      request.state.unmet_checks = failed.map((a) => {
        if (a.type === "url_equals" || a.type === "url_ends_with") {
          const path = a.value.split(/[?#]/)[0];
          return {
            type: a.type,
            expected_path: path.startsWith("/") ? path : URL.canParse(path) ? new URL(path).pathname : undefined,
          };
        }
        return "role" in a ? { type: a.type, role: a.role, name: a.name } : { type: a.type };
      });
      const hint =
        "A required check is still unmet. " +
        (obs.rows.some((r) => r.role === "tab")
          ? "A visible tab label or similar phrase does not prove selection. Check the URL and selected state. "
          : "");
      request.questions.operation.instructions = hint + request.questions.operation.instructions;
      request.questions.satisfied.instructions = hint + request.questions.satisfied.instructions;
      if (retry) {
        const criteria = request.questions.operation.criteria as Record<string, string>;
        request.questions.operation.criteria = Object.fromEntries(
          Object.entries(criteria).filter(([op]) => ["CLICK", "WAIT", "BLOCKED"].includes(op)),
        );
        request.questions.operation.instructions =
          "The requested destination has not been reached. Choose CLICK only for a clear navigation target, WAIT if loading, or BLOCKED if uncertain.";
      }
    },
  };
}

// A target prediction is conditional on CLICK. It can justify another question,
// never an action. Restrict retries to unambiguous navigation on an untouched page.
export function navigationCandidate(
  obs: Observation,
  request: StepRequest,
  answers: Answers,
  goal: string | undefined,
) {
  const pick = answers.click_target;
  const row = pick?.choice ? request.idMap.get(pick.choice) : undefined;
  if (!row || !pick?.choice || !row.name || !goal || row.disabled || row.selected === true || looksSensitive(row))
    return;
  if (row.role !== "tab" && !(row.role === "link" && row.href)) return;
  if ((pick.probabilities?.[pick.choice] ?? pick.confidence ?? 0) < 0.9) return;
  const words = (s: string) =>
    " " +
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim() +
    " ";
  if (!words(row.name).trim() || !words(goal).includes(words(row.name))) return;
  if (obs.allRows.filter((r) => r.role === row.role && r.name === row.name).length !== 1) return;
  return row;
}
