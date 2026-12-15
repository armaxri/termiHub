/**
 * Serial line control (#6753): the per-session line levels, the scrollback
 * marker each action writes, and the failure toast; agent-hosted serial tabs
 * once their agent reports the levels (#6761).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";

const api = vi.hoisted(() => ({
  getSerialLineState: vi.fn(),
  serialLineControl: vi.fn(),
}));
vi.mock("@/services/api", () => api);

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui", () => ({
  toast: { error: toastError, failure: (f: ToastFailure) => failureTo(toastError, f) },
}));

import {
  COMMON_BAUD_RATES,
  TERMINAL_NOTE_EVENT,
  parseBaudRate,
  isSerialTerminalTab,
  probeAgentSerialLine,
  refreshSerialLineState,
  resetSerialLineProbes,
  runSerialLineAction,
  serialLineMarker,
  toggleDtrAction,
  toggleRtsAction,
  useSerialLineStore,
  type TerminalNoteDetail,
} from "./serialLine";
import type { TerminalTab } from "@/types/terminal";

const LEVELS = { dtr: true, rts: true, rtsFlowControlled: false };

beforeEach(() => {
  vi.clearAllMocks();
  useSerialLineStore.setState({ states: {} });
  resetSerialLineProbes();
});

describe("serialLineMarker", () => {
  const at = new Date(2026, 11, 7, 12, 4, 31);

  it("names each action with its time, like the drop markers", () => {
    expect(serialLineMarker({ kind: "sendBreak", durationMs: 300 }, at)).toBe(
      "— break sent 12:04:31 —"
    );
    expect(serialLineMarker({ kind: "setDtr", on: false }, at)).toBe("— DTR off 12:04:31 —");
    expect(serialLineMarker({ kind: "setDtr", on: true }, at)).toBe("— DTR on 12:04:31 —");
    expect(serialLineMarker({ kind: "setRts", on: false }, at)).toBe("— RTS off 12:04:31 —");
    expect(serialLineMarker({ kind: "setRts", on: true }, at)).toBe("— RTS on 12:04:31 —");
    expect(serialLineMarker({ kind: "pulseDtr", durationMs: 100 }, at)).toBe(
      "— DTR pulsed 12:04:31 —"
    );
    expect(serialLineMarker({ kind: "setBaudRate", baudRate: 921600 }, at)).toBe(
      "— baud rate 921600 12:04:31 —"
    );
  });
});

describe("parseBaudRate (#6931)", () => {
  it("accepts a positive whole number and nothing else", () => {
    expect(parseBaudRate(" 1843200 ")).toBe(1843200);
    for (const bad of ["", "0", "-9600", "9600.5", "fast", "1e6", "99999999999"]) {
      expect(parseBaudRate(bad)).toBeNull();
    }
  });

  it("lists the common rates ascending, ESP32 and Rockchip rates included", () => {
    expect([...COMMON_BAUD_RATES].sort((a, b) => a - b)).toEqual([...COMMON_BAUD_RATES]);
    for (const rate of [74880, 921600, 1500000]) expect(COMMON_BAUD_RATES).toContain(rate);
  });
});

describe("toggle actions", () => {
  it("flip the shown level, and assume a freshly opened port's raised lines", () => {
    expect(toggleDtrAction({ ...LEVELS, dtr: false })).toEqual({ kind: "setDtr", on: true });
    expect(toggleDtrAction(undefined)).toEqual({ kind: "setDtr", on: false });
    expect(toggleRtsAction(LEVELS)).toEqual({ kind: "setRts", on: false });
  });
});

describe("isSerialTerminalTab", () => {
  const tab = (overrides: Partial<TerminalTab>) =>
    ({
      id: "t1",
      sessionId: "s1",
      contentType: "terminal",
      config: { type: "serial", config: {} },
      ...overrides,
    }) as TerminalTab;

  it("accepts only a connected, direct serial terminal", () => {
    expect(isSerialTerminalTab(tab({}))).toBe(true);
    expect(isSerialTerminalTab(tab({ sessionId: null }))).toBe(false);
    expect(
      isSerialTerminalTab(tab({ config: { type: "ssh", config: {} } as TerminalTab["config"] }))
    ).toBe(false);
    expect(
      isSerialTerminalTab(
        tab({ config: { type: "remote-session", config: {} } as TerminalTab["config"] })
      )
    ).toBe(false);
    expect(isSerialTerminalTab(null)).toBe(false);
  });

  // #6761: an agent-hosted serial tab is offered line control only once its
  // agent reported the levels; an older agent never does.
  const agentTab = tab({
    config: {
      type: "remote-session",
      config: { agentId: "a1", sessionType: "serial", port: "/dev/ttyUSB0" },
    } as TerminalTab["config"],
  });

  it("accepts an agent-hosted serial terminal once its levels are known", () => {
    expect(isSerialTerminalTab(agentTab)).toBe(false);
    expect(isSerialTerminalTab(agentTab, { s1: LEVELS })).toBe(true);
    useSerialLineStore.getState().setState("s1", LEVELS);
    expect(isSerialTerminalTab(agentTab)).toBe(true);
    const agentShell = tab({
      config: {
        type: "remote-session",
        config: { agentId: "a1", sessionType: "shell" },
      } as TerminalTab["config"],
    });
    expect(isSerialTerminalTab(agentShell, { s1: LEVELS })).toBe(false);
  });

  it("asks an agent-hosted serial tab's agent once per session", async () => {
    api.getSerialLineState.mockResolvedValue(LEVELS);
    probeAgentSerialLine(agentTab);
    probeAgentSerialLine(agentTab);
    probeAgentSerialLine(tab({}));
    await vi.waitFor(() => expect(useSerialLineStore.getState().states.s1).toEqual(LEVELS));
    expect(api.getSerialLineState).toHaveBeenCalledTimes(1);
    expect(api.getSerialLineState).toHaveBeenCalledWith("s1");
  });

  it("keeps an older agent's tab without the serial section", async () => {
    api.getSerialLineState.mockResolvedValue(null);
    probeAgentSerialLine(agentTab);
    await vi.waitFor(() => expect(api.getSerialLineState).toHaveBeenCalled());
    expect(isSerialTerminalTab(agentTab)).toBe(false);
  });
});

describe("refreshSerialLineState", () => {
  it("stores the backend's levels, and forgets a session that has none", async () => {
    api.getSerialLineState.mockResolvedValueOnce(LEVELS);
    await refreshSerialLineState("s1");
    expect(useSerialLineStore.getState().states.s1).toEqual(LEVELS);

    api.getSerialLineState.mockResolvedValueOnce(null);
    await refreshSerialLineState("s1");
    expect(useSerialLineStore.getState().states.s1).toBeUndefined();
  });
});

describe("runSerialLineAction", () => {
  it("updates the levels and marks the scrollback", async () => {
    const notes: TerminalNoteDetail[] = [];
    const onNote = (e: Event) => notes.push((e as CustomEvent<TerminalNoteDetail>).detail);
    window.addEventListener(TERMINAL_NOTE_EVENT, onNote);
    api.serialLineControl.mockResolvedValueOnce({ ...LEVELS, dtr: false });

    await runSerialLineAction({ id: "t1", sessionId: "s1" }, { kind: "setDtr", on: false });

    window.removeEventListener(TERMINAL_NOTE_EVENT, onNote);
    expect(api.serialLineControl).toHaveBeenCalledWith("s1", { kind: "setDtr", on: false });
    expect(useSerialLineStore.getState().states.s1.dtr).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0].tabId).toBe("t1");
    expect(notes[0].text).toMatch(/^— DTR off \d\d:\d\d:\d\d —$/);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("toasts a failure and writes no marker", async () => {
    const onNote = vi.fn();
    window.addEventListener(TERMINAL_NOTE_EVENT, onNote);
    api.serialLineControl.mockRejectedValueOnce(
      "Invalid params: RTS is driven by hardware flow control on this port"
    );

    await runSerialLineAction({ id: "t1", sessionId: "s1" }, { kind: "setRts", on: false });

    window.removeEventListener(TERMINAL_NOTE_EVENT, onNote);
    expect(onNote).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("hardware flow control"));
    expect(useSerialLineStore.getState().states.s1).toBeUndefined();
  });
});
