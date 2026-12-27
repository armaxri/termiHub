/**
 * The serial line commands of the palette (#6753): available only while the
 * active tab is a connected, direct serial terminal; RTS also not while
 * hardware flow control drives it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const active = vi.hoisted(() => ({ tab: null as unknown }));
vi.mock("@/store/appStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/appStore")>()),
  getActiveTab: () => active.tab,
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

import { CONTEXT_COMMANDS } from "./contextCommands";
import { useSerialLineStore } from "./serialLine";

const SERIAL = ["serial-send-break", "serial-toggle-dtr", "serial-toggle-rts", "serial-pulse-dtr"];

function serialTab(type = "serial", sessionId: string | null = "s1") {
  return { id: "t1", sessionId, contentType: "terminal", config: { type, config: {} } };
}

async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  useSerialLineStore.setState({ states: {} });
  active.tab = null;
});

describe("serial line commands", () => {
  it("are unavailable without a connected, direct serial tab", () => {
    for (const tab of [
      null,
      serialTab("ssh"),
      serialTab("serial", null),
      serialTab("remote-session"),
    ]) {
      active.tab = tab;
      for (const id of SERIAL) {
        expect(CONTEXT_COMMANDS[id].isAvailable(), `${id}`).toBe(false);
        expect(CONTEXT_COMMANDS[id].unavailableReason).toBeTruthy();
      }
    }
  });

  it("are available on a serial tab, RTS only without hardware flow control", () => {
    active.tab = serialTab();
    for (const id of SERIAL) expect(CONTEXT_COMMANDS[id].isAvailable()).toBe(true);
    useSerialLineStore.setState({
      states: { s1: { dtr: true, rts: true, rtsFlowControlled: true } },
    });
    expect(CONTEXT_COMMANDS["serial-toggle-rts"].isAvailable()).toBe(false);
    expect(CONTEXT_COMMANDS["serial-toggle-dtr"].isAvailable()).toBe(true);
  });

  it("reads the levels first, then toggles DTR from them", async () => {
    active.tab = serialTab();
    api.getSerialLineState.mockResolvedValue({ dtr: false, rts: true, rtsFlowControlled: false });
    api.serialLineControl.mockResolvedValue({ dtr: true, rts: true, rtsFlowControlled: false });

    CONTEXT_COMMANDS["serial-toggle-dtr"].run();
    await settle();

    expect(api.getSerialLineState).toHaveBeenCalledWith("s1");
    expect(api.serialLineControl).toHaveBeenCalledWith("s1", { kind: "setDtr", on: true });
  });

  it("sends a break and pulses DTR with the default durations", async () => {
    active.tab = serialTab();
    const levels = { dtr: true, rts: true, rtsFlowControlled: false };
    useSerialLineStore.setState({ states: { s1: levels } });
    api.serialLineControl.mockResolvedValue(levels);

    CONTEXT_COMMANDS["serial-send-break"].run();
    CONTEXT_COMMANDS["serial-pulse-dtr"].run();
    await settle();

    expect(api.getSerialLineState).not.toHaveBeenCalled();
    expect(api.serialLineControl).toHaveBeenCalledWith("s1", {
      kind: "sendBreak",
      durationMs: 300,
    });
    expect(api.serialLineControl).toHaveBeenCalledWith("s1", { kind: "pulseDtr", durationMs: 100 });
  });
});

describe("Send break on a telnet tab (#9546)", () => {
  it("is available on a direct telnet tab and sends the telnet break", async () => {
    active.tab = serialTab("telnet");
    api.sendTelnetCommand.mockResolvedValue(undefined);
    expect(CONTEXT_COMMANDS["serial-send-break"].isAvailable()).toBe(true);
    for (const id of SERIAL.filter((id) => id !== "serial-send-break")) {
      expect(CONTEXT_COMMANDS[id].isAvailable(), id).toBe(false);
    }

    CONTEXT_COMMANDS["serial-send-break"].run();
    await settle();

    expect(api.sendTelnetCommand).toHaveBeenCalledWith("s1", "break");
    expect(api.serialLineControl).not.toHaveBeenCalled();
  });

  it("is unavailable on a disconnected or agent-hosted telnet tab", () => {
    for (const tab of [
      serialTab("telnet", null),
      {
        id: "t1",
        sessionId: "s1",
        contentType: "terminal",
        config: { type: "remote-session", config: { sessionType: "telnet" } },
      },
    ]) {
      active.tab = tab;
      expect(CONTEXT_COMMANDS["serial-send-break"].isAvailable()).toBe(false);
      expect(CONTEXT_COMMANDS["serial-send-break"].unavailableReason).toBe(
        "No serial or telnet tab selected"
      );
    }
  });
});

describe("Are you there on a telnet tab (#9570)", () => {
  it("is available on a direct telnet tab and sends IAC AYT", async () => {
    active.tab = serialTab("telnet");
    api.sendTelnetCommand.mockResolvedValue(undefined);
    expect(CONTEXT_COMMANDS["telnet-are-you-there"].isAvailable()).toBe(true);

    CONTEXT_COMMANDS["telnet-are-you-there"].run();
    await settle();

    expect(api.sendTelnetCommand).toHaveBeenCalledWith("s1", "areYouThere");
  });

  it("is unavailable on a serial tab and a disconnected telnet tab", () => {
    for (const tab of [serialTab("serial"), serialTab("telnet", null)]) {
      active.tab = tab;
      expect(CONTEXT_COMMANDS["telnet-are-you-there"].isAvailable()).toBe(false);
      expect(CONTEXT_COMMANDS["telnet-are-you-there"].unavailableReason).toBe(
        "No telnet tab selected"
      );
    }
  });
});
