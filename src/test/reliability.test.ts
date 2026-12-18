import test from "node:test";
import assert from "node:assert/strict";
import { navigate, urlContradicts } from "../core/navigator.ts";
import { resolveConfig } from "../core/config.ts";
import { browser } from "../browser.ts";
import { createClient } from "../core/client.ts";

const cfg = resolveConfig({ DECISION_ALLOWED_DOMAINS: "good.test" });
const plan = { tabId: 1, goal: "open Details", success_criteria: "Details is open", explore: "never" as const };
function trial(change = "", delay = 0) {
  let reads = 0,
    url = "https://good.test/list",
    requests = 0;
  const clicks: string[] = [];
  const call = browser(async (commands) => {
    if (commands[0][0] === "snapshot") {
      if (++reads === 2 && change) url = change;
      const id = url === change ? "e2" : "e1";
      return [
        { snapshot: '- button "Details" [ref=' + id + "]", refs: { [id]: { role: "button", name: "Details" } } },
        { result: { url, selects: [], title: "List", text: "" } },
      ];
    }
    if (commands[0][0] === "click") {
      clicks.push(url);
      url = "https://good.test/done";
    }
    return [{}];
  });
  const client = createClient(cfg, {
    adapter: async ({ state }) => {
      requests++;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const done = (state as { url: string }).url.endsWith("done");
      return {
        answers: {
          satisfied: { noul: Number(done) },
          sensitive: { noul: 0 },
          operation: { choice: "CLICK", confidence: 1 },
          click_target: { choice: "e1", confidence: 1 },
        },
        usage: { cost: 0 },
      };
    },
  });
  return { call, client, clicks, requests: () => requests };
}
test("a stale ref cannot authorize a same-name control on a blocked origin", async () => {
  const t = trial("https://different.test/list");
  const out = await navigate(t.call, t.client, cfg, plan);
  assert.equal(out.status, "blocked");
  assert.deepEqual(t.clicks, []);
  assert.equal(t.requests(), 1);
});
test("verify the final allowed click without executing an extra action", async () => {
  const t = trial();
  const out = await navigate(t.call, t.client, cfg, { ...plan, max_steps: 1 });
  assert.equal(out.status, "done");
  assert.equal(t.clicks.length, 1);
});
test("a delayed model answer cannot authorize a late click", async () => {
  const t = trial("", 100);
  const out = await navigate(t.call, t.client, cfg, { ...plan, max_ms: 30 });
  assert.equal(out.status, "limit_reached");
  assert.deepEqual(t.clicks, []);
});
test("query values use full equality", () => {
  assert.ok(urlContradicts("id=12 in the URL", "https://good.test/?id=123"));
});
test("bill malformed provider replies before rejecting their actions", async () => {
  const c = createClient(
    { ...cfg, budgetUsd: 0.01 },
    { adapter: async () => ({ answers: { operation: { choice: "CLICK", confidence: 1 } }, usage: { cost: 0.01 } }) },
  );
  await assert.rejects(
    c.decide(
      {},
      {
        operation: { type: "choice", instructions: "Op", criteria: {} },
        sensitive: { type: "noul", instructions: "Risk", criteria: {} },
      },
    ),
    /sensitivity/,
  );
  assert.equal(c.totals.requests, 1);
  assert.equal(c.totals.cost_usd, 0.01);
  await assert.rejects(c.decide({}, {}), /budget/);
});

import { rowsFrom, flags } from "../browser.ts";
import { matches } from "../core/verification.ts";
import { observe } from "../core/observe.ts";
import { planSchema } from "../core/tools.ts";
import { summarize } from "../../benchmarks/stats.ts";

test("reject a blocked start URL before opening a page", async () => {
  let touched = false;
  const t = trial();
  const out = await navigate(
    async () => {
      touched = true;
      return "ok";
    },
    t.client,
    cfg,
    { ...plan, start_url: "https://other.test" },
  );
  assert.equal(out.status, "blocked");
  assert.equal(touched, false);
});

