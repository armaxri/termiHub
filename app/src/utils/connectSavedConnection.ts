/**
 * The saved-connection connect flow, shared by every surface that opens a
 * saved connection: the sidebar and command palette (through
 * {@link import("@/hooks/useConnectSavedConnection").useConnectSavedConnection})
 * and scheduled runs (#3527), which connect a target **unattended**.
 *
 * Attended (the default) it behaves exactly as the sidebar always has:
 *
 * - Skips credential handling for connections without `authMethod`/`host`
 *   (e.g. local shells) and for non-password/unencrypted-key auth.
 * - For key auth, prompts based on the key's *actual* encryption rather than
 *   the `savePassword` flag (#885).
 * - Treats a non-empty inline password as the credential itself (#963).
 * - Unlocks the credential store before resolving a stored secret (#1144).
 * - Validates a stored credential with a pre-connect (#885/#963). The window
 *   before the tab (unlock, resolve, pre-connect) shows a "Connecting…" toast
 *   with the live connect stage and an **Abort** action (#5180): Abort cancels
 *   the backend connect, ignores any late result (closing a late session) and
 *   saves nothing. A pre-connect that fails for a non-auth reason hands its
 *   error to the tab, which shows it instead of connecting a second time.
 *   A rejected
 *   one is never deleted (#5156): it is kept, and the re-prompt offers to
 *   replace it. A typed secret the user chose to save is persisted only once
 *   the tab's session is established, so a typo is never saved.
 * - Refuses a connection whose plugin is missing, disabled or untrusted with a
 *   clear message (#3344), before any tab opens.
 *
 * **Unattended** (`{ unattended: true }`, #3527) the same steps run, but no
 * step may ask the user anything. Every point where the attended flow would
 * prompt fails fast instead and returns a `refused` result with the reason:
 * a missing password or key passphrase, a locked credential store, a stored
 * credential the server rejects (kept — only a user decides it is stale), a
 * non-terminal connection. The connect itself always runs first
 * (`createTerminal` with the backend's never-prompt flag), so an untrusted
 * host key or a keyboard-interactive round comes back as its typed code and is
 * refused too; only then is the tab opened, on the live session.
 *
 * An **agent-hosted** target (#3877) is connected unattended by the agent
 * itself, so it needs an agent that supports it (`unattendedConnect`,
 * protocol 0.23.0): on an older agent, or one that is not connected, it is
 * refused with that reason. The agent resolves the target's key on its own
 * host and refuses a missing passphrase typed, like the prompts above.
 *
 * This module contains no UI of its own: callers render the shared
 * `PasswordPrompt` / `UnlockDialog` that the attended flow drives through the
 * store.
 */
import { sendInputDetached } from "@/services/detachedSessionInput";
import {
  confirmSavedConnection,
  confirmedWithoutWaiting,
  isSavedConnectionConfirmed,
  whatRunsByItself,
} from "@/services/savedConnectionTrust";
import { saveAfterStorageChoice } from "@/utils/credentialStorageChoice";
import { toast } from "@/components/ui";
import { toastConnectCanceled as showConnectCanceledToast } from "@/utils/connectCanceledToast";
import { t, tf } from "@/i18n/catalog";
import {
  cancelConnecting,
  createTerminal,
  isSshKeyEncrypted,
  storeCredential,
} from "@/services/api";
import { currentAgentsView } from "@/store/agentsBridge";
import { useAppStore, type AddTabOptions } from "@/store/appStore";
import { revealSidebarViewBesideTab } from "@/services/sidebarFocus";
import type { SavedConnection } from "@/types/connection";
import type { ConnectionConfig } from "@/types/terminal";
import { savedSecretRejectedNotice } from "@/utils/authRejectionNotice";
import {
  authFailureSecretCanHelp,
  backendErrorMessage,
  isAuthFailure,
  isSecondFactorFailure,
  parseBackendError,
} from "@/utils/backendErrorCode";
import { readConfigBoolean, readConfigString } from "@/utils/connectionConfigFields";
import { storedSecretAuthMethod } from "@/utils/storedConnectSecret";
import { connectionTabContentType } from "@/utils/connectionTabContentType";
import {
  credentialStoreNeedsUnlock,
  ensureCredentialStoreUnlockedForConnect,
} from "@/utils/ensureCredentialStoreUnlocked";
import { frontendLog } from "@/utils/frontendLog";
import { connectFailureTitle } from "@/utils/failureTitles";
import {
  credentialReadDetails,
  credentialReadNotice,
  credentialReadRefusal,
} from "@/utils/credentialReadError";
import { toastingSaveFailure } from "@/utils/credentialSaveFailure";
import {
  holdTypedGraphicalSecret,
  resolveGraphicalSettings,
  storedGraphicalPassword,
} from "@/utils/graphicalSecret";
import { pluginConnectionIssue } from "@/utils/pluginConnectionTypes";
import {
  resolveConnectionCredential,
  type CredentialResolution,
} from "@/utils/resolveConnectionCredential";
import { sharedCredentialMissingNotice } from "@/utils/sharedCredentialMissing";
import { neededFieldSecrets, resolveFieldSecrets } from "@/utils/fieldSecrets";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { persistSecretOnceConnected } from "@/utils/persistSecretOnceConnected";
import {
  PRECONNECT_ABORTED,
  runPreconnect,
  stashPreconnectFailure,
  untilAborted,
} from "@/utils/preconnect";
import { connectionTypeDisplayName } from "@/utils/connectionTypeDisplayName";
import type { PasswordPromptKind } from "@/store/slices/passwordPromptSlice";

