/**
 * The reconnecting state renders as a non-blocking strip, not a full overlay
 * (#5179): while auto-reconnect retries, the scrollback underneath must stay
 * readable, scrollable and selectable, and Cancel must still stop the loop.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { INPUT_PAUSED_NOTE, LAST_ATTEMPT_PREFIX } from "./TerminalReconnectStrip";
import { INPUT_DROPPED_EVENT } from "./inputDroppedEvent";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import {
  failed,
  flushSessionRegion,
  installSessionLifecycleHarness,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";
import type { ProjectedReconnect, ProjectedSessionLifecycle } from "@/store/sessionBridge";

const TAB = "tab-strip";
const SCROLLBACK = "fatal: connection reset by peer (the line the user wants to copy)";
const harness = installSessionLifecycleHarness();

// The real component CSS, so the layout assertions run against what ships.
const CSS = [
  "app/src/components/Terminal/TerminalDisconnectOverlay.css",
  "app/src/components/Terminal/TerminalReconnectStrip.css",
  "app/src/components/ui/PaneNotice.css",
]
  .map((f) => readFileSync(f, "utf8"))
  .join("\n");

let style: HTMLStyleElement;
let slot: HTMLDivElement;
let scrollback: HTMLDivElement;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function waiting(over: Partial<ProjectedReconnect> = {}): ProjectedReconnect {
  return { phase: "waiting", attempt: 0, delayMs: 8_000, ...over };
}

beforeEach(() => {
  style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
  // Mirror the SplitView terminal slot: the xterm element and the overlay mount
  // side by side inside one positioned container.
  slot = document.createElement("div");
  slot.className = "terminal-container";
  scrollback = document.createElement("div");
  scrollback.className = "xterm";
  scrollback.tabIndex = 0;
  scrollback.textContent = SCROLLBACK;
  host = document.createElement("div");
  slot.append(scrollback, host);
  document.body.appendChild(slot);
  root = createRoot(host);
  useAppStore.setState({ terminalViewMode: {} });
});

afterEach(() => {
  act(() => root.unmount());
  slot.remove();
  style.remove();
  vi.useRealTimers();
});

async function renderWith(life: ProjectedSessionLifecycle): Promise<void> {
  harness.transport.setSession(TAB, life);
  act(() => {
    root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} isActive />));
  });
  await flushSessionRegion();
}

function byTestId(id: string): HTMLElement | null {
  return slot.querySelector(`[data-testid='${id}']`);
}

/** Elements laid out to cover the whole terminal slot (`inset: 0`). */
function fullInsetCovers(): Element[] {
  return Array.from(host.querySelectorAll("*")).filter((el) => {
    const cs = getComputedStyle(el);
    if (cs.position !== "absolute" && cs.position !== "fixed") return false;
    const inset = cs.getPropertyValue("inset").trim();
    if (inset === "0" || inset === "0px") return true;
    return [cs.top, cs.right, cs.bottom, cs.left].every((v) => v === "0" || v === "0px");
  });
}

