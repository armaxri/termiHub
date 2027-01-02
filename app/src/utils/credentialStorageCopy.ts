/**
 * Storage-mode-aware copy for the "Save credentials" affordances (#5186).
 *
 * The core schema's `savePassword` help text is mode-neutral: it explains what
 * is saved, never where. The frontend knows the active credential storage mode
 * and adds the matching paragraph at render time, so no copy mentions a master
 * password unless the mode actually is Master Password.
 */

import { t, tf } from "@/i18n/catalog";
import { DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES } from "@/components/Settings/settingDefaultRules";
import type { CredentialStorageMode } from "@/types/generated/CredentialStorageMode";
import type { SettingsField } from "@/types/schema";
import { credentialStoreName, type Platform } from "@/utils/platform";

/** Settings key every connection type uses for "save my secret" (core `SAVE_PASSWORD_KEY`). */
export const SAVE_PASSWORD_KEY = "savePassword";

/**
 * The one sentence for "credential storage is off" wherever saving is offered
 * (#5838, #8294): the connect-time prompt and every editor save switch, for
 * every connection type and auth method. Followed by
 * {@link TURN_ON_SAVING_LABEL} as the one action.
 */
export const STORAGE_OFF_TEXT = "Passwords aren't saved.";

/**
 * Help paragraph for the editor's save toggle before any storage choice exists
 * (#5187): turning it on asks where to keep passwords. It recommends this
 * platform's store by name (#7183), or Master password on a portable copy
 * (#7200), the same option the chooser pre-selects.
 */
export function credentialStorageChooseText(platform?: Platform, portable = false): string {
  const recommended = portable
    ? "Master password is recommended for a portable copy"
    : `${credentialStoreName(platform).place} is recommended`;
  return (
    "Turning this on asks once where termiHub should keep passwords — " +
    `${recommended}. You can change it later under Settings ▸ Passwords.`
  );
}

/**
 * The one line under the system-store option on a portable copy (#7200): its
 * passwords stay in this computer's store, so they don't move with the stick.
 */
export const PORTABLE_SYSTEM_STORE_NOTE =
  "Stays on this computer; it doesn't travel with the portable copy.";

/**
 * The one reason line under the system-store option when the backend found
 * that store unreachable (#9477), for example Linux with no Secret Service.
 * Shared by every surface that renders the storage cards, and by the
 * chooser's inline error when the user picks that store anyway.
 */
export function systemStoreUnreachableText(platform?: Platform): string {
  const store = credentialStoreName(platform);
  return (
    `termiHub can't reach ${store.place} on this computer. ${store.unavailableHint} ` +
    "Or use Master password."
  );
}

/**
 * Under a connect-time prompt's save box before any storage choice exists
 * (#5187). The box ticks locally; the chooser opens only after the connect
 * succeeds, never over the prompt (#5867).
 */
export const CREDENTIAL_STORAGE_CHOOSE_HINT =
  "Saved once the connection succeeds. termiHub then asks once where to keep passwords.";

/**
 * The one line a connect-time prompt shows while credential storage is off by
 * choice (#5838), followed by {@link TURN_ON_SAVING_LABEL} as a link. It
 * replaces a disabled box, a sentence and a separate action.
 */
export function storageOffPromptText(secretNoun: "password" | "passphrase"): string {
  return secretNoun === "passphrase" ? "Passphrases aren't saved." : STORAGE_OFF_TEXT;
}

/**
 * Under the editor's password field while credential storage is off or not yet
 * chosen (#5835), after {@link storageOffPromptText}: what a typed password is
 * still for. Followed by {@link TURN_ON_SAVING_LABEL}.
 */
export const TYPED_PASSWORD_USE_TEXT = "This one is used only for Test and this connect.";

/**
 * The one action after {@link STORAGE_OFF_TEXT} and {@link storageOffPromptText}:
 * opens the storage setting. The only label for it, in the editor and the
 * connect-time prompt (#8294).
 */
export const TURN_ON_SAVING_LABEL = "Turn on saving…";

/**
 * What turning the editor's save toggle off does (#6963): saving the
 * connection then removes its saved password or passphrase, so termiHub asks
 * on every connect.
 */
export const SAVE_OFF_REMOVES_TEXT =
  "Turning this off removes the saved password or passphrase when you save.";

/** The save toggle's paragraph per mode; the system store named for `platform` (#7183). */
/**
 * The auto-lock timeout in words (#10128): "15 minutes", "1 hour", "2 hours".
 * Used by the copy that says when the master password is asked again.
 */
