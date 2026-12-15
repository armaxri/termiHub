import type { OsAuthInfo } from "@/types/credential";
import { credentialStoreName, type Platform } from "@/utils/platform";

/**
 * Why export is refused in OS-keychain mode when the OS cannot verify the
 * user. It names this computer's store and only its own verification method
 * (the backend's `methodLabel`, #7183) — "Windows Hello", "your account
 * password" — never all three platforms'. The backend enforces the gate
 * independently (#3433). Backup & restore uses it for the credentials it backs
 * up.
 */
export function keychainExportUnavailableReason(methodLabel: string, platform?: Platform): string {
  const method = methodLabel.trim() || "system authentication";
  return (
    `Exporting from ${credentialStoreName(platform).place} requires ${method}, ` +
    "which is not available on this computer."
  );
}

/** Shown while the OS-verification capability is still being read. */
export const KEYCHAIN_EXPORT_CHECKING_REASON = "Checking system authentication…";

/**
 * Why an OS-keychain export is unavailable, or null when the OS can verify
 * the user. `null` info (not loaded / query failed) fails closed.
 */
export function keychainExportReason(info: OsAuthInfo | null): string | null {
  if (info === null) return KEYCHAIN_EXPORT_CHECKING_REASON;
  if (info.exportReauth.available) return null;
  return [keychainExportUnavailableReason(info.exportReauth.methodLabel), info.exportReauth.reason]
    .filter(Boolean)
    .join(" ");
}
