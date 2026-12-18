import { PNG } from "pngjs";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { loginGate } from "./sandbox.ts";

// Runs in the page. A watchdog also restores scrolling if the run budget expires.
async function movePanel(key: string, offset: number) {
  const state = window as unknown as Record<string, { el: HTMLElement; restore: () => void }>;
  if (offset < 0) {
    state[key]?.restore();
    return null;
  }
  if (offset === 0) {
    const area = (e: HTMLElement) => e.clientHeight * e.clientWidth;
    const el = Array.from(document.querySelectorAll<HTMLElement>("body *"))
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return (
          e.clientHeight > 0 &&
          e.clientWidth > 0 &&
          e.scrollHeight > e.clientHeight + 1 &&
          /^(auto|scroll|overlay)$/.test(getComputedStyle(e).overflowY) &&
          getComputedStyle(e).visibility === "visible" &&
          r.top >= 0 &&
          r.left >= 0 &&
          r.bottom <= innerHeight &&
          r.right <= innerWidth
        );
      })
      .sort((a, b) => area(b) - area(a))[0];
    if (!el) throw Error("No fully visible scrollable panel");
    const top = el.scrollTop;
    const restore = () => {
      clearTimeout(timer);
      delete state[key];
      el.scrollTo({ top, behavior: "instant" });
    };
    const timer = setTimeout(restore, 30000);
    state[key] = { el, restore };
  }
  const el = state[key]?.el;
  if (!el?.isConnected) throw Error("Panel changed");
  el.scrollTo({ top: offset, behavior: "instant" });
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const rect = el.getBoundingClientRect();
  return {
    url: location.href,
    x: rect.left + el.clientLeft,
    y: rect.top + el.clientTop,
    w: el.clientWidth,
    h: el.clientHeight,
    total: el.scrollHeight,
    top: el.scrollTop,
    vw: innerWidth,
    vh: innerHeight,
  };
}
export async function stitchPanel(
  batch: (commands: string[][]) => Promise<unknown[]>,
  path: string,
  url: string,
  guard: boolean,
) {
  const key = randomUUID();
  const temp = path + "." + key + ".png";
  const move = async (offset: number) => {
    const gate = guard && offset >= 0 ? "(" + loginGate.toString() + ")()?null:" : "";
    const [row] = await batch([
      ["eval", gate + "(" + movePanel.toString() + ")(" + JSON.stringify(key) + "," + offset + ")"],
    ]);
    return (row as { result: Awaited<ReturnType<typeof movePanel>> }).result;
  };
  let out: PNG | undefined;
  try {
    let geometry = "";
    let offset = 0;
    for (let i = 0; i < 24; i++) {
      const p = await move(offset);
      if (!p || p.url !== url || Math.abs(p.top - offset) > 1 || !p.h || !p.w)
        throw Error("Panel unavailable or page changed");
      const signature = JSON.stringify({ ...p, top: 0 });
      if (i && geometry !== signature) throw Error("Panel layout changed");
      geometry = signature;
      if (p.total > 24 * p.h) throw Error("Panel exceeds 24 frames");
      await batch([["screenshot", temp]]);
      const frame = PNG.sync.read(readFileSync(temp));
      const sx = frame.width / p.vw,
        sy = frame.height / p.vh;
      const w = Math.round(p.w * sx),
        h = Math.round(p.total * sy);
      if (w * h > 24000000) throw Error("Panel exceeds 24 megapixels");
      out ??= new PNG({ width: w, height: h });
      const y = Math.round(offset * sy);
      PNG.bitblt(
        frame,
        out,
        Math.round(p.x * sx),
        Math.round(p.y * sy),
        w,
        Math.min(h - y, Math.round((offset + p.h) * sy) - y),
        0,
        y,
      );
      if (offset + p.h >= p.total) break;
      offset = Math.min(offset + p.h, p.total - p.h);
    }
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      /* No frame was saved. */
    }
    await move(-1);
  }
  if (!out) throw Error("No panel captured");
  writeFileSync(path, PNG.sync.write(out));
}
