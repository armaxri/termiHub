import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "./Button";
import { toast } from "./Toast";
import { FingerprintGlyph } from "./FingerprintGlyph";
import { FingerprintText } from "./FingerprintText";
import { ICON_SIZE } from "./iconSize";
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
 * wrapped {@link FingerprintText} and a copy button that confirms with a toast.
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
        <Button
          iconOnly
          size="xs"
          variant="ghost"
          className="ui-fingerprint-fact__copy"
          aria-label={`Copy ${noun}`}
          title={`Copy ${noun}`}
          data-primary-action={primaryAction || undefined}
          data-testid={copyTestId}
          icon={<Copy size={ICON_SIZE.xs} aria-hidden="true" />}
          onClick={copy}
        />
      </dd>
    </div>
  );
}
