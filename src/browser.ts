import { execFile } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runSignal } from "./core/budgets.ts";
import { loginGate, type Login } from "./browsers/sandbox.ts";
import { executable } from "./browsers/binary.ts";
import { settleExpression } from "./browsers/settle.ts";
import type { CallTool, RowOption } from "./core/types.ts";

type Meta = {
  login?: Login;
  url: string;
  title: string;
  text: string;
  scroll: { y: number; height: number; viewport: number };
  selects: { name: string; options: RowOption[] }[];
};
type Tree = { snapshot: string; origin?: string; refs?: Record<string, { role: string; name?: string }> };
type Batch = (commands: string[][]) => Promise<unknown[]>;
export type Connection = { cdp?: string; autoConnect?: boolean; pinTab?: boolean; profile?: string; headed?: boolean };
export function flags(session: string, opts: Connection = {}) {
  if (!/^[\w-]{1,48}$/.test(session)) throw Error("Invalid session name");
  if (opts.cdp && opts.autoConnect) throw Error("Choose --cdp or --auto-connect");
  return [
    "--session",
    session,
    ...(opts.profile ? ["--profile", opts.profile] : []),
    ...(opts.headed === undefined ? [] : ["--headed", String(opts.headed)]),
    ...(opts.cdp ? ["--cdp", opts.cdp] : opts.autoConnect ? ["--auto-connect"] : []),
    ...(opts.pinTab || opts.cdp || opts.autoConnect ? ["--pin-tab"] : []),
  ];
}
export function browserEnv() {
  const env = { ...process.env };
  delete env.OPENROUTER_API_KEY;
  delete env.JEV_OPENROUTER_API_KEY;
  delete env.DECISION_API_KEY;
  delete env.DECISION_BENCH_CDP;
  delete env.DB_BRAVE_ENDPOINT;
  return env;
}

export function transport(session: string, opts: Connection = {}): Batch {
  const argv = flags(session, opts);
  const { file, args } = executable();
  const env = browserEnv();
  return (commands) =>
    new Promise((resolve, reject) => {
      const signal = runSignal();
      signal?.throwIfAborted();
      const child = execFile(
        file,
        [...args, ...argv, "batch", "--json", "--omit-command", "--bail"],
        { env, signal, windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout, stderr) => {
          try {
            const rows = JSON.parse(stdout || "null");
            if (!Array.isArray(rows)) throw Error(rows?.error || stderr || err?.message || "Empty CLI response");
            const failure = rows.find((row: { success: boolean }) => !row.success);
            if (failure || err || rows.length !== commands.length)
              throw Error(failure?.error || err?.message || "Incomplete batch");
            resolve(rows.map((row: { result: unknown }) => row.result));
          } catch (error) {
            reject(error);
          }
        },
      );
      child.stdin!.on("error", reject);
      child.stdin!.end(JSON.stringify(commands));
    });
}

// Static browser-side code only. No page text or model output is interpolated.
const metadata = (limit: number, guard: boolean) =>
  (guard
    ? `(${loginGate.toString()})() ? {login:{url:location.href,headless:navigator.userAgent.includes("HeadlessChrome")}} : `
    : "") +
  "({url:location.href,title:document.title,text:document.body.innerText.slice(0," +
  limit +
  ")," +
  "scroll:{y:scrollY,height:document.documentElement.scrollHeight,viewport:innerHeight}," +
  'selects:Array.from(document.querySelectorAll("select"),s=>({name:s.getAttribute("aria-label")||s.labels?.[0]?.innerText||"",' +
  "options:Array.from(s.options,o=>({label:o.label,value:o.value,selected:o.selected}))}))})";

export function rowsFrom(snapshot: Tree, meta: Meta) {
  let section = "";
  const rows = [];
  for (const line of snapshot.snapshot.split("\n")) {
    const match = line.match(/\[([^\]]*\bref=(e\d+)[^\]]*)\]/);
    if (!match) continue;
    const [, attrs, ref] = match;
    const flags = attrs.split(", url=")[0];
    const item = snapshot.refs?.[ref];
    if (!item) continue;
    const role = item.role;
    const name = (item.name ?? "").replace(/\s+/g, " ").trim();
    if (role === "heading") section = name;
    const selects = role === "combobox" || role === "listbox" ? meta.selects.filter((s) => s.name.trim() === name) : [];
    const options = selects.length === 1 ? selects[0].options : undefined;
    const value =
      options?.find((o) => o.selected)?.value ??
      (/^(textbox|searchbox|spinbutton|combobox)$/.test(role)
        ? line.slice(match.index! + match[0].length).replace(/^:\s*/, "")
        : "");
    const href = role === "link" ? (attrs.match(/(?:^|, )url=(.*)$/)?.[1] ?? "") : "";
    rows.push({
      ref,
      role,
      name,
      href,
      section,
      options,
      value,
      indent: line.length - line.trimStart().length,
      disabled: /\bdisabled\b/.test(flags),
      readonly: /\breadonly\b/.test(flags),
      checked: /\bchecked\b/.test(flags) ? !flags.includes("checked=false") : undefined,
      selected: /\bselected\b/.test(flags) ? !flags.includes("selected=false") : undefined,
      expanded: /\bexpanded\b/.test(flags) ? !flags.includes("expanded=false") : undefined,
    });
  }
  return rows;
}

