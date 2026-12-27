/**
 * One Send break for serial and telnet tabs (#9546): which tabs have a break
 * target, and how the break goes out on each.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const api = vi.hoisted(() => ({
  serialLineControl: vi.fn(),
  sendTelnetBreak: vi.fn(),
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

import { breakTargetOf, isTelnetTerminalTab, runSendBreak } from "./sendBreak";
import { TERMINAL_NOTE_EVENT, type TerminalNoteDetail } from "./serialLine";
import type { TerminalTab } from "@/types/terminal";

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

  it("leaves an agent-hosted telnet tab out", () => {
    const agentTelnet = tab("remote-session", "s1", { sessionType: "telnet" });
    expect(isTelnetTerminalTab(agentTelnet)).toBe(false);
    expect(breakTargetOf(agentTelnet)).toBeNull();
  });
});

describe("runSendBreak", () => {
  it("sends a telnet break and marks the scrollback", async () => {
    api.sendTelnetBreak.mockResolvedValue(undefined);
    const notes = captureNotes();

    await runSendBreak({ protocol: "telnet", tab: { id: "t1", sessionId: "s1" } });

    expect(api.sendTelnetBreak).toHaveBeenCalledWith("s1");
    expect(api.serialLineControl).not.toHaveBeenCalled();
    expect(notes[notes.length - 1]?.tabId).toBe("t1");
    expect(notes[notes.length - 1]?.text).toMatch(/^— break sent .+ —$/);
  });

  it("toasts when the telnet break fails", async () => {
    api.sendTelnetBreak.mockRejectedValue(new Error("Not connected"));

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
    expect(api.sendTelnetBreak).not.toHaveBeenCalled();
  });
});
