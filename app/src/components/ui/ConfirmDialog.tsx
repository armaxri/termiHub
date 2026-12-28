import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Modal } from "./Modal";
import { CutName } from "./TruncatedText";
import { Button, ButtonVariant } from "./Button";
import { Checkbox } from "./Checkbox";
import { ModalFootStatus } from "./ModalFootStatus";
import { OffReasonNote } from "./OffReasonNote";
import { ICON_SIZE } from "./iconSize";
import "./ui.css";

/**
 * Intent of a {@link ConfirmDialog}, driving the tinted accent icon rendered in
 * the Modal title:
 *
 * - `danger` — destructive/irreversible action: an alert triangle in
 *   `--color-error` (the same token the danger confirm Button uses).
 * - `warn` — a heads-up before a heavy/slow action: an alert triangle in
 *   `--color-warning`.
 * - `default` — no accent icon, unless the caller supplies one via
 *   {@link ConfirmDialogProps.icon | icon} (e.g. a save glyph for the WoL
 *   "save device" modal), which renders untinted.
 */
export type ConfirmDialogVariant = "default" | "warn" | "danger";

/**
 * Optional "don't ask again" opt-out rendered below a confirmation message.
 *
 * Drawn as a {@link Checkbox} rather than a {@link Toggle}: the opt-out is
 * scoped to the confirmation, so it reads as "apply this when I press Confirm"
 * — a switch would promise that it applied the moment it was flipped.
 * Consumers are expected to honour that contract and defer the write to their
 * `onConfirm`.
 */
export interface ConfirmDontAskAgain {
  /** Current checked state. */
  checked: boolean;
  /** Called with the next value when the user ticks the checkbox. */
  onChange: (checked: boolean) => void;
  /** Visible label (defaults to "Don't ask again"). */
  label?: string;
  /**
   * What ticking it does from now on, in a line under the label (#8547), when
   * the label alone does not say it.
   */
  hint?: string;
  /** Test hook forwarded to the checkbox. */
  "data-testid"?: string;
}

/** A third choice offered by a {@link ConfirmDialog} besides Cancel/Confirm. */
export interface ConfirmAlternateAction {
  /** Button label. */
  label: string;
  /** Invoked when chosen; a returned `Promise` drives the Button's pending state. */
  onClick: () => void | Promise<void>;
  /** Button variant (defaults to `"secondary"`). */
  variant?: ButtonVariant;
  /** Optional leading icon inside the button, before its label. */
  icon?: React.ReactNode;
  /** Disable the button. Prefer {@link ConfirmAlternateAction.disabledReason}, which says why. */
  disabled?: boolean;
  /**
   * Why the choice is off (e.g. "Paste as one line" for an over-long paste,
   * #8365). Set, the button is off with a reason (#9023): it stays in the tab
   * order, does nothing when activated, and the dialog says this line in its
   * footer foot-note, tied to the button with `aria-describedby`, so nobody
   * faces a greyed button with no reason. A choice that can never apply is
   * better left out.
   */
  disabledReason?: string;
  /**
   * Full test id of a {@link ConfirmDialogProps.secondaryActions} button, e.g.
   * `"file-editor-conflict-save-compare"` (defaults to
   * `${testIdBase}-secondary-<index>`). Give the whole id as a literal string,
   * not a suffix: the static testid catalog and the system-test drift guard read
   * it from the call site, and a suffix joined at render time hides it (#8693).
   * Its disabled-reason line is `${testId}-reason`. On `alternateAction` it
   * replaces `${testIdBase}-alternate`.
   */
  testId?: string;
}

/**
 * Controls whose own keyboard behaviour (Enter or Space activates, toggles,
 * opens or adds a line) must not double as the dialog's Enter-to-confirm.
 * Single-line text inputs are deliberately absent: Enter in one submits, which
 * is what a body-slot form inside a confirmation expects.
 */
