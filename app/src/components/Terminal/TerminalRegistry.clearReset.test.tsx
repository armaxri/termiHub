import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal as XTerm } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { TerminalPortalProvider, useTerminalRegistry } from "./TerminalRegistry";
import { resizeTerminal } from "@/services/api";
import { toast } from "@/components/ui/Toast";

/**
 * Clear keeps the prompt line and leaves a full-screen program's screen alone;
 * Reset un-garbles the emulator, keeping the scrollback (#8832). Driven
 * against the real `@xterm/xterm`, so the buffer and mode state are xterm's own.
 */

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({})),
}));

vi.mock("@/services/api", () => ({
  sendInput: vi.fn().mockResolvedValue(undefined),
  resizeTerminal: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn(),
  writeText: vi.fn(),
}));

const COLS = 40;
const ROWS = 6;
const PROMPT = "user@host:~$ ";

let container: HTMLDivElement;
let root: Root;
let registry: ReturnType<typeof useTerminalRegistry>;
let term: XTerm;
let host: HTMLDivElement;

function Consumer() {
  registry = useTerminalRegistry();
  return null;
}

function mockFit(): FitAddon {
  return {
    fit: vi.fn(),
    proposeDimensions: vi.fn(() => ({ cols: COLS, rows: ROWS })),
  } as unknown as FitAddon;
}

function write(data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, () => resolve()));
}

/** Let queued xterm writes (and their callbacks) run. */
async function settle(): Promise<void> {
  await act(async () => {
    await write("");
    await write("");
  });
}

/** A buffer row (0 = oldest scrollback line), trailing blanks trimmed. */
function rowText(row: number): string {
  return term.buffer.active.getLine(row)?.translateToString(true) ?? "";
}

/** A shell session that scrolled: 20 output lines, then a half-typed prompt. */
async function fillWithOutputAndPrompt(): Promise<void> {
  for (let i = 0; i < 20; i++) await write(`output line ${i}\r\n`);
  await write(`${PROMPT}ls -l`);
}

beforeEach(() => {
  vi.mocked(resizeTerminal).mockClear();
  vi.spyOn(toast, "info").mockReturnValue("t");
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
  term = new XTerm({ cols: COLS, rows: ROWS, scrollback: 100, allowProposedApi: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  term.open(host);
  act(() => {
    registry.register("tab-1", document.createElement("div"), term, mockFit());
    registry.registerSession("tab-1", "session-1");
  });
});

afterEach(() => {
  // Unregistered first: a deferred scroll then skips the disposed terminal.
  act(() => registry.unregister("tab-1"));
  act(() => root.unmount());
  term.dispose();
  host.remove();
  container.remove();
  vi.restoreAllMocks();
});

describe("Clear terminal (#8832)", () => {
  it("keeps the prompt line, with what was typed, at the top", async () => {
    await fillWithOutputAndPrompt();

    act(() => registry.clearTerminal("tab-1"));
    await settle();

    expect(rowText(0)).toBe(`${PROMPT}ls -l`);
    expect(term.buffer.active.cursorY).toBe(0);
    expect(term.buffer.active.cursorX).toBe(`${PROMPT}ls -l`.length);
  });

  it("drops the scrollback and the output above the prompt", async () => {
    await fillWithOutputAndPrompt();
    expect(term.buffer.active.baseY).toBeGreaterThan(0);

    act(() => registry.clearTerminal("tab-1"));
    await settle();

    expect(term.buffer.active.baseY).toBe(0);
    for (let row = 1; row < ROWS; row++) expect(rowText(row)).toBe("");
  });

  it("leaves a full-screen program's screen alone and says why", async () => {
    await fillWithOutputAndPrompt();
    // vim/htop/less: enter the alternate screen and draw on it.
    await write("\x1b[?1049h\x1b[H-- full-screen program --");

    act(() => registry.clearTerminal("tab-1"));
    await settle();

    expect(term.buffer.active.type).toBe("alternate");
    expect(rowText(0)).toBe("-- full-screen program --");
    expect(toast.info).toHaveBeenCalledTimes(1);
    // The normal screen and its scrollback are untouched too.
    expect(term.buffer.normal.baseY).toBeGreaterThan(0);
  });

  it("still wipes the cursor row too before a Reclaim repaint", async () => {
    await fillWithOutputAndPrompt();

    act(() => registry.clearTerminal("tab-1", { includeCursorLine: true }));
    await settle();

    expect(term.buffer.active.baseY).toBe(0);
    expect(rowText(0)).toBe("");
    expect(term.buffer.active.cursorY).toBe(0);
    expect(term.buffer.active.cursorX).toBe(0);
  });
});

describe("Reset terminal (#8832)", () => {
  it("brings back a program's stuck modes: charset, mouse, cursor, paste, keys", async () => {
    await fillWithOutputAndPrompt();
    // A crashed TUI: line-drawing charset, mouse reporting, hidden cursor,
    // bracketed paste and application cursor keys left on.
    await write("\x1b(0\x1b[?1000h\x1b[?1006h\x1b[?25l\x1b[?2004h\x1b[?1h");
    expect(term.modes.mouseTrackingMode).toBe("vt200");

    act(() => registry.resetTerminal("tab-1"));
    await settle();

    expect(term.modes.mouseTrackingMode).toBe("none");
    expect(term.modes.bracketedPasteMode).toBe(false);
    expect(term.modes.applicationCursorKeysMode).toBe(false);
    // Back on ASCII: "q" prints as "q", not the line-drawing "─".
    await write("\r\nqx");
    const { baseY, cursorY } = term.buffer.active;
    expect(rowText(baseY + cursorY)).toBe("qx");
  });

  it("leaves the alternate screen a crashed program left on", async () => {
    await fillWithOutputAndPrompt();
    await write("\x1b[?1049h\x1b[Hcrashed TUI");

    act(() => registry.resetTerminal("tab-1"));
    await settle();

    expect(term.buffer.active.type).toBe("normal");
  });

  it("keeps the scrollback and the cursor where it was", async () => {
    await fillWithOutputAndPrompt();
    const { baseY, cursorX, cursorY } = term.buffer.active;

    act(() => registry.resetTerminal("tab-1"));
    await settle();

    expect(term.buffer.active.baseY).toBe(baseY);
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("output line 0");
    expect(term.buffer.active.cursorX).toBe(cursorX);
    expect(term.buffer.active.cursorY).toBe(cursorY);
  });

  it("nudges the session's size so the program redraws, ending at the real size", async () => {
    act(() => registry.resetTerminal("tab-1"));
    await settle();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(vi.mocked(resizeTerminal).mock.calls).toEqual([
      ["session-1", COLS, ROWS - 1],
      ["session-1", COLS, ROWS],
    ]);
  });

  it("does nothing for a tab without a terminal", () => {
    expect(() => act(() => registry.resetTerminal("nope"))).not.toThrow();
    expect(resizeTerminal).not.toHaveBeenCalled();
  });
});
