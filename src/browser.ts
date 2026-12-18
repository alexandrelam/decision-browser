import { execFile } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runSignal } from "./core/budgets.ts";
import { loginGate, type Login } from "./browsers/sandbox.ts";
import { executable } from "./browsers/binary.ts";
import { settleExpression } from "./browsers/settle.ts";
import type { CallTool, RowOption } from "./core/types.ts";

type Meta = {
  busy?: boolean;
  controls?: ReturnType<typeof pageDetails>["controls"];
  login?: Login;
  url: string;
  title: string;
  text: string;
  scroll: { y: number; height: number; viewport: number };
  selects: { name: string; options: RowOption[] }[];
};
type Tree = {
  truncated?: boolean;
  snapshot: string;
  origin?: string;
  refs?: Record<string, { role: string; name?: string }>;
};
export class BrowserTimeout extends Error {}
export function timeoutFor(commands: string[][]) {
  if (commands.some(([op]) => op === "open")) return 5000;
  if (commands.some(([op]) => op === "screenshot")) return 3000;
  return commands.every(([op]) => ["snapshot", "get", "eval"].includes(op)) ? 1500 : 2000;
}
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
      const parent = runSignal();
      const ms = timeoutFor(commands);
      const timer = AbortSignal.timeout(ms);
      const signal = parent ? AbortSignal.any([parent, timer]) : timer;
      signal?.throwIfAborted();
      const child = execFile(
        file,
        [...args, ...argv, "batch", "--json", "--omit-command", "--bail"],
        { env, signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout, stderr) => {
          try {
            if (timer.aborted && !parent?.aborted)
              throw new BrowserTimeout("Browser batch timed out after " + ms + "ms");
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

// Serialized as static code. Enrich only unique role/name matches, never by DOM order.
function pageDetails(limit: number) {
  const visible = (el: Element) =>
    !el.closest("[inert],[aria-hidden=true]") &&
    el.getClientRects().length &&
    getComputedStyle(el).visibility !== "hidden";
  const label = (el: Element) =>
    (
      el
        .getAttribute("aria-labelledby")
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ") ||
      el.getAttribute("aria-label") ||
      ""
    ).trim();
  const modal = Array.from(
    document.querySelectorAll<HTMLElement>("dialog[open],[aria-modal=true],[role=dialog],[role=alertdialog]"),
  )
    .filter(visible)
    .at(-1);
  const root = modal ?? document.body;
  // Track headings within their own landmark in document order. Portals do not
  // inherit the last heading from the page behind them.
  const headings = new WeakMap<Element, string>();
  const controls = Array.from(
    document.querySelectorAll<HTMLElement>(
      "h1,h2,h3,h4,h5,h6,[role=heading],input,textarea,button,a[href],[role=radio],[role=button],[role=link],[role^=menuitem],[role=option],[role=tab],[role=treeitem]",
    ),
  )
    .filter(visible)
    .flatMap((el) => {
      if (el.matches("h1,h2,h3,h4,h5,h6,[role=heading]")) {
        const owner = el.parentElement?.closest(
          "main,form,dialog,nav,aside,[role=main],[role=dialog],[role=alertdialog],[role=form],[role=tabpanel],[role=radiogroup],[role=menu],[role=listbox],[role=navigation]",
        );
        if (owner) headings.set(owner, (label(el) || el.innerText).replace(/\s+/g, " ").trim().slice(0, 200));
        return [];
      }
      const input = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      const role =
        el.getAttribute("role") ||
        (el instanceof HTMLAnchorElement
          ? "link"
          : !input
            ? "button"
            : el instanceof HTMLTextAreaElement
              ? "textbox"
              : ((
                  { radio: "radio", search: "searchbox", checkbox: "checkbox", number: "spinbutton" } as Record<
                    string,
                    string
                  >
                )[el.type] ?? "textbox"));
      const name = (label(el) || (input ? el.labels?.[0]?.innerText || el.placeholder : el.innerText) || el.title || "")
        .replace(/\s+/g, " ")
        .trim();
      const popup = el.getAttribute("aria-haspopup");
      const expanded = el.getAttribute("aria-expanded");
      const menu = el
        .getAttribute("aria-controls")
        ?.split(/\s+/)
        .slice(0, 4)
        .flatMap((id) => {
          const group = document.getElementById(id);
          if (!group?.matches("[role=menu],[role=menubar],[role=tablist]")) return [];
          return Array.from(group.querySelectorAll("[role^=menuitem],[role=tab],a[href]"))
            .slice(0, 8)
            .map((item) => (label(item) || item.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60))
            .filter(Boolean);
        })
        .slice(0, 8);
      const scopes: string[] = [];
      let localHeading = "";
      for (let a = el.parentElement; a && scopes.length < 2; a = a.parentElement) {
        const kind =
          a.getAttribute("role") ||
          (
            { nav: "navigation", main: "main", aside: "complementary", dialog: "dialog", form: "form" } as Record<
              string,
              string
            >
          )[a.localName];
        if (
          [
            "navigation",
            "main",
            "complementary",
            "dialog",
            "alertdialog",
            "radiogroup",
            "form",
            "menu",
            "menubar",
            "listbox",
            "tablist",
            "tabpanel",
            "tree",
            "treeitem",
            "tooltip",
          ].includes(kind)
        ) {
          if (
            !scopes.length &&
            ![
              "menu",
              "menubar",
              "listbox",
              "tablist",
              "tree",
              "treeitem",
              "navigation",
              "complementary",
              "tooltip",
            ].includes(kind)
          ) {
            localHeading = headings.get(a) ?? "";
          }
          const title = label(a).replace(/\s+/g, " ");
          if (kind === "tablist" && !title && !scopes.length) {
            const parent = a.parentElement?.closest("main,form,dialog,[role=main],[role=dialog],[role=tabpanel]");
            if (parent) localHeading = headings.get(parent) ?? "";
          }
          if (title.toLowerCase() === localHeading.toLowerCase()) localHeading = "";
          scopes.push([kind, title].filter(Boolean).join(" "));
        }
      }
      const field =
        input &&
        /^(text|search|email|tel|url|number|textarea)$/.test(el.type) &&
        !el.autocomplete.includes("one-time-code");
      return {
        name,
        role,
        ...(popup && /^(menu|listbox|tree|grid|dialog|true)$/.test(popup) ? { popup } : {}),
        ...(expanded === "true" || expanded === "false" ? { expanded: expanded === "true" } : {}),
        ...(menu?.length ? { menu } : {}),
        selected:
          role === "tab"
            ? (el.getAttribute("aria-selected") ?? (el.getAttribute("aria-current") === "page" ? "true" : undefined))
            : undefined,
        scope: [...scopes, localHeading].filter(Boolean).join(" / "),
        ...(field
          ? {
              value: el.value,
              placeholder: el.placeholder.slice(0, 160),
              multiline: el instanceof HTMLTextAreaElement,
              required: el.required,
              readonly: el.readOnly,
            }
          : {}),
      };
    });
  return {
    url: location.href,
    title: document.title,
    text: limit ? root.innerText.slice(0, limit) : "",
    controls,
    busy:
      document.readyState !== "complete" ||
      Array.from(root.querySelectorAll("[aria-busy=true],progress:not([value])")).some(visible),
    scroll: { y: scrollY, height: document.documentElement.scrollHeight, viewport: innerHeight },
    selects: Array.from(document.querySelectorAll("select"), (s) => ({
      name: s.getAttribute("aria-label") || s.labels?.[0]?.innerText || "",
      options: Array.from(s.options, (o) => ({ label: o.label, value: o.value, selected: o.selected })),
    })),
  };
}
const metadata = (limit: number, guard: boolean) =>
  (guard
    ? "(" +
      loginGate.toString() +
      ')() ? {login:{url:location.href,headless:navigator.userAgent.includes("HeadlessChrome")}} : '
    : "") +
  "(" +
  pageDetails.toString() +
  ")(" +
  limit +
  ")";

export function rowsFrom(snapshot: Tree, meta: Meta) {
  const indexed = new Map<string, NonNullable<Meta["controls"]>[number] | null>();
  for (const c of meta.controls ?? []) {
    const key = c.role + "|" + c.name;
    indexed.set(key, indexed.has(key) ? null : c);
  }
  // A unique DOM match is insufficient if multiple accessibility refs share the label.
  const seen = new Set<string>();
  for (const item of Object.values(snapshot.refs ?? {})) {
    const key = item.role + "|" + (item.name ?? "").replace(/\s+/g, " ").trim();
    if (seen.has(key)) indexed.delete(key);
    seen.add(key);
  }
  let section = "";
  let headingIndent = 0;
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
    const indent = line.length - line.trimStart().length;
    if (indent < headingIndent) section = "";
    if (role === "heading") {
      section = name;
      headingIndent = indent;
    }
    const info = indexed.get(role + "|" + name);
    const selects = role === "combobox" || role === "listbox" ? meta.selects.filter((s) => s.name.trim() === name) : [];
    const options = selects.length === 1 ? selects[0].options : undefined;
    const value =
      info?.value ??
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
      section: info?.scope || (/^(menuitem.*|tab|option|treeitem)$/.test(role) ? "" : section),
      placeholder: info?.placeholder,
      multiline: info?.multiline,
      required: info?.required,
      valueKnown: info?.value !== undefined || !!options || !!value,
      options,
      value,
      indent,
      disabled: /\bdisabled\b/.test(flags),
      readonly: info?.readonly || /\breadonly\b/.test(flags),
      checked: /\bchecked\b/.test(flags) ? !flags.includes("checked=false") : undefined,
      selected: /\bselected\b/.test(flags)
        ? !flags.includes("selected=false")
        : info?.selected === "true"
          ? true
          : info?.selected === "false"
            ? false
            : undefined,
      popup: info?.popup,
      menu: info?.menu,
      expanded: /\bexpanded\b/.test(flags) ? !flags.includes("expanded=false") : info?.expanded,
    });
  }
  return rows;
}

