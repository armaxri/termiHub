/**
 * Credential re-entry for password-only, non-terminal tabs (#5377): VNC/RDP
 * remote desktops and FTP file browsers. A rejected password offers the same
 * inline form a terminal tab shows (#3089) instead of a Retry that re-sends the
 * rejected secret.
 *
 * The entered password goes into the tab's in-memory config only. A ticked
 * "Save" (offered for a saved remote-desktop connection, like its connect-time
 * prompt) is held until the reconnect succeeds (#5197), so a typo never
 * replaces the saved entry. The secret is never logged.
 *
 * An RDP target also re-asks the user name and domain (#6933). They go into
 * the tab's config with the password, and a changed value is written to the
 * saved connection once the reconnect succeeds — never the password, which
 * only ever goes to the credential store.
 */
import { reportingSaveFailure, toastReentrySaveFailed } from "@/utils/credentialSaveFailure";
import { storeCredential } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { activeTreeTabs } from "@/store/layoutSelectors";
import { currentConnectionsView } from "@/store/connectionsBridge";
import type { ConnectionConfig } from "@/types/terminal";
import type { CredentialReentryInput, CredentialReentryTarget } from "@/utils/credentialReentry";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { saveAfterStorageChoice } from "@/utils/credentialStorageChoice";
import { holdGraphicalSecretUntilConnected } from "@/utils/graphicalSecretOnceConnected";

function readString(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return typeof value === "string" ? value : "";
}

/**
 * The password re-entry target for a non-terminal tab's config. `credentialId`
 * is set only when `allowSave` and `connectionId` names a saved connection of
 * this computer, so "Save" writes the entry its next connect reads.
 */
export function passwordReentryTarget(
  config: ConnectionConfig | undefined,
  connectionId: string | undefined,
  allowSave: boolean
): CredentialReentryTarget | null {
  if (!config) return null;
  const settings = (config.config ?? {}) as Record<string, unknown>;
  const saved =
    allowSave && connectionId
      ? currentConnectionsView().connections.some((c) => c.id === connectionId)
      : false;
  return {
    authMethod: "password",
    host: readString(settings, "host"),
    username: readString(settings, "username"),
    keyPath: "",
    agentHosted: false,
    credentialId: saved ? (connectionId ?? null) : null,
    saveDefault: settings.savePassword === true,
    ...(config.type === "rdp" ? { identity: { domain: readString(settings, "domain") } } : {}),
  };
}

/** Put `password` into the tab's in-memory connection config (never persisted). */
export function setTabPassword(tabId: string, password: string): void {
  setTabSettings(tabId, { password });
}

/** Merge `patch` into the tab's in-memory connection settings. */
function setTabSettings(tabId: string, patch: Record<string, unknown>): void {
  const store = useAppStore.getState();
  const tab = activeTreeTabs(store).find((x) => x.id === tabId);
  if (!tab) return;
  const settings: Record<string, unknown> = { ...(tab.config.config ?? {}), ...patch };
  store.setTabConnectionConfig(tabId, { ...tab.config, config: settings } as ConnectionConfig);
}

/**
 * The user name / domain the input changes against the target's current
 * values — only for a target that offers them (RDP, #6933).
 */
function changedIdentity(
  target: CredentialReentryTarget,
  input: CredentialReentryInput
): { username?: string; domain?: string } {
  if (!target.identity) return {};
  const changed: { username?: string; domain?: string } = {};
  if (input.username !== undefined && input.username !== target.username) {
    changed.username = input.username;
  }
  if (input.domain !== undefined && input.domain !== target.identity.domain) {
    changed.domain = input.domain;
  }
  return changed;
}

/**
 * Write a changed user name / domain to the saved connection `connectionId`.
 * The connection's password never travels with it (`updateConnection` strips
 * it). Rejects when the connection is gone or the write fails.
 */
async function persistIdentity(
  connectionId: string,
  identity: { username?: string; domain?: string }
): Promise<void> {
  const conn = currentConnectionsView().connections.find((c) => c.id === connectionId);
  if (!conn) throw new Error("saved connection no longer exists");
  const settings = { ...((conn.config.config ?? {}) as Record<string, unknown>), ...identity };
  const persisted = await useAppStore.getState().updateConnection({
    ...conn,
    config: { ...conn.config, config: settings } as ConnectionConfig,
  });
  if (persisted === null) throw new Error("connection update was not saved");
}

/**
 * Reconnect a remote-desktop tab with a re-entered password: set it on the
 * tab, hold a requested save until the connect succeeds, then `reconnect()`.
 * Resolves `false` when the save cannot happen (the store unlock was
 * declined); the reconnect still runs with the password.
 */
export async function reconnectGraphicalWithPassword(
  tabId: string,
  target: CredentialReentryTarget,
  input: CredentialReentryInput,
  reconnect: () => void
): Promise<boolean> {
  let saved = true;
  const credentialId = target.credentialId;
  let save = input.save && credentialId !== null && input.secret.length > 0;
  if (
    save &&
    !(await ensureCredentialStoreUnlocked({ authMethod: "password", savePassword: true }))
  ) {
    saved = false;
    save = false;
  }
  const identity = changedIdentity(target, input);
  setTabSettings(tabId, { ...identity, password: input.secret });
  // A corrected user name / domain is written to the saved connection, like a
  // saved password, only once the reconnect signs in (#6933).
  const saveIdentity = credentialId !== null && Object.keys(identity).length > 0;
  if ((save || saveIdentity) && credentialId !== null) {
    const secret = input.secret;
    const sourceFile =
      currentConnectionsView().connections.find((c) => c.id === credentialId)?.sourceFile ?? null;
    // A write the store refuses shows its reason (#6964).
    void holdGraphicalSecretUntilConnected(
      tabId,
      reportingSaveFailure(async () => {
        if (saveIdentity) await persistIdentity(credentialId, identity);
        // No storage chosen yet: ask where now that it connected (#5867, #9016).
        if (save) {
          await saveAfterStorageChoice(() =>
            storeCredential(credentialId, "password", secret, sourceFile)
          );
        }
      }, toastReentrySaveFailed)
    );
  }
  reconnect();
  return saved;
}
