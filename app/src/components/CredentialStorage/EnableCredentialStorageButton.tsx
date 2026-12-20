import { Button } from "@/components/ui";
import { TURN_ON_SAVING_LABEL } from "@/utils/credentialStorageCopy";
import { openCredentialStorageSetup } from "./openCredentialStorageSetup";

interface EnableCredentialStorageButtonProps {
  /** Runs before navigating — e.g. the password prompt closes itself first. */
  onBeforeOpen?: () => void;
  /** The action's text; "Turn on saving…" by default (#8294). */
  label?: string;
  "data-testid"?: string;
}

/**
 * The "Turn on saving…" link-style action shown beside a disabled save switch
 * while credential storage is off (#5186, #8294). Opens the storage setting via
 * {@link openCredentialStorageSetup}. It uses the shared link style, like the
 * "More about …" links beside it (#8323).
 */
export function EnableCredentialStorageButton({
  onBeforeOpen,
  label = TURN_ON_SAVING_LABEL,
  "data-testid": testId,
}: EnableCredentialStorageButtonProps) {
  return (
    <Button
      variant="link"
      onClick={(e) => {
        e.preventDefault();
        onBeforeOpen?.();
        openCredentialStorageSetup();
      }}
      data-testid={testId}
    >
      {label}
    </Button>
  );
}
