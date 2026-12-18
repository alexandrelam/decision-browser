import { createServer } from "node:http";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { browser, transport } from "../browser.ts";
const session = "db-smoke-" + process.pid;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    "<title>Reading room</title>" +
      (req.url === "/library"
        ? '<h1>Library</h1><a href="/book">North Wind</a>'
        : req.url === "/book"
          ? "<h1>North Wind</h1><p>Author Ada Rivers</p>"
          : '<h1>Reading room</h1><a href="/library">Open library</a><input aria-label="Search"><select aria-label="Language"><option value="fr">French</option><option value="en">English</option></select>'),
  );
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port + "/";
const batch = transport(session);
const call = browser(batch);
try {
  const local = process.argv.includes("--local");
  if (local || process.argv.includes("--live")) {
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        "src/cli.ts",
        "--session",
        session,
        ...(local ? ["--adapter", "examples/fixture.mjs", "--model", "fixture"] : []),
        "--plan",
        "examples/plan.json",
        "--url",
        url,
      ],
      {
        stdio: ["ignore", "pipe", "inherit"],
        env: {
          ...process.env,
          ...(local ? { OPENROUTER_API_KEY: "", JEV_OPENROUTER_API_KEY: "", DECISION_BASE_URL: "" } : {}),
          DECISION_ALLOWED_DOMAINS: "127.0.0.1",
          DECISION_BUDGET_USD: "0.02",
        },
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    const code = await new Promise((r) => child.on("exit", r));
    console.log(output);
    assert.equal(code, 0);
    if (local) assert.equal(JSON.parse(output).usage.resolved_model, "fixture");
    assert.equal(JSON.parse(output).final_url, url + "book");
  } else {
    assert.equal(await call("navigate", { url }), "ok");
    for (const [role, name, operation, value] of [
      ["textbox", "Search", "TYPE_TEXT", "two words & café"],
      ["combobox", "Language", "SELECT", "en"],
      ["link", "Open library", "CLICK", ""],
      ["link", "North Wind", "CLICK", ""],
    ]) {
      const snap = JSON.parse(String(await call("browser_snapshot", {})));
      const row = snap.rows.find((r: { name: string }) => r.name === name);
      assert.ok(row, JSON.stringify(snap));
      assert.equal(await call("browser_act", { operation, ref: row.ref, expect: { role, name }, value }), "ok");
      if (operation !== "CLICK") {
        const [check] = await batch([
          [
            "eval",
            operation === "SELECT" ? "document.querySelector('select').value" : "document.querySelector('input').value",
          ],
        ]);
        assert.equal((check as { result: string }).result, value);
      }
    }
    assert.equal(JSON.parse(String(await call("browser_snapshot", {}))).url, url + "book");
    console.log("Browser smoke passed");
  }
} finally {
  server.close();
  await batch([["close"]]);
}
