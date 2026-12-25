import {
  CopyPublicKeyButton,
  CopyPublicKeyResult,
  useCopyPublicKey,
} from "@/components/CopyPublicKey";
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
 * the server's `authorized_keys`, copied by the one shared action (#8650).
 * Only for a key on this computer — an agent-hosted key lives on the agent's
 * host. The result shows in place, beside the button.
 */
export function CopyPublicKeyAction({ keyPath, testIdPrefix }: CopyPublicKeyActionProps) {
  const action = useCopyPublicKey({ keyPath });
  return (
    <div className="credential-reentry__public-key">
      <CopyPublicKeyButton action={action} size="sm" testId={`${testIdPrefix}-copy-public-key`} />
      <CopyPublicKeyResult
        status={action.status}
        testId={`${testIdPrefix}-copy-public-key-status`}
      />
    </div>
  );
}
