import test from "node:test";
import assert from "node:assert/strict";
import { browser, transport } from "../browser.ts";
import { planSchema } from "../core/tools.ts";

function fixture(capture?: Parameters<typeof browser>[1]) {
  const page = { name: "Search", url: "https://example.org/" };
  const actions: string[][][] = [];
  const call = browser(async (commands) => {
    if (commands[0][0] !== "snapshot") {
      actions.push(commands);
      return [];
    }
    return [
      { snapshot: '- textbox "field" [ref=e3]', refs: { e3: { role: "textbox", name: page.name } } },
      { result: { url: page.url, selects: [], text: "Welcome" } },
    ];
  }, capture);
  const act = (operation: string, value?: string) =>
    call("browser_act", { operation, value, ref: "e3", expect: { role: "textbox", name: "Search" } });
  return { page, actions, act, screenshots: call.screenshots, observe: () => call("browser_snapshot", {}) };
}

test("screenshots follow successful actions once and skip excluded pages", async () => {
  const f = fixture({ dir: "captures", allowed: (url) => url.startsWith("https://example.org/") });
  await f.observe();
  await f.observe();
  await f.act("CLICK");
  f.page.url += "details";
  await f.observe();
  await f.act("CLICK");
  f.page.url = "https://excluded.example/";
  await f.observe();
  assert.deepEqual(
    f.screenshots.map((s) => s.operation),
    ["initial", "click"],
  );
  assert.equal(f.screenshots[1].url, "https://example.org/details");
  assert.match(f.screenshots[1].path!, /002-click\.png$/);
  assert.equal(f.actions.filter((commands) => commands[0][0] === "screenshot").length, 2);
});

test("a screenshot error leaves the page observation usable", async () => {
  const call = browser(
    async (commands) => {
      if (commands[0][0] === "screenshot") throw Error("disk full");
      return [{ snapshot: "" }, { result: { url: "https://example.org/", selects: [], text: "Welcome" } }];
    },
    { dir: "captures", allowed: () => true },
  );
  assert.match(String(await call("browser_snapshot", {})), /Welcome/);
  assert.equal(call.screenshots[0].error, "Screenshot failed");
});

test("typing and Enter use two ordered commands with a literal value", async () => {
  const f = fixture();
  await f.observe();
  const text = 'ice cream & "fruit" | $HOME';
  assert.equal(await f.act("TYPE_AND_SUBMIT", text), "ok");
  assert.deepEqual(f.actions, [
    [
      ["fill", "@e3", text],
      ["press", "Enter"],
    ],
  ]);
});
test("a reused ref on a new URL is refused", async () => {
  const f = fixture();
  await f.observe();
  f.page.url += "other";
  assert.match(String(await f.act("CLICK")), /^Error: stale/);
  assert.equal(f.actions.length, 0);
});
test("a renamed control is refused", async () => {
  const f = fixture();
  await f.observe();
  f.page.name = "Send";
  assert.match(String(await f.act("CLICK")), /^Error: stale/);
  assert.equal(f.actions.length, 0);
});
test("unsupported operations and missing text never execute", async () => {
  const f = fixture();
  await f.observe();
  for (const op of ["EVAL", "TYPE_TEXT", "SELECT"]) assert.match(String(await f.act(op)), /^Error:/);
  assert.equal(f.actions.length, 0);
});
test("invalid session names fail before launching", () => assert.throws(() => transport("../abc")));
test("validate subgoals and reject accidental sensitive overrides", () => {
  assert.equal(planSchema.safeParse({ tabId: 1, subgoals: [{ goal: "Go" }] }).success, false);
  assert.equal(planSchema.safeParse({ tabId: 1, goal: "Go", allow_sensitive: "false" }).success, false);
});

import { provider } from "../provider.ts";
test("legacy credentials still select the OpenRouter default", async () => {
  const { cfg } = await provider({}, { JEV_OPENROUTER_API_KEY: "test" });
  assert.equal(cfg.model, "~typesafe/jev-latest");
  assert.equal(cfg.baseUrl, "https://openrouter.ai/api/alpha");
  assert.equal(cfg.apiKey, "test");
});
test("custom API gets the selected model and no OpenRouter credential", async (t) => {
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init: { headers: Record<string, string>; body: string }) => {
      assert.equal(url, "https://example.org/v1/decisions");
      assert.equal(init.headers.Authorization, undefined);
      assert.equal(JSON.parse(init.body).model, "custom");
      return Response.json({ answers: { check: { noul: 0.9 } }, usage: { cost: 0.01 } });
    },
  );
  const { client } = await provider(
    { model: "custom", endpoint: "https://example.org/v1/" },
    { OPENROUTER_API_KEY: "private" },
  );
  const result = await client.decide(
    {},
    { check: { type: "noul", instructions: "Check", criteria: { true: "yes", false: "no" } } },
  );
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(result.answers.check.noul, 0.9);
  assert.equal(client.totals.cost_usd, 0.01);
});
test("reject ambiguous transports and insecure remote endpoints", async () => {
  await assert.rejects(provider({ endpoint: "http://example.org", model: "model" }, {}), /HTTPS/);
  await assert.rejects(provider({ endpoint: "https://example.org", adapter: "test" }, {}), /either/);
});
test("custom providers must report sensitivity for proposed operations", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ answers: { operation: { choice: "CLICK", confidence: 1 } } }),
  );
  const { client } = await provider({ model: "test", endpoint: "http://localhost:9000" }, {});
  await assert.rejects(
    client.decide({}, { sensitive: { type: "noul", criteria: {}, instructions: "Risk?" } }),
    /sensitivity/,
  );
});

test("decision settings override legacy model settings and retain fallbacks", async () => {
  const { cfg } = await provider(
    {},
    {
      OPENROUTER_API_KEY: "test",
      DECISION_MODEL: "current",
      JEV_MODEL: "old",
      DECISION_MAX_STEPS: "7",
      JEV_MAX_STEPS: "3",
      JEV_MAX_MS: "12000",
    },
  );
  assert.equal(cfg.model, "current");
  assert.equal(cfg.maxSteps, 7);
  assert.equal(cfg.maxMs, 12000);
});
