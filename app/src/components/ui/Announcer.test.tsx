import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Announcer } from "./Announcer";
import { ANNOUNCE_COALESCE_MS, announce, resetAnnouncerForTest } from "@/services/announcer";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  resetAnnouncerForTest();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Announcer />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetAnnouncerForTest();
  vi.useRealTimers();
});

function region(kind: "polite" | "assertive"): HTMLElement {
  return container.querySelector(`[data-testid='app-announcer-${kind}']`) as HTMLElement;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("Announcer (#6595)", () => {
  it("mounts one empty, visually hidden polite and assertive region", () => {
    expect(region("polite").getAttribute("role")).toBe("status");
    expect(region("polite").getAttribute("aria-live")).toBe("polite");
    expect(region("assertive").getAttribute("role")).toBe("alert");
    expect(region("assertive").getAttribute("aria-live")).toBe("assertive");
    for (const kind of ["polite", "assertive"] as const) {
      expect(region(kind).className).toBe("ui-visually-hidden");
      expect(region(kind).textContent).toBe("");
    }
  });

  it("writes an announcement into the region of its politeness only", async () => {
    announce("prod-db disconnected (tab in pane 2)", "assertive");
    await advance(ANNOUNCE_COALESCE_MS + 100);
    expect(region("assertive").textContent).toBe("prod-db disconnected (tab in pane 2).");
    expect(region("polite").textContent).toBe("");

    announce("Connected to edge");
    await advance(ANNOUNCE_COALESCE_MS + 100);
    expect(region("polite").textContent).toBe("Connected to edge.");
    expect(region("assertive").textContent).toBe("prod-db disconnected (tab in pane 2).");
  });

  it("clears a message after a while so it is not found later", async () => {
    announce("Connected to edge");
    await advance(ANNOUNCE_COALESCE_MS + 100);
    expect(region("polite").textContent).toBe("Connected to edge.");
    await advance(11_000);
    expect(region("polite").textContent).toBe("");
  });
});
