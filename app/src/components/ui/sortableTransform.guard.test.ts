// @vitest-environment node
/**
 * Every sortable item writes its transform through `sortableTransform`
 * (`ui/sortableTransform.ts`, #8738), so the interface zoom is undone in one
 * place and a dragged item's neighbours shift by one slot at every zoom.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Production `.ts`/`.tsx` files under app/src. */
function productionFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "test" && name !== "node_modules") out.push(...productionFiles(full));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("every sortable writes its transform through sortableTransform (#8738)", () => {
  it("no sortable item writes dnd-kit's raw transform", () => {
    const src = fileURLToPath(new URL("../..", import.meta.url));
    const files = productionFiles(src);
    const sortables = files.filter((f) => /\buseSortable\(/.test(readFileSync(f, "utf8")));
    // Automation steps left for the shared reorder rows (#9306).
    expect(sortables.length).toBeGreaterThanOrEqual(3);
    const offenders = files
      .filter((f) => !f.endsWith(path.join("ui", "sortableTransform.ts")))
      .filter((f) => /\bCSS\.(Transform|Translate)\.toString\(/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(src, f));
    expect(offenders).toEqual([]);
    for (const f of sortables) {
      expect(readFileSync(f, "utf8"), path.relative(src, f)).toMatch(/\bsortableTransform\(/);
    }
  });
});
