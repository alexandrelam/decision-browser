import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { transport } from "../src/browser.ts";

const { values } = parseArgs({
  options: { runs: { type: "string", default: "3" }, live: { type: "boolean" }, source: { type: "boolean" } },
});
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 100) throw Error("Use 1–100 runs");
const titles = "North Wind\nSouth Shore";
const html = `<!doctype html><meta charset=utf-8><title>Library</title>
<style>@media(min-width:700px){#more{display:none}}</style>
<button id="more" aria-controls="choices" aria-haspopup="menu" onclick="setTimeout(()=>document.querySelector('[role=menu]').hidden=false,60)">More</button>
<main><h2>Recent books</h2><p id="result"></p></main>
<div id="choices" role="menu" aria-label="Library" hidden>
<button role="menuitem" id="create" onclick="this.parentElement.hidden=true;document.querySelector('dialog').showModal()">New list</button></div>
<dialog aria-labelledby="heading"><h2 id="heading">Reading list</h2>
<textarea aria-label="Titles" oninput="document.querySelector('#preview').disabled=!this.value"></textarea>
<button id="preview" disabled onclick="document.querySelector('dialog').close();document.querySelector('#result').innerText='Preview ready: '+document.querySelector('textarea').value">Preview</button></dialog>`;
const server = createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(html);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
const session = "db-perf-" + process.pid;
const batch = transport(session);
mkdirSync(".traces", { recursive: true });
const dir = mkdtempSync(resolve(".traces", "performance-"));
const visible = (role: string, name: string) => ({ type: "element_visible", role, name });
const plan = {
  start_url: url,
  max_steps: 4,
  max_ms: 20000,
  subgoals: [
    {
      goal: 'Open the "More" menu',
      success_criteria: "New list is available",
      viewport: { width: 360, height: 740 },
      assertions: [visible("menuitem", "New list")],
    },
    {
      goal: 'Click "New list"',
      success_criteria: "Titles textbox appears",
      assertions: [visible("textbox", "Titles")],
    },
    {
      goal: "Fill the Titles textbox with the supplied Titles",
      success_criteria: "Titles contains the supplied text",
      values: { Titles: titles },
      assertions: [{ type: "field_equals", role: "textbox", name: "Titles", value: titles }],
    },
    {
      goal: 'Click "Preview"',
      success_criteria: "Preview ready appears",
      assertions: [{ type: "text_contains", value: "Preview ready" }],
      capture: "preview",
    },
  ],
};
async function runCli(
  live: boolean,
  args = ["--plan-json", JSON.stringify(plan), "--compact", "--trace"],
  expected?: number,
) {
  const child = spawn(
    process.execPath,
    [
      ...(values.source
        ? ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/cli.ts"]
        : ["dist/cli.js"]),
      "--session",
      session,
      "--capture-dir",
      dir,
      ...args,
      ...(live
        ? ["--model", "typesafe/jev-1.16"]
        : ["--model", "fixture", "--adapter", "benchmarks/performance-adapter.mjs"]),
    ],
    {
      env: {
        ...process.env,
        DECISION_BASE_URL: "",
        DECISION_ALLOWED_DOMAINS: "127.0.0.1",
        DECISION_BUDGET_USD: "0.01",
      },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  const code = await new Promise((r, reject) => {
    child.on("error", reject);
    child.on("close", r);
  });
  if (expected !== undefined) assert.equal(code, expected, out);
  if (!out) throw Error("CLI failed: " + code);
  return JSON.parse(out);
}
type Trial = {
  ms: number;
  ok: boolean;
  calls: number;
  waits: number;
  cost: number;
  startup?: number;
  outside?: number;
};
const samples: Record<
  string,
  { snapshots: number[]; steps: number[]; decisions: number[]; timeouts: number; retries: number }
> = {};
function stats(data: number[]) {
  const times = data.slice().sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  return times.length
    ? {
        samples: times.length,
        median_ms: (times[mid] + times[times.length - 1 - mid]) / 2,
        p95_ms: times[Math.ceil(times.length * 0.95) - 1],
        max_ms: times.at(-1),
      }
    : null;
}
const results: Record<string, Trial[]> = {};
async function trial(mode: string, i: number) {
  await batch([
    ["set", "viewport", "1024", "768"],
    ["open", "about:blank"],
  ]);
  let calls = 0,
    waits = 0,
    cost = 0,
    ok = true,
    startup,
    wall;
  let path = resolve(dir, "direct-" + i + ".png");
  const start = performance.now();
  if (mode === "direct") {
    const commands = [
      ["set", "viewport", "360", "740"],
      ["open", url],
      ["click", "#more"],
      ["wait", "#create"],
      ["click", "#create"],
      ["fill", "#heading + textarea", titles],
      ["click", "#preview"],
      ["screenshot", path],
    ];
    await batch(commands);
    calls = 1;
  } else {
    const result = await runCli(mode === "live");
    if (result.status === "done") {
      assert(
        result.subgoals.every(
          (leg: { steps?: unknown; step_indices: number[] }) => !leg.steps && Array.isArray(leg.step_indices),
        ),
      );
      assert.equal(result.usage.total_ms >= result.usage.wall_ms, true);
    }
    const sample = (samples[mode] ??= { snapshots: [], steps: [], decisions: [], timeouts: 0, retries: 0 });
    for (const item of result.usage?.cli_batches ?? [])
      if (item.commands.includes("snapshot")) sample.snapshots.push(item.ms);
    for (const step of result.steps ?? []) {
      sample.steps.push(step.ms);
      if (step.timing?.decision_ms > 0) sample.decisions.push(step.timing.decision_ms);
    }
    sample.timeouts += result.usage?.browser_timeouts ?? 0;
    sample.retries += result.usage?.snapshot_retries ?? 0;
    calls = result.usage?.cli_invocations ?? 0;
    cost = result.usage?.cost_usd ?? 0;
    startup = result.usage?.startup_ms;
    wall = result.usage?.wall_ms;
    waits = result.steps?.filter((s: { operation: string }) => s.operation === "WAIT").length ?? 0;
    ok = result.status === "done";
    path = result.subgoals?.at(-1)?.screenshot;
    if (!ok)
      console.error(mode, result.status, result.reason, JSON.stringify(result.steps), result.page_excerpt?.interactive);
  }
  const ms = Math.round(performance.now() - start);
  const [check] = (await batch([
    [
      "eval",
      "({text:document.querySelector('#result')?.innerText,width:innerWidth,closed:!document.querySelector('dialog[open]')})",
    ],
  ])) as [{ result: { text: string; width: number; closed: boolean } }];

  ok = !!(
    ok &&
    path &&
    check.result.width === 360 &&
    check.result.closed &&
    check.result.text?.replace(/\s+/g, " ") === "Preview ready: North Wind South Shore" &&
    readFileSync(path).readUInt32BE(16) === 360
  );
  (results[mode] ??= []).push({
    ms,
    ok,
    calls,
    waits,
    cost,
    startup,
    outside: wall === undefined ? undefined : ms - wall,
  });
  if (!ok) process.exitCode = 2;
}
try {
  // Untimed checks exercise the user-facing modes before comparing the same workload.
  await batch([
    ["set", "viewport", "360", "740"],
    ["open", url],
  ]);
  const count = await runCli(
    false,
    ["--plan-json", JSON.stringify({ questions: [{ type: "count", key: "buttons", role: "button" }] })],
    0,
  );
  assert.equal(count.answers.buttons.value, 1);
  assert.equal(count.usage.requests, 0);
  const preview = await runCli(false, ["--decide", "--brief", "--quiet", "--goal", plan.subgoals[0].goal], 0);
  assert.equal(preview.operation, "CLICK");
  assert(!("usage" in preview) && Array.isArray(preview.targets));
  const recovery = [
    "--plan-json",
    JSON.stringify({
      subgoals: [
        { goal: 'Open "Missing"', success_criteria: "Missing item appears" },
        {
          goal: "Check catalog",
          success_criteria: "More is present",
          assertions: [visible("button", "More")],
          capture: "recovery",
        },
      ],
    }),
    "--brief",
  ];
  const stop = await runCli(false, recovery, 2);
  assert.equal(stop.status, "needs_help");
  const resume = [...recovery, "--resume", "1", "--skip-current"];
  const first = (await runCli(false, resume, 0)).subgoals[0];
  const second = (await runCli(false, resume, 0)).subgoals[0];
  assert.equal(first.i, 2);
  assert.notEqual(first.screenshot, second.screenshot);
  for (const shot of [first.screenshot, second.screenshot]) assert.equal(readFileSync(shot).readUInt32BE(16), 360);
  const modes = ["direct", "fixture", ...(values.live ? ["live"] : [])];
  for (let i = 0; i < runs; i++) for (const mode of modes) await trial(mode, i);
  for (const [mode, rows] of Object.entries(results)) {
    const times = rows.map((r) => r.ms).sort((a, b) => a - b);
    const mid = Math.floor(times.length / 2);
    console.log(
      JSON.stringify({
        mode,
        runs,
        max_ms: times.at(-1),
        success_rate: rows.filter((r) => r.ok).length / runs,
        ...(samples[mode]
          ? {
              snapshot_batches: stats(samples[mode].snapshots),
              action_steps: stats(samples[mode].steps),
              decision_time_per_step: stats(samples[mode].decisions),
              browser_timeouts: samples[mode].timeouts,
              snapshot_retries: samples[mode].retries,
            }
          : {}),
        passed: rows.filter((r) => r.ok).length,
        median_ms: (times[mid] + times[times.length - 1 - mid]) / 2,
        p95_ms: times[Math.ceil(times.length * 0.95) - 1],
        rows,
      }),
    );
  }
} finally {
  server.close();
  await batch([["close"]]);
}
