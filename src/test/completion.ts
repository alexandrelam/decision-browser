import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { browser, transport } from "../browser.ts";
import { navigate } from "../core/navigator.ts";
import { createClient } from "../core/client.ts";
import { resolveConfig } from "../core/config.ts";
import { provider } from "../provider.ts";

// Neither tab exposes selection. The initial text includes the other tab's name.
const server = createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(`<style>body{margin:0}main{height:240px;overflow-y:auto}article{height:700px}</style>
 <main><h1>Library</h1><div role="tablist">
 <button role="tab">Catalog</button>
 <button role="tab" onclick="history.pushState(null,'','/loans');document.querySelector('article').textContent='Loan period: 21 days'">Loans</button>
 </div><article>Catalog: Loans and other stories</article></main>`);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
const batch = transport("db-completion-" + process.pid);
try {
  mkdirSync(".traces", { recursive: true });
  const dir = mkdtempSync(resolve(".traces", "verification-"));
  const call = browser(batch, { dir, automatic: false, allowed: (u) => u.startsWith(origin) }, true);
  const cfg = resolveConfig({ ...process.env, DECISION_ALLOWED_DOMAINS: "127.0.0.1", DECISION_BUDGET_USD: "0.01" });
  let attempts = 0;
  const client = process.argv.includes("--live")
    ? (await provider({}, { ...process.env, DECISION_BUDGET_USD: "0.01" })).client
    : createClient(
        { ...cfg, provider: "synthetic adapter" },
        {
          adapter: async ({ state, questions }) => {
            if (typeof state === "string") {
              assert.match(state, /Loan period: 21 days/);
              const number = questions.period.type === "extract_number";
              return {
                answers: {
                  period: {
                    type: number ? "extract_number" : "extract_text",
                    value: number ? null : "21 days",
                    p_null: 0.03,
                  },
                },
              };
            }
            const targets = Object.entries(questions.click_target.criteria ?? {});
            const target = targets.find(
              ([, label]) => label.includes("tab | Loans | in tablist") && label.includes("Library"),
            );
            assert(target, JSON.stringify(targets));
            const retry = attempts++ > 0;
            assert.equal(Object.hasOwn(questions.operation.criteria!, "DONE"), !retry);
            return {
              answers: {
                operation: {
                  choice: retry ? "CLICK" : "DONE",
                  confidence: retry ? 1 : 0.66,
                  probabilities: retry ? { CLICK: 1 } : { DONE: 0.66, CLICK: 0.34 },
                },
                click_target: { choice: target[0], confidence: 1, probabilities: { [target[0]]: 1 } },
                sensitive: { noul: 0 },
                satisfied: { noul: retry ? 0 : 0.98 },
              },
            };
          },
        },
      );
  const result = await navigate(call, client, cfg, {
    tabId: 1,
    start_url: origin + "/catalog",
    explore: "never",
    subgoals: [
      {
        goal: "Open the Loans tab in the library",
        success_criteria: "The Loans page is open",
        assertions: [{ type: "url_ends_with", value: "/loans" }],
        questions: [{ key: "period", type: "extract_number", question: "Loan period in days" }],
        capture: "loans",
        capture_full_page: true,
      },
    ],
  });
  const leg = result.subgoals?.[0];
  console.log(
    JSON.stringify({
      status: result.status,
      reason: result.reason,
      steps: result.steps,
      conflict: leg?.completion_conflict,
      answer: leg?.answers?.period,
      warning: leg?.capture_warning,
      usage: result.usage,
    }),
  );
  assert.equal(result.status, "done");
  assert.equal(result.final_url, origin + "/loans");
  assert.equal(result.steps?.filter((s) => s.operation === "CLICK").length, 1);
  assert.equal(leg?.answers?.period?.value, 21);
  assert(leg?.capture_warning);
  assert(readFileSync(leg.screenshot!).length > 100);
  await batch([["eval", "document.querySelector('main').scrollTop=43"]]);
  const panel = await navigate(call, client, cfg, {
    tabId: 1,
    subgoals: [
      {
        goal: "Check Loans",
        success_criteria: "Loans visible",
        assertions: [{ type: "url_ends_with", value: "/loans" }],
        capture: "panel",
        capture_scroll_panel: true,
      },
    ],
  });
  assert.equal(panel.final_url, origin + "/loans");
  const shot = panel.subgoals?.[0].screenshot;
  assert(typeof shot === "string" && shot.endsWith(".png"), String(shot));
  assert(readFileSync(shot).readUInt32BE(20) > 700);
  const [restored] = await batch([["eval", "document.querySelector('main').scrollTop"]]);
  assert.equal((restored as { result: number }).result, 43);
  // Exercise cancellation in the real transport without blocking the browser's event loop.
  let delayed = true;
  const slow = browser(async (commands) => {
    if (delayed && commands.some((c) => c[0] === "snapshot")) {
      delayed = false;
      return batch([["eval", "new Promise(resolve=>setTimeout(()=>resolve(1),1750))"], ...commands]);
    }
    return batch(commands);
  });
  const recovered = await slow("browser_snapshot", {});
  assert.match(String(recovered), /Loan period/);
  assert.equal(slow.metrics.snapshot_retries, 1);
  assert.equal(slow.metrics.browser_timeouts, 1);
  console.log("Recovered timed-out snapshot in", slow.metrics.snapshot_ms, "ms");
  if (!process.argv.includes("--live")) {
    assert.equal(attempts, 2);
    assert.equal(leg.completion_conflict?.operation, "DONE");
    assert.equal(leg.answers?.period?.fallback, "extract_text");
  }
} finally {
  server.close();
  await batch([["close"]]);
}
