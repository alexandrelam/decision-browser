import test from "node:test";
import assert from "node:assert/strict";

import { browser, transport, BrowserTimeout, timeoutFor } from "../browser.ts";
import { planSchema } from "../core/tools.ts";

test("bounded snapshot retry never repeats settlement or actions", async () => {
  assert.equal(timeoutFor([["open", "about:blank"]]), 5000);
  assert.equal(timeoutFor([["click", "@e1"]]), 2000);
  assert.equal(timeoutFor([["screenshot", "out.png"]]), 3000);
  assert.equal(timeoutFor([["eval", "0"], ["snapshot"]]), 1500);
  const seen: string[][] = [];
  const call = browser(async (commands) => {
    seen.push(commands.map((c) => c[0]));
    throw new BrowserTimeout("Browser batch timed out");
  });
  await call("browser_settle", { readNext: true });
  assert.match(String(await call("browser_snapshot", {})), /timed out/);
  assert.deepEqual(seen, [
    ["eval", "snapshot", "eval"],
    ["snapshot", "eval"],
  ]);
  assert.equal(call.metrics.snapshot_retries, 1);
  await call("navigate", { url: "https://example.org" });
  assert.equal(seen.length, 3);
});
test("capture timeout checks the page again before any retry", async () => {
  let checks = 0,
    shots = 0;
  const url = "https://example.org/";
  const call = browser(
    async (commands) => {
      if (commands[0][0] === "snapshot") return [{ snapshot: "" }, { result: { url, selects: [], text: "Welcome" } }];
      if (commands[0][0] === "eval") return [{ result: checks++ ? "https://other.example/" : url }];
      shots++;
      throw new BrowserTimeout("Browser batch timed out");
    },
    { dir: "captures", allowed: (u) => u === url, automatic: false },
  );
  await call("browser_snapshot", {});
  assert.match(String(await call("browser_capture", { name: "test", index: 1, url })), /Page changed/);
  assert.equal(shots, 1);
  assert.equal(checks, 2);
});
test("count schema and uncertain absence", () => {
  assert(planSchema.safeParse({ tabId: 1, questions: [{ type: "count", key: "fields", role: "combobox" }] }).success);
  assert(!planSchema.safeParse({ tabId: 1, questions: [{ type: "count", key: "fields" }] }).success);
  assert(compactAnswer({ type: "extract_number", value: null, p_null: 0.507 })?.warning);
  assert(!compactAnswer({ type: "extract_number", value: null, p_null: 0.91 })?.warning);
});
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
  return { call, page, actions, act, screenshots: call.screenshots, observe: () => call("browser_snapshot", {}) };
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
  assert.equal(cfg.model, "typesafe/jev-1.16");
  assert.equal(cfg.baseUrl, "https://openrouter.ai/api/v1");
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
import { navigate } from "../core/navigator.ts";

test("route extraction separately and keep the final check, costs and valid values", async (t) => {
  const models: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: { body: string }) => {
    assert.equal(url, "https://openrouter.ai/api/v1/decisions");
    const { model, state, questions } = JSON.parse(init.body);
    models.push(model);
    if (model === "typesafe/jev-1.16") {
      assert.ok(questions.verified);
      assert.equal(questions.title, undefined);
      return Response.json({ answers: { verified: { type: "noul", noul: 1 } }, usage: { cost: 0.01 } });
    }
    assert.equal(state, "Welcome");
    assert.deepEqual(questions.title, { type: "extract_text", instructions: "title" });
    const answers = {
      title: { type: "extract_text", value: "Welcome", p_null: 0 },
      amount: { type: "extract_number", value: 0 },
      date: { type: "extract_date", value: "2026-03-01" },
      names: { type: "multi_extract_text", value: ["Ada", "Dana"], confidences: [0.9, 1] },
      missing: { type: "extract_text", value: null, guess: "ignored" },
      bad: { type: "extract_date", value: "2026-02-31" },
    };
    return Response.json({ answers, model, usage: { cost: 0.02 } });
  });
  const { cfg, client } = await provider({}, { OPENROUTER_API_KEY: "test" });
  const plan = planSchema.parse({
    tabId: 1,
    final_check: "Welcome",
    questions: Object.entries({
      title: "extract_text",
      amount: "extract_number",
      date: "extract_date",
      names: "multi_extract_text",
      missing: "extract_text",
      bad: "extract_date",
    }).map(([key, type]) => ({ key, type, question: key })),
  });
  const out = await navigate(fixture().call, client, cfg, plan);
  assert.deepEqual(models, ["typesafe/jev-1.16", "liquid/d1.2"]);
  assert.equal(out.status, "done");
  assert.equal(client.totals.cost_usd, 0.03);
  assert.equal(client.totals.resolved_model, models[0]);
  assert.equal(client.totals.extraction_model, models[1]);
  assert.deepEqual(out.answers?.title, { value: "Welcome", p_null: 0 });
  assert.equal(out.answers?.amount?.value, 0);
  assert.equal(out.answers?.date?.value, "2026-03-01");
  assert.deepEqual(out.answers?.names, { value: ["Ada", "Dana"], confidences: [0.9, 1] });
  assert.deepEqual(out.answers?.missing, { value: null });
  assert.ok(out.answers?.bad?.error);
});

