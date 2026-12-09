### Fixed

- SSH keys: a key made with "Generate new key…" in the connection editor
  keeps its passphrase for that connection. With "Save credentials" on, it is
  saved as the connection's key passphrase when you save; otherwise Save and
  connect uses it once and later connects ask for it. The dialog says which
  happens and can turn "Save credentials" on (#7075).
- SSH keys: when the server rejects a key sign-in, the failure now says the
  server did not accept the key and to check `~/.ssh/authorized_keys`, and
  offers **Copy public key** on the failure screen and in the re-entry form
  (#7075).
