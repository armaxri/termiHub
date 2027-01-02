import { createElement } from "react";
import { toast as sonnerToast } from "sonner";
import { clock } from "@/utils/clock";
import { failureReason } from "./failureReason";
import { frontendError } from "@/utils/frontendLog";
import { t } from "@/i18n/catalog";
import { recordToast, sameNotification, type ToastHistoryKind } from "./toastHistory";
import { boundOffer, countedTitle } from "./toastFold";
import { toastDescription } from "./toastDescription";
import { toastGlyphIcon, type ToastGlyph } from "./toastGlyphs";
import {
  getStackCapacity,
  getStackEntries,
  holdBackCandidate,
  makeWayCandidate,
  setStackCapacity,
  setStackHeldCount,
  stackClear,
  stackRemove,
  stackShow,
  type StackEntry,
  type StackKind,
} from "./toastStackModel";

export { FAILURE_REASON_MAX, failureReason } from "./failureReason";
export { TOAST_GLYPHS, type ToastGlyph } from "./toastGlyphs";

/**
 * A single inline action button rendered on a toast (a token-styled skin over
 * sonner's `action`). Use for one-tap recovery affordances such as
 * "Reconnect failed tabs" on a partial-restore summary.
 */
export interface ToastAction {
  /** Button label. */
  label: string;
  /** Invoked when the action button is pressed. */
  onClick: () => void;
  /**
   * `data-testid` for the button's label, so a system test can press it (the
   * bridge finds elements by test id; a click on the label reaches the button).
   */
  testId?: string;
  /**
   * The offer is bound to its moment (#9109): an Undo or a Reopen, valid only
   * while its toast is up. Set only by `showUndoToast` and the reopen-tab
   * offer. Recent notifications shows such a button while its toast is still
   * on offer, and "<label> no longer available" after. Every other button
   * (Retry, Restart to update, Show) stands there until it is pressed.
   */
  expires?: true;
}

/** The sonner action for `action`, its label tagged with `action.testId` if set. */
function sonnerAction(action: ToastAction | undefined) {
  if (!action?.testId) return action;
  return {
    label: createElement("span", { "data-testid": action.testId }, action.label),
    onClick: action.onClick,
  };
}

/** `action` with `forget` run before its own handler (it closes the toast). */
function forgetting(action: ToastAction | undefined, forget: () => void): ToastAction | undefined {
  if (!action) return action;
  return {
    ...action,
    onClick: () => {
      forget();
      action.onClick();
    },
  };
}

/** Options accepted by the toast helpers. A thin, intentional subset of sonner. */
export interface ToastOptions {
  /** Secondary line rendered under the title. */
  description?: string;
  /**
   * Lines behind a "Details" disclosure under the description (#7197): each
   * item of a list too long for the description line, such as every failed
   * connection with its reason. Its history row draws them the same way (#9109).
   */
  details?: readonly string[];
  /**
   * Explicit id. Reuse an id to update an existing toast in place (used by
   * {@link ToastPromise} to resolve a loading toast into success/error).
   */
  id?: string | number;
  /**
   * Auto-dismiss duration in ms. Defaults follow the intent: success/info
   * auto-dismiss, errors persist until dismissed. Pass `Infinity` to persist.
   * A toast with a button stays at least {@link MIN_ACTION_TOAST_MS} (#6904).
   */
  duration?: number;
  /** Optional inline action button (e.g. a retry affordance). */
  action?: ToastAction;
  /**
   * The decline slot (#9110): a second, quieter button that declines the
   * offer and closes the toast, e.g. "Not now" beside an "Install" action
   * (#5753). It renders before the action, as a ghost button, and turns the
   * action into the primary button at the right. Only a real decline goes
   * here: a button that leads somewhere ("Show", "Show in folder", "Reveal",
   * "Export diagnostics") is the {@link link}. `toastDeclineSlot.test.ts`
   * holds every call site to that.
   */
  cancel?: ToastAction;
  /**
   * The link under the description to where the toast's subject shows, such
   * as an import's "Show" or a run's "Show output" (#8584, #9110). Every toast
   * kind draws it. Pressing it leaves the toast up.
   */
  link?: ToastAction;
  /**
   * `data-testid` rendered on the toast element, so a system test can assert a
   * specific toast appeared (e.g. the external-spawn outcome toasts, #4010).
   */
  testId?: string;
  /**
   * Dismiss this toast as soon as a dialog opens (#5665). For a toast that
   * offers an action on what was on screen a moment ago (a "Closed … /
   * Reopen" undo): once a dialog takes over, it would only sit beside the
   * dialog, over a backdrop that blocks it.
   */
  dismissOnModal?: boolean;
  /**
   * Keep this toast out of the notification history (#6904). For a toast that
   * only repeats what another one in the history already says.
   */
  history?: false;
  /**
   * Say it quietly but keep it (#9498): no toast goes on screen, and any toast
   * up under {@link id} is taken down, but the notification is recorded in
   * Recent notifications with its description, Details, button and link, so
   * it can be found again and its Retry pressed there. For an outcome the
   * subject's own strip or row already shows on screen ("say it once, where
   * the user looks", #9169): every such branch raises its toast with this, so
   * none loses the message (`quietOutcomes.test.ts`).
   */
  quiet?: boolean;
  /**
   * A meaning glyph drawn in place of the kind's (#8561), in the toast and in
   * its Recent notifications row: `"blocked"` for something held back, such
   * as a plugin request the sandbox blocked. Only {@link TOAST_GLYPHS} names.
   */
  glyph?: ToastGlyph;
}

/**
 * A failed action, for {@link ToastApi.failure} (#6903). It follows the error
 * toast rule in `docs/copy-style.md`: the title says what did not happen, the
 * description says why, and a Retry is offered when trying again is safe.
 */