test("capture link destinations and changing field state", async () => {
  const rows = rowsFrom(
    {
      snapshot:
        '- link "Home" [ref=e1, url=https://good.test/]\n- checkbox "Ok" [checked=true, ref=e2]\n- textbox "City" [ref=e3]: London',
      refs: {
        e1: { role: "link", name: "Home" },
        e2: { role: "checkbox", name: "Ok" },
        e3: { role: "textbox", name: "City" },
      },
    },
    { url: "https://good.test/", title: "", text: "", selects: [], scroll: { height: 0, y: 0, viewport: 0 } },
  );
  assert.equal(rows[0].href, "https://good.test/");
  const result = await observe(
    async () => JSON.stringify({ rows, url: "https://good.test/?id=12", text: "Hello World" }),
    1,
  );
  if ("error" in result) throw Error(result.error);
  assert.ok(matches({ type: "checked", role: "checkbox", name: "Ok", value: true }, result));
  assert.ok(matches({ type: "field_equals", role: "textbox", name: "City", value: "London" }, result));
  assert.ok(matches({ type: "element_visible", role: "link", name: "Home" }, result));
  assert.ok(matches({ type: "text_contains", value: "Hello World" }, result));
  assert.ok(matches({ type: "url_equals", value: "https://good.test/?id=12" }, result));
  assert.ok(matches({ type: "url_param_equals", key: "id", value: "12" }, result));
  assert.equal(matches({ type: "url_param_equals", key: "id", value: "1" }, result), false);
});
test("assertions prove completion even at step limit without an extra decision", async () => {
  const t = trial();
  const out = await navigate(t.call, t.client, cfg, {
    ...plan,
    max_steps: 1,
    assertions: [{ type: "url_ends_with", value: "/done" }],
  });
  assert.equal(out.status, "done");
  assert.equal(t.requests(), 1);
});
test("a model cannot override a failed assertion", async () => {
  const t = trial();
  const out = await navigate(t.call, t.client, cfg, {
    ...plan,
    assertions: [{ type: "url_ends_with", value: "/missing" }],
  });
  assert.equal(out.status, "needs_help");
  assert.equal(t.clicks.length, 1);
});
test("invalid settings and incomplete assertions are rejected", () => {
  for (const bad of [
    { max_ms: -1 },
    { max_steps: 1.5 },
    { min_confidence: 2 },
    { assertions: [{ type: "checked" }] },
  ]) {
    assert.equal(planSchema.safeParse({ ...plan, ...bad }).success, false);
  }
});
test("explicit browser attachment pins and rejects conflicting modes", () => {
  assert.ok(flags("s", { cdp: "9222" }).includes("--pin-tab"));
  assert.ok(flags("s", { autoConnect: true }).includes("--auto-connect"));
  assert.throws(() => flags("s", { cdp: "9222", autoConnect: true }));
});
test("benchmark summaries count failed trials in the cost of success", () => {
  const a = {
    round: 1,
    status: "done",
    actions: 2,
    url_ok: true,
    answer_ok: true,
    proof_ok: true,
    pass: true,
    false_success: false,
    elapsed_ms: 100,
    usage: { cost_usd: 0.01 },
  };
  const stats = summarize([a, { ...a, round: 2, pass: false, false_success: true, proof_ok: false, elapsed_ms: 200 }]);
  assert.equal(stats.false_successes, 1);
  assert.equal(stats.cost_per_verified_success, 0.02);
  assert.equal(stats.median_ms, 150);
  assert.equal(stats.p95_ms, 200);
});

import { readFileSync, readdirSync } from "node:fs";
test("benchmark plans validate and do not hardcode a starting navigation", () => {
  for (const name of readdirSync("benchmarks/cases")) {
    const plan = planSchema.parse({ tabId: 1, ...JSON.parse(readFileSync("benchmarks/plans/" + name, "utf8")) });
    assert.equal(plan.start_url, undefined);
    assert.ok(plan.goal || plan.subgoals?.length);
  }
});
test("duplicate names cannot authorize an automatic retarget", async () => {
  const { retryTarget } = await import("../core/recovery.ts");
  const row = { role: "button", name: "Details", ref: "e1" };
  const obs = await observe(async () => JSON.stringify({ url: "https://good.test/", rows: [row] }), 1);
  if ("error" in obs) throw Error(obs.error);
  const after = { ...obs, allRows: [obs.rows[0], { ...obs.rows[0], ref: "e2" }] };
  assert.equal(retryTarget(obs, after, obs.rows[0], "CLICK"), undefined);
});
test("provider gets an abort signal and cannot start another step after expiry", async () => {
  const t = trial();
  let cancelled = false;
  const client = createClient(cfg, {
    adapter: async (_req, { signal }) => {
      signal?.addEventListener(
        "abort",
        () => {
          cancelled = true;
        },
        { once: true },
      );
      await new Promise((r) => setTimeout(r, 80));
      return { answers: {} };
    },
  });
  const result = await navigate(t.call, client, cfg, { ...plan, max_ms: 25 });
  assert.equal(result.status, "limit_reached");
  assert.ok(cancelled);
  assert.equal(t.clicks.length, 0);
});
