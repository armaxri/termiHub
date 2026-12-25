import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { TerminalPortalProvider, useTerminalRegistry } from "./TerminalRegistry";
import { sendInput } from "@/services/api";
import { toast } from "@/components/ui/Toast";

/**
 * Copy and paste never fail or do nothing silently (#8833): every selection
 * copy reports a failed write like copy on select does, Copy all confirms, and
 * a paste says why nothing was pasted.
 */

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({})),
}));

vi.mock("@/services/api", () => ({
  sendInput: vi.fn().mockResolvedValue(undefined),
}));

const mockReadClipboard = vi.fn();
const mockWriteClipboard = vi.fn();

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: (...args: unknown[]) => mockReadClipboard(...args),
  writeText: (...args: unknown[]) => mockWriteClipboard(...args),
}));

/** An xterm double holding `lines` in its buffer and an optional selection. */
function mockXterm(lines: string[], selection?: string): XTerm {
  return {
    hasSelection: vi.fn(() => selection !== undefined),
    getSelection: vi.fn(() => selection ?? ""),
    clearSelection: vi.fn(),
    cols: 80,
    rows: 24,
    modes: { bracketedPasteMode: false },
    buffer: {
      active: {
        length: lines.length,
        viewportY: 0,
        baseY: 0,
        getLine: vi.fn((i: number) => ({
          isWrapped: false,
          translateToString: () => lines[i],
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

function Consumer() {
  registry = useTerminalRegistry();
  return null;
}

function registerTerminal(tabId: string, xterm: XTerm): void {
  act(() => {
    registry.register(tabId, document.createElement("div"), xterm, mockFit());
  });
}

beforeEach(() => {
  mockReadClipboard.mockReset();
  mockWriteClipboard.mockReset().mockResolvedValue(undefined);
  vi.mocked(sendInput).mockClear();
  vi.spyOn(toast, "failure").mockReturnValue("t");
  vi.spyOn(toast, "info").mockReturnValue("t");
  vi.spyOn(toast, "success").mockReturnValue("t");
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
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("copySelectionToClipboard (Cmd/Ctrl+C, menu Copy, palette)", () => {
  it("reports a failed clipboard write the way copy on select does", async () => {
    mockWriteClipboard.mockRejectedValue(new Error("clipboard busy"));
    registerTerminal("tab-1", mockXterm(["x"], "picked"));

    await act(async () => {
      await expect(registry.copySelectionToClipboard("tab-1")).resolves.toBeUndefined();
    });

    expect(toast.failure).toHaveBeenCalledWith({
      title: "Couldn't copy selection",
      reason: expect.any(Error),
    });
  });

  it("stays silent on success and keeps the selection", async () => {
    const xterm = mockXterm(["x"], "picked");
    registerTerminal("tab-1", xterm);

    await act(async () => {
      await registry.copySelectionToClipboard("tab-1");
    });

    expect(mockWriteClipboard).toHaveBeenCalledWith("picked");
    expect(toast.failure).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(xterm.clearSelection).not.toHaveBeenCalled();
  });
});

describe("copyTerminalToClipboard (Copy all)", () => {
  it("confirms the copy with the number of lines", async () => {
    registerTerminal("tab-1", mockXterm(["one", "two", "three"]));

    await act(async () => {
      await registry.copyTerminalToClipboard("tab-1");
    });

    expect(mockWriteClipboard).toHaveBeenCalledWith("one\ntwo\nthree\n");
    expect(toast.success).toHaveBeenCalledWith("Copied 3 lines");
  });

  it("says one line in the singular", async () => {
    registerTerminal("tab-1", mockXterm(["only"]));

    await act(async () => {
      await registry.copyTerminalToClipboard("tab-1");
    });

    expect(toast.success).toHaveBeenCalledWith("Copied 1 line");
  });

  it("reports a failed clipboard write", async () => {
    mockWriteClipboard.mockRejectedValue(new Error("clipboard busy"));
    registerTerminal("tab-1", mockXterm(["one"]));

    await act(async () => {
      await expect(registry.copyTerminalToClipboard("tab-1")).resolves.toBeUndefined();
    });

    expect(toast.failure).toHaveBeenCalledWith({
      title: "Couldn't copy the terminal output",
      reason: expect.any(Error),
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says there is nothing to copy for an empty terminal", async () => {
    registerTerminal("tab-1", mockXterm(["", "  "]));

    await act(async () => {
      await registry.copyTerminalToClipboard("tab-1");
    });

    expect(mockWriteClipboard).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Nothing to copy");
  });
});

describe("pasteToTerminal (Cmd/Ctrl+V, menu Paste, quick action)", () => {
  beforeEach(() => {
    act(() => registry.registerSession("tab-1", "session-1"));
  });

  it("reports a clipboard that can't be read, without rejecting", async () => {
    mockReadClipboard.mockRejectedValue(new Error("access denied"));

    await act(async () => {
      await expect(registry.pasteToTerminal("tab-1")).resolves.toBeUndefined();
    });

    expect(toast.failure).toHaveBeenCalledWith({
      title: "Couldn't read the clipboard",
      reason: expect.any(Error),
    });
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("says the clipboard holds no text when it holds an image or files", async () => {
    // The Tauri clipboard plugin rejects with arboard's ContentNotAvailable.
    mockReadClipboard.mockRejectedValue(
      "The clipboard contents were not available in the requested format or the clipboard is empty."
    );

    await act(async () => {
      await registry.pasteToTerminal("tab-1");
    });

    expect(toast.info).toHaveBeenCalledWith("The clipboard holds no text to paste");
    expect(toast.failure).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("says the clipboard holds no text when it is empty", async () => {
    mockReadClipboard.mockResolvedValue("");

    await act(async () => {
      await registry.pasteToTerminal("tab-1");
    });

    expect(toast.info).toHaveBeenCalledWith("The clipboard holds no text to paste");
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("tells once per press: a bounced second trigger stays quiet", async () => {
    mockReadClipboard.mockResolvedValue("");

    await act(async () => {
      await registry.pasteToTerminal("tab-1");
      await registry.pasteToTerminal("tab-1");
    });

    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it("stays silent for an empty primary selection (middle-click)", async () => {
    await act(async () => {
      await registry.pasteToTerminal("tab-1", "");
    });

    expect(mockReadClipboard).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("pastes text silently", async () => {
    mockReadClipboard.mockResolvedValue("ls");

    await act(async () => {
      await registry.pasteToTerminal("tab-1");
    });

    expect(sendInput).toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.failure).not.toHaveBeenCalled();
  });
});
