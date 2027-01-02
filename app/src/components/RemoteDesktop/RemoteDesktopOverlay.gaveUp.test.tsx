/**
 * A remote desktop whose auto-reconnect gave up rests on the terminal's
 * gave-up screen (#9886): the last attempt's cause in plain words (the hint
 * shown, the raw text behind Details), the "termiHub tried N times" note, and
 * Reconnect, the network step and Edit connection, in the reconnecting
 * screen's order. The give-up state carries the last attempt's typed code, so
 * the tab passes its kind. A lost link without a spent budget is unchanged.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RemoteDesktopOverlay } from "./RemoteDesktopOverlay";
import { MAX_RECONNECT_ATTEMPTS } from "@/types/remoteDesktop";
import { connectionErrorHint, type ConnectionErrorKind } from "@/utils/connectionErrorHints";
import { getPlatform } from "@/utils/platform";

const HOST = "desk.example";
const REFUSED = `RDP TCP connect to ${HOST}:3389 failed: Connection refused (os error 61)`;
const UNREACHABLE = `RDP TCP connect to ${HOST}:3389 failed: No route to host (os error 65)`;
const gaveUp = (reason: string) =>
  `Reconnect failed after ${MAX_RECONNECT_ATTEMPTS} attempts: ${reason}`;

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function buttonLabels(): string[] {
  const row = container.querySelector(".ui-content-overlay__actions");
  return Array.from(row?.querySelectorAll("button") ?? []).map((b) => b.textContent ?? "");
}

function render(
  message: string | null,
  overrides: Partial<{
    attempts: number;
    editable: boolean;
    via: string | null;
    errorKind: ConnectionErrorKind;
  }> = {}
) {
  const onReconnect = vi.fn();
  const onCloseTab = vi.fn();
  const onEditConnection = vi.fn();
  act(() => {
    root.render(
      <RemoteDesktopOverlay
        state="disconnected"
        host={HOST}
        via={overrides.via ?? null}
        reconnectAttempt={overrides.attempts ?? MAX_RECONNECT_ATTEMPTS}
        message={message}
        errorKind={overrides.errorKind ?? "other"}
        onCancel={vi.fn()}
        onCancelConnect={vi.fn()}
        onReconnect={onReconnect}
        onCloseTab={onCloseTab}
        onEditConnection={overrides.editable === false ? undefined : onEditConnection}
        isActive
      />
    );
  });
  return { onReconnect, onCloseTab, onEditConnection };
}

describe("RemoteDesktopOverlay — reconnect gave up (#9886)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names the last attempt's cause in plain words, with the raw text behind Details", () => {
    render(gaveUp(REFUSED), { errorKind: "refused" });
    const hint = connectionErrorHint("rdp", "refused", getPlatform());
    expect(hint).not.toBeNull();
    const cause = query("remote-desktop-ended-last-error");
    const line = cause?.querySelector(".terminal-failure-cause__line");
    expect(line?.textContent).toContain(hint!.text);
    expect(line?.textContent).not.toContain("os error 61");
    expect(
      cause?.querySelector("[data-testid=terminal-connection-error-details]")?.textContent
    ).toContain("os error 61");
    // The note and the lost-link line stay.
    expect(query("remote-desktop-reconnect-gave-up")?.textContent).toBe(
      `termiHub tried ${MAX_RECONNECT_ATTEMPTS} times and stopped.`
    );
    expect(query("remote-desktop-ended-cause")?.textContent).toBe(
      `The connection to ${HOST} was lost.`
    );
    // Announced in the words it is shown in.
    expect(query("content-overlay-live")?.textContent ?? "").toContain(hint!.text);
  });

  it("offers Reconnect (primary, focused), Edit connection and Close tab", () => {
    const { onReconnect, onEditConnection, onCloseTab } = render(gaveUp(REFUSED), {
      errorKind: "refused",
    });
    expect(buttonLabels()).toEqual(["Reconnect", "Edit connection", "Close tab"]);
    const reconnect = query("remote-desktop-reconnect");
    expect(reconnect?.className).toContain("primary");
    expect(document.activeElement).toBe(reconnect);
    act(() => reconnect?.click());
    expect(onReconnect).toHaveBeenCalledOnce();
    act(() => query("remote-desktop-ended-edit")?.click());
    expect(onEditConnection).toHaveBeenCalledOnce();
    act(() => query("remote-desktop-close-tab")?.click());
    expect(onCloseTab).toHaveBeenCalledOnce();
  });

  it("an unreachable host gets Ping host after Reconnect, before Edit connection", () => {
    render(gaveUp(UNREACHABLE), { errorKind: "unreachable" });
    expect(query("remote-desktop-ended-network-step")).not.toBeNull();
    expect(buttonLabels()).toEqual(["Reconnect", "Ping host", "Edit connection", "Close tab"]);
  });

  it("a tunnelled host leaves the network step to the gateway", () => {
    render(gaveUp(UNREACHABLE), { errorKind: "unreachable", via: "me@jump" });
    expect(query("remote-desktop-ended-network-step")).toBeNull();
  });

  it("no Edit connection for a tab not opened from a saved connection", () => {
    render(gaveUp(REFUSED), { errorKind: "refused", editable: false });
    expect(query("remote-desktop-ended-edit")).toBeNull();
    expect(buttonLabels()).toEqual(["Reconnect", "Close tab"]);
  });

  it("centres the last attempt's cause in the overlay's column (#10075)", () => {
    render(gaveUp(REFUSED), { errorKind: "refused" });
    const cause = query("remote-desktop-ended-last-error");
    expect(cause?.classList.contains("terminal-failure-cause--centered")).toBe(true);
  });

  it("an unclassified last error is the cause line itself, with Edit connection", () => {
    render(gaveUp("The RDP server reset the connection."));
    const cause = query("remote-desktop-ended-last-error");
    expect(cause?.textContent).toBe("The RDP server reset the connection.");
    expect(buttonLabels()).toEqual(["Reconnect", "Edit connection", "Close tab"]);
  });

  it("a lost link without a spent budget is unchanged: Reconnect and Close tab only", () => {
    render(`The connection to ${HOST} was lost.`, { attempts: 0 });
    expect(query("remote-desktop-ended-last-error")).toBeNull();
    expect(query("remote-desktop-ended-edit")).toBeNull();
    expect(buttonLabels()).toEqual(["Reconnect", "Close tab"]);
  });
});
