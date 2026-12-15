/**
 * The jump-host badge is a status marker, not an action (#6697): accent blue
 * made it read as a button. jsdom does not cascade, so this pins the rule.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "ConnectionList.css"),
  "utf8"
);

/** The declaration block of the rule whose selector is exactly `selector`. */
function ruleBody(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector} exists`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

describe("jump-host badge colour (#6697)", () => {
  it("is neutral grey like its hop count, not the accent colour", () => {
    const badge = ruleBody(".connection-tree__jump-badge");
    expect(badge).toMatch(/color:\s*var\(--text-secondary\);/);
    expect(badge).not.toMatch(/accent/);
    expect(ruleBody(".connection-tree__jump-count")).toMatch(/color:\s*var\(--text-secondary\);/);
  });
});
