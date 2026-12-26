import type { TransferEntry } from "@/types/transfer";
import { countOf, joinWordsCapped, quoteName } from "@/utils/joinWords";

/** The typed cause of a dropped link (#9130). */
const CONNECTION_LOST = "connection_lost";

/**
 * The transfers of the session `sessionId` that wait for its link (#9131):
 * a row paused until the session reconnects, or an attempt retrying after
 * the connection was lost. Empty when `sessionId` is `null`.
 */
export function linkWaitingTransfers(
  entries: readonly TransferEntry[],
  sessionId: string | null
): TransferEntry[] {
  if (!sessionId) return [];
  return entries.filter(
    (e) =>
      e.sessionId === sessionId &&
      e.errorCode === CONNECTION_LOST &&
      (e.state === "paused" || e.state === "active")
  );
}

/**
 * The lost-link line's sentence about the transfers that wait for the
 * connection (#9131), naming them: "“deploy.tar.gz” waits for the connection
 * and resumes once it is back." `null` when none waits.
 */
export function linkWaitingTransfersText(rows: readonly TransferEntry[]): string | null {
  if (rows.length === 0) return null;
  const names = joinWordsCapped(rows.map((r) => quoteName(r.name)));
  if (rows.length === 1) return `${names} waits for the connection and resumes once it is back.`;
  return `${countOf(rows.length, "transfer")} wait for the connection and resume once it is back: ${names}.`;
}