describe("reconnect strip (#5179)", () => {
  it("covers no part of the terminal with an inset:0 element while retrying", async () => {
    await renderWith(reconnecting(waiting({ attempt: 2 })));
    expect(byTestId("terminal-auto-reconnect-countdown")).not.toBeNull();
    expect(fullInsetCovers()).toEqual([]);
    expect(host.querySelector(".terminal-disconnect-overlay")).toBeNull();
    // Pinned to the top edge only — never stretched down over the scrollback.
    const strip = byTestId("terminal-disconnect-overlay") as HTMLElement;
    expect(strip.dataset.variant).toBe("strip");
    const cs = getComputedStyle(strip);
    expect(cs.top).toBe("0px");
    expect(cs.bottom).not.toBe("0px");
    expect(cs.backdropFilter ?? "").toBe("");
  });

  it("a terminal failure is a top strip too, never a full-inset cover (#5908)", async () => {
    await renderWith(failed("all attempts exhausted"));
    const strip = byTestId("terminal-disconnect-overlay") as HTMLElement;
    expect(strip.dataset.variant).toBe("failed");
    expect(strip.classList).toContain("ui-pane-notice");
    expect(fullInsetCovers()).toEqual([]);
    const cs = getComputedStyle(strip);
    expect(cs.top).toBe("0px");
    expect(cs.bottom).not.toBe("0px");
  });

  it("keeps the scrollback selectable underneath while retrying", async () => {
    await renderWith(reconnecting(waiting()));
    expect(getComputedStyle(scrollback).userSelect).not.toBe("none");
    const range = document.createRange();
    range.selectNodeContents(scrollback);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe(SCROLLBACK);
    // The strip moves no focus off the terminal, so keyboard scroll / copy work.
    scrollback.focus();
    expect(document.activeElement).toBe(scrollback);
    expect(byTestId("terminal-auto-reconnect-countdown")).not.toBeNull();
  });

  it("Cancel stops the loop via session.cancelReconnect", async () => {
    await renderWith(reconnecting(waiting()));
    const cancel = byTestId("terminal-auto-reconnect-cancel-btn") as HTMLButtonElement;
    expect(cancel.tagName).toBe("BUTTON");
    expect(cancel.textContent).toBe("Stop reconnecting");
    act(() => cancel.click());
    expect(
      harness.transport.dispatched.some(
        (i) =>
          i.kind === "session.cancelReconnect" &&
          (i.payload as { sessionId: string }).sessionId === TAB
      )
    ).toBe(true);
  });

  it("ticks the countdown and follows the attempt, announcing only attempt changes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await renderWith(reconnecting(waiting({ attempt: 0, delayMs: 8_000 })));
    const countdown = () => byTestId("terminal-auto-reconnect-countdown")?.textContent;
    const announcement = () => byTestId("terminal-reconnect-strip-announcement")?.textContent;
    expect(countdown()).toBe("Retrying in 8s · Attempt 1 of 10");
    const announced = announcement();
    expect(announced).toBe("Reconnecting… Attempt 1 of 10.");

    act(() => vi.advanceTimersByTime(3_000));
    expect(countdown()).toBe("Retrying in 5s · Attempt 1 of 10");
    // The per-second countdown is never spoken.
    expect(announcement()).toBe(announced);

    harness.transport.setSession(TAB, reconnecting(waiting({ attempt: 1, delayMs: 2_000 })));
    await flushSessionRegion();
    expect(countdown()).toBe("Retrying in 2s · Attempt 2 of 10");
    expect(announcement()).toBe("Reconnecting… Attempt 2 of 10.");

    // The attempt in flight keeps the strip (no full overlay) with a Stop control.
    harness.transport.setSession(
      TAB,
      reconnecting({ phase: "connecting", attempt: 2, delayMs: 0 })
    );
    await flushSessionRegion();
    expect(countdown()).toBe("Reconnecting… · Attempt 2 of 10");
    expect(byTestId("terminal-disconnect-stop-btn")).not.toBeNull();
    expect(fullInsetCovers()).toEqual([]);
  });

  it("says input is paused, and flags it when the terminal drops a key (#9117)", async () => {
    await renderWith(reconnecting(waiting()));
    const note = byTestId("terminal-reconnect-input-paused") as HTMLElement;
    // The note's second clause, after "; " (#8040: one sentence).
    expect(note.textContent).toBe("input is paused: keys you press now are not sent.");
    expect(INPUT_PAUSED_NOTE).toBe("Input is paused: keys you press now are not sent.");
    expect(note.className).not.toContain("--typed");
    const strip = byTestId("terminal-disconnect-overlay") as HTMLElement;
    expect(strip.getAttribute("data-attention")).toBeNull();

    // A key alone is no drop: only the terminal knows what it did not send.
    act(() => {
      scrollback.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));
    });
    expect(note.className).not.toContain("--typed");

    // The terminal reports a key it did not send: the note is emphasised and
    // the shared notice pulses.
    act(() => {
      scrollback.dispatchEvent(new CustomEvent(INPUT_DROPPED_EVENT, { bubbles: true }));
    });
    expect(note.className).toContain("--typed");
    expect(strip.getAttribute("data-attention")).toBe("true");
    expect(strip.className).toContain("ui-pane-notice--attention");
  });

  it("ignores a drop reported by another terminal slot", async () => {
    await renderWith(reconnecting(waiting()));
    const elsewhere = document.createElement("div");
    document.body.appendChild(elsewhere);
    act(() => {
      elsewhere.dispatchEvent(new CustomEvent(INPUT_DROPPED_EVENT, { bubbles: true }));
    });
    elsewhere.remove();
    expect(byTestId("terminal-reconnect-input-paused")?.className).not.toContain("--typed");
    expect(byTestId("terminal-disconnect-overlay")?.getAttribute("data-attention")).toBeNull();
  });
});

