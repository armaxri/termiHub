import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// #10159: the "Reopen closed tab" command follows the empty panel's rule. Its
// palette row names the tab that comes back, and it is unavailable, with the
// reason, while the newest close is a tab that cannot come back. Its key keeps
// saying so and then takes the one before.

vi.mock("@/services/api", () => ({
  sessionForegroundProgram: vi.fn(() => Promise.resolve(null)),
  closeTerminal: vi.fn(() => Promise.resolve()),
  detachPersistentTab: vi.fn(() => Promise.resolve()),
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
}));

import { toast } from "@/components/ui";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { buildCommands, runBoundCommand } from "@/services/commands";
import { commandEntries } from "@/components/CommandPalette/paletteCommandEntries";
import {
  peekClosedTab,
  recordClosedTab,
  recordTabClose,
  resetClosedTabs,
} from "@/utils/closedTabStack";
import "@/utils/reopenTab";

const command = () => CONTEXT_COMMANDS["reopen-closed-tab"];
const paletteCommand = () => buildCommands().find((c) => c.id === "reopen-closed-tab")!;

function closeBuild() {
  recordClosedTab({
    title: "build",
    connectionType: "local",
    config: { type: "local", config: {} },
  });
}

function closeUnreopenable(title: string) {
  recordTabClose({
    title,
    connectionType: "local",
    config: { type: "local", config: {} },
    contentType: "editor",
    editorMeta: { filePath: "", isRemote: false, scratch: true },
  } as Parameters<typeof recordTabClose>[0]);
}

let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetClosedTabs();
  info = vi.spyOn(toast, "info").mockImplementation(() => "");
});

afterEach(() => {
  info.mockRestore();
});

describe("Reopen closed tab command (#10159)", () => {
  it("is unavailable with no closed tab, and its key says so", () => {
    expect(command().isAvailable()).toBe(false);
    expect(command().unavailableReason).toBe("No closed tab to reopen");
    expect(runBoundCommand("reopen-closed-tab")).toBe(true);
    expect(info).toHaveBeenCalledWith(
      "Reopen closed tab: no closed tab to reopen",
      expect.anything()
    );
  });

  it("names the tab that comes back on its palette row", () => {
    closeBuild();
    const cmd = paletteCommand();
    expect(cmd.available).toBe(true);
    expect(cmd.label).toBe("Reopen closed tab");
    expect(cmd.description).toBe("Reopen “build”");
    const entry = commandEntries({
      stateLabels: {},
      canBrowseFiles: false,
      canToggleFavorite: false,
      canMoveTab: false,
      canMoveAllTabs: false,
      bulkSelection: [],
      openBulkEdit: () => {},
    }).find((e) => e.key === "command:reopen-closed-tab");
    expect(entry).toMatchObject({ label: "Reopen closed tab", description: "Reopen “build”" });
  });

  it("is unavailable with the reason while the newest close cannot come back", () => {
    closeBuild();
    closeUnreopenable("Output");
    expect(command().isAvailable()).toBe(false);
    expect(command().unavailableReason).toBe(
      "“Output” can't be reopened: it had no file to open again"
    );
    const cmd = paletteCommand();
    expect(cmd.available).toBe(false);
    expect(cmd.unavailableReason).toBe("“Output” can't be reopened: it had no file to open again");
  });

  it("keeps its key's answer: says so, then the next press takes the one before", () => {
    closeBuild();
    closeUnreopenable("Output");
    runBoundCommand("reopen-closed-tab");
    expect(info).toHaveBeenCalledWith(
      "“Output” can't be reopened: it had no file to open again",
      expect.anything()
    );
    expect(peekClosedTab()).toMatchObject({ title: "build" });
    expect(command().isAvailable()).toBe(true);
  });
});
