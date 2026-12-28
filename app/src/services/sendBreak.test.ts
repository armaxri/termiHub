/**
 * One Send break for serial and telnet tabs (#9546): which tabs have a break
 * target, and how the break goes out on each.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const api = vi.hoisted(() => ({
  serialLineControl: vi.fn(),
  sendTelnetCommand: vi.fn(),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  ...api,
}));
const toastFailure = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, failure: toastFailure } };
});

import { breakTargetOf, isTelnetTerminalTab, runSendBreak, runTelnetCommand } from "./sendBreak";
import { TERMINAL_NOTE_EVENT, type TerminalNoteDetail } from "./serialLine";
import type { TerminalTab } from "@/types/terminal";
import type { RemoteAgentDefinition } from "@/types/connection";
import { EMPTY_AGENTS_VIEW, setAgentsViewForTest } from "@/store/agentsBridge";

function tab(type: string, sessionId: string | null = "s1", config = {}): TerminalTab {
  return {
    id: "t1",
    sessionId,
    contentType: "terminal",
    config: { type, config },
  } as unknown as TerminalTab;
}

function captureNotes(): TerminalNoteDetail[] {
  const notes: TerminalNoteDetail[] = [];
  window.addEventListener(TERMINAL_NOTE_EVENT, (e) =>
    notes.push((e as CustomEvent<TerminalNoteDetail>).detail)
  );
  return notes;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("breakTargetOf", () => {
  it("names serial and direct telnet tabs, nothing else", () => {
    expect(breakTargetOf(tab("serial"))).toEqual({
      protocol: "serial",
      tab: { id: "t1", sessionId: "s1" },
    });
    expect(breakTargetOf(tab("telnet"))).toEqual({
      protocol: "telnet",
      tab: { id: "t1", sessionId: "s1" },
    });
    expect(breakTargetOf(tab("ssh"))).toBeNull();
    expect(breakTargetOf(tab("telnet", null))).toBeNull();
    expect(breakTargetOf(null)).toBeNull();
  });

  it("names an agent-hosted telnet tab only while its agent advertises the break", () => {
    const agentTelnet = tab("remote-session", "s1", { sessionType: "telnet", agentId: "a1" });
    const agent = (telnetCommands?: boolean) => [
      { id: "a1", capabilities: { telnetCommands } as RemoteAgentDefinition["capabilities"] },
    ];
    expect(breakTargetOf(agentTelnet, undefined, agent(true))).toEqual({
      protocol: "telnet",
      tab: { id: "t1", sessionId: "s1" },
    });
    // An older agent, one whose capabilities are unknown and no agent at all.
    expect(isTelnetTerminalTab(agentTelnet, agent(false))).toBe(false);
    expect(isTelnetTerminalTab(agentTelnet, agent(undefined))).toBe(false);
    expect(isTelnetTerminalTab(agentTelnet, [{ id: "a1" }])).toBe(false);
    expect(isTelnetTerminalTab(agentTelnet, [])).toBe(false);
    // Another agent's capability does not count.
    expect(
      isTelnetTerminalTab(
        tab("remote-session", "s1", { sessionType: "telnet", agentId: "a2" }),
        agent(true)
      )
    ).toBe(false);
    // An agent-hosted SSH tab never has a telnet break.
    expect(
      isTelnetTerminalTab(
        tab("remote-session", "s1", { sessionType: "ssh", agentId: "a1" }),
        agent(true)
      )
    ).toBe(false);
  });

  it("reads the agents view by default", () => {
    const agentTelnet = tab("remote-session", "s1", { sessionType: "telnet", agentId: "a1" });
    const view = (telnetCommands: boolean) => ({
      ...EMPTY_AGENTS_VIEW,
      remoteAgents: [{ id: "a1", capabilities: { telnetCommands } } as RemoteAgentDefinition],
    });
    setAgentsViewForTest(view(true));
    expect(isTelnetTerminalTab(agentTelnet)).toBe(true);
    setAgentsViewForTest(view(false));
    expect(breakTargetOf(agentTelnet)).toBeNull();
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
  });
});

describe("runSendBreak", () => {
  it("sends a telnet break and marks the scrollback", async () => {
    api.sendTelnetCommand.mockResolvedValue(undefined);
    const notes = captureNotes();

    await runSendBreak({ protocol: "telnet", tab: { id: "t1", sessionId: "s1" } });

    expect(api.sendTelnetCommand).toHaveBeenCalledWith("s1", "break");
    expect(api.serialLineControl).not.toHaveBeenCalled();
    expect(notes[notes.length - 1]?.tabId).toBe("t1");
    expect(notes[notes.length - 1]?.text).toMatch(/^— break sent .+ —$/);
  });

  it("toasts when the telnet break fails", async () => {
    api.sendTelnetCommand.mockRejectedValue(new Error("Not connected"));

    await runSendBreak({ protocol: "telnet", tab: { id: "t1", sessionId: "s1" } });

    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't send the break" })
    );
  });

  it("sends a serial BREAK through the line control", async () => {
    api.serialLineControl.mockResolvedValue({ dtr: true, rts: true, rtsFlowControlled: false });

    await runSendBreak({ protocol: "serial", tab: { id: "t1", sessionId: "s1" } });

    expect(api.serialLineControl).toHaveBeenCalledWith("s1", {
      kind: "sendBreak",
      durationMs: 300,
    });
    expect(api.sendTelnetCommand).not.toHaveBeenCalled();
  });
});

describe("runTelnetCommand: Are you there (#9570)", () => {
  it("sends IAC AYT and marks the scrollback", async () => {
    api.sendTelnetCommand.mockResolvedValue(undefined);
    const notes = captureNotes();

    await runTelnetCommand({ id: "t1", sessionId: "s1" }, "areYouThere");

    expect(api.sendTelnetCommand).toHaveBeenCalledWith("s1", "areYouThere");
    expect(notes[notes.length - 1]?.tabId).toBe("t1");
    expect(notes[notes.length - 1]?.text).toMatch(/^— are you there sent .+ —$/);
  });

  it("toasts when Are you there fails", async () => {
    api.sendTelnetCommand.mockRejectedValue(new Error("Not connected"));

    await runTelnetCommand({ id: "t1", sessionId: "s1" }, "areYouThere");

    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't send Are you there" })
    );
  });
});
