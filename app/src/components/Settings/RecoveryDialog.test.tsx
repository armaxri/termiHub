import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { RecoveryDialog } from "./RecoveryDialog";
import { RecoveryWarning } from "@/types/connection";
import { useAppStore } from "@/store/appStore";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  getConfigDir: vi.fn(() => Promise.resolve("/home/me/.config/termihub")),
  localOpenFolder: vi.fn(() => Promise.resolve()),
  requestRestartConsent: vi.fn(() => Promise.resolve(true)),
  restartApp: vi.fn(() => Promise.resolve()),
}));

const NEWER: RecoveryWarning = {
  fileName: "connections.json",
  message: "Saved by a newer termiHub.",
  details: "schema v3",
  kind: "newerVersion",
};
const CORRUPT: RecoveryWarning = {
  fileName: "settings.json",
  message: "Settings file was corrupt.",
  details: null,
  kind: "repaired",
};
// The rows #9370 found under a lead that contradicted them.
const DEFAULTS: RecoveryWarning = {
  fileName: "settings.json",
  message: "Could not load settings, using defaults.",
  details: "permission denied",
  kind: "reset",
};
const UNAVAILABLE: RecoveryWarning = {
  fileName: "tunnels.json",
  message:
    "Could not initialize tunnel storage. Tunnels are unavailable until the app is restarted.",
  details: "disk error",
  kind: "unavailableUntilRestart",
};
const RESTORE_FAILED: RecoveryWarning = {
  fileName: "backup restore",
  message: "Restoring the backup failed. Your previous data was kept unchanged.",
  details: "swap failed",
  kind: "restoreFailed",
};
const BACKED_UP: RecoveryWarning = {
  fileName: "workspaces.json",
  message:
    "workspaces.json was corrupt and has been reset to defaults. " +
    "The original was backed up as workspaces.json.bak.",
  details: "expected value",
  kind: "reset",
  backupPath: "/home/me/.config/termihub/workspaces.json.bak",
};

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

