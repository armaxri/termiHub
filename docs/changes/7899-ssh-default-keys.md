### Changed

- SSH: a blank Key path now signs in the way `ssh` does without `-i` (#7899): termiHub tries
  `~/.ssh/id_rsa`, `~/.ssh/id_ecdsa` and `~/.ssh/id_ed25519` in turn, so a key made by
  `ssh-keygen` (now `id_ed25519` by default) works without picking it. The connect status names
  each key as it is offered. A passphrase-protected default key is skipped instead of prompted
  for; when no default key can be used, the error names each file and why. The Key path field
  says what a blank path does.
- SSH: the connection editor explains each sign-in method (SSH key, Password, SSH agent,
  Keyboard-interactive) under the Method select, with "More about" for the details.
