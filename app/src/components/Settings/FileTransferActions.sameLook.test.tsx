/**
 * Same look, same implementation (#9145): theme and shortcut Import / Export
 * render the same pair on their home page and on Import & migration, and
 * Export with nothing to export is off with the reason instead of writing an
 * empty file.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { AppSettings } from "@/types/connection";
import type { ThemeDefinition } from "@/themes";
import { clearOverrides, setOverrides } from "@/services/keybindings";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { inRowActionsSlot } from "@/test/settingsRowActions";
import { PreferenceFileSettings } from "./PreferenceFileSettings";
import { KeyboardSettings } from "./KeyboardSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { SHORTCUT_EXPORT_EMPTY_HINT } from "./ShortcutFileTransferField";

vi.mock("@/utils/cheatSheetPdf", () => ({
  exportCheatSheet: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/services/nativeDialog", async (orig) => ({
  ...(await orig<typeof import("@/services/nativeDialog")>()),
  save: vi.fn().mockResolvedValue("/tmp/shortcuts.json"),
}));
vi.mock("@/services/api", async (orig) => ({
  ...(await orig<typeof import("@/services/api")>()),
  saveExportFile: vi.fn().mockResolvedValue(undefined),
}));

import { save } from "@/services/nativeDialog";
import { saveExportFile } from "@/services/api";

const CUSTOM = {
  id: "custom-1",
  name: "Night owl",
  base: "dark",
  colors: {},
} as unknown as ThemeDefinition;

let container: HTMLDivElement;
let root: Root;

async function render(node: ReactNode) {
  await act(async () => {
    root.render(<TooltipProvider delayDuration={0}>{node}</TooltipProvider>);
  });
}

function q(testid: string): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`);
  if (!el) throw new Error(`no ${testid}`);
  return el;
}

/** The buttons of the actions group holding `testid`, as text with an icon flag. */
function pairOf(testid: string): string[] {
  const group = q(testid).closest(".settings-form__field-actions");
  if (!group) throw new Error(`${testid} is not in a row's actions slot`);
  return Array.from(group.querySelectorAll("button")).map(
    (b) => `${b.querySelector("svg") ? "[icon] " : ""}${b.textContent}`
  );
}

setupSettingsRegion();

describe("file transfer actions look the same everywhere (#9145)", () => {
  beforeEach(() => {
    clearOverrides();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
    vi.clearAllMocks();
  });

  it("draws the same shortcut pair on Keyboard and on Import & migration", async () => {
    setOverrides([{ action: "toggle-sidebar", key: "Ctrl+Alt+B" }]);
    await render(<KeyboardSettings />);
    const keyboard = pairOf("keyboard-settings-import-json");
    await render(<PreferenceFileSettings />);
    const migration = pairOf("import-migration-shortcuts-import-btn");
    expect(keyboard).toEqual(["[icon] Import shortcuts…", "[icon] Export shortcuts…"]);
    expect(migration).toEqual(keyboard);
  });

  it("draws the same theme pair on Appearance and on Import & migration", async () => {
    const settings = { theme: "custom:custom-1", customThemes: [CUSTOM] } as unknown as AppSettings;
    seedSettings(settings);
    await render(<AppearanceSettings settings={settings} onChange={vi.fn()} />);
    expect(inRowActionsSlot(q("appearance-theme-export"))).toBe(true);
    const appearance = pairOf("appearance-theme-import");
    await render(<PreferenceFileSettings />);
    const migration = pairOf("import-migration-themes-import-btn");
    expect(appearance).toEqual(["[icon] Import theme…", "[icon] Export theme…"]);
    expect(migration).toEqual(appearance);
  });

  it("keeps the theme Export in the row's actions slot with a built-in theme", async () => {
    const settings = { theme: "dark", customThemes: [] } as unknown as AppSettings;
    await render(<AppearanceSettings settings={settings} onChange={vi.fn()} />);
    expect(inRowActionsSlot(q("appearance-theme-import"))).toBe(true);
    expect(inRowActionsSlot(q("appearance-theme-export"))).toBe(true);
    expect(q("appearance-theme-export").disabled).toBe(true);
  });

  it.each([
    ["Keyboard", () => <KeyboardSettings />, "keyboard-settings-export-json"],
    [
      "Import & migration",
      () => <PreferenceFileSettings />,
      "import-migration-shortcuts-export-btn",
    ],
  ])(
    "turns Export shortcuts off with the reason on %s without a custom shortcut",
    async (_page, node, exportId) => {
      await render(node());
      const btn = q(exportId);
      expect(btn.disabled).toBe(true);
      const reasonId = btn.getAttribute("aria-describedby");
      expect(reasonId).toBeTruthy();
      expect(document.getElementById(reasonId!)?.textContent).toBe(SHORTCUT_EXPORT_EMPTY_HINT);
      // Even a forced click writes no empty shortcuts file.
      await act(async () => {
        btn.disabled = false;
        btn.click();
      });
      expect(save).not.toHaveBeenCalled();
      expect(saveExportFile).not.toHaveBeenCalled();
    }
  );

  it("enables Export shortcuts once there is a custom shortcut", async () => {
    setOverrides([{ action: "toggle-sidebar", key: "Ctrl+Alt+B" }]);
    await render(<KeyboardSettings />);
    const btn = q("keyboard-settings-export-json");
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("aria-describedby")).toBeNull();
  });
});
