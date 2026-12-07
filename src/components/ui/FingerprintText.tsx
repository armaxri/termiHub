import { Fragment } from "react";
import "./ui.css";

/** The length of one display group of a long fingerprint chunk (#5862). */
const FINGERPRINT_GROUP = 4;

/**
 * Split one fingerprint chunk into display groups of
 * {@link FINGERPRINT_GROUP} characters (#5862, R-109), so an old and a new
 * fingerprint stacked under each other line up group by group and the eye can
 * compare them piece by piece. Short chunks (a hex byte, `SHA256:`) stay one
 * group. Joining the groups gives back the chunk unchanged; the groups are
 * spaced by CSS only, so the text a copy or a screen reader gets is the
 * original value.
 */
export function fingerprintGroups(chunk: string): string[] {
  if (chunk.length <= FINGERPRINT_GROUP * 2 || chunk.includes(":")) return [chunk];
  const groups: string[] = [];
  for (let i = 0; i < chunk.length; i += FINGERPRINT_GROUP) {
    groups.push(chunk.slice(i, i + FINGERPRINT_GROUP));
  }
  return groups;
}

/**
 * Split a monospaced value (a fingerprint) into the chunks it prefers to wrap
 * between: after each `:` and at whitespace (#5662). `SHA256:<base64>` becomes
 * `SHA256:` + `<base64>`; a colon-separated hex digest becomes one chunk per
 * byte. A line breaks between chunks and between display groups first, and
 * anywhere else only when a piece is wider than the dialog (#6699): a
 * fingerprint is always shown in full, never cut, scrolled or ellipsized.
 * Joining the chunks gives back the original value unchanged.
 */
export function fingerprintChunks(value: string): string[] {
  return value.match(/[^:\s]*(?::|\s+|$)/g)?.filter((c) => c !== "") ?? [value];
}

export interface FingerprintTextProps {
  /** The fingerprint, e.g. `SHA256:<base64>` or a colon-separated hex digest. */
  value: string;
  /** Extra class for the box, e.g. to size it inside a list row. */
  className?: string;
  /** Test id for the box. */
  testId?: string;
}

/**
 * A fingerprint shown in full (#6699, #6704): a monospace block that wraps onto
 * as many lines as it needs, never cut, scrolled or ellipsized. Lines break
 * between {@link fingerprintChunks} and display groups first (`<wbr>`), and
 * inside a piece only when it is wider than the box. The text content is the
 * original value unchanged. Used by the {@link TrustPrompt} and by the Settings
 * lists of remembered host keys and certificates; any copy or revoke control
 * belongs outside the box.
 */
export function FingerprintText({ value, className, testId }: FingerprintTextProps) {
  return (
    <span
      className={
        className ? `ui-trust-prompt__fingerprint ${className}` : "ui-trust-prompt__fingerprint"
      }
      data-testid={testId}
    >
      {fingerprintChunks(value).map((chunk, j) => (
        // `<wbr>` marks the preferred line breaks: between chunks and between
        // display groups.
        <Fragment key={j}>
          {j > 0 && <wbr />}
          <span className="ui-trust-prompt__fact-chunk">
            {fingerprintGroups(chunk).map((group, k) => (
              <Fragment key={k}>
                {k > 0 && <wbr />}
                <span className="ui-trust-prompt__fact-group">{group}</span>
              </Fragment>
            ))}
          </span>
        </Fragment>
      ))}
    </span>
  );
}
