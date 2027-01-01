import React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { CheckCircle2, Info, X } from "lucide-react";
import { isImeComposing } from "@/utils/imeComposition";
import { useRowsBelow } from "@/hooks/useRowsBelow";
import { Button } from "./Button";
import { InlineStatus as InlineStatusLine } from "./InlineStatus";
import { MoreBelow } from "./MoreBelow";
import { closeOpenTooltips } from "./Tooltip";
import { registerInlineStatusSink, toast, type InlineStatus } from "./Toast/toast";
import { TOAST_AVOID_PROPS } from "./Toast/toastAvoid";
import { TOAST_DOCK_CHROME_PROPS } from "./Toast/toastDock";
import "./ui.css";

/**
 * The modal's content node, published so descendants can portal into the dialog
 * subtree instead of `document.body`.
 *
 * A modal Radix `Dialog` sets `pointer-events: none` on `document.body` while
 * open. Any Radix menu/select/popover that portals to `document.body` (the
 * default) therefore renders *outside* the dialog and inherits that
 * `pointer-events: none`, making it dead/unclickable in a real browser (jsdom
 * does not enforce this, so unit tests miss it — see #1868). Passing this node
 * as the Radix `Portal` `container` keeps such content inside the dialog, where
 * pointer events are enabled.
 *
 * `null` when there is no modal ancestor (or the content has not mounted yet),
 * in which case callers should fall back to Radix's default `document.body`.
 */
const ModalPortalContainerContext = React.createContext<HTMLElement | null>(null);

/**
 * Returns the nearest enclosing {@link Modal}'s content element, or `null` when
 * not inside a modal. Pass it as the `container` prop of a Radix
 * `DropdownMenu.Portal` / `Select.Portal` / `Popover.Portal` so the portalled
 * content stays clickable inside the dialog (#1868). Radix treats a `null`
 * container as "use the default", so this is safe to pass unconditionally.
 */
export function useModalPortalContainer(): HTMLElement | null {
  return React.useContext(ModalPortalContainerContext);
}

/**
 * The body of the nearest enclosing {@link Modal}, for content rendered inside
 * it; `null` in the head, the footer or outside a modal.
 */
const ModalBodyContext = React.createContext<HTMLElement | null>(null);

/**
 * Returns the enclosing {@link Modal}'s body element when called from content
 * inside the body, else `null`. A menu opened from the body uses it as its
 * collision boundary (#8098): the menu then fits between the dialog's head and
 * footer (flipping or scrolling as needed) and never covers the footer's
 * actions or its still-needed line.
 */
export function useModalBody(): HTMLElement | null {
  return React.useContext(ModalBodyContext);
}

/** Elements that can take keyboard focus, before the disabled/tabindex filter. */
const TABBABLE_SELECTOR = [
  "button",
  "input",
  "select",
  "textarea",
  "a[href]",
  "[tabindex]",
  '[contenteditable="true"]',
].join(",");

/**
 * The first keyboard-tabbable element inside `root`, or `null`. Skips disabled
 * controls, `tabindex="-1"` (so a radio group yields its checked item, the one
 * its roving tabindex leaves tabbable), hidden inputs and `[hidden]` subtrees.
 */
function firstTabbable(root: Element | null | undefined): HTMLElement | null {
  if (!root) return null;
  for (const el of root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)) {
    if (el.tabIndex < 0 || el.closest("[hidden],[inert]")) continue;
    if ((el as HTMLInputElement).disabled) continue;
    if (el instanceof HTMLInputElement && el.type === "hidden") continue;
    return el;
  }
  return null;
}

/**
 * A dialog's inline status line (#5830): the success/info feedback of an
 * action taken in the dialog, shown where the user is looking instead of in a
 * toast that must squeeze in beside the dialog. A polite live region, so a
 * screen reader announces it as it would the toast.
 */
