/**
 * On the first start after a backup restore (#8935), the marked shortcuts are
 * converted and checked, the result is saved without the mark, and anything
 * worth knowing is reported in one toast.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@/types/connection";

const { warning, info } = vi.hoisted(() => ({ warning: vi.fn(), info: vi.fn() }));
vi.mock("@/components/ui", () => ({ toast: { warning, info } }));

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
    info.mockClear();
  });
  afterEach(() => clearOverrides());

  it("saves a Mac backup's shortcuts converted to Ctrl and clears the mark", async () => {
    const settings = restored("mac", [
      { action: "close-tab", key: "Cmd+Alt+q" },
      { action: "no-such-action", key: "Cmd+Alt+z" },
    ]);
    let saved: AppSettings | null = null;
    const applied = settleRestoredShortcuts(
      settings,
      async (update) => {
        saved = update(settings);
      },
      vi.fn()
    );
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
    const applied = settleRestoredShortcuts(
      settings,
      async (update) => {
        saved = update(settings);
      },
      vi.fn()
    );
    expect(applied).toEqual(entries);
    expect(saved!.keybindingOverrides).toEqual(entries);
    expect(saved!.pendingKeybindingRestore).toBeUndefined();
    expect(warning).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  // #8988: a conversion that went fine is news, not a warning.
  it("reports a plain conversion as info, not a warning", () => {
    const settings = restored("mac", [{ action: "close-tab", key: "Cmd+Alt+q" }]);
    settleRestoredShortcuts(settings, async () => {}, vi.fn());
    expect(warning).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
    const [title, opts] = info.mock.calls[0] as [string, { description: string }];
    expect(title).toBe("Restored 1 shortcut");
    expect(opts.description).toContain("Cmd is now Ctrl");
  });

  it("warns when shortcuts were skipped", () => {
    const settings = restored("mac", [
      { action: "close-tab", key: "Cmd+Alt+q" },
      { action: "no-such-action", key: "Cmd+Alt+z" },
    ]);
    settleRestoredShortcuts(settings, async () => {}, vi.fn());
    expect(info).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledTimes(1);
  });

  it("warns and names the Cmd shortcuts of an old backup to check", () => {
    const settings = restored(undefined, [{ action: "open-settings", key: "Cmd+Alt+y" }]);
    settleRestoredShortcuts(settings, async () => {}, vi.fn());
    expect(info).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledTimes(1);
    const [, opts] = warning.mock.calls[0] as [string, { details: string[] }];
    expect(opts.details).toHaveLength(1);
    expect(opts.details[0]).toMatch(
      /^Open settings: .* — Cmd in the backup, the Windows or Super key here\.$/
    );
  });

  it("offers Show in Keyboard, which opens the changed shortcuts", () => {
    const show = vi.fn();
    settleRestoredShortcuts(
      restored("mac", [{ action: "close-tab", key: "Cmd+Alt+q" }]),
      async () => {},
      show
    );
    const [, opts] = info.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(opts.action.label).toBe("Show in Keyboard");
    expect(show).not.toHaveBeenCalled();
    opts.action.onClick();
    expect(show).toHaveBeenCalledTimes(1);
  });
});