export function autoLockDurationText(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/**
 * When termiHub asks for the master password (#10128): at start and again
 * after the auto-lock timeout, naming the setting; only at start when
 * auto-lock is off (`0`). Replaces the old "once per session" promise, which
 * the default 15-minute auto-lock broke.
 */
export function masterPasswordAskText(autoLockMinutes: number): string {
  return autoLockMinutes > 0
    ? tf("savedPasswords.autoLock.askAfter", { duration: autoLockDurationText(autoLockMinutes) })
    : t("savedPasswords.autoLock.askAtStart");
}

function modeParagraph(
  mode: CredentialStorageMode,
  platform?: Platform,
  autoLockMinutes: number = DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES
): string {
  switch (mode) {
    case "none":
      return STORAGE_OFF_TEXT;
    case "os_keychain":
      return (
        `Credentials are stored in ${credentialStoreName(platform).place}. ` +
        "The operating system manages access to them."
      );
    case "master_password":
      return `${t("savedPasswords.masterPassword.status")} ${masterPasswordAskText(autoLockMinutes)}`;
  }
}

/**
 * The paragraph describing where saved credentials go for `mode`, or `null`
 * while the mode is still unknown (store status not loaded yet). Before any
 * storage choice exists (`needsChoice`, #5187) it says the first save asks,
 * recommending Master password on a portable copy (#7200).
 */
export function credentialStorageParagraph(
  mode: CredentialStorageMode | undefined,
  needsChoice = false,
  portable = false,
  autoLockMinutes: number = DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES
): string | null {
  if (needsChoice) return credentialStorageChooseText(undefined, portable);
  return mode ? modeParagraph(mode, undefined, autoLockMinutes) : null;
}

/**
 * Combine a field's mode-neutral help text with the storage-mode paragraph.
 * In None mode the "storage is off" notice leads, since it is what the user
 * needs first; otherwise the mode paragraph follows the field's own text.
 * Returns the help text unchanged when the mode is unknown.
 */
export function modeAwareSaveHelpText(
  helpText: string | null | undefined,
  mode: CredentialStorageMode | undefined,
  needsChoice = false,
  portable = false,
  autoLockMinutes: number = DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES
): string | undefined {
  const base = helpText ?? undefined;
  const paragraph = credentialStorageParagraph(mode, needsChoice, portable, autoLockMinutes);
  if (!paragraph) return base;
  if (!base) return paragraph;
  if (mode === "none") return `${paragraph}\n\n${base}`;
  // With a store in use, say that unticking forgets the saved secret (#6963).
  const forget = needsChoice ? "" : `\n\n${SAVE_OFF_REMOVES_TEXT}`;
  return `${base}\n\n${paragraph}${forget}`;
}

/** Apply {@link modeAwareSaveHelpText} to a `savePassword` field; other fields pass through. */
export function withModeAwareSaveHelp(
  field: SettingsField,
  mode: CredentialStorageMode | undefined,
  needsChoice = false,
  portable = false,
  autoLockMinutes: number = DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES
): SettingsField {
  if (field.key !== SAVE_PASSWORD_KEY) return field;
  const helpText = modeAwareSaveHelpText(
    field.helpText,
    mode,
    needsChoice,
    portable,
    autoLockMinutes
  );
  return helpText === (field.helpText ?? undefined) ? field : { ...field, helpText };
}

/** One option of the first-use credential-storage chooser (#5187). */
export interface CredentialStorageChoiceCopy {
  mode: CredentialStorageMode;
  label: string;
  badge?: string;
  description: string;
  /** One extra line under the description, e.g. the portable-copy caveat (#7200). */
  note?: string;
}

/**
 * The irreversible fact about a master password, shown as a warning callout
 * above the setup inputs in the chooser and in Settings ▸ Passwords (#5560).
 */
export const MASTER_PASSWORD_NOT_RECOVERABLE_TEXT =
  "Your master password cannot be recovered if you forget it.";

/**
 * Settings ▸ Security line under the storage cards while no choice exists yet
 * (#6695). No card is selected then: storage is off, but the first save asks
 * where to keep passwords, unlike a deliberate "Don't save passwords".
 */
export const CREDENTIAL_STORAGE_NOT_CHOSEN_TEXT =
  "Not chosen yet. Passwords aren't saved until you pick one; the first time you tick " +
  "a save box, termiHub asks where to keep them.";

/** Title of the first-use credential-storage chooser (#5187). */
export const CREDENTIAL_STORAGE_CHOOSER_TITLE = "Where should termiHub keep passwords?";

/**
 * The chooser's dismiss action when ticking a save control opened it (#5825):
 * it names what dismissing does — this secret is not saved and the tick goes
 * back off — instead of a bare "Cancel". It names the connection, not the
 * secret (#6695): "Don't save this password" sat one word from the app-wide
 * "Don't save passwords" card above it, so users could pick the wrong one.
 */
export const CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL = "Not for this connection";

/**
 * The line a save control shows in place, under itself, once the chooser set
 * a store up from it (#5825). Shown inline instead of a toast: the result is
 * visible where the user acted (toast policy #5859).
 */
export function credentialStorageChosenText(
  mode: CredentialStorageMode,
  platform?: Platform
): string | null {
  switch (mode) {
    case "os_keychain":
      return `Passwords will be stored in ${credentialStoreName(platform).place}.`;
    case "master_password":
      return t("savedPasswords.masterPassword.chosen");
    default:
      return null;
  }
}

/** Where the choice can be changed later — the same setting the chooser writes. */
export const CREDENTIAL_STORAGE_CHANGE_LATER_TEXT = t("savedPasswords.changeLater");

/** The options after the system store, the same on every platform. */
const OTHER_CHOICES: CredentialStorageChoiceCopy[] = [
  {
    mode: "master_password",
    label: "Master password",
    description: t("savedPasswords.masterPassword.description"),
  },
  {
    mode: "none",
    label: "Don't save passwords",
    description: "You'll be asked for passwords each time you connect.",
  },
];

/**
 * The storage mode the first-use chooser pre-selects and badges "Recommended":
 * the system store on an installed copy (strongest, nothing extra to unlock),
 * Master password on a portable copy (#7200), whose vault travels with it
 * while the system store stays on the host computer, and Master password when
 * the system store can't be reached (`systemStoreReachable === false`, #9477).
 * `undefined`/`null` reachability means unknown (macOS, not probed): no change.
 */
export function recommendedCredentialStorageMode(
  portable = false,
  systemStoreReachable?: boolean | null
): CredentialStorageMode {
  return portable || systemStoreReachable === false ? "master_password" : "os_keychain";
}

/**
 * The credential-storage options, the system store first. The single list both
 * the first-use chooser and Settings ▸ Passwords ▸ Credential storage render
 * (#5553), so the user meets the same order, names, descriptions and badge on
 * both surfaces. The system store is named and described for `platform`
 * (#7183): "macOS Keychain", "Windows Credential Manager" or "Secret Service
 * keyring". The "Recommended" badge sits on
 * {@link recommendedCredentialStorageMode}; on a `portable` copy the system
 * store also says that it stays on this computer (#7200). When the system store
 * can't be reached (`systemStoreReachable === false`, #9477) its card carries
 * {@link systemStoreUnreachableText} instead, the more urgent of the two lines.
 */
export function credentialStorageChoices(
  platform?: Platform,
  portable = false,
  systemStoreReachable?: boolean | null
): CredentialStorageChoiceCopy[] {
  const store = credentialStoreName(platform);
  const recommended = recommendedCredentialStorageMode(portable, systemStoreReachable);
  const note =
    systemStoreReachable === false
      ? systemStoreUnreachableText(platform)
      : portable
        ? PORTABLE_SYSTEM_STORE_NOTE
        : undefined;
  const choices: CredentialStorageChoiceCopy[] = [
    {
      mode: "os_keychain",
      label: store.label,
      description: store.description,
      ...(note ? { note } : {}),
    },
    ...OTHER_CHOICES,
  ];
  return choices.map((c) => (c.mode === recommended ? { ...c, badge: "Recommended" } : c));
}

/**
 * The storing options by their exact option labels ("macOS Keychain or Master
 * password"), in chooser order, so text that points at them never drifts from
 * the cards (#5685).
 */
function storingOptionLabels(): string {
  return credentialStorageChoices()
    .filter((c) => c.mode !== "none")
    .map((c) => c.label)
    .join(" or ");
}

/**
 * Settings ▸ Passwords line shown in place of a vault-dependent action while no
 * credential storage is chosen (#5685), e.g. "Passwords aren't saved —
 * choose macOS Keychain or Master password above to use shared credentials."
 */
export function credentialStorageOffText(purpose: string): string {
  // In the words of the option the user picked, "Don't save passwords" (#5860).
  return `Passwords aren't saved — choose ${storingOptionLabels()} above to ${purpose}.`;
}

/**
 * Restore line when the backup or an older export carries passwords but none
 * are saved here (#5631): in the words of the option the user picked, "Don't
 * save passwords" (#8403), and how to get them back.
 */
export function credentialRestoreStorageOffText(): string {
  return `Passwords aren't saved — choose ${storingOptionLabels()} to restore them.`;
}

/** Back up dialog: why no passwords can go into the file while none are saved (#8403). */
export const BACKUP_STORAGE_OFF_TEXT = "Passwords aren't saved — there are none to back up.";

/**
 * Restore preview, credentials going into a master-password vault (#5824):
 * after the restart the vault is locked, so the first connect asks for it.
 */
export const RESTORED_CREDENTIALS_LOCKED_TEXT =
  "Restored passwords stay locked with your master password: after the restart, enter it on " +
  "the first connect.";

/** Restore dialog notice beside the primary action when credentials are left out (#5631). */
export const CREDENTIALS_NOT_RESTORED_TEXT = "Credentials will not be restored.";

/** Inline action that opens the storage chooser from the restore preview (#5631). */
export const SET_UP_CREDENTIAL_STORAGE_LABEL = "Set up storage…";