/** Options for {@link connectSavedConnection}. */
export interface ConnectSavedConnectionOptions {
  /**
   * Connect with nobody at the keyboard (a scheduled run, #3527): never
   * prompt, never show connect toasts; refuse with a reason instead.
   */
  unattended?: boolean;
  /**
   * Skip the saved credential and prompt for it, leaving a locked store
   * locked (#5838): the "Type password instead" action on the "Connect to …
   * canceled" toast, after the unlock dialog was canceled. Same as choosing
   * "Type password instead" in that dialog.
   */
  skipStoredCredential?: boolean;
  /**
   * A command to type once the session is up (#8847): "Open a terminal here"
   * on an SSH folder `cd`s there, since SSH cannot set a start folder at spawn
   * (#1511). A session the pre-connect already opened gets it at once.
   */
  initialCommand?: string;
}

/** How a {@link connectSavedConnection} call ended. */
export type ConnectSavedConnectionResult =
  /** A tab was opened (`sessionId` when it was opened on a live session). */
  | { status: "opened"; tabId: string; sessionId: string | null }
  /** The user dismissed a prompt (attended only). */
  | { status: "canceled" }
  /**
   * Not connected, and nothing was opened: a plugin problem, or — unattended —
   * a step that would have needed the user. `reason` is user-facing.
   */
  | { status: "refused"; reason: string }
  /** Unattended only: the connect itself failed (unreachable, timeout, …). */
  | { status: "failed"; reason: string };

export {
  connectCanceledText,
  connectCanceledLockedText,
  CONNECT_CANCELED_TYPE_PASSWORD_LABEL,
  CONNECT_CANCELED_RETRY_LABEL,
} from "@/utils/connectCanceledToast";
import { connectionStateHeading, connectionVerb } from "@/utils/connectionStateCopy";

/**
 * Acknowledge an attended cancel (#5188) and say what to do next (#5838):
 * the toast names the connection and offers to start it again: "Retry",
 * or after a canceled unlock "Type password instead" (the store stays
 * locked and the connect asks for its password).
 */
function toastConnectCanceled(
  connection: SavedConnection,
  options: ConnectSavedConnectionOptions,
  after: "unlock" | "prompt",
  message?: string
): void {
  showConnectCanceledToast(connection.name, after, {
    retry: () => void connectSavedConnection(connection, options),
    typePasswordInstead: () =>
      void connectSavedConnection(connection, { ...options, skipStoredCredential: true }),
    ...(message ? { message } : {}),
  });
}

/**
 * The resolution of a connect that skips the stored credential: "Connect
 * without saved password" on the unlock dialog (#5188) leaves the store
 * locked, so the flow prompts as if nothing were saved.
 */
function noStoredCredential(authMethod: string): CredentialResolution {
  return {
    password: null,
    usedStoredCredential: false,
    credentialType: authMethod === "key" ? "key_passphrase" : "password",
  };
}

