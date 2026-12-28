import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/components/ui", () => ({
  toast: {
    success: vi.fn(),
    failure: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  transferRetry: vi.fn(() => Promise.resolve(true)),
}));

import { toast } from "@/components/ui";
import { transferRetry, type TransferProgress } from "@/services/api";
import type { GroupedFile, TransferGroupReport } from "./batchTransferToasts";
import { reportSettledGroup } from "./transferGroupToast";

/** A failed file of the group, failing with `code`. */
function failedFile(transferId: string, code: TransferProgress["code"]): GroupedFile {
  return {
    transferId,
    outcome: "failed",
    progress: {
      transferId,
      sessionId: "sess-a",
      direction: "upload",
      fileName: `${transferId}.txt`,
      transferred: 0,
      total: 10,
      phase: "error",
      message: "engine words",
      code,
      side: "remote",
    },
  };
}

function report(files: GroupedFile[]): TransferGroupReport {
  return {
    group: { id: "g1", name: "app", destination: "/srv/app", totalFiles: files.length + 1 },
    sessionId: "sess-a",
    direction: "upload",
    files: [...files, { transferId: "ok", outcome: "done" }],
  };
}

interface FailureCall {
  next?: string;
  retry?: () => void;
  action?: { label: string; onClick: () => void; testId?: string };
  link?: { label: string; testId?: string };
}

function failureCall(): FailureCall {
  return vi.mocked(toast.failure).mock.calls[0][0] as FailureCall;
}

describe("reportSettledGroup: failure actions follow the row's Retry rule (#9743)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retries every failed file a retry may fix, counting them, with Show transfers", async () => {
    reportSettledGroup(report([failedFile("a", "connection_lost"), failedFile("b", "timeout")]));

    const failure = failureCall();
    expect(failure.action).toMatchObject({
      label: "Retry failed (2)",
      testId: "transfer-group-retry",
    });
    expect(failure.link).toMatchObject({ label: "Show transfers", testId: "transfer-group-show" });
    expect(failure.next).toBe("Uploaded 1 of 3 files.");
    failure.action?.onClick();
    await Promise.resolve();
    expect(vi.mocked(transferRetry).mock.calls.map((c) => c[0])).toEqual(["a", "b"]);
  });

  it("offers no Retry failed when no failed file can be fixed by a retry, and shows the hint", () => {
    reportSettledGroup(
      report([failedFile("a", "permission_denied"), failedFile("b", "permission_denied")])
    );

    const failure = failureCall();
    expect(failure.retry).toBeUndefined();
    expect(failure.action).toMatchObject({
      label: "Show transfers",
      testId: "transfer-group-show",
    });
    expect(failure.link).toBeUndefined();
    expect(failure.next).toBe(
      "Uploaded 1 of 3 files. Retry won't help until the permissions allow it."
    );
  });

  it("retries and counts only the retryable files of a mixed failure", async () => {
    reportSettledGroup(report([failedFile("a", "disk_full"), failedFile("b", "connection_lost")]));

    const failure = failureCall();
    expect(failure.action?.label).toBe("Retry failed (1)");
    expect(failure.next).toBe("Uploaded 1 of 3 files.");
    failure.action?.onClick();
    await Promise.resolve();
    expect(vi.mocked(transferRetry).mock.calls.map((c) => c[0])).toEqual(["b"]);
  });
});
