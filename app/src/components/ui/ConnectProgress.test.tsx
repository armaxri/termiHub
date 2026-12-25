import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ConnectProgress, type ConnectStage } from "./ConnectProgress";
import { mockReducedMotion, type ReducedMotionMock } from "@/test/reducedMotion";

/** How often "Connection aborted" is on screen, and in the live announcement. */
function timesShown(root: Element | null | undefined): number {
  const copy = root?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll("[data-testid=content-overlay-live]").forEach((n) => n.remove());
  return copy?.textContent?.match(/Connection aborted/g)?.length ?? 0;
}
function timesAnnounced(root: Element | null | undefined): number {
  const live = root?.querySelector("[data-testid=content-overlay-live]");
  return live?.textContent?.match(/Connection aborted/g)?.length ?? 0;
}

let container: HTMLDivElement;
let root: Root;
let motion: ReducedMotionMock;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const STAGES: ConnectStage[] = [
  { id: "resolve", label: "Resolve", state: "done" },
  { id: "connect", label: "Connect", state: "active" },
  { id: "session", label: "Session", state: "pending" },
];

const T0 = 1_700_000_000_000;

function base(overrides: Partial<React.ComponentProps<typeof ConnectProgress>> = {}) {
  return (
    <ConnectProgress
      phase="connecting"
      target="192.168.0.42"
      typeLabel="Telnet"
      typeIcon={<span data-testid="type-icon" />}
      details={["port 23"]}
      stages={STAGES}
      status="TCP handshake with 192.168.0.42:23"
      startedAt={T0}
      deadlineAt={T0 + 90_000}
      now={T0 + 4_000}
      actions={<button type="button">Abort</button>}
      {...overrides}
    />
  );
}

const q = (sel: string) => container.querySelector(sel) as HTMLElement | null;

