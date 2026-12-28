/**
 * The serial section of the terminal context menu (#6753): Send break, DTR
 * and RTS rows ticked by the current line levels, Pulse DTR, and RTS disabled
 * while hardware flow control drives it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const registry = {
  getTerminalSelection: vi.fn(() => undefined),
  clearTerminalSelection: vi.fn(),
  copySelectionToClipboard: vi.fn(),
  copyTerminalToClipboard: vi.fn(),
  pasteToTerminal: vi.fn(() => Promise.resolve()),
  selectAllInTerminal: vi.fn(),
  saveTerminalToFile: vi.fn(),
  openTerminalInEditor: vi.fn(),
  clearTerminal: vi.fn(),
  resetTerminal: vi.fn(),
  isMouseReportingActive: vi.fn(() => false),
  getTerminalHandles: vi.fn(() => undefined),
};
vi.mock("@/components/Terminal/useTerminalTabMenuState", () => ({
  useTerminalTabMenuState: () => ({
    sessionAction: null,
    liveSession: true,
    automationRunning: false,
  }),
  runSessionMenuAction: vi.fn(),
  runAutomationIntoTab: vi.fn(),
}));

vi.mock("@/components/Terminal/TerminalRegistry", () => ({
  useTerminalRegistry: () => registry,
}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn(() => Promise.resolve()),
}));
const store = {
  openTerminalSearch: vi.fn(),
  setActivePanel: vi.fn(),
  splitPanel: vi.fn(),
  // The Local echo and Line ending rows (#7110) read the tab's switches.
  tabLocalEcho: {} as Record<string, boolean>,
  tabTerminalOptions: {} as Record<string, { lineEnding?: string }>,
  // The text size rows (#8835) offer Reset only while the tab has an override.
  tabTextSize: {} as Record<string, number>,
};
// The Broadcast rows (#9116) read the live broadcast region; here they show
// their idle row through the real entry builder and row.
vi.mock("@/components/Terminal/TerminalBroadcastMenuItems", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/Terminal/TerminalBroadcastMenuItems")>();
  const { TabMenuItemRow } = await import("@/components/Terminal/TabMenuItemRow");
  const noop = () => {};
  return {
    ...actual,
    TerminalBroadcastMenuItems: () =>
      actual
        .terminalBroadcastMenuEntries(
          { active: false, role: "none", inRange: false },
          { onStart: noop, onStop: noop, onAdd: noop, onRemove: noop }
        )
        .map((entry) => <TabMenuItemRow key={entry.testId} entry={entry} />),
  };
});

vi.mock("@/store/appStore", () => ({
  useAppStore: Object.assign(<T,>(selector: (s: typeof store) => T) => selector(store), {
    // The Text size rows read the tab's size when the menu opens (#9460).
    getState: () => store,
  }),
}));
vi.mock("@/store/useProjectedSettings", () => ({ useProjectedSettings: () => ({}) }));
vi.mock("./usePanelSplitRefusal", () => ({ usePanelSplitRefusal: () => null }));
vi.mock("@/components/Terminal/useInputPauseReason", () => ({ useInputPauseReason: () => null }));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isWindows: () => false,
  isMac: () => false,
}));

const api = vi.hoisted(() => ({
  getSerialLineState: vi.fn(),
  serialLineControl: vi.fn(),
  sendTelnetCommand: vi.fn(),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  ...api,
}));

import type { TerminalTab } from "@/types/terminal";
import { TerminalContextMenu } from "./TerminalContextMenu";
import { useSerialLineStore } from "@/services/serialLine";
import { EMPTY_AGENTS_VIEW, setAgentsViewForTest } from "@/store/agentsBridge";
import type { RemoteAgentDefinition } from "@/types/connection";

const TAB: TerminalTab = {
  id: "t1",
  sessionId: "sess-1",
  title: "bash",
  connectionType: "local",
  contentType: "terminal",
  config: { type: "local", config: {} },
  panelId: "p1",
  isActive: true,
};

let container: HTMLDivElement;
let root: Root;
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function openMenu() {
  act(() => {
    q("term")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })
    );
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function Harness({
  serialSessionId,
  tab = TAB,
}: {
  serialSessionId: string | null;
  tab?: TerminalTab;
}) {
  return (
    <TerminalContextMenu
      tabId="t1"
      tab={tab}
      quickAction={false}
      triggerTestId="trigger-t1"
      className="terminal-context-trigger"
      horizontalScrolling={false}
      onToggleHorizontalScrolling={vi.fn()}
      onRename={vi.fn()}
      onSetColor={vi.fn()}
      serialSessionId={serialSessionId}
    >
      <div data-testid="term">terminal</div>
    </TerminalContextMenu>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useSerialLineStore.setState({ states: {} });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("TerminalContextMenu serial section", () => {
  it("is absent on a tab that is not a serial session", () => {
    act(() => root.render(<Harness serialSessionId={null} />));
    openMenu();
    expect(q("terminal-context-paste")).not.toBeNull();
    expect(q("terminal-context-serial-break")).toBeNull();
    expect(api.getSerialLineState).not.toHaveBeenCalled();
  });

  it("shows the line levels it reads when the menu opens", async () => {
    api.getSerialLineState.mockResolvedValue({ dtr: true, rts: false, rtsFlowControlled: false });
    act(() => root.render(<Harness serialSessionId="s1" />));
    openMenu();
    await flush();

    expect(api.getSerialLineState).toHaveBeenCalledWith("s1");
    expect(q("terminal-context-serial-break")!.textContent).toContain("Send break");
    expect(q("terminal-context-serial-pulse-dtr")!.textContent).toContain(
      "Pulse DTR (reset board)"
    );
    expect(q("terminal-context-serial-dtr")!.textContent).toContain("Assert DTR");
    expect(q("terminal-context-serial-rts")!.textContent).toContain("Assert RTS");
    expect(q("terminal-context-serial-dtr")!.getAttribute("aria-checked")).toBe("true");
    expect(q("terminal-context-serial-rts")!.getAttribute("aria-checked")).toBe("false");
    expect(q("terminal-context-serial-rts")!.hasAttribute("data-disabled")).toBe(false);
  });

  it("disables RTS, saying why, under hardware flow control", async () => {
    api.getSerialLineState.mockResolvedValue({ dtr: true, rts: true, rtsFlowControlled: true });
    act(() => root.render(<Harness serialSessionId="s1" />));
    openMenu();
    await flush();

    const rts = q("terminal-context-serial-rts")!;
    expect(rts.hasAttribute("data-disabled")).toBe(true);
    // Said by the row itself (#9861), not a native title.
    expect(rts.hasAttribute("title")).toBe(false);
    expect(rts.textContent).toContain("Hardware flow control drives RTS");
  });

  it("toggles DTR from its shown level", async () => {
    api.getSerialLineState.mockResolvedValue({ dtr: true, rts: true, rtsFlowControlled: false });
    api.serialLineControl.mockResolvedValue({ dtr: false, rts: true, rtsFlowControlled: false });
    act(() => root.render(<Harness serialSessionId="s1" />));
    openMenu();
    await flush();

    act(() => {
      q("terminal-context-serial-dtr")!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true })
      );
    });
    await flush();

    expect(api.serialLineControl).toHaveBeenCalledWith("s1", { kind: "setDtr", on: false });
    expect(useSerialLineStore.getState().states.s1.dtr).toBe(false);
  });

  it("sends a break", async () => {
    api.getSerialLineState.mockResolvedValue({ dtr: true, rts: true, rtsFlowControlled: false });
    api.serialLineControl.mockResolvedValue({ dtr: true, rts: true, rtsFlowControlled: false });
    act(() => root.render(<Harness serialSessionId="s1" />));
    openMenu();
    await flush();

    act(() => {
      q("terminal-context-serial-break")!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true })
      );
    });
    await flush();

    expect(api.serialLineControl).toHaveBeenCalledWith("s1", {
      kind: "sendBreak",
      durationMs: 300,
    });
  });

  it("offers the baud rate submenu when the port can switch its rate (#6931)", async () => {
    api.getSerialLineState.mockResolvedValue({
      dtr: true,
      rts: true,
      rtsFlowControlled: false,
      baudRate: 115200,
    });
    act(() => root.render(<Harness serialSessionId="s1" />));
    openMenu();
    await flush();

    expect(q("terminal-context-serial-baud")!.textContent).toContain("Baud rate: 115200");
  });

  it("hides the baud rate submenu when the port cannot switch it (#6931)", async () => {
    api.getSerialLineState.mockResolvedValue({ dtr: true, rts: true, rtsFlowControlled: false });
    act(() => root.render(<Harness serialSessionId="s1" />));
    openMenu();
    await flush();

    expect(q("terminal-context-serial-break")).not.toBeNull();
    expect(q("terminal-context-serial-baud")).toBeNull();
  });
});

describe("TerminalContextMenu local echo and line ending (#7110)", () => {
  it("shows the tab's local echo and line ending rows", async () => {
    api.getSerialLineState.mockResolvedValue({ dtr: true, rts: true, rtsFlowControlled: false });
    store.tabLocalEcho = { t1: true };
    store.tabTerminalOptions = { t1: { lineEnding: "lf" } };
    act(() => root.render(<Harness serialSessionId="s1" />));
    openMenu();
    await flush();

    expect(q("terminal-context-serial-local-echo")!.getAttribute("aria-checked")).toBe("true");
    // What it does is the row's own second line (#9861), not a native title.
    const echo = q("terminal-context-serial-local-echo")!;
    expect(echo.hasAttribute("title")).toBe(false);
    expect(echo.textContent).toContain("Show what you type; leave off if the device echoes");
    expect(q("terminal-context-serial-line-ending")!.textContent).toContain("Line ending: LF");
  });
});

describe("TerminalContextMenu telnet section (#9546)", () => {
  const TELNET: TerminalTab = {
    ...TAB,
    connectionType: "telnet",
    config: { type: "telnet", config: { host: "console" } },
  };

  it("offers Send break on a telnet tab and sends the telnet break", async () => {
    api.sendTelnetCommand.mockResolvedValue(undefined);
    act(() => root.render(<Harness serialSessionId={null} tab={TELNET} />));
    openMenu();
    await flush();

    const row = q("terminal-context-telnet-break")!;
    expect(row.textContent).toContain("Send break");
    expect(q("terminal-context-serial-dtr")).toBeNull();
    act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(api.sendTelnetCommand).toHaveBeenCalledWith("sess-1", "break");
    expect(api.serialLineControl).not.toHaveBeenCalled();
  });

  it("offers Are you there on a telnet tab and sends IAC AYT (#9570)", async () => {
    api.sendTelnetCommand.mockResolvedValue(undefined);
    act(() => root.render(<Harness serialSessionId={null} tab={TELNET} />));
    openMenu();
    await flush();

    const row = q("terminal-context-telnet-are-you-there")!;
    expect(row.textContent).toContain("Are you there");
    act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(api.sendTelnetCommand).toHaveBeenCalledWith("sess-1", "areYouThere");
  });

  it("is absent on a telnet tab with no session", () => {
    act(() => root.render(<Harness serialSessionId={null} tab={{ ...TELNET, sessionId: null }} />));
    openMenu();
    expect(q("terminal-context-paste")).not.toBeNull();
    expect(q("terminal-context-telnet-break")).toBeNull();
    expect(q("terminal-context-telnet-are-you-there")).toBeNull();
  });
});

describe("TerminalContextMenu on an agent-hosted telnet tab (#9568)", () => {
  const AGENT_TELNET: TerminalTab = {
    ...TAB,
    connectionType: "remote-session",
    config: {
      type: "remote-session",
      config: { agentId: "agent-1", sessionType: "telnet", host: "console" },
    },
  };

  function agentAdvertising(telnetCommands: boolean) {
    act(() =>
      setAgentsViewForTest({
        ...EMPTY_AGENTS_VIEW,
        remoteAgents: [
          { id: "agent-1", capabilities: { telnetCommands } } as RemoteAgentDefinition,
        ],
      })
    );
  }

  afterEach(() => act(() => setAgentsViewForTest(EMPTY_AGENTS_VIEW)));

  it("offers Send break when the agent can send it", async () => {
    api.sendTelnetCommand.mockResolvedValue(undefined);
    agentAdvertising(true);
    act(() => root.render(<Harness serialSessionId={null} tab={AGENT_TELNET} />));
    openMenu();
    await flush();

    const row = q("terminal-context-telnet-break")!;
    act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(api.sendTelnetCommand).toHaveBeenCalledWith("sess-1", "break");
  });

  it("shows no Send break on an older agent", () => {
    agentAdvertising(false);
    act(() => root.render(<Harness serialSessionId={null} tab={AGENT_TELNET} />));
    openMenu();
    expect(q("terminal-context-paste")).not.toBeNull();
    expect(q("terminal-context-telnet-break")).toBeNull();
    expect(q("terminal-context-telnet-are-you-there")).toBeNull();
  });
});
