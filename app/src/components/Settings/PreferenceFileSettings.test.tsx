import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { BackupSectionInfo } from "@/types/backup";
import type { ThemeDefinition } from "@/themes";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { inRowActionsSlot } from "@/test/settingsRowActions";
import { OS_AUTH_AVAILABLE } from "@/test/osAuthFixtures";
import { PreferenceFileSettings, THEME_EXPORT_EMPTY_HINT } from "./PreferenceFileSettings";

vi.mock("@/services/api", async (orig) => ({
  ...(await orig<typeof import("@/services/api")>()),
  listBackupSections: vi.fn(),
  getOsAuthInfo: vi.fn(),
}));

import { getOsAuthInfo, listBackupSections } from "@/services/api";

/** A present backup section; only the id matters here. */
function section(id: string, label: string): BackupSectionInfo {
  return {
    id,
    label,
    description: label,
    containsSecrets: false,
    requiresEncryption: false,
    present: true,
    itemCount: 1,
  };
}

const CUSTOM: ThemeDefinition = {
  id: "custom-1",
  name: "Night owl",
  base: "dark",
  colors: {},
} as unknown as ThemeDefinition;

let container: HTMLDivElement;
let root: Root;

function q(testid: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testid}"]`);
}

function isChecked(testid: string): boolean {
  return q(testid)?.getAttribute("aria-checked") === "true";
}

async function render() {
  await act(async () => {
    root.render(<PreferenceFileSettings />);
  });
}

async function click(testid: string) {
  await act(async () => {
    q(testid)!.click();
  });
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

setupSettingsRegion();

describe("PreferenceFileSettings (#8914)", () => {
  beforeEach(() => {
    vi.mocked(getOsAuthInfo).mockResolvedValue(OS_AUTH_AVAILABLE);
    vi.mocked(listBackupSections).mockResolvedValue([
      section("connections", "Connections"),
      section("settings", "Settings"),
      section("workspaces", "Workspaces"),
    ]);
    useAppStore.setState({ credentialStoreStatus: { mode: "os_keychain", status: "unlocked" } });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("adds a settings, a keyboard shortcuts and a themes row", async () => {
    await render();
    const labels = Array.from(container.querySelectorAll(".settings-form__label")).map(
      (el) => el.textContent
    );
    expect(labels).toEqual([
      "Import / export settings",
      "Import / export keyboard shortcuts",
      "Import / export themes",
    ]);
    for (const id of [
      "import-migration-settings-import-btn",
      "import-migration-settings-export-btn",
      "import-migration-shortcuts-import-btn",
      "import-migration-shortcuts-export-btn",
      "import-migration-themes-import-btn",
      "import-migration-themes-export-btn",
    ]) {
      expect(inRowActionsSlot(q(id)), id).toBe(true);
    }
    expect(q("import-migration-settings-only")?.textContent).toContain(
      "No connections or passwords."
    );
  });

  it("opens Export settings with only Settings ticked and the credentials off", async () => {
    await render();
    await click("import-migration-settings-export-btn");
    expect(q("backup-export-title")?.textContent).toBe("Export settings");
    expect(isChecked("backup-export-section-settings")).toBe(true);
    expect(isChecked("backup-export-section-connections")).toBe(false);
    expect(isChecked("backup-export-section-workspaces")).toBe(false);
    expect(isChecked("backup-export-credentials")).toBe(false);
  });

  it("starts the settings export without a passphrase (#8987)", async () => {
    await render();
    await click("import-migration-settings-export-btn");
    await click("backup-export-next");
    expect(isChecked("backup-export-plain")).toBe(true);
    expect(q("backup-export-passphrase")).toBeNull();
  });

  it("opens Import settings, not Restore backup (#8987)", async () => {
    await render();
    await click("import-migration-settings-import-btn");
    expect(q("backup-restore-title")?.textContent).toBe("Import settings");
  });

  it("explains why there is no theme to export", async () => {
    seedSettings({ theme: "dark", customThemes: [] });
    await render();
    const btn = q("import-migration-themes-export-btn") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    const hint = q("import-migration-themes-empty")!;
    expect(hint.textContent).toBe(THEME_EXPORT_EMPTY_HINT);
    expect(btn.getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("exports custom themes while a built-in theme is in use (#9198)", async () => {
    seedSettings({ theme: "dark", customThemes: [CUSTOM] });
    await render();
    expect((q("import-migration-themes-export-btn") as HTMLButtonElement).disabled).toBe(false);
    expect(q("import-migration-themes-empty")).toBeNull();
    await click("import-migration-themes-export-btn");
    expect(q("theme-export-title")?.textContent).toBe("Export themes");
    expect(isChecked("theme-export-picker-check-custom-1")).toBe(true);
  });
});
