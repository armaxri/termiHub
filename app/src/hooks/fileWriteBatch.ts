import type { TransferGroup } from "@/types/transfer";
import { newBatchTransferGroup } from "@/services/transferGroup";
import { holdTransferGroup } from "./batchTransferToasts";
import type { FileWriteRequest } from "./useFileMoveTransfer";

/** How one write of a batch ended; `"exists"`: a no-clobber write found the name taken. */
export type BatchWriteOutcome = "done" | "exists";

/** Runs one write of a batch as `name`, in `group` when it has one. */
export type BatchWriter = (
  request: FileWriteRequest,
  name: string,
  overwrite: boolean,
  group: TransferGroup | undefined
) => Promise<BatchWriteOutcome>;

/**
 * The writes of one multi-file upload or download (#9402).
 *
 * A write whose `run` registers a backend-queued transfer
 * ({@link FileWriteRequest.queued}) is started beside the others instead of
 * being awaited: every file of the batch is in the Transfers panel at once,
 * the backend queue decides how many run, and Cancel all, a paused file or
 * a quit reach the files that have not started too. The batch's files share
 * one transfer group, so the panel shows them as one row its Cancel and
 * Pause act on, and they report once, in one toast, after {@link close}
 * (#9403). Any other write (a byte round-trip, a local copy) runs in turn,
 * as before.
 */
export class FileWriteBatch {
  /** The batch's transfer group, when two or more of its files are queued. */
  readonly group: TransferGroup | undefined;
  private readonly started: Promise<void>[] = [];
  /** Started writes that found their name taken after all, in start order. */
  private readonly late: FileWriteRequest[] = [];
  /** Releases the group's hold: it reports once the batch closed (#9403). */
  private readonly releaseGroup: () => void;

  constructor(
    requests: readonly FileWriteRequest[],
    destDir: string,
    private readonly writer: BatchWriter
  ) {
    const files = requests.filter(groupsInBatch).length;
    this.group = files >= 2 ? newBatchTransferGroup(destDir, files) : undefined;
    this.releaseGroup = this.group ? holdTransferGroup(this.group) : () => undefined;
  }

  /**
   * The caller starts no more writes: the batch's group reports once its
   * started files settled (#9403), in one toast rather than one per file.
   */
  close(): void {
    this.releaseGroup();
  }

  /**
   * Write `request` as `name`. A queued write is started and resolves
   * `"started"` at once; one that then finds the name taken comes back
   * from {@link settle}. Any other write resolves once it ended.
   */
  async write(
    request: FileWriteRequest,
    name: string,
    overwrite: boolean
  ): Promise<BatchWriteOutcome | "started"> {
    if (!request.queued) return this.writer(request, name, overwrite, undefined);
    const group = groupsInBatch(request) ? this.group : undefined;
    this.started.push(
      this.writer(request, name, overwrite, group).then((outcome) => {
        if (outcome === "exists") this.late.push(request);
      })
    );
    return "started";
  }

  /**
   * Run `attempt`, which may wait on its writes, beside the batch when
   * `request` is queued (a "Keep both" that retries another free name), in
   * turn otherwise.
   */
  async alongside(request: FileWriteRequest, attempt: () => Promise<void>): Promise<void> {
    if (request.queued) this.started.push(attempt());
    else await attempt();
  }

  /**
   * Wait for every started write; resolves to those that found their name
   * taken after all, for the caller to ask about. Each is handed back once.
   */
  async settle(): Promise<FileWriteRequest[]> {
    while (this.started.length > 0) await Promise.all(this.started.splice(0));
    return this.late.splice(0);
  }
}

/** A queued file write joins the batch's group; a folder keeps its own (#9133). */
function groupsInBatch(request: FileWriteRequest): boolean {
  return !!request.queued && !request.isDirectory;
}
