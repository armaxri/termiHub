import { KeyRound, Lock, LockOpen, Settings } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { AttentionMark, MenuItem, MenuLabel, MenuSeparator } from "@/components/ui";
import { lockPasswordsNow, openUnlockPasswords } from "@/utils/credentialLock";
import { keychainAttention } from "@/utils/attention";
import { openPasswordsSettings } from "@/utils/credentialSaveFailure";
import "./CredentialStoreIndicator.css";
import { t, tf } from "@/i18n/catalog";
import { credentialStoreName } from "@/utils/platform";
import { StatusBarTip } from "@/components/StatusBar/StatusBarTip";
import { StatusBarMenu } from "@/components/StatusBar/StatusBarMenu";
import { useAutoLockMinutes } from "@/hooks/useAutoLockMinutes";
import { autoLockDurationText } from "@/utils/credentialStorageCopy";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Status bar indicator showing the state of the credential store.
 *
 * For "master_password" mode it is an outlined menu chip (#5839, #10128): the
 * key glyph and "Passwords locked"/"Passwords unlocked"; a click opens a menu
 * with Lock now (or Unlock…), the auto-lock timeout and Password settings….
 * With no master password yet (#10167) it says "Passwords not set up" and its
 * menu offers the setup.
 * Toasts keep clear of the status bar (#5830), so none covers it.
 * For "os_keychain" mode it shows a static, non-interactive indicator named
 * for this platform's store — "Keychain", "Credential Manager" or "Keyring"
 * (#7183) — while the store works (the OS manages access, so there is no
 * in-app lock toggle). When the store can't be reached (#7074) it says
 * "Keychain unavailable" (or that platform's name) with the amber attention dot (#6901) and becomes a
 * button that opens Settings ▸ Passwords, where the notice and "Use Master
 * password instead" are.
 * It is hidden for "none" mode.
 */
export function CredentialStoreIndicator() {
  const status = useAppStore((s) => s.credentialStoreStatus);

  if (!status) return null;

  if (status.mode === "os_keychain") {
    // Named for this platform: Keychain, Credential Manager, Keyring (#7183).
    const store = credentialStoreName();
    const attention = keychainAttention(status);
    if (attention) {
      const title = tf("statusBar.keychain.unavailableTitle", { store: store.place });
      return (
        <StatusBarTip content={title}>
          <button
            type="button"
            className="status-bar__item status-bar__item--interactive credential-indicator"
            onClick={openPasswordsSettings}
            aria-label={title}
            data-state="unavailable"
            data-testid="credential-store-indicator"
          >
            <KeyRound size={ICON_SIZE.xs} data-icon="key-round" aria-hidden />
            {attention.label}
            <AttentionMark
              tone={attention.tone}
              className="status-bar__attention-dot"
              testId="credential-store-indicator-dot"
            />
          </button>
        </StatusBarTip>
      );
    }
    return (
      <StatusBarTip content={tf("statusBar.keychain.title", { store: store.place })}>
        <span
          className="status-bar__item credential-indicator"
          data-state="available"
          data-testid="credential-store-indicator"
        >
          {/* The key glyph means saved credentials; no connection type uses it (#5850). */}
          <KeyRound size={ICON_SIZE.xs} data-icon="key-round" />
          {tf("statusBar.keychain.label", { name: store.short })}
        </span>
      </StatusBarTip>
    );
  }

  if (status.mode !== "master_password") return null;

  // "unavailable" in this mode means no master password yet (#10167): a
  // reset left no store, so nothing is unlocked and setup is the way on.
  const chipState: MasterPasswordChipState =
    status.status === "locked"
      ? "locked"
      : status.status === "unavailable"
        ? "not-set-up"
        : "unlocked";
  return <MasterPasswordChip state={chipState} />;
}

/** What the master-password chip shows (#10128, #10167). */
type MasterPasswordChipState = "locked" | "unlocked" | "not-set-up";

const CHIP_TEXT_KEY = {
  locked: "statusBar.passwords.locked",
  unlocked: "statusBar.passwords.unlocked",
  "not-set-up": "statusBar.passwords.notSetUp",
} as const;

/**
 * The master-password chip (#10128): the key glyph the keychain chip uses,
 * "Passwords locked" / "Passwords unlocked", outlined so it reads as a control
 * (#5839). A click opens the shared status-bar menu like the other chips — Lock
 * now (or Unlock…), the auto-lock timeout, Password settings… — and never
 * locks by itself. After an idle lock the menu says so. Without a master
 * password yet (#10167) it says "Passwords not set up" with the attention mark
 * of the unavailable keychain chip, and its menu offers only the setup.
 */
function MasterPasswordChip({ state: chipState }: { state: MasterPasswordChipState }) {
  const notSetUp = chipState === "not-set-up";
  const state = t(CHIP_TEXT_KEY[chipState]);

  return (
    <StatusBarMenu
      label={tf("statusBar.passwords.menuLabel", { state })}
      testId="credential-store-indicator"
      className={`credential-indicator credential-indicator--button credential-indicator--${chipState}`}
      triggerAttributes={{ "data-state": chipState }}
      menuTestId="credential-store-menu"
      align="end"
      value={
        <>
          {/* The key glyph means saved passwords in both storage modes (#5850, #10128). */}
          <KeyRound size={ICON_SIZE.xs} data-icon="key-round" aria-hidden />
          <span className="status-bar__label">{state}</span>
          {notSetUp && (
            <AttentionMark
              tone="notice"
              className="status-bar__attention-dot"
              testId="credential-store-indicator-dot"
            />
          )}
        </>
      }
    >
      {notSetUp ? (
        <MenuItem
          icon={<KeyRound size={ICON_SIZE.sm} aria-hidden />}
          onSelect={openPasswordsSettings}
          data-testid="credential-store-menu-set-up"
        >
          {t("statusBar.passwords.setUp")}
        </MenuItem>
      ) : (
        <LockMenuItems locked={chipState === "locked"} />
      )}
    </StatusBarMenu>
  );
}

/** The menu of a master password that exists: lock or unlock, auto-lock, settings. */
function LockMenuItems({ locked }: { locked: boolean }) {
  const lockReason = useAppStore((s) => s.credentialLockReason);
  const autoLockMinutes = useAutoLockMinutes();
  const duration = autoLockDurationText(autoLockMinutes);
  const autoLockText =
    autoLockMinutes > 0
      ? tf("statusBar.passwords.autoLockAfter", { duration })
      : t("statusBar.passwords.autoLockOff");
  return (
    <>
      {locked && lockReason === "idle" && autoLockMinutes > 0 && (
        <MenuLabel className="ui-menu__label--note" data-testid="credential-store-menu-lock-reason">
          {tf("statusBar.passwords.lockedIdle", { duration })}
        </MenuLabel>
      )}
      {locked ? (
        <MenuItem
          icon={<LockOpen size={ICON_SIZE.sm} aria-hidden />}
          onSelect={openUnlockPasswords}
          data-testid="credential-store-menu-unlock"
        >
          {t("statusBar.passwords.unlock")}
        </MenuItem>
      ) : (
        <MenuItem
          icon={<Lock size={ICON_SIZE.sm} aria-hidden />}
          onSelect={() => void lockPasswordsNow()}
          data-testid="credential-store-menu-lock"
        >
          {t("statusBar.passwords.lockNow")}
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuLabel className="ui-menu__label--note" data-testid="credential-store-menu-auto-lock">
        {autoLockText}
      </MenuLabel>
      <MenuItem
        icon={<Settings size={ICON_SIZE.sm} aria-hidden />}
        onSelect={openPasswordsSettings}
        data-testid="credential-store-menu-settings"
      >
        {t("statusBar.passwords.settings")}
      </MenuItem>
    </>
  );
}
