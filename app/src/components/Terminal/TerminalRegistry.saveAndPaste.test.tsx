/**
 * Automated replacements for legacy manual items (#3681):
 *
 * - MT-TAB-08 — "Save to file" opens the save dialog named after the tab and
 *   the time (#10114).
 * - MT-TAB-10 — cancelling the save dialog writes nothing and says nothing.
 * - #10114 — a save confirms with the shared saved-file toast, a failed write
 *   says why with Retry, and an empty terminal says there is nothing to save.
 * - MT-KB-05  — a single-target paste above 5000 characters asks first; at the
 *   threshold it pastes straight away.
 *
 * The end-to-end save (dialog result → file on disk) is covered by
 * `tests/system/tests/test_native_dialogs.py` with a stubbed dialog (#4122);
 * these tests lock the app-side decisions around it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { TerminalPortalProvider, useTerminalRegistry } from "./TerminalRegistry";
import { sendInput } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { seedLayoutState } from "@/test/layoutState";
import { toast } from "@/components/ui/Toast";
import { installClock } from "@/utils/clock";
import { flushAsync } from "@/test/flushAsync";
import { toastSavedFile } from "./sessionLoggingActions";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({})),
}));

vi.mock("@/services/api", () => ({
  sendInput: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./sessionLoggingActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sessionLoggingActions")>()),
  toastSavedFile: vi.fn(),
}));

const mockReadClipboard = vi.fn().mockResolvedValue("");

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: (...args: unknown[]) => mockReadClipboard(...args),
  writeText: vi.fn().mockResolvedValue(undefined),
}));

setupSettingsRegion();

function mockXterm(text = "saved output"): XTerm {
  return {
    cols: 80,
    rows: 24,
    modes: { bracketedPasteMode: false },
    buffer: {
      active: {
        length: 1,
        getLine: vi.fn(() => ({
          isWrapped: false,
          translateToString: () => text,
        })),
      },
    },
  } as unknown as XTerm;
}

function mockFit(): FitAddon {
  return {
    fit: vi.fn(),
    proposeDimensions: vi.fn(() => ({ cols: 80, rows: 24 })),
  } as unknown as FitAddon;
}

let container: HTMLDivElement;
let root: Root;
let registry: ReturnType<typeof useTerminalRegistry>;
let restoreClock: () => void;

function Consumer() {
  registry = useTerminalRegistry();
  return null;
}

beforeEach(() => {
  vi.mocked(save).mockReset();
  vi.mocked(writeTextFile).mockReset();
  vi.mocked(sendInput).mockClear();
  mockReadClipboard.mockReset();
  vi.mocked(toastSavedFile).mockReset();
  vi.spyOn(toast, "failure");
  vi.spyOn(toast, "info");
  restoreClock = installClock({ now: () => new Date(2026, 11, 5, 9, 4, 7).getTime() });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Consumer />
      </TerminalPortalProvider>
    );
  });
  act(() => {
    registry.register("tab-save", document.createElement("div"), mockXterm(), mockFit());
    registry.registerSession("tab-save", "session-save");
  });
});

afterEach(() => {
  act(() => {
    useAppStore.getState().closeLargePasteDialog();
  });
  act(() => root.unmount());
  container.remove();
  restoreClock();
  vi.restoreAllMocks();
});

type FailureSpec = { title: string; reason: unknown; retry?: () => void };

function failureSpec(call = 0): FailureSpec {
  return vi.mocked(toast.failure).mock.calls[call][0] as FailureSpec;
}

describe("Save to file (MT-TAB-08/10, #10114)", () => {
  it("proposes <tab>-<yyyyMMdd-HHmmss>.txt as the file name (MT-TAB-08)", async () => {
    seedLayoutState({
      rootPanel: {
        type: "leaf",
        id: "leaf",
        activeTabId: "tab-save",
        tabs: [
          {
            id: "tab-save",
            sessionId: "session-save",
            title: "web: prod",
            connectionType: "local",
            contentType: "terminal",
            config: { type: "local", config: {} },
            panelId: "leaf",
            isActive: true,
          },
        ],
      },
      activePanelId: "leaf",
    });
    vi.mocked(save).mockResolvedValue(null);
    await act(async () => {
      await registry.saveTerminalToFile("tab-save");
    });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "web-prod-20261205-090407.txt" })
    );
  });

  it("falls back to terminal-<stamp>.txt when the tab has no title", async () => {
    seedLayoutState({
      rootPanel: { type: "leaf", id: "leaf", activeTabId: null, tabs: [] },
      activePanelId: "leaf",
    });
    vi.mocked(save).mockResolvedValue(null);
    await act(async () => {
      await registry.saveTerminalToFile("tab-save");
    });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "terminal-20261205-090407.txt" })
    );
  });

  it("writes nothing and says nothing when the dialog is cancelled (MT-TAB-10)", async () => {
    vi.mocked(save).mockResolvedValue(null);
    await act(async () => {
      await registry.saveTerminalToFile("tab-save");
    });
    expect(writeTextFile).not.toHaveBeenCalled();
    expect(toastSavedFile).not.toHaveBeenCalled();
    expect(toast.failure).not.toHaveBeenCalled();
  });

  it("confirms a save with the shared saved-file toast, never a dialog", async () => {
    vi.mocked(save).mockResolvedValue("/tmp/out.txt");
    vi.mocked(writeTextFile).mockResolvedValue(undefined);
    await act(async () => {
      await registry.saveTerminalToFile("tab-save");
    });
    expect(writeTextFile).toHaveBeenCalledWith("/tmp/out.txt", expect.stringContaining("saved"));
    expect(toastSavedFile).toHaveBeenCalledWith({
      title: "Saved the terminal output “out.txt”",
      path: "/tmp/out.txt",
      testId: "terminal-output-saved",
    });
    expect(document.querySelector('[data-testid="open-saved-file-dialog"]')).toBeNull();
  });

  it("says why a write failed, and Retry reopens the dialog on the same file", async () => {
    vi.mocked(save).mockResolvedValue("/tmp/full/out.txt");
    vi.mocked(writeTextFile).mockRejectedValueOnce(new Error("No space left on device"));
    await act(async () => {
      await registry.saveTerminalToFile("tab-save");
    });
    expect(toastSavedFile).not.toHaveBeenCalled();
    expect(toast.failure).toHaveBeenCalledTimes(1);
    const spec = failureSpec();
    expect(spec.title).toBe("Couldn't save the terminal output");
    expect(String(spec.reason)).toContain("No space left on device");
    expect(spec.retry).toBeTypeOf("function");

    vi.mocked(writeTextFile).mockResolvedValue(undefined);
    await act(async () => {
      spec.retry!();
      await flushAsync();
    });
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultPath: "/tmp/full/out.txt" })
    );
    expect(writeTextFile).toHaveBeenLastCalledWith(
      "/tmp/full/out.txt",
      expect.stringContaining("saved output")
    );
    expect(toastSavedFile).toHaveBeenCalledTimes(1);
  });

  it("never rejects, even when the save dialog itself fails", async () => {
    vi.mocked(save).mockRejectedValue(new Error("dialog broke"));
    await act(async () => {
      await expect(registry.saveTerminalToFile("tab-save")).resolves.toBeUndefined();
    });
    expect(failureSpec().title).toBe("Couldn't save the terminal output");
  });

  it("says there is nothing to save yet for an empty terminal, with no dialog", async () => {
    act(() => {
      registry.register("tab-empty", document.createElement("div"), mockXterm("   "), mockFit());
    });
    await act(async () => {
      await registry.saveTerminalToFile("tab-empty");
    });
    expect(save).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Nothing to save yet");
  });
});

describe("large paste confirmation (MT-KB-05)", () => {
  it("asks before pasting more than 5000 characters and sends only on confirm", async () => {
    const text = "x".repeat(5001);
    mockReadClipboard.mockResolvedValue(text);
    await act(async () => {
      await registry.pasteToTerminal("tab-save");
    });
    const dialog = useAppStore.getState().largePasteDialog;
    expect(dialog.open).toBe(true);
    expect(sendInput).not.toHaveBeenCalled();

    await act(async () => {
      await dialog.onConfirm?.();
    });
    expect(sendInput).toHaveBeenCalledWith("session-save", text);
  });

  it("pastes exactly 5000 characters without asking", async () => {
    const text = "y".repeat(5000);
    mockReadClipboard.mockResolvedValue(text);
    await act(async () => {
      await registry.pasteToTerminal("tab-save");
    });
    expect(useAppStore.getState().largePasteDialog.open).toBe(false);
    expect(sendInput).toHaveBeenCalledWith("session-save", text);
  });
});
