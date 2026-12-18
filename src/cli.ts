import { parseArgs } from "node:util";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { domainAllowed } from "./core/verification.ts";
import { resolve } from "node:path";
import { sandboxConnection, showLogin } from "./browsers/sandbox.ts";
import { browser, transport } from "./browser.ts";
import { navigate, decideOnce } from "./core/navigator.ts";
import { planSchema } from "./core/tools.ts";
import { provider } from "./provider.ts";

async function main() {
  const { values: v } = parseArgs({
    options: {
      "extraction-model": { type: "string" },
      model: { type: "string" },
      endpoint: { type: "string" },
      adapter: { type: "string" },
      cdp: { type: "string" },
      "auto-connect": { type: "boolean" },
      "pin-tab": { type: "boolean" },
      plan: { type: "string" },
      goal: { type: "string" },
      url: { type: "string" },
      success: { type: "string" },
      session: { type: "string" },
      decide: { type: "boolean" },
      close: { type: "boolean" },
      help: { type: "boolean" },
      trace: { type: "boolean" },
      screenshots: { type: "boolean" },
    },
  });
  if (v.help)
    return console.log(`npm start -- [--session NAME] [--url URL] (--plan FILE | --goal TEXT [--success TEXT])
  --session NAME  use a separate session instead of the persistent sandbox with manual login
  --cdp PORT_OR_URL | --auto-connect   attach to a running browser (pins tab)
  --pin-tab  fail if the bound tab disappears
  --model ID  select a decision model (default OpenRouter Jev)
  --extraction-model ID  select a model for value questions (default liquid/d1.2 with OpenRouter Jev)
  --endpoint BASE  compatible API base, excluding /decisions
  --adapter FILE  trusted local module exporting decide()
  --decide  propose one action on an existing session (single goal only)
  --trace   save detailed navigation traces under .traces/
  --screenshots  save initial and post-action viewport PNGs under .traces/
  --close   close the named browser session and exit`);
  const attached = Boolean(v.cdp || v["auto-connect"]);
  if (v.screenshots && (v.close || v.decide)) throw Error("--screenshots requires a navigation run");
  if (attached && v.close) throw Error("Use agent-browser tab close with the dedicated tab ID for attached sessions");
  const { name, options } = sandboxConnection(v.session, {
    cdp: v.cdp,
    autoConnect: v["auto-connect"],
    pinTab: v["pin-tab"],
  });
  if (v.close) {
    await transport(name, options)([["close"]]);
    return console.log('{"status":"closed"}');
  }
  if (v.plan && (v.goal || v.success)) throw Error("Choose --plan or --goal");
  const input = v.plan
    ? JSON.parse(readFileSync(v.plan, "utf8").replace(/^\uFEFF/, ""))
    : { goal: v.goal, success_criteria: v.success || v.goal };
  const args = planSchema.parse({ ...input, tabId: 1, start_url: v.url ?? input.start_url });
  if (args.start_url && !/^https?:\/\//i.test(args.start_url)) throw Error("Use an HTTP(S) URL");
  if (args.goal && args.subgoals) throw Error("Choose goal or subgoals");
  if (!args.goal && !args.subgoals?.length && !args.questions?.length && !args.final_check)
    throw Error("Provide --goal or --plan. See --help.");

  args.explore = "never";
  const { cfg, client } = await provider(v);
  cfg.tracesDir = v.trace ? resolve(".traces") : "";
  let capture;
  if (v.screenshots) {
    mkdirSync(".traces", { recursive: true });
    capture = {
      dir: mkdtempSync(resolve(".traces", "screenshots-")),
      allowed: (url: string) => domainAllowed(url, cfg),
    };
  }

  const persistent = Boolean(options.profile);
  const batch = transport(name, persistent && args.start_url ? { ...options, headed: false } : options);
  if (attached && args.start_url && !v.decide) {
    // Avoid replacing the user's active page when explicitly attaching.
    const [tab] = (await batch([["tab", "new", "about:blank"]])) as [{ targetId?: string }];
    if (!tab.targetId) throw Error("Unable to pin a dedicated browser tab");
    await batch([["tab", tab.targetId]]);
    console.error("Pinned new tab", tab.targetId);
  }
  const call = browser(batch, capture, persistent);
  if (v.decide) {
    if (!args.goal || args.start_url) throw Error("--decide needs a single goal on an already open page");
  }
  const result = v.decide
    ? await decideOnce(call, client, cfg, {
        ...args,
        goal: args.goal!,
        success_criteria: args.success_criteria || args.goal!,
      })
    : await navigate(call, client, cfg, args);
  const login = call.login();
  if (login) {
    const handoff = await showLogin(
      login,
      (url) => domainAllowed(url, cfg),
      (url) => transport(name, { ...options, headed: true })([["open", url]]),
    );
    console.log(
      JSON.stringify(
        {
          ...result,
          ...handoff,
          final_url: "",
          final_title: "",
          page_excerpt: null,
          ...(capture ? { screenshots: call.screenshots } : {}),
        },
        null,
        2,
      ),
    );
    process.exitCode = 2;
    return;
  }
  if (v.decide) return console.log(JSON.stringify(result, null, 2));

  console.log(JSON.stringify(capture ? { ...result, screenshots: call.screenshots } : result, null, 2));
  if (result.status !== "done") process.exitCode = result.status === "error" ? 1 : 2;
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
