// @vitest-environment node
/**
 * One first step, one look (#8537): the start screen, the Connections empty
 * state and "New" menu, the file browser's empty state and the palette all take
 * the label and glyph of a first step from `FIRST_STEP_ACTIONS`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Plus } from "lucide-react";
import { FIRST_STEP_ACTIONS } from "./firstStepActions";
import { MEANING_ICONS } from "./meaningIcons";
import { ImportIcon } from "@/components/ui/transferIcons";
import { buildAppCommands } from "@/services/appCommands";
import { commandIcon } from "@/services/commandIcons";
import { DEFAULT_BINDINGS } from "@/services/keybindings";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
/** A source without its comments, which may name the labels in prose. */
const code = (file: string) =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

describe("first-step actions (#8537)", () => {
  it("draws Plus for New connection and the terminal glyph for New terminal", () => {
    expect(FIRST_STEP_ACTIONS.newConnection.icon).toBe(Plus);
    expect(FIRST_STEP_ACTIONS.newTerminal.icon).toBe(MEANING_ICONS.terminal);
  });

  it("gives Restore from backup its own glyph, not Import's", () => {
    expect(FIRST_STEP_ACTIONS.importFromTool.icon).toBe(ImportIcon);
    expect(FIRST_STEP_ACTIONS.restoreFromBackup.icon).toBe(MEANING_ICONS.restoreBackup);
    expect(FIRST_STEP_ACTIONS.restoreFromBackup.icon).not.toBe(ImportIcon);
  });

  it("gives every first step a distinct glyph", () => {
    const icons = Object.values(FIRST_STEP_ACTIONS).map((a) => a.icon);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("feeds the palette's commands their label and glyph", () => {
    const byId = new Map(buildAppCommands().map((c) => [c.id, c]));
    const pairs = [
      ["new-connection", FIRST_STEP_ACTIONS.newConnection],
      ["import-from-tool", FIRST_STEP_ACTIONS.importFromTool],
      ["restore-backup", FIRST_STEP_ACTIONS.restoreFromBackup],
    ] as const;
    for (const [id, action] of pairs) {
      expect(byId.get(id)?.label).toBe(action.commandLabel);
      expect(byId.get(id)?.icon).toBe(action.icon);
    }
    expect(commandIcon("new-terminal")).toBe(FIRST_STEP_ACTIONS.newTerminal.icon);
    const binding = DEFAULT_BINDINGS.find((b) => b.action === "new-terminal");
    expect(binding?.label).toBe(FIRST_STEP_ACTIONS.newTerminal.commandLabel);
  });

  it.each([
    path.join("components", "SplitView", "EmptyWindowState.tsx"),
    path.join("components", "SplitView", "FirstRunImportActions.tsx"),
    path.join("components", "Sidebar", "ConnectionsEmptyState.tsx"),
    path.join("components", "Sidebar", "ConnectionsNewMenu.tsx"),
    path.join("components", "Sidebar", "FileBrowserEmptyActions.tsx"),
    path.join("services", "appCommands.ts"),
  ])("%s reads the shared definition instead of its own label", (file) => {
    const text = code(file);
    expect(text).toContain("FIRST_STEP_ACTIONS");
    // A hand-written button label or command label would drift from the rest.
    expect(text).not.toMatch(/>\s*New (connection|terminal)\s*</);
    expect(text).not.toMatch(/label:\s*"New (connection|terminal)…?"/);
    expect(text).not.toContain('"Restore from backup…"');
    expect(text).not.toContain('"Import from another tool…"');
  });
});
