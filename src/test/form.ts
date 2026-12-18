import { createServer } from "node:http";
import assert from "node:assert/strict";
import { browser, transport } from "../browser.ts";
import { renderRow } from "../core/shortlist.ts";
import { observe } from "../core/observe.ts";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";

const server = createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(`
    <div inert>Background library catalog</div>
    <dialog open aria-modal="true" aria-label="Reading list">
      <h1>Build a reading list</h1>
      <button>Book titles</button><button disabled>Reading order</button>
      <textarea aria-label="Book titles" placeholder="One title per line..."
        oninput="document.querySelector('#next').disabled=!this.value"></textarea>
      <button disabled id="next" onclick="document.querySelector('dialog').remove();document.querySelector('h2').hidden=false">Preview</button>
    </dialog>
    <h2 hidden>Reading list preview</h2>
    <nav aria-label="Main"><a href="/collections">Collections</a></nav>
    <main aria-label="Catalog"><div role="radiogroup"><button role="radio">Collections</button></div></main>
  `);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
const session = "db-form-" + process.pid;
const batch = transport(session);
const call = browser(batch);
const titles = "North Wind\n" + "South Shore ".repeat(32);
try {
  await batch([["open", url]]);
  async function read() {
    const obs = await observe(call, 1);
    if ("error" in obs) throw Error(obs.error);
    return obs;
  }
  const before = await read();
  assert(!before.visibleText?.includes("Background"));
  const field = before.rows.find((r) => r.role === "textbox" && r.name === "Book titles")!;
  assert.match(renderRow(field, "e1"), /multiline.*One title per line.*empty/);
  const start = Date.now();
  assert.equal(await call("browser_settle", { expect: "change", timeoutMs: 350 }), "ok");
  console.log("Static WAIT including CLI startup", Date.now() - start, "ms");
  const plan = {
    subgoals: [
      {
        goal: "Open the reading list dialog",
        success_criteria: "The Build a reading list heading appears",
        assertions: [{ type: "text_contains", value: "Build a reading list" }],
      },
      {
        goal: "Fill the Book titles textbox with the supplied Book titles text",
        success_criteria: "Book titles contains the supplied text",
        values: { "Book titles": titles },
        assertions: [{ type: "field_equals", role: "textbox", name: "Book titles", value: titles }],
        viewport: { width: 360, height: 740 },
        capture: "titles",
      },
      {
        goal: "Click Preview",
        success_criteria: "The reading list preview appears",
        assertions: [
          { type: "element_visible", role: "radio", name: "Collections" },
          { type: "text_contains", value: "Reading list preview" },
        ],
        capture: "catalog",
        capture_full_page: true,
        viewport: { width: 1366, height: 800 },
      },
    ],
  };
  const live = process.argv.includes("--live");
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "src/cli.ts",
      "--session",
      session,
      "--brief",
      "--plan-json",
      JSON.stringify(plan),
      "--resume",
      "2",
      ...(live ? [] : ["--adapter", "src/test/form-adapter.mjs", "--model", "fixture"]),
    ],
    { env: { ...process.env, DECISION_ALLOWED_DOMAINS: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  const code = await new Promise((r) => child.on("exit", r));
  console.log(output);
  assert.equal(code, 0);
  const result = JSON.parse(output);
  assert.deepEqual(
    result.subgoals.map((s: { i: number }) => s.i),
    [2, 3],
  );
  for (const [i, width] of [360, 1366].entries())
    assert.equal(readFileSync(result.subgoals[i].screenshot).readUInt32BE(16), width);
  const after = await read();
  assert.match(after.rows.find((r) => r.role === "radio")!.section, /radiogroup.*main Catalog/);
  assert.match(after.rows.find((r) => r.role === "link")!.section, /navigation Main/);
} finally {
  server.close();
  await batch([["close"]]);
}
