import { pathToFileURL } from "node:url";
import { configuredModel, resolveConfig } from "./core/config.ts";
import { createClient, type Adapter } from "./core/client.ts";

type Options = { quiet?: boolean; model?: string; "extraction-model"?: string; endpoint?: string; adapter?: string };

export function localCounter() {
  const cfg = resolveConfig(process.env);
  return {
    cfg,
    client: createClient(
      { ...cfg, provider: "local count", apiKey: "", baseUrl: "" },
      {
        quiet: true,
        adapter: async () => {
          throw Error("Count-only runs cannot request decisions");
        },
      },
    ),
  };
}
export async function provider(options: Options, env = process.env) {
  const endpoint = options.endpoint ?? env.DECISION_BASE_URL;
  const model = options.model ?? configuredModel(env);
  if (options.adapter && endpoint) throw Error("Choose either --adapter or a Decisions endpoint");
  if ((options.adapter || endpoint) && !model) throw Error("Specify --model for a custom provider");
  const cfg = resolveConfig({ ...env, DECISION_MODEL: model });
  let adapter: Adapter | undefined;
  if (options.adapter) {
    // Only the operator can load code. Plans and model responses cannot select a module.
    cfg.provider = "local adapter";
    cfg.apiKey = "";
    cfg.baseUrl = "";
    adapter = (await import(pathToFileURL(options.adapter).href)).decide;
    if (typeof adapter !== "function") throw Error("Adapter must export a decide function");
  } else if (endpoint) {
    const url = new URL(endpoint);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      )
    )
      throw Error("Use an HTTPS base URL or localhost without credentials, query or fragment");
    cfg.provider = url.origin;
    cfg.baseUrl = url.href;
    cfg.apiKey = env.DECISION_API_KEY || "";
  } else if (!cfg.apiKey) throw Error("Set OPENROUTER_API_KEY for the default provider");
  const extractionModel = options["extraction-model"] || env.DECISION_EXTRACTION_MODEL;
  if (extractionModel) cfg.extractionModel = extractionModel;
  else if (!endpoint && !adapter && /^~?typesafe\/jev/.test(cfg.model)) cfg.extractionModel = "liquid/d1.2";
  return { cfg, client: createClient(cfg, { adapter, quiet: options.quiet }) };
}
