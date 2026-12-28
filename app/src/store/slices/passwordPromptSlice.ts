import { StateCreator } from "zustand";

import type { AppState } from "../appStore";

/**
 * Password-prompt domain slice (extracted under #2077 via #2300): the
 * promise-based interactive SSH/host password prompt — a FIFO queue of pending
 * requests (#4312) whose head is shown, the head's host/username mirrored for
 * the UI, together with the {@link PasswordPromptSlice.requestPassword}
 * /{@link PasswordPromptSlice.submitPassword}/{@link PasswordPromptSlice.dismissPasswordPrompt}
 * actions that drive it. `requestPassword` returns a promise that settles when
 * the user submits (with a {@link PasswordPromptAnswer}: the password and that
 * prompt's own "Save password" choice, #4474) or dismisses (with `null`) the
 * prompt, or rejects when the caller aborts it. Concurrent requests queue instead of
 * replacing each other, so no request's promise is ever orphaned.
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice — every action still receives the shared `set`/`get` typed
 * against the full {@link AppState}, so the public store shape and behavior are
 * unchanged. Mirrors the SSH tunnel slice (#2077) and the embedded-server /
 * macros / plugins / session-history / zoom / command-palette / http-monitors /
 * dialogs / remote-desktop-resolutions slices
 * (#2113/#2114/#2115/#2299/#2300).
 */

/**
 * Which kind of secret the prompt is asking for. An SSH **key passphrase**
 * unlocks a private key file; it is not the remote account's login password, so
 * the prompt must be labeled accordingly. `"password"` covers the
 * ordinary account/host password.
 */
export type PasswordPromptKind = "password" | "key_passphrase";

/**
 * A button under the prompt's notice that goes to the fix (#9754), e.g. "Edit
 * connection" for a shared credential that no longer exists. Choosing it
 * closes the prompt (the connect is canceled) and then runs `onSelect`.
 */
export interface PromptNoticeAction {
  label: string;
  onSelect: () => void;
  /** Suffix of the button's test id: `password-prompt-notice-action-<testId>`. */
  testId?: string;
}

/** Per-request options for {@link PasswordPromptSlice.requestPassword}. */
export interface PasswordPromptOptions {
  /**
   * Whether the prompt may offer its "Save password" control. Defaults to
   * `true`. A caller that never persists the entered secret — e.g. Test
   * Connection (#3316) — passes `false` so the prompt shows no no-op Save box,
   * and a submit from such a prompt never reports `shouldSave`.
   */
  allowSave?: boolean;
  /**
   * The initial state of the "Save" box when it is offered. Defaults to
   * `true`. A saved connection's connect passes its "Save credentials" flag
   * (#6963), so the box says what the connection does.
   */
  saveDefault?: boolean;
  /**
   * Name of the connection (or agent) the prompt is for, shown in the prompt's
   * title so that, with several prompts queued (#4312), the user can tell which
   * one they are answering. Empty / omitted falls back to the generic title.
   */
  label?: string;
  /**
   * Display name of the connection type the secret is for (e.g. `"Telnet"`,
   * `"SSH"`), so the prompt titles itself after the real transport (#5617):
   * a telnet password must never be presented as an SSH one. Omitted keeps
   * the SSH title, which every caller without a connection type is (agent
   * hosts, jump hosts, spawned SSH sessions).
   */
  transport?: string;
  /**
   * The secret's own name (e.g. `"Proxy password"`, `"Jump host password"`)
   * for a prompt that asks for a secret other than the connection's login
   * password — a schema field secret (#5656). When set it titles the prompt
   * verbatim instead of `"<transport> password"`, so a proxy password is never
   * presented as the SSH one. Ignored for a key passphrase prompt.
   */
  secretLabel?: string;
  /**
   * Path of the private key a `key_passphrase` prompt unlocks, named in the
   * prompt so a user with several keys knows which passphrase is wanted
   * (#5617). Ignored for a password prompt.
   */
  keyPath?: string;
  /**
   * The connection's saved secret was just rejected by the server (#5156). The
   * saved secret is kept, never deleted; the prompt's Save control becomes
   * "Replace saved password", and a submit's `shouldSave` then means "replace
   * the saved secret once this connect succeeds".
   */
  savedRejected?: boolean;
  /**
   * The technical reason behind the notice (#7183), e.g. a keyring's
   * "PlatformFailure, OSStatus -25293". The prompt keeps it behind a collapsed
   * "Details" disclosure under the notice, never in the notice's sentence.
   * Omitted or `""` shows no disclosure.
   */
  noticeDetails?: string;
  /**
   * A button under the notice that goes to the fix (#9754). Shown only with a
   * notice.
   */
  noticeAction?: PromptNoticeAction;
  /**
   * Aborts the request when the owning connect is canceled or its tab closes
   * (#4312). A queued or on-screen request is removed and its promise rejects
   * with an `AbortError` (see {@link isPasswordPromptAbort}); a request that
   * has already settled is unaffected.
   */
  signal?: AbortSignal;
}

