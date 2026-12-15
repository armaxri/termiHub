/** Detect if the app is running on Windows via the webview user agent. */
export function isWindows(): boolean {
  return navigator.userAgent.includes("Windows");
}

/** Detect if the app is running on macOS via the webview user agent. */
export function isMac(): boolean {
  return navigator.userAgent.includes("Macintosh");
}

/** Return the current platform. */
export function getPlatform(): "windows" | "macos" | "linux" {
  if (isWindows()) return "windows";
  if (isMac()) return "macos";
  return "linux";
}

/** The platform identifiers {@link getPlatform} can return. */
export type Platform = ReturnType<typeof getPlatform>;

/**
 * Label for the "open the OS file manager" action, worded to match each
 * platform's native file manager (Finder / File Explorer / a generic file
 * manager on Linux). Pure so the wording is unit-testable on any CI platform.
 */
export function fileManagerActionLabel(platform: Platform = getPlatform()): string {
  switch (platform) {
    case "macos":
      return "Reveal in Finder";
    case "windows":
      return "Show in File Explorer";
    default:
      return "Open in File Manager";
  }
}

/**
 * The platform's file manager as the "Open in termiHub" copy names it (#5845):
 * "Finder", "File Explorer", or "your file manager" on Linux (which has
 * several). It fills `{place}` in the `fileManagerIntegration.*` messages, so
 * the status, its button and the offer all name the same place. Pure so the
 * wording is unit-testable on any CI platform.
 */
export function fileManagerPlace(platform: Platform = getPlatform()): string {
  switch (platform) {
    case "macos":
      return "Finder";
    case "windows":
      return "File Explorer";
    default:
      return "your file manager";
  }
}

/**
 * The system credential store's names on one platform (#7183). termiHub's
 * internal mode is `os_keychain` everywhere, but a Windows user knows the
 * store as Credential Manager and a Linux user as the Secret Service keyring
 * (GNOME Keyring or KWallet), never as "the Keychain".
 */
export interface CredentialStoreName {
  /** The option card's name: "macOS Keychain". */
  label: string;
  /** In a sentence, with its article: "the macOS Keychain". */
  place: string;
  /** The status-bar chip: "Keychain". */
  short: string;
  /** Next step when the store can't be reached, for this platform. */
  unavailableHint: string;
  /** The option card's description: how the platform guards the store. */
  description: string;
}

/**
 * The system credential store as {@link CredentialStoreName} names it on
 * `platform` (#7183): the macOS Keychain, Windows Credential Manager, or the
 * Secret Service keyring on Linux. Every credential-storage string fills its
 * `{store}` from here, the same way {@link fileManagerPlace} names Finder.
 * Pure so the wording is unit-testable on any CI platform.
 */
export function credentialStoreName(platform: Platform = getPlatform()): CredentialStoreName {
  switch (platform) {
    case "macos":
      return {
        label: "macOS Keychain",
        place: "the macOS Keychain",
        short: "Keychain",
        unavailableHint: "Restart termiHub, or check Keychain Access for a locked login keychain.",
        description: "Managed by macOS and unlocked with your login. Nothing extra to remember.",
      };
    case "windows":
      return {
        label: "Windows Credential Manager",
        place: "Windows Credential Manager",
        short: "Credential Manager",
        unavailableHint: "Restart termiHub, or sign out of Windows and back in.",
        description:
          "Managed by Windows and unlocked with your sign-in. Nothing extra to remember.",
      };
    default:
      return {
        label: "Secret Service keyring",
        place: "the Secret Service keyring",
        short: "Keyring",
        unavailableHint: "Check that GNOME Keyring or KWallet is running and unlocked.",
        description:
          "Managed by your system keyring (GNOME Keyring or KWallet). It may ask for its own password.",
      };
  }
}
