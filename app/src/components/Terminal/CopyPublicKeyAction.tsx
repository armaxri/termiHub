import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { readSshPublicKey } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { t } from "@/i18n/catalog";
import "./CredentialReentry.css";

/** Props for {@link CopyPublicKeyAction}. */
export interface CopyPublicKeyActionProps {
  /** The private key on this computer whose public key is copied. */
  keyPath: string;
  /** Prefix for the `data-testid`s (`<prefix>-copy-public-key`, `…-status`). */
  testIdPrefix: string;
}

/**
 * "Copy public key" after a rejected key sign-in (#7075): the line to add to
 * the server's `authorized_keys`, read by the same backend command as the
 * connection editor's button (`read_ssh_public_key`). Only for a key on this
 * computer — an agent-hosted key lives on the agent's host. The result shows
 * in place, beside the button.
 */
export function CopyPublicKeyAction({ keyPath, testIdPrefix }: CopyPublicKeyActionProps) {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  // A result belongs to the key it was read from.
  useEffect(() => setStatus(null), [keyPath]);

  const handleCopy = async () => {
    try {
      await writeClipboard(await readSshPublicKey(keyPath));
      setStatus({ ok: true, text: t("connection.publicKey.copied") });
    } catch (err) {
      setStatus({ ok: false, text: errorMessage(err) });
    }
  };

  return (
    <div className="credential-reentry__public-key">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        icon={<Copy size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={handleCopy}
        errorToast={false}
        disabled={keyPath.trim() === ""}
        data-testid={`${testIdPrefix}-copy-public-key`}
      >
        {t("connection.action.copyPublicKey")}
      </Button>
      {status && (
        <InlineStatus
          kind={status.ok ? "success" : "error"}
          message={status.text}
          testId={`${testIdPrefix}-copy-public-key-status`}
        />
      )}
    </div>
  );
}
