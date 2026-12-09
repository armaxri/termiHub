### Fixed

- Credentials: when an export is refused because the system cannot verify you,
  the message now names this computer's credential store and its own
  verification method — "Exporting from Windows Credential Manager requires
  Windows Hello, …" — instead of "the OS Keychain" and a list of every
  platform's method. The "storage is turned off" and "can't reach the store"
  messages name the store the same way (#7192).