test("extraction-only leg uses the configured endpoint and reports errors", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: { body: string }) => {
    calls.push(url + " " + JSON.parse(init.body).model);
    return new Response("Unsupported field", { status: 400 });
  });
  const { cfg, client } = await provider(
    { endpoint: "https://example.org/v1", model: "agent", "extraction-model": "reader" },
    {},
  );
  const out = await navigate(fixture().call, client, cfg, {
    tabId: 1,
    subgoals: [
      {
        goal: "Read",
        success_criteria: "Welcome",
        assertions: [{ type: "text_contains", value: "Welcome" }],
        questions: [{ type: "extract_text", key: "title", question: "title" }],
      },
    ],
  });
  assert.deepEqual(calls, ["https://example.org/v1/decisions reader"]);
  assert.match(out.subgoals?.[0]?.answers?.title?.error ?? "", /400/);
});

import { loginGate, sandboxConnection, showLogin } from "../browsers/sandbox.ts";
import { flags } from "../browser.ts";

test("the default sandbox shares a profile across headless and interactive launches only", () => {
  const { name, options } = sandboxConnection();
  assert.equal(name, "decision-browser");
  assert.match(options.profile!, /\.decision-browser[\\/]profile$/);
  for (const headed of [true, false]) {
    assert.deepEqual(flags(name, { ...options, headed }), [
      "--session",
      name,
      "--profile",
      options.profile,
      "--headed",
      String(headed),
    ]);
  }
  assert.equal(sandboxConnection("parallel").options.profile, undefined);
  for (const mode of [{ cdp: "9222" }, { autoConnect: true }, { pinTab: true }]) {
    const attached = sandboxConnection(undefined, mode);
    assert.notEqual(attached.name, name);
    assert.equal(attached.options.profile, undefined);
    assert.throws(() => sandboxConnection(name, mode));
  }
});

test("login detection withholds page data and screenshots and stops retries", async () => {
  let batches = 0;
  const login = { url: "https://site.test/login?token=private", headless: true };
  const call = browser(
    async () => {
      batches++;
      return [{ snapshot: "secret" }, { result: { login } }];
    },
    { dir: "captures", allowed: () => true },
    true,
  );
  for (const op of ["browser_snapshot", "browser_snapshot", "browser_act"]) {
    assert.equal(await call(op, {}), "Error: Manual login required");
  }
  assert.equal(batches, 1);
  assert.deepEqual(call.login(), login);
  assert.deepEqual(call.screenshots, []);
});

test("manual handoff respects domain limits and preserves an already visible login", async () => {
  const login = { url: "https://site.test/login?token=private", headless: true };
  const opened: string[] = [];
  const open = async (url: string) => opened.push(url);
  assert.equal((await showLogin(login, () => false, open)).status, "blocked");
  assert.equal((await showLogin({ ...login, headless: false }, () => true, open)).status, "needs_help");
  assert.deepEqual(opened, []);
  const result = await showLogin(login, () => true, open);
  assert.equal(result.login_required, true);
  assert.equal(result.window_opened, true);
  assert.deepEqual(opened, [login.url]);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  const failure = await showLogin(
    login,
    () => true,
    async () => {
      throw Error("private");
    },
  );
  assert.equal(failure.window_opened, false);
  assert.doesNotMatch(JSON.stringify(failure), /private/);
});

