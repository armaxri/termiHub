/**
 * The multi-line paste confirmation (#6748): a paste holding a line break into
 * a terminal whose program has bracketed paste off runs each line as it
 * arrives, so pasteToTerminal asks first, unless the user opted out.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { TerminalPortalProvider, useTerminalRegistry } from "./TerminalRegistry";
import { sendInput } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({})),
}));

vi.mock("@/services/api", () => ({
  sendInput: vi.fn().mockResolvedValue(undefined),
}));

const mockReadClipboard = vi.fn().mockResolvedValue("");

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: (...args: unknown[]) => mockReadClipboard(...args),
  writeText: vi.fn().mockResolvedValue(undefined),
}));

setupSettingsRegion();

const bracketed = { bracketedPasteMode: false };

function mockXterm(): XTerm {
  return {
    cols: 80,
    rows: 24,
    modes: bracketed,
    buffer: {
      active: {
        length: 1,
        getLine: vi.fn(() => ({
          isWrapped: false,
          translateToString: () => "saved output",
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

beforeEach(() => {
  bracketed.bracketedPasteMode = false;
  vi.mocked(sendInput).mockClear();
  mockReadClipboard.mockReset();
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
    registry.register("tab-ml", document.createElement("div"), mockXterm(), mockFit());
    registry.registerSession("tab-ml", "session-ml");
  });
});

afterEach(() => {
  act(() => {
    useAppStore.getState().closeLargePasteDialog();
  });
  act(() => root.unmount());
  container.remove();
});

async function paste(text: string) {
  mockReadClipboard.mockResolvedValue(text);
  await act(async () => {
    await registry.pasteToTerminal("tab-ml");
  });
}

describe("multi-line paste confirmation (#6748)", () => {
  it("asks before a multi-line paste when bracketed paste is off", async () => {
    await paste("show run\nreload\n");
    const dialog = useAppStore.getState().largePasteDialog;
    expect(dialog.open).toBe(true);
    expect(dialog.details).toEqual(
      expect.objectContaining({ kind: "multi-line", text: "show run\nreload\n" })
    );
    expect(sendInput).not.toHaveBeenCalled();

    await act(async () => {
      await dialog.onConfirm?.();
    });
    expect(sendInput).toHaveBeenCalledWith("session-ml", "show run\nreload\n");
  });

  it("pastes as one line with the line breaks replaced by spaces", async () => {
    await paste("echo a\necho b\n");
    await act(async () => {
      await useAppStore.getState().largePasteDialog.onConfirmOneLine?.();
    });
    expect(sendInput).toHaveBeenCalledWith("session-ml", "echo a echo b");
  });

  it("sends nothing when declined", async () => {
    await paste("a\nb");
    act(() => useAppStore.getState().largePasteDialog.onCancel?.());
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("does not ask when bracketed paste is on", async () => {
    bracketed.bracketedPasteMode = true;
    await paste("a\nb\n");
    expect(useAppStore.getState().largePasteDialog.open).toBe(false);
    expect(sendInput).toHaveBeenCalledWith("session-ml", "\x1b[200~a\nb\n\x1b[201~");
  });

  it("does not ask for a single line", async () => {
    await paste("uptime");
    expect(useAppStore.getState().largePasteDialog.open).toBe(false);
    expect(sendInput).toHaveBeenCalledWith("session-ml", "uptime");
  });

  it("respects the opt-out setting", async () => {
    seedSettings({ warnMultiLinePaste: false });
    try {
      await paste("a\nb\n");
      expect(useAppStore.getState().largePasteDialog.open).toBe(false);
      expect(sendInput).toHaveBeenCalledWith("session-ml", "a\nb\n");
    } finally {
      seedSettings({ warnMultiLinePaste: undefined });
    }
  });

  it("still asks for a large paste with the opt-out set", async () => {
    seedSettings({ warnMultiLinePaste: false });
    try {
      await paste("x".repeat(5001));
      expect(useAppStore.getState().largePasteDialog.details?.kind).toBe("large");
    } finally {
      seedSettings({ warnMultiLinePaste: undefined });
    }
  });
});

describe("pasting a given text, as middle-click does (#6755)", () => {
  it("pastes the given text instead of the clipboard", async () => {
    bracketed.bracketedPasteMode = true;
    mockReadClipboard.mockResolvedValue("clipboard");
    await act(async () => {
      await registry.pasteToTerminal("tab-ml", "primary");
    });
    expect(mockReadClipboard).not.toHaveBeenCalled();
    expect(sendInput).toHaveBeenCalledWith("session-ml", "\x1b[200~primary\x1b[201~");
  });

  it("still asks before a multi-line given text", async () => {
    await act(async () => {
      await registry.pasteToTerminal("tab-ml", "rm a\nrm b\n");
    });
    const dialog = useAppStore.getState().largePasteDialog;
    expect(dialog.open).toBe(true);
    expect(dialog.details).toEqual(
      expect.objectContaining({ kind: "multi-line", text: "rm a\nrm b\n" })
    );
    expect(sendInput).not.toHaveBeenCalled();
  });
});
