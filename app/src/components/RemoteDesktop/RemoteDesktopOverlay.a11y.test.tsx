/**
 * Screen-reader announcement and focus handling of the remote-desktop resting
 * (non-busy) overlay states (#4514, follow-up to #4331): failures are announced
 * assertively, intentional closes politely, each exactly once with the backend
 * message; the primary action takes focus only in the active tab; and axe passes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { RemoteDesktopOverlay } from "./RemoteDesktopOverlay";
import { checkA11y } from "@/test/axe";
import type { GraphicalSessionState } from "@/types/remoteDesktop";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(state: GraphicalSessionState, message: string | null, isActive = true): void {
  act(() => {
    root.render(
      <RemoteDesktopOverlay
        state={state}
        host="rd-host"
        reconnectAttempt={0}
        message={message}
        onCancel={vi.fn()}
        onCancelConnect={vi.fn()}
        onReconnect={vi.fn()}
        onCloseTab={vi.fn()}
        isActive={isActive}
      />
    );
  });
}

function liveRegion(): HTMLElement {
  const regions = container.querySelectorAll<HTMLElement>(
    "[role='status'], [role='alert'], [aria-live]"
  );
  expect(regions).toHaveLength(1);
  return regions[0];
}

function retryButton(): HTMLElement | null {
  return container.querySelector('[data-testid="remote-desktop-retry"]');
}

describe("RemoteDesktopOverlay resting-state announcement (#4514)", () => {
  it.each([
    ["connectFailed", "Connection failed. rd-host: Connection refused"],
    ["disconnected", "Session ended. Connection refused"],
  ] as const)("announces %s assertively with its message", (state, spoken) => {
    render(state, "Connection refused");
    const region = liveRegion();
    expect(region.getAttribute("role")).toBe("alert");
    expect(region.textContent).toBe(spoken);
  });

  it("announces an auth failure assertively, in the words it shows (#5377, #6481)", () => {
    render("authFailed", "Invalid password");
    const region = liveRegion();
    expect(region.getAttribute("role")).toBe("alert");
    expect(region.textContent).toBe(
      "Sign-in rejected. rd-host: The server rejected the sign-in. Check the user name, domain and password."
    );
  });

  it.each([
    ["serverClosed", "Session ended. rd-host ended the session."],
    ["closed", "Session ended. You disconnected from rd-host."],
  ] as const)("announces %s politely, with its cause (#7113)", (state, spoken) => {
    render(state, null);
    const region = liveRegion();
    expect(region.getAttribute("role")).toBe("status");
    expect(region.textContent).toBe(spoken);
    const body = container.querySelector(".ui-content-overlay") as HTMLElement;
    const describedBy = body.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    // The chips (type and host, #8478) and the cause line describe it.
    const described = (describedBy as string)
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(described).toContain(spoken.replace("Session ended. ", ""));
  });

  it("focuses Retry in the active tab only", () => {
    render("connectFailed", "Connection refused");
    expect(document.activeElement).toBe(retryButton());
    act(() => root.unmount());
    root = createRoot(container);
    (document.activeElement as HTMLElement | null)?.blur();
    render("connectFailed", "Connection refused", false);
    expect(retryButton()).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("has no axe violations", async () => {
    render("authFailed", "Invalid password");
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
