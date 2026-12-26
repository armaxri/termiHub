import { useId, useState } from "react";
import { KeyRound, ServerCog } from "lucide-react";
import { Button, OffReasonNote } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  CopyPublicKeyButton,
  CopyPublicKeyResult,
  useCopyPublicKey,
} from "@/components/CopyPublicKey";
import { GenerateSshKeyDialog } from "./GenerateSshKeyDialog";
import { InstallSshKeyDialog } from "./InstallSshKeyDialog";
import { useSshKeyInstallTarget } from "./sshKeyInstall";
import "./SshKeyActions.css";

/** Why Copy and Install are off while Key path is empty (#9319): one line for both. */
const NO_KEY_REASON = "Pick a key file or generate a new one to copy or install its public key.";

/** Props for {@link SshKeyActions}. */
export interface SshKeyActionsProps {
  /** The Key path field's current value. */
  keyPath: string;
  /** Sets the Key path field (to a newly generated key). */
  onKeyPathChange: (path: string) => void;
  /** Prefix for `data-testid`s, matching the field's. */
  testIdPrefix?: string;
}

/**
 * "Copy public key", "Install on server…" and "Generate new key…" under the
 * SSH Key path field (#6967, #7076). The copy result shows in place, beside
 * the buttons. Install on server is offered only inside an SSH connection
 * form, which provides the server to install on.
 */
export function SshKeyActions({ keyPath, onKeyPathChange, testIdPrefix }: SshKeyActionsProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const installTarget = useSshKeyInstallTarget();
  const copy = useCopyPublicKey({ keyPath });
  const prefix = testIdPrefix ? `${testIdPrefix}-` : "";
  const hasPath = keyPath.trim() !== "";
  const noKeyReasonId = useId();
  const reasonId = hasPath ? undefined : noKeyReasonId;

  return (
    <>
      <div className="ssh-key-actions">
        <CopyPublicKeyButton
          action={copy}
          size="sm"
          disabledReasonId={reasonId}
          testId={`${prefix}key-path-copy-public`}
        />
        {installTarget && (
          <Button
            variant="secondary"
            size="sm"
            icon={<ServerCog size={ICON_SIZE.sm} aria-hidden="true" />}
            onClick={() => setInstallOpen(true)}
            disabledReasonId={reasonId}
            data-testid={`${prefix}key-path-install`}
          >
            Install on server…
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          icon={<KeyRound size={ICON_SIZE.sm} aria-hidden="true" />}
          onClick={() => setDialogOpen(true)}
          data-testid={`${prefix}key-path-generate`}
        >
          Generate new key…
        </Button>
      </div>
      <OffReasonNote
        className="ssh-key-actions__off-reason"
        reasons={[
          reasonId && {
            id: reasonId,
            text: NO_KEY_REASON,
            testId: `${prefix}key-path-actions-reason`,
          },
        ]}
      />
      <CopyPublicKeyResult status={copy.status} testId={`${prefix}key-path-copy-status`} />
      <GenerateSshKeyDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onGenerated={onKeyPathChange}
        onInstall={
          installTarget
            ? () => {
                setDialogOpen(false);
                setInstallOpen(true);
              }
            : undefined
        }
      />
      {installTarget && (
        <InstallSshKeyDialog
          open={installOpen}
          onOpenChange={setInstallOpen}
          keyPath={keyPath}
          target={installTarget}
        />
      )}
    </>
  );
}
