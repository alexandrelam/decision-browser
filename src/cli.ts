#!/usr/bin/env node
import { parseArgs } from "node:util";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { domainAllowed } from "./core/verification.ts";
import { resolve } from "node:path";
import { sandboxConnection, showLogin } from "./browsers/sandbox.ts";
import { browser, transport } from "./browser.ts";
import { navigate, decideOnce, type DecideOnceResult } from "./core/navigator.ts";
import { planSchema } from "./core/tools.ts";
import { localCounter, provider } from "./provider.ts";

function briefDecision(r: DecideOnceResult) {
  const { status, operation, target_ref, target_label, confidence, reason, decision_ms } = r;
  return {
    status,
    operation,
    target_ref,
    target_label,
    confidence,
    reason,
    decision_ms,
    targets: r.probabilities?.target,
    operations: r.probabilities?.operation,
  };
}
async function main() {
  const startup_ms = Math.round(performance.now());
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
      "plan-json": { type: "string" },
      brief: { type: "boolean" },
      compact: { type: "boolean" },
      quiet: { type: "boolean" },
      "capture-dir": { type: "string" },
      resume: { type: "string" },
      "skip-current": { type: "boolean" },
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
    return console.log(`decision-browser [--session NAME] [--url URL] (--plan FILE | --goal TEXT [--success TEXT])
  --session NAME  reuse a named agent-browser session or create one (default persistent profile when omitted)
  --plan-json JSON  pass a plan inline instead of --plan FILE
  --resume N  continue original plan at subgoal N (1-based), without opening start_url
  --skip-current  with --resume, skip the manually completed subgoal
  --brief  short navigation steps or compact decision preview
  --compact  retain full navigation details with step indices per subgoal
  --capture-dir PATH  save requested screenshots together without overwriting existing names
  --quiet  suppress only the provider privacy notice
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
  if (v.compact && (v.brief || v.decide)) throw Error("--compact requires full navigation output");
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
  const inline = v["plan-json"];
  const planned = v.plan !== undefined || inline !== undefined;
  if ((inline !== undefined && v.plan !== undefined) || (planned && (v.goal || v.success)))
    throw Error("Choose one of --plan, --plan-json or --goal");
  const input = planned
    ? JSON.parse((inline ?? readFileSync(v.plan!, "utf8")).replace(/^\uFEFF/, ""))
    : { goal: v.goal, success_criteria: v.success || v.goal };
  const args = planSchema.parse({ ...input, tabId: 1, start_url: v.url ?? input.start_url });
  if (v["skip-current"] && !v.resume) throw Error("--skip-current requires --resume N");
  let subgoalOffset = 0;
  if (v.resume !== undefined) {
    const index = Number(v.resume) - 1 + Number(!!v["skip-current"]);
    if (!/^[1-9]\d*$/.test(v.resume) || v.url !== undefined || v.cdp || v["auto-connect"] || !args.subgoals?.[index])
      throw Error("--resume needs an existing session, a valid subgoal number and no new URL or attachment");
    subgoalOffset = index;
    delete args.start_url;
    args.subgoals = args.subgoals.slice(index);
  }
  if (args.start_url && !/^https?:\/\//i.test(args.start_url)) throw Error("Use an HTTP(S) URL");
  if (args.goal && args.subgoals) throw Error("Choose goal or subgoals");
  if (!args.goal && !args.subgoals?.length && !args.questions?.length && !args.final_check)
    throw Error("Provide --goal or --plan. See --help.");

  args.explore = "never";
  const setup = performance.now();
  const localOnly =
    !args.goal && !args.subgoals?.length && !args.final_check && args.questions?.every((q) => q.type === "count");
  const { cfg, client } = localOnly ? localCounter() : await provider(v);
  const provider_setup_ms = Math.round(performance.now() - setup);
  cfg.tracesDir = v.trace ? resolve(".traces") : "";
  let capture;
  if (v.screenshots || args.subgoals?.some((s) => s.capture)) {
    const folder = resolve(v["capture-dir"] || ".traces");
    mkdirSync(folder, { recursive: true });
    capture = {
      automatic: !!v.screenshots,
      shared: !!v["capture-dir"],
      dir: v["capture-dir"] ? folder : mkdtempSync(resolve(folder, "screenshots-")),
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
  const ready_ms = Math.round(performance.now());
  const result = v.decide
    ? await decideOnce(call, client, cfg, {
        ...args,
        goal: args.goal!,
        success_criteria: args.success_criteria || args.goal!,
      })
    : await navigate(call, client, cfg, { ...args, subgoalOffset });
  if (result.usage && typeof result.usage === "object")
    Object.assign(result.usage, { startup_ms, provider_setup_ms, ready_ms, total_ms: Math.round(performance.now()) });
  const output =
    v.brief && v.decide
      ? briefDecision(result as DecideOnceResult)
      : v.brief && "steps" in result
        ? {
            status: result.status,
            reason: result.reason,
            final_url: result.final_url,
            steps: result.steps?.map((s) =>
              [
                s.operation,
                s.target_label,
                "p=" + s.confidence,
                s.operation_alternative
                  ? "(other operation " + s.operation_alternative.choice + " " + s.operation_alternative.p + ")"
                  : "",
                s.alternatives?.length ? "(alt " + s.alternatives[0].label + " " + s.alternatives[0].p + ")" : "",
                s.ms + "ms",
                s.timing && s.ms >= 2000
                  ? "(slow: " +
                    Object.entries(s.timing)
                      .filter(([k]) => k.endsWith("_ms") && k !== "browser_ms")
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 1)
                      .map(([k, v]) => k.slice(0, -3) + " " + v + "ms")
                      .join("") +
                    ")"
                  : "",
              ]
                .filter(Boolean)
                .join(" "),
            ),
            subgoals: result.subgoals?.map(
              ({
                i,
                status,
                alternatives,
                screenshot,
                capture_warning,
                completion_conflict,
                answers,
                reason,
                answers_note,
              }) => ({
                i,
                status,
                alternatives,
                screenshot,
                capture_warning,
                completion_conflict,
                answers,
                reason: reason ?? undefined,
                answers_note,
              }),
            ),
            answers: result.answers,
            answers_note: result.answers_note,
            run_id: result.run_id,
          }
        : v.compact && "subgoals" in result
          ? {
              ...result,
              subgoals: result.subgoals?.map(({ steps, ...leg }) => ({ ...leg, step_indices: steps.map((s) => s.i) })),
            }
          : result;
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
          ...output,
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
  if (v.decide) return console.log(JSON.stringify(output, null, 2));

  console.log(JSON.stringify(v.screenshots ? { ...output, screenshots: call.screenshots } : output, null, 2));
  if (result.status !== "done") process.exitCode = result.status === "error" ? 1 : 2;
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