/** The unattended refusal / failure for a failed never-prompt connect. */
function unattendedFailure(err: unknown): ConnectSavedConnectionResult {
  const { code } = parseBackendError(err);
  switch (code) {
    case "host_key_untrusted":
      return { status: "refused", reason: t("schedule.connect.skip.hostKey") };
    // Revoked in known_hosts (#7818): not merely untrusted.
    case "host_key_revoked":
      return { status: "refused", reason: t("schedule.connect.skip.hostKeyRevoked") };
    case "interaction_required":
    case "second_factor_failed":
      return { status: "refused", reason: t("schedule.connect.skip.interactive") };
    case "auth_failed":
      return { status: "refused", reason: t("schedule.connect.skip.credentialRejected") };
    case "agent_outdated":
      return { status: "refused", reason: t("schedule.connect.skip.agentTooOld") };
    case "cancelled":
      return { status: "refused", reason: t("schedule.connect.skip.cancelled") };
    default:
      return {
        status: "failed",
        reason: tf("schedule.connect.skip.failed", { error: backendErrorMessage(err) }),
      };
  }
}

/**
 * Why an agent-hosted target cannot be connected unattended on its agent
 * (#3877), or `null` when the agent is connected and new enough.
 */
function unattendedAgentRefusal(agentId: string | undefined): string | null {
  const agent = currentAgentsView().remoteAgents.find((a) => a.id === agentId);
  if (agent?.connectionState !== "connected" || !agent.capabilities) {
    return t("schedule.connect.skip.agentDisconnected");
  }
  if (agent.capabilities.unattendedConnect !== true) {
    return t("schedule.connect.skip.agentTooOld");
  }
  return null;
}

/** A typed secret waiting for its connect to succeed before it is saved (#5156). */
interface PendingSecret {
  kind: PasswordPromptKind;
  secret: string;
}

/**
 * Persist `pending` for `connection` once `tabId`'s session is established
 * (#5156); a connect that does not succeed leaves the store untouched. A
 * write the store refuses shows an error toast with the reason (#6964).
 */
function persistOnceConnected(
  connection: SavedConnection,
  tabId: string,
  pending: PendingSecret
): void {
  // No storage chosen yet: the prompt only ticked locally, so ask where to keep
  // it now that the connect succeeded (#5867); dismissing saves nothing.
  const persist = toastingSaveFailure(
    { kind: pending.kind, name: connection.name },
    async () => {
      await saveAfterStorageChoice(() =>
        storeCredential(connection.id, pending.kind, pending.secret, connection.sourceFile)
      );
    },
    "connection_list"
  );
  void persistSecretOnceConnected(tabId, persist).then((outcome) => {
    if (outcome === "discarded") {
      frontendLog("connection_list", `Connect of ${connection.id} did not succeed: not saved`);
    }
  });
}

/**
 * Open a terminal tab for a saved connection, resolving credentials from the
 * credential store (and, attended, prompting when needed) exactly as the
 * sidebar does. See the module docs for the unattended mode.
 */
