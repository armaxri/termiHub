import { useEffect, useId, useState } from "react";
import { FileDown, Server, AlertTriangle, TriangleAlert } from "lucide-react";
import { Chip, ConfirmDialog, Modal, EmptyState } from "@/components/ui";
import type { JumpHostConfig, SshConfigImportConnection } from "@/types/connection";
import { importSshConfigConnections } from "@/services/api";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { hasSshConfigImportWarnings, SshConfigImportWarnings } from "./SshConfigImportWarnings";
import "./SshConfigImportDialog.css";

interface SshConnectionImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the selected whole connection to pre-populate the editor. */
  onImport: (connection: SshConfigImportConnection) => void;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; connections: SshConfigImportConnection[] }
  | { status: "error" };

/** `user@host:port`, omitting an empty user and a default (22) port. */
function targetSummary(conn: SshConfigImportConnection): string {
  const port = conn.port && conn.port !== 22 ? `:${conn.port}` : "";
  const base = conn.username ? `${conn.username}@${conn.host}${port}` : `${conn.host}${port}`;
  return base;
}

/** One-line `via` suffix summarising the jump-host chain, or "" when direct. */
function chainSuffix(hops: JumpHostConfig[]): string {
  if (hops.length === 0) return "";
  const chain = hops.map((h) => h.host).join(" → ");
  return ` · via ${chain}`;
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
 * A host with a `ProxyCommand` carries a visible "Connects directly" tag, and
 * picking it asks first (#7820): imported, it connects directly instead of
 * through the command. Each row button is named by the host and its target and
 * described by its warnings (`aria-describedby`).
 *
 * A missing / empty / unparseable config yields a friendly empty state, never
 * an error toast — the backend already degrades those cases to an empty list.
 */
export function SshConnectionImportDialog({
  open,
  onOpenChange,
  onImport,
}: SshConnectionImportDialogProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [pendingProxy, setPendingProxy] = useState<SshConfigImportConnection | null>(null);
  const baseId = useId();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setState({ status: "loading" });
    setPendingProxy(null);
    importSshConfigConnections()
      .then((connections) => {
        if (!cancelled) setState({ status: "ready", connections: connections ?? [] });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const importHost = (conn: SshConfigImportConnection) => {
    onImport(conn);
    onOpenChange(false);
  };

  const handleSelect = (conn: SshConfigImportConnection) => {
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
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Import connection from ~/.ssh/config"
      description="Pick a host from your OpenSSH client config to fill in this SSH connection."
      data-testid="ssh-connection-import-dialog"
    >
      {state.status === "loading" && (
        <p className="ssh-config-import__status" data-testid="ssh-connection-import-loading">
          Reading ~/.ssh/config…
        </p>
      )}

      {state.status === "error" && (
        <EmptyState
          variant="panel"
          icon={<AlertTriangle size={ICON_SIZE.lg} aria-hidden />}
          title="Could not read ~/.ssh/config."
          role="alert"
          data-testid="ssh-connection-import-error"
        />
      )}

      {state.status === "ready" && state.connections.length === 0 && (
        <EmptyState
          variant="panel"
          icon={<Server size={ICON_SIZE.lg} aria-hidden />}
          title="No hosts were found in ~/.ssh/config."
          data-testid="ssh-connection-import-empty"
        />
      )}

      {state.status === "ready" && state.connections.length > 0 && (
        <ul className="ssh-config-import__list" data-testid="ssh-connection-import-list">
          {state.connections.map((conn, index) => {
            const rowId = `${baseId}-row-${index}`;
            const labelledBy = [
              `${rowId}-name`,
              `${rowId}-target`,
              conn.proxyCommand ? `${rowId}-direct` : null,
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <li key={conn.name}>
                <button
                  type="button"
                  className="ssh-config-import__row"
                  onClick={() => handleSelect(conn)}
                  aria-labelledby={labelledBy}
                  aria-describedby={
                    hasSshConfigImportWarnings(conn) ? `${rowId}-warnings` : undefined
                  }
                  data-testid={`ssh-connection-import-host-${conn.name}`}
                >
                  <FileDown
                    size={ICON_SIZE.sm}
                    aria-hidden
                    className="ssh-config-import__row-icon"
                  />
                  <span className="ssh-config-import__row-text">
                    <span className="ssh-config-import__row-head">
                      <span id={`${rowId}-name`} className="ssh-config-import__row-name">
                        {conn.name}
                      </span>
                      {conn.proxyCommand && (
                        <span id={`${rowId}-direct`}>
                          <Chip
                            label="Connects directly"
                            icon={<TriangleAlert size={ICON_SIZE.xs} />}
                            data-testid={`ssh-connection-import-direct-${conn.name}`}
                          />
                        </span>
                      )}
                    </span>
                    <span id={`${rowId}-target`} className="ssh-config-import__row-chain">
                      {targetSummary(conn)}
                      {chainSuffix(conn.proxyJump)}
                    </span>
                    <SshConfigImportWarnings connection={conn} id={`${rowId}-warnings`} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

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
    </Modal>
  );
}
