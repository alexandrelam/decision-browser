import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { findNativeBinary, nativeTarget } from "agent-browser/scripts/native.js";
import type { CallTool } from "./core/types.ts";

type Batch = (commands: string[][]) => Promise<any[]>;

// Use the package's platform resolver. Windows npm shims can discard piped stdin.
export function transport(session: string): Batch {
  if (!/^[\w-]{1,48}$/.test(session)) throw Error("Invalid session name");
  const root = fileURLToPath(new URL("../node_modules/agent-browser/", import.meta.url));
  const binary = findNativeBinary(root, nativeTarget());
  if (!binary) throw Error("Install agent-browser with optional dependencies");
  const env = {...process.env};
  delete env.OPENROUTER_API_KEY;
  delete env.DECISION_API_KEY;
  delete env.JEV_OPENROUTER_API_KEY;
  return commands => new Promise((resolve, reject) => {
    const child = execFile(binary, ["--session", session, "batch", "--json", "--omit-command", "--bail"],
      {env, windowsHide:true, timeout:30000, maxBuffer:16*1024*1024}, (err, stdout, stderr) => {
        try {
          const rows = JSON.parse(stdout || "null");
          if (!Array.isArray(rows)) throw Error(rows?.error || stderr || err?.message || "Empty CLI response");
          const failure = rows.find(row => !row.success);
          if (failure || err || rows.length !== commands.length)
            throw Error(failure?.error || err?.message || "Incomplete batch");
          resolve(rows.map(row => row.result));
        } catch (error) { reject(error); }
      });
    child.stdin!.on("error", reject);
    child.stdin!.end(JSON.stringify(commands));
  });
}

// Static browser-side code only. No page text or model output is interpolated.
const metadata = (limit:number) => '({url:location.href,title:document.title,text:document.body.innerText.slice(0,'+limit+'),'+
  'scroll:{y:scrollY,height:document.documentElement.scrollHeight,viewport:innerHeight},'+
  'selects:Array.from(document.querySelectorAll("select"),s=>({name:s.getAttribute("aria-label")||s.labels?.[0]?.innerText||"",'+
  'options:Array.from(s.options,o=>({label:o.label,value:o.value,selected:o.selected}))}))})';

export function rowsFrom(snapshot:any, meta:any) {
  let section = "";
  const rows = [];
  for (const line of snapshot.snapshot.split("\n")) {
    const match = line.match(/\[([^\]]*\bref=(e\d+)[^\]]*)\]/);
    if (!match) continue;
    const [, flags, ref] = match;
    const item = snapshot.refs?.[ref];
    if (!item) continue;
    const {role, name = ""} = item;
    if (role === "heading") section = name;
    const selects = role === "combobox" || role === "listbox"
      ? meta.selects.filter((s:any) => s.name.trim() === name) : [];
    const options = selects.length === 1 ? selects[0].options : undefined;
    const value = options?.find((o:any)=>o.selected)?.value ??
      (/^(textbox|searchbox|spinbutton|combobox)$/.test(role) ? line.slice(match.index! + match[0].length).replace(/^:\s*/, "") : "");
    rows.push({ref,role,name,section,options,value,indent:line.length-line.trimStart().length,
      disabled:/\bdisabled\b/.test(flags), readonly:/\breadonly\b/.test(flags),
      checked:/\bchecked\b/.test(flags) ? !flags.includes("checked=false") : undefined,
      selected:/\bselected\b/.test(flags) ? !flags.includes("selected=false") : undefined,
      expanded:/\bexpanded\b/.test(flags) ? !flags.includes("expanded=false") : undefined});
  }
  return rows;
}

export function browser(batch: Batch): CallTool {
  async function snapshot(limit=4000) {
    const [tree, evaluation] = await batch([["snapshot","-i"],["eval",metadata(limit)]]);
    const meta = evaluation.result;
    if (tree.origin && tree.origin !== meta.url) throw Error("Page changed during snapshot");
    const rows = rowsFrom(tree,meta);
    return {url:meta.url,title:meta.title,text:meta.text,scroll:meta.scroll,rows};
  }
  let last: Awaited<ReturnType<typeof snapshot>> | undefined;
  return async (name, args) => {
    try {
      if (name === "navigate") {
        await batch([["open",String(args.url)]]);
      } else if (name === "browser_snapshot") {
        last = await snapshot(Number(args.text_chars) || 4000);
        return JSON.stringify(last);
      } else if (name === "browser_settle") {
        const ms = Number(args.timeoutMs) || 500;
        await sleep(args.expect === "wait" ? ms : Math.min(ms, args.expect === "change" ? 1000 : 200));
      } else if (name === "browser_act") {
        const op = args.operation;
        if (op === "SCROLL_DOWN" || op === "SCROLL_UP") {
          await batch([["scroll",op === "SCROLL_DOWN" ? "down" : "up","600"]]);
          return "ok";
        }
        const current = await snapshot();
        const row = current.rows.find(r=>r.ref === args.ref);
        const old = last?.rows.find(r=>r.ref === args.ref);
        const expected = args.expect as {role:string;name:string};
        if (!row || !old || row.disabled || current.url !== last?.url || row.section !== old.section ||
            row.role !== expected.role || row.name !== expected.name)
          throw Error("stale: control changed since observation");
        const target = "@"+row.ref;
        const commands:string[][] = [];
        if (op === "CLICK") commands.push(["click",target]);
        else if (op === "PRESS_ENTER") commands.push(["focus",target],["press","Enter"]);
        else if (op === "SELECT" || op === "TYPE_TEXT" || op === "TYPE_AND_SUBMIT") {
          if (typeof args.value !== "string") throw Error("Missing field value");
          commands.push([op === "SELECT" ? "select" : "fill",target,args.value]);
          if (op === "TYPE_AND_SUBMIT") commands.push(["press","Enter"]);
        } else throw Error("Unsupported operation");
        await batch(commands);
      } else throw Error("Unsupported browser request");
      return "ok";
    } catch (e) { return "Error: "+(e as Error).message; }
  };
}
