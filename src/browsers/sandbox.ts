import { homedir } from "node:os";
import { join } from "node:path";
import type { Connection } from "../browser.ts";

export function sandboxConnection(session?: string, opts: Connection = {}) {
  const attached = opts.cdp || opts.autoConnect || opts.pinTab;
  const name = session ?? (attached ? "decision-browser-attached" : "decision-browser");
  if (attached && name === "decision-browser") throw Error("Use a separate session when attaching to a browser");
  if (name !== "decision-browser") return { name, options: opts };
  const profile = join(homedir(), ".decision-browser", "profile");
  return { name, options: { ...opts, profile } };
}

// Serialized into the page. A public navbar's sign-in link alone is not a gate.
export function loginGate() {
  const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const has = (selector: string) => Array.from(document.querySelectorAll(selector)).some(visible);
  if (has('input[type=password],input[autocomplete~="one-time-code"],input[autocomplete~="current-password"]'))
    return true;
  const path = /\/(?:log[-_]?in|sign[-_]?in|mfa|two-factor|challenge)(?:\/|$)/i.test(location.pathname);
  const heading = Array.from(document.querySelectorAll("h1,h2,[role=heading],dialog,[role=dialog]")).some(
    (el) =>
      visible(el) &&
      /^(?:please\s+)?(?:sign in|log in|login|verify your identity|two.factor authentication)\b/i.test(
        el.textContent?.trim() ?? "",
      ),
  );
  const identity = has('input[type=email],input[autocomplete~="username"],input[name=username],input[name=identifier]');
  return (
    (path && (heading || identity || has("form button"))) ||
    (heading && (identity || has("button,[role=button]"))) ||
    /\b(?:(?:you (?:must|need to)|please) )?(?:log in|sign in) to (?:continue|access|view)\b/i.test(
      document.body?.innerText.slice(0, 500) ?? "",
    )
  );
}

export type Login = { url: string; headless: boolean };

export async function showLogin(
  login: Login,
  allowed: (url: string) => boolean,
  open: (url: string) => Promise<unknown>,
) {
  const url = new URL(login.url);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !allowed(login.url))
    return { status: "blocked", reason: "Sign-in outside the permitted destinations." };
  if (login.headless) {
    try {
      await open(login.url);
    } catch {
      return {
        status: "needs_help",
        login_required: true,
        window_opened: false,
        reason: "Could not display the sign-in page. Check desktop access and retry.",
      };
    }
  }
  return {
    status: "needs_help",
    login_required: true,
    window_opened: true,
    reason: "Verify the site and sign in manually in the sandbox window. Resume without a starting URL when finished.",
  };
}