export function browser(
  execute: Batch,
  capture?: { dir: string; allowed: (url: string) => boolean },
  guardLogin = false,
) {
  let login: Login | undefined;
  const screenshots: { operation: string; url: string; path?: string; error?: string }[] = [];
  let pending = "initial";
  const metrics = { cli_invocations: 0, snapshot_ms: 0, target_validation_ms: 0, action_ms: 0 };
  const batch: Batch = async (commands) => {
    metrics.cli_invocations++;
    return execute(commands);
  };
  async function act(commands: string[][]) {
    const start = Date.now();
    try {
      return await batch(commands);
    } finally {
      metrics.action_ms += Date.now() - start;
    }
  }
  async function snapshot(limit = 4000) {
    const [tree, evaluation] = (await batch([
      ["snapshot", "-i", "-u"],
      ["eval", metadata(limit, guardLogin)],
    ])) as [Tree, { result: Meta }];
    const meta = evaluation.result;
    if (guardLogin && meta.login) {
      login = meta.login;
      throw Error("Manual login required");
    }
    if (tree.origin && tree.origin !== meta.url) throw Error("Page changed during snapshot");
    const rows = rowsFrom(tree, meta);
    return { url: meta.url, title: meta.title, text: meta.text, scroll: meta.scroll, rows };
  }
  let last: Awaited<ReturnType<typeof snapshot>> | undefined;
  const call: CallTool = async (name, args) => {
    try {
      if (login) return "Error: Manual login required";
      if (name === "navigate") {
        await act([["open", String(args.url)]]);
      } else if (name === "browser_snapshot") {
        const start = Date.now();
        last = await snapshot(Number(args.text_chars) || 12000);
        metrics.snapshot_ms += Date.now() - start;
        // Capture once per action, never on pre-action checks or repeated question reads.
        if (capture && pending && capture.allowed(last.url)) {
          const operation = pending;
          pending = "";
          const url = last.url;
          const path = join(capture.dir, String(screenshots.length + 1).padStart(3, "0") + "-" + operation + ".png");
          try {
            await batch([["screenshot", path]]);
            screenshots.push({ operation, url, path });
          } catch {
            screenshots.push({ operation, url, error: "Screenshot failed" });
          }
        }
        return JSON.stringify(last);
      } else if (name === "browser_settle") {
        const ms = Number(args.timeoutMs) || 500;
        if (args.expect === "wait") await sleep(ms, undefined, { signal: runSignal() });
        else
          await batch([
            [
              "eval",
              settleExpression(String(args.expect), ms, String(args.fromUrl ?? last?.url ?? ""), last?.text ?? ""),
            ],
          ]);
      } else if (name === "browser_act") {
        const op = args.operation;
        if (op === "SCROLL_DOWN" || op === "SCROLL_UP") {
          const [page] = (await batch([["get", "url"]])) as [{ url: string }];
          if (!last || page.url !== last.url) throw Error("stale: page changed before scroll");
          await act([["scroll", op === "SCROLL_DOWN" ? "down" : "up", "600"]]);
          pending = op.toLowerCase();
          return "ok";
        }
        const start = Date.now();
        const current = await snapshot(0);
        metrics.target_validation_ms += Date.now() - start;
        const row = current.rows.find((r) => r.ref === args.ref);
        const old = last?.rows.find((r) => r.ref === args.ref);
        const expected = args.expect as { role: string; name: string };
        if (
          !row ||
          !old ||
          row.disabled ||
          current.url !== last?.url ||
          row.section !== old.section ||
          row.href !== old.href ||
          current.title !== last?.title ||
          row.checked !== old.checked ||
          row.value !== old.value ||
          row.selected !== old.selected ||
          row.expanded !== old.expanded ||
          row.role !== expected.role ||
          row.name !== expected.name
        )
          throw Error("stale: control changed since observation");
        const target = "@" + row.ref;
        const commands: string[][] = [];
        if (op === "CLICK") commands.push(["click", target]);
        else if (op === "PRESS_ENTER") commands.push(["focus", target], ["press", "Enter"]);
        else if (op === "SELECT" || op === "TYPE_TEXT" || op === "TYPE_AND_SUBMIT") {
          if (typeof args.value !== "string") throw Error("Missing field value");
          commands.push([op === "SELECT" ? "select" : "fill", target, args.value]);
          if (op === "TYPE_AND_SUBMIT") commands.push(["press", "Enter"]);
        } else throw Error("Unsupported operation");
        await act(commands);
        pending = op.toLowerCase();
      } else throw Error("Unsupported browser request");
      return "ok";
    } catch (e) {
      return "Error: " + (e as Error).message;
    }
  };
  return Object.assign(call, { metrics, screenshots, login: () => login });
}
