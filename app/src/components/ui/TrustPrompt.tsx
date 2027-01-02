import { Fragment, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { FingerprintFact } from "./FingerprintFact";
import { fingerprintChunks, fingerprintGroups } from "./FingerprintText";
import { InlineStatus } from "./InlineStatus";
import { ICON_SIZE } from "./iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { tf } from "@/i18n/catalog";
import "./ui.css";

/**
 * One host/identity fact rendered in the {@link TrustPrompt} `<dl>` (a host,
 * a key type, a fingerprint, …). A {@link mono} fact is a fingerprint: it is
 * drawn by the shared {@link FingerprintFact} (#9320), with the block glyph and
 * a copy button that confirms via a toast, exactly as every other surface
 * that shows a fingerprint draws it.
 */
export interface TrustFact {
  /** The `<dt>` label, e.g. `Host`, `Fingerprint`. */
  label: string;
  /** The `<dd>` value. */
  value: string;
  /**
   * The value is a fingerprint: render it through {@link FingerprintFact}
   * (full-width row, glyph, wrapped monospace text, copy button).
   */
  mono?: boolean;
  /** `data-testid` forwarded to the `<dd>`. */
  testId?: string;
  /** `data-testid` forwarded to the copy button (on a {@link mono} fact). */
  copyTestId?: string;
  /**
   * A short secondary line above a fingerprint, e.g. its key type (#5627).
   */
  detail?: string;
  /** `data-testid` forwarded to the {@link detail} line. */
  detailTestId?: string;
  /**
   * What the copy button calls the value, e.g. `new fingerprint` (#5862): its
   * accessible name reads "Copy new fingerprint" and the toast "Copied new
   * fingerprint to clipboard". Defaults to the lower-cased {@link label}.
   */
  copyNoun?: string;
  /** `data-testid` forwarded to the glyph (on a {@link mono} fact). */
  glyphTestId?: string;
}

// Re-exported for existing callers and tests; they live with FingerprintText.
export { fingerprintChunks, fingerprintGroups };

/**
 * Props for the shared {@link TrustPrompt} — the security-sensitive
 * trust-on-first-use dialog behind both the SSH host-key prompt (#1959) and the
 * RDP certificate prompt (#1767).
 */
export interface TrustPromptProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** `true` for a *changed* identity — the possible-MITM case warned about. */
  changed: boolean;
  /**
   * Title shown for a new / unknown identity, beside the neutral
   * `MEANING_ICONS.unverifiedIdentity` shield (#8844): nobody has checked the
   * identity yet, so it never draws the checked shield that means "trusted".
   */
  unknownTitle: string;
  /** Title (+ ShieldAlert) shown when the identity *changed*. */
  changedTitle: string;
  /** Lead sentence for a new / unknown identity (ends with a colon). */
  unknownLead: string;
  /** Lead sentence for a *changed* identity (ends with a colon). */
  changedLead: string;
  /**
   * Subject of the MITM warning, e.g. `host key for this server` or
   * `certificate for this host`. The bold `changed` and the shared safety tail
   * are fixed by the primitive so the warning copy stays identical across
   * protocols.
   */
  changedWarningSubject: string;
  /** Host / identity facts rendered in order. */
  facts: TrustFact[];
  /**
   * For a *changed* identity: plain sentences saying what changed (#5862),
   * e.g. "The fingerprint is different" and the key type change.
   * Rendered as a list under the facts; ignored for a new identity.
   */
  changes?: string[];
  /** `data-testid` for the {@link changes} list. */
  changesTestId?: string;
  /**
   * A neutral note under the lead, for either identity, e.g. that known_hosts
   * trusts a certificate authority termiHub cannot check (#7769). Rendered as
   * an info {@link InlineStatus}; nothing when absent.
   */
  notice?: string;
  /** The quieter second part of the {@link notice}. */
  noticeDetail?: string;
  /** `data-testid` for the {@link notice}. */
  noticeTestId?: string;
  /**
   * How the user checks the identity on the server (#8844), e.g. the SSH
   * prompt's "How do I check?" disclosure with the `ssh-keygen -lf` command.
   * Rendered under the facts, for either identity; nothing when absent.
   */
  verifyHelp?: ReactNode;
  /** Reject the identity and abort — also the ESC / scrim / close default. */
  onReject: () => void;
  /** Accept for this session only. */
  onAcceptOnce: () => void;
  /** Accept and remember for the host. */
  onAcceptForHost: () => void;
  /**
   * What the identity is called, e.g. `key` or `certificate` (#10125). With
   * {@link identityHost} it gives a *changed* identity the shared replace
   * wording: the "Replace trusted {noun}" verdict and a hint that says it
   * replaces the old {noun} for the host, so no protocol drifts back to
   * "Accept for host" on a possible man-in-the-middle.
   */
  identityNoun?: string;
  /** The host the identity is trusted for, as the trust store keys it. */
  identityHost?: string;
  /**
   * Label of the accept-and-remember button for a *changed* identity, e.g.
   * `Replace trusted key` (#5627). Defaults to "Replace trusted
   * {@link identityNoun}", else `Accept for host`.
   */
  changedAcceptForHostLabel?: string;
  /**
   * Footer hint for a *changed* identity, saying what accepting for the host
   * does to the old identity (#5627). Defaults to the replace hint built from
   * {@link identityNoun} and {@link identityHost}, else the first-contact hint.
   */
  changedHint?: ReactNode;
  /**
   * For a *changed* identity: a short note pinned above the verdict buttons, in
   * the footer, so it is in view whatever the body scrolls (#7860). For what the
   * user must know before "accept for host", e.g. that it will not stop the
   * prompt. It also describes that button. Nothing when absent.
   */
  changedDecisionNote?: ReactNode;
  /** `data-testid` for the {@link changedDecisionNote}. */
  decisionNoteTestId?: string;
  /** `data-testid` for the modal content node. */
  modalTestId: string;
  /** `data-testid` for the Reject button. */
  rejectTestId: string;
  /** `data-testid` for the Accept-once button. */
  acceptOnceTestId: string;
  /** `data-testid` for the Accept-for-host button. */
  acceptForHostTestId: string;
  /** `data-testid` for the MITM warning block. */
  warningTestId: string;
}

