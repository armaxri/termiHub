import { Lock, LockOpen } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { lockPasswordsNow, openUnlockPasswords } from "@/utils/credentialLock";
import { SettingsField } from "./SettingsField";
import "./PasswordLockState.css";

/** "15 min", "1 hour": the auto-lock timeout as the lock line says it. */
function idleText(minutes: number): string {
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} min`;
}

/**
 * What the lock line says (#7141): "Locked", or "Unlocked · locks after 15 min
 * idle" ("Unlocked · doesn't lock by itself" with auto-lock off).
 */
export function lockStateText(locked: boolean, autoLockMinutes: number): string {
  if (locked) return "Locked";
  return autoLockMinutes > 0
    ? `Unlocked · locks after ${idleText(autoLockMinutes)} idle`
    : "Unlocked · doesn't lock by itself";
}

interface PasswordLockStateProps {
  /** The auto-lock timeout in minutes; `0` is "Never". */
  autoLockMinutes: number;
}

/**
 * Settings ▸ Passwords' lock line (#7141): whether the master-password store
 * is locked, with **Lock now** or **Unlock…**, the same actions as the status
 * bar's lock button. Shown only in master-password mode.
 */
export function PasswordLockState({ autoLockMinutes }: PasswordLockStateProps) {
  const status = useAppStore((s) => s.credentialStoreStatus);
  if (status?.mode !== "master_password") return null;
  const locked = status.status === "locked";
  const Icon = locked ? Lock : LockOpen;
  return (
    <div data-testid="password-lock-state" data-state={locked ? "locked" : "unlocked"}>
      <SettingsField
        label="Saved passwords lock"
        hint={
          <span className="settings-lock-state__text" role="status">
            <Icon size={ICON_SIZE.sm} aria-hidden="true" />
            <span data-testid="password-lock-state-text">
              {lockStateText(locked, autoLockMinutes)}
            </span>
          </span>
        }
        actions={
          locked ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={openUnlockPasswords}
              data-testid="password-unlock-btn"
            >
              Unlock…
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void lockPasswordsNow()}
              data-testid="password-lock-now-btn"
            >
              Lock now
            </Button>
          )
        }
      />
    </div>
  );
}
