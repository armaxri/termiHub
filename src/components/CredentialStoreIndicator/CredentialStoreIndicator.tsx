import { useCallback } from "react";
import { KeyRound, Lock, LockOpen } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { lockCredentialStore } from "@/services/api";
import { StatusDot, toast } from "@/components/ui";
import type { CredentialStoreStatusInfo } from "@/types/credential";
import type { Attention } from "@/utils/attention";
import { openPasswordsSettings } from "@/utils/credentialSaveFailure";
import "./CredentialStoreIndicator.css";
import { t } from "@/i18n/catalog";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Status bar indicator showing the state of the credential store.
 *
 * For "master_password" mode it is a lock button (#5839): an icon and
 * "Locked"/"Unlocked" at normal contrast, outlined so it reads as a control;
 * a click opens the unlock dialog when locked and locks the store now when
 * unlocked. Toasts keep clear of the status bar (#5830), so none covers it.
 * For "os_keychain" mode it shows a static, non-interactive "Keychain"
 * indicator while the keychain works (the OS manages access, so there is no
 * in-app lock toggle). When the keychain can't be reached (#7074) it says
 * "Keychain unavailable" with the amber attention dot (#6901) and becomes a
 * button that opens Settings ▸ Passwords, where the notice and "Use Master
 * password instead" are.
 * It is hidden for "none" mode.
 */
/**
 * The keychain indicator's attention (#7074, #6901): amber while the OS
 * keychain can't be reached, so saved passwords can't be read or saved;
 * `null` while it works.
 */
function keychainAttention(status: CredentialStoreStatusInfo | null): Attention | null {
  if (status?.mode !== "os_keychain" || status.status !== "unavailable") return null;
  return { tone: "notice", label: t("statusBar.keychain.unavailable") };
}

export function CredentialStoreIndicator() {
  const status = useAppStore((s) => s.credentialStoreStatus);
  const setUnlockDialogOpen = useAppStore((s) => s.setUnlockDialogOpen);

  const handleClick = useCallback(async () => {
    if (!status) return;
    if (status.status === "locked") {
      setUnlockDialogOpen(true);
    } else {
      try {
        await lockCredentialStore();
      } catch (err) {
        toast.failure({ title: `Couldn't lock credential store`, reason: err });
      }
    }
  }, [status, setUnlockDialogOpen]);

  if (!status) return null;

  if (status.mode === "os_keychain") {
    const attention = keychainAttention(status);
    if (attention) {
      const title = t("statusBar.keychain.unavailableTitle");
      return (
        <button
          type="button"
          className="status-bar__item status-bar__item--interactive credential-indicator"
          onClick={openPasswordsSettings}
          aria-label={title}
          title={title}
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
      );
    }
    return (
      <span
        className="status-bar__item credential-indicator"
        title={t("statusBar.keychain.title")}
        data-state="available"
        data-testid="credential-store-indicator"
      >
        {/* The key glyph means saved credentials; no connection type uses it (#5850). */}
        <KeyRound size={ICON_SIZE.xs} data-icon="key-round" />
        {t("statusBar.keychain.label")}
      </span>
    );
  }

  if (status.mode !== "master_password") return null;

  const isLocked = status.status === "locked";
  // #5839: a real button at normal contrast whose accessible name says the
  // state and what a click does ("Locked, unlock the credential store").
  const actionLabel = isLocked ? t("statusBar.lock.unlock") : t("statusBar.lock.lockNow");

  return (
    <button
      type="button"
      className={`status-bar__item status-bar__item--interactive credential-indicator credential-indicator--button credential-indicator--${
        isLocked ? "locked" : "unlocked"
      }`}
      onClick={handleClick}
      aria-label={actionLabel}
      title={actionLabel}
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
  );
}
