import { useCallback, useEffect, useState } from "react";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { countOf } from "./storedData";
import { StoredDataConfirm } from "./StoredDataConfirm";
import { StoredDataRow } from "./StoredDataRow";

/** Props for {@link TrustStoreRow}. */
export interface TrustStoreRowProps {
  /** Row label, e.g. "Remembered SSH host keys". */
  label: string;
  /** What one remembered item is called in the counts, e.g. "host key". */
  itemNoun: string;
  /** The button and confirm label, from `CLEAR_ACTION_LABELS`. */
  actionLabel: string;
  /** Lists the remembered hosts and their fingerprints. */
  list: () => Promise<{ host: string; fingerprints: string[] }[]>;
  /** Forgets one whole host. */
  forget: (host: string) => Promise<unknown>;
  /** Base for the row's test ids. */
  testId: string;
  /** The row's `data-settings-anchor` (#8736), e.g. `settingAnchor("storedDataSshHostKeys")`. */
  anchor?: string;
}

/**
 * A Settings ▸ Stored data row for a host-trust list (SSH host keys, RDP
 * certificates, #6814): how many hosts are remembered, and "Forget all host
 * keys" / "Forget all certificates" (#8405), which
 * forgets each host through the same command as the per-host button on
 * Settings ▸ Security.
 */
export function TrustStoreRow({
  label,
  itemNoun,
  actionLabel,
  list,
  forget,
  testId,
  anchor,
}: TrustStoreRowProps) {
  const [hosts, setHosts] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    try {
      setHosts((await list()).map((h) => h.host));
    } catch (err) {
      frontendLog("stored_data", `failed to list ${label}: ${errorMessage(err)}`);
      setHosts(null);
    }
  }, [list, label]);

  useEffect(() => {
    void load();
  }, [load]);

  const forgetAll = useCallback(async () => {
    for (const host of hosts ?? []) await forget(host);
  }, [hosts, forget]);

  const count = hosts?.length ?? 0;
  const hint =
    hosts === null
      ? "Couldn't read the list."
      : count === 0
        ? `No remembered ${itemNoun}s.`
        : `Remembered for ${countOf(count, "host")}.`;

  return (
    <StoredDataRow
      label={label}
      hint={hint}
      actionLabel={actionLabel}
      disabled={count === 0}
      successMessage={`Forgot all remembered ${itemNoun}s`}
      onCleared={() => void load()}
      testId={testId}
      anchor={anchor}
      renderDialog={(control) => (
        <StoredDataConfirm
          {...control}
          title={`Forget all remembered ${itemNoun}s?`}
          message={
            `Forget the ${itemNoun}s of ${countOf(count, "host")}? termiHub asks you to ` +
            "trust each host again the next time you connect. This cannot be undone."
          }
          confirmLabel={actionLabel}
          run={forgetAll}
          testIdBase={`${testId}-confirm`}
        />
      )}
    />
  );
}