describe("ConnectProgress", () => {
  beforeEach(() => {
    motion = mockReducedMotion(false);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    motion.restore();
    vi.useRealTimers();
  });

  it("names the target and the connection type", () => {
    render(base());
    expect(q(".ui-content-overlay__heading")?.textContent).toBe("Connecting to 192.168.0.42");
    expect(container.textContent).toContain("Telnet");
    expect(container.textContent).toContain("port 23");
  });

  it("starts a shell rather than connecting to it (#8755)", () => {
    render(base({ target: "Zsh", typeLabel: "Local shell", details: [], startsShell: true }));
    expect(q(".ui-content-overlay__heading")?.textContent).toBe("Starting Zsh…");
    render(
      base({
        target: "Zsh",
        typeLabel: "Local shell",
        startsShell: true,
        phase: "retrying",
        attempt: { current: 2, max: 5 },
      })
    );
    expect(q(".ui-content-overlay__heading")?.textContent).toBe("Restarting Zsh…");
  });

  it("renders one step per stage with its state", () => {
    render(base());
    const steps = container.querySelectorAll<HTMLElement>(".ui-connect-progress__step");
    expect(Array.from(steps).map((s) => s.dataset.state)).toEqual(["done", "active", "pending"]);
    expect(steps[1].getAttribute("aria-current")).toBe("step");
  });

  it("shows elapsed and remaining time from one clock", () => {
    render(base());
    expect(q("[data-testid=connect-progress-time]")?.textContent).toBe(
      "4s elapsed · times out in 86s"
    );
  });

  it("drives the ring from CSS (negative delay = elapsed) so it never waits on a JS timer", () => {
    render(base());
    const ring = q(".ui-connect-progress__ring") as HTMLElement;
    expect(ring.style.getPropertyValue("--cp-duration")).toBe("90000ms");
    expect(ring.style.getPropertyValue("--cp-delay")).toBe("-4000ms");
    // The static fallback (reduced motion) matches the same instant.
    expect(ring.style.getPropertyValue("--cp-progress")).toBe(String(4 / 90));
  });

  it("keeps the animation delay fixed across ticks so the fill never jumps ahead", () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 4_000);
    render(base({ now: undefined }));
    const ring = () => q(".ui-connect-progress__ring") as HTMLElement;
    expect(ring().style.getPropertyValue("--cp-delay")).toBe("-4000ms");
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    // The readout and the reduced-motion fallback move on…
    expect(ring().style.getPropertyValue("--cp-progress")).toBe(String(7 / 90));
    // …but the running animation's delay is untouched.
    expect(ring().style.getPropertyValue("--cp-delay")).toBe("-4000ms");
  });

  it("starts a fresh ring when a new attempt starts (#5081)", () => {
    render(base());
    const first = q(".ui-connect-progress__ring") as HTMLElement;
    expect(first.style.getPropertyValue("--cp-delay")).toBe("-4000ms");
    // Retry: a new attempt 30s later, observed 1s after it started.
    const T1 = T0 + 30_000;
    render(base({ startedAt: T1, deadlineAt: T1 + 90_000, now: T1 + 1_000 }));
    const second = q(".ui-connect-progress__ring") as HTMLElement;
    expect(second).not.toBe(first);
    expect(second.style.getPropertyValue("--cp-delay")).toBe("-1000ms");
    expect(second.style.getPropertyValue("--cp-progress")).toBe(String(1 / 90));
  });

  it("exposes the ring to the live grade only while busy (#6268)", () => {
    render(base());
    const ring = q("[data-testid=connect-progress-ring]");
    expect(ring).not.toBeNull();
    expect(ring?.style.getPropertyValue("--cp-progress")).toBe(String(4 / 90));
    render(base({ phase: "aborted" }));
    expect(q("[data-testid=connect-progress-ring]")).toBeNull();
  });

  it("is indeterminate when there is no deadline", () => {
    render(base({ deadlineAt: undefined }));
    expect(q(".ui-connect-progress__ring--indeterminate")).not.toBeNull();
    expect(q("[data-testid=connect-progress-time]")?.textContent).toBe("4s elapsed");
  });

  it("keeps the comet (liveness cue) only with full motion", () => {
    render(base());
    expect(q(".ui-connect-progress__comet")).not.toBeNull();
    act(() => motion.set(true));
    expect(q(".ui-connect-progress__comet")).toBeNull();
  });

  it("ticks the readout while connecting when no fixed clock is given", () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    render(base({ now: undefined }));
    expect(q("[data-testid=connect-progress-time]")?.textContent).toContain("0s elapsed");
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(q("[data-testid=connect-progress-time]")?.textContent).toContain("3s elapsed");
  });

  it("shows the retry attempt and next-try countdown", () => {
    render(base({ phase: "retrying", attempt: { current: 2, max: 5, nextInSeconds: 3 } }));
    expect(q(".ui-content-overlay__heading")?.textContent).toBe("Reconnecting to 192.168.0.42");
    expect(container.textContent).toContain("Attempt 2 of 5 · next try in 3s");
  });

  it.each([
    ["failed", "Connection failed"],
    ["timeout", "Timed out"],
  ] as const)("renders the %s resting state with its error body", (phase, heading) => {
    render(base({ phase, error: <span data-testid="err">boom</span> }));
    expect(q(".ui-content-overlay__heading")?.textContent).toBe(heading);
    expect(q("[data-testid=err]")).not.toBeNull();
    expect(q(".ui-connect-progress__ring")).toBeNull();
    expect(q(".ui-connect-progress")?.dataset.phase).toBe(phase);
    expect(q("[aria-busy=true]")).toBeNull();
  });

  it("draws a failed connect with the failure octagon, like its toast (#8235)", () => {
    render(base({ phase: "failed", error: <span>boom</span> }));
    expect(q("svg.lucide-octagon-x")).not.toBeNull();
    expect(q("svg.lucide-circle-alert")).toBeNull();
  });

  // #8260: one event, one meaning. A timeout is a failure with another reason,
  // so its badge, failed stage and error box all take the failure tone.
  it.each([
    ["failed", "failure"],
    ["timeout", "failure"],
    ["aborted", "neutral"],
  ] as const)("gives the %s badge, stage and box one tone (%s)", (phase, tone) => {
    const stages: ConnectStage[] = [
      { id: "resolve", label: "Resolve", state: "done" },
      { id: "connect", label: "Connect", state: "failed" },
    ];
    render(base({ phase, stages, error: <span>boom</span> }));
    expect(q(".ui-connect-progress")?.dataset.tone).toBe(tone);
    const badge = q(".ui-connect-progress__badge");
    const step = q(".ui-connect-progress__step[data-state=failed] .ui-connect-progress__step-dot");
    if (tone === "failure") {
      expect(badge?.querySelector("svg.lucide-octagon-x.ui-meaning-tone--failure")).not.toBeNull();
      expect(badge?.querySelector("svg.lucide-clock")).toBeNull();
      expect(step?.querySelector("svg.lucide-x")).not.toBeNull();
      expect(q(".ui-connect-progress__error")).not.toBeNull();
    } else {
      expect(badge?.querySelector("svg.lucide-square")).not.toBeNull();
      expect(step?.querySelector("svg.lucide-square")).not.toBeNull();
      expect(q(".ui-connect-progress__error")).toBeNull();
    }
  });

  it("sets no resting tone while busy", () => {
    render(base({ phase: "connecting" }));
    expect(q(".ui-connect-progress")?.dataset.tone).toBeUndefined();
  });

  it("renders an abort neutrally: heading once, no error box (#8041)", () => {
    render(
      base({
        phase: "aborted",
        error: <span data-testid="err">Connection aborted.</span>,
        actions: <button data-testid="retry">Retry</button>,
      })
    );
    expect(q(".ui-content-overlay__heading")?.textContent).toBe("Connection aborted");
    expect(q("[data-testid=err]")).toBeNull();
    expect(q(".ui-connect-progress__error")).toBeNull();
    // Once on screen and once in the announcement, never repeated.
    expect(timesShown(container)).toBe(1);
    expect(timesAnnounced(container)).toBe(1);
    expect(q("[data-testid=retry]")).not.toBeNull();
    expect(q(".ui-connect-progress")?.dataset.phase).toBe("aborted");
  });

  it("marks the busy phases aria-busy", () => {
    render(base());
    expect(q("[aria-busy=true]")).not.toBeNull();
  });
});
