import { describe, it, expect } from "vitest";
import {
  credentialReadNotice,
  credentialReadRefusal,
  isCredentialReadError,
  toCredentialReadError,
  type CredentialReadError,
} from "./credentialReadError";

const denied: CredentialReadError = {
  kind: "accessDenied",
  store: "os_keychain",
  reason: "PlatformFailure, OSStatus -25293 errSecAuthFailed: denied\nsecond line",
  message: "Failed to read OS keychain entry for c:password: …",
};

describe("credential read errors (#6964)", () => {
  it("recognises the backend's typed error and nothing else", () => {
    expect(isCredentialReadError(denied)).toBe(true);
    expect(isCredentialReadError({ kind: "other", reason: "", message: "" })).toBe(false);
    expect(isCredentialReadError(new Error("x"))).toBe(false);
    expect(isCredentialReadError("Store locked")).toBe(false);
    expect(isCredentialReadError(null)).toBe(false);
  });

  it("turns any other rejection into a failed read with its message", () => {
    expect(toCredentialReadError(denied)).toBe(denied);
    expect(toCredentialReadError(new Error("ipc down"))).toEqual({
      kind: "failed",
      store: "none",
      reason: "ipc down",
      message: "ipc down",
    });
  });

  it("names the OS reason and the next step for a denied keychain", () => {
    expect(credentialReadNotice(denied)).toBe(
      "termiHub couldn't read the saved password from the OS Keychain: access was denied (PlatformFailure, OSStatus -25293 errSecAuthFailed: denied). Allow access when the system asks, or enter the password to connect — ticking Save replaces the saved item."
    );
  });

  it("words each kind for its store and secret", () => {
    const unavailable = { ...denied, kind: "unavailable" as const, reason: "NoStorageAccess" };
    expect(credentialReadNotice(unavailable, "key_passphrase")).toBe(
      "termiHub couldn't reach the OS Keychain (NoStorageAccess), so the saved passphrase couldn't be read. Enter the passphrase to connect, or choose Master password in Settings ▸ Passwords."
    );
    const locked = { ...denied, kind: "locked" as const, store: "master_password" as const };
    expect(credentialReadNotice(locked)).toBe(
      "The saved password couldn't be read: the master-password store is locked. Enter the password to connect, or unlock the store and connect again."
    );
    const failed = { ...denied, kind: "failed" as const, reason: "" };
    expect(credentialReadNotice(failed)).toBe(
      "termiHub couldn't read the saved password from the OS Keychain. Enter the password to connect — ticking Save replaces the saved item."
    );
  });

  it("gives an unattended run the reason it was skipped", () => {
    expect(credentialReadRefusal({ ...denied, reason: "boom" })).toBe(
      "the saved credential couldn't be read from the OS Keychain (boom)"
    );
  });
});
