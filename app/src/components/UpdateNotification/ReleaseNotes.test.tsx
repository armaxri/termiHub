/**
 * A release-notes link leaves termiHub, so it says so the one way every such
 * action does (#9137, #9112): the shared external mark after its text, and
 * "(opens in browser)" in its accessible name.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/utils/safeOpenExternal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/safeOpenExternal")>()),
  safeOpenExternal: vi.fn(async () => true),
}));

import { safeOpenExternal } from "@/utils/safeOpenExternal";
import { ReleaseNotes } from "./ReleaseNotes";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function render(notes: string): HTMLElement {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root!.render(<ReleaseNotes notes={notes} label="What's new" />));
  return container;
}

describe("ReleaseNotes links (#9137)", () => {
  it("draws the shared external mark after the link text and says where it goes", () => {
    const container = render(
      "## Fixed\n\n- See [the guide](https://example.com/guide) and [#42](https://example.com/42)."
    );
    const links = Array.from(container.querySelectorAll<HTMLAnchorElement>("a"));
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.querySelectorAll('[data-testid="external-mark"]')).toHaveLength(1);
      expect(link.lastElementChild?.textContent).toBe(" (opens in browser)");
    }
    expect(links[0].textContent).toBe("the guide (opens in browser)");
  });

  it("still opens the link in the browser", () => {
    const container = render("[the guide](https://example.com/guide)");
    act(() => container.querySelector("a")!.click());
    expect(safeOpenExternal).toHaveBeenCalledWith("https://example.com/guide");
  });

  it("draws no mark where there is no link", () => {
    const container = render("Just **text**.");
    expect(container.querySelector('[data-testid="external-mark"]')).toBeNull();
  });
});