/**
 * The shared trust-on-first-use dialog for security-sensitive server identities.
 * An SSH host key (#1959) and an RDP certificate (#1767) are the same
 * decision — trust an unknown identity, or a *changed* one that could be a
 * man-in-the-middle — so both render through this one component to keep the MITM
 * warning, the three-verdict footer, ESC=reject, and the `role="alert"` behaviour
 * identical across protocols.
 *
 * Three verdicts. For a new identity:
 * - **Reject** (secondary) — abort the connection; ESC / scrim / close do the same.
 * - **Accept once** (secondary) — trust for this session only.
 * - **Accept for host** (primary) — trust and remember.
 *
 * For a *changed* identity the safe choice leads (#5185, #5751, #5826): **Reject**
 * is the primary action at the right end of the footer. Both accepting verdicts
 * are grouped at the left, a group gap away from it (#6699), and use the `danger` style so neither
 * reads as a harmless "continue" while the MITM warning is up: **Accept once** as
 * a quiet link-style action, **Accept for host** (e.g. "Replace trusted key") as a
 * danger button described by the hint that says what it replaces.
 *
 * In both dialogs Reject stands apart from the accepting pair by a group gap
 * (#6699), and Reject takes focus when the dialog opens (#5826), so a stray
 * Enter (typed into a terminal as the dialog appeared) never trusts a key: Enter
 * on Reject, or on any spot in the dialog that is not itself a control, rejects,
 * and so does Escape.
 *
 * Composed from the shared {@link Modal} + {@link Button} primitives; all values
 * come from design tokens. Fingerprint facts render through the shared
 * {@link FingerprintFact}: block glyph, full value and a copy button.
 */