export interface ToastFailure {
  /**
   * What did not happen, as "Couldn't <verb> <thing>" in sentence case
   * ("Couldn't stop tunnel “db”"). Never contains the error text.
   */
  title: string;
  /**
   * Why: the caught error (or a sentence). It is mapped to its human message
   * (any backend code marker stripped) and shown as the description; only its
   * first line shows, the full text goes to the log viewer.
   */
  reason?: unknown;
  /**
   * What to do about it, as a sentence shown after the reason. It is never cut,
   * unlike the reason (#7158).
   */
  next?: string;
  /**
   * Run the action again. Adds a "Retry" button; pass it only when trying
   * again is safe (stop, pause, resume, save, reload, connect).
   */
  retry?: () => void;
  /** Lines behind a "Details" disclosure, see {@link ToastOptions.details}. */
  details?: readonly string[];
  /** Another recovery button ("Show", "Open settings"). Ignored with `retry`. */
  action?: ToastAction;
  /** The decline slot, see {@link ToastOptions.cancel}: never navigation. */
  cancel?: ToastAction;
  /** A link under the description, see {@link ToastOptions.link}. */
  link?: ToastAction;
  /** Test id of the Retry button, so a system test can press it. */
  retryTestId?: string;
  /** Explicit id, to replace a loading toast or an earlier failure in place. */
  id?: string | number;
  /** `data-testid` rendered on the toast element. */
  testId?: string;
  /** Record it without a toast, see {@link ToastOptions.quiet} (#9498). */
  quiet?: boolean;
}

/** `text` ending in sentence punctuation, so a next step can follow it (#7164). */
function endSentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/** The success/error messages a loading toast resolves into. */
export interface ToastPromiseMessages<T> {
  /** Message shown while the promise is pending. */
  loading: string;
  /** Message shown on resolve. May derive from the resolved value. */
  success: string | ((value: T) => string);
  /** Message shown on reject. May derive from the error. */
  error: string | ((error: unknown) => string);
}

/**
 * Work running in the background, for {@link ToastApi.progress} (#9497): an
 * automation run, a scheduled run, an agent setup or update, a bulk reconnect.
 */
export interface ToastProgress {
  /**
   * The toast id. Every update of the work shows under it, and its outcome
   * toast replaces it under the same id.
   */
  id: string | number;
  /** What runs: "Running automation “Deploy”…", "Setting up the agent on X…". */
  title: string;
  /** The current step or state, under the title. */
  description?: string;
  /**
   * Stop the work. Adds a Stop button (or {@link stopLabel}); leave it out
   * when the work cannot be stopped. The toast goes before it is called, so
   * the outcome toast that follows under the same id stays up.
   */
  onStop?: () => void;
  /** The Stop button's label when "Stop" is not the word: "Cancel", "Stop reconnecting". */
  stopLabel?: string;
  /** Test id of the Stop button. */
  stopTestId?: string;
  /** Test id of the Hide button. */
  hideTestId?: string;
  /** A link under the description, see {@link ToastOptions.link}. */
  link?: ToastAction;
  /** `data-testid` rendered on the toast element. */
  testId?: string;
}

/**
 * Errors persist until the user dismisses them; sonner treats a non-finite
 * duration as "no auto-dismiss".
 */
const PERSIST_DURATION = Infinity;

/**
 * Re-dismisses scheduled for toasts dismissed by id, keyed by toast id (#4812).
 *
 * sonner mounts a new or updated toast on a `setTimeout` tick but applies a
 * dismiss on animation frames. A dismiss that lands before its toast mounted —
 * a loading toast wrapping an IPC call that resolves at once, when a frame
 * runs before the mount timer — finds nothing to remove and is lost, and a
 * loading toast has no close button, so it would stay on screen for good.
 *
 * {@link toast.dismiss} therefore repeats the dismiss on a timer scheduled
 * after the mount timer (equal-delay timers run in the order they were set),
 * so the repeat always reaches the mounted toast. Reusing the id for a new or
 * updated toast before then cancels the repeat, so it never removes the
 * toast that replaced the dismissed one.
 */
const pendingRedismiss = new Map<string | number, ReturnType<typeof setTimeout>>();

/** Cancel a scheduled re-dismiss because `id` is being shown again. */
function cancelRedismiss(id: string | number | undefined): void {
  if (id === undefined) return;
  const timer = pendingRedismiss.get(id);
  if (timer === undefined) return;
  clock.clearTimeout(timer);
  pendingRedismiss.delete(id);
}

/**
 * The sonner id a toast id shows under now, for ids that were dismissed
 * (#5904). sonner applies a dismiss two animation frames after it is issued,
 * to whatever toast then has that id. A toast shown again under the same id
 * within those frames — a deferred success toast re-shown as the stack undocks,
 * a loading toast replaced right after its dismiss — was taken down by the
 * stale dismiss. So a dismissed id moves to a fresh sonner id: the stale
 * dismiss only ever reaches the toast it was meant for. Updating a toast that
 * is still showing keeps its sonner id, so it is replaced in place.
 */
const sonnerIds = new Map<string | number, string>();

/** At most this many moved ids are remembered; the oldest are dropped. */
const MAX_SONNER_IDS = 200;

/** Counter making each moved sonner id unique. */
let nextSonnerGeneration = 0;

/** The sonner id the toast `id` shows under. */
function sonnerIdOf(id: string | number): string | number;
function sonnerIdOf(id: string | number | undefined): string | number | undefined;
function sonnerIdOf(id: string | number | undefined): string | number | undefined {
  return id === undefined ? undefined : (sonnerIds.get(id) ?? id);
}

/** Move `id` to a fresh sonner id, out of reach of the dismiss just issued. */
function retireSonnerId(id: string | number): void {
  sonnerIds.delete(id);
  sonnerIds.set(id, `${String(id)}~${++nextSonnerGeneration}`);
  if (sonnerIds.size > MAX_SONNER_IDS) {
    const oldest = sonnerIds.keys().next().value;
    if (oldest !== undefined) sonnerIds.delete(oldest);
  }
}

/** `id`, a fresh id sonner just gave a toast, now shows under itself. */
function adoptSonnerId(id: string | number): string | number {
  sonnerIds.delete(id);
  return id;
}

/** Dismiss `id` now and once more after any pending mount of it has landed. */
function dismissById(id: string | number): void {
  cancelRedismiss(id);
  shownTransient.delete(id);
  shownPersistent.delete(id);
  const sonnerId = sonnerIdOf(id);
  unstack(sonnerId);
  retireSonnerId(id);
  sonnerToast.dismiss(sonnerId);
  pendingRedismiss.set(
    id,
    clock.setTimeout(() => {
      pendingRedismiss.delete(id);
      sonnerToast.dismiss(sonnerId);
    }, 0)
  );
}

