/**
 * Serial line control (#6753): the per-session line levels, the scrollback
 * marker each action writes, and the failure toast.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const api = vi.hoisted(() => ({
  getSerialLineState: vi.fn(),
  serialLineControl: vi.fn(),
}));
vi.mock("@/services/api", () => api);

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui", () => ({ toast: { error: toastError } }));

import {
  TERMINAL_NOTE_EVENT,
  isSerialTerminalTab,
  refreshSerialLineState,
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
