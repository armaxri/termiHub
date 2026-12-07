/**
 * Focus handling of the remote-desktop Files popover (#6593): focus moves into
 * the popover when it opens and returns to the toolbar's Files button when
 * Escape or the X closes it, never to the page body.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { RemoteDesktopFilesStatus } from "@/hooks/useRemoteDesktopFiles";
import { RemoteDesktopFiles } from "./RemoteDesktopFiles";

vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => ({ queue: {}, minimized: false }),
}));

vi.mock("./browseRemoteFiles", () => ({ listRemoteFolders: vi.fn() }));

const READY: RemoteDesktopFilesStatus = {
  status: "ready",
  channel: { kind: "ssh", host: "tiger-box", user: "arne", sameHost: true },
  agentId: null,
  defaultDir: "/home/arne/Desktop",
};

/** The toolbar's Files button plus the popover it toggles, as the tab wires them. */
function Harness({ onBrowse }: { onBrowse?: () => void }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="files-btn"
        onClick={() => setOpen((o) => !o)}
      >
        Files
      </button>
      <button type="button" data-testid="elsewhere">
        Elsewhere
      </button>
      {open && (
        <RemoteDesktopFiles
          sessionId="rd-1"
          files={READY}
          destDir={null}
          onUpload={() => Promise.resolve()}
          onBrowse={() => {
            onBrowse?.();
            setOpen(false);
          }}
          onRetry={() => {}}
          onClose={() => setOpen(false)}
          returnFocusRef={buttonRef}
        />
      )}
    </>
  );
}

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!el) throw new Error(`missing ${testId}`);
  return el;
}

/** Open the popover the way a mouse click does in WKWebView: the button never takes focus. */
function openPopover() {
  act(() => query("files-btn").click());
}

describe("RemoteDesktopFiles focus (#6593)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(withTooltip(<Harness />)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("moves focus into the popover when it opens", () => {
    openPopover();
    expect(document.activeElement).toBe(query("remote-desktop-files"));
  });

  it("returns focus to the Files button when Escape closes it", () => {
    openPopover();
    act(() => {
      query("remote-desktop-files").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    expect(document.querySelector('[data-testid="remote-desktop-files"]')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(query("files-btn"));
  });

  it("returns focus to the Files button when the X closes it", () => {
    openPopover();
    act(() => {
      query("remote-desktop-files-close").focus();
      query("remote-desktop-files-close").click();
    });
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(query("files-btn"));
  });

  it("leaves focus where it went when something else claimed it", () => {
    act(() => root.render(withTooltip(<Harness onBrowse={() => query("elsewhere").focus()} />)));
    openPopover();
    act(() => query("remote-desktop-files-browse").click());
    expect(document.activeElement).toBe(query("elsewhere"));
  });
});
