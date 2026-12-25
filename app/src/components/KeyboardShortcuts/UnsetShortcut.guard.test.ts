/**
 * #8538: an action with no shortcut has one word and one look. The shortcuts
 * overlay and Settings ▸ Keyboard both render the shared UnsetShortcut, and
 * neither spells the state out on its own, so they cannot drift apart again
 * ("(unbound)" in a key cap against "Not set").
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Source without comments, so a rationale may still name the old word. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
}

const SURFACES = [
  "app/src/components/KeyboardShortcuts/ShortcutsOverlay.tsx",
  "app/src/components/Settings/KeybindingRow.tsx",
];

const WORDING = [
  ...SURFACES,
  "app/src/components/Settings/KeyboardSettings.tsx",
  "app/src/utils/cheatSheetPdf.ts",
];

describe("one presentation for an unset shortcut (#8538)", () => {
  it.each(SURFACES)("%s renders the shared UnsetShortcut", (path) => {
    const src = code(path);
    expect(src).toMatch(/import \{ UnsetShortcut \} from "[^"]*\/UnsetShortcut"/);
    expect(src).toContain("<UnsetShortcut");
  });

  it.each(WORDING)("%s spells no wording of its own for it", (path) => {
    const src = code(path);
    expect(src).not.toMatch(/["'`]\(?unbound\)?["'`]/i);
    expect(src).not.toMatch(/["'`>]\s*Not set\s*["'`<]/);
  });
});