/**
 * The answer to one password prompt (#4474): the entered secret and that
 * prompt's own "Save password" choice. Each request carries its own choice, so
 * a caller may await anything else before acting on it without ever seeing
 * another queued prompt's choice. `shouldSave` is always `false` for a prompt
 * that offered no Save control (#3316).
 */
export interface PasswordPromptAnswer {
  password: string;
  shouldSave: boolean;
}

/** The store's promise-based prompt (`useAppStore().requestPassword`). */
export type RequestPassword = (
  host: string,
  username: string,
  notice?: string,
  kind?: PasswordPromptKind,
  options?: PasswordPromptOptions
) => Promise<PasswordPromptAnswer | null>;

/** One queued password-prompt request, as the prompt UI sees it (#4312). */
export interface PasswordPromptRequest {
  /** Unique, increasing request id — lets the UI reset its fields per prompt. */
  id: number;
  host: string;
  username: string;
  notice: string;
  /** See {@link PasswordPromptOptions.noticeDetails}; `""` when omitted. */
  noticeDetails: string;
  /** See {@link PasswordPromptOptions.noticeAction}; `null` when omitted. */
  noticeAction: PromptNoticeAction | null;
  kind: PasswordPromptKind;
  allowSave: boolean;
  /** See {@link PasswordPromptOptions.saveDefault}. */
  saveDefault: boolean;
  label: string;
  /** See {@link PasswordPromptOptions.transport}; `""` when omitted. */
  transport: string;
  /** See {@link PasswordPromptOptions.secretLabel}; `""` when omitted. */
  secretLabel: string;
  /** See {@link PasswordPromptOptions.keyPath}; `""` when omitted. */
  keyPath: string;
  /** See {@link PasswordPromptOptions.savedRejected}. */
  savedRejected: boolean;
}

/** A queued request together with the private handles that settle it. */
export interface PendingPasswordPrompt extends PasswordPromptRequest {
  resolve: (answer: PasswordPromptAnswer | null) => void;
  reject: (reason: unknown) => void;
  /** Removes the abort listener, if any. */
  detach: () => void;
}

const ABORT_MESSAGE = "Password prompt aborted";

/** Whether `err` is the rejection of an aborted password-prompt request. */
export function isPasswordPromptAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

export interface PasswordPromptSlice {
  /**
   * Pending prompt requests, FIFO (#4312). The head is the prompt on screen;
   * the rest wait their turn. A second request never replaces the first, so
   * every `requestPassword` promise settles exactly once.
   */
  passwordPromptQueue: PendingPasswordPrompt[];
  /** Whether a prompt is on screen (the queue is non-empty). */
  passwordPromptOpen: boolean;
  /** Host of the prompt on screen (the queue head). */
  passwordPromptHost: string;
  /** Username of the prompt on screen (the queue head). */
  passwordPromptUsername: string;
  /**
   * Optional context line explaining *why* the prompt appeared — e.g. a stored
   * credential that the server just rejected. Rendered as a subtitle in
   * the prompt so a re-prompt is never unexplained. Empty string when the prompt
   * opened for an ordinary first-time credential entry.
   */
  passwordPromptNotice: string;
  /** Technical details behind the notice of the prompt on screen, or `""` (#7183). */
  passwordPromptNoticeDetails: string;
  /** The fix button under the notice of the prompt on screen, or `null` (#9754). */
  passwordPromptNoticeAction: PromptNoticeAction | null;
  /**
   * Which secret is being requested, so the prompt can label itself correctly:
   * a key passphrase is not the account password. Defaults to
   * `"password"`.
   */
  passwordPromptKind: PasswordPromptKind;
  /**
   * Whether the open prompt may offer its "Save password" control (#3316).
   * `false` when the requesting flow never persists the secret. Defaults to
   * `true`.
   */
  passwordPromptAllowSave: boolean;
  /** The head request's initial Save box state (#6963). */
  passwordPromptSaveDefault: boolean;
  /** Connection name of the prompt on screen, or `""` (#4312). */
  passwordPromptLabel: string;
  /** Connection-type display name of the prompt on screen, or `""` (#5617). */
  passwordPromptTransport: string;
  /** Secret name of the prompt on screen, or `""` (#5656). */
  passwordPromptSecretLabel: string;
  /** Key file of the passphrase prompt on screen, or `""` (#5617). */
  passwordPromptKeyPath: string;
  /** Whether the prompt on screen follows a rejected saved secret (#5156). */
  passwordPromptSavedRejected: boolean;
  requestPassword: RequestPassword;
  /**
   * Answers the prompt on screen and shows the next queued one, if any. An
   * empty password is ignored and the prompt stays open (#9018).
   */
  submitPassword: (password: string, shouldSave?: boolean) => void;
  /** Cancels the prompt on screen only (resolving it with `null`). */
  dismissPasswordPrompt: () => void;
}

