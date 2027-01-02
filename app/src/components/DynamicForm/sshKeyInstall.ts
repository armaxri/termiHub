/**
 * What "Install on server…" (#7076) needs from the connection form around
 * the Key path field: the server to install on and a way to switch the
 * connection to key auth afterwards.
 */
import { createContext, useContext } from "react";
import type { SshKeyInstallOutcome } from "@/types/generated/SshKeyInstallOutcome";
import { t } from "@/i18n/catalog";
import { authFailureSecretCanHelp, isAuthFailure } from "@/utils/backendErrorCode";
import {
  classifyTestFailure,
  type TestFailure,
} from "@/components/ConnectionEditor/testResultCopy";

/** The connection the key is installed for. */
export interface SshKeyInstallTarget {
  /** The form's current settings (host, port, username, jump hosts, proxy). */
  settings: Record<string, unknown>;
  /** The connection's name, for an unknown-host prompt. */
  connectionName?: string;
  /**
   * Switches the connection to SSH key auth. `undefined` when it already
   * signs in with a key.
   */
  switchToKeyAuth?: () => void;
}

/** Provided by the SSH connection form; `null` where no install is offered. */
export const SshKeyInstallContext = createContext<SshKeyInstallTarget | null>(null);

/** The install target, or `null` outside an SSH connection form. */
export function useSshKeyInstallTarget(): SshKeyInstallTarget | null {
  return useContext(SshKeyInstallContext);
}

function text(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  if (typeof value === "number") return String(value);
  return typeof value === "string" ? value.trim() : "";
}

/** `user@host` (with `:port` when not 22) for the target. Empty parts stay empty. */
export function installTargetLabel(settings: Record<string, unknown>): string {
  const user = text(settings, "username");
  const host = text(settings, "host");
  const port = text(settings, "port");
  const base = user ? `${user}@${host}` : host;
  return port && port !== "22" ? `${base}:${port}` : base;
}

/** The number of jump hosts the connect goes through. */
export function jumpHostCount(settings: Record<string, unknown>): number {
  const hops = settings.proxyJump ?? settings.jumpHosts;
  return Array.isArray(hops) ? hops.length : 0;
}

/** Why the install cannot start yet, or `null` when it can. */
export function installBlocker(settings: Record<string, unknown>): string | null {
  if (text(settings, "host") === "") return "Fill in Host first.";
  if (text(settings, "username") === "") return "Fill in Username first.";
  return null;
}

/** The form's password value, used only to prefill the install prompt. */
export function formPassword(settings: Record<string, unknown>): string {
  const value = settings.password;
  return typeof value === "string" ? value : "";
}

/** A finished install: what the server said, shown in place. */
export interface InstallResult {
  kind: "success" | "info" | "error";
  message: string;
  detail?: string;
  /** Offer Copy public key instead (the server cannot run the install). */
  offerCopy?: boolean;
}

/** The result line for an install outcome on `where` (`user@host`). */
export function installResultFor(outcome: SshKeyInstallOutcome, where: string): InstallResult {
  switch (outcome.kind) {
    case "installed":
      return { kind: "success", message: `Installed for ${where}.` };
    case "alreadyInstalled":
      return {
        kind: "info",
        message: `The key is already installed for ${where}. Nothing was changed.`,
      };
    case "noPosixShell":
      return {
        kind: "error",
        message: "This server has no POSIX shell (for example Windows OpenSSH).",
        detail:
          "Copy the public key and add it to the user's authorized_keys file on the server by hand.",
        offerCopy: true,
      };
    case "failed":
      return { kind: "error", message: "The key was not installed.", detail: outcome.reason };
  }
}

/**
 * Why an install's connect failed (#10127), told apart the way the connect
 * screen tells them apart:
 * - `password`: a sign-in a new password can fix. The field asks again, in
 *   the shared "rejected the sign-in" wording.
 * - `result`: the server does not take password sign-in at all, so no
 *   password can help. The install ends on Copy public key.
 * - `connect`: any other failure (unreachable, refused, timed out, a host key
 *   not accepted), headed and hinted like the editor's Test result, with the
 *   backend's words for Details.
 */
export type InstallFailure =
  | { kind: "password"; message: string }
  | { kind: "result"; result: InstallResult }
  | { kind: "connect"; failure: TestFailure };

/** Classify a rejected install connect for `settings` (#10127). */
export function installFailureFor(
  error: unknown,
  settings: Record<string, unknown>
): InstallFailure {
  if (authFailureSecretCanHelp(error)) {
    // The install signs in with a password, whatever the connection uses.
    return { kind: "password", message: t("connection.hint.auth.sshPassword") };
  }
  if (isAuthFailure(error)) {
    return {
      kind: "result",
      result: {
        kind: "error",
        message: `${t("connection.heading.auth.methodPassword")}, so termiHub can't install the key for you.`,
        detail:
          "Copy the public key and add it to ~/.ssh/authorized_keys another way (for example from a console or your cloud provider).",
        offerCopy: true,
      },
    };
  }
  return { kind: "connect", failure: classifyTestFailure(error, "ssh", settings) };
}
