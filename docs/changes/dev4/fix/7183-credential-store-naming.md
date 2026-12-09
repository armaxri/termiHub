### Fixed

- Passwords: the system credential store is named the way your OS names it: **macOS Keychain**,
  **Windows Credential Manager**, or the **Secret Service keyring** on Linux, instead of "OS
  Keychain" everywhere. The storage card, the status-bar chip ("Keychain", "Credential Manager",
  "Keyring"), the switch dialogs and results, the read and save notices and Password backup all use
  the same name. Searching settings for "credential manager", "keyring", "secret service" or
  "kwallet" finds Passwords (#7183).
- Passwords: when the store can't be reached, the notice gives this computer's own next step; only
  Linux mentions GNOME Keyring or KWallet. On Linux the card no longer promises the store is
  unlocked with your login (#7183).
- Backup: the reason exporting saved passwords is unavailable names only this computer's
  verification method, not "Touch ID / Windows Hello / polkit" (#7183).
- Password prompt: when a saved password couldn't be read, the store's technical reason (for
  example an OSStatus code) sits behind a collapsed **Details**, not in the sentence (#7183).
