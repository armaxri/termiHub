/**
 * Automation hotkeys are shortcuts too (#9776): the overlay and the cheat
 * sheet list them in one last "Automations" group of the shared model.
 */
import { describe, expect, it } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import { automationShortcutGroup } from "./shortcutListModel";
import { AUTOMATIONS_GROUP_LABEL } from "./shortcutCategories";

function automation(id: string, name: string, overrides: Partial<Automation> = {}): Automation {
  return {
    id,
    name,
    tags: [],
    steps: [],
    triggers: [],
    createdAt: "",
    updatedAt: "",
    ...overrides,
  };
}

const hot = (binding: string) => [{ kind: "hotkey" as const, binding }];

const LIBRARY = [
  automation("n", "Restart nginx", { triggers: hot("Shift+Alt+Cmd+K") }),
  automation("d", "Deploy", { triggers: hot("Ctrl+Alt+D") }),
  automation("m", "Manual only"),
  automation("o", "Off", { triggers: hot("Ctrl+Alt+O"), triggersEnabled: false }),
];

describe("automationShortcutGroup (#9776)", () => {
  it("lists only automations with a hotkey that can start them, by name", () => {
    const group = automationShortcutGroup(LIBRARY, { mac: true })!;
    expect(group.label).toBe(AUTOMATIONS_GROUP_LABEL);
    expect(group.label).toBe("Automations");
    expect(group.rows.map((r) => [r.automationId, r.name, r.keys])).toEqual([
      ["d", "Deploy", ["Ctrl+Option+D"]],
      ["n", "Restart nginx", ["Option+Shift+Cmd+K"]],
    ]);
    expect(group.rows[1].bindings).toEqual(["Shift+Alt+Cmd+K"]);
  });

  it("has no group without a hotkey", () => {
    expect(automationShortcutGroup([LIBRARY[2], LIBRARY[3]])).toBeNull();
    expect(automationShortcutGroup([])).toBeNull();
  });

  it("is found by name, by its keys however written, and by the word automation", () => {
    const names = (query: string) =>
      automationShortcutGroup(LIBRARY, { query, mac: true })?.rows.map((r) => r.name) ?? [];
    expect(names("nginx")).toEqual(["Restart nginx"]);
    expect(names("option shift cmd k")).toEqual(["Restart nginx"]);
    expect(names("ctrl+option+d")).toEqual(["Deploy"]);
    expect(names("automation")).toEqual(["Deploy", "Restart nginx"]);
    expect(names("paste")).toEqual([]);
  });
});
