import { parseArgs } from "node:util";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { transport } from "../src/browser.ts";
import type { NavigateResult } from "../src/core/navigator.ts";
import { summarize, type Trial } from "./stats.ts";

const { values: v } = parseArgs({
  options: {
    case: { type: "string", default: "fixture" },
    runs: { type: "string", default: "1" },
    cdp: { type: "string" },
    "auto-connect": { type: "boolean" },
    model: { type: "string" },
    adapter: { type: "string" },
    out: { type: "string" },
  },
});
const count = Number(v.runs);
if (!Number.isInteger(count) || count < 1 || count > 100) throw Error("Choose 1–100 runs");
if (!/^[a-z-]+$/.test(v.case)) throw Error("Invalid case");
const local = v.case === "fixture";
const connection = { cdp: v.cdp || process.env.DECISION_BENCH_CDP, autoConnect: v["auto-connect"], pinTab: true };
const attached = !!(connection.cdp || connection.autoConnect);
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    req.url === "/book"
      ? "<h1>North Wind</h1><p>Author Ada Rivers</p>"
      : req.url === "/library"
        ? '<h1>Library</h1><a href="/book">North Wind</a>'
        : '<h1>Reading room</h1><a href="/library">Open library</a>',
  );
});
if (local) await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const address = server.address();
const base = address && typeof address !== "string" ? "http://127.0.0.1:" + address.port + "/" : "";
type Case = { start: string; ready: string; end: string; proof: string; answer?: { key: string; choice: string } };
const target: Case = local
  ? { start: base, ready: "Open library", end: base + "book", proof: "Author Ada Rivers" }
  : JSON.parse(readFileSync("benchmarks/cases/" + v.case + ".json", "utf8"));
const plan = local ? "examples/plan.json" : "benchmarks/plans/" + v.case + ".json";
const trials: Trial[] = [];
function invoke(session: string) {
  const args = ["--experimental-strip-types", "src/cli.ts", "--session", session, "--pin-tab", "--plan", plan];
  if (local) args.push("--adapter", "examples/fixture.mjs", "--model", "fixture");
  else {
    if (v.model) args.push("--model", v.model);
    if (v.adapter) args.push("--adapter", v.adapter);
  }
  const env = {
    ...process.env,
    DECISION_ALLOWED_DOMAINS: new URL(target.start).hostname,
    DECISION_BUDGET_USD: "0.02",
    ...(local ? { DECISION_BASE_URL: "", OPENROUTER_API_KEY: "", JEV_OPENROUTER_API_KEY: "" } : {}),
  };
  return new Promise<NavigateResult>((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      { env, windowsHide: true, timeout: 70000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && err.code !== 2) return reject(Error(stderr.slice(-300) || "CLI failed"));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(Error("CLI returned invalid JSON"));
        }
      },
    );
  });
}
const session = "db-bench-" + process.pid;
const batch = transport(session, connection);
async function trial(round: number): Promise<Trial> {
  const [tab] = (await batch([["tab", "new", target.start]])) as [{ targetId: string }];
  if (!tab.targetId) throw Error("Missing benchmark tab ID");
  try {
    const [, , page] = (await batch([
      ["tab", tab.targetId],
      ["wait", "--text", target.ready],
      ["get", "url"],
    ])) as [unknown, unknown, { url: string }];
    if (page.url !== target.start) throw Error("Unexpected initial page");
    const started = Date.now();
    const result = await invoke(session);
    const elapsed_ms = Date.now() - started;
    const [check] = (await batch([
      ["eval", "({url:location.href,matched:document.body.innerText.includes(" + JSON.stringify(target.proof) + ")})"],
    ])) as [{ result: { url: string; matched: boolean } }];
    const url_ok = check.result.url === target.end;
    const proof_ok = check.result.matched === true;
    const answer_ok = !target.answer || result.answers?.[target.answer.key]?.choice === target.answer.choice;
    const verified = url_ok && proof_ok && answer_ok;
    return {
      round,
      pass: verified && result.status === "done",
      false_success: !verified && result.status === "done",
      status: result.status,
      elapsed_ms,
      url_ok,
      proof_ok,
      answer_ok,
      actions: result.steps?.length ?? 0,
      usage: result.usage ?? {},
    };
  } finally {
    await batch([["tab", "close", tab.targetId]]);
  }
}
try {
  for (let i = 1; i <= count; i++) {
    const row = await trial(i);
    trials.push(row);
    console.error("Trial", i, row.status, row.pass ? "pass" : "fail", row.elapsed_ms, "ms");
    if (v.out) writeFileSync(v.out, JSON.stringify({ case: v.case, summary: summarize(trials), trials }, null, 2));
  }
  console.log(JSON.stringify(summarize(trials), null, 2));
  if (trials.some((r) => !r.pass)) process.exitCode = 2;
} finally {
  server.close();
  if (!attached) await batch([["close"]]);
}