/** The on-screen fields mirrored from the queue head (closed when empty). */
function headFields(queue: PendingPasswordPrompt[]) {
  const head = queue[0];
  return {
    passwordPromptQueue: queue,
    passwordPromptOpen: head !== undefined,
    passwordPromptHost: head?.host ?? "",
    passwordPromptUsername: head?.username ?? "",
    passwordPromptNotice: head?.notice ?? "",
    passwordPromptNoticeDetails: head?.noticeDetails ?? "",
    passwordPromptNoticeAction: head?.noticeAction ?? null,
    passwordPromptKind: head?.kind ?? ("password" as PasswordPromptKind),
    passwordPromptAllowSave: head?.allowSave ?? true,
    passwordPromptSaveDefault: head?.saveDefault ?? true,
    passwordPromptLabel: head?.label ?? "",
    passwordPromptTransport: head?.transport ?? "",
    passwordPromptSecretLabel: head?.secretLabel ?? "",
    passwordPromptKeyPath: head?.keyPath ?? "",
    passwordPromptSavedRejected: head?.savedRejected ?? false,
  };
}

let nextPromptId = 1;

export const createPasswordPromptSlice: StateCreator<AppState, [], [], PasswordPromptSlice> = (
  set,
  get
) => {
  /** Remove the head request and show the next one; returns the removed head. */
  const shiftHead = (): PendingPasswordPrompt | undefined => {
    const [head, ...rest] = get().passwordPromptQueue;
    if (!head) return undefined;
    head.detach();
    set(headFields(rest));
    return head;
  };

  return {
    ...headFields([]),

    requestPassword: (host, username, notice = "", kind = "password", options = {}) => {
      return new Promise<PasswordPromptAnswer | null>((resolve, reject) => {
        const { signal } = options;
        if (signal?.aborted) {
          reject(new DOMException(ABORT_MESSAGE, "AbortError"));
          return;
        }
        const id = nextPromptId++;
        const onAbort = () => {
          const queue = get().passwordPromptQueue;
          // Already answered or dismissed: the request has settled, nothing to do.
          if (!queue.some((r) => r.id === id)) return;
          set(headFields(queue.filter((r) => r.id !== id)));
          reject(new DOMException(ABORT_MESSAGE, "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        const request: PendingPasswordPrompt = {
          id,
          host,
          username,
          notice,
          noticeDetails: options.noticeDetails ?? "",
          noticeAction: options.noticeAction ?? null,
          kind,
          allowSave: options.allowSave ?? true,
          saveDefault: options.saveDefault ?? true,
          label: options.label ?? "",
          transport: options.transport ?? "",
          secretLabel: options.secretLabel ?? "",
          keyPath: options.keyPath ?? "",
          savedRejected: options.savedRejected ?? false,
          resolve,
          reject,
          detach: () => signal?.removeEventListener("abort", onAbort),
        };
        const queue = [...get().passwordPromptQueue, request];
        set(queue.length === 1 ? headFields(queue) : { passwordPromptQueue: queue });
      });
    },

    submitPassword: (password, shouldSave = false) => {
      // An empty answer is never a submit (#9018): the prompt stays open, so a
      // terminal never sends an empty password (spending a server auth
      // attempt) and an agent never reads it as a silent cancel. Cancel/Esc
      // is the only way to decline.
      if (password === "") return;
      const head = shiftHead();
      // A prompt that offered no Save control can never report a save (#3316).
      head?.resolve({ password, shouldSave: head.allowSave && shouldSave });
    },

    dismissPasswordPrompt: () => {
      shiftHead()?.resolve(null);
    },
  };
};
