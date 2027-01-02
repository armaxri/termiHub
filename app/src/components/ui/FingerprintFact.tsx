import { FingerprintCopyButton } from "./FingerprintCopyButton";
import { FingerprintGlyph } from "./FingerprintGlyph";
import { FingerprintText } from "./FingerprintText";
import "./ui.css";

/** Props for {@link FingerprintFact}. */
export interface FingerprintFactProps {
  /** The `<dt>` label, e.g. `Fingerprint`, `Now presented`. */
  label: string;
  /** The fingerprint, e.g. `SHA256:<base64>` or a colon-separated hex digest. */
  value: string;
  /** A short secondary line above the fingerprint, e.g. its key type (#5627). */
  detail?: string;
  /** `data-testid` forwarded to the {@link detail} line. */
  detailTestId?: string;
  /**
   * What the copy button calls the value, e.g. `new fingerprint` (#5862): its
   * accessible name reads "Copy new fingerprint" and the toast "Copied new
   * fingerprint to clipboard". Defaults to the lower-cased {@link label}.
   */
  copyNoun?: string;
  /** `data-testid` forwarded to the `<dd>`. */
  testId?: string;
  /** `data-testid` forwarded to the fingerprint text box. */
  fingerprintTestId?: string;
  /** `data-testid` forwarded to the glyph. */
  glyphTestId?: string;
  /** `data-testid` forwarded to the copy button. */
  copyTestId?: string;
  /**
   * Mark the copy button as the screen's lead action (`data-primary-action`),
   * e.g. a refused key whose next step is sending it to the administrator.
   */
  primaryAction?: boolean;
}

/**
 * One host-key or certificate fingerprint as a fact of a `<dl>` (#9320): the
 * label, an optional key-type line, the block glyph (#5862, #6699), the full
 * wrapped {@link FingerprintText} and the shared {@link FingerprintCopyButton}.
 *
 * Every surface that shows a fingerprint for the user to check renders it
 * through this one component — the trust prompt, the known_hosts replace
 * confirm and the refused-key facts — so the key looks the same everywhere and
 * the glyph the user compared in one place is there in the next. The label sits
 * on a full-width row above the value, so a fingerprint never has to squeeze
 * beside a label column (#5662). Render it as a child of a `<dl>`.
 */
export function FingerprintFact({
  label,
  value,
  detail,
  detailTestId,
  copyNoun,
  testId,
  fingerprintTestId,
  glyphTestId,
  copyTestId,
  primaryAction = false,
}: FingerprintFactProps) {
  const noun = copyNoun ?? label.toLowerCase();

  return (
    <div className="ui-fingerprint-fact">
      <dt className="ui-fingerprint-fact__label">{label}</dt>
      <dd className="ui-fingerprint-fact__value" data-testid={testId}>
        <FingerprintGlyph value={value} testId={glyphTestId} />
        <span className="ui-fingerprint-fact__text">
          {detail && (
            <span className="ui-fingerprint-fact__detail" data-testid={detailTestId}>
              {detail}
            </span>
          )}
          {/* The full value in a monospace block of its own, wrapped onto as
              many lines as it needs: never cut, never scrolled, never
              ellipsized (#6699). */}
          <FingerprintText value={value} testId={fingerprintTestId} />
        </span>
        <FingerprintCopyButton
          value={value}
          noun={noun}
          className="ui-fingerprint-fact__copy"
          testId={copyTestId}
          primaryAction={primaryAction}
        />
      </dd>
    </div>
  );
}
