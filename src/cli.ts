import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { browser, transport } from "./browser.ts";
import { navigate, decideOnce } from "./jev/navigator.ts";
import { planSchema } from "./jev/tools.ts";
import { resolveConfig } from "./jev/config.ts";
import { createClient } from "./jev/client.ts";

async function main() {
  const {values:v} = parseArgs({options:{
    plan:{type:"string"}, goal:{type:"string"}, url:{type:"string"}, success:{type:"string"},
    session:{type:"string",default:"jev-runner"}, decide:{type:"boolean"}, close:{type:"boolean"},
    help:{type:"boolean"}, trace:{type:"boolean"}
  }});
  if (v.help) return console.log(`npm start -- [--session NAME] [--url URL] (--plan FILE | --goal TEXT [--success TEXT])
  --decide  propose one action on an existing session (single goal only)
  --trace   save detailed navigation traces under .traces/
  --close   close the named browser session and exit`);
  const batch = transport(v.session);
  if (v.close) { await batch([["close"]]); return console.log('{"status":"closed"}'); }
  if (v.plan && (v.goal || v.success)) throw Error("Choose --plan or --goal");
  const input = v.plan ? JSON.parse(readFileSync(v.plan,"utf8").replace(/^\uFEFF/,"")) :
    {goal:v.goal,success_criteria:v.success || v.goal};
  const args = planSchema.parse({...input,tabId:1,start_url:v.url ?? input.start_url});
  if (args.start_url && !/^https?:\/\//i.test(args.start_url)) throw Error("Use an HTTP(S) URL");
  if (args.goal && args.subgoals) throw Error("Choose goal or subgoals");
  if (!args.goal && !args.subgoals?.length && !args.questions?.length && !args.final_check)
    throw Error("Provide --goal or --plan. See --help.");
  if (args.explore && args.explore !== "never") throw Error("Region maps require the Chrome extension");
  args.explore = "never";
  const env = process.env;
  const cfg = resolveConfig({...env, JEV_PROVIDER:"openrouter", OPENROUTER_BASE_URL:undefined,
    OPENROUTER_API_KEY:env.OPENROUTER_API_KEY || env.JEV_OPENROUTER_API_KEY},null);
  if (!cfg.apiKey) throw Error("Set OPENROUTER_API_KEY or JEV_OPENROUTER_API_KEY");
  cfg.tracesDir = v.trace ? resolve(".traces") : "";
  const client = createClient(cfg);
  const call = browser(batch);
  if (v.decide) {
    if (!args.goal || args.start_url) throw Error("--decide needs a single goal on an already open page");
    return console.log(JSON.stringify(await decideOnce(call,client,cfg,{...args,goal:args.goal,
      success_criteria:args.success_criteria || args.goal}),null,2));
  }
  const result = await navigate(call,client,cfg,args);
  console.log(JSON.stringify(result,null,2));
  if (result.status !== "done") process.exitCode = result.status === "error" ? 1 : 2;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