const OWN_ENTER_MEANING_SELECTOR = [
  "button",
  "a[href]",
  "select",
  "textarea",
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="button"]',
  'input[type="submit"]',
  'input[type="reset"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="tab"]',
  '[contenteditable="true"]',
].join(", ");

/** Whether Enter on `target` belongs to that control rather than the dialog. */
function hasOwnEnterMeaning(target: HTMLElement | null): boolean {
  return Boolean(target?.closest?.(OWN_ENTER_MEANING_SELECTOR));
}

/**
 * Whether the footer's buttons fit side by side in `footWidth` px (#9863):
 * each button's own width plus the gaps. The stacked column right-aligns the
 * buttons without stretching them, so the sum reads the same in both layouts.
 */
function actionsFitOneRow(group: HTMLElement, footWidth: number): boolean {
  if (footWidth <= 0) return true;
  const buttons = Array.from(group.children) as HTMLElement[];
  const gap = parseFloat(getComputedStyle(group).columnGap) || 0;
  const needed =
    buttons.reduce((sum, button) => sum + button.offsetWidth, 0) +
    gap * Math.max(0, buttons.length - 1);
  return needed <= footWidth + 0.5;
}

/** The footer's content width: its box less its side padding. */
function footContentWidth(foot: HTMLElement): number {
  const style = getComputedStyle(foot);
  return (
    foot.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
  );
}

/** A footer action of a {@link ConfirmDialog}, for {@link ConfirmDialogProps.onActionPreview}. */
export type ConfirmFooterAction = "cancel" | "alternate" | "confirm";

