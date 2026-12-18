import type {
  CallTool,
  Flag,
  Observation,
  ObservationResult,
  PageRegion,
  Row,
  RowOption,
  ScrollState,
  ToolResult,
} from "./types.ts";

/**
 * Narrow the parsed rows to the ones worth offering the model.
 *
 * Disabled controls are kept. They used to be dropped, which hid the one fact
 * that explains a stuck form: asked to click Save while Save was disabled, the model
 * could not see Save at all, chose "New product" at 0.52 and handed back a
 * reason that said nothing about the two empty required fields. Now the model sees
 * `button | Save | disabled` in the state, and isCompatible() refuses every
 * disabled row as a target, so none can cost a wasted step.
 *
 * Duplicates are dropped because identical criteria descriptions would split
 * probability mass between indistinguishable options and depress confidence
 * below the gate.
 */
export function usableRows(rows: Row[]): Row[] {
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const r of rows) {
    if (!r.role && !r.name && !r.href) continue;
    // The section is part of the identity, not decoration. Without it a form of
    // repeated cards collapses: seventeen `button "Paragraph"` rows, one per
    // card, share every other field and sixteen of them were being discarded
    // here as duplicates.
    const key = `${r.section}|${r.role}|${r.name}|${r.href}|${r.type}|${r.value}|${r.disabled ? "d" : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

/** The text of an MCP CallToolResult, or "" if it carries none. */
export function resultText(result: ToolResult | string | null | undefined): string {
  if (!result) return "";
  if (typeof result === "string") return result;
  const block = (result.content || []).find((c) => c.type === "text");
  return block?.text ?? "";
}

export function isToolError(result: ToolResult | string | null | undefined): boolean {
  return (typeof result === "object" && !!result?.isError) || resultText(result).startsWith("Error: ");
}

/**
 * Strip text that merely repeats the interactive elements we already send.
 *
 * The excerpt's whole job is to show what the element list CANNOT: prose,
 * tables, a revision list, an invoice total. On a page like Wikipedia the body
 * text opens with the navigation — "Read Edit View history Tools Actions
 * General..." — which is word for word the names of rows the model already has, and
 * it consumed the entire budget before any real content appeared. The per-step
 * `satisfied` check then judged "a list of past revisions is shown" while
 * looking at a menu, and sat on the fence at 0.50.
 *
 * Making the excerpt longer is not the fix — measured, that degrades the action
 * decision by diluting it. Making it non-redundant is.
 *
 * Only RUNS of names are removed: two or more back to back, as a menu, a tab
 * strip or a toolbar renders. A name standing alone is left in place, because
 * there it is part of a sentence. Removing every occurrence turned "These
 * totals use yesterday's data" into "These use yesterday's data" on a page
 * with a Totals tab, and "Export this report to share it." into "this to
 * share it." on a page with Export and Report buttons. The model then answered 0.15
 * to "is that message shown?" while it was on screen.
 */
export function dropElementEcho(text: string, rows: ReadonlyArray<Pick<Row, "name">>, title = ""): string {
  // Never strip a word the page is ABOUT. On Wikipedia the subject is also a
  // link name, so filtering echoes turned the Octopus article's excerpt into
  // ": Revision history" — losing the one word that says where you are.
  const subject = new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3),
  );
  const names = [
    ...new Set(
      rows
        .map((r) => (r.name || "").trim())
        .filter((n) => n.length >= 3 && n.length <= 30)
        .filter((n) => !subject.has(n.toLowerCase())),
    ),
  ].sort((a, b) => b.length - a.length); // longest first, so "View history" wins over "View"
  if (!names.length) return text;

  // get_page_text has already collapsed every run of whitespace, so the body
  // arrives as one long line with nothing to split on — the names have to be
  // found in place. One alternation, longest first, with word boundaries, so a
  // longer label is not shredded by a shorter one that is its prefix.
  const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(?<=^|\\W)(?:${escaped.join("|")})(?=\\W|$)`, "gi");
  const hits = [...text.matchAll(pattern)].map((m) => ({ start: m.index, end: m.index + m[0].length }));

  // Group hits separated only by spacing or a separator glyph into runs.
  const JOIN = /^[\s·|•,/>:–—-]{0,3}$/;
  const runs: Array<{ start: number; end: number; count: number }> = [];
  for (const hit of hits) {
    const last = runs[runs.length - 1];
    if (last && JOIN.test(text.slice(last.end, hit.start))) {
      last.end = hit.end;
      last.count++;
    } else {
      runs.push({ ...hit, count: 1 });
    }
  }
  let out = "";
  let at = 0;
  for (const run of runs) {
    if (run.count < 2) continue;
    out += `${text.slice(at, run.start)} `;
    at = run.end;
  }
  out += text.slice(at);
  out = out.replace(/\s+/g, " ").trim();

  // A page that is genuinely all controls would otherwise come back empty, and
  // an excerpt of nothing is worse than a redundant one.
  return out.length >= 40 ? out : text;
}

