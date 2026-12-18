import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createRequire } from "node:module";

// Only this resolver knows npm's platform package layout.
export function executable() {
  const override = process.env.DECISION_BROWSER_BIN;
  if (override) {
    if (!isAbsolute(override) || !existsSync(override))
      throw Error("DECISION_BROWSER_BIN must be an absolute executable path");
    return { file: override, args: [] };
  }
  const root = fileURLToPath(new URL("../../node_modules/agent-browser/", import.meta.url));
  const launcher = root + "bin/agent-browser.js";
  try {
    const { findNativeBinary, nativeTarget } = createRequire(import.meta.url)("agent-browser/scripts/native.js");
    const binary = findNativeBinary(root, nativeTarget());
    if (binary) return { file: String(binary), args: [] };
  } catch {}
  if (!existsSync(launcher)) throw Error("Install agent-browser with npm ci or set DECISION_BROWSER_BIN");
  return { file: process.execPath, args: [launcher] };
}