export function TrustPrompt({
  open,
  changed,
  unknownTitle,
  changedTitle,
  unknownLead,
  changedLead,
  changedWarningSubject,
  facts,
  changes,
  changesTestId,
  notice,
  noticeDetail,
  noticeTestId,
  verifyHelp,
  onReject,
  onAcceptOnce,
  onAcceptForHost,
  identityNoun,
  identityHost,
  changedAcceptForHostLabel,
  changedHint,
  changedDecisionNote,
  decisionNoteTestId,
  modalTestId,
  rejectTestId,
  acceptOnceTestId,
  acceptForHostTestId,
  warningTestId,
}: TrustPromptProps) {
  // Reject is the default action (#5751, #5826): it takes focus on open, so
  // Enter on it rejects, and an Enter that reaches the dialog from anywhere that
  // is not itself a control rejects too.
  const hintId = useId();
  // The shared replace wording for a changed identity (#10125); an explicit
  // label or hint (e.g. the known_hosts replace, #8252) still wins.
  const acceptForHostLabel =
    changedAcceptForHostLabel ??
    (identityNoun
      ? tf("trustPrompt.changed.acceptForHost", { noun: identityNoun })
      : "Accept for host");
  const replaceHint =
    changedHint ??
    (identityNoun && identityHost
      ? tf("trustPrompt.changed.hint", { noun: identityNoun, host: identityHost })
      : undefined);
  const noteId = useId();
  const decisionNote = changed && changedDecisionNote ? changedDecisionNote : null;
  const rejectRef = useRef<HTMLButtonElement>(null);
  const rejectOnEnter = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    const control = target.closest(
      "button, a[href], input, select, textarea, [contenteditable='true']"
    );
    // Any other control (an accept verdict, a copy button) keeps its own Enter.
    if (control && control !== rejectRef.current) return;
    // Handled here, so the focused Reject's native click does not fire twice.
    e.preventDefault();
    onReject();
  };

  return (
    <Modal
      open={open}
      // ESC / scrim / close all count as a rejection — the safe default.
      onOpenChange={(next) => !next && onReject()}
      title={
        <span className="ui-trust-prompt__title">
          {changed ? (
            <ShieldAlert
              size={ICON_SIZE.md}
              className="ui-trust-prompt__title-icon ui-trust-prompt__title-icon--warn"
            />
          ) : (
            // Not yet checked (#8844): a neutral shield, never the checked one.
            <MEANING_ICONS.unverifiedIdentity
              size={ICON_SIZE.md}
              className="ui-trust-prompt__title-icon"
              aria-hidden="true"
            />
          )}
          {changed ? changedTitle : unknownTitle}
        </span>
      }
      data-testid={modalTestId}
      initialFocusRef={rejectRef}
      onKeyDown={rejectOnEnter}
      footer={
        changed ? (
          <>
            {decisionNote && (
              <div
                className="ui-trust-prompt__decision-note"
                id={noteId}
                data-testid={decisionNoteTestId}
              >
                {decisionNote}
              </div>
            )}
            <div className="ui-trust-prompt__actions">
              {/* The accepting verdicts sit together at the left, away from the
                safe Reject at the right end (#5826). */}
              <div className="ui-trust-prompt__accepts">
                <Button
                  variant="danger"
                  className="ui-trust-prompt__link"
                  onClick={onAcceptOnce}
                  data-testid={acceptOnceTestId}
                >
                  Accept once
                </Button>
                <Button
                  variant="danger"
                  onClick={onAcceptForHost}
                  aria-describedby={decisionNote ? `${noteId} ${hintId}` : hintId}
                  data-testid={acceptForHostTestId}
                >
                  {acceptForHostLabel}
                </Button>
              </div>
              <Button
                ref={rejectRef}
                variant="primary"
                className="ui-trust-prompt__reject"
                onClick={onReject}
                data-testid={rejectTestId}
              >
                Reject
              </Button>
            </div>
          </>
        ) : (
          <div className="ui-trust-prompt__actions">
            {/* Reject stands apart at the left, a group gap away from the
                accepting pair at the right (#6699). */}
            <Button
              ref={rejectRef}
              variant="secondary"
              onClick={onReject}
              data-testid={rejectTestId}
            >
              Reject
            </Button>
            <div className="ui-trust-prompt__accepts">
              <Button variant="secondary" onClick={onAcceptOnce} data-testid={acceptOnceTestId}>
                Accept once
              </Button>
              <Button
                variant="primary"
                onClick={onAcceptForHost}
                aria-describedby={hintId}
                data-testid={acceptForHostTestId}
              >
                Accept for host
              </Button>
            </div>
          </div>
        )
      }
    >
      <div className="ui-trust-prompt__body">
        {changed && (
          <div className="ui-trust-prompt__warning" role="alert" data-testid={warningTestId}>
            <ShieldAlert
              size={ICON_SIZE.md}
              className="ui-trust-prompt__warning-icon"
              aria-hidden="true"
            />
            <span>
              The {changedWarningSubject} <strong>changed</strong> since you last trusted it. This
              can mean the server was reinstalled — or that someone is intercepting the connection.
              Only continue if you expected this.
            </span>
          </div>
        )}
        <p className="ui-trust-prompt__lead">{changed ? changedLead : unknownLead}</p>
        {notice && (
          <InlineStatus kind="info" message={notice} detail={noticeDetail} testId={noticeTestId} />
        )}
        <dl className="ui-trust-prompt__facts">
          {facts.map((fact, i) =>
            fact.mono ? (
              <FingerprintFact
                key={fact.testId ?? `${fact.label}-${i}`}
                label={fact.label}
                value={fact.value}
                detail={fact.detail}
                detailTestId={fact.detailTestId}
                copyNoun={fact.copyNoun}
                testId={fact.testId}
                glyphTestId={fact.glyphTestId}
                copyTestId={fact.copyTestId}
              />
            ) : (
              <Fragment key={fact.testId ?? `${fact.label}-${i}`}>
                <dt>{fact.label}</dt>
                <dd data-testid={fact.testId}>
                  <span className="ui-trust-prompt__fact-text">{fact.value}</span>
                </dd>
              </Fragment>
            )
          )}
        </dl>
        {changed && changes && changes.length > 0 && (
          <ul className="ui-trust-prompt__changes" data-testid={changesTestId}>
            {changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {verifyHelp}
        <p className="ui-trust-prompt__hint" id={hintId}>
          {changed && replaceHint ? (
            replaceHint
          ) : (
            <>
              Verify the fingerprint matches the one your server administrator reports.
              &ldquo;Accept for host&rdquo; remembers it so you are not asked again.
            </>
          )}
        </p>
      </div>
    </Modal>
  );
}
