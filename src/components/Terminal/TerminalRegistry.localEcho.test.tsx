/**
 * Local echo of a paste into a serial tab (#7110): the echo is part of the
 * send, so a paste shows once, with each line end as a new line, and a tab
 * without echo shows nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { TerminalPortalProvider, useTerminalRegistry } from "./TerminalRegistry";
import { sendInput } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { registerLocalEchoTarget, resetLocalEchoTargets } from "@/services/serialLocalEcho";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({})),
}));

vi.mock("@/services/api", () => ({
  sendInput: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn().mockResolvedValue(""),
  writeText: vi.fn().mockResolvedValue(undefined),
}));

setupSettingsRegion();

function mockXterm(): XTerm {
  return {
    cols: 80,
    rows: 24,
    modes: { bracketedPasteMode: true },
    buffer: { active: { length: 0, getLine: vi.fn() } },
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
const echoed = vi.fn();

function Consumer() {
  registry = useTerminalRegistry();
  return null;
}

beforeEach(() => {
  vi.mocked(sendInput).mockClear();
  echoed.mockReset();
  resetLocalEchoTargets();
  useAppStore.setState({ tabLocalEcho: {} });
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
    registry.register("serial-tab", document.createElement("div"), mockXterm(), mockFit());
    registry.registerSession("serial-tab", "serial-session");
  });
  registerLocalEchoTarget("serial-tab", echoed);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("paste into a serial tab with local echo (#7110)", () => {
  it("echoes the pasted text once, as it is sent", async () => {
    useAppStore.getState().setTabLocalEcho("serial-tab", true);
    await act(async () => {
      await registry.pasteToTerminal("serial-tab", "AT\r\nATI\r\n");
    });
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(echoed).toHaveBeenCalledTimes(1);
    // The bracketed-paste markers go to the device, not to the screen.
    expect(echoed).toHaveBeenCalledWith("AT\r\nATI\r\n");
  });

  it("echoes nothing while local echo is off", async () => {
    useAppStore.getState().setTabLocalEcho("serial-tab", false);
    await act(async () => {
      await registry.pasteToTerminal("serial-tab", "AT\r");
    });
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(echoed).not.toHaveBeenCalled();
  });
});
