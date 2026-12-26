/**
 * How "Edit in VS Code" reports an upload (#7726): a failed upload names the
 * kept copy and offers Retry and its folder; a conflict offers Overwrite and
 * writes nothing on its own; an unchanged copy is a note, not a save.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import type { VscodeEditCompleteEvent } from "@/types/generated/VscodeEditCompleteEvent";
import { flushAsync } from "@/test/flushAsync";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  failure: vi.fn(),
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: toastMock };
});
const reveal = vi.hoisted(() => vi.fn());
vi.mock("@/components/TransferQueue/revealDownload", () => ({
  revealContainingFolder: reveal,
}));

import { showVscodeEditOutcome } from "./vscodeEditFeedback";

const KEPT = "/home/me/.cache/termihub/vscode-edit/e1/nginx.conf";

function event(over: Partial<VscodeEditCompleteEvent>): VscodeEditCompleteEvent {
  return {
    editId: "e1",
    remotePath: "/etc/nginx/nginx.conf",
    success: false,
    outcome: "failed",
    error: null,
    localPath: null,
    ...over,
  };
}

function lastFailure(): ToastFailure {
  const calls = toastMock.failure.mock.calls;
  return calls[calls.length - 1]?.[0] as ToastFailure;
}

describe("showVscodeEditOutcome", () => {
  const refresh = vi.fn();
  const upload = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("confirms a save and reloads the listing", () => {
    showVscodeEditOutcome(event({ outcome: "saved", success: true }), { refresh, upload });

    expect(toastMock.success).toHaveBeenCalledWith(expect.stringContaining("nginx.conf"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("notes an unchanged copy without claiming a save", () => {
    showVscodeEditOutcome(event({ outcome: "unchanged", success: true }), { refresh, upload });

    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.info).toHaveBeenCalledWith(expect.stringContaining("No changes"));
    expect(upload).not.toHaveBeenCalled();
  });

  it("names the kept copy of a failed upload and retries it", async () => {
    upload.mockResolvedValue(event({ outcome: "saved", success: true }));
    showVscodeEditOutcome(event({ outcome: "failed", error: "Upload failed", localPath: KEPT }), {
      refresh,
      upload,
    });

    const failure = lastFailure();
    expect(failure.title).toContain("nginx.conf");
    expect(failure.next).toContain(KEPT);
    // Reveal leads somewhere: the link, never the decline slot (#9110).
    expect(failure.cancel).toBeUndefined();
    failure.link?.onClick();
    expect(reveal).toHaveBeenCalledWith(KEPT, "file_browser", expect.any(String));

    failure.retry?.();
    await flushAsync();
    expect(upload).toHaveBeenCalledWith("e1", false);
    expect(toastMock.success).toHaveBeenCalledTimes(1);
  });

  it("offers no retry when no copy was kept", () => {
    showVscodeEditOutcome(event({ outcome: "failed", error: "VS Code error" }), {
      refresh,
      upload,
    });

    expect(lastFailure().retry).toBeUndefined();
    expect(lastFailure().next).toBeUndefined();
  });

  it("asks before overwriting a file changed on the server", async () => {
    upload.mockResolvedValue(event({ outcome: "saved", success: true }));
    showVscodeEditOutcome(event({ outcome: "conflict", localPath: KEPT }), { refresh, upload });

    expect(upload).not.toHaveBeenCalled();
    const failure = lastFailure();
    expect(String(failure.reason)).toContain("changed on the server");
    expect(failure.next).toContain(KEPT);

    failure.action?.onClick();
    await flushAsync();
    expect(upload).toHaveBeenCalledWith("e1", true);
  });
});
