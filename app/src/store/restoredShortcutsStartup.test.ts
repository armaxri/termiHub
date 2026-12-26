/**
 * On the first start after a backup restore (#8935), the marked shortcuts are
 * converted and checked, the result is saved without the mark, and anything
 * worth knowing is reported in one toast.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@/types/connection";

const { warning } = vi.hoisted(() => ({ warning: vi.fn() }));
vi.mock("@/components/ui", () => ({ toast: { warning } }));

import { clearOverrides } from "@/services/keybindings";
import { settleRestoredShortcuts } from "./restoredShortcutsStartup";

function restored(platform: string | undefined, keybindingOverrides: unknown): AppSettings {
  return {
    theme: "dark",
    keybindingOverrides,
    pendingKeybindingRestore: platform ? { platform } : {},
  } as unknown as AppSettings;
}

describe("settling restored shortcuts at startup (#8935)", () => {
  beforeEach(() => {
    clearOverrides();
    warning.mockClear();
  });
  afterEach(() => clearOverrides());

  it("saves a Mac backup's shortcuts converted to Ctrl and clears the mark", async () => {
    const settings = restored("mac", [
      { action: "close-tab", key: "Cmd+Alt+q" },
      { action: "no-such-action", key: "Cmd+Alt+z" },
    ]);
    let saved: AppSettings | null = null;
    const applied = settleRestoredShortcuts(settings, async (update) => {
      saved = update(settings);
    });
    await Promise.resolve();

    expect(applied).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
    expect(saved).not.toBeNull();
    expect(saved!.keybindingOverrides).toEqual(applied);
    expect(saved!.pendingKeybindingRestore).toBeUndefined();
    expect(warning).toHaveBeenCalledTimes(1);
    const [title, opts] = warning.mock.calls[0] as [
      string,
      { description: string; details: string[] },
    ];
    expect(title).toBe("Restored 1 shortcut");
    expect(opts.description).toContain("Cmd is now Ctrl");
    expect(opts.details).toEqual(["no-such-action: Ctrl+Alt+Z — No such action in this version."]);
  });

  it("restores an old backup's shortcuts as they are", async () => {
    const entries = [{ action: "close-tab", key: "Ctrl+Alt+q" }];
    const settings = restored(undefined, entries);
    let saved: AppSettings | null = null;
    const applied = settleRestoredShortcuts(settings, async (update) => {
      saved = update(settings);
    });
    expect(applied).toEqual(entries);
    expect(saved!.keybindingOverrides).toEqual(entries);
    expect(saved!.pendingKeybindingRestore).toBeUndefined();
    expect(warning).not.toHaveBeenCalled();
  });
});
