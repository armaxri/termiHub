/**
 * "New terminal: <shell>" palette entries (#8845): one per local shell
 * choice, found by the shell's name, kind or WSL distribution.
 */
import { describe, expect, it, vi } from "vitest";
import { buildLocalShellChoices } from "@/utils/localShellChoices";
import { searchSections } from "./paletteRanking";
import { shellChoiceEntries } from "./paletteShellEntries";

const LIST = buildLocalShellChoices({
  shells: ["powershell", "pwsh", "fish"],
  wsl: { state: "listed", distros: ["Ubuntu"] },
  settings: {},
  platformDefault: "powershell",
});

const labelsFor = (query: string, open = vi.fn()) =>
  searchSections(shellChoiceEntries(LIST, open), query)
    .flatMap((s) => s.entries)
    .map((e) => e.label);

describe("shellChoiceEntries (#8845)", () => {
  it("adds one entry per shell, the default marked", () => {
    expect(shellChoiceEntries(LIST, vi.fn()).map((e) => e.label)).toEqual([
      "New terminal: PowerShell (default)",
      "New terminal: PowerShell 7",
      "New terminal: Fish",
      "New terminal: WSL: Ubuntu",
    ]);
  });

  it("finds a shell by its name, its kind or its distribution", () => {
    expect(labelsFor("fish")).toContain("New terminal: Fish");
    expect(labelsFor("pwsh")).toContain("New terminal: PowerShell 7");
    expect(labelsFor("ubuntu")).toContain("New terminal: WSL: Ubuntu");
  });

  it("opens the entry's shell", () => {
    const open = vi.fn();
    const entry = shellChoiceEntries(LIST, open)[3];
    if (entry.kind === "command") entry.run();
    expect(open).toHaveBeenCalledWith(LIST.choices[3]);
  });
});
