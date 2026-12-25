import { useCallback } from "react";
import { KeyRound, Lock, LockOpen } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { StatusDot } from "@/components/ui";
import { lockPasswordsNow, openUnlockPasswords } from "@/utils/credentialLock";
import { keychainAttention } from "@/utils/attention";
import { openPasswordsSettings } from "@/utils/credentialSaveFailure";
import "./CredentialStoreIndicator.css";
import { t, tf } from "@/i18n/catalog";
import { credentialStoreName } from "@/utils/platform";
import { StatusBarTip } from "@/components/StatusBar/StatusBarTip";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Status bar indicator showing the state of the credential store.
 *
 * For "master_password" mode it is a lock button (#5839): an icon and
 * "Locked"/"Unlocked" at normal contrast, outlined so it reads as a control;
 * a click opens the unlock dialog when locked and locks the store now when
 * unlocked. Toasts keep clear of the status bar (#5830), so none covers it.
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

  const handleClick = useCallback(() => {
    if (!status) return;
    if (status.status === "locked") openUnlockPasswords();
    else void lockPasswordsNow();
  }, [status]);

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
            <StatusDot
              tone={attention.tone}
              size="sm"
              className="status-bar__attention-dot"
              testId="credential-store-indicator-dot"
              ariaHidden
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

  const isLocked = status.status === "locked";
  // #5839: a real button at normal contrast whose accessible name says the
  // state and what a click does ("Locked, unlock the credential store").
  const actionLabel = isLocked ? t("statusBar.lock.unlock") : t("statusBar.lock.lockNow");

  return (
    <StatusBarTip content={actionLabel}>
      <button
        type="button"
        className={`status-bar__item status-bar__item--interactive credential-indicator credential-indicator--button credential-indicator--${
          isLocked ? "locked" : "unlocked"
        }`}
        onClick={handleClick}
        aria-label={actionLabel}
        data-state={isLocked ? "locked" : "unlocked"}
        data-testid="credential-store-indicator"
      >
        {isLocked ? (
          <Lock size={ICON_SIZE.xs} aria-hidden />
        ) : (
          <LockOpen size={ICON_SIZE.xs} aria-hidden />
        )}
        {isLocked ? t("statusBar.lock.locked") : t("statusBar.lock.unlocked")}
      </button>
    </StatusBarTip>
  );
}
