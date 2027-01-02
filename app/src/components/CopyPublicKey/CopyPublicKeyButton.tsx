import { Copy } from "lucide-react";
import { Button, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import type { CopyPublicKey, CopyPublicKeyStatus } from "./useCopyPublicKey";

/** Props for {@link CopyPublicKeyButton}. */
export interface CopyPublicKeyButtonProps {
  /** The copy action from {@link useCopyPublicKey}. */
  action: CopyPublicKey;
  /** `sm` beside a field, the default size in a dialog footer. */
  size?: "sm";
  /**
   * `primary` where copying is the way on, such as an install the server
   * cannot take (#10127). Default `secondary`.
   */
  variant?: "primary" | "secondary";
  /** Disable it even when there is a key (the caller's own reason). */
  disabled?: boolean;
  /**
   * The id of the caller's on-screen line saying why there is no key to copy
   * (#9319). Given, the button is off with a reason while there is no key
   * (focusable, inert, the line as its description) instead of plainly
   * disabled.
   */
  disabledReasonId?: string;
  testId: string;
}

/**
 * The one "Copy public key" button (#8650): same label, icon and behaviour
 * wherever a public key is offered. Its result shows in place through
 * {@link CopyPublicKeyResult}, not in a toast.
 */
export function CopyPublicKeyButton({
  action,
  size,
  variant = "secondary",
  disabled,
  disabledReasonId,
  testId,
}: CopyPublicKeyButtonProps) {
  const noKeyReasonId = action.canCopy ? undefined : disabledReasonId;
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      icon={<Copy size={ICON_SIZE.sm} aria-hidden="true" />}
      onClick={action.copy}
      errorToast={false}
      disabled={disabled || (!action.canCopy && noKeyReasonId === undefined)}
      disabledReasonId={noKeyReasonId}
      data-testid={testId}
    >
      {t("connection.action.copyPublicKey")}
    </Button>
  );
}

/** Props for {@link CopyPublicKeyResult}. */
export interface CopyPublicKeyResultProps {
  status: CopyPublicKeyStatus | null;
  testId: string;
}

/** The last copy's result, in the one success / failure wording (#8650). */
export function CopyPublicKeyResult({ status, testId }: CopyPublicKeyResultProps) {
  if (!status) return null;
  return (
    <InlineStatus
      kind={status.ok ? "success" : "error"}
      message={status.message}
      detail={status.detail}
      testId={testId}
    />
  );
}
