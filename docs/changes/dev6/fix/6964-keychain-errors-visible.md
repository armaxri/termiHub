### Fixed

- A saved password that the credential store can't read no longer looks like no saved password
  (#6964). When the OS Keychain denies access, can't be reached, or the store is locked, the
  password prompt says so, names the system's reason and says what to do next. A scheduled run
  that is skipped for this reason says why.
- A password or passphrase that can't be saved after a successful connect now shows an error with
  the reason and an "Open Passwords settings" action, on every connect path, instead of only being
  logged (#6964).
- Settings ▸ Passwords now says when the OS Keychain can't be reached (for example on Linux without
  a Secret Service) and offers "Use Master password instead" (#6964). While the keychain is
  unreachable, embedded server passwords stay where they are instead of being kept only until
  restart.
