/**
 * Same look, same implementation (#8914): the Import & migration rows and the
 * in-page buttons on Keyboard and Appearance run one shared handler each.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { AppSettings } from "@/types/connection";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { PreferenceFileSettings } from "./PreferenceFileSettings";
import { KeyboardSettings } from "./KeyboardSettings";
import { AppearanceSettings } from "./AppearanceSettings";

const shortcuts = vi.hoisted(() => ({
  exportShortcuts: vi.fn(),
  hasCustom: true,
  importShortcuts: vi.fn(),
  importDialog: null,
}));
const themes = vi.hoisted(() => ({
  selectedCustom: { id: "custom-1", name: "Night owl" },
  exportTheme: vi.fn(() => Promise.resolve()),
  importTheme: vi.fn(() => Promise.resolve()),
}));

vi.mock("./useKeybindingFileTransfer", () => ({
  useKeybindingFileTransfer: () => shortcuts,
}));
vi.mock("./useThemeFileTransfer", () => ({
  useThemeFileTransfer: () => themes,
}));
vi.mock("@/utils/cheatSheetPdf", () => ({
  exportCheatSheet: vi.fn().mockResolvedValue(undefined),
}));

let container: HTMLDivElement;
let root: Root;

async function render(node: ReactNode) {
  await act(async () => {
    root.render(<TooltipProvider delayDuration={0}>{node}</TooltipProvider>);
  });
}

async function click(testid: string) {
  await act(async () => {
    container.querySelector<HTMLElement>(`[data-testid="${testid}"]`)!.click();
  });
}

const SETTINGS = { theme: "custom:custom-1", customThemes: [] } as unknown as AppSettings;

setupSettingsRegion();

describe("shared import/export handlers (#8914)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("runs the Keyboard page's shortcut import and export from the row", async () => {
    await render(<KeyboardSettings />);
    await click("keyboard-settings-import-json");
    await click("keyboard-settings-export-json");
    await render(<PreferenceFileSettings />);
    await click("import-migration-shortcuts-import-btn");
    await click("import-migration-shortcuts-export-btn");
    expect(shortcuts.importShortcuts).toHaveBeenCalledTimes(2);
    expect(shortcuts.exportShortcuts).toHaveBeenCalledTimes(2);
  });

  it("runs the Appearance page's theme import and export from the row", async () => {
    await render(<AppearanceSettings settings={SETTINGS} onChange={vi.fn()} />);
    await click("appearance-theme-import");
    await click("appearance-theme-export");
    await render(<PreferenceFileSettings />);
    await click("import-migration-themes-import-btn");
    await click("import-migration-themes-export-btn");
    expect(themes.importTheme).toHaveBeenCalledTimes(2);
    expect(themes.exportTheme).toHaveBeenCalledTimes(2);
  });
});
