### Fixed

- The connection editor's "More about <choice>" lines (SSH method, serial
  parity and flow control, VNC encoding, …) stay closed until you open them.
  They were always shown, so the link looked broken and the form was twice as
  long (#8293).
- With credential storage off, every connection type and sign-in method says
  it the same way: the Save credentials / Save password switch is disabled,
  with one line under it, "Passwords aren't saved. Turn on saving…". The
  password field no longer repeats it, and "Credential storage is off — enable
  it under Settings ▸ Passwords" and "Enable credential storage…" are gone
  (#8294).
