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
import { withTooltip } from "@/test/tooltip";
import { offReasonOf } from "@/test/offReason";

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
  onSend: vi.fn(async () => true),
  onCopyFiles: vi.fn(async () => 0),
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
      withTooltip(
        <RemoteDesktopClipboard
          sessionId="rd-1"
          viewOnly={viewOnly}
          draft={draft}
          pendingRemoteText={pending}
          files={files}
          {...handlers}
        />
      )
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

  it("lists Send before Copy in every section, in one shared action layout (#10076)", async () => {
    await render({ draft: "hello", files: FILES });
    // Wait for the image section's status to load.
    await act(async () => {});
    const order = (section: string) =>
      Array.from(
        byTestId(section)?.querySelectorAll<HTMLElement>(
          ".rd-clipboard__actions .rd-popover-action"
        ) ?? []
      ).map((b) => b.dataset.testid);
    const textSection = container.querySelector<HTMLElement>('section[aria-label="Text"]');
    expect(
      Array.from(
        textSection?.querySelectorAll<HTMLElement>(".rd-clipboard__actions .rd-popover-action") ??
          []
      ).map((b) => b.dataset.testid)
    ).toEqual(["remote-desktop-clipboard-send", "remote-desktop-clipboard-copy-text"]);
    expect(order("remote-desktop-clipboard-image")).toEqual([
      "remote-desktop-clipboard-send-image",
      "remote-desktop-clipboard-copy-image",
    ]);
    expect(order("remote-desktop-clipboard-files")).toEqual([
      "remote-desktop-clipboard-copy-files",
    ]);
  });

  it("draws each remote file with the file browser's file / folder glyph (#10076)", async () => {
    await render({
      files: [...FILES, { index: 1, name: "photos", relativePath: null, size: 0, isDir: true }],
    });
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".rd-clipboard__file"));
    expect(rows.map((r) => r.textContent)).toEqual(["report.pdf", "photos"]);
    const [file, folder] = rows;
    expect(file.querySelector("svg.file-browser__icon")).not.toBeNull();
    expect(file.querySelector(".file-browser__icon--folder")).toBeNull();
    expect(folder.querySelector("svg.file-browser__icon--folder")).not.toBeNull();
    // The glyph is decoration; the row still names the kind for screen readers.
    expect(file.getAttribute("aria-label")).toBe("report.pdf, file");
    expect(folder.getAttribute("aria-label")).toBe("photos, folder");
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
    // Confirmed in the open popover, next to the button (#9887), not in a toast.
    expect(byTestId("remote-desktop-clipboard-text-status")?.textContent).toBe(
      "Text copied to this computer"
    );
    expect(byTestId("remote-desktop-clipboard-text-status")?.getAttribute("role")).toBe("status");
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
    expect(hoisted.toastInfo).not.toHaveBeenCalled();
  });

  it("confirms a send in place, not in a toast (#9887)", async () => {
    await render({ draft: "hello" });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-send")?.click();
    });
    expect(handlers.onSend).toHaveBeenCalledTimes(1);
    expect(byTestId("remote-desktop-clipboard-text-status")?.textContent).toBe(
      "Text sent to remote"
    );
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it("shows nothing in place when the send failed (its failure toasts)", async () => {
    handlers.onSend.mockResolvedValueOnce(false);
    await render({ draft: "hello" });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-send")?.click();
    });
    expect(byTestId("remote-desktop-clipboard-text-status")?.textContent).toBe("");
  });

  it("drops the text confirmation once the box changes", async () => {
    await render({ draft: "hello" });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-send")?.click();
    });
    await render({ draft: "hello again" });
    expect(byTestId("remote-desktop-clipboard-text-status")?.textContent).toBe("");
  });

  it("confirms the files copy in place with the count (#9887)", async () => {
    handlers.onCopyFiles.mockResolvedValueOnce(2);
    await render({ files: FILES });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-copy-files")?.click();
    });
    expect(byTestId("remote-desktop-clipboard-files-status")?.textContent).toBe(
      "2 files copied to this computer — paste into any app"
    );
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it("uses the singular for one copied file", async () => {
    handlers.onCopyFiles.mockResolvedValueOnce(1);
    await render({ files: FILES });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-copy-files")?.click();
    });
    expect(byTestId("remote-desktop-clipboard-files-status")?.textContent).toBe(
      "1 file copied to this computer — paste into any app"
    );
  });

  it("says in place when no files could be copied", async () => {
    handlers.onCopyFiles.mockResolvedValueOnce(0);
    await render({ files: FILES });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-copy-files")?.click();
    });
    expect(byTestId("remote-desktop-clipboard-files-status")?.textContent).toBe(
      "No remote files to paste"
    );
    expect(hoisted.toastInfo).not.toHaveBeenCalled();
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

  it("turns both text actions off with a reason while the box is empty (#9887)", async () => {
    await render({ draft: "" });
    const send = byTestId<HTMLButtonElement>("remote-desktop-clipboard-send")!;
    const copy = byTestId<HTMLButtonElement>("remote-desktop-clipboard-copy-text")!;
    expect(send.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(send)).toContain("Type or paste text to send");
    expect(copy.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(copy)).toContain("The box is empty");
  });

  it("never sends an empty box, which would clear the remote clipboard (#9887)", async () => {
    await render({ draft: "" });
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-send")?.click();
    });
    expect(handlers.onSend).not.toHaveBeenCalled();
    expect(byTestId("remote-desktop-clipboard-text-status")?.textContent).toBe("");
  });

  it("turns both text actions on once the box holds text", async () => {
    await render({ draft: "x" });
    expect(byTestId("remote-desktop-clipboard-send")?.getAttribute("aria-disabled")).not.toBe(
      "true"
    );
    expect(byTestId("remote-desktop-clipboard-copy-text")?.getAttribute("aria-disabled")).not.toBe(
      "true"
    );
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