export async function connectSavedConnection(
  connection: SavedConnection,
  options: ConnectSavedConnectionOptions = {}
): Promise<ConnectSavedConnectionResult> {
  const unattended = options.unattended === true;
  const { addTab, requestPassword } = useAppStore.getState();
  // Display name of the connection type, for the password prompt's title (#5617).
  const transport = connectionTypeDisplayName(connection.config.type);

  // A connection whose plugin is missing, disabled or not trusted cannot
  // connect (#3344): say why, with the same wording as the sidebar marker,
  // instead of opening a tab that fails with a raw "unknown type" error.
  const { plugins, pluginsLoaded } = useAppStore.getState();
  const pluginIssue = pluginsLoaded ? pluginConnectionIssue(connection.config.type, plugins) : null;
  if (pluginIssue) {
    if (!unattended)
      toast.failure({
        title: connectFailureTitle(connection.name),
        reason: pluginIssue.message,
      });
    return { status: "refused", reason: pluginIssue.message };
  }

  // What it runs by itself changed elsewhere since it was confirmed here (#6065):
  // nobody watching runs it; the user is shown what would run, or, when nothing
  // runs by itself, opening it is the confirmation.
  if (!confirmedWithoutWaiting(connection) && !(await isSavedConnectionConfirmed(connection))) {
    if (unattended) {
      frontendLog("connection_trust", `${connection.id}: not confirmed here, not connected`);
      return { status: "refused", reason: t("schedule.connect.skip.unconfirmed") };
    }
    if (whatRunsByItself(connection.config).length > 0) {
      const tabId = addTab(connection.name, connection.config.type, connection.config, {
        connectionId: connection.id,
        besideSibling: true,
        heldUntilConfirmed: true,
      });
      return { status: "opened", tabId, sessionId: null };
    }
    await confirmSavedConnection(connection.config);
  }

  // Schema secrets other than `password` (a VNC SSH-tunnel password, an
  // inline jump-host hop's password, a plugin secret) live in the credential
  // store, not in the loaded settings (#4289): take them from the store behind
  // the unlock gate, else prompt — unattended, refuse instead (#4429). Checked
  // synchronously first so a connect that needs none stays synchronous.
  let config = connection.config;
  const schema = useAppStore
    .getState()
    .connectionTypes.find((t) => t.typeId === config.type)?.schema;
  const settings = config.config as Record<string, unknown>;
  if (neededFieldSecrets(schema, settings).length > 0) {
    const fieldSecrets = await resolveFieldSecrets({
      schema,
      settings,
      connectionId: connection.id,
      sourceFile: connection.sourceFile ?? null,
      requestPassword,
      unattended,
      label: connection.name,
    });
    if (fieldSecrets.status === "canceled") {
      // Names the secret that was missing (#4429); one toast for the cancel (#8116).
      toastConnectCanceled(connection, options, "prompt", fieldSecrets.reason);
      return { status: "canceled" };
    }
    if (fieldSecrets.status === "refused") {
      return { status: "refused", reason: fieldSecrets.reason };
    }
    config = { ...config, config: fieldSecrets.settings } as typeof config;
  }
  const cfg = config.config;

  // An agent-hosted target is connected unattended by its agent, which must
  // support it (#3877); an older or disconnected agent is never asked.
  const agentHosted = config.type === "remote-session";
  if (unattended && agentHosted) {
    const refusal = unattendedAgentRefusal(readConfigString(config, "agentId"));
    if (refusal) return { status: "refused", reason: refusal };
  }

  // The credential-aware path below can run several slow steps —
  // unlock, stored-credential resolve, and a blocking pre-connect SSH
  // handshake — before any tab or overlay appears. Surface a lightweight,
  // non-blocking "Connecting…" indicator during that window so a click is
  // never met with a dead pause. Every exit dismisses it: `openTab` clears
  // it when a tab (and its own connection overlay) takes over the feedback,
  // and the prompt/cancel branches clear it explicitly.
  let connectingToastId: string | number | undefined;
  // A typed secret the user chose to save, written only after it connects.
  let pendingSecret: PendingSecret | null = null;
  const dismissConnecting = () => {
    if (connectingToastId !== undefined) {
      toast.dismiss(connectingToastId);
      connectingToastId = undefined;
    }
  };
  // #5180: the toast's Abort ends the pre-tab window at once. Every await in
  // it races this signal, and the backend pre-connect (once started) is told
  // to cancel by its connect id.
  const preconnect = new AbortController();
  let preconnectId: string | null = null;
  const abortPreconnect = () => {
    if (preconnect.signal.aborted) return;
    preconnect.abort();
    if (preconnectId) {
      const id = preconnectId;
      void cancelConnecting(id).catch((err: unknown) =>
        frontendLog("connection_list", `cancel of ${id} failed: ${backendErrorMessage(err)}`)
      );
    }
    dismissConnecting();
    toastConnectCanceled(connection, options, "prompt");
  };

  // Open a tab for this saved connection, always stamping its `connectionId`
  // so the on-connect workflow trigger (#1855) can match the freshly opened
  // session back to the connection it came from. A second session of the same
  // connection opens beside its sibling (#5827).
  const openTab = (
    tabConfig: ConnectionConfig,
    opts: AddTabOptions = {}
  ): ConnectSavedConnectionResult => {
    dismissConnecting();
    const { initialCommand } = options;
    const tabId = addTab(connection.name, connection.config.type, tabConfig, {
      connectionId: connection.id,
      besideSibling: true,
      // The tab types it on its session's first output; a live session from
      // the pre-connect is past that, so it is sent here (#8847).
      ...(initialCommand && !opts.sessionId ? { initialCommand } : {}),
      ...opts,
    });
    if (initialCommand && opts.sessionId) {
      void sendInputDetached(opts.sessionId, `${initialCommand}\n`, "initial command");
    }
    // A terminal-less tab (FTP) has its files in the File browser, so the
    // connect reveals it beside the tab (#9597); focus goes to the tab, whose
    // Browse files is its focused next step.
    if (opts.contentType === "file-browser") revealSidebarViewBesideTab("files");
    // A tab opened on a session that already connected (the saved-credential
    // pre-connect) is registered in the lifecycle region when the terminal binds
    // it (`setTabSessionId` → `mirrorSessionLive`, #5608/#5645).
    return { status: "opened", tabId, sessionId: opts.sessionId ?? null };
  };

  // A terminal-less connection type (Capabilities.terminal === false, e.g.
  // FTP) opens into a browser-only tab instead of a terminal tab — no xterm,
  // no PTY. The tab still owns a session so the sidebar file browser can route
  // to it. Resolved from the registry capabilities (protocol-agnostic, never a
  // per-type hardcode); an unknown type or absent flag stays terminal (#1335).
  const effectiveTypeId =
    config.type === "remote-session"
      ? (readConfigString(connection.config, "sessionType") ?? config.type)
      : config.type;
  // A graphical remote-desktop type (Capabilities.graphical === true, e.g.
  // VNC/RDP) opens into a canvas tab routed through the
  // GraphicalSessionManager. A terminal-less type (terminal === false, e.g.
  // FTP) opens into a browser-only tab. Both are decided from the registry
  // capabilities, never a per-type hardcode (#1680 / #1335).
  const contentType = connectionTabContentType(
    useAppStore.getState().connectionTypes,
    effectiveTypeId
  );
  const isGraphical = contentType === "remote-desktop";
  const isTerminalLess = contentType === "file-browser";

  // A scheduled run types into terminals: nothing else is a target (#3527).
  if (unattended && (isGraphical || isTerminalLess)) {
    return { status: "refused", reason: t("schedule.connect.skip.notTerminal") };
  }

  // Unattended, the connect runs first — never prompting — and the tab opens
  // only on the live session it produced (#3527).
  const connectUnattended = async (
    tabConfig: ConnectionConfig
  ): Promise<ConnectSavedConnectionResult> => {
    try {
      const sessionId = await createTerminal(
        tabConfig,
        undefined,
        false,
        false,
        true,
        connection.id
      );
      return openTab(tabConfig, { terminalOptions: connection.terminalOptions, sessionId });
    } catch (err) {
      frontendLog(
        "connection_list",
        `unattended connect of ${connection.id} failed: ${backendErrorMessage(err)}`
      );
      return unattendedFailure(err);
    }
  };

  // A remote-desktop connection saved with "Save password" (#3818) takes its
  // password from the credential store — or asks once, with the prompt's
  // Save box keeping it once the connect succeeds. Without the option the connect is unchanged: a VNC
  // server may need no password at all. A terminal-less FTP browser signs in
  // with a password only too, so "Save credentials" works the same for it
  // (#10054) — except for an anonymous login, which needs no password.
  const passwordOnlyTab =
    isGraphical || (isTerminalLess && storedSecretAuthMethod(cfg) !== undefined);
  if (passwordOnlyTab && readConfigBoolean(connection.config, "savePassword") === true) {
    const resolved = await resolveGraphicalSettings({
      credentialId: connection.id,
      sourceFile: connection.sourceFile ?? null,
      settings: cfg as Record<string, unknown>,
      requestPassword,
      label: connection.name,
      ...(transport ? { transport } : {}),
    });
    if (resolved.status === "canceled") {
      toastConnectCanceled(connection, options, "prompt");
      return { status: "canceled" };
    }
    const opened = openTab({ ...config, config: resolved.settings } as typeof config, {
      terminalOptions: connection.terminalOptions,
      contentType,
    });
    // A typed password with Save ticked is written only once the tab connects (#5197).
    if (opened.status === "opened") holdTypedGraphicalSecret(opened.tabId, resolved);
    return opened;
  }

  // Without the option, a password a prompt's Save box stored is still used
  // (#6566), never asked for here; with nothing stored the connect goes out
  // without one, and the tab asks if the server rejects it.
  if (isGraphical && !readConfigString(connection.config, "password")) {
    const stored = await storedGraphicalPassword(connection.id, connection.sourceFile ?? null);
    if (stored) {
      return openTab({ ...config, config: { ...cfg, password: stored } } as typeof config, {
        terminalOptions: connection.terminalOptions,
        contentType,
      });
    }
  }

  // Connections with authMethod and password support credential store resolution
  if (cfg.authMethod && cfg.host) {
    const authMethod = readConfigString(connection.config, "authMethod") ?? "";
    // The Save box decides whether a stored secret is read (#6963).
    const savePassword = readConfigBoolean(connection.config, "savePassword") === true;
    // A shared named credential (#3557) replaces the per-connection secret.
    const credentialRef = readConfigString(connection.config, "credentialRef");

    // For key auth, decide whether a passphrase is needed from the key's
    // actual encryption rather than the savePassword flag (#885): a
    // passphrase-protected key must be unlocked even when savePassword is
    // off, and an unencrypted key must never prompt. If the file can't be
    // read, default to "encrypted" so an encrypted key never fails silently.
    let keyEncrypted = false;
    // Unattended, an agent-hosted target's key lives on the agent host: the
    // agent reports a missing passphrase itself, typed (#3877).
    if (authMethod === "key" && !(unattended && agentHosted)) {
      keyEncrypted = await withLoggedFallback(
        isSshKeyEncrypted(readConfigString(connection.config, "keyPath") ?? ""),
        true,
        "connect",
        "inspect the SSH key (assuming it is encrypted)",
        "debug"
      );
    }
    // Password auth always needs a credential; key auth only when encrypted.
    const needsCredential = authMethod === "password" || (authMethod === "key" && keyEncrypted);
    if (!needsCredential) {
      if (unattended) return connectUnattended(config);
      return openTab(config, {
        terminalOptions: connection.terminalOptions,
        contentType,
      });
    }

    // An inline, non-empty password on the config is itself the credential —
    // e.g. an "Open Jump Host Terminal" gateway synthesized from an inline
    // hop, whose password lives on the hop, not in the store (#963). Use it
    // directly: a credential-store lookup here is keyed by this (possibly
    // synthetic) connection id and would miss, forcing a redundant prompt
    // even though the password is already known.
    if (typeof cfg.password === "string" && cfg.password.length > 0) {
      if (unattended) return connectUnattended(config);
      return openTab(config, {
        terminalOptions: connection.terminalOptions,
        contentType,
      });
    }

    // Unattended, a locked store cannot be unlocked: nobody can type the
    // master password (#3527).
    if (unattended && credentialStoreNeedsUnlock({ authMethod, savePassword, credentialRef })) {
      return { status: "refused", reason: t("schedule.connect.skip.storeLocked") };
    }

    // From here on the flow runs the genuinely slow steps (unlock,
    // stored-credential resolve, blocking pre-connect handshake). Show the
    // non-blocking connecting indicator before them, so the pre-tab window is
    // never a silent gap — except while the unlock dialog is up: it is then
    // the feedback surface: closing it (X / Escape) ends the connect, and
    // "Connect without saved password" goes on. A "Connecting… / Abort" toast
    // beside it would sit over a backdrop that blocks its button (#5665). The
    // toast appears once the store is unlocked (or skipped) instead.
    const showConnecting = () => {
      if (unattended || preconnect.signal.aborted) return;
      connectingToastId = toast.loading(connectionStateHeading("connecting"), {
        action: { label: connectionVerb("abort"), onClick: abortPreconnect },
        testId: "connect-preconnect-toast",
      });
    };
    const skipStored = options.skipStoredCredential === true;
    const unlockFirst =
      !skipStored && credentialStoreNeedsUnlock({ authMethod, savePassword, credentialRef });
    if (!unlockFirst) showConnecting();

    // Before attempting credential resolution, check whether the credential store
    // is locked. If it is, we can't read the stored credential and SSH would fall
    // back to interactive password prompts. Prompt for unlock first and wait —
    // on success the code continues and the credential resolves automatically.
    // "Connect without saved password" (#5188) goes on with the store still
    // locked: no stored credential is read and the prompt below offers no Save.
    const unlock = unattended
      ? "unlocked"
      : skipStored
        ? "skipped"
        : await untilAborted(
            ensureCredentialStoreUnlockedForConnect({
              authMethod,
              savePassword,
              credentialRef,
              // The dialog names the connect it holds up (#5684).
              waitingConnection: { name: connection.name, transport },
            }),
            preconnect.signal
          );
    if (unlock === PRECONNECT_ABORTED) return { status: "canceled" };
    if (unlock === "canceled") {
      // Cancel/Escape/× on the unlock dialog: acknowledge it like every other
      // cancel, and offer to go on with a typed password (#5838).
      dismissConnecting();
      toastConnectCanceled(connection, options, "unlock");
      return { status: "canceled" };
    }
    const storeStaysLocked = unlock === "skipped";
    if (unlockFirst) showConnecting();

    // Try to resolve credential from the store first
    const resolved = storeStaysLocked
      ? noStoredCredential(authMethod)
      : await untilAborted(
          resolveConnectionCredential(
            connection.id,
            authMethod,
            savePassword,
            credentialRef,
            connection.sourceFile
          ),
          preconnect.signal
        );
    if (resolved === PRECONNECT_ABORTED) return { status: "canceled" };
    const resolution = resolved;
    // A shared credential is never deleted on rejection (other connections
    // use it) and a prompted secret is never saved per-connection in its
    // place (it would never be read) — #3557.
    const sharedCredential = resolution.namedCredentialId !== undefined;

    // When a stored credential is rejected by the server we keep it
    // (#5156) and fall through to re-prompt. Carry the reason INTO that re-prompt
    // (as prompt context) rather than firing a separate mid-connect error
    // toast (which the flow deliberately avoids as noise), so the user
    // understands why they are being asked again. Empty until a rejection.
    // A store that could not be read says so first (#6964): a denied or
    // unreachable keychain must not look like "no saved password".
    let rejectedCredentialNotice = resolution.readError
      ? credentialReadNotice(resolution.readError, resolution.credentialType)
      : "";
    // Its technical reason goes behind the prompt's "Details" (#7183). A read
    // error means nothing stored was used, so the notice is never replaced.
    const readErrorDetails = resolution.readError
      ? credentialReadDetails(resolution.readError)
      : "";
    // A shared credential that gave no secret says why, and offers the fix
    // (Edit connection, or Settings ▸ Passwords ▸ Shared credentials, #9754).
    const missingShared = resolution.sharedCredentialMissing
      ? sharedCredentialMissingNotice(
          resolution.sharedCredentialMissing,
          resolution.credentialType,
          {
            kind: "connection",
            id: connection.id,
          }
        )
      : undefined;
    if (missingShared) rejectedCredentialNotice = missingShared.notice;
    // The saved per-connection secret was rejected and kept (#5156).
    let savedRejected = false;

    if (resolution.usedStoredCredential && resolution.password) {
      // Pre-connect with stored credential to validate it
      const preConfig = {
        ...config,
        config: { ...cfg, password: resolution.password },
      } as typeof config;
      // Unattended: connect never-prompting with the stored secret. A
      // rejection keeps the credential — only a user decides it is stale.
      if (unattended) return connectUnattended(preConfig);
      // A graphical connection is not a terminal session — `createTerminal`
      // would mint one on the terminal SessionManager. Open the canvas tab
      // directly with the resolved credential in its config; the
      // RemoteDesktopTab drives `remote_desktop_connect` itself (#1680).
      if (isGraphical) {
        return openTab(preConfig, {
          terminalOptions: connection.terminalOptions,
          contentType,
        });
      }
      try {
        const sessionId = await runPreconnect(preConfig, connection.id, preconnect.signal, {
          started: (id) => (preconnectId = id),
          stage: (text) => {
            if (connectingToastId !== undefined) {
              toast.loading(connectionStateHeading("connecting"), {
                id: connectingToastId,
                description: text,
                action: { label: connectionVerb("abort"), onClick: abortPreconnect },
                testId: "connect-preconnect-toast",
              });
            }
          },
        });
        if (sessionId === PRECONNECT_ABORTED) return { status: "canceled" };
        // Stored credential worked — open tab with existing session
        return openTab(preConfig, {
          terminalOptions: connection.terminalOptions,
          sessionId,
          contentType,
        });
      } catch (err) {
        // A refused key or a sign-in method the server does not accept
        // (#8841, #8842): no secret can fix it, so nothing is asked again and
        // the saved secret is neither replaced nor called rejected. The tab
        // opens on this failure, whose screen names the cause and offers
        // Edit connection.
        const secretCanHelp = authFailureSecretCanHelp(err);
        if (isAuthFailure(err) && !secretCanHelp) {
          const opened = openTab(preConfig, {
            terminalOptions: connection.terminalOptions,
            contentType,
          });
          if (opened.status === "opened") stashPreconnectFailure(opened.tabId, err);
          return opened;
        }
        if (isAuthFailure(err) && sharedCredential) {
          // The shared credential was rejected: keep it, and ask for this
          // connect's secret without offering to save it here.
          rejectedCredentialNotice =
            "The shared credential was rejected — enter it for this connect, or rotate it in Settings ▸ Passwords.";
        } else if (isAuthFailure(err)) {
          // Genuine auth rejection (typed, locale-independent signal).
          // The saved secret is KEPT (#5156): a rejection can be
          // transient (account lock, PAM hiccup, wrong 2FA path), so only the
          // user replaces it — the re-prompt offers "Replace saved …", and a
          // replacement is persisted only once it connects. Worded per
          // credential kind; surfaced as prompt context.
          savedRejected = true;
          rejectedCredentialNotice = savedSecretRejectedNotice(
            resolution.credentialType,
            parseBackendError(err).authFailure?.reason
          );
        } else if (isSecondFactorFailure(err)) {
          // The saved password was ACCEPTED and only the one-time code the
          // user typed was rejected (#3376): keep the credential and open
          // the tab with it, so the retry asks for a fresh code rather than
          // for the password again.
          toast.error("Verification code rejected", { description: "Try again with a new code." });
          return openTab(preConfig, {
            terminalOptions: connection.terminalOptions,
            contentType,
          });
        } else {
          // Non-auth failure (unreachable, timeout, …): open the tab on THIS
          // failure (#5180) — it shows the error with Retry instead of
          // connecting again, so the user never waits out a second timeout.
          // The tab keeps the stored credential, so Retry uses it.
          const opened = openTab(preConfig, {
            terminalOptions: connection.terminalOptions,
            contentType,
          });
          if (opened.status === "opened") stashPreconnectFailure(opened.tabId, err);
          return opened;
        }
      }
    }

    // No stored credential — unattended, nobody can type it (#3527).
    if (unattended && resolution.readError) {
      return { status: "refused", reason: credentialReadRefusal(resolution.readError) };
    }
    if (unattended) {
      return {
        status: "refused",
        reason:
          authMethod === "key"
            ? t("schedule.connect.skip.needsPassphrase")
            : t("schedule.connect.skip.needsPassword"),
      };
    }

    // No stored credential, or it was rejected — prompt the user. A graphical
    // tab never reports an established terminal session, so it offers no Save.
    const promptOptions = {
      // Nothing is stored while the store stays locked (#5188).
      allowSave: !sharedCredential && !isGraphical && !storeStaysLocked,
      // The Save box starts as the connection's own (#6963); ticking it turns
      // the connection's flag on once the secret is saved.
      saveDefault: savePassword,
      label: connection.name,
      ...(savedRejected ? { savedRejected: true } : {}),
      // Titled after the real transport, never "SSH" for telnet (#5617).
      ...(transport ? { transport } : {}),
      ...(readErrorDetails ? { noticeDetails: readErrorDetails } : {}),
      ...(missingShared ? { noticeAction: missingShared.action } : {}),
    };
    if (authMethod === "password") {
      const host = readConfigString(connection.config, "host") ?? "";
      const username = readConfigString(connection.config, "username") ?? "";
      // The prompt modal is now the feedback surface — clear the pre-connect
      // indicator before it appears.
      dismissConnecting();
      // The label names the connection in the prompt title, so a queued
      // prompt says which connect it belongs to (#4312).
      const answer = await requestPassword(
        host,
        username,
        rejectedCredentialNotice,
        "password",
        promptOptions
      );
      if (answer === null) {
        // Acknowledge the cancel so the click isn't silently dropped,
        // matching the editor path's toast.info on connect-cancel.
        toastConnectCanceled(connection, options, "prompt");
        return { status: "canceled" };
      }
      const password = answer.password;
      config = { ...config, config: { ...cfg, password } } as typeof config;
      // Opted in via the prompt checkbox: saved once the connect succeeds.
      if (answer.shouldSave) pendingSecret = { kind: "password", secret: password };
    } else if (authMethod === "key") {
      // Key auth with an encrypted key (guaranteed by the needsCredential
      // gate above) and no stored passphrase yet — prompt so the backend can
      // unlock the key, regardless of savePassword (#885). Whether the
      // passphrase is then stored still follows the prompt's Save box.
      const host = readConfigString(connection.config, "host") ?? "";
      const username = readConfigString(connection.config, "username") ?? "";
      // The prompt modal is now the feedback surface — clear the pre-connect
      // indicator before it appears.
      dismissConnecting();
      const keyPath = readConfigString(connection.config, "keyPath") ?? "";
      const answer = await requestPassword(
        host,
        username,
        rejectedCredentialNotice,
        "key_passphrase",
        // Name the key the passphrase unlocks (#5617).
        keyPath.trim() ? { ...promptOptions, keyPath } : promptOptions
      );
      if (answer === null) {
        // Acknowledge the cancel, matching the editor path.
        toastConnectCanceled(connection, options, "prompt");
        return { status: "canceled" };
      }
      const passphrase = answer.password;
      config = { ...config, config: { ...cfg, password: passphrase } } as typeof config;
      if (answer.shouldSave) pendingSecret = { kind: "key_passphrase", secret: passphrase };
    }
  }

  if (unattended) return connectUnattended(config);
  const opened = openTab(config, {
    terminalOptions: connection.terminalOptions,
    contentType,
  });
  if (pendingSecret && opened.status === "opened") {
    persistOnceConnected(connection, opened.tabId, pendingSecret);
  }
  return opened;
}