// Full document screenshots do not expand nested scrolling regions.
function captureInfo() {
  const clipped = Array.from(document.querySelectorAll<HTMLElement>("body *")).some(
    (el) =>
      el.clientHeight > 0 &&
      el.clientWidth > 0 &&
      el.scrollHeight > el.clientHeight + 1 &&
      /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY) &&
      getComputedStyle(el).visibility !== "hidden",
  );
  return { url: location.href, clipped };
}

// Reserve the filename atomically when multiple runs share a caller's directory.
function capturePath(dir: string, stem: string, shared?: boolean) {
  for (let suffix = 0; ; suffix++) {
    const path = join(dir, stem + (suffix ? "-" + suffix : "") + ".png");
    if (!shared) return path;
    try {
      closeSync(openSync(path, "wx", 0o600));
      return path;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
}

export function browser(
  execute: Batch,
  capture?: { shared?: boolean; automatic?: boolean; dir: string; allowed: (url: string) => boolean },
  guardLogin = false,
) {
  let login: Login | undefined;
  const screenshots: { operation: string; url: string; path?: string; error?: string }[] = [];
  let pending = "initial";
  const metrics = {
    cli_batches: [] as { commands: string[]; ms: number }[],
    snapshot_retries: 0,
    inspection_retries: 0,
    capture_retries: 0,
    browser_timeouts: 0,
    cli_ms: 0,
    slowest_cli_ms: 0,
    capture_ms: 0,
    cli_invocations: 0,
    snapshot_ms: 0,
    target_validation_ms: 0,
    action_ms: 0,
  };
  const batch: Batch = async (commands) => {
    metrics.cli_invocations++;
    const start = Date.now();
    try {
      return await execute(commands);
    } catch (error) {
      if (error instanceof BrowserTimeout) metrics.browser_timeouts++;
      throw error;
    } finally {
      const ms = Date.now() - start;
      metrics.cli_batches.push({ commands: commands.map((c) => c[0]), ms });
      metrics.cli_ms += ms;
      metrics.slowest_cli_ms = Math.max(ms, metrics.slowest_cli_ms);
    }
  };
  async function inspect(commands: string[][]) {
    try {
      return await batch(commands);
    } catch (e) {
      if (!(e instanceof BrowserTimeout) || runSignal()?.aborted) throw e;
      metrics.inspection_retries++;
      return batch(commands);
    }
  }
  async function act(commands: string[][]) {
    const start = Date.now();
    try {
      return await batch(commands);
    } finally {
      metrics.action_ms += Date.now() - start;
    }
  }
  let prefetched: Awaited<ReturnType<typeof snapshot>> | undefined;
  async function snapshot(limit = 4000, settle?: string[]) {
    const start = Date.now();
    const reads = [
      ["snapshot", "-i", "-u"],
      ["eval", metadata(limit, guardLogin)],
    ];
    let results;
    try {
      try {
        results = await batch(settle ? [settle, ...reads] : reads);
      } catch (e) {
        if (!(e instanceof BrowserTimeout) || runSignal()?.aborted) throw e;
        metrics.snapshot_retries++;
        settle = undefined;
        results = await batch(reads);
      }
    } catch (e) {
      if (limit) metrics.snapshot_ms += Date.now() - start;
      throw e;
    }
    const [tree, evaluation] = results.slice(-2) as [Tree, { result: Meta }];
    const elapsed = Date.now() - start;
    const waited = settle ? Math.min(elapsed, Math.max(0, Number((results[0] as { result: number }).result) || 0)) : 0;
    if (limit) metrics.snapshot_ms += elapsed - waited;
    const meta = evaluation.result;
    if (guardLogin && meta.login) {
      login = meta.login;
      throw Error("Manual login required");
    }
    if (tree.origin && tree.origin !== meta.url) throw Error("Page changed during snapshot");
    const rows = rowsFrom(tree, meta);
    return {
      truncated: !!tree.truncated,
      url: meta.url,
      title: meta.title,
      text: meta.text,
      busy: meta.busy,
      scroll: meta.scroll,
      rows,
    };
  }
  let readError: Error | undefined;
  let last: Awaited<ReturnType<typeof snapshot>> | undefined;
  const call: CallTool = async (name, args) => {
    try {
      const ready = prefetched;
      prefetched = undefined;
      if (login) return "Error: Manual login required";
      if (name === "navigate") {
        const size = args.viewport as { width: number; height: number } | undefined;
        await act([
          ...(size ? [["set", "viewport", String(size.width), String(size.height)]] : []),
          ["open", String(args.url)],
        ]);
      } else if (name === "browser_viewport") {
        await batch([["set", "viewport", String(args.width), String(args.height)]]);
        last = undefined;
      } else if (name === "browser_capture") {
        if (
          !capture ||
          !last ||
          args.url !== last.url ||
          !capture.allowed(last.url) ||
          !/^[a-zA-Z0-9_-]+$/.test(String(args.name))
        )
          throw Error("Capture unavailable");
        const start = Date.now();
        // Recheck the live URL and login gate without rebuilding the accessibility tree.
        const verify = async () => {
          const [evaluation] = (await inspect([
            [
              "eval",
              (guardLogin
                ? "(" +
                  loginGate.toString() +
                  ')() ? {login:{url:location.href,headless:navigator.userAgent.includes("HeadlessChrome")}} : '
                : "") + (args.full ? "(" + captureInfo.toString() + ")()" : "location.href"),
            ],
          ])) as [{ result: string | { login: Login } | ReturnType<typeof captureInfo> }];
          const live = evaluation.result;
          if (typeof live !== "string" && "login" in live) {
            login = live.login;
            throw Error("Manual login required");
          }
          if ((typeof live === "string" ? live : live.url) !== last?.url) throw Error("Page changed before capture");
          return live;
        };
        let live = await verify();
        const stem = "leg-" + Number(args.index) + "-" + args.name;
        let path = capturePath(capture.dir, stem, capture.shared);
        if (args.panel) {
          const { stitchPanel } = await import("./browsers/panel.ts");
          await stitchPanel(batch, path, last.url, guardLogin);
        } else {
          const shot = () => batch([["screenshot", path, ...(args.full ? ["--full"] : [])]]);
          try {
            await shot();
          } catch (e) {
            if (!(e instanceof BrowserTimeout) || runSignal()?.aborted) throw e;
            // A timed-out process may still finish its write in the daemon.
            live = await verify();
            path = capturePath(capture.dir, stem + "-retry", true);
            metrics.capture_retries++;
            await shot();
          }
        }
        metrics.capture_ms += Date.now() - start;
        if (args.full && typeof live !== "string" && live.clipped)
          return {
            content: [{ type: "text", text: path }],
            capture_warning:
              "Full document captured. A scrollable panel may contain offscreen content missing from this image.",
          };
        return path;
      } else if (name === "browser_snapshot") {
        if (readError) {
          const e = readError;
          readError = undefined;
          throw e;
        }
        last = ready && !args.text_chars ? ready : await snapshot(Number(args.text_chars) || 12000);
        // Capture once per action, never on pre-action checks or repeated question reads.
        if (capture && capture.automatic !== false && pending && capture.allowed(last.url)) {
          const operation = pending;
          pending = "";
          const url = last.url;
          try {
            const path = capturePath(
              capture.dir,
              String(screenshots.length + 1).padStart(3, "0") + "-" + operation,
              capture.shared,
            );
            const start = Date.now();
            await batch([["screenshot", path]]);
            metrics.capture_ms += Date.now() - start;
            screenshots.push({ operation, url, path });
          } catch {
            screenshots.push({ operation, url, error: "Screenshot failed" });
          }
        }
        return JSON.stringify(last);
      } else if (name === "browser_settle") {
        const ms = Number(args.timeoutMs) || 500;
        if (args.expect === "wait") await sleep(ms, undefined, { signal: runSignal() });
        else {
          const command = [
            "eval",
            settleExpression(String(args.expect), ms, String(args.fromUrl ?? last?.url ?? ""), last?.text ?? ""),
          ];
          if (args.readNext) {
            const start = metrics.snapshot_ms;
            try {
              prefetched = await snapshot(12000, command);
            } catch (e) {
              if (!(e instanceof BrowserTimeout)) throw e;
              readError = e;
            }
            return { snapshot_ms: metrics.snapshot_ms - start };
          } else await batch([command]);
        }
      } else if (name === "browser_act") {
        const op = args.operation;
        if (op === "SCROLL_DOWN" || op === "SCROLL_UP") {
          const [page] = (await inspect([["get", "url"]])) as [{ url: string }];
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
          row.readonly !== old.readonly ||
          row.valueKnown !== old.valueKnown ||
          row.href !== old.href ||
          current.title !== last?.title ||
          row.checked !== old.checked ||
          row.value !== old.value ||
          row.selected !== old.selected ||
          row.expanded !== old.expanded ||
          row.popup !== old.popup ||
          JSON.stringify(row.menu) !== JSON.stringify(old.menu) ||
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
