import { useCallback, useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import type { TransferEntry } from "@/types/transfer";
import { sharedTransferHost, transferHostLabels } from "@/utils/transferHost";

/** What {@link useTransferHosts} returns. */
export interface TransferHosts {
  /** The host label of a transfer's session, or `null` when no open tab owns it. */
  hostOf: (sessionId: string) => string | null;
  /** The host every row shares, for the panel header; `null` when they differ. */
  sharedHost: string | null;
}

/**
 * The hosts of the Transfers panel's rows (#8806), from the open tabs that own
 * their sessions, labelled as the file browser labels them. `hostOf` returns a
 * string, so the memoised rows still skip a progress-only re-render.
 */
export function useTransferHosts(rows: readonly TransferEntry[]): TransferHosts {
  const tabContent = useAppStore((s) => s.tabContent);
  const labels = useMemo(() => transferHostLabels(Object.values(tabContent)), [tabContent]);
  const hostOf = useCallback((sessionId: string) => labels.get(sessionId) ?? null, [labels]);
  const sharedHost = useMemo(
    () => sharedTransferHost(rows.map((r) => hostOf(r.sessionId))),
    [rows, hostOf]
  );
  return { hostOf, sharedHost };
}
