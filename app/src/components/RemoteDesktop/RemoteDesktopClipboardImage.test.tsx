import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { ClipboardImageStatus } from "@/types/remoteDesktop";

const hoisted = vi.hoisted(() => ({
  status: vi.fn(),
  copy: vi.fn(),
  send: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/services/api", () => ({
  remoteDesktopClipboardImageStatus: hoisted.status,
  remoteDesktopCopyClipboardImage: hoisted.copy,
  remoteDesktopSendClipboardImage: hoisted.send,
}));

vi.mock("sonner", () => ({
  toast: {
    success: hoisted.toastSuccess,
    info: hoisted.toastInfo,
    error: hoisted.toastError,
  },
}));

import { RemoteDesktopClipboardImage } from "./RemoteDesktopClipboardImage";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

async function render(status: ClipboardImageStatus, viewOnly = false) {
  hoisted.status.mockResolvedValue(status);
  await act(async () => {
    root.render(<RemoteDesktopClipboardImage sessionId="rd-1" viewOnly={viewOnly} />);
  });
}

async function click(testId: string) {
  await act(async () => {
    query(testId)?.click();
  });
}

describe("RemoteDesktopClipboardImage", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders nothing when the protocol has no image clipboard", async () => {
    await render({ supported: false, image: null });
    expect(hoisted.status).toHaveBeenCalledWith("rd-1");
    expect(query("remote-desktop-clipboard-image")).toBeNull();
  });

  it("shows the remote image's dimensions and a copy action", async () => {
    await render({ supported: true, image: { width: 640, height: 480 } });
    expect(query("remote-desktop-clipboard-image-meta")?.textContent).toBe(
      "Remote image · 640 × 480"
    );
    expect(query("remote-desktop-clipboard-copy-image")).not.toBeNull();
    expect(query("remote-desktop-clipboard-send-image")).not.toBeNull();
  });

  it("hides copy when the remote holds no image", async () => {
    await render({ supported: true, image: null });
    expect(query("remote-desktop-clipboard-image-meta")?.textContent).toBe(
      "The remote has not copied an image"
    );
    expect(query("remote-desktop-clipboard-copy-image")).toBeNull();
  });

  it("hides send in a view-only session", async () => {
    await render({ supported: true, image: { width: 1, height: 1 } }, true);
    expect(query("remote-desktop-clipboard-send-image")).toBeNull();
    expect(query("remote-desktop-clipboard-copy-image")).not.toBeNull();
  });

  it("copies the remote image and confirms with its size", async () => {
    await render({ supported: true, image: { width: 2, height: 3 } });
    hoisted.copy.mockResolvedValue({ width: 2, height: 3 });
    await click("remote-desktop-clipboard-copy-image");
    expect(hoisted.copy).toHaveBeenCalledWith("rd-1");
    // Confirmed in place, in the open popover (#9887), not in a toast.
    expect(query("remote-desktop-clipboard-image-status")?.textContent).toBe(
      "Image copied to this computer (2 × 3)"
    );
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it("sends the local image and confirms with its size", async () => {
    await render({ supported: true, image: null });
    hoisted.send.mockResolvedValue({ width: 800, height: 600 });
    await click("remote-desktop-clipboard-send-image");
    expect(hoisted.send).toHaveBeenCalledWith("rd-1");
    expect(query("remote-desktop-clipboard-image-status")?.textContent).toBe(
      "Image sent to remote (800 × 600)"
    );
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it("tells the user when the local clipboard holds no image", async () => {
    await render({ supported: true, image: null });
    hoisted.send.mockResolvedValue(null);
    await click("remote-desktop-clipboard-send-image");
    expect(query("remote-desktop-clipboard-image-status")?.textContent).toBe(
      "No image on this computer's clipboard"
    );
    expect(hoisted.toastInfo).not.toHaveBeenCalled();
  });

  it("tells the user in place when the remote holds no image to copy", async () => {
    await render({ supported: true, image: { width: 2, height: 3 } });
    hoisted.copy.mockResolvedValue(null);
    await click("remote-desktop-clipboard-copy-image");
    expect(query("remote-desktop-clipboard-image-status")?.textContent).toBe(
      "No remote image to copy"
    );
    expect(hoisted.toastInfo).not.toHaveBeenCalled();
  });

  it("shows an error toast when the local image exceeds the 32 MiB cap (#4088)", async () => {
    await render({ supported: true, image: null });
    // The structured IPC envelope `remote_desktop_send_clipboard_image` rejects
    // with when the host image is over the clipboard-image byte cap.
    const capMessage =
      "Invalid params: local clipboard image rejected: clipboard image of 33562624 bytes " +
      "exceeds the 33554432-byte cap";
    hoisted.send.mockRejectedValue({ code: "invalid_params", message: capMessage, details: null });
    await click("remote-desktop-clipboard-send-image");
    expect(hoisted.send).toHaveBeenCalledWith("rd-1");
    expect(hoisted.toastError).toHaveBeenCalledTimes(1);
    // A literal title naming the action, with the cap message as the reason (#7012).
    expect(hoisted.toastError.mock.calls[0][0]).toBe("Couldn't send the image");
    // Routed through ui/toast (#4333), so the error persists until dismissed
    // instead of sonner's default auto-dismiss.
    expect(hoisted.toastError.mock.calls[0][1]).toMatchObject({
      description: capMessage,
      duration: Infinity,
    });
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
    expect(hoisted.toastInfo).not.toHaveBeenCalled();
    // The button returns to idle so the user can retry with a smaller image.
    const send = query("remote-desktop-clipboard-send-image") as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    expect(send.textContent).toContain("Send image to remote");
  });
});
