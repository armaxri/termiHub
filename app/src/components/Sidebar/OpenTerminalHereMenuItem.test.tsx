/**
 * A folder's "Open a terminal here" menu item (#8847).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const openHere = vi.fn();
let available = true;
vi.mock("./openTerminalHere", async () => {
  const actual = await vi.importActual<typeof import("./openTerminalHere")>("./openTerminalHere");
  return { ...actual, useOpenTerminalHere: () => (available ? openHere : null) };
});

import { OpenTestMenu } from "@/test/OpenTestMenu";
import { OpenTerminalHereMenuItem } from "./OpenTerminalHereMenuItem";
import { offReasonOf } from "@/test/offReason";

let container: HTMLDivElement;
let root: Root;

function render(disabledReason: string | null = null) {
  act(() => {
    root.render(
      <OpenTestMenu container={container}>
        <OpenTerminalHereMenuItem
          path="/data/logs"
          disabledReason={disabledReason}
          testIdPrefix="file-menu"
        />
      </OpenTestMenu>
    );
  });
  return container.querySelector<HTMLElement>('[data-testid="file-menu-open-terminal-here"]');
}

beforeEach(() => {
  available = true;
  openHere.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("OpenTerminalHereMenuItem (#8847)", () => {
  it("opens a terminal in the folder", () => {
    const item = render();
    expect(item?.textContent).toContain("Open a terminal here");
    act(() => item?.click());
    expect(openHere).toHaveBeenCalledWith("/data/logs");
  });

  it("is not shown where no shell can start in the folder", () => {
    available = false;
    expect(render()).toBeNull();
  });

  it("can be off with a reason, still reachable (#9023)", () => {
    const item = render("The name is not valid text.");
    expect(item?.getAttribute("data-disabled")).not.toBeNull();
    expect(item?.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(item ?? null)).toBe("The name is not valid text.");
  });
});
