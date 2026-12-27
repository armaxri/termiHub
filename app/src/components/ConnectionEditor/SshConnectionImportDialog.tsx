import { useEffect, useState } from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Chip, ConfirmDialog } from "@/components/ui";
import type { SshConfigImportConnection } from "@/types/connection";
import { importSshConfigConnections } from "@/services/api";
import { importRouteSuffix } from "@/services/sshConfigImport";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { hasSshConfigImportWarnings, SshConfigImportWarnings } from "./SshConfigImportWarnings";
import { SshConfigHostPicker, type SshConfigHostRow } from "./SshConfigHostPicker";

interface SshConnectionImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the selected whole connection to pre-populate the editor. */
  onImport: (connection: SshConfigImportConnection) => void;
  /** What the picked host fills in; an SSH connection unless said (#9470). */
  description?: string;
}

/** `user@host:port`, omitting an empty user and a default (22) port. */
function targetSummary(conn: SshConfigImportConnection): string {
  const port = conn.port && conn.port !== 22 ? `:${conn.port}` : "";
  return conn.username ? `${conn.username}@${conn.host}${port}` : `${conn.host}${port}`;
}

/** Alias, host and user: what the search matches. */
function connectionSearchFields(conn: SshConfigImportConnection): string[] {
  return [conn.name, conn.host, conn.username];
}

/** The row under the alias: target and route, the "Connects directly" tag, the warnings. */
function connectionRow(conn: SshConfigImportConnection, rowId: string): SshConfigHostRow {
  const warningsId = `${rowId}-warnings`;
  return {
    target: (
      <>
        {targetSummary(conn)}
        {importRouteSuffix(conn)}
      </>
    ),
    badge: conn.proxyCommand ? (
      <Chip
        label="Connects directly"
        icon={<MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} size={ICON_SIZE.xs} />}
        data-testid={`ssh-connection-import-direct-${conn.name}`}
      />
    ) : undefined,
    extra: <SshConfigImportWarnings connection={conn} id={warningsId} />,
    describedBy: hasSshConfigImportWarnings(conn) ? warningsId : undefined,
  };
}

/**
 * Picker for importing a whole SSH connection from the user's `~/.ssh/config`
 * (#1722). Lists every concrete `Host` alias — direct hosts and hosts behind a
 * `ProxyJump` alike — with its resolved `Hostname`/`User`/`Port`/`IdentityFile`.
 * Selecting one hands the connection to
 * {@link SshConnectionImportDialogProps.onImport}, which pre-populates the
 * editor's SSH fields (name, host, user, port, key, and any jump-host chain) for
 * the user to review and edit before saving, then closes.
 *
 * A host with a `ProxyCommand` termiHub can't run carries a visible "Connects
 * directly" tag (`ssh -W` and `nc -X` are translated, #7857), and
 * picking it asks first (#7820): imported, it connects directly instead of
 * through the command. Each row button is named by the host and its target and
 * described by its warnings (`aria-describedby`).
 *
 * The whole-host mode of the shared {@link SshConfigHostPicker} (#9360): the
 * same list, search, failure (reason + Try again) and empty state as the
 * jump-host import.
 */
export function SshConnectionImportDialog({
  open,
  onOpenChange,
  onImport,
  description = "Pick a host from your OpenSSH client config to fill in this SSH connection.",
}: SshConnectionImportDialogProps) {
  const [pendingProxy, setPendingProxy] = useState<SshConfigImportConnection | null>(null);

  useEffect(() => {
    if (open) setPendingProxy(null);
  }, [open]);

  const importHost = (conn: SshConfigImportConnection) => {
    onImport(conn);
    onOpenChange(false);
  };

  const handlePick = (conn: SshConfigImportConnection) => {
    // A ProxyCommand host would connect directly once imported: ask first.
    if (conn.proxyCommand) setPendingProxy(conn);
    else importHost(conn);
  };

  const handleConfirmProxy = () => {
    const conn = pendingProxy;
    setPendingProxy(null);
    if (conn) importHost(conn);
  };

  return (
    <SshConfigHostPicker
      open={open}
      onOpenChange={onOpenChange}
      title="Import connection from ~/.ssh/config"
      description={description}
      load={importSshConfigConnections}
      searchFields={connectionSearchFields}
      renderRow={connectionRow}
      onPick={handlePick}
      emptyTitle="No hosts were found in ~/.ssh/config."
      testIdPrefix="ssh-connection-import"
    >
      <ConfirmDialog
        open={pendingProxy !== null}
        title="Import a ProxyCommand host?"
        variant="warn"
        message={
          pendingProxy
            ? `“${pendingProxy.name}” uses ProxyCommand (${pendingProxy.proxyCommand}). termiHub can't run it, so the imported connection goes directly to ${pendingProxy.host}, not through the proxy. Import anyway?`
            : ""
        }
        confirmLabel="Import anyway"
        confirmVariant="primary"
        testIdBase="ssh-connection-import-proxy"
        onConfirm={handleConfirmProxy}
        onCancel={() => setPendingProxy(null)}
      />
    </SshConfigHostPicker>
  );
}
