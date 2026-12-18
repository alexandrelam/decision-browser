import { isCompatible, looksSensitive, namesAgree, type Operation } from "./actions.ts";
import type { Observation, Row } from "./types.ts";

// Rebind only an unambiguous rerender of the same control on the same page.
export function retryTarget(before: Observation, after: Observation, target: Row, op: Operation) {
  if (before.url !== after.url || before.title !== after.title) return;
  const candidates = (obs: Observation) =>
    obs.allRows.filter(
      (r) =>
        r.role === target.role &&
        namesAgree(r.name, target.name) &&
        r.section === target.section &&
        r.href === target.href &&
        r.type === target.type,
    );
  const rows = candidates(after);
  if (candidates(before).length !== 1 || rows.length !== 1) return;
  const r = rows[0]!;
  if (
    !isCompatible(op, r) ||
    looksSensitive(r) ||
    r.value !== target.value ||
    r.checked !== target.checked ||
    r.selected !== target.selected ||
    r.popup !== target.popup ||
    JSON.stringify(r.menu) !== JSON.stringify(target.menu) ||
    r.expanded !== target.expanded
  )
    return;
  return r;
}
