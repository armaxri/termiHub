### Fixed

- SSH: the "Save credentials" switch now shows only for Password and SSH key authentication,
  where there is a secret to save (#8887). With SSH agent or Keyboard-interactive (OTP / 2FA)
  it is hidden, so it no longer asks where to keep passwords for a connection that never uses
  one. A connection saved earlier with the switch on loads unchanged.
