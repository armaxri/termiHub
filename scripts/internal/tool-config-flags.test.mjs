// The app's tool configs live in app/ (#7645): vitest.config.ts,
// vite.config.ts and the tsconfigs. Run from the repo root without an explicit
// config, vitest falls back to its defaults (it then collects the Playwright
// specs and loses the `@` alias), and tsc or vite find no project. This guard
// fails when a workflow or script calls one of them bare.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Workflow and script files that may call the tools directly. */
function sources() {
  const out = [];
  const add = (dir, re) => {
    for (const name of readdirSync(path.join(ROOT, dir))) {
      if (re.test(name)) out.push(path.join(dir, name));
    }
  };
  add(".github/workflows", /\.ya?ml$/);
  add("scripts", /\.(sh|cmd|ps1)$/);
  add("scripts/internal", /\.(sh|cmd|ps1)$/);
  return out;
}

/** A tool call: `pnpm exec`/`npx` or a node_modules/.bin path, then the tool. */
const CALL = /(?:pnpm exec|npx|node_modules[\\/]\.bin[\\/])\s*(vitest|tsc|vite)\b([^\n]*)/g;
const HAS_CONFIG = { vitest: /--config\s/, tsc: /(^|\s)(-p|--project)\s/, vite: /--config\s/ };

/** `file:line tool` for every call without an explicit config. */
export function bareCalls(file, text) {
  const found = [];
  for (const m of text.matchAll(CALL)) {
    // A YAML folded scalar continues the command on the next lines.
    const rest = m[2] + text.slice(m.index + m[0].length).split("\n").slice(1, 3).join(" ");
    if (!HAS_CONFIG[m[1]].test(rest)) {
      const line = text.slice(0, m.index).split("\n").length;
      found.push(`${file}:${line} ${m[1]}`);
    }
  }
  return found;
}

describe("tool calls name their config (#7645)", () => {
  it("flags a bare call and accepts one with a config", () => {
    expect(bareCalls("a.yml", "run: pnpm exec vitest run --shard=1/2")).toEqual(["a.yml:1 vitest"]);
    expect(bareCalls("a.yml", "run: pnpm exec tsc --noEmit")).toEqual(["a.yml:1 tsc"]);
    expect(bareCalls("a.yml", "run: pnpm exec vitest run --config app/vitest.config.ts")).toEqual(
      []
    );
    expect(bareCalls("a.yml", "run: >-\n  pnpm exec vitest run\n  --config app/x.ts")).toEqual([]);
    expect(bareCalls("a.sh", "pnpm exec tsc -p app/tsconfig.json --noEmit")).toEqual([]);
  });

  it("every workflow and script passes one", () => {
    const bare = sources().flatMap((f) => bareCalls(f, readFileSync(path.join(ROOT, f), "utf8")));
    expect(bare).toEqual([]);
  });
});
