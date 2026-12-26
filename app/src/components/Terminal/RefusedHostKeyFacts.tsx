/**
 * The host key a connect refused because known_hosts marks it revoked (#7859):
 * its type and fingerprint as facts, with a copy button on the fingerprint so
 * the user can send it to the server's administrator and later tell the new
 * key apart from the revoked one. The fingerprint is the shared
 * {@link FingerprintFact} (#9320), so it carries the same block glyph the
 * host-key prompt draws.
 */
import { FingerprintFact } from "@/components/ui";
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

/**
 * The refused key's facts. The copy button is the screen's lead action
 * (`data-primary-action`): contacting the administrator is the next step, not
 * editing the connection.
 */
export function RefusedHostKeyFacts({ refusedKey, testIdPrefix }: RefusedHostKeyFactsProps) {
  const id = `${testIdPrefix}-refused-key`;
  return (
    <dl className="terminal-connection-overlay__key-facts" data-testid={id}>
      <dt>{t("connection.refusedKey.type")}</dt>
      <dd data-testid={`${id}-type`}>{refusedKey.keyType}</dd>
      <FingerprintFact
        label={t("connection.refusedKey.fingerprint")}
        value={refusedKey.fingerprint}
        fingerprintTestId={`${id}-fingerprint`}
        glyphTestId={`${id}-glyph`}
        copyTestId={`${id}-copy`}
        primaryAction
      />
    </dl>
  );
}