/** Props for the shared {@link ConfirmDialog} primitive. */
export interface ConfirmDialogProps {
  /** Whether the dialog is open (controlled). */
  open: boolean;
  /** Heading text. */
  title: React.ReactNode;
  /**
   * Intent driving the tinted title accent icon (defaults to `"default"`, which
   * shows no icon). `danger` renders the failure glyph (`MEANING_ICONS.failure`)
   * tinted with `--color-error`, `warn` the warning glyph
   * (`MEANING_ICONS.warning`) tinted with `--color-warning`, so the two differ by
   * more than colour (#8214); see {@link ConfirmDialogVariant}. This
   * is presentational only — the confirm Button's colour is set independently
   * via {@link ConfirmDialogProps.confirmVariant | confirmVariant}.
   */
  variant?: ConfirmDialogVariant;
  /**
   * Optional caller-supplied title accent icon. Overrides the
   * {@link ConfirmDialogProps.variant | variant} default icon, so a
   * `variant="default"` dialog can still show a glyph (e.g. `<Save />` for the
   * WoL save modal). A caller icon on a `danger`/`warn` dialog is still tinted
   * with that variant's accent colour.
   */
  icon?: React.ReactNode;
  /** Optional description for screen readers (rendered visually hidden). */
  description?: string;
  /**
   * Plain body message (the common case). Optional so a caller may supply only
   * a richer {@link ConfirmDialogProps.children | children} body slot instead.
   */
  message?: React.ReactNode;
  /**
   * Optional body slot for richer content (a small form, extra controls, a
   * list). Rendered between {@link ConfirmDialogProps.message | message} and the
   * action row, so a caller may combine a message with extra controls or pass
   * children alone. This is what lets form-carrying confirmations (e.g. the WoL
   * "save host" modal) compose the primitive instead of a hand-rolled Modal.
   */
  children?: React.ReactNode;
  /** Confirm button label (defaults to "Confirm"). */
  confirmLabel?: React.ReactNode;
  /**
   * Full test id of the confirm button, replacing `${testIdBase}-confirm`
   * (e.g. the window close's `close-window-decision-move`, #9151). Give it as a
   * literal string for the testid catalog (#8693).
   */
  confirmTestId?: string;
  /** Cancel button label (defaults to "Cancel"). */
  cancelLabel?: string;
  /**
   * Confirm button variant, chosen by every caller (#9078): `"danger"` (or
   * `"danger-filled"`) for a destructive or irreversible action — a delete, a
   * stop, a revoke, a discard — and `"primary"` for one that only adds or
   * changes something safely (an import, a save, a start). Required rather than
   * defaulted, so a non-destructive confirm cannot fall into the red danger
   * look by leaving it out.
   */
  confirmVariant: ButtonVariant;
  /**
   * Optional leading icon rendered inside the confirm {@link Button} (before its
   * label), forwarded to the Button's `icon` prop. Lets a confirm-shaped dialog
   * that carries an action glyph (e.g. `<MEANING_ICONS.update />` on the agent-update
   * confirm) compose the primitive instead of a hand-rolled {@link Modal}. This
   * is the confirm *button*'s icon — distinct from
   * {@link ConfirmDialogProps.icon | icon}, which tints the title.
   */
  confirmIcon?: React.ReactNode;
  /**
   * Which button holds focus when the dialog opens (defaults to `"cancel"`,
   * the safe choice). `"confirm"` only when the confirm keeps everything, as
   * the window close's "Move tabs" does (#9151).
   */
  initialFocus?: "cancel" | "confirm";
  /**
   * Told which footer action the user is about to take, as it gains focus or
   * the pointer (#6474): a dialog whose body shows that action's outcome
   * follows it. On pointer leave it is told the focused footer action again.
   */
  onActionPreview?: (action: ConfirmFooterAction) => void;
  /**
   * Selector of the body's rows, forwarded to {@link Modal}'s `moreBelowRows`
   * ("3 more below" in the footer when the rows scroll).
   */
  moreBelowRows?: string;
  /** Disable the confirm button (e.g. while a body-slot form is invalid). */
  confirmDisabled?: boolean;
  /**
   * Why the confirm button is off (e.g. "Tick at least one tab to reopen it.").
   * Setting it makes the button off with a reason (#9023: still focusable,
   * inert) and says why at the left of the footer (the shared
   * `ui-modal__foot-note`, #8117), tied to the button by `aria-describedby`
   * (#8439). Prefer it over a bare
   * {@link ConfirmDialogProps.confirmDisabled | confirmDisabled}.
   */
  confirmDisabledReason?: string;
  /**
   * Forwarded to the confirm {@link Button}'s `errorToast`. Defaults to `true`;
   * set `false` when the caller's `onConfirm` reports the failure itself.
   */
  confirmErrorToast?: boolean;
  /**
   * The footer's status line (#9844): a `ModalFootStatus` on its own row
   * above the actions, e.g. why the confirm just failed, shown in place. The
   * off actions' reasons take a row of their own the same way (#9863).
   */
  footStatus?: React.ReactNode;
  /**
   * Whether pressing Enter in the dialog confirms (defaults to `true`). Enter
   * never confirms from a focused control that has its own Enter or Space
   * meaning — Cancel and the other action buttons, a checkbox, radio, switch,
   * select or multi-line text field (#6542) — so ticking an opt-out and pressing
   * Enter cannot run a destructive confirm. Set `false` for a
   * high-stakes confirmation that must take a deliberate activation of the
   * confirm button — Enter then never confirms from the dialog body.
   */
  confirmOnEnter?: boolean;
  /** When provided, renders a "don't ask again" opt-out checkbox. */
  dontAskAgain?: ConfirmDontAskAgain;
  /**
   * Optional third, non-default choice rendered between Cancel and Confirm
   * (e.g. "Keep Both" on the file browser's replace prompt, #5157). Enter
   * never triggers it; its button test id is `${testIdBase}-alternate`.
   */
  alternateAction?: ConfirmAlternateAction;
  /**
   * Further non-default choices, rendered after Cancel and before
   * {@link ConfirmDialogProps.alternateAction | alternateAction} (e.g. "Skip"
   * beside "Cancel upload" on a multi-file upload's per-file prompt, #6521).
   * Enter never triggers them.
   */
  secondaryActions?: ConfirmAlternateAction[];
  /**
   * Invoked when the user confirms. Returning a `Promise` drives the confirm
   * Button's async (pending → success/error) lifecycle.
   */
  onConfirm: () => void | Promise<void>;
  /**
   * Invoked when the user cancels: the Cancel button, and — unless
   * {@link ConfirmDialogProps.onDismiss | onDismiss} is given — ESC and a
   * scrim click.
   */
  onCancel: () => void;
  /**
   * Optional handler for a passive dismissal (ESC, scrim click, close X). When
   * set, those gestures call this instead of `onCancel`, so a dialog whose
   * Cancel button is itself a decision (e.g. the session-restore "Start fresh",
   * #5155) can treat a reflex Escape as "decide later" rather than as that
   * decision. Omit it to keep the default ESC/scrim → `onCancel` mapping.
   */
  onDismiss?: () => void;
  /**
   * Base for the action-button test ids (defaults to `"confirm-dialog"`, so the
   * Cancel/Confirm buttons and the "don't ask again" checkbox are
   * `confirm-dialog-cancel` / `confirm-dialog-confirm` /
   * `confirm-dialog-dont-ask-again`). Override it so a migrated call site keeps
   * its own historical ids (e.g. `"confirm-delete"` → `confirm-delete-cancel` /
   * `confirm-delete-confirm`) without every consumer sharing one id.
   */
  testIdBase?: string;
  /**
   * Dialog width, forwarded to {@link Modal}'s `size` (defaults to `"md"`).
   * Use `"lg"` when the action row carries more buttons than the default
   * width fits on one line (e.g. the four-way per-file upload prompt, #6547),
   * so the primary action is not wrapped onto a row of its own.
   */
  size?: "md" | "lg";
  /** Test hook forwarded to the modal content. */
  "data-testid"?: string;
}