/**
 * Ids of the progress toasts the user hid (#9497). A later update of the same
 * work does not bring the toast back; its outcome (any other toast under the
 * id) or a dismiss by the caller forgets the id, so the next run shows again.
 */
const hiddenProgress = new Set<string | number>();

/** Forget that the progress toast `id` was hidden: something else shows under it now. */
function unhideProgress(id: string | number | undefined): void {
  if (id !== undefined) hiddenProgress.delete(id);
}

/**
 * Ids of the success/info toasts that may still be on screen (#5618). They are
 * transient confirmations, so {@link toast.dismissTransient} clears them when
 * something more important takes over (an error dialog). Reusing an id for an
 * error or loading toast drops it from this set.
 */
const transientIds = new Set<string | number>();

/**
 * Cap on {@link transientIds}: auto-dismissed toasts never report back, so the
 * oldest ids are dropped (they are long gone from the screen by then).
 */
const MAX_TRACKED_TRANSIENT = 50;

/** Record (or forget) `id` as a transient toast. */
function trackTransient(id: string | number | undefined, transient: boolean): void {
  if (id === undefined) return;
  transientIds.delete(id);
  if (!transient) return;
  transientIds.add(id);
  if (transientIds.size > MAX_TRACKED_TRANSIENT) {
    const oldest = transientIds.values().next().value;
    if (oldest !== undefined) transientIds.delete(oldest);
  }
}

/** Ids of the toasts raised with {@link ToastOptions.dismissOnModal}. */
const modalStaleIds = new Set<string | number>();

/** Record (or forget) `id` as a toast a dialog opening dismisses. */
function trackModalStale(id: string | number | undefined, stale: boolean | undefined): void {
  if (id === undefined) return;
  modalStaleIds.delete(id);
  if (!stale) return;
  modalStaleIds.add(id);
  if (modalStaleIds.size > MAX_TRACKED_TRANSIENT) {
    const oldest = modalStaleIds.values().next().value;
    if (oldest !== undefined) modalStaleIds.delete(oldest);
  }
}

/** The options a shown toast keeps: always an id, and its repeat count (#9228). */
type SpecOptions = ToastOptions & {
  id: string | number;
  /** How many times it was raised while up, folded into it; unset for once. */
  count?: number;
  /** This raise is a repeat folded into the toast up under `id`. */
  repeat?: true;
};

/** A success/info toast, kept so it can be taken down and shown again later. */
interface TransientSpec {
  kind: "success" | "info";
  message: string;
  opts: SpecOptions;
  /** When it went on screen (`Date.now()`), for its remaining lifetime (#5914). */
  shownAt?: number;
}

/**
 * The success/info toasts on screen, by id (#5715): what
 * {@link setTransientDeferred} takes down and queues when the stack docks. A
 * toast leaves the map when it closes or is dismissed.
 */
const shownTransient = new Map<string | number, TransientSpec>();

/** An error or warning toast on screen, kept so it can be shown again in front (#8878). */
interface PersistentSpec {
  kind: "error" | "warning";
  message: string;
  opts: SpecOptions;
  /** The lifetime it shows with, in ms (`Infinity` when it persists). */
  duration: number;
  /** When it went on screen (`clock.now()`). */
  shownAt?: number;
}

/** The error and warning toasts on screen, by id (#8878). */
const shownPersistent = new Map<string | number, PersistentSpec>();

/**
 * Success/info toasts waiting for the docked stack to undock (#5715), oldest
 * first. Keyed by id, so a newer toast with the same id replaces the older.
 */
const deferredTransient = new Map<string | number, TransientSpec>();

/** At most this many deferred toasts are kept; the oldest are dropped. */
const MAX_DEFERRED = 10;

/** Whether success/info toasts are deferred right now (#5715). */
let deferring = false;

/**
 * A toast held back off the stack: a plain success/info toast so a failure
 * stays in view (#8553), or a toast without a button so one with a button
 * stays in view (#8878). Exactly one of `transient` and `persistent` is set.
 */