/** A row as browser_snapshot sends it: the page's own values, loosely typed. */
interface SnapshotRow {
  ref: string;
  role?: string;
  name?: string;
  indent?: number;
  href?: string;
  src?: string;
  placeholder?: string;
  multiline?: boolean;
  valueKnown?: boolean;
  value?: string;
  type?: string;
  section?: string;
  popup?: string | undefined;
  menu?: string[] | undefined;
  expanded?: Flag;
  checked?: Flag;
  selected?: Flag;
  disabled?: boolean;
  required?: boolean;
  readonly?: boolean;
  options?: RowOption[];
  inView?: boolean;
  region?: string;
}

interface Snapshot {
  busy?: boolean;
  url: string;
  title?: string;
  rows: SnapshotRow[];
  text?: string;
  truncated?: boolean;
  scroll?: ScrollState;
  regions?: PageRegion[];
  map_truncated?: boolean;
}

function snapshotRow(r: SnapshotRow): Row {
  // read_page's text format turned bare true/false into booleans on parse;
  // keep that, so both paths hand the rest of the loop the same values.
  const flag = (v: Flag): Flag => (v === "true" ? true : v === "false" ? false : v);
  return {
    ref: r.ref,
    role: r.role || "",
    // A name can span lines (a banner link with "Learn more" under it); the
    // old text format split such a row in two and garbled the rest of the page.
    name: (r.name || "").replace(/\s+/g, " ").trim(),
    indent: r.indent ?? 0,
    href: r.href || "",
    src: r.src || "",
    value: r.value ?? "",
    placeholder: r.placeholder,
    multiline: r.multiline,
    valueKnown: r.valueKnown ?? r.value !== undefined,
    type: r.type || "",
    section: r.section || "",
    popup: r.popup,
    menu: r.menu,
    expanded: flag(r.expanded),
    checked: flag(r.checked),
    selected: flag(r.selected),
    disabled: Boolean(r.disabled),
    required: Boolean(r.required),
    ...(r.readonly ? { readonly: true } : {}),
    options: Array.isArray(r.options) ? r.options : null,
    inView: r.inView,
    ...(r.region ? { region: r.region } : {}),
  };
}

export interface ObserveOptions {
  excerptChars?: number;
  /**
   * Read the text of the whole page, not only what is in view. For questions
   * about its content, which is often below the fold; a step decides on what
   * is on screen.
   */
  fullText?: boolean;
  maxChars?: number;
  depth?: number;
  /**
   * Also map the whole page into regions (content.ts buildPageMap), for
   * explore.ts. Only an extension with browser_snapshot has it.
   */
  map?: boolean;
}

export async function observe(
  callTool: CallTool,
  tabId: number,
  opts: ObserveOptions = {},
): Promise<ObservationResult> {
  const { excerptChars = 300 } = opts;
  {
    const res = await callTool("browser_snapshot", {
      tabId,
      depth: opts.depth ?? 30,
      ...(opts.fullText ? { full_text: true, text_chars: opts.maxChars ?? excerptChars } : {}),
      ...(opts.map ? { map: true } : {}),
    });
    const text = resultText(res);
    if (isToolError(res)) return { error: text };
    let snap: Snapshot | null = null;
    try {
      snap = isToolError(res) ? null : (JSON.parse(text) as Snapshot | null);
    } catch {}
    if (snap && Array.isArray(snap.rows) && typeof snap.url === "string") {
      const rows = snap.rows.map(snapshotRow);
      const usable = usableRows(rows);

      const excerpt = dropElementEcho(snap.text || "", usable, snap.title || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, excerptChars);
      return {
        url: snap.url,
        title: snap.title || "",
        rows: usable,
        allRows: rows,
        truncated: Boolean(snap.truncated),
        busy: snap.busy,
        visibleText: snap.text ?? "",
        excerpt,
        scroll: snap.scroll ?? null,
        ...(Array.isArray(snap.regions) ? { regions: snap.regions, mapTruncated: Boolean(snap.map_truncated) } : {}),
      };
    }
  }
  return { error: "Invalid browser snapshot" };
}

/** Identity of a page state, for the "nothing changed" check. */
export function observationSignature(
  obs:
    | (Pick<Observation, "url" | "title" | "scroll"> & {
        excerpt?: string;
        busy?: boolean;
        rows: ReadonlyArray<Pick<Row, "role" | "name" | "value" | "disabled" | "expanded" | "checked" | "selected">>;
      })
    | null
    | undefined,
): string {
  if (!obs) return "";
  return [
    obs.url,
    obs.title,
    obs.scroll?.y,
    obs.scroll?.height,
    obs.excerpt,
    obs.busy,
    obs.rows.length,
    // The disabled flag counts: filling the last required field enables Save
    // and changes nothing else, and that is progress.
    obs.rows
      .map((r) => `${r.role}:${r.name}:${r.value}:${r.expanded}:${r.checked}:${r.selected}${r.disabled ? ":d" : ""}`)
      .join("|"),
  ].join("~");
}
