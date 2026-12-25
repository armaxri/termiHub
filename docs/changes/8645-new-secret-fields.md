### Changed

- Passwords and passphrases: every dialog that asks you to make up a secret and
  type it twice now works the same way. Setting up or changing the master
  password, exporting connections with credentials, backing up, generating an
  SSH key and creating or changing a shared credential all label the fields
  "New …" and "Confirm …", show the minimum length while you type and say
  "Passwords do not match." (or "Passphrases do not match.") as soon as the
  confirmation differs (#8645).
- Change master password now shows the warning that a forgotten master password
  cannot be recovered and the live length hint, and puts a wrong current password
  on that field (#8645).

### Fixed

- Changing the master password no longer turns off unlock with Touch ID or
  Windows Hello without saying so. The dialog says beforehand that it goes off,
  termiHub asks for Touch ID / Windows Hello right after to turn it back on, and
  the confirmation says whether it stayed on (#8645).
- Generate SSH key: the passphrase strength line no longer asks for at least 12
  characters, since any length is accepted (#8645).