test("the browser probe distinguishes login gates from optional sign-in links", () => {
  const probe = new Function("document", "location", "getComputedStyle", "return (" + loginGate.toString() + ")()");
  function check(text: string, fields: string[], pathname = "/") {
    const element = { getClientRects: () => [{}], textContent: text };
    return probe(
      {
        body: { innerText: text },
        querySelectorAll: (selector: string) =>
          fields.some((field) => selector.split(",").includes(field)) ? [element] : [],
      },
      { pathname },
      () => ({ visibility: "visible" }),
    );
  }
  assert.equal(check("Sign in", ["a"]), false);
  assert.equal(check("Newsletter", ["input[type=email]", "button"]), false);
  assert.equal(check("Account", ["input[type=password]"]), true);
  assert.equal(check("Verify", ['input[autocomplete~="one-time-code"]']), true);
  assert.equal(check("Welcome", ["input[type=email]"], "/signin"), true);
  assert.equal(check("Sign in to continue", []), true);
});

test("batched settle reads are single-use and never replace pre-action validation", async () => {
  const batches: string[][] = [];
  const call = browser(async (commands) => {
    batches.push(commands.map((c) => c[0]));
    if (commands[0][0] === "click") return [];
    const data = [
      { snapshot: '- button "Go" [ref=e1]', refs: { e1: { role: "button", name: "Go" } } },
      { result: { url: "https://example.org", text: "A", selects: [] } },
    ];
    return commands.length === 3 ? [{ result: 1 }, ...data] : data;
  });
  await call("browser_settle", { expect: "dom", readNext: true });
  await call("browser_snapshot", {});
  assert.equal(
    await call("browser_act", { operation: "CLICK", ref: "e1", expect: { role: "button", name: "Go" } }),
    "ok",
  );
  assert.deepEqual(batches, [["eval", "snapshot", "eval"], ["snapshot", "eval"], ["click"]]);
});
test("named captures recheck redirects and manual login before writing", async () => {
  for (const next of ["https://other.example/", { login: { url: "https://example.org/login", headless: true } }]) {
    let shots = 0;
    const call = browser(
      async (commands) => {
        if (commands[0][0] === "snapshot")
          return [{ snapshot: "" }, { result: { url: "https://example.org/", text: "", selects: [] } }];
        if (commands[0][0] === "screenshot") shots++;
        return [{ result: next }];
      },
      { dir: "unused", automatic: false, allowed: () => true },
      true,
    );
    await call("browser_snapshot", {});
    assert.match(
      String(await call("browser_capture", { name: "check", url: "https://example.org/", index: 1 })),
      /^Error:/,
    );
    assert.equal(shots, 0);
    assert.equal(!!call.login(), typeof next === "object");
  }
});

import { recoverNumbers, compactAnswer } from "../core/questions.ts";
import type { CompactAnswer, PageQuestion } from "../core/types.ts";

test("numeric recovery batches only contradictory nulls and refuses unsupported or ambiguous excerpts", async () => {
  const answers: Record<string, CompactAnswer | null> = {};
  const fields: PageQuestion[] = [];
  const raw: Record<string, string> = {
    ok: "21 days",
    range: "4–8 weeks",
    invented: "42 hours",
    partial: "5",
    empty: "",
    absent: "",
    zero: "",
  };
  for (const key of Object.keys(raw)) {
    fields.push({ key, type: "extract_number", question: key });
    answers[key] = compactAnswer({
      type: "extract_number",
      value: key === "zero" ? 0 : null,
      p_null: key === "absent" ? 0.95 : 0.04,
    });
  }
  let calls = 0;
  await recoverNumbers(
    async (_, qs) => {
      calls++;
      assert.deepEqual(Object.keys(qs), ["ok", "range", "invented", "partial", "empty"]);
      return {
        answers: Object.fromEntries(
          Object.keys(qs).map((k) => [k, { type: "extract_text", value: raw[k], p_null: 0.01 }]),
        ),
        ms: 1,
        model: null,
        raw: null,
        usage: { cost: 0 },
      };
    },
    "Loan period 21 days, 4–8 weeks, 15 copies",
    fields,
    answers,
  );
  assert.equal(calls, 1);
  assert.deepEqual(answers.ok, { value: 21, evidence: "21 days", fallback: "extract_text" });
  for (const k of ["range", "invented", "partial", "empty"]) {
    assert.equal(answers[k]?.value, null);
    assert.ok(answers[k]?.warning);
  }
  assert.equal(answers.absent?.warning, undefined);
  assert.equal(answers.zero?.value, 0);
});
