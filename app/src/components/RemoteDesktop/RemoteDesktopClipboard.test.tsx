/**
 * The remote desktop Clipboard popover (#8476): it is the shared toolbar
 * popover (same shell as Files), every section has a heading, and every
 * action names which way it copies — "Send … to remote" or
 * "Copy … to this computer".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { RemoteClipboardFile } from "@/types/remoteDesktop";

const hoisted = vi.hoisted(() => ({
  writeText: vi.fn(),
  status: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: hoisted.writeText }));

vi.mock("@/services/api", () => ({
  remoteDesktopClipboardImageStatus: hoisted.status,
  remoteDesktopCopyClipboardImage: vi.fn(),
  remoteDesktopSendClipboardImage: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: hoisted.toastSuccess,
    info: hoisted.toastInfo,
    error: hoisted.toastError,
  },
}));

import { RemoteDesktopClipboard } from "./RemoteDesktopClipboard";

let container: HTMLDivElement;
let root: Root;

function byTestId<T extends HTMLElement = HTMLElement>(testId: string): T | null {
  return container.querySelector<T>(`[data-testid="${testId}"]`);
}

const FILES: RemoteClipboardFile[] = [
  { index: 0, name: "report.pdf", relativePath: null, size: 12, isDir: false },
];

interface RenderOptions {
  draft?: string;
  viewOnly?: boolean;
  pending?: string | null;
  files?: RemoteClipboardFile[];
}

const handlers = {
  onDraftChange: vi.fn(),
  onUsePending: vi.fn(),
  onSend: vi.fn(async () => {}),
  onCopyFiles: vi.fn(async () => {}),
  onClose: vi.fn(),
};

async function render({
  draft = "",
  viewOnly = false,
  pending = null,
  files = [],
}: RenderOptions = {}) {
  await act(async () => {
    root.render(
      <RemoteDesktopClipboard
        sessionId="rd-1"
        viewOnly={viewOnly}
        draft={draft}
        pendingRemoteText={pending}
        files={files}
        {...handlers}
      />
    );
  });
}

function headings(): string[] {
  return Array.from(container.querySelectorAll("h3")).map((h) => h.textContent ?? "");
}

describe("RemoteDesktopClipboard", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    hoisted.status.mockResolvedValue({ supported: true, image: { width: 2, height: 3 } });
    hoisted.writeText.mockResolvedValue(undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is the shared toolbar popover, named Clipboard", async () => {
    await render();
    const panel = byTestId("remote-desktop-clipboard-panel");
    expect(panel?.classList.contains("rd-popover")).toBe(true);
    expect(panel?.getAttribute("role")).toBe("dialog");
    expect(panel?.getAttribute("aria-label")).toBe("Clipboard");
    // The close button is named for screen readers, not by a native title.
    const close = byTestId("remote-desktop-clipboard-close");
    expect(close?.getAttribute("aria-label")).toBe("Close");
    expect(close?.hasAttribute("title")).toBe(false);
  });

  it("gives every section a heading, the text section included", async () => {
    await render({ files: FILES });
    expect(headings()).toEqual(["Text", "Image", "Files"]);
  });

  it("names the direction of every action", async () => {
    await render({ draft: "hello", files: FILES });
    expect(byTestId("remote-desktop-clipboard-send")?.textContent).toBe("Send to remote");
    expect(byTestId("remote-desktop-clipboard-copy-text")?.textContent).toBe(
      "Copy to this computer"
    );
    expect(byTestId("remote-desktop-clipboard-copy-image")?.textContent).toBe(
      "Copy image to this computer"
    );
    expect(byTestId("remote-desktop-clipboard-send-image")?.textContent).toBe(
      "Send image to remote"
    );
    expect(byTestId("remote-desktop-clipboard-copy-files")?.textContent).toBe(
      "Copy files to this computer"
    );
  });

  it("draws every action with the Files popover's shared action (#9769)", async () => {
    await render({ draft: "hello", files: FILES });
    for (const id of [
      "remote-desktop-clipboard-send",
      "remote-desktop-clipboard-copy-text",
      "remote-desktop-clipboard-copy-image",
      "remote-desktop-clipboard-send-image",
      "remote-desktop-clipboard-copy-files",
    ]) {
      const button = byTestId(id);
      expect(button?.classList.contains("rd-popover-action"), id).toBe(true);
      expect(button?.classList.contains("ui-btn--secondary"), id).toBe(true);
      expect(button?.closest(".rd-popover-actions"), id).not.toBeNull();
    }
  });

  it("says the remote copied new text and offers to use it", async () => {
    await render({ draft: "typed", pending: "remote text" });
    const notice = byTestId("remote-desktop-clipboard-changed");
    expect(notice?.textContent).toContain("The remote copied new text");
    const use = byTestId<HTMLButtonElement>("remote-desktop-clipboard-apply");
    expect(use?.textContent).toBe("Use it");
    act(() => use?.click());
    expect(handlers.onUsePending).toHaveBeenCalledTimes(1);
  });

  it("copies the text to this computer's clipboard", async () => {
    await render({ draft: "kubectl get pods" });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-copy-text")?.click();
    });
    expect(hoisted.writeText).toHaveBeenCalledWith("kubectl get pods");
    expect(hoisted.toastSuccess).toHaveBeenCalledWith(
      "Text copied to this computer",
      expect.anything()
    );
  });

  it("reports a failed copy with its reason", async () => {
    hoisted.writeText.mockRejectedValue(new Error("clipboard busy"));
    await render({ draft: "x" });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-copy-text")?.click();
    });
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
    expect(hoisted.toastError).toHaveBeenCalledWith("Couldn't copy the text", expect.anything());
  });

  it("disables the copy when the text box is empty", async () => {
    await render({ draft: "" });
    expect(
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-copy-text")?.disabled ||
        byTestId("remote-desktop-clipboard-copy-text")?.getAttribute("aria-disabled") === "true"
    ).toBe(true);
  });

  it("hides every Send in a view-only session but keeps the copies", async () => {
    await render({ draft: "x", viewOnly: true });
    expect(byTestId("remote-desktop-clipboard-send")).toBeNull();
    expect(byTestId("remote-desktop-clipboard-send-image")).toBeNull();
    expect(byTestId("remote-desktop-clipboard-copy-text")).not.toBeNull();
    expect(byTestId("remote-desktop-clipboard-copy-image")).not.toBeNull();
  });

  it("closes on Escape and on the close button", async () => {
    await render();
    act(() => {
      byTestId("remote-desktop-clipboard-panel")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    act(() => byTestId<HTMLButtonElement>("remote-desktop-clipboard-close")?.click());
    expect(handlers.onClose).toHaveBeenCalledTimes(2);
  });
});
