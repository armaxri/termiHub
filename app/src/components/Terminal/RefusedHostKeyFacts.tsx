/**
 * The host key a connect refused because known_hosts marks it revoked (#7859):
 * its type and fingerprint as facts, with a copy button on the fingerprint so
 * the user can send it to the server's administrator and later tell the new
 * key apart from the revoked one.
 */
import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button, FingerprintText, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import type { RefusedHostKey } from "@/types/generated/RefusedHostKey";
import "./TerminalConnectionOverlay.css";

/** Props of {@link RefusedHostKeyFacts}. */
export interface RefusedHostKeyFactsProps {
  /** The refused key. */
  refusedKey: RefusedHostKey;
  /** Prefix of the test ids (`<prefix>-refused-key`, `…-fingerprint`, `…-copy`). */
  testIdPrefix: string;
}

/** Copy the refused key's fingerprint; the button flashes, a failure toasts. */
async function copyFingerprint(fingerprint: string): Promise<void> {
  try {
    await writeClipboard(fingerprint);
    // toast-policy: no-in-place-surface — the fingerprint is on the clipboard
    toast.success(t("connection.refusedKey.copied"));
  } catch (err: unknown) {
    toast.failure({ title: t("connection.refusedKey.copyFailed"), reason: err });
  }
}

/**
 * The refused key's facts. The copy button is the screen's lead action
 * (`data-primary-action`): contacting the administrator is the next step, not
 * editing the connection.
 */
export function RefusedHostKeyFacts({ refusedKey, testIdPrefix }: RefusedHostKeyFactsProps) {
  return (
    <dl
      className="terminal-connection-overlay__key-facts"
      data-testid={`${testIdPrefix}-refused-key`}
    >
      <dt>{t("connection.refusedKey.type")}</dt>
      <dd data-testid={`${testIdPrefix}-refused-key-type`}>{refusedKey.keyType}</dd>
      <dt>{t("connection.refusedKey.fingerprint")}</dt>
      <dd className="terminal-connection-overlay__key-fingerprint">
        <FingerprintText
          value={refusedKey.fingerprint}
          testId={`${testIdPrefix}-refused-key-fingerprint`}
        />
        <Button
          iconOnly
          size="sm"
          variant="ghost"
          icon={<Copy size={ICON_SIZE.sm} aria-hidden />}
          aria-label={t("connection.refusedKey.copy")}
          title={t("connection.refusedKey.copy")}
          data-primary-action
          data-testid={`${testIdPrefix}-refused-key-copy`}
          onClick={() => copyFingerprint(refusedKey.fingerprint)}
        />
      </dd>
    </dl>
  );
}
