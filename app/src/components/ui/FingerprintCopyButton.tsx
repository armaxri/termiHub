import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "./Button";
import { toast } from "./Toast";
import { ICON_SIZE } from "./iconSize";

/** Props for {@link FingerprintCopyButton}. */
export interface FingerprintCopyButtonProps {
  /** The fingerprint the button copies. */
  value: string;
  /**
   * What the button calls the value, e.g. `fingerprint`: the tooltip reads
   * "Copy fingerprint" and the toast "Copied fingerprint to clipboard".
   */
  noun: string;
  /**
   * The accessible name, when a list of several needs each one told apart
   * (e.g. `Copy fingerprint SHA256:… for host:22`). Defaults to `Copy <noun>`.
   */
  ariaLabel?: string;
  className?: string;
  /** `data-testid` of the button. */
  testId?: string;
  /** Mark the button as the screen's lead action (`data-primary-action`). */
  primaryAction?: boolean;
}

/**
 * The one copy button of a host-key or certificate fingerprint (#9320,
 * #10126): an icon-only ghost button that writes the value to the clipboard
 * and confirms with a toast. {@link FingerprintFact} (the trust prompt, the
 * known_hosts replace confirm, the refused-key facts) and the Settings ▸
 * Trusted hosts list both draw it, so a fingerprint copies the same way
 * wherever it is shown.
 */
export function FingerprintCopyButton({
  value,
  noun,
  ariaLabel,
  className,
  testId,
  primaryAction = false,
}: FingerprintCopyButtonProps) {
  const copy = (): Promise<void> =>
    writeClipboard(value)
      .then(() => {
        // toast-policy: no-in-place-surface — the fingerprint is on the clipboard
        toast.success(`Copied ${noun} to clipboard`);
      })
      .catch((err: unknown) => {
        toast.failure({ title: `Couldn't copy ${noun}`, reason: err });
      });

  return (
    <Button
      iconOnly
      size="xs"
      variant="ghost"
      className={className}
      aria-label={ariaLabel ?? `Copy ${noun}`}
      title={`Copy ${noun}`}
      data-primary-action={primaryAction || undefined}
      data-testid={testId}
      icon={<Copy size={ICON_SIZE.xs} aria-hidden="true" />}
      onClick={copy}
    />
  );
}
