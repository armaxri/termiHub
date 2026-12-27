### Fixed

- Passwords: the one-time "Where should termiHub keep passwords?" chooser no
  longer recommends and pre-selects a system keyring it can't reach, for
  example on Linux without a Secret Service. It recommends Master password
  instead, says under the keyring option why it can't be used, and picking it
  anyway shows that reason in the chooser instead of failing later (#9477).