function ModalStatus({ status }: { status: InlineStatus | null }): React.ReactElement {
  const Icon = status?.kind === "success" ? CheckCircle2 : Info;
  return (
    <div
      className="ui-modal__status"
      role="status"
      aria-live="polite"
      data-testid="modal-status"
      data-kind={status?.kind}
    >
      {status ? (
        <>
          <Icon className="ui-modal__status-icon" aria-hidden="true" />
          <span className="ui-modal__status-text">
            {status.message}
            {status.description ? (
              <span className="ui-modal__status-detail"> {status.description}</span>
            ) : null}
          </span>
        </>
      ) : null}
    </div>
  );
}

/**
 * Keeps `data-more-below` on the dialog's scrolling body while content goes on
 * below its edge: the footer fades it out there. It ends with the body.
 */
function watchMoreBelow(body: HTMLDivElement | null): void {
  if (!body || typeof ResizeObserver === "undefined") return;
  const update = () => {
    if (!body.isConnected) {
      sizes.disconnect();
      changes.disconnect();
      return;
    }
    body.toggleAttribute(
      "data-more-below",
      body.scrollHeight - body.clientHeight - body.scrollTop > 1
    );
  };
  const sizes = new ResizeObserver(update);
  const changes = new MutationObserver(update);
  sizes.observe(body);
  changes.observe(body, { childList: true, subtree: true });
  body.addEventListener("scroll", update, { passive: true });
  update();
}

/**
 * Props for the shared {@link Modal} primitive — a token-styled skin over
 * `@radix-ui/react-dialog`. Focus trap, ESC-to-close, scroll lock, and
 * portalling all come from Radix. The overlay uses `--overlay-bg` +
 * `--overlay-blur`; the content uses `--shadow-overlay` and the shared
 * enter/exit motion (fade + 8px rise, disabled under reduced-motion).
 */
export interface ModalProps {
  /** Whether the modal is open (controlled). */
  open: boolean;
  /** Called with the next open state (Radix fires `false` on ESC / close / scrim click). */
  onOpenChange: (open: boolean) => void;
  /** Heading text shown in the modal head. */
  title: React.ReactNode;
  /** Optional description for screen readers (rendered visually hidden). */
  description?: string;
  /** Body content. */
  children: React.ReactNode;
  /** Optional footer content — typically {@link Button} actions. */
  footer?: React.ReactNode;
  /** Hide the built-in close (X) button in the head. */
  hideClose?: boolean;
  /**
   * Content width. `md` (default) is 420px; `lg` is 640px for content-heavy
   * panels; `full` fills the window (minus a gutter) with an unpadded body, for
   * hosting a whole surface such as a zoomed tab (#4329).
   */
  size?: "md" | "lg" | "full";
  /**
   * Where the dialog sits vertically. `center` (default) centres it in the
   * window. `top` pins its top edge a fixed distance below the window's top,
   * so a dialog whose height changes as the user types (a searchable list that
   * narrows) grows and shrinks downwards while its search field stays put
   * instead of jumping as the dialog re-centres (#6973). Ignored for `full`.
   */
  anchor?: "center" | "top";
  /** Extra head content between the title and the close button (e.g. a hint). */
  headExtra?: React.ReactNode;
  /**
   * Called on Escape before the modal closes; `preventDefault()` keeps it open.
   * Not called for an Escape that ends an IME composition (that never closes).
   */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /**
   * Key handler forwarded to the content node (e.g. Enter-to-confirm). Not
   * called for keys that belong to an IME composition.
   */
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  /**
   * The modal holds unsaved input. While `true`, every dismiss path
   * (Escape, a click on the scrim, the X, and any {@link ModalClose} button)
   * first raises an {@link UnsavedChangesDialog}; only "Discard" forwards the
   * close to {@link ModalProps.onOpenChange | onOpenChange}. Explicit actions
   * that close the modal themselves (e.g. Save) are unaffected.
   */
  dirty?: boolean;
  /**
   * A sentence the {@link ModalProps.dirty | dirty} guard's prompt adds after its
   * question, e.g. that the form cannot be saved yet and why (#6249).
   */
  dirtyNote?: string;
  /**
   * The element to focus when the modal opens, instead of Radix's default (the
   * first tabbable, usually the X). Use it for a search or name field rather
   * than `autoFocus`: `autoFocus` moves focus before the focus scope mounts, so
   * the scope records the field — not the opener — as the element to restore
   * focus to on close, and focus falls to `<body>` instead (#4332).
   */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /**
   * Dismiss the success/info toasts still showing when the modal opens (#5618).
   * Set it on error and blocking dialogs (a connection error, the credential
   * unlock), so a stale "Connected" or "Saved" never sits beside the error.
   */
  dismissTransientToasts?: boolean;
  /**
   * Show success/info feedback raised while the modal is open in its own
   * status line, at the left of the footer, instead of a toast beside the
   * dialog (#5830). On by default; off by default for `size="full"`, which
   * hosts a whole surface rather than one task.
   */
  inlineStatus?: boolean;
  /**
   * The dialog role. `alertdialog` is for a confirm that interrupts with a
   * consequence (delete, reset), so assistive tech announces it urgently (#6155).
   */
  role?: "dialog" | "alertdialog";
  /**
   * The id of a visible body element that describes the dialog, used when there
   * is no {@link ModalProps.description | description} (#6155).
   */
  describedById?: string;
  /**
   * A selector for the body's rows (#8420): while rows end below the body's
   * visible edge, the footer leads with the shared "3 more below"
   * ({@link MoreBelow}). For a dialog that lists things, where a cut row
   * otherwise looks like the end of the list.
   */
  moreBelowRows?: string;
  /** Test hook forwarded to the content node. */
  "data-testid"?: string;
}