describe("RecoveryDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("does not render when warnings are empty", () => {
    act(() => {
      root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[]} />);
    });

    expect(query("recovery-dialog")).toBeNull();
  });

  it("renders warning content when open", () => {
    const warnings: RecoveryWarning[] = [
      {
        fileName: "connections.json",
        message: "Removed corrupt connection entry at index 1.",
        details: null,
        kind: "recovered",
      },
    ];

    act(() => {
      root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={warnings} />);
    });

    const dialog = query("recovery-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("connections.json");
    expect(dialog!.textContent).toContain("Removed corrupt connection entry at index 1.");
  });

  it("calls onOpenChange when OK button is clicked", () => {
    const onOpenChange = vi.fn();
    const warnings: RecoveryWarning[] = [
      {
        fileName: "settings.json",
        message: "Settings file was corrupt.",
        details: null,
        kind: "recovered",
      },
    ];

    act(() => {
      root.render(<RecoveryDialog open={true} onOpenChange={onOpenChange} warnings={warnings} />);
    });

    const closeBtn = query("recovery-dialog-close");
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn!.click();
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows technical details when present", () => {
    const warnings: RecoveryWarning[] = [
      {
        fileName: "connections.json",
        message: "File was corrupt.",
        details: "expected value at line 1 column 1",
        kind: "recovered",
      },
    ];

    act(() => {
      root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={warnings} />);
    });

    const dialog = query("recovery-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("Technical details");
    expect(dialog!.textContent).toContain("expected value at line 1 column 1");
  });

  describe("newer-version data (#8571)", () => {
    it("says nothing was changed, with the warning glyph and no repair wording", () => {
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[NEWER]} />);
      });
      const text = query("recovery-dialog")!.textContent!;
      expect(text).toContain("This termiHub is older than your data");
      expect(text).toContain(
        "connections.json was saved by a newer termiHub. Nothing was changed or lost. " +
          "Until you update, its contents are not shown here and nothing is saved over it."
      );
      expect(text).not.toContain("corrupt");
      expect(text).not.toContain("backup");
      expect(query("recovery-dialog-icon-warning")).not.toBeNull();
      expect(query("recovery-dialog-icon-failure")).toBeNull();
    });

    it("Get the latest version runs the update check and opens Settings ▸ Updates (#9373)", () => {
      const checkForUpdates = vi.fn(() => Promise.resolve());
      const openSettingsTab = vi.fn();
      const openOverlayView = vi.fn();
      useAppStore.setState({ checkForUpdates, openSettingsTab, openOverlayView });
      const onOpenChange = vi.fn();
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={onOpenChange} warnings={[NEWER]} />);
      });
      const button = query("recovery-dialog-get-latest")!;
      expect(button.textContent).toBe("Get the latest version");
      act(() => button.click());
      expect(checkForUpdates).toHaveBeenCalledWith(true);
      // Updates has one home, the Settings tab, never a dialog (#9373).
      expect(openSettingsTab).toHaveBeenCalledWith({ category: "updates" });
      expect(openOverlayView).not.toHaveBeenCalled();
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("shows the data folder", async () => {
      const api = await import("@/services/api");
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[NEWER]} />);
      });
      await act(async () => {
        query("recovery-dialog-show-folder")!.click();
      });
      expect(api.localOpenFolder).toHaveBeenCalledWith("/home/me/.config/termihub");
    });

    it("a repair alone keeps the repair wording and offers no update", () => {
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[CORRUPT]} />);
      });
      expect(query("recovery-dialog")!.textContent).toContain("Configuration recovery");
      expect(query("recovery-dialog-icon-failure")).not.toBeNull();
      expect(query("recovery-dialog-get-latest")).toBeNull();
    });

    it("both kinds are listed under their own headings", () => {
      act(() => {
        root.render(
          <RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[NEWER, CORRUPT]} />
        );
      });
      const newer = query("recovery-dialog-newer")!.textContent!;
      const repaired = query("recovery-dialog-recovered")!.textContent!;
      expect(newer).toContain("Saved by a newer termiHub");
      expect(newer).toContain("connections.json");
      expect(newer).not.toContain("corrupt");
      expect(repaired).toContain("Repaired");
      expect(repaired).toContain("settings.json");
      expect(query("recovery-dialog-get-latest")).not.toBeNull();
    });
  });

  describe("the footer fits one row at the minimum window (#9667)", () => {
    function footerButtons(): string[] {
      const foot = document.querySelector(".ui-modal__foot")!;
      return [...foot.querySelectorAll("button")].map((b) => b.dataset.testid ?? "");
    }

    it("both kinds: only Close and the primary, which is last and focused", () => {
      act(() => {
        root.render(
          <RecoveryDialog
            open={true}
            onOpenChange={vi.fn()}
            warnings={[NEWER, BACKED_UP, UNAVAILABLE]}
          />
        );
      });
      expect(footerButtons()).toEqual([
        "recovery-dialog-restart",
        "recovery-dialog-close",
        "recovery-dialog-get-latest",
      ]);
      expect(document.activeElement).toBe(query("recovery-dialog-get-latest"));
    });

    it("Show folder is a row action on the rows that have a folder", async () => {
      const api = await import("@/services/api");
      act(() => {
        root.render(
          <RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[NEWER, BACKED_UP]} />
        );
      });
      expect(footerButtons()).toEqual(["recovery-dialog-close", "recovery-dialog-get-latest"]);
      const newerRow = query("recovery-dialog-newer-list")!;
      const backupRow = query("recovery-dialog-recovered-list")!;
      const newerShow = newerRow.querySelector<HTMLElement>(
        '[data-testid="recovery-dialog-show-folder"]'
      )!;
      const backupShow = backupRow.querySelector<HTMLElement>(
        '[data-testid="recovery-dialog-show-folder"]'
      )!;
      vi.mocked(api.localOpenFolder).mockClear();
      await act(async () => backupShow.click());
      expect(api.localOpenFolder).toHaveBeenLastCalledWith("/home/me/.config/termihub");
      await act(async () => newerShow.click());
      expect(api.getConfigDir).toHaveBeenCalled();
      expect(api.localOpenFolder).toHaveBeenCalledTimes(2);
    });

    it("Restart, when it leads, is rightmost and focused", () => {
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[UNAVAILABLE]} />);
      });
      expect(footerButtons()).toEqual(["recovery-dialog-close", "recovery-dialog-restart"]);
      expect(document.activeElement).toBe(query("recovery-dialog-restart"));
    });

    it("a row without a backup offers no folder action", () => {
      act(() => {
        root.render(
          <RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[BACKED_UP, DEFAULTS]} />
        );
      });
      const rows = query("recovery-dialog-recovered-list")!.querySelectorAll("li");
      expect(rows[0].querySelector('[data-testid="recovery-dialog-show-folder"]')).not.toBeNull();
      expect(rows[1].querySelector('[data-testid="recovery-dialog-show-folder"]')).toBeNull();
      expect(footerButtons()).toEqual(["recovery-dialog-close"]);
      expect(document.activeElement).toBe(query("recovery-dialog-close"));
    });
  });

  describe("row tone and sentence follow the rows (#9803)", () => {
    function rows(warnings: RecoveryWarning[], list = "recovery-dialog-recovered-list") {
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={warnings} />);
      });
      return Array.from(query(list)!.querySelectorAll<HTMLElement>(":scope > .ui-callout"));
    }

    it.each([
      ["reset", DEFAULTS, "danger"],
      ["restoreFailed", RESTORE_FAILED, "danger"],
      ["repaired", CORRUPT, "warning"],
      ["unavailableUntilRestart", UNAVAILABLE, "warning"],
    ] as const)("a %s row is drawn in the %s tone", (_kind, warning, tone) => {
      const [row] = rows([warning]);
      expect(row.getAttribute("data-tone")).toBe(tone);
    });

    it("a recovered row is a warning", () => {
      const [row] = rows([
        { fileName: "a.json", message: "Removed an entry.", details: null, kind: "recovered" },
      ]);
      expect(row.getAttribute("data-tone")).toBe("warning");
    });

    it("a newer-version row stays a warning: nothing was lost", () => {
      const [row] = rows([NEWER], "recovery-dialog-newer-list");
      expect(row.getAttribute("data-tone")).toBe("warning");
    });

    it("mixed rows each take their own tone", () => {
      const tones = rows([CORRUPT, DEFAULTS, UNAVAILABLE]).map((r) => r.getAttribute("data-tone"));
      expect(tones).toEqual(["warning", "danger", "warning"]);
    });

    it("a reset row under the failure heading is drawn as a failure", () => {
      const [row] = rows([NEWER, BACKED_UP]);
      expect(row.getAttribute("data-tone")).toBe("danger");
      const heading = query("recovery-dialog-recovered")!.querySelector("h3")!;
      expect(heading.textContent).toBe("Reset to defaults");
    });

    it("a single-kind reset says what happened once: the lead, the file and its backup", () => {
      const [row] = rows([BACKED_UP]);
      expect(row.textContent).not.toContain(BACKED_UP.message);
      expect(row.textContent).toContain("workspaces.json");
      expect(row.querySelector('[data-testid="recovery-dialog-backup-path"]')).not.toBeNull();
      expect(row.textContent).toContain("Technical details");
    });

    it("mixed rows keep each row's sentence, since the lead is neutral", () => {
      const list = rows([CORRUPT, DEFAULTS]).map((r) => r.textContent);
      expect(list[0]).toContain(CORRUPT.message);
      expect(list[1]).toContain(DEFAULTS.message);
    });
  });

  describe("the lead matches the rows (#9370)", () => {
    function render(warnings: RecoveryWarning[]) {
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={warnings} />);
      });
      return query("recovery-dialog-recovered-lead")!.textContent!;
    }

    it("a settings reset to defaults is not called repaired, and no backup is claimed", () => {
      const lead = render([DEFAULTS]);
      expect(lead).toBe("Some configuration files could not be used and were reset to defaults.");
      const text = query("recovery-dialog")!.textContent!;
      expect(text).not.toContain("repaired");
      expect(text).not.toContain("backup");
      expect(query("recovery-dialog-show-folder")).toBeNull();
      expect(query("recovery-dialog-restart")).toBeNull();
    });

    it("an unavailable store says so and offers Restart through the restart guard", async () => {
      const api = await import("@/services/api");
      const lead = render([UNAVAILABLE]);
      expect(lead).toBe(
        "Some features could not start and stay unavailable until termiHub restarts."
      );
      expect(query("recovery-dialog")!.textContent).not.toContain("repaired");
      const restart = query("recovery-dialog-restart")!;
      expect(restart.textContent).toBe("Restart termiHub");
      await act(async () => restart.click());
      expect(api.requestRestartConsent).toHaveBeenCalledWith("restartToRecover");
      expect(api.restartApp).toHaveBeenCalledTimes(1);
    });

    it("a cancelled restart does not restart", async () => {
      const api = await import("@/services/api");
      vi.mocked(api.requestRestartConsent).mockResolvedValueOnce(false);
      vi.mocked(api.restartApp).mockClear();
      render([UNAVAILABLE]);
      await act(async () => query("recovery-dialog-restart")!.click());
      expect(api.restartApp).not.toHaveBeenCalled();
    });

    it("a failed relaunch is said in the dialog", async () => {
      const api = await import("@/services/api");
      vi.mocked(api.restartApp).mockRejectedValueOnce(new Error("spawn failed"));
      render([UNAVAILABLE]);
      await act(async () => query("recovery-dialog-restart")!.click());
      expect(query("recovery-dialog-action-error")!.textContent).toContain(
        "Couldn't restart termiHub: spawn failed"
      );
    });

    it("a failed backup restore reads as one, with a readable label", () => {
      const lead = render([RESTORE_FAILED]);
      expect(lead).toBe("Restoring a backup did not complete.");
      const list = query("recovery-dialog-recovered-list")!.textContent!;
      expect(list).toContain("Backup restore");
      expect(list).not.toContain("backup restore");
      expect(query("recovery-dialog")!.textContent).not.toContain("corrupt");
    });

    it("mixed outcomes get a neutral lead and each row says its own", () => {
      const lead = render([CORRUPT, DEFAULTS, UNAVAILABLE]);
      expect(lead).toBe("Some files needed attention while termiHub started.");
      expect(query("recovery-dialog-restart")).not.toBeNull();
    });

    it("a backup shows where it is and Show folder opens its folder", async () => {
      const api = await import("@/services/api");
      const lead = render([BACKED_UP]);
      expect(lead).toContain("The original was backed up first; the file below shows where.");
      expect(query("recovery-dialog-backup-path")!.textContent).toBe(
        "Backup: /home/me/.config/termihub/workspaces.json.bak"
      );
      await act(async () => query("recovery-dialog-show-folder")!.click());
      expect(api.localOpenFolder).toHaveBeenCalledWith("/home/me/.config/termihub");
    });

    it("the newer-version summary is not repeated in the row under it", () => {
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[NEWER]} />);
      });
      const list = query("recovery-dialog-newer-list")!.textContent!;
      expect(list).toContain("connections.json");
      expect(list).not.toContain(NEWER.message);
    });

    it("both sections: the attention heading follows its rows", () => {
      act(() => {
        root.render(
          <RecoveryDialog open={true} onOpenChange={vi.fn()} warnings={[NEWER, UNAVAILABLE]} />
        );
      });
      const section = query("recovery-dialog-recovered")!.textContent!;
      expect(section).toContain("Unavailable until restart");
      expect(section).not.toContain("Repaired");
      // The update stays the primary way forward; Restart is offered beside it.
      expect(query("recovery-dialog-get-latest")).not.toBeNull();
      expect(query("recovery-dialog-restart")).not.toBeNull();
    });
  });
});
