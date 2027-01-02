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
import {
  NO_SHELLS_LABEL,
  SHELLS_FAILED_LABEL,
  SHELLS_PENDING_LABEL,
  WSL_UNREADABLE_LABEL,
} from "@/utils/localShellChoices";
import { CHOOSE_DEFAULT_SHELL_LABEL, shellChoiceMenuEntries } from "./shellChoiceMenu";

const openSettingsTab = vi.fn();
vi.mock("@/store/appStore", () => ({
  useAppStore: { getState: () => ({ openSettingsTab }) },
}));

const SHELLS: LocalShellChoices = {
  choices: [{ key: "zsh", shell: { shell: "zsh" }, name: "Zsh", isDefault: true, wsl: false }],
  detection: "done",
  detectionError: null,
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

describe("shellChoiceMenuEntries' disabled rows say why (#8979, #10269)", () => {
  const EMPTY: LocalShellChoices = { ...SHELLS, choices: [] };
  const row = (list: LocalShellChoices, id: string) =>
    shellChoiceMenuEntries(list, vi.fn(), "p").find((e) => e.id === id) as Item | undefined;

  it("says it is still looking while the first detection is in flight", () => {
    expect(row({ ...EMPTY, detection: "pending" }, "no-shells")).toMatchObject({
      label: SHELLS_PENDING_LABEL,
      disabled: true,
      testId: "p-empty",
    });
    expect(row({ ...EMPTY, detection: "pending" }, "no-shells")?.disabledReason).toBeFalsy();
  });

  it("says no other shells were found after a detection that found none", () => {
    const empty = row(EMPTY, "no-shells");
    expect(empty).toMatchObject({ label: NO_SHELLS_LABEL, disabled: true, testId: "p-empty" });
    expect(empty?.disabledReason).toBeFalsy();
  });

  it("says the look failed, with the error and how to retry, not that none were found", () => {
    const failed = row(
      { ...EMPTY, detection: "failed", detectionError: "backend gone" },
      "shells-failed"
    );
    expect(failed).toMatchObject({
      label: SHELLS_FAILED_LABEL,
      disabled: true,
      disabledReason: "backend gone. Open the menu again to retry.",
      testId: "p-failed",
    });
    expect(row({ ...EMPTY, detection: "failed" }, "no-shells")).toBeUndefined();
  });

  it("gives the unreadable WSL list's row its known reason", () => {
    expect(row({ ...SHELLS, wslUnreadable: "WSL isn't enabled." }, "wsl-unreadable")).toMatchObject(
      {
        label: WSL_UNREADABLE_LABEL,
        disabled: true,
        disabledReason:
          "termiHub couldn't list your WSL distributions: WSL isn't enabled. " +
          "Check that WSL works (run wsl --status), then open the menu again.",
        testId: "p-wsl-unreadable",
      }
    );
  });
});
