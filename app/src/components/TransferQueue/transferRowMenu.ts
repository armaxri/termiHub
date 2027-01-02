import type { ReactNode } from "react";
import type { TransferEntry } from "@/types/transfer";

/**
 * The contract between a transfer row and its row menu (#10183). The row
 * (`TransferEntryRow`) builds the props; the list (`TransferRows`) passes in
 * the menu that renders them, so the row module never imports the store the
 * menu reads (that would close an import cycle through `transferGroups`).
 */

/** What a transfer row hands its menu (#10183), see `TransferRowMenuItems`. */
export interface TransferRowMenuItemsProps {
  /** The row's transfer: a file's, or a folder copy's aggregate. */
  entry: TransferEntry;
  /** The row is a folder copy's (#9133): its path is the destination folder. */
  folder: boolean;
  /** The failure's whole text for Copy error, or `null` when the row has none. */
  errorText: string | null;
  /** Why Retry cannot help a failed row, or `null` (the row's Retry says the same). */
  retryUnavailableReason: string | null;
  /** The local file a finished download wrote, or `null` (see `revealableDownloadPath`). */
  downloadPath: string | null;
  onPause: () => void | Promise<void>;
  onResume: () => void | Promise<void>;
  onRetry: () => void | Promise<void>;
  onCancel: () => void | Promise<void>;
  onRemove: () => void;
}

/** Renders a transfer row's menu items; pass a stable (module-level) function. */
export type TransferRowMenuRenderer = (props: TransferRowMenuItemsProps) => ReactNode;
