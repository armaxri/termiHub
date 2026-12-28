// @vitest-environment node
/**
 * No native tooltips in the command palette, the shortcut lists or Settings
 * (#9779). Every hover hint there goes through the shared `Tooltip`, or the
 * shared `Button`'s `tooltip` prop: a native `title=` opens late, in the OS
 * style, and never on keyboard focus. `Button` forwards a `title` to the DOM,
 * so a `title=` on it counts as native too. A component's own `title` prop (a
 * dialog's, an empty state's) is fine.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The folders checked. */
const DIRS = ["components/CommandPalette", "components/KeyboardShortcuts", "components/Settings"];

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button"];

/**
 * Settings files that still carry a native `title=`, from before this guard.
 * This list may only shrink: fix a file, then take it off (#9779 follow-up).
 */
const KNOWN_OFFENDERS = new Set([
  "components/Settings/BackupExportDialog.tsx",
  "components/Settings/CredentialListRow.tsx",
  "components/Settings/ExternalFileList.tsx",
  "components/Settings/ExternalFilesSettings.tsx",
  "components/Settings/FileTypeSettings.tsx",
  "components/Settings/NativePluginSandboxStatus.tsx",
  "components/Settings/PluginCatalogEntryCard.tsx",
  "components/Settings/SecuritySettings.tsx",
]);

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

describe("palette, shortcut lists and Settings: no native tooltips (#9779)", () => {
  const files = DIRS.flatMap(componentSources);

  it("finds the components", () => {
    expect(files).toContain("components/CommandPalette/PaletteSearchField.tsx");
    expect(files).toContain("components/Settings/KeyboardSettings.tsx");
    expect(files).toContain("components/KeyboardShortcuts/ShortcutsOverlay.tsx");
  });

  it("puts no native title= on an element or a Button", () => {
    const offenders = files.filter((f) => !KNOWN_OFFENDERS.has(f)).flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });

  it("keeps the known-offender list current: a fixed file comes off it", () => {
    const fixed = [...KNOWN_OFFENDERS].filter((file) => offendersIn(file).length === 0);
    expect(fixed).toEqual([]);
  });

  it("catches a Button's title behind an icon prop, and leaves a Modal's alone", () => {
    const button = [
      "<Button",
      '  icon={<Download size={ICON_SIZE.sm} aria-hidden="true" />}',
      '  title="Save it"',
      ">",
    ].join("\n");
    expect(nativeTitles(button, FORWARDING)).toEqual(["line 3: <Button title=…>"]);
    expect(nativeTitles('<button\n  type="button"\n  title={hint}\n>')).toEqual([
      "line 3: <button title=…>",
    ]);
    expect(nativeTitles('<Modal open title="Processes">', FORWARDING)).toEqual([]);
    expect(nativeTitles('<EmptyState title="Nothing here" />', FORWARDING)).toEqual([]);
  });
});
