### Fixed

- Backup: an unavailable choice now looks unavailable (#8061). "Save without a passphrase" (and
  Credentials when it cannot be included) dims its label together with its check box while the
  backup includes credentials, so it no longer looks clickable; the reason line below stays
  readable and is announced with the check box. The same dimmed label applies to every disabled
  check box or radio label, such as unavailable sections in a restore, the special permission
  bits and terminals that are not live in Run targets.
