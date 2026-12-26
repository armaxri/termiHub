/**
 * #9117: one "is input ready" rule. A terminal takes input when it has a live
 * session nobody else controls; otherwise keys are not sent, the cursor is
 * hidden and a dropped key nudges the pane notice and the screen reader.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { ensureSessionSubscribed } from "@/store/sessionBridge";
import { ANNOUNCE_COALESCE_MS, onAnnouncement, resetAnnouncerForTest } from "@/services/announcer";
import { MockXTerm } from "@/test/mockXterm";
import type { Terminal as XTerm } from "@xterm/xterm";
import {
  connected,
  disconnected,
  evicted,
  flushSessionRegion,
  idleReconnect,
  installSessionLifecycleHarness,
  reconnecting,
  sessionLost,
} from "@/test/sessionLifecycleRegionTestHarness";
import {
  applyInputCursor,
  forgetInputNudge,
  forgetTerminalInputSession,
  INPUT_NUDGE_COOLDOWN_MS,
  inputPauseReason,
  inputSessionOf,
  isInputReady,
  nudgeInputPaused,
  PAUSED_CURSOR_COLOR,
  setTerminalInputSession,
} from "./inputReady";
import { INPUT_DROPPED_EVENT } from "./inputDroppedEvent";

const harness = installSessionLifecycleHarness();
const TAB = "tab-1";

async function region(life: Parameters<typeof harness.transport.setSession>[1]) {
  await ensureSessionSubscribed();
  harness.transport.setSession(TAB, life);
  await flushSessionRegion();
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  forgetTerminalInputSession(TAB);
  forgetInputNudge(TAB);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("inputPauseReason (#9117)", () => {
  it("is ready with a live, connected session", async () => {
    await region(connected());
    expect(inputPauseReason(TAB, "s-1")).toBeNull();
  });

  it("is paused while reconnecting, with no session", async () => {
    await region(reconnecting(idleReconnect()));
    expect(inputPauseReason(TAB, null)).toBe("reconnecting");
    // The terminal's own session wins: keys typed once it is wired are sent.
    expect(inputPauseReason(TAB, "s-1")).toBeNull();
  });

  it("is paused once the session ended or was lost", async () => {
    await region(disconnected("unexpected"));
    expect(inputPauseReason(TAB, null)).toBe("ended");
    // A lost session takes no input even if the terminal still holds its id.
    await region(sessionLost("gone"));
    expect(inputPauseReason(TAB, "s-1")).toBe("ended");
  });

  it("is paused while another desktop controls the session", async () => {
    await region(evicted());
    expect(inputPauseReason(TAB, "s-1")).toBe("evicted");
  });

  it("is paused while another window controls the session (#3368)", async () => {
    await region(connected());
    useAppStore.setState({ windowLabel: "main" });
    useAppStore.getState().setSessionOwners({ "s-1": "win-2" });
    expect(inputPauseReason(TAB, "s-1")).toBe("evicted");
  });
});

describe("the terminal's own session (#9117)", () => {
  it("wins over the stored session id, which outlives a reconnect", async () => {
    await region(connected());
    expect(inputSessionOf(TAB, "stale")).toBe("stale");
    setTerminalInputSession(TAB, "s-1");
    expect(isInputReady(TAB)).toBe(true);
    setTerminalInputSession(TAB, null);
    expect(inputSessionOf(TAB, "stale")).toBeNull();
    expect(isInputReady(TAB)).toBe(false);
  });
});

describe("nudgeInputPaused (#9117)", () => {
  it("pulses the slot's notice and says what was not sent, once per cooldown", async () => {
    vi.useFakeTimers();
    resetAnnouncerForTest();
    const spoken: string[] = [];
    const off = onAnnouncement((a) => spoken.push(a.message));
    const el = document.createElement("div");
    const slot = document.createElement("div");
    slot.appendChild(el);
    const pulses = vi.fn();
    slot.addEventListener(INPUT_DROPPED_EVENT, pulses);

    nudgeInputPaused(TAB, "reconnecting", el);
    nudgeInputPaused(TAB, "reconnecting", el);
    expect(pulses).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);
    expect(spoken).toEqual(["Not sent: “the terminal” is reconnecting."]);

    vi.advanceTimersByTime(INPUT_NUDGE_COOLDOWN_MS);
    nudgeInputPaused(TAB, "reconnecting", el);
    expect(pulses).toHaveBeenCalledTimes(2);
    off();
  });
});

describe("applyInputCursor (#9117)", () => {
  const LIVE = {
    cursorStyle: "block" as const,
    cursorBlink: true,
    theme: { cursor: "#ffffff", background: "#000000" },
  };

  it("hides the cursor while paused and restores it as configured", () => {
    const xterm = new MockXTerm() as unknown as XTerm;
    applyInputCursor(xterm, true, LIVE);
    expect(xterm.options.cursorBlink).toBe(false);
    expect(xterm.options.cursorStyle).toBe("bar");
    expect(xterm.options.theme?.cursor).toBe(PAUSED_CURSOR_COLOR);
    expect(xterm.options.theme?.background).toBe("#000000");

    applyInputCursor(xterm, false, LIVE);
    expect(xterm.options.cursorBlink).toBe(true);
    expect(xterm.options.cursorStyle).toBe("block");
    expect(xterm.options.theme).toEqual(LIVE.theme);
  });
});
