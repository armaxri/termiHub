/**
 * The shared shell menu rows (#8845): after the shells, a separator and a
 * "Choose default shell…" row that opens Settings ▸ General ▸ Default shell
 * with its control focused (#9035). The tab bar's "+ ▾", the sidebar's
 * New ▾ ▸ New terminal and the empty window's New terminal all show it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToolbarMenuEntry } from "@/components/ui";
import { DEFAULT_SHELL_ANCHOR } from "@/components/Settings/settingsAnchors";
import type { LocalShellChoices } from "@/utils/localShellChoices";
import { CHOOSE_DEFAULT_SHELL_LABEL, shellChoiceMenuEntries } from "./shellChoiceMenu";

const openSettingsTab = vi.fn();
vi.mock("@/store/appStore", () => ({
  useAppStore: { getState: () => ({ openSettingsTab }) },
}));

const SHELLS: LocalShellChoices = {
  choices: [{ key: "zsh", shell: { shell: "zsh" }, name: "Zsh", isDefault: true, wsl: false }],
  detection: "done",
  wslUnreadable: null,
};

type Item = Extract<ToolbarMenuEntry, { onSelect: () => void }>;

describe("shellChoiceMenuEntries' route to the default shell (#9035)", () => {
  beforeEach(() => openSettingsTab.mockClear());

  it.each([
    ["with shells", SHELLS],
    ["with none found", { ...SHELLS, choices: [] }],
  ])("ends with a separator and Choose default shell… %s", (_, list) => {
    const entries = shellChoiceMenuEntries(list, vi.fn(), "p");
    const [separator, last] = entries.slice(-2);
    expect(separator.type).toBe("separator");
    expect(last).toMatchObject({
      id: "choose-default-shell",
      label: CHOOSE_DEFAULT_SHELL_LABEL,
      testId: "p-choose-default",
    });
  });

  it("opens Settings ▸ General ▸ Default shell once the menu has closed", () => {
    const entries = shellChoiceMenuEntries(SHELLS, vi.fn(), "p");
    const last = entries[entries.length - 1] as Item;
    // Run after the menu closes, so its focus return leaves the field focused.
    expect(last.afterClose).toBe(true);
    last.onSelect();
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "general",
      section: DEFAULT_SHELL_ANCHOR,
    });
  });
});
