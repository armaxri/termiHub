import { describe, it, expect, vi, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("@/services/api", () => ({
  folderPasteTakeInterrupted: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/components/ui", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(() => "loading-1"),
    progress: vi.fn(() => "loading-1"),
    dismiss: vi.fn(),
  },
}));

vi.mock("./sessionFolderPaste", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sessionFolderPaste")>();
  return { ...actual, retryInterruptedFolderPaste: vi.fn(() => Promise.resolve(true)) };
});

import { toast } from "@/components/ui";
import { folderPasteTakeInterrupted, type InterruptedFolderPaste } from "@/services/api";
import { FolderPasteEndpointUnavailable, retryInterruptedFolderPaste } from "./sessionFolderPaste";
import { retryFromNotice, useInterruptedFolderPastes } from "./useInterruptedFolderPastes";
import { RAW_DIR, RAW_DIR_SHOWN, rawPathOf } from "@/test/rawAddressFixture";

const paste: InterruptedFolderPaste = {
  id: "p1",
  operation: "copy",
  source: { path: "/home/u/photos", label: "Local" },
  destination: { sessionId: "s", connectionId: "c", label: "web-1", path: "/srv/photos" },
  startedAtMs: 1,
};

/** The Retry action of the latest `toast.error` call. */
function lastRetryAction(): () => void {
  const calls = vi.mocked(toast.error).mock.calls;
  const opts = calls[calls.length - 1]?.[1];
  expect(opts?.action?.label).toBe("Retry");
  return opts!.action!.onClick;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useInterruptedFolderPastes (#3630)", () => {
  it("shows a persistent notice with Retry for each interrupted paste", async () => {
    vi.mocked(folderPasteTakeInterrupted).mockResolvedValue([paste]);
    const container = document.createElement("div");
    const root = createRoot(container);
    function Harness() {
      useInterruptedFolderPastes();
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    const [title, opts] = vi.mocked(toast.error).mock.calls[0];
    expect(title).toBe("Pasting “photos” did not finish");
    expect(opts?.description).toContain("web-1 (/srv/photos)");
    lastRetryAction();
    act(() => root.unmount());
  });
});

describe("useInterruptedFolderPastes — raw paths (#7867)", () => {
  it("names a raw source and destination by their shown text", async () => {
    vi.mocked(folderPasteTakeInterrupted).mockResolvedValue([
      {
        ...paste,
        source: { path: rawPathOf("/home/u/ph", 0xf6, "tos"), label: "Local" },
        destination: { ...paste.destination, path: RAW_DIR },
      },
    ]);
    const container = document.createElement("div");
    const root = createRoot(container);
    function Harness() {
      useInterruptedFolderPastes();
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const [title, opts] = vi.mocked(toast.error).mock.calls[0];
    expect(title).toBe("Pasting “ph\uFFFDtos” did not finish");
    expect(opts?.description).toContain(`web-1 (${RAW_DIR_SHOWN})`);
    expect(`${title} ${opts?.description}`).not.toContain("\u0000");
    act(() => root.unmount());
  });
});

describe("useInterruptedFolderPastes — remote → local pastes (#3912)", () => {
  it("lists an interrupted remote → local folder paste after a reload", async () => {
    const remoteToLocal: InterruptedFolderPaste = {
      id: "p2",
      operation: "copy",
      source: { sessionId: "s", connectionId: "c", label: "web-1", path: "/srv/logs" },
      destination: { sessionId: null, connectionId: null, label: "Local", path: "/home/u/logs" },
      startedAtMs: 1,
    };
    vi.mocked(folderPasteTakeInterrupted).mockResolvedValue([remoteToLocal]);
    const root = createRoot(document.createElement("div"));
    function Harness() {
      useInterruptedFolderPastes();
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const [title, opts] = vi.mocked(toast.error).mock.calls[0];
    expect(title).toBe("Pasting “logs” did not finish");
    expect(opts?.description).toContain("Local (/home/u/logs)");
    lastRetryAction()();
    expect(vi.mocked(retryInterruptedFolderPaste)).toHaveBeenCalledWith(remoteToLocal);
    act(() => root.unmount());
  });
});

describe("retryFromNotice", () => {
  it("reports success only once the retry completed", async () => {
    await retryFromNotice(paste);
    expect(vi.mocked(retryInterruptedFolderPaste)).toHaveBeenCalledWith(paste);
    // The shared progress toast (#9518): Hide while it runs; the retry has no cancel.
    const [spec] = vi.mocked(toast.progress).mock.calls[0];
    expect(spec.title).toBe("Finishing “photos”…");
    expect(spec.onStop).toBeUndefined();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Finished pasting “photos”", {
      id: "loading-1",
    });
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it("brings the notice back with the reason when the retry cannot run", async () => {
    vi.mocked(retryInterruptedFolderPaste).mockRejectedValueOnce(
      new FolderPasteEndpointUnavailable(paste.destination)
    );

    await retryFromNotice(paste);

    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
    const [, opts] = vi.mocked(toast.error).mock.calls[0];
    expect(opts?.description).toBe("Connect to web-1 first, then retry.");
    lastRetryAction();
  });
});
