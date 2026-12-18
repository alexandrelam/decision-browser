import { AsyncLocalStorage } from "node:async_hooks";
import type { CallTool, DecisionClient } from "./types.ts";

const active = new AsyncLocalStorage<AbortSignal>();
export const runSignal = () => active.getStore();

export function boundedRun(tool: CallTool, provider: DecisionClient, ms: number) {
  const duration = Math.max(0, Math.min(2147483647, Math.floor(ms)));
  const deadline = Date.now() + duration;
  const signal = AbortSignal.timeout(duration);
  const expired = () => signal.aborted || Date.now() >= deadline;
  const timeout = () => new Error("Time limit reached. Verify the page before resuming.");
  let decisionMs = 0;
  let browserMs = 0;
  let settleMs = 0;

  async function bounded<T>(fn: () => Promise<T>): Promise<T> {
    if (expired()) throw timeout();
    // Also bound custom providers that ignore cancellation.
    let abort!: () => void;
    const stop = new Promise<never>((_, reject) => {
      abort = () => reject(timeout());
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const result = await Promise.race([active.run(signal, fn), stop]);
      if (expired()) throw timeout();
      return result;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  const call: CallTool = async (name, args) => {
    const start = Date.now();
    try {
      const result = await bounded(() => tool(name, args));
      // A settle probe can share its CLI process with the next snapshot.
      if (name === "browser_settle" && typeof result === "object" && result.snapshot_ms) {
        const read = Math.min(Date.now() - start, result.snapshot_ms);
        browserMs += read;
        settleMs -= read;
      }
      return result;
    } catch (e) {
      return "Error: " + (e as Error).message;
    } finally {
      if (name === "browser_settle") settleMs += Date.now() - start;
      else browserMs += Date.now() - start;
    }
  };
  const client: DecisionClient = {
    get totals() {
      return provider.totals;
    },
    async decide(state, questions) {
      const start = Date.now();
      try {
        return await bounded(() => provider.decide(state, questions, { signal }));
      } finally {
        decisionMs += Date.now() - start;
      }
    },
  };
  return {
    call,
    client,
    expired,
    deadline,
    timing: () => ({ decision_ms: decisionMs, browser_ms: browserMs, settle_ms: settleMs }),
  };
}
