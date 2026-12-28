/**
 * The palette's automation row shows its hotkey where a command row shows its
 * key (#9776), in the words every key is shown in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Automation } from "@/types/generated/Automation";
import type { PaletteEntry } from "./paletteEntry";
import { PaletteOptionTrail, type PaletteTrailContext } from "./PaletteOptionTrail";

const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";

const context: PaletteTrailContext = {
  mode: "root",
  runTarget: "prod-web",
  anyTerminal: true,
  connectionTypes: [],
  tabStatusOf: () => undefined,
};

function entryOf(over: Partial<Automation> = {}): PaletteEntry {
  const automation: Automation = {
    id: "a1",
    name: "Restart nginx",
    tags: [],
    steps: [],
    triggers: [],
    createdAt: "",
    updatedAt: "",
    ...over,
  };
  return {
    kind: "automation",
    key: "automation:a1",
    label: automation.name,
    aliases: [],
    automationId: "a1",
    automation,
    triggersOff: automation.triggersEnabled === false,
    blocked: null,
    blockedShort: null,
    notice: null,
  } as PaletteEntry;
}

let container: HTMLDivElement;
let root: Root;

function render(entry: PaletteEntry): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(<PaletteOptionTrail entry={entry} context={context} anotherId={undefined} />)
  );
  return container;
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("the palette's automation row (#9776)", () => {
  it("shows its hotkey in the accelerator slot, as every key is shown", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
    const el = render(entryOf({ triggers: [{ kind: "hotkey", binding: "Shift+Alt+Cmd+K" }] }));
    const key = el.querySelector('[data-testid="command-palette-hotkey-automation:a1"]');
    expect(key?.classList.contains("command-palette__accelerator")).toBe(true);
    expect(key?.textContent).toBe("Option+Shift+Cmd+K");
    expect(el.textContent).toContain("Automation");
  });

  it("shows none without a hotkey, or while its triggers are off", () => {
    expect(render(entryOf()).querySelector(".command-palette__accelerator")).toBeNull();
    act(() => root.unmount());
    container.remove();
    const off = entryOf({
      triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+K" }],
      triggersEnabled: false,
    });
    expect(render(off).querySelector(".command-palette__accelerator")).toBeNull();
  });
});
