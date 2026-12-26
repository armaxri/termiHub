import type { AppUpdateError } from "@/types/generated/AppUpdateError";
import type { AppUpdateErrorKind } from "@/types/generated/AppUpdateErrorKind";
import { errorMessage } from "@/utils/errorMessage";

const KINDS: readonly AppUpdateErrorKind[] = [
  "unavailable",
  "network",
  "timeout",
  "manifest",
  "signature",
  "versionMismatch",
  "install",
  "restart",
];

/**
 * Read a rejected `download_app_update` / `install_app_update_and_restart` call
 * as an {@link AppUpdateError} (#6898). The backend rejects with `{ kind,
 * message }`; anything else (a frontend-side throw, an older backend's plain
 * string) gets `fallback` as its kind and its text as the message.
 */
export function toAppUpdateError(err: unknown, fallback: AppUpdateErrorKind): AppUpdateError {
  if (typeof err === "object" && err !== null && "kind" in err) {
    const kind = (err as { kind: unknown }).kind;
    if (typeof kind === "string" && (KINDS as readonly string[]).includes(kind)) {
      return { kind: kind as AppUpdateErrorKind, message: errorMessage(err) };
    }
  }
  return { kind: fallback, message: errorMessage(err) };
}

/** What the user is told about an in-app update failure. */
export interface AppUpdateErrorCopy {
  /**
   * Short toast title. A failure reads "Couldn't <verb> <thing>"
   * (`docs/copy-style.md`, "Error toasts", #6972); only `restart` differs,
   * because the update did install and the title is the step that finishes it.
   * A refused signature says "verify", not "install", so the one security
   * failure stays distinct from an ordinary failed install.
   */
  title: string;
  /** One plain sentence: what happened. */
  summary: string;
  /** One plain sentence: what to do next. */
  nextStep: string;
  /**
   * Whether a "Retry" is offered. Only a dropped or stalled download is retried
   * in place; a rejected signature never is (the file was refused, not lost).
   */
  retryable: boolean;
  /**
   * Whether the failure toast carries "Open downloads page" (#9111): every
   * failure the next step sends to the downloads page. Never with `retryable`.
   */
  downloadsPage: boolean;
}

/** The copy for each kind of in-app update failure (#6898). */
export function describeAppUpdateError(kind: AppUpdateErrorKind): AppUpdateErrorCopy {
  switch (kind) {
    case "signature":
      return {
        title: "Couldn't verify the update",
        summary:
          "The downloaded update failed its signature check and was discarded. Nothing was installed.",
        nextStep: "Use “Open downloads page”, and report this if it happens again.",
        retryable: false,
        downloadsPage: true,
      };
    case "network":
      return {
        title: "Couldn't download the update",
        summary: "The download stopped before it finished. Nothing was installed.",
        nextStep: "Check your connection, then use “Retry download”.",
        retryable: true,
        downloadsPage: false,
      };
    case "timeout":
      return {
        title: "Couldn't download the update",
        summary:
          "The update server stopped responding, so the download was stopped. Nothing was installed.",
        nextStep: "Check your connection, then use “Retry download”.",
        retryable: true,
        downloadsPage: false,
      };
    case "manifest":
      return {
        title: "Couldn't read the update information",
        summary:
          "The update information for this release could not be read. Nothing was installed.",
        nextStep: "Try again later, or use “Open downloads page”.",
        retryable: false,
        downloadsPage: true,
      };
    case "versionMismatch":
      return {
        title: "Couldn't install the update",
        summary:
          "The update server offered a different version than the one shown here, so it was refused. Nothing was installed.",
        nextStep: "Check for updates again, or use “Open downloads page”.",
        retryable: false,
        downloadsPage: true,
      };
    case "unavailable":
      return {
        title: "Couldn't update termiHub in place",
        summary: "This install cannot update itself in place.",
        nextStep: "Use “Open downloads page”.",
        retryable: false,
        downloadsPage: true,
      };
    case "install":
      return {
        title: "Couldn't install the update",
        summary: "The verified update could not be installed.",
        nextStep: "Download it again, or use “Open downloads page”.",
        retryable: false,
        downloadsPage: true,
      };
    case "restart":
      return {
        title: "Restart termiHub to finish",
        summary: "The update was installed, but termiHub could not restart itself.",
        nextStep: "Quit and start termiHub again.",
        retryable: false,
        downloadsPage: false,
      };
  }
}

/** The copy for a failed update check (Settings ▸ Updates, #6898). */
export const CHECK_FAILED_COPY = {
  summary: "Couldn't check for updates.",
  nextStep: "Check your connection and try again.",
} as const;