/**
 * Wrap a footer action (typically a Cancel {@link Button}) so clicking it
 * dismisses the enclosing {@link Modal} through the same path as Escape and the
 * X — including the {@link ModalProps.dirty | dirty} guard. The child receives
 * the click handler, so it must forward `onClick` and a ref (as `Button` does).
 */
export function ModalClose({ children }: { children: React.ReactElement }): React.ReactElement {
  return <Dialog.Close asChild>{children}</Dialog.Close>;
}

/**
 * The open modals, oldest first (#6183, editor-7). A modal that is not the last
 * one is covered by a dialog opened over it (a confirmation over an editor);
 * it hides its footer so only the top dialog's actions show.
 */
let openModals: readonly symbol[] = [];
const modalStackListeners = new Set<() => void>();
function setOpenModals(next: readonly symbol[]): void {
  openModals = next;
  for (const listener of modalStackListeners) listener();
}
function subscribeModalStack(listener: () => void): () => void {
  modalStackListeners.add(listener);
  return () => modalStackListeners.delete(listener);
}

/** Whether another open modal covers the modal `id` while it is `open`. */
function useCoveredByAnotherModal(open: boolean): boolean {
  const [id] = React.useState(() => Symbol("modal"));
  React.useLayoutEffect(() => {
    if (!open) return;
    setOpenModals([...openModals, id]);
    return () => setOpenModals(openModals.filter((m) => m !== id));
  }, [open, id]);
  const stack = React.useSyncExternalStore(subscribeModalStack, () => openModals);
  return open && stack.includes(id) && stack[stack.length - 1] !== id;
}

