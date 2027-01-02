import { afterEach, describe, it, expect, vi } from "vitest";
import {
  credentialReadDetails,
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

  it("names the store for a denied keychain, without the raw reason (#7183)", () => {
    expect(credentialReadNotice(denied)).toBe(
      "termiHub couldn't read the saved password from the Secret Service keyring (access denied)."
    );
    expect(credentialReadNotice(denied)).not.toContain("OSStatus");
  });

  it("keeps the store's first reason line for the prompt's Details (#7183)", () => {
    expect(credentialReadDetails(denied)).toBe(
      "PlatformFailure, OSStatus -25293 errSecAuthFailed: denied"
    );
    expect(credentialReadDetails({ ...denied, reason: "  \n" })).toBe("");
  });

  it("words each kind for its store and secret", () => {
    const unavailable = { ...denied, kind: "unavailable" as const, reason: "NoStorageAccess" };
    expect(credentialReadNotice(unavailable, "key_passphrase")).toBe(
      "termiHub couldn't reach the Secret Service keyring, so the saved passphrase couldn't be read. Master password in Settings ▸ Passwords works without it."
    );
    const locked = { ...denied, kind: "locked" as const, store: "master_password" as const };
    expect(credentialReadNotice(locked)).toBe(
      "The saved password couldn't be read: saved passwords are locked."
    );
    const failed = { ...denied, kind: "failed" as const, reason: "" };
    expect(credentialReadNotice(failed)).toBe(
      "termiHub couldn't read the saved password from the Secret Service keyring."
    );
  });

  it("says only why the prompt asks, never the Save box's or the footer's job (#10237)", () => {
    for (const kind of ["accessDenied", "unavailable", "locked", "failed"] as const) {
      for (const secret of ["password", "key_passphrase"] as const) {
        const notice = credentialReadNotice({ ...denied, kind }, secret);
        expect(notice).not.toMatch(/enter the/i);
        expect(notice).not.toMatch(/ticking|save replaces/i);
      }
    }
  });

  it("gives an unattended run the reason it was skipped", () => {
    expect(credentialReadRefusal({ ...denied, reason: "boom" })).toBe(
      "the saved credential couldn't be read from the Secret Service keyring (boom)"
    );
  });
});

describe("the system store named per platform (#7183)", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "the macOS Keychain"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Windows Credential Manager"],
    ["Mozilla/5.0 (X11; Linux x86_64)", "the Secret Service keyring"],
  ])("with %s it names %s", (ua, store) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    expect(credentialReadNotice(denied)).toContain(`from ${store}: access was denied.`);
  });
});
