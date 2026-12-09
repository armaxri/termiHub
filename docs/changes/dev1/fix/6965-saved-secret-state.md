### Added

- Settings ▸ Passwords lists every connection with a saved password, key passphrase or other
  secret, with a Forget action for each one (#6965). The list is built from the store's key names,
  so it never shows or reads a secret.

### Changed

- The connection editor shows a connection's saved password and key passphrase with the same
  "Saved in credential store · Clear / Undo" row as its other saved secrets (#6965). The password
  row sits under the Password field; the passphrase row sits under the Key path. A cleared secret
  is removed when you save.
- Turning "Save credentials" off on a connection with a saved password now says in place that the
  saved password will be removed on save, with Undo (#6978).

### Fixed

- Opening the connection editor no longer reads the saved password just to show that one is saved,
  so it can no longer raise a macOS keychain access prompt (#6965).
