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
  kind: "recovered",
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

    it("Get the latest version runs the update check and shows the Updates view", () => {
      const checkForUpdates = vi.fn(() => Promise.resolve());
      const openOverlayView = vi.fn();
      useAppStore.setState({ checkForUpdates, openOverlayView });
      const onOpenChange = vi.fn();
      act(() => {
        root.render(<RecoveryDialog open={true} onOpenChange={onOpenChange} warnings={[NEWER]} />);
      });
      const button = query("recovery-dialog-get-latest")!;
      expect(button.textContent).toBe("Get the latest version");
      act(() => button.click());
      expect(checkForUpdates).toHaveBeenCalledWith(true);
      expect(openOverlayView).toHaveBeenCalledWith("updates");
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
});
