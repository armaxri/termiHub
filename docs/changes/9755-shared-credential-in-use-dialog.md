### Fixed

- Settings ▸ Passwords ▸ Shared credentials: Delete on a credential that
  connections still use no longer asks to confirm a delete it then refuses.
  It opens a dialog that names each connection or remote agent using the
  credential, each a link to its editor, so it can be switched to another
  password source. Focus returns to the row when the dialog closes (#9755).
