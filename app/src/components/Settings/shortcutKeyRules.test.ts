/**
 * The one rule set both key recorders read (#9142): a key without Ctrl, Alt
 * or Cmd is refused where it would fire while typing, and taken keys are
 * found across app shortcuts and automation hotkeys, both ways.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_BINDINGS,
  clearOverrides,
  getEffectiveCombo,
  setOverride,
} from "@/services/keybindings";
import { automationWith } from "@/test/automationEditorHarness";
import type { KeyCombo } from "@/types/keybindings";
import {
  AUTOMATION_HOTKEY_SCOPE,
  actionKeyRefusal,
  findShortcutOwner,
  hotkeyRefusalText,
  noModifierRejectionText,
  shortcutKeyRefusal,
  shortcutTakenText,
} from "./shortcutKeyRules";

afterEach(() => clearOverrides());

const deploy = automationWith([], {
  id: "deploy",
  name: "Deploy",
  triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+B" }],
});

describe("shortcutKeyRefusal", () => {
  it.each<[string, KeyCombo]>([
    ["a plain letter", { key: "n" }],
    ["a digit", { key: "5" }],
    ["Space", { key: " " }],
    ["Enter", { key: "Enter" }],
    ["Shift and a letter", { key: "N", shift: true }],
  ])("refuses %s on New terminal", (_, combo) => {
    expect(actionKeyRefusal("new-terminal", combo)).toBe("no-modifier");
    expect(shortcutKeyRefusal(combo, AUTOMATION_HOTKEY_SCOPE)).toBe("no-modifier");
  });

  it.each<[string, KeyCombo]>([
    ["Ctrl+N", { key: "n", ctrl: true }],
    ["Cmd+N", { key: "n", meta: true }],
    ["Alt+5", { key: "5", alt: true }],
    ["Ctrl+Shift+F5", { key: "F5", ctrl: true, shift: true }],
  ])("accepts %s", (_, combo) => {
    expect(actionKeyRefusal("new-terminal", combo)).toBeNull();
    expect(shortcutKeyRefusal(combo, AUTOMATION_HOTKEY_SCOPE)).toBeNull();
  });

  it("keeps a plain function key with terminal programs, unless the action yields", () => {
    expect(actionKeyRefusal("new-terminal", { key: "F5" })).toBe("plain-function-key");
    expect(shortcutKeyRefusal({ key: "F5" }, "yields-to-terminal")).toBeNull();
  });

  it("lets an action that fires only in its own view use a plain key", () => {
    expect(shortcutKeyRefusal({ key: "Delete" }, "file-browser")).toBeNull();
    expect(actionKeyRefusal("edit-file-browser-path", { key: "Delete" })).toBeNull();
  });

  it("checks a chord by its first step", () => {
    expect(actionKeyRefusal("new-terminal", [{ key: "k", ctrl: true }, { key: "s" }])).toBeNull();
    expect(actionKeyRefusal("new-terminal", [{ key: "k" }, { key: "s", ctrl: true }])).toBe(
      "no-modifier"
    );
  });

  it("no shipped default breaks the rule", () => {
    for (const binding of DEFAULT_BINDINGS) {
      if (binding.modifierOnly) continue;
      const combo = getEffectiveCombo(binding.action);
      if (combo === null) continue;
      expect([binding.action, actionKeyRefusal(binding.action, combo)]).toEqual([
        binding.action,
        null,
      ]);
    }
  });
});

describe("the refusal wording", () => {
  it("says why and what to add, in the recorder", () => {
    expect(noModifierRejectionText("New terminal", { key: "n" })).toMatch(
      /^N on its own would fire while you type\. Add Ctrl.* New terminal shortcut unchanged\.$/
    );
  });

  it("keeps the automation hotkey field's words", () => {
    expect(hotkeyRefusalText({ key: "k" })).toMatch(/^Add Ctrl.* to the key\.$/);
    expect(hotkeyRefusalText({ key: "F5" })).toMatch(/stays with terminal programs/);
    expect(hotkeyRefusalText({ key: "k", ctrl: true, alt: true })).toBeNull();
  });
});

describe("findShortcutOwner", () => {
  it("reports an automation's Ctrl+Alt+B as taken for an app shortcut", () => {
    const owner = findShortcutOwner(
      { key: "b", ctrl: true, alt: true },
      { action: "new-terminal", automations: [deploy] }
    );
    expect(owner).toMatchObject({ kind: "automation", label: "Deploy" });
  });

  it("reports an app shortcut as taken for an automation hotkey", () => {
    setOverride("new-terminal", { key: "b", ctrl: true, alt: true });
    const owner = findShortcutOwner({ key: "B", ctrl: true, alt: true }, { automations: [] });
    expect(owner).toEqual({ kind: "action", action: "new-terminal", label: "New terminal" });
  });

  it("finds nothing on free keys, and an own-view action never meets a hotkey", () => {
    const combo = { key: "b", ctrl: true, alt: true };
    expect(findShortcutOwner(combo, { action: "new-terminal", automations: [] })).toBeNull();
    expect(
      findShortcutOwner(combo, { action: "edit-file-browser-path", automations: [deploy] })
    ).toBeNull();
  });

  it("opens both recorders' taken message with the same sentence", () => {
    expect(
      shortcutTakenText({ key: "b", ctrl: true, alt: true }, { kind: "automation", label: "D" })
    ).toMatch(/^“.*B” is already used by the automation “D”\.$/);
    expect(
      shortcutTakenText({ key: "b", ctrl: true }, { kind: "action", label: "X" }, true)
    ).toMatch(/^The default “.*B” is already used by “X”\.$/);
  });
});

describe("both recorders read this rule set", () => {
  const source = (path: string) => readFileSync(`app/src/components/${path}`, "utf8");

  it("the shortcut recorder and the automation hotkey field import it", () => {
    for (const path of ["Settings/KeyboardSettings.tsx", "AutomationEditor/HotkeyField.tsx"]) {
      expect(source(path), path).toMatch(/from "(\.|@\/components\/Settings)\/shortcutKeyRules"/);
      expect(source(path), path).toMatch(/findShortcutOwner\(/);
    }
  });

  it("neither keeps a modifier rule of its own", () => {
    for (const path of ["Settings/KeyboardSettings.tsx", "AutomationEditor/HotkeyField.tsx"]) {
      expect(source(path), path).not.toMatch(/!combo\.ctrl && !combo\.alt/);
      expect(source(path), path).not.toMatch(/takesKeyFromTerminalPrograms|isPlainFunctionKey/);
    }
  });
});
