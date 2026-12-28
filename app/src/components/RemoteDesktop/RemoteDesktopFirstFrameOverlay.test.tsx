/**
 * The "waiting for the first frame" overlay of a graphical tab (#5626): a
 * session that is up but has painted nothing yet shows its stage instead of a
 * blank pane, and after the timeout a "No picture" error with Retry / Edit /
 * Close tab.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  MOVED_NO_FRAME_HINT,
  NO_FRAME_HINT,
  RemoteDesktopFirstFrameOverlay,
} from "./RemoteDesktopFirstFrameOverlay";

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(
  timedOut: boolean,
  opts: { via?: string | null; editable?: boolean; protocol?: string } = {}
) {
  const onRetry = vi.fn();
  const onEditConnection = vi.fn();
  const onCloseTab = vi.fn();
  const onAbort = vi.fn();
  act(() =>
    root.render(
      <RemoteDesktopFirstFrameOverlay
        host="desk"
        protocol={opts.protocol ?? "vnc"}
        via={opts.via ?? null}
        timedOut={timedOut}
        onRetry={onRetry}
        onEditConnection={opts.editable === false ? undefined : onEditConnection}
        onCloseTab={onCloseTab}
        onAbort={onAbort}
      />
    )
  );
  return { onRetry, onEditConnection, onCloseTab, onAbort };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("RemoteDesktopFirstFrameOverlay", () => {
  it("shows the waiting stage while no frame has painted", () => {
    render(false);
    const overlay = q("remote-desktop-overlay-first-frame");
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toContain("Connected, waiting for the picture");
    expect(overlay?.textContent).toContain("Picture");
    expect(overlay?.textContent).not.toMatch(/frame/i);
    expect(q("remote-desktop-overlay-no-frame")).toBeNull();
  });

  it.each([
    ["rdp", "lucide-laptop"],
    ["vnc", "lucide-screen-share"],
  ])(
    "draws the %s type glyph in the hero and the chip, never the monitor (#8280)",
    (protocol, glyph) => {
      render(false, { protocol });
      const overlay = q("remote-desktop-overlay-first-frame");
      expect(
        overlay?.querySelector(`[data-testid="connect-progress-ring"] svg.${glyph}`)
      ).not.toBeNull();
      expect(overlay?.querySelector(`.ui-chip__icon svg.${glyph}`)).not.toBeNull();
      expect(overlay?.querySelector("svg.lucide-monitor")).toBeNull();
    }
  );

  it("heads the wait with the pending step, never 'Connecting to' (#5836)", () => {
    render(false);
    const heading = container.querySelector(".ui-content-overlay__heading")?.textContent;
    expect(heading).toBe("Waiting for the desktop…");
    expect(q("remote-desktop-overlay-first-frame")?.textContent).not.toContain("Connecting to");
  });

  it("offers Abort while waiting for the first frame (#5836)", () => {
    const { onAbort, onRetry } = render(false);
    const abort = q("remote-desktop-first-frame-abort");
    expect(abort?.textContent).toBe("Abort");
    act(() => abort?.click());
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("names the SSH gateway of a tunnelled session", () => {
    render(false, { via: "arne@bastion" });
    const overlay = q("remote-desktop-overlay-first-frame");
    expect(overlay?.textContent).toContain("Jump host");
    expect(overlay?.textContent).toContain("via SSH arne@bastion");
  });

  it("rests on a no-picture error with Retry, Edit and Close tab after the timeout", () => {
    const { onRetry, onEditConnection, onCloseTab } = render(true);
    expect(q("remote-desktop-overlay-first-frame")).toBeNull();
    const overlay = q("remote-desktop-overlay-no-frame");
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toContain("No picture from the remote desktop");
    act(() => q("remote-desktop-first-frame-retry")?.click());
    act(() => q("remote-desktop-first-frame-edit")?.click());
    act(() => q("remote-desktop-first-frame-close-tab")?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onEditConnection).toHaveBeenCalledTimes(1);
    expect(onCloseTab).toHaveBeenCalledTimes(1);
  });

  it("shows the no-picture advice as the plain hint, not a raw error (#8478)", () => {
    render(true);
    const overlay = q("remote-desktop-overlay-no-frame");
    // Advice is body text, like every failure's hint; the red monospace box
    // is for a backend's raw words, and there are none here.
    expect(overlay?.querySelector(".ui-connect-progress__error")).toBeNull();
    const hint = overlay?.querySelector(".terminal-connection-overlay__hint-text");
    expect(hint?.textContent).toBe(NO_FRAME_HINT);
    expect(q("terminal-connection-error-details")).toBeNull();
  });

  it("offers Edit connection right after Retry, in the shared failure row (#8478)", () => {
    render(true);
    const order = [
      ...(q("remote-desktop-overlay-no-frame")?.querySelectorAll("button[data-testid]") ?? []),
    ].map((b) => b.getAttribute("data-testid"));
    expect(order).toEqual([
      "remote-desktop-first-frame-retry",
      "remote-desktop-first-frame-edit",
      "remote-desktop-first-frame-close-tab",
    ]);
    expect(q("remote-desktop-first-frame-edit")?.textContent).toContain("Edit connection");
  });

  it("offers no Edit for a tab not opened from a saved connection", () => {
    render(true, { editable: false });
    expect(q("remote-desktop-first-frame-edit")).toBeNull();
    expect(q("remote-desktop-first-frame-retry")).not.toBeNull();
  });
});

describe("RemoteDesktopFirstFrameOverlay — a tab moved from another window (#9289)", () => {
  function renderMoved(timedOut: boolean, requestError: string | null = null) {
    const onRetry = vi.fn();
    const onCloseTab = vi.fn();
    const onRequestFrame = vi.fn();
    act(() =>
      root.render(
        <RemoteDesktopFirstFrameOverlay
          host="desk"
          protocol="rdp"
          via={null}
          timedOut={timedOut}
          onRetry={onRetry}
          onEditConnection={vi.fn()}
          onCloseTab={onCloseTab}
          onAbort={vi.fn()}
          moved={{ requestError, onRequestFrame }}
        />
      )
    );
    return { onRetry, onCloseTab, onRequestFrame };
  }

  it("says the desktop is being shown here, with no Abort that would end the session", () => {
    renderMoved(false);
    const wait = q("remote-desktop-moved-view");
    expect(wait?.textContent).toContain("Showing desk in this window");
    expect(wait?.textContent).toContain("Still connected");
    expect(wait?.textContent).not.toMatch(/reconnecting/i);
    expect(q("remote-desktop-first-frame-abort")).toBeNull();
  });

  it("rests after the timeout on Request the picture again, Reconnect and Close tab", () => {
    const { onRetry, onCloseTab, onRequestFrame } = renderMoved(true);
    const resting = q("remote-desktop-moved-no-frame");
    const order = [...(resting?.querySelectorAll("button[data-testid]") ?? [])].map((b) =>
      b.getAttribute("data-testid")
    );
    expect(order).toEqual([
      "remote-desktop-moved-request-frame",
      "remote-desktop-moved-reconnect",
      "remote-desktop-moved-close-tab",
    ]);
    expect(resting?.querySelector(".terminal-connection-overlay__hint-text")?.textContent).toBe(
      MOVED_NO_FRAME_HINT
    );
    // A timeout has no backend words to show.
    expect(q("terminal-connection-error-details")).toBeNull();
    act(() => q("remote-desktop-moved-request-frame")?.click());
    act(() => q("remote-desktop-moved-reconnect")?.click());
    act(() => q("remote-desktop-moved-close-tab")?.click());
    expect(onRequestFrame).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onCloseTab).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed request's words behind Details", () => {
    renderMoved(false, "frame channel closed");
    expect(q("remote-desktop-moved-no-frame")).not.toBeNull();
    expect(q("terminal-connection-error-details")?.textContent).toContain("frame channel closed");
  });
});
