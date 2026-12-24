/**
 * The toast an attended, canceled connect shows (#5188, #5838, #5881).
 *
 * Every connect path that a user can cancel at a dialog (the unlock dialog, a
 * password prompt) or with Abort acknowledges it the same way: the canceled
 * dialog is gone and no tab opens, so the toast names what stopped and offers
 * the next step — "Retry", or after a canceled unlock "Type password instead"
 * (the store stays locked and the connect asks for its password).
 */
import { toast } from "@/components/ui";
import { withdrawReopenOffer } from "@/utils/reopenTab";
import { quoteName } from "@/utils/joinWords";

/** `Connect to "<name>" canceled.` (#5838). */
export function connectCanceledText(name: string): string {
  return `Connect to ${quoteName(name)} canceled.`;
}

/** After a canceled unlock: the saved password stays locked (#5838). */
export function connectCanceledLockedText(name: string): string {
  return `${connectCanceledText(name)} Its saved password stays locked.`;
}

/** The action on a canceled unlock's toast (#5838), as in the unlock dialog. */
export const CONNECT_CANCELED_TYPE_PASSWORD_LABEL = "Type password instead";

/** The action on a canceled prompt's or aborted connect's toast (#5838). */
export const CONNECT_CANCELED_RETRY_LABEL = "Retry";

/** The toast's test id, and its action's. */
export const CONNECT_CANCELED_TOAST_TEST_ID = "connect-canceled-toast";
export const CONNECT_CANCELED_ACTION_TEST_ID = "connect-canceled-retry";

export interface ConnectCanceledNextStep {
  /** Start the same connect again. */
  retry: () => void;
  /**
   * Start it again without the saved credential, prompting for it. Offered
   * instead of {@link retry} after a canceled unlock; a path that cannot
   * skip the store leaves it out and offers Retry.
   */
  typePasswordInstead?: () => void;
  /**
   * The toast's text in place of `Connect to "<name>" canceled.`, when the
   * cancel has more to say (which secret was missing, #4429).
   */
  message?: string;
}

/**
 * The one id every canceled-connect toast shares (#6693, #8058): a later
 * cancel, of the same connect or another, replaces the toast on screen
 * instead of stacking a second one beside it. One unlock dialog that several
 * connects wait on reports its cancel once per connect; they all land here.
 */
export const CONNECT_CANCELED_TOAST_ID = "connect-canceled";

/**
 * Acknowledge the attended cancel of the connect to `name`. `after` is what
 * the user canceled: the unlock dialog, or a prompt (or the connect itself).
 * Only the latest cancel is on screen at a time (#8058), and it is the only
 * toast for it: a Reopen of the connection's closed tab goes (#8116).
 */
export function toastConnectCanceled(
  name: string,
  after: "unlock" | "prompt",
  next: ConnectCanceledNextStep
): void {
  const locked = after === "unlock" && next.typePasswordInstead !== undefined;
  // One cancel, one toast (#8116): Retry stands in for the Reopen of the
  // connection's tab closed just before, which this connect's prompt hid.
  withdrawReopenOffer(name);
  const onClick = locked && next.typePasswordInstead ? next.typePasswordInstead : next.retry;
  const text =
    next.message ?? (locked ? connectCanceledLockedText(name) : connectCanceledText(name));
  // toast-policy: explains-outcome — the canceled dialog is gone and no tab opens; this names
  // the connect that stopped and offers the next step (#5838, #5881).
  toast.info(text, {
    id: CONNECT_CANCELED_TOAST_ID,
    testId: CONNECT_CANCELED_TOAST_TEST_ID,
    action: {
      label: locked ? CONNECT_CANCELED_TYPE_PASSWORD_LABEL : CONNECT_CANCELED_RETRY_LABEL,
      testId: CONNECT_CANCELED_ACTION_TEST_ID,
      onClick,
    },
  });
}

/**
 * Acknowledge an attended cancel of the connect to `name` that offers no
 * Retry, with `message` (the connection editor's, whose Connect stays on
 * screen). Like {@link toastConnectCanceled} it is the one toast for the
 * cancel: it replaces an earlier cancel's toast and takes the connection's
 * closed tab out of the Reopen toast (#8116).
 */
export function toastConnectCanceledNotice(name: string, message: string): void {
  withdrawReopenOffer(name);
  // toast-policy: explains-outcome — no tab opens; the message says what stopped and what stays
  toast.info(message, { id: CONNECT_CANCELED_TOAST_ID, testId: CONNECT_CANCELED_TOAST_TEST_ID });
}
