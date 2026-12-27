import type { JumpHostConfig, SshConfigImportHost } from "@/types/connection";
import { importSshConfigHosts } from "@/services/api";
import { SshConfigHostPicker, type SshConfigHostRow } from "./SshConfigHostPicker";

interface SshConfigImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the selected host's resolved hop chain. */
  onImport: (hops: JumpHostConfig[]) => void;
}

/** `user@host:port`, omitting an empty user and a default (22) port. */
function hopSummary(h: JumpHostConfig): string {
  const port = h.port && h.port !== 22 ? `:${h.port}` : "";
  return h.username ? `${h.username}@${h.host}${port}` : `${h.host}${port}`;
}

/** Alias, then every hop's host and user: what the search matches. */
function hostSearchFields(host: SshConfigImportHost): string[] {
  return [host.name, ...host.proxyJump.flatMap((h) => [h.host, h.username])];
}

/** The row under the alias: the hop chain, e.g. `bob@bastion → carol@edge`. */
function hostRow(host: SshConfigImportHost): SshConfigHostRow {
  return { target: host.proxyJump.map(hopSummary).join(" → ") };
}

/**
 * Picker for importing a `ProxyJump` chain from the user's `~/.ssh/config`
 * (#1702). Lists the config hosts that declare a `ProxyJump`; selecting one
 * hands its resolved hop chain to {@link SshConfigImportDialogProps.onImport}
 * (which populates the editor's jump-host fields for review) and closes.
 *
 * The jump-chain mode of the shared {@link SshConfigHostPicker} (#9360): the
 * same list, search, failure (reason + Try again) and empty state as the
 * whole-host import beside Host.
 */
export function SshConfigImportDialog({
  open,
  onOpenChange,
  onImport,
}: SshConfigImportDialogProps) {
  return (
    <SshConfigHostPicker
      open={open}
      onOpenChange={onOpenChange}
      title="Import from ~/.ssh/config"
      description="Pick a host from your OpenSSH client config to populate the jump-host chain."
      load={importSshConfigHosts}
      searchFields={hostSearchFields}
      renderRow={hostRow}
      onPick={(host) => {
        onImport(host.proxyJump);
        onOpenChange(false);
      }}
      emptyTitle="No hosts with a ProxyJump were found in ~/.ssh/config."
      testIdPrefix="ssh-config-import"
    />
  );
}
