import { useState } from "react";
import { ServerCog } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  CopyPublicKeyButton,
  CopyPublicKeyResult,
  useCopyPublicKey,
} from "@/components/CopyPublicKey";
import { InstallSshKeyDialog } from "@/components/DynamicForm/InstallSshKeyDialog";
import type { SshKeyInstallTarget } from "@/components/DynamicForm/sshKeyInstall";
import "./CredentialReentry.css";

/** "Install on server…" beside Copy public key (#10127). */
export interface PublicKeyInstallOffer {
  /** The server to install on: the tab's connection settings. */
  target: SshKeyInstallTarget;
  /** Reconnect the tab once the key is installed. */
  onReconnect: () => void;
}

/** Props for {@link CopyPublicKeyAction}. */
export interface CopyPublicKeyActionProps {
  /** The private key on this computer whose public key is copied. */
  keyPath: string;
  /** Prefix for the `data-testid`s (`<prefix>-copy-public-key`, `…-status`). */
  testIdPrefix: string;
  /**
   * Also offer "Install on server…" (#10127), the editor's in-app
   * `ssh-copy-id` (#7076), for a direct SSH connection.
   */
  install?: PublicKeyInstallOffer;
}

/**
 * "Copy public key" after a rejected key sign-in (#7075): the line to add to
 * the server's `authorized_keys`, copied by the one shared action (#8650).
 * Only for a key on this computer — an agent-hosted key lives on the agent's
 * host. The result shows in place, beside the button. With `install`,
 * "Install on server…" sits beside it and opens the editor's install dialog
 * (same look = same implementation, #10127).
 */
export function CopyPublicKeyAction({ keyPath, testIdPrefix, install }: CopyPublicKeyActionProps) {
  const action = useCopyPublicKey({ keyPath });
  const [installOpen, setInstallOpen] = useState(false);
  return (
    <div className="credential-reentry__public-key">
      <CopyPublicKeyButton action={action} size="sm" testId={`${testIdPrefix}-copy-public-key`} />
      {install && (
        <Button
          variant="secondary"
          size="sm"
          icon={<ServerCog size={ICON_SIZE.sm} aria-hidden="true" />}
          onClick={() => setInstallOpen(true)}
          data-testid={`${testIdPrefix}-install-key`}
        >
          Install on server…
        </Button>
      )}
      <CopyPublicKeyResult
        status={action.status}
        testId={`${testIdPrefix}-copy-public-key-status`}
      />
      {install && (
        <InstallSshKeyDialog
          open={installOpen}
          onOpenChange={setInstallOpen}
          keyPath={keyPath}
          target={install.target}
          onReconnect={install.onReconnect}
        />
      )}
    </div>
  );
}
