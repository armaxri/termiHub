// @vitest-environment node
/**
 * One key cap (#9413). A key shown as a boxed chip is the shared
 * `ui/KeyCap` (or `Shortcut`, which splits a chord into caps). Five
 * hand-built `<kbd>` copies had drifted apart (border or none, generic
 * `monospace` or the mono token), so a raw `<kbd` in a production component
 * fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The one place allowed to render a `<kbd>`. */
const OWNER = "components/ui/KeyCap.tsx";

/** Every non-test TSX source under `dir` (relative to `src/`). */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(`${SRC}${rel}`).isDirectory()) {
      if (name === "node_modules" || name === "test" || name === "__mocks__") continue;
      out.push(...sources(rel));
    } else if (/\.tsx$/.test(name) && !/\.(test|spec)\.tsx$/.test(name)) {
      out.push(rel);
    }
  }
  return out;
}

/** The raw `<kbd` elements in `source`, with their line numbers. */
export function rawKbds(source: string): string[] {
  const found: string[] = [];
  source.split("\n").forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, "");
    if (/^\s*\*/.test(code)) return;
    if (/<kbd[\s>/]/.test(code)) found.push(`${i + 1}: ${line.trim()}`);
  });
  return found;
}

describe("key cap guard (#9413)", () => {
  it("flags a raw kbd and leaves comments and KeyCap alone", () => {
    expect(rawKbds("<kbd>{key}</kbd>")).toHaveLength(1);
    expect(rawKbds('<kbd className="key-chip">')).toHaveLength(1);
    expect(rawKbds("<KeyCap>{key}</KeyCap>")).toEqual([]);
    expect(rawKbds("// a raw <kbd> here")).toEqual([]);
    expect(rawKbds(" * A raw `<kbd>` elsewhere fails.")).toEqual([]);
  });

  it("has no raw kbd outside ui/KeyCap", () => {
    const offenders: string[] = [];
    for (const rel of sources("")) {
      if (rel === OWNER) continue;
      for (const hit of rawKbds(readFileSync(`${SRC}${rel}`, "utf8"))) {
        offenders.push(`${rel}:${hit}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("still sees the owner's kbd (the scan is not blind)", () => {
    expect(rawKbds(readFileSync(`${SRC}${OWNER}`, "utf8"))).toHaveLength(1);
  });
});
