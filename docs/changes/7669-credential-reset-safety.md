### Fixed

- Master password: when the encrypted vault cannot be read (permission denied, or
  another program such as antivirus or sync software holds it open), the unlock dialog
  now says so and offers **Try again** instead of calling the vault corrupted and
  offering only a reset (#7669).
- Master password: resetting the credential store no longer deletes the vault. The old
  encrypted file is kept next to it as `credentials.enc.reset-<timestamp>`, and the
  dialog names it, so a vault reset by mistake can still be opened with the old
  master password (#7669).
