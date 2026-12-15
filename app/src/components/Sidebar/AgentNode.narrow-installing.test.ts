/**
 * A narrow sidebar keeps an installing agent's name readable (#6721): the
 * agent row is a size container, and below set widths the "Installing… m:ss"
 * marker drops its time, then lets its word give way to the name.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const css = readFileSync("app/src/components/Sidebar/ConnectionList.css", "utf8");

/** The body of the `@container agent-row (max-width: …)` block, by its width. */
function containerBlock(maxWidth: number): string {
  const match = css.match(
    new RegExp(`@container agent-row \\(max-width: ${maxWidth}px\\)\\s*\\{([\\s\\S]*?)\\n\\}`)
  );
  return match?.[1] ?? "";
}

describe("the installing marker gives way to the agent name (#6721)", () => {
  it("makes the agent row an inline-size container", () => {
    expect(css).toMatch(
      /\.connection-list__group-header--agent \.connection-list__group-row \{\s*container: agent-row \/ inline-size;/
    );
  });

  it("drops the elapsed time first", () => {
    const block = containerBlock(259);
    expect(block).toContain(".connection-list__group-status-elapsed");
    expect(block).toContain("display: none");
  });

  it("then lets the word shrink instead of the name", () => {
    const block = containerBlock(199);
    expect(block).toContain(".connection-list__group-status");
    expect(block).toContain("flex-shrink: 1");
    expect(block).toContain("text-overflow: ellipsis");
  });
});
