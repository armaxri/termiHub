import { describe, it, expect, beforeEach } from "vitest";
import { FileWriteBatch, type BatchWriter } from "./fileWriteBatch";
import {
  claimGroupedTerminal,
  onTransferGroupSettled,
  registerGroupedTransfer,
  resetBatchTransfersForTest,
  type TransferGroupReport,
} from "./batchTransferToasts";
import type { FileWriteRequest } from "./useFileMoveTransfer";
import type { TransferProgress } from "@/services/api";

function request(name: string): FileWriteRequest {
  return { verb: "Copy", destDir: "/dest", name, queued: true, run: () => Promise.resolve() };
}

function done(transferId: string): TransferProgress {
  return {
    transferId,
    sessionId: "s",
    direction: "download",
    fileName: transferId,
    transferred: 1,
    total: 1,
    phase: "done",
  };
}

describe("FileWriteBatch — one report per batch (#9403)", () => {
  beforeEach(() => resetBatchTransfersForTest());

  it("reports its group once, only after the caller closed it", async () => {
    const reports: TransferGroupReport[] = [];
    const stop = onTransferGroupSettled((r) => reports.push(r));
    // Each write registers its file in the batch's group and lands at once.
    const writer: BatchWriter = (req, _name, _overwrite, group) => {
      if (group) registerGroupedTransfer(req.name, "s", "download", group);
      claimGroupedTerminal(done(req.name), false, null);
      return Promise.resolve("done");
    };
    const batch = new FileWriteBatch([request("a"), request("b")], "/dest", writer);
    await batch.write(request("a"), "a", false);
    await batch.write(request("b"), "b", false);
    await batch.settle();
    expect(reports).toHaveLength(0);
    batch.close();
    expect(reports).toHaveLength(1);
    expect(reports[0].files.map((f) => f.outcome)).toEqual(["done", "done"]);
    expect(reports[0].group.name).toBe("2 files");
    stop();
  });
});
