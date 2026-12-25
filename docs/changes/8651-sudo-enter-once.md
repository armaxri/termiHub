### Fixed

- File editor: pressing Enter in the sudo password prompt sends the password once (#8651). It
  used to try sudo twice per keypress, so a wrong password used up two of the three attempts and
  logged two failures on the server. "Save a copy" had the same double send.
- File editor: the sudo prompt's save option is the same "Save password" box as the connect
  password prompt (#8651). It shows while the credential store is locked (saving asks to unlock
  it), before a store is chosen, and as "Turn on saving…" while saving is off.
- File editor: "Incorrect password. Attempt 2 of 3." is the sudo password field's own error, so
  screen readers announce it with the field (#8651).