describe("reconnect strip: why the last attempt failed (#5395)", () => {
  const MISSING = "Serial port /dev/ttyUSB0 is not present.";
  const OTHER_DEVICE = "A different device (USB 1a86:7523) is on /dev/ttyUSB0. It was not opened.";

  function withReason(reconnect: ProjectedReconnect, lastAttemptError?: string) {
    return {
      ...reconnecting(reconnect),
      ...(lastAttemptError !== undefined ? { lastAttemptError } : {}),
    };
  }

  const reasonLine = () => byTestId("terminal-reconnect-last-attempt-reason")?.textContent;
  const announcement = () => byTestId("terminal-reconnect-strip-announcement")?.textContent ?? "";

  it("shows no reason line before an attempt has failed", async () => {
    await renderWith(withReason(waiting({ attempt: 0 })));
    expect(reasonLine()).toBeUndefined();
    expect(announcement()).not.toContain(LAST_ATTEMPT_PREFIX);
  });

  it("shows the region's reason as a secondary line while waiting", async () => {
    await renderWith(withReason(waiting({ attempt: 1, delayMs: 2_000 }), OTHER_DEVICE));
    expect(reasonLine()).toBe(`${LAST_ATTEMPT_PREFIX} ${OTHER_DEVICE}`);
    expect(announcement()).toBe(
      `Reconnecting… Attempt 2 of 10. ${LAST_ATTEMPT_PREFIX} ${OTHER_DEVICE}`
    );
    // The countdown line is unchanged by it.
    expect(byTestId("terminal-auto-reconnect-countdown")?.textContent).toBe(
      "Retrying in 2s · Attempt 2 of 10"
    );
  });

  it("announces the reason when it changes, not with every attempt or tick", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await renderWith(withReason(waiting({ attempt: 1, delayMs: 2_000 }), MISSING));
    const spoken: string[] = [announcement()];
    const record = () => {
      if (spoken[spoken.length - 1] !== announcement()) spoken.push(announcement());
    };

    // Countdown ticks: nothing new is spoken.
    act(() => vi.advanceTimersByTime(1_500));
    record();
    // The next attempt runs and fails the same way: only the attempt is spoken.
    harness.transport.setSession(
      TAB,
      withReason({ phase: "connecting", attempt: 2, delayMs: 0 }, MISSING)
    );
    await flushSessionRegion();
    record();
    harness.transport.setSession(TAB, withReason(waiting({ attempt: 2, delayMs: 4_000 }), MISSING));
    await flushSessionRegion();
    record();
    act(() => vi.advanceTimersByTime(1_500));
    record();
    // A different reason is news.
    harness.transport.setSession(
      TAB,
      withReason(waiting({ attempt: 3, delayMs: 8_000 }), OTHER_DEVICE)
    );
    await flushSessionRegion();
    record();
    act(() => vi.advanceTimersByTime(1_500));
    record();

    expect(spoken).toEqual([
      `Reconnecting… Attempt 2 of 10. ${LAST_ATTEMPT_PREFIX} ${MISSING}`,
      "Reconnecting… Attempt 3 of 10.",
      `Reconnecting… Attempt 4 of 10. ${LAST_ATTEMPT_PREFIX} ${OTHER_DEVICE}`,
    ]);
    // The visible line always shows the current reason.
    expect(reasonLine()).toBe(`${LAST_ATTEMPT_PREFIX} ${OTHER_DEVICE}`);
  });

  it("drops the reason line when the region clears it", async () => {
    await renderWith(withReason(waiting({ attempt: 1 }), MISSING));
    expect(reasonLine()).toBe(`${LAST_ATTEMPT_PREFIX} ${MISSING}`);
    harness.transport.setSession(TAB, withReason(waiting({ attempt: 0 })));
    await flushSessionRegion();
    expect(reasonLine()).toBeUndefined();
    expect(announcement()).not.toContain(LAST_ATTEMPT_PREFIX);
  });
});
