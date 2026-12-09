### Added

- **Generate and copy SSH keys from the connection editor** (#6967): two buttons under the SSH
  **Key path** field. **Copy public key** puts the selected key's public half on the clipboard,
  ready for a server's `authorized_keys`, GitHub or a cloud console. It reads the `.pub` file next
  to the key, or works it out from the key when that file is missing and the key has no
  passphrase. **Generate new key…** creates an Ed25519 key in `~/.ssh` (by default
  `id_ed25519_termihub`, or the next free name), with an optional passphrase and a `user@host`
  comment. It never overwrites an existing file, protects the private key (`0600`), fills Key
  path and shows the new public key to copy.
