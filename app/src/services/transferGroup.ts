import type { TransferGroup } from "@/types/transfer";
import { displayAddress } from "@/utils/rawPath";

/**
 * Start a folder copy's transfer group (#9133): every file transfer the copy
 * starts carries it, so the Transfers panel shows the copy as one folder row.
 * `destination` is where the folder lands; its last segment names the row.
 */
export function newTransferGroup(destination: string): TransferGroup {
  const shown = displayAddress(destination);
  const parts = shown.replace(/\\/g, "/").split("/").filter(Boolean);
  return {
    id: crypto.randomUUID(),
    name: parts[parts.length - 1] ?? shown,
    destination,
  };
}
