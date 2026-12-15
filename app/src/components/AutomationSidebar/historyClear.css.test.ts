/**
 * "Clear all…" read as loud as the History title beside it (#6700). At rest it
 * is quieter: smaller, secondary colour, regular weight; it turns red on hover
 * or focus. jsdom does not paint, so the stylesheet contract is checked.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "HistorySection.css"),
  "utf8"
).replace(/\/\*[\s\S]*?\*\//gu, "");

describe("the History's Clear action (#6700)", () => {
  it("is quiet at rest", () => {
    const body = css.match(/\.automation-history \.automation-history__clear\s*\{([^}]*)\}/u)?.[1];
    expect(body).toMatch(/color:\s*var\(--text-secondary\)/u);
    expect(body).toMatch(/font-size:\s*var\(--font-size-xs\)/u);
    expect(body).toMatch(/font-weight:\s*var\(--font-weight-normal\)/u);
  });
});
