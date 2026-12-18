import type { DecisionConfig } from "./types.ts";
import { z } from "zod";
import type { Observation } from "./types.ts";

const value = z.string().min(1);
const field = { role: value, name: z.string() };
export const assertionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("url_equals"), value }).strict(),
  z.object({ type: z.literal("url_ends_with"), value }).strict(),
  z.object({ type: z.literal("url_param_equals"), key: value, value: z.string() }).strict(),
  z.object({ type: z.literal("text_contains"), value }).strict(),
  z.object({ type: z.literal("element_visible"), ...field }).strict(),
  z.object({ type: z.literal("field_equals"), ...field, value: z.string() }).strict(),
  z.object({ type: z.literal("checked"), ...field, value: z.boolean() }).strict(),
]);
export type Assertion = z.infer<typeof assertionSchema>;

export function matches(check: Assertion, obs: Observation): boolean {
  switch (check.type) {
    case "url_equals":
      return obs.url === check.value;
    case "url_ends_with":
      return obs.url.endsWith(check.value);
    case "url_param_equals":
      try {
        return new URL(obs.url).searchParams.get(check.key) === check.value;
      } catch {
        return false;
      }
    case "text_contains":
      return (obs.visibleText ?? obs.excerpt).includes(check.value);
    default: {
      const rows = obs.allRows.filter((r) => r.role === check.role && r.name === check.name);
      if (check.type === "element_visible") return rows.some((r) => r.inView !== false);
      if (rows.length !== 1) return false;
      const row = rows[0]!;
      if (check.type === "checked") return row.checked === check.value;
      return (
        ["textbox", "combobox", "searchbox", "spinbutton", "listbox", "textarea"].includes(row.role) &&
        row.valueKnown !== false &&
        row.value === check.value
      );
    }
  }
}

/**
 * Will activating this href replace the document?
 *
 * A same-page fragment does not navigate; anything else does. Used to decide
 * what "the action landed" means for a CLICK — see the settle check below.
 */
export function navigatesAway(href: string | null | undefined, currentUrl: string): boolean {
  if (!href) return false;
  try {
    const target = new URL(href, currentUrl);
    const here = new URL(currentUrl);
    return target.origin !== here.origin || target.pathname !== here.pathname || target.search !== here.search;
  } catch {
    return false;
  }
}

/**
 * Does the page's URL contradict what the success criteria say it contains?
 *
 * `satisfied` is the model's reading of the page, and the page it reads is controls
 * plus a short excerpt, not the address bar. Asked whether "tagfilter=mobile
 * edit in the URL" held, it said yes on a URL with no tagfilter at all, and
 * the leg finished without clicking. When the criteria spell out key=value in
 * the URL, that part can be checked exactly, so it is: a mismatch overrides
 * the model. Anything the criteria say in prose is still left to the model.
 *
 * Returns the first mismatch as a sentence, or null when nothing contradicts.
 */
export function urlContradicts(criteria: string | null | undefined, url: string): string | null {
  if (!criteria || !/\burl\b/i.test(criteria)) return null;
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return null;
  }
  const loose = (v: string) => v.replace(/\+/g, " ").trim();
  for (const [, key = "", raw = ""] of criteria.matchAll(/([A-Za-z_][\w.-]*)=("[^"]*"|'[^']*'|[^\s,;)]+)/g)) {
    const want = loose(raw.replace(/^["']|["']$/g, ""));
    const got = params.get(key);
    // Unquoted multiword values are accepted when followed by "in the URL".
    const tail = criteria.slice(criteria.indexOf(key + "=" + raw) + key.length + raw.length + 1);
    const rest = tail.match(/^\s+([\w-]+(?:\s+[\w-]+)*)\s+in the URL/i);
    const full = rest && !/^["']/.test(raw) ? want + " " + rest[1] : want;
    if (got === null || got !== loose(full)) {
      return `the success criteria require ${key}=${want} in the URL, and the URL has ${got === null ? `no ${key}` : `${key}=${loose(got)}`}`;
    }
  }
  return null;
}

export function hostOf(url: string | null | undefined): string {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
}

export function domainAllowed(
  url: string | null | undefined,
  cfg: Pick<DecisionConfig, "allowedDomains" | "blockedDomains">,
): boolean {
  const host = hostOf(url);
  if (!host) return cfg.allowedDomains == null && !cfg.blockedDomains?.length;
  const matches = (d: string) => host === d.toLowerCase() || host.endsWith(`.${d.toLowerCase()}`);
  if (cfg.blockedDomains?.some(matches)) return false;
  // null means no allowlist at all. An empty array is an allowlist that permits
  // nothing, which is a legitimate way to switch the loop off for a session.
  if (cfg.allowedDomains === null || cfg.allowedDomains === undefined) return true;
  return cfg.allowedDomains.some(matches);
}