interface HeldToast {
  transient?: TransientSpec;
  persistent?: PersistentSpec;
  /** When its lifetime runs out (`clock.now()` time; `Infinity` if it persists). */
  until: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Toasts taken off the stack because a failure, or a toast with a button,
 * would have been out of view behind them, oldest first. Each comes back
 * once the stack has room, with the lifetime it has left; one whose lifetime
 * runs out while held is dropped (it is in the notification history).
 */
const heldBack = new Map<string | number, HeldToast>();

/** Tell the stack mirror how many toasts are held, and which are failures. */
function publishHeld(): void {
  const failures: (string | number)[] = [];
  for (const [id, held] of heldBack) if (held.persistent) failures.push(id);
  setStackHeldCount(heldBack.size, failures);
}

/** Whether {@link rebalance} is running, so the changes it makes do not re-enter it. */
let rebalancing = false;

/** Put a toast shown under `sonnerId` on the stack mirror, then rebalance. */
function stack(
  sonnerId: string | number,
  id: string | number,
  kind: StackKind,
  actionable = false
): void {
  stackShow({ sonnerId, id, kind, actionable });
  rebalance();
}

/** Take the toast shown under `sonnerId` off the stack mirror, then rebalance. */
function unstack(sonnerId: string | number): void {
  stackRemove(sonnerId);
  rebalance();
}

/** Forget the held-back copy of `id` (it is shown again, replaced or dismissed). */
function dropHeld(id: string | number): void {
  const held = heldBack.get(id);
  if (!held) return;
  if (held.timer !== undefined) clock.clearTimeout(held.timer);
  heldBack.delete(id);
  publishHeld();
}

/** Take the toast `id` off the stack and hold it back (#8553, #8878). */
function holdBack(id: string | number): void {
  const transient = shownTransient.get(id);
  const persistent = shownPersistent.get(id);
  if (!transient && !persistent) {
    // Not a toast this module shows any more: drop it from the mirror.
    stackRemove(sonnerIdOf(id));
    return;
  }
  const remaining = transient
    ? remainingLifetime(transient)
    : remainingPersistent(persistent as PersistentSpec);
  dismissById(id);
  keepHeld(id, { transient, persistent }, remaining);
}

/** Hold `toast` back as `id` for the `remaining` ms of its lifetime. */
function keepHeld(
  id: string | number,
  toast: Pick<HeldToast, "transient" | "persistent">,
  remaining: number
): void {
  const timer = Number.isFinite(remaining)
    ? clock.setTimeout(() => dropHeld(id), Math.max(0, remaining))
    : undefined;
  heldBack.set(id, { ...toast, until: clock.now() + remaining, timer });
  publishHeld();
}

/**
 * Whether the new toast `entry` would be held back the moment it went on the
 * stack (#8878). Such a toast is held at once instead of drawn and taken down
 * again, so it never flashes up over the toast it makes way for.
 */
function heldOnArrival(entry: StackEntry): boolean {
  const entries = getStackEntries();
  if (entries.some((e) => e.sonnerId === entry.sonnerId)) return false;
  const next = [entry, ...entries];
  const capacity = getStackCapacity();
  const candidate = holdBackCandidate(next, capacity) ?? makeWayCandidate(next, capacity);
  return candidate?.sonnerId === entry.sonnerId;
}

/** Show the held toast `held` again with `remaining` ms of its lifetime left. */
function showHeld(held: HeldToast, remaining: number): void {
  if (held.persistent) {
    showPersistent({ ...held.persistent, duration: remaining });
    return;
  }
  const spec = held.transient as TransientSpec;
  const duration = Number.isFinite(remaining) ? remaining : spec.opts.duration;
  showTransient({ ...spec, opts: { ...spec.opts, duration } });
}

/**
 * Keep failures and buttons in view: while a failure or warning is out of
 * view and a plain success/info toast is in view, hold that toast back
 * (#8553); while a toast with a button is out of view behind a toast without
 * one, hold that one back (#8878); while the stack has room, show the held
 * toasts again, oldest first.
 */
function rebalance(): void {
  if (rebalancing) return;
  rebalancing = true;
  try {
    for (;;) {
      const entries = getStackEntries();
      const capacity = getStackCapacity();
      const candidate = holdBackCandidate(entries, capacity) ?? makeWayCandidate(entries, capacity);
      if (candidate) {
        holdBack(candidate.id);
        continue;
      }
      const oldest = heldBack.entries().next().value;
      if (!oldest || entries.length >= capacity) break;
      const [id, held] = oldest;
      dropHeld(id);
      const remaining = held.until - clock.now();
      if (remaining <= 0) continue;
      showHeld(held, remaining);
    }
  } finally {
    rebalancing = false;
  }
}

/**
 * How many toasts the stack shows at once (#8553): called by the toast hub
 * as it docks, pins or goes back to the usual bottom-right stack.
 */
export function setToastStackCapacity(capacity: number): void {
  setStackCapacity(capacity);
  rebalance();
}

/**
 * sonner's lifetime for a toast raised without a duration (its
 * `TOAST_LIFETIME`; the `Toaster` sets none of its own).
 */
const SONNER_DEFAULT_DURATION = 4000;

/**
 * The shortest lifetime of a toast with a button (#6904): the undo window
 * (`UNDO_WINDOW_MS`). A toast offering Retry, Undo or Reopen has two parts to
 * read and a button to reach, by pointer or by the toast hotkey; sonner's 4 s
 * is too short for that. Hover, keyboard focus and a hidden window pause the
 * timer (see `useToastFocusPause`), per WCAG 2.2.1.
 */
export const MIN_ACTION_TOAST_MS = 10_000;

/** `opts` with a toast with a button given at least {@link MIN_ACTION_TOAST_MS}. */
function withActionMinimum<T extends ToastOptions>(opts: T, fallback?: number): T {
  if (!opts.action && !opts.cancel) return opts;
  const duration = opts.duration ?? fallback ?? MIN_ACTION_TOAST_MS;
  return { ...opts, duration: Math.max(duration, MIN_ACTION_TOAST_MS) };
}

/**
 * Record a toast in the notification history (#6904) and return `opts` with
 * its button tracked there, unless it opted out.
 */
function recorded<T extends SpecOptions>(kind: ToastHistoryKind, message: string, opts: T): T {
  if (opts.history === false) return opts;
  const tracked = recordToast({
    id: opts.id,
    kind,
    message,
    description: opts.description,
    details: opts.details,
    action: opts.action,
    cancel: opts.cancel,
    link: opts.link,
    glyph: opts.glyph,
    ...(opts.repeat ? { repeat: opts.repeat } : {}),
  });
  return {
    ...opts,
    ...(tracked.action ? { action: tracked.action } : {}),
    ...(tracked.cancel ? { cancel: tracked.cancel } : {}),
  };
}

/**
 * Toast ids folded into another toast (#9228), to the id that toast shows
 * under: dismissing or asking about the folded id reaches that toast.
 */
const foldedIds = new Map<string | number, string | number>();

/** At most this many folded ids are remembered; the oldest are dropped. */
const MAX_FOLDED_IDS = 200;

/** The id `id` shows under: the toast it was folded into, or itself. */
function foldedId(id: string | number): string | number {
  return foldedIds.get(id) ?? id;
}

/** The toasts up or held back now, newest last. */
function liveSpecs(): (TransientSpec | PersistentSpec)[] {
  const held = Array.from(heldBack.values(), (h) => h.persistent ?? h.transient);
  return [...shownTransient.values(), ...shownPersistent.values(), ...held].filter(
    (spec): spec is TransientSpec | PersistentSpec => spec !== undefined
  );
}

/**
 * The options of the toast up (or held back) that says the same as the toast
 * about to be raised (#9228), unless either is an offer bound to its moment.
 */
function foldTarget(kind: StackFoldKind, message: string, opts: SpecOptions) {
  if (boundOffer(opts)) return undefined;
  const text = { kind, message, description: opts.description, details: opts.details };
  const same = liveSpecs().filter(
    (spec) =>
      !boundOffer(spec.opts) &&
      sameNotification(
        {
          kind: spec.kind,
          message: spec.message,
          description: spec.opts.description,
          details: spec.opts.details,
        },
        text
      )
  );
  // The caller's own toast first, when it is one of them.
  return (same.find((spec) => spec.opts.id === opts.id) ?? same[0])?.opts;
}

/** Take down what shows under `own`, folded into `into`, and point `own` at it. */
function foldOwnId(own: string | number, into: string | number): void {
  forgetTransientSpec(own);
  shownPersistent.delete(own);
  trackTransient(own, false);
  trackModalStale(own, false);
  if (getStackEntries().some((e) => e.id === own)) dismissById(own);
  foldedIds.set(own, into);
  if (foldedIds.size > MAX_FOLDED_IDS) {
    const oldest = foldedIds.keys().next().value;
    if (oldest !== undefined) foldedIds.delete(oldest);
  }
}

/**
 * `opts`, folded into the toast up that says the same (#9228): raised under
 * that toast's id with its count one up, so it is updated in place instead of
 * stacking a copy. A different id of the caller's is taken down (a loading
 * toast resolving into the repeat) and from then on reaches the folded toast.
 */
function folded(kind: StackFoldKind, message: string, opts: SpecOptions): SpecOptions {
  foldedIds.delete(opts.id);
  const target = foldTarget(kind, message, opts);
  if (!target) return opts;
  // The same toast updated in place under its id is no repeat: it keeps its count.
  if (target.id === opts.id) return { ...opts, count: target.count };
  foldOwnId(opts.id, target.id);
  return { ...opts, id: target.id, count: (target.count ?? 1) + 1, repeat: true };
}

/**
 * A toast raised {@link ToastOptions.quiet} (#9498): recorded in Recent
 * notifications as it would have been, buttons and all, while nothing goes on
 * screen and any toast up under its id (a progress toast, an earlier alert of
 * the same subject) is taken down. Returns the id.
 */
function raiseQuiet(kind: ToastHistoryKind, message: string, given: ToastOptions): string | number {
  const opts = withId(given);
  toast.dismiss(opts.id);
  recorded(kind, message, opts);
  return opts.id;
}

/**
 * A success/info toast that is raised: recorded unless it goes to an open
 * dialog's status line (feedback the dialog shows in place, #5830).
 */
function raiseTransient(
  kind: "success" | "info",
  message: string,
  given: ToastOptions | undefined
): string | number {
  if (given?.quiet) return raiseQuiet(kind, message, given);
  unhideProgress(given?.id);
  const opts = folded(kind, message, withActionMinimum(withId(given)));
  const inline = inlineSinks.length > 0 && !opts.action && !opts.cancel;
  return showTransient({ kind, message, opts: inline ? opts : recorded(kind, message, opts) });
}

/**
 * An error or warning toast: recorded, and on screen until dismissed unless
 * `given` sets a duration. A dialog opening does not take it down.
 */
function raisePersistent(
  kind: "error" | "warning",
  message: string,
  given: ToastOptions | undefined
): string | number {
  if (given?.quiet) return raiseQuiet(kind, message, given);
  unhideProgress(given?.id);
  cancelRedismiss(given?.id);
  forgetTransientSpec(given?.id);
  // One without an id gets one, so its history entry can dismiss it.
  const opts = recorded(
    kind,
    message,
    folded(kind, message, withActionMinimum(withId(given), PERSIST_DURATION))
  );
  dropHeld(opts.id);
  trackTransient(opts.id, false);
  trackModalStale(opts.id, opts.dismissOnModal);
  showPersistent({ kind, message, opts, duration: opts.duration ?? PERSIST_DURATION });
  return opts.id;
}

/** The lifetime the error or warning `spec` has left now. */
function remainingPersistent(spec: PersistentSpec): number {
  if (!Number.isFinite(spec.duration)) return spec.duration;
  return Math.max(0, spec.duration - (clock.now() - (spec.shownAt ?? clock.now())));
}

/** Put the error or warning `spec` on screen (already recorded). */
function showPersistent(spec: PersistentSpec): void {
  const { kind, message, opts } = spec;
  cancelRedismiss(opts.id);
  const show = kind === "error" ? sonnerToast.error : sonnerToast.warning;
  const sonnerId = sonnerIdOf(opts.id);
  const actionable = Boolean(opts.action || opts.cancel);
  if (heldOnArrival({ sonnerId, id: opts.id, kind: "failure", actionable })) {
    keepHeld(opts.id, { persistent: spec }, spec.duration);
    return;
  }
  const shown: PersistentSpec = { ...spec, shownAt: clock.now() };
  shownPersistent.set(opts.id, shown);
  // Its close button, a button and a timer all take it off the stack mirror.
  const off = () => {
    if (shownPersistent.get(opts.id) === shown) shownPersistent.delete(opts.id);
    unstack(sonnerId);
  };
  show(countedTitle(message, opts.count), {
    id: sonnerId,
    description: toastDescription(opts.description, opts.details, opts.testId, opts.link),
    ...toastGlyphIcon(opts.glyph),
    duration: spec.duration,
    action: sonnerAction(forgetting(opts.action, off)),
    cancel: sonnerAction(forgetting(opts.cancel, off)),
    testId: opts.testId,
    onDismiss: off,
    onAutoClose: off,
  });
  stack(sonnerId, opts.id, "failure", actionable);
}

/**
 * The shortest lifetime an undo offer gets when it comes back after a dialog
 * (#5914): one that was about to expire as the dialog opened still stays up
 * long enough to read and press, rather than flashing.
 */
export const MIN_RESTORED_OFFER_MS = 2000;

/** An undo offer hidden while a dialog is open (#5914). */
interface HiddenOffer {
  spec: TransientSpec;
  /** The lifetime it had left when it was hidden, in ms. */
  remaining: number;
  /**
   * The dialog that hid it: the offer comes back once that dialog is gone,
   * whichever dialogs close before it.
   */
  by: object;
}

/**
 * Undo offers taken off screen while a dialog is open, by id (#5914). They are
 * still on offer: {@link restoreOffersAfterDialog} shows each again, with its
 * remaining lifetime, once the dialogs above it close.
 */
const hiddenOffers = new Map<string | number, HiddenOffer>();

/**
 * A success/info message an open dialog shows in its own inline status line
 * instead of a toast (#5830).
 */
export interface InlineStatus {
  /** The toast id it stands in for. */
  id: string | number;
  kind: "success" | "info";
  message: string;
  description?: string;
}

/** An open dialog's inline status line: shows a message, or clears on `null`. */
export type InlineStatusSink = (status: InlineStatus | null) => void;

/**
 * The inline status lines of the open dialogs, innermost (last opened) last
 * (#5830). While one is registered, success/info toasts without a button show
 * there instead of in the toast stack beside the dialog.
 */
const inlineSinks: InlineStatusSink[] = [];

/** The message an inline status line shows right now, and its expiry timer. */
let inlineShown: {
  id: string | number;
  sink: InlineStatusSink;
  timer: ReturnType<typeof setTimeout> | undefined;
} | null = null;

/** How long an inline status message shows unless its toast set a duration. */
export const INLINE_STATUS_DURATION = 6000;

/** Clear the inline status message (only `id`'s, when given). */
function clearInline(id?: string | number): void {
  if (!inlineShown || (id !== undefined && inlineShown.id !== id)) return;
  const { sink, timer } = inlineShown;
  if (timer !== undefined) clock.clearTimeout(timer);
  inlineShown = null;
  sink(null);
}

/**
 * Register an open dialog's inline status line (#5830): until the returned
 * function is called, success/info toasts without an action or cancel button
 * show there instead of in the toast stack. The last registered line wins, so
 * a nested dialog takes over from the one under it.
 */
export function registerInlineStatusSink(sink: InlineStatusSink): () => void {
  inlineSinks.push(sink);
  return () => {
    const at = inlineSinks.lastIndexOf(sink);
    if (at >= 0) inlineSinks.splice(at, 1);
    if (inlineShown?.sink === sink) clearInline();
  };
}

/**
 * Whether `spec` offers a button (an undo such as "Closed … · Reopen"). Such a
 * toast is an offer, not a confirmation of something already on screen: it is
 * never moved to a dialog's status line nor held back while the stack is
 * docked (#5904), since the offer is gone once its moment passes.
 */
function offersAction(spec: TransientSpec): boolean {
  return Boolean(spec.opts.action || spec.opts.cancel);
}

/** Whether `id` is an undo offer on screen or hidden behind a dialog (#5914). */
function isOffer(id: string | number): boolean {
  const spec = shownTransient.get(id);
  return hiddenOffers.has(id) || (spec !== undefined && offersAction(spec));
}

/** Show `spec` in the innermost dialog's status line, if it can go there. */
function showInline(spec: TransientSpec): boolean {
  const sink = inlineSinks[inlineSinks.length - 1];
  if (!sink || offersAction(spec)) return false;
  const { id } = spec.opts;
  // Take down whatever shows under this id (a loading toast resolving here).
  dismissById(id);
  clearInline();
  const duration = spec.opts.duration ?? INLINE_STATUS_DURATION;
  const timer = Number.isFinite(duration)
    ? clock.setTimeout(() => clearInline(id), duration)
    : undefined;
  inlineShown = { id, sink, timer };
  sink({ id, kind: spec.kind, message: spec.message, description: spec.opts.description });
  return true;
}

/** The kinds of toast that fold their repeats (#9228); loading toasts do not. */
type StackFoldKind = "success" | "info" | "error" | "warning";

/** Counter for ids given to toasts raised without one. */
let nextTransientId = 0;

/** `opts` with an id, generated when the caller gave none. */
function withId(opts: ToastOptions | undefined): ToastOptions & { id: string | number } {
  return { ...opts, id: opts?.id ?? `th-toast-${++nextTransientId}` };
}

/** Show (or, while deferring, queue) a success/info toast. Returns its id. */
function showTransient(spec: TransientSpec): string | number {
  const { id } = spec.opts;
  cancelRedismiss(id);
  dropHeld(id);
  shownPersistent.delete(id);
  trackTransient(id, true);
  trackModalStale(id, spec.opts.dismissOnModal);
  const hidden = hiddenOffers.get(id);
  if (hidden) {
    hiddenOffers.delete(id);
    // An offer updated while its dialog is up (a tab closed from a confirm
    // dialog joins the reopen toast) stays hidden with it, at full lifetime.
    if (offersAction(spec)) {
      hiddenOffers.set(id, { ...hidden, spec, remaining: lifetimeOf(spec) });
      return id;
    }
  }
  if (showInline(spec)) return id;
  if (deferring && !offersAction(spec)) {
    deferredTransient.delete(id);
    deferredTransient.set(id, spec);
    if (deferredTransient.size > MAX_DEFERRED) {
      const oldest = deferredTransient.keys().next().value;
      if (oldest !== undefined) deferredTransient.delete(oldest);
    }
    // Take down whatever shows under this id (a loading toast resolving into
    // this one, an older copy of it).
    dismissById(id);
    return id;
  }
  const shown: TransientSpec = { ...spec, shownAt: clock.now() };
  shownTransient.set(id, shown);
  const sonnerId = sonnerIdOf(id);
  const forget = () => {
    if (shownTransient.get(id) === shown) shownTransient.delete(id);
    unstack(sonnerId);
  };
  const show = spec.kind === "success" ? sonnerToast.success : sonnerToast.info;
  show(countedTitle(spec.message, spec.opts.count), {
    id: sonnerId,
    // The same description, Details and link as an error or warning (#8954).
    description: toastDescription(
      spec.opts.description,
      spec.opts.details,
      spec.opts.testId,
      spec.opts.link
    ),
    ...toastGlyphIcon(spec.opts.glyph),
    duration: spec.opts.duration,
    // Pressing either button closes the toast without sonner's onDismiss, so
    // forget it here too: otherwise it would count as on screen for good.
    action: sonnerAction(forgetting(spec.opts.action, forget)),
    cancel: sonnerAction(forgetting(spec.opts.cancel, forget)),
    testId: spec.opts.testId,
    onDismiss: forget,
    onAutoClose: forget,
  });
  stack(sonnerId, id, offersAction(spec) ? "offer" : "plain", offersAction(spec));
  return id;
}

/** Stop tracking `id` as a success/info toast (it was dismissed or replaced). */
function forgetTransientSpec(id: string | number | undefined): void {
  if (id === undefined) return;
  clearInline(id);
  deferredTransient.delete(id);
  shownTransient.delete(id);
  hiddenOffers.delete(id);
  dropHeld(id);
}

/**
 * Defer success/info toasts while the toast stack is docked over a tall dialog
 * (#5715), and show them once it is not. Turning it on takes the success/info
 * toasts on screen down and queues them with the new ones; errors, loading
 * toasts and toasts offering a button (an undo, #5904) stay visible throughout. Turning it off shows the queue, oldest
 * first. Called by the toast hub's layout hook.
 */
export function setTransientDeferred(on: boolean): void {
  if (on === deferring) return;
  deferring = on;
  if (on) {
    for (const [id, spec] of Array.from(shownTransient)) {
      if (offersAction(spec)) continue;
      deferredTransient.delete(id);
      deferredTransient.set(id, spec);
      dismissById(id);
    }
    return;
  }
  const queued = Array.from(deferredTransient.values());
  deferredTransient.clear();
  for (const spec of queued) showTransient(spec);
}

/** The lifetime `spec` asks for, in ms (`Infinity` when it persists). */
function lifetimeOf(spec: TransientSpec): number {
  return spec.opts.duration ?? SONNER_DEFAULT_DURATION;
}

/** The lifetime `spec`, on screen, has left now. */
function remainingLifetime(spec: TransientSpec): number {
  const lifetime = lifetimeOf(spec);
  if (!Number.isFinite(lifetime)) return lifetime;
  return lifetime - (clock.now() - (spec.shownAt ?? clock.now()));
}

/**
 * Take the undo offers on screen down while a dialog is open (#5914), keeping
 * them on offer. `dialog` is the dialog that just opened: only its closing
 * brings them back, so a dialog under it that closes first (one still on its
 * way out) never shows them over it. Called by the toast hub when a dialog
 * opens; the plain confirmations go for good (#5830).
 */
export function hideOffersForDialog(dialog: object): void {
  for (const [id, spec] of Array.from(shownTransient)) {
    if (!offersAction(spec)) continue;
    hiddenOffers.set(id, { spec, remaining: remainingLifetime(spec), by: dialog });
    dismissById(id);
  }
}

/**
 * Show again the undo offers hidden by dialogs that are gone now (#5914):
 * those whose dialog `isOpen` no longer reports open. Each gets the lifetime
 * it had left when its dialog opened, at least {@link MIN_RESTORED_OFFER_MS}:
 * time spent in the dialog does not count.
 */
export function restoreOffersAfterDialog(isOpen: (dialog: object) => boolean): void {
  for (const [id, hidden] of Array.from(hiddenOffers)) {
    if (isOpen(hidden.by)) continue;
    hiddenOffers.delete(id);
    const duration = Math.max(MIN_RESTORED_OFFER_MS, hidden.remaining);
    showTransient({ ...hidden.spec, opts: { ...hidden.spec.opts, duration } });
  }
}

/**
 * Dismiss every toast raised with {@link ToastOptions.dismissOnModal}. Called
 * by the toast hub when a dialog opens (#5665).
 */
export function dismissModalStaleToasts(): void {
  const ids = Array.from(modalStaleIds);
  modalStaleIds.clear();
  for (const id of ids) {
    transientIds.delete(id);
    forgetTransientSpec(id);
    dismissById(id);
  }
}

/**
 * The termiHub toast API — a token-styled skin over sonner. Every mutating or
 * async user action that resolves in the background should surface one of these
 * so nothing resolves silently (the "reactive" pillar).
 *
 * - `success` / `info` auto-dismiss. While a dialog is open they show in its
 *   inline status line (#5830) unless they carry a button; while the stack is
 *   docked over a tall dialog, those without a button wait until it closes
 *   (#5715) — an undo offer shows at once (#5904).
 *   Those still showing are dismissed when a dialog opens (#5830), except
 *   undo offers: they are hidden while it is open and come back, with their
 *   remaining lifetime, once it closes (#5914).
 * - `error` and `warning` persist until dismissed.
 * - `loading` resolves in place into success/error via `loading().then(...)`
 *   or the {@link ToastApi.promise} helper — ideal for agent deploy, tunnel
 *   start, and import.
 */
export interface ToastApi {
  /** Transient success confirmation (auto-dismiss). Returns the toast id. */
  success(message: string, opts?: ToastOptions): string | number;
  /** Recoverable error. Persists until dismissed. Returns the toast id. */
  error(message: string, opts?: ToastOptions): string | number;
  /**
   * A failed action, in the one error toast form (#6903): `title` as the
   * title, the human message of `reason` as the description, and a Retry
   * button when `retry` is given. Persists until dismissed. Returns the id.
   */
  failure(failure: ToastFailure): string | number;
  /**
   * Something that wants a look but is not a failed action, such as work a
   * restart could not bring back (#8359). Draws the warning glyph and persists
   * until dismissed. Returns the toast id.
   */
  warning(message: string, opts?: ToastOptions): string | number;
  /** Neutral informational message (auto-dismiss). Returns the toast id. */
  info(message: string, opts?: ToastOptions): string | number;
  /**
   * Pending/loading toast. Returns its id so a caller can resolve it in place
   * with `toast.success(msg, { id })` / `toast.error(msg, { id })`.
   */
  loading(message: string, opts?: ToastOptions): string | number;
  /**
   * Work running in the background (#9497), the one look for it: a loading
   * toast that always offers Hide, and Stop when `onStop` is given. A loading
   * toast has no close button, so without Hide it would sit over the terminal
   * until the work ends. Hide takes it off screen while the work goes on: a
   * later update under the same id does not bring it back, and the outcome
   * still toasts. Call it again with the same id to update the description.
   * Returns the toast id.
   */
  progress(spec: ToastProgress): string | number;
  /**
   * Drive a full loading → success/error lifecycle from a promise. The single
   * toast updates in place as the promise settles. Returns the promise so the
   * caller can still await it.
   */
  promise<T>(promise: Promise<T>, messages: ToastPromiseMessages<T>): Promise<T>;
  /**
   * Dismiss a specific toast (or all toasts when no id is given). A dismiss by
   * id always lands, even when issued before the toast finished mounting
   * (#4812).
   */
  dismiss(id?: string | number): void;
  /**
   * Dismiss every success/info toast still showing, leaving errors, loading
   * toasts and undo offers (a toast with a button, #5914; the toast hub hides
   * those while a dialog is open). Called whenever a dialog opens (#5618,
   * #5830), so a stale "Connected" or "Saved" confirmation never sits beside a
   * new decision.
   */
  dismissTransient(): void;
  /**
   * Whether the success/info toast `id` is still on screen, queued to show
   * while the stack is docked (#5715), an undo offer hidden while a dialog
   * is open (#5914), or held back so a failure stays in view (#8553). False once it auto-closed or was dismissed (by its close
   * button, by id, or — not being an offer — by a dialog opening).
   */
  isActive(id: string | number): boolean;
}

/**
 * Write a failure's full text to the log viewer. Logging is best effort: a
 * failure toast must show even when the logger is unavailable, for example a
 * test that mocks `@/utils/frontendLog` without `frontendError` (#10070).
 */
function logFailureText(text: string): void {
  try {
    frontendError("toast", text);
  } catch {
    // The toast is what the user needs; a missing log line is not.
  }
}

/**
 * The shared toast hub. Import as `import { toast } from "@/components/ui"`.
 */
export const toast: ToastApi = {
  success(message, opts) {
    return raiseTransient("success", message, opts);
  },

  error(message, given) {
    return raisePersistent("error", message, given);
  },

  warning(message, given) {
    return raisePersistent("warning", message, given);
  },

  failure({
    title,
    reason,
    next,
    details,
    retry,
    action,
    cancel,
    link,
    retryTestId,
    id,
    testId,
    quiet,
  }) {
    const { description, full, details: raw } = failureReason(reason);
    if (full !== undefined) logFailureText(`${title}: ${full}`);
    // A JavaScript runtime error reads as a plain sentence; its raw text goes
    // behind Details and to the log (#10070).
    if (raw !== undefined) logFailureText(`${title}: ${raw}`);
    const shownDetails = raw === undefined ? details : [...(details ?? []), raw];
    const recovery: ToastAction | undefined = retry
      ? { label: "Retry", onClick: retry, testId: retryTestId }
      : action;
    return toast.error(title, {
      description:
        [description && next ? endSentence(description) : description, next]
          .filter(Boolean)
          .join(" ") || undefined,
      details: shownDetails,
      action: recovery,
      cancel,
      link,
      id,
      testId,
      quiet,
    });
  },

  info(message, opts) {
    return raiseTransient("info", message, opts);
  },

  loading(message, opts) {
    unhideProgress(opts?.id);
    if (opts?.id !== undefined) foldedIds.delete(opts.id);
    cancelRedismiss(opts?.id);
    forgetTransientSpec(opts?.id);
    if (opts?.id !== undefined) shownPersistent.delete(opts.id);
    const given = sonnerIdOf(opts?.id);
    // Filled in once sonner gave the toast its id (when the caller gave none).
    let sonnerId = given;
    const off = () => {
      if (sonnerId !== undefined) unstack(sonnerId);
    };
    const shown = sonnerToast.loading(message, {
      id: given,
      description: toastDescription(opts?.description, undefined, undefined, opts?.link),
      duration: opts?.duration ?? PERSIST_DURATION,
      action: sonnerAction(forgetting(opts?.action, off)),
      cancel: sonnerAction(forgetting(opts?.cancel, off)),
      testId: opts?.testId,
      onDismiss: off,
      onAutoClose: off,
    });
    // Callers keep using their own id; sonner's own only when they gave none.
    const id = opts?.id ?? adoptSonnerId(shown);
    sonnerId = given ?? shown;
    trackTransient(id, false);
    trackModalStale(id, opts?.dismissOnModal);
    stack(sonnerId, id, "loading");
    return id;
  },

  progress({ id, title, description, onStop, stopLabel, stopTestId, hideTestId, link, testId }) {
    if (hiddenProgress.has(id)) return id;
    return toast.loading(title, {
      id,
      description,
      link,
      testId,
      action: onStop
        ? {
            label: stopLabel ?? t("toast.progress.stop"),
            onClick: () => {
              toast.dismiss(id);
              onStop();
            },
            testId: stopTestId ?? "toast-progress-stop",
          }
        : undefined,
      // toast-decline: hide — takes the toast away; the work goes on
      cancel: {
        label: t("toast.progress.hide"),
        onClick: () => {
          toast.dismiss(id);
          hiddenProgress.add(id);
        },
        testId: hideTestId ?? "toast-progress-hide",
      },
    });
  },

  promise<T>(promise: Promise<T>, messages: ToastPromiseMessages<T>): Promise<T> {
    const id = adoptSonnerId(sonnerToast.loading(messages.loading));
    stack(id, id, "loading");
    promise.then(
      (value) => {
        const msg =
          typeof messages.success === "function" ? messages.success(value) : messages.success;
        raiseTransient("success", msg, { id });
      },
      (error: unknown) => {
        const msg = typeof messages.error === "function" ? messages.error(error) : messages.error;
        recordToast({ id, kind: "error", message: msg });
        const sonnerId = sonnerIdOf(id);
        const off = () => unstack(sonnerId);
        sonnerToast.error(msg, {
          id: sonnerId,
          duration: PERSIST_DURATION,
          onDismiss: off,
          onAutoClose: off,
        });
        stack(sonnerId, id, "failure");
      }
    );
    return promise;
  },

  dismiss(given) {
    const id = given === undefined ? undefined : foldedId(given);
    if (id === undefined) {
      transientIds.clear();
      modalStaleIds.clear();
      deferredTransient.clear();
      shownTransient.clear();
      shownPersistent.clear();
      hiddenOffers.clear();
      for (const held of heldBack.values()) {
        if (held.timer !== undefined) clock.clearTimeout(held.timer);
      }
      heldBack.clear();
      foldedIds.clear();
      hiddenProgress.clear();
      stackClear();
      clearInline();
      sonnerToast.dismiss();
      return;
    }
    unhideProgress(id);
    transientIds.delete(id);
    modalStaleIds.delete(id);
    forgetTransientSpec(id);
    dismissById(id);
  },

  dismissTransient() {
    const ids = Array.from(transientIds).filter((id) => !isOffer(id));
    for (const id of ids) transientIds.delete(id);
    deferredTransient.clear();
    for (const [id, held] of Array.from(heldBack)) if (held.transient) dropHeld(id);
    clearInline();
    for (const id of ids) dismissById(id);
  },

  isActive(given) {
    const id = foldedId(given);
    return (
      shownTransient.has(id) ||
      deferredTransient.has(id) ||
      hiddenOffers.has(id) ||
      heldBack.has(id) ||
      inlineShown?.id === id
    );
  },
};
