/**
 * Settings ▸ Keyboard lists the palette's commands that ship without a key
 * (#9478) in their groups as "Not set", and its search finds them by the
 * words the palette finds them by.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { clearOverrides } from "@/services/keybindings";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { KeyboardSettings } from "./KeyboardSettings";

vi.mock("@/utils/cheatSheetPdf", () => ({ exportCheatSheet: vi.fn() }));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;

async function renderComponent(props: Parameters<typeof KeyboardSettings>[0] = {}) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyboardSettings {...props} />
      </TooltipProvider>
    );
  });
}

const row = (action: string) =>
  container.querySelector<HTMLElement>(`[data-testid="keybinding-row-${action}"]`);

/** The title of the group a row is listed under. */
const groupOf = (action: string) =>
  row(action)?.closest(".shortcut-group")?.querySelector(".shortcut-group__label")?.textContent;

describe("KeyboardSettings — palette commands (#9478)", () => {
  beforeEach(() => {
    clearOverrides();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each([
    // Their own groups since #9775, not General.
    ["new-connection", "Connections"],
    ["documentation", "Help"],
    ["network-tool-ping", "Network tools"],
    ["show-view-files", "Navigation / split"],
    ["browse-files-on", "Connections"],
    ["move-all-tabs-to-window", "Terminal"],
  ])("lists %s under %s as Not set", async (action, group) => {
    await renderComponent();
    expect(row(action)?.textContent).toContain("Not set");
    expect(groupOf(action)).toContain(group);
  });

  it("finds New connection… by a word the palette finds it by", async () => {
    await renderComponent({ requestedQuery: "telnet" });
    expect(row("new-connection")).not.toBeNull();
  });
});