/**
 * The single shared confirmation dialog, for destructive and non-destructive
 * confirmations alike (the caller picks the confirm style via
 * {@link ConfirmDialogProps.confirmVariant | confirmVariant}).
 * Composes {@link Modal} + {@link Button} (+ optional {@link Checkbox}) so every
 * confirm surface shares one look, motion, and safe-default behavior: the
 * Cancel button is focused on open, and Enter confirms only from the confirm
 * button itself or a plain text field — never from Cancel, another action
 * button, or a body control with its own Enter/Space meaning (#6542). Prefer this over hand-rolling a per-feature confirm shell.
 *
 * Carries a plain {@link ConfirmDialogProps.message | message} for the common
 * case; a {@link ConfirmDialogProps.children | children} body slot lets a
 * confirmation compose a small form or extra controls without dropping back to
 * a raw {@link Modal}.
 */
export function ConfirmDialog({
  open,
  title,
  variant = "default",
  icon,
  description,
  message,
  children,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  confirmVariant,
  confirmIcon,
  confirmTestId,
  initialFocus = "cancel",
  onActionPreview,
  moreBelowRows,
  confirmDisabled,
  confirmDisabledReason,
  confirmErrorToast,
  footStatus,
  confirmOnEnter = true,
  dontAskAgain,
  alternateAction,
  secondaryActions,
  testIdBase = "confirm-dialog",
  size = "md",
  onConfirm,
  onCancel,
  onDismiss,
  ...rest
}: ConfirmDialogProps): React.ReactElement {
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const messageId = useId();
  const reasonIdBase = useId();
  const actionTestId = (action: ConfirmAlternateAction, i: number) =>
    action.testId ?? `${testIdBase}-secondary-${i}`;
  // A danger confirm (a delete, a reset) is an alert dialog whose message is its
  // description, so a screen reader announces the consequence with it (#6155).
  const isDanger =
    variant === "danger" || confirmVariant === "danger" || confirmVariant === "danger-filled";
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const alternateBtnRef = useRef<HTMLButtonElement>(null);
  const confirmReasonId = useId();
  const askAgainHintId = useId();
  const confirmOff = confirmDisabled || !!confirmDisabledReason;
  // The footer's buttons stay one group (#9863): one row while they fit, one
  // right-aligned column when they do not, so no button is left alone on a
  // second row, least of all the confirm.
  const [actionsEl, setActionsEl] = useState<HTMLDivElement | null>(null);
  const [stacked, setStacked] = useState(false);
  // The footer width the resize observer last reported, for a layout that
  // cannot measure it itself.
  const footWidthRef = useRef(0);
  // Measured again whenever the buttons change: their labels set their widths.
  const actionsKey = [
    cancelLabel,
    ...(secondaryActions ?? []).map((action) => action.label),
    alternateAction?.label ?? "",
    typeof confirmLabel === "string" ? confirmLabel : "",
  ].join("\u0000");
  useLayoutEffect(() => {
    const foot = actionsEl?.parentElement;
    if (!actionsEl || !foot) return;
    const width = footContentWidth(foot) || footWidthRef.current;
    setStacked(!actionsFitOneRow(actionsEl, width));
  }, [actionsEl, actionsKey]);
  useEffect(() => {
    const foot = actionsEl?.parentElement;
    if (!actionsEl || !foot || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[entries.length - 1]?.contentRect.width ?? footContentWidth(foot);
      footWidthRef.current = width;
      setStacked(!actionsFitOneRow(actionsEl, width));
    });
    observer.observe(foot);
    return () => observer.disconnect();
  }, [actionsEl]);
  // The off actions' reasons, said once each in the footer's foot-note.
  const offReasons = [
    ...(secondaryActions ?? []).flatMap((action, i) =>
      action.disabledReason
        ? [
            {
              id: `${reasonIdBase}-${i}`,
              text: action.disabledReason,
              testId: `${actionTestId(action, i)}-reason`,
            },
          ]
        : []
    ),
    ...(confirmDisabledReason
      ? [
          {
            id: confirmReasonId,
            text: confirmDisabledReason,
            testId: `${testIdBase}-confirm-reason`,
          },
        ]
      : []),
  ];

  // Resolve the title accent icon: a caller-supplied `icon` wins, otherwise the
  // danger variant falls back to the failure glyph, warn to the warning glyph
  // (#8214). `default` has no icon.
  const VariantIcon =
    variant === "danger"
      ? MEANING_ICONS.failure
      : variant === "warn"
        ? MEANING_ICONS.warning
        : null;
  const accentIcon =
    icon ?? (VariantIcon ? <VariantIcon size={ICON_SIZE.md} aria-hidden="true" /> : null);
  const titleNode = accentIcon ? (
    <span className="ui-confirm__title">
      <span
        className={`ui-confirm__title-icon ui-confirm__title-icon--${variant}`}
        data-testid={`${testIdBase}-title-icon`}
      >
        {accentIcon}
      </span>
      <span>{title}</span>
    </span>
  ) : (
    title
  );

  // Focus the safe (Cancel) button on open so an accidental Enter does not
  // trigger the destructive action, or a confirm that keeps everything.
  useEffect(() => {
    if (open) {
      const start = initialFocus === "confirm" ? confirmBtnRef : cancelBtnRef;
      requestAnimationFrame(() => (start.current ?? cancelBtnRef.current)?.focus());
    }
  }, [open, initialFocus]);

  // The footer action the user is about to take (#6474): focused or hovered.
  const previewProps = (action: ConfirmFooterAction) =>
    onActionPreview
      ? {
          onFocus: () => onActionPreview(action),
          onMouseEnter: () => onActionPreview(action),
          onMouseLeave: () => {
            const focused = document.activeElement;
            onActionPreview(
              focused === confirmBtnRef.current
                ? "confirm"
                : focused === alternateBtnRef.current
                  ? "alternate"
                  : "cancel"
            );
          },
        }
      : {};

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => !isOpen && (onDismiss ?? onCancel)()}
      title={titleNode}
      size={size}
      description={description}
      role={isDanger ? "alertdialog" : "dialog"}
      describedById={message != null && message !== false ? messageId : undefined}
      data-testid={rest["data-testid"]}
      moreBelowRows={moreBelowRows}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          if (!confirmOnEnter || confirmOff) return;
          const target = e.target as HTMLElement | null;
          // Enter on the focused confirm button confirms, whatever else is set.
          if (target !== confirmBtnRef.current && hasOwnEnterMeaning(target)) return;
          e.preventDefault();
          onConfirm();
        }
      }}
      footer={
        <>
          {footStatus}
          {/* Every off action's reason in one place, the foot-note (#9023), on
              its own row above the buttons (#9863): beside them it was
              squeezed into a narrow column six lines tall. */}
          {offReasons.length > 0 && (
            <ModalFootStatus>
              <OffReasonNote reasons={offReasons} />
            </ModalFootStatus>
          )}
          <div
            ref={setActionsEl}
            className="ui-confirm__actions"
            data-stacked={stacked ? "" : undefined}
          >
            <Button
              ref={cancelBtnRef}
              variant="secondary"
              onClick={onCancel}
              {...previewProps("cancel")}
              data-testid={`${testIdBase}-cancel`}
            >
              {cancelLabel}
            </Button>
            {secondaryActions?.map((action, i) => (
              <Button
                key={action.testId ?? i}
                variant={action.variant ?? "secondary"}
                onClick={action.onClick}
                disabled={action.disabled}
                disabledReasonId={action.disabledReason ? `${reasonIdBase}-${i}` : undefined}
                data-testid={actionTestId(action, i)}
              >
                {action.label}
              </Button>
            ))}
            {alternateAction && (
              <Button
                ref={alternateBtnRef}
                variant={alternateAction.variant ?? "secondary"}
                icon={alternateAction.icon}
                onClick={alternateAction.onClick}
                {...previewProps("alternate")}
                data-testid={alternateAction.testId ?? `${testIdBase}-alternate`}
              >
                {alternateAction.label}
              </Button>
            )}
            <Button
              ref={confirmBtnRef}
              variant={confirmVariant}
              icon={confirmIcon}
              onClick={onConfirm}
              disabled={confirmDisabled}
              disabledReasonId={confirmDisabledReason ? confirmReasonId : undefined}
              errorToast={confirmErrorToast}
              {...previewProps("confirm")}
              data-testid={confirmTestId ?? `${testIdBase}-confirm`}
            >
              {confirmLabel}
            </Button>
          </div>
        </>
      }
    >
      {message != null && message !== false ? <div id={messageId}>{message}</div> : null}
      {children}
      {dontAskAgain && (
        <label className="ui-confirm__ask-again">
          <Checkbox
            checked={dontAskAgain.checked}
            onCheckedChange={dontAskAgain.onChange}
            aria-label={dontAskAgain.label ?? "Don't ask again"}
            aria-describedby={dontAskAgain.hint ? askAgainHintId : undefined}
            data-testid={dontAskAgain["data-testid"] ?? `${testIdBase}-dont-ask-again`}
          />
          <span>{dontAskAgain.label ?? "Don't ask again"}</span>
        </label>
      )}
      {dontAskAgain?.hint && (
        <p
          id={askAgainHintId}
          className="ui-confirm__ask-again-hint"
          data-testid={`${dontAskAgain["data-testid"] ?? `${testIdBase}-dont-ask-again`}-hint`}
        >
          {dontAskAgain.hint}
        </p>
      )}
    </Modal>
  );
}

/**
 * A name inside a {@link ConfirmDialog} title or message ("Paste 11 lines into
 * router-1?", #8365): kept on one line, so a hyphen never splits it
 * ("router-" / "1"), and cut in its middle with the full name in the shared
 * tooltip when it is longer than the line.
 */
export function ConfirmName({ text }: { text: string }): React.ReactElement {
  return (
    <span className="ui-confirm__name">
      <CutName text={text} tooltip side="top" />
    </span>
  );
}