/**
 * The single shared modal shell. Compose dialogs from this + {@link Button}
 * instead of hand-rolling an overlay, close button, and spacing per dialog.
 */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  hideClose = false,
  size = "md",
  anchor = "center",
  headExtra,
  onEscapeKeyDown,
  onKeyDown,
  dirty = false,
  dirtyNote,
  initialFocusRef,
  dismissTransientToasts = false,
  inlineStatus,
  role = "dialog",
  describedById,
  moreBelowRows,
  ...rest
}: ModalProps): React.ReactElement {
  const statusLine = inlineStatus ?? size !== "full";
  const covered = useCoveredByAnotherModal(open);
  // The message the inline status line shows (#5830), fed by the toast hub.
  const [status, setStatus] = React.useState<InlineStatus | null>(null);
  React.useEffect(() => {
    if (!open || !statusLine) return;
    const unregister = registerInlineStatusSink(setStatus);
    return () => {
      unregister();
      setStatus(null);
    };
  }, [open, statusLine]);
  // Track the content node so descendants can portal into it (#1868). A callback
  // ref stored in state re-renders once the node mounts, so menus opened later
  // pick up the real container rather than falling back to `document.body`.
  const [contentEl, setContentEl] = React.useState<HTMLDivElement | null>(null);
  // The body node, the collision boundary of menus opened from it (#8098).
  const [bodyEl, setBodyEl] = React.useState<HTMLDivElement | null>(null);
  const bodyRef = React.useCallback((node: HTMLDivElement | null) => {
    watchMoreBelow(node);
    setBodyEl(node);
  }, []);
  // How many of the body's rows end below its edge (#8420), when it lists rows.
  const rowsBelow = useRowsBelow(moreBelowRows ? bodyEl : null, moreBelowRows);
  // The discard prompt raised by a dismiss while `dirty`.
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  if (!open && confirmDiscard) setConfirmDiscard(false);
  // The element that had focus when the modal opened, so focus can return to it
  // on close (#4332). Radix only restores focus to a `Dialog.Trigger`, which no
  // caller uses, and its focus scope records the wrong element when a child
  // `autoFocus`es first. Captured while rendering the open transition, i.e.
  // before any child effect or `autoFocus` moves focus.
  const [opener, setOpener] = React.useState(() => ({
    open,
    element: open ? document.activeElement : null,
  }));
  // Closing keeps the recorded opener: the close-autofocus handler runs after
  // this render, so a modal that stays mounted with `open={false}` (rather
  // than unmounting) still finds where to send focus back (#5181).
  if (opener.open !== open) {
    setOpener({ open, element: open ? document.activeElement : opener.element });
  }

  // A tooltip still showing under the dialog would take its Escape (#6219).
  React.useEffect(() => {
    if (open) closeOpenTooltips();
  }, [open]);

  // Clear stale confirmations once per open (#5618), not on every re-render.
  React.useEffect(() => {
    if (open && dismissTransientToasts) toast.dismissTransient();
  }, [open, dismissTransientToasts]);

  const handleOpenChange = (next: boolean) => {
    if (!next && dirty) {
      setConfirmDiscard(true);
      return;
    }
    onOpenChange(next);
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        {/* The scrim carries `<testid>-overlay` so system tests can exercise
            click-outside-to-dismiss (#4010). */}
        <Dialog.Overlay
          className="ui-modal__overlay"
          data-testid={rest["data-testid"] ? `${rest["data-testid"]}-overlay` : undefined}
        />
        <Dialog.Content
          ref={setContentEl}
          className={[
            "ui-modal",
            size !== "md" ? `ui-modal--${size}` : "",
            anchor === "top" && size !== "full" ? "ui-modal--top" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          data-testid={rest["data-testid"]}
          // The whole dialog is a toast keep-clear zone (#5686): a toast raised
          // while it is open never covers its body, only the space around it.
          {...TOAST_AVOID_PROPS}
          // Radix makes everything outside the content inert (aria-hidden) but
          // does not state it on the dialog itself; say so explicitly (#4329).
          aria-modal="true"
          role={role}
          // Another dialog is open over this one: its footer hides (#6183).
          data-covered={covered || undefined}
          // With no `description`, point `aria-describedby` at the caller's body
          // element, or opt out explicitly (Radix's documented pattern) instead
          // of pointing it at a Description element that is never rendered,
          // which also makes Radix log a missing-Description warning (#3356).
          {...(description ? {} : { "aria-describedby": describedById })}
          onCloseAutoFocus={(e) => {
            // Only rescue focus that was lost with the dialog: never pull it
            // back from something that claimed it on close (a new terminal tab,
            // a follow-on dialog).
            const active = document.activeElement;
            const lost = !active || active === document.body;
            const back = opener.element;
            if (!lost || !(back instanceof HTMLElement) || !back.isConnected) return;
            e.preventDefault();
            back.focus();
          }}
          onFocus={(e) => {
            // Focus arriving from outside the dialog was moved by code, never
            // by the user: the open autofocus, the focus trap pulling it back
            // when a closed menu returns focus to its trigger behind the
            // dialog, a stacked dialog handing it back. A control's tooltip
            // opened on that focus would be the top layer and take the first
            // Escape meant for the dialog (#10011), so it is closed again. A
            // Tab or a hover inside the dialog still shows it.
            const from = e.relatedTarget;
            if (from instanceof Node && e.currentTarget.contains(from)) return;
            closeOpenTooltips();
          }}
          onOpenAutoFocus={(e) => {
            // Never start on the X (#5550): Enter/Space there dismisses the
            // dialog instead of accepting it. Prefer the caller's target, then
            // the first tabbable in the body, then in the footer; only a modal
            // with nothing else to focus falls back to Radix's default.
            const content = e.currentTarget as HTMLElement | null;
            const target =
              initialFocusRef?.current ??
              firstTabbable(content?.querySelector(".ui-modal__body")) ??
              firstTabbable(content?.querySelector(".ui-modal__foot"));
            if (!target) return;
            e.preventDefault();
            target.focus();
          }}
          onKeyDown={
            onKeyDown
              ? (e) => {
                  // Dialog-level Enter-to-confirm etc. never act on an IME
                  // composition key (#3767).
                  if (isImeComposing(e)) return;
                  onKeyDown(e);
                }
              : undefined
          }
          onEscapeKeyDown={(e) => {
            // Escape that discards an IME preedit must not close the dialog (#3767).
            if (isImeComposing(e)) {
              e.preventDefault();
              return;
            }
            onEscapeKeyDown?.(e);
          }}
        >
          {/* The provider spans the head too, so a menu in the title (e.g. the
              zoom overlay's tab menu) can portal inside the dialog (#1868). */}
          <ModalPortalContainerContext.Provider value={contentEl}>
            <div className="ui-modal__head" {...TOAST_DOCK_CHROME_PROPS}>
              <Dialog.Title className="ui-modal__title">{title}</Dialog.Title>
              {headExtra}
              {!hideClose ? (
                <Dialog.Close asChild>
                  <button
                    type="button"
                    className="ui-modal__close"
                    aria-label="Close"
                    data-testid="modal-close"
                  >
                    <X className="ui-modal__close-icon" aria-hidden="true" />
                  </button>
                </Dialog.Close>
              ) : null}
            </div>
            {description ? (
              <Dialog.Description
                style={{
                  position: "absolute",
                  width: 1,
                  height: 1,
                  overflow: "hidden",
                  clip: "rect(0 0 0 0)",
                  clipPath: "inset(50%)",
                  whiteSpace: "nowrap",
                }}
              >
                {description}
              </Dialog.Description>
            ) : null}
            <div className="ui-modal__body" ref={bodyRef}>
              <ModalBodyContext.Provider value={bodyEl}>{children}</ModalBodyContext.Provider>
            </div>
            {/* The footer is a toast keep-clear zone of its own (#5618): when the
                dialog is too tall to clear, the stack still never hides its
                actions. */}
            {footer ? (
              <div className="ui-modal__foot" {...TOAST_AVOID_PROPS}>
                {moreBelowRows ? (
                  <MoreBelow
                    count={rowsBelow}
                    data-testid={
                      rest["data-testid"] ? `${rest["data-testid"]}-more-below` : undefined
                    }
                  />
                ) : null}
                {statusLine ? <ModalStatus status={status} /> : null}
                {footer}
              </div>
            ) : statusLine && status ? (
              <div className="ui-modal__status-row">
                <ModalStatus status={status} />
              </div>
            ) : null}
          </ModalPortalContainerContext.Provider>
          {/* Nested inside the content so Radix stacks it as a child layer:
              Escape or a click outside the prompt dismisses only the prompt.
              Mounted only while raised, so a clean modal carries no extra
              dialog tree. */}
          {confirmDiscard ? (
            <UnsavedChangesDialog
              open
              subject="form"
              note={dirtyNote}
              onCancel={() => setConfirmDiscard(false)}
              onJustClose={() => {
                setConfirmDiscard(false);
                onOpenChange(false);
              }}
            />
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What holds the unsaved changes, which picks the {@link UnsavedChangesDialog} copy. */
export type UnsavedChangesSubject =
  | "connection"
  | "file"
  | "file server"
  | "tunnel"
  | "workspace"
  | "form";

/** Props for the shared {@link UnsavedChangesDialog}. */
export interface UnsavedChangesDialogProps {
  /** Whether the dialog is open (controlled). */
  open: boolean;
  /** What holds the changes; drives the message ("This file has unsaved changes"). */
  subject: UnsavedChangesSubject;
  /** Optional display name of the item, quoted in the message. */
  name?: string;
  /** Keep editing (also fired on Escape / scrim / X). */
  onCancel: () => void;
  /** Close and drop the changes. */
  onJustClose: () => void;
  /**
   * Save, then close. When omitted (a caller that cannot save from here, such as
   * the {@link Modal} dismiss guard), only Cancel and "Discard changes" are offered.
   */
  onSaveAndClose?: () => void | Promise<void>;
  /**
   * Why the editor cannot save yet (#8886): the editor's own "Still needed"
   * line, links included. When set, the dialog says it and "Save and close"
   * shows as unavailable, described by that line; a click on it still calls
   * {@link onSaveAndClose}, which should close the dialog and take the user to
   * the first blocking field instead of doing nothing behind the scrim.
   */
  saveBlocked?: React.ReactNode;
  /** A sentence after the question, e.g. that a running service keeps running unchanged. */
  note?: string;
}

/** The message for a subject, optionally naming the item. */
function unsavedChangesMessage(subject: UnsavedChangesSubject, name?: string): string {
  const who = name ? `“${name}”` : subject === "form" ? "You" : `This ${subject}`;
  const verb = subject === "form" && !name ? "have" : "has";
  return `${who} ${verb} unsaved changes. What would you like to do?`;
}

/**
 * The single "unsaved changes" confirmation, shared by every editor
 * that can lose work on close: the connection, file, tunnel and workspace
 * editors, and the {@link Modal} dirty-dismiss guard.
 *
 * It lives beside {@link Modal} because Modal renders it for its own guard; a
 * separate module would form an import cycle.
 *
 * The message is the dialog's accessible description. The visible copy repeats
 * it for sighted users but is hidden from assistive tech, so a screen reader
 * announces it once.
 */
export function UnsavedChangesDialog({
  open,
  subject,
  name,
  onCancel,
  onJustClose,
  onSaveAndClose,
  saveBlocked,
  note,
}: UnsavedChangesDialogProps): React.ReactElement {
  const message = [unsavedChangesMessage(subject, name), note].filter(Boolean).join(" ");
  const blockedId = React.useId();
  const blocked = Boolean(onSaveAndClose && saveBlocked);
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => !isOpen && onCancel()}
      title="Unsaved changes"
      description={message}
      data-testid="unsaved-changes-dialog"
      footer={
        <>
          {/* Named by outcome: right over an editor's own Cancel, a "Cancel"
              here read as "close" while it keeps the editor open (#6183). */}
          <Button variant="secondary" onClick={onCancel} data-testid="unsaved-changes-cancel">
            Keep editing
          </Button>
          <Button variant="danger" onClick={onJustClose} data-testid="unsaved-changes-just-close">
            Discard changes
          </Button>
          {onSaveAndClose ? (
            <Button
              variant="primary"
              onClick={onSaveAndClose}
              aria-disabled={blocked || undefined}
              aria-describedby={blocked ? blockedId : undefined}
              data-invalid={blocked || undefined}
              data-testid="unsaved-changes-save-and-close"
            >
              Save and close
            </Button>
          ) : null}
        </>
      }
    >
      <p aria-hidden="true" data-testid="unsaved-changes-message">
        {message}
      </p>
      {blocked ? (
        <InlineStatusLine
          kind="info"
          id={blockedId}
          message={saveBlocked}
          testId="unsaved-changes-save-blocked"
        />
      ) : null}
    </Modal>
  );
}
