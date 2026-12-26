import type { ReactNode } from "react";
import type { FileTransferBlockedReason } from "./FileTransferActions";

import "./FileTransferHint.css";

/** Props of {@link FileTransferHint}. */
export interface FileTransferHintProps {
  /** What the row moves and how. */
  children: ReactNode;
  /** Set while Export is off; its reason follows on its own line. */
  exportBlocked?: FileTransferBlockedReason;
}

/**
 * The hint of a file transfer row: what the row does, then why Export is off
 * (#9145), each on its own line.
 */
export function FileTransferHint({ children, exportBlocked }: FileTransferHintProps) {
  return (
    <>
      <span className="file-transfer__line">{children}</span>
      {exportBlocked && (
        <span
          id={exportBlocked.id}
          className="file-transfer__line file-transfer__reason"
          data-testid={exportBlocked.testId}
        >
          {exportBlocked.text}
        </span>
      )}
    </>
  );
}
