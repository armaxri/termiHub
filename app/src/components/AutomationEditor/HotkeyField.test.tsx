/** The hotkey of a trigger is pressed, not written, and says who else uses it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import {
  DEFAULT_BINDINGS,
  clearOverrides,
  formatActionBindings,
  setOverride,
} from "@/services/keybindings";
import { useAppStore } from "@/store/appStore";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import {
  automationWith,
  click,
  mountEditor,
  query,
  valueOf,
  type EditorHarness,
} from "@/test/automationEditorHarness";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { hotkeyConflict, storedHotkeyText } from "./HotkeyField";

setupConnectionsRegion();
setupSettingsRegion();

const FIELD = "automation-trigger-binding-0";
let editor: EditorHarness;
afterEach(() => editor?.unmount());

async function open(binding = "") {
  useAppStore.setState(
    automationLibraryState([
      automationWith([], {
        id: "other",
        name: "Other",
        triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+J" }],
      }),
    ])
  );
  editor = await mountEditor(
    automationWith([{ kind: "wait", delayMs: 1 }], { triggers: [{ kind: "hotkey", binding }] })
  );
  click("automation-editor-when-toggle");
  await flushAsync();
}

/** Press a key; whether the browser may still act on it. */
function press(init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    query(FIELD)!.dispatchEvent(event);
  });
  return !event.defaultPrevented;
}
const hint = () => query(FIELD)!.closest(".ui-field")?.textContent ?? "";

describe("the hotkey field", () => {
  it("takes the keys that are pressed", async () => {
    await open();
    expect(press({ key: "Control", ctrlKey: true })).toBe(true);
    expect(valueOf(FIELD)).toBe("");
    press({ key: "k", code: "KeyK", ctrlKey: true, altKey: true });
    expect(valueOf(FIELD)).toBe("Ctrl+Alt+K");
    expect((await editor.save()).triggers).toEqual([{ kind: "hotkey", binding: "Ctrl+Alt+K" }]);
  });

  it.each<[string, KeyboardEventInit, RegExp]>([
    ["a plain letter", { key: "k", code: "KeyK" }, /Add Ctrl or Alt to the key/],
    ["a digit", { key: "5", code: "Digit5" }, /Add Ctrl or Alt to the key/],
    ["Space", { key: " ", code: "Space" }, /Add Ctrl or Alt to the key/],
    ["Shift and a letter", { key: "K", code: "KeyK", shiftKey: true }, /Add Ctrl or Alt/],
    ["a plain function key", { key: "F5", code: "F5" }, /stays with terminal programs/],
    [
      "a key that cannot be written",
      { key: "+", code: "Equal", ctrlKey: true },
      /cannot be a hotkey/,
    ],
    ["a dead key", { key: "Dead", code: "Backquote", ctrlKey: true }, /starts an accent/],
  ])("refuses %s and says why", async (_what, init, why) => {
    await open("Ctrl+Alt+K");
    press(init);
    expect(valueOf(FIELD)).toBe("Ctrl+Alt+K");
    expect(hint()).toMatch(why);
  });

  it("leaves Tab and Enter alone, and Backspace clears it", async () => {
    await open("Ctrl+Alt+K");
    for (const key of ["Tab", "Enter"]) {
      expect(press({ key })).toBe(true);
      expect(valueOf(FIELD)).toBe("Ctrl+Alt+K");
    }
    press({ key: "Backspace" });
    expect(valueOf(FIELD)).toBe("");
  });

  it("an empty one blocks Save", async () => {
    await open();
    click("automation-editor-save");
    await flushAsync();
    expect(editor.onSave).not.toHaveBeenCalled();
    expect(hint()).toContain("Press the keys.");
  });

  it("names the automation that has the same keys", async () => {
    await open("ctrl+alt+j");
    expect(hint()).toContain(
      "“Ctrl+Alt+J” is already used by the automation “Other”. It will not start this automation."
    );
  });
});

describe("the hotkey field's words (#9776)", () => {
  const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";
  const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
  afterEach(() => vi.restoreAllMocks());

  it("shows a stored macOS hotkey as every key is shown", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
    await open("Shift+Alt+Cmd+K");
    expect(valueOf(FIELD)).toBe("Option+Shift+Cmd+K");
  });

  it("round-trips pressed keys: shown in display words, stored serialized", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
    await open();
    press({ key: "k", code: "KeyK", ctrlKey: true, altKey: true });
    expect(valueOf(FIELD)).toBe("Ctrl+Option+K");
    expect((await editor.save()).triggers).toEqual([{ kind: "hotkey", binding: "Ctrl+Alt+K" }]);
  });

  it("opens on its triggers, the hotkey focused, from the shortcut list", async () => {
    editor = await mountEditor(
      automationWith([{ kind: "wait", delayMs: 1 }], {
        triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+K" }],
      }),
      { atTriggers: true }
    );
    await flushAsync();
    expect(query(FIELD)).not.toBeNull();
    expect(document.activeElement).toBe(query(FIELD));
  });

  it("stores pasted display words as the stored words", () => {
    expect(storedHotkeyText("Option+Shift+Cmd+K")).toBe("Alt+Shift+Cmd+K");
    expect(storedHotkeyText("Ctrl+Win+K")).toBe("Ctrl+Cmd+K");
    expect(storedHotkeyText("Ctrl+Super+K")).toBe("Ctrl+Cmd+K");
    expect(storedHotkeyText("Ctrl+Alt+H")).toBe("Ctrl+Alt+H");
  });

  it("never says Cmd for the Windows key", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WIN_UA);
    await open("Ctrl+Cmd+K");
    expect(valueOf(FIELD)).toBe("Ctrl+Win+K");
  });
});

describe("hotkeyConflict", () => {
  it("names an app shortcut the user set, so app keys and hotkeys meet both ways (#9142)", () => {
    setOverride("new-terminal", { key: "b", ctrl: true, alt: true });
    try {
      expect(hotkeyConflict("Ctrl+Alt+B", [])).toMatchObject({ user: "New terminal" });
    } finally {
      clearOverrides();
    }
  });

  it("names the app shortcut that wins", () => {
    const taken = DEFAULT_BINDINGS.find((b) => b.action === "command-palette")!;
    const keys = formatActionBindings(taken.action)!;
    expect(hotkeyConflict(keys, [])).toMatchObject({ keys, user: taken.label });
    expect(hotkeyConflict("Ctrl+Alt+Shift+9", [])).toBeNull();
    expect(hotkeyConflict("", [])).toBeNull();
  });
});
