import { useEffect, useState } from "react";
import { Copy, KeyRound, ServerCog } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { readSshPublicKey } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { GenerateSshKeyDialog } from "./GenerateSshKeyDialog";
import { InstallSshKeyDialog } from "./InstallSshKeyDialog";
import { useSshKeyInstallTarget } from "./sshKeyInstall";
import "./SshKeyActions.css";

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
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const prefix = testIdPrefix ? `${testIdPrefix}-` : "";
  const hasPath = keyPath.trim() !== "";

  // A result belongs to the key it was read from.
  useEffect(() => setStatus(null), [keyPath]);

  const handleCopy = async () => {
    try {
      const publicKey = await readSshPublicKey(keyPath);
      await writeClipboard(publicKey);
      setStatus({ ok: true, text: "Public key copied to the clipboard." });
    } catch (err) {
      setStatus({ ok: false, text: errorMessage(err) });
    }
  };

  return (
    <>
      <div className="ssh-key-actions">
        <Button
          variant="secondary"
          size="sm"
          icon={<Copy size={ICON_SIZE.sm} aria-hidden="true" />}
          onClick={handleCopy}
          errorToast={false}
          disabled={!hasPath}
          data-testid={`${prefix}key-path-copy-public`}
        >
          Copy public key
        </Button>
        {installTarget && (
          <Button
            variant="secondary"
            size="sm"
            icon={<ServerCog size={ICON_SIZE.sm} aria-hidden="true" />}
            onClick={() => setInstallOpen(true)}
            disabled={!hasPath}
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
      {status && (
        <InlineStatus
          kind={status.ok ? "success" : "error"}
          message={status.text}
          testId={`${prefix}key-path-copy-status`}
        />
      )}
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
