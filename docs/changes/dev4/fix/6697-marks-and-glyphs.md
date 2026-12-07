### Fixed

- Terminal: a failed command's mark is now a red exclamation mark beside the
  solid green bar of a successful one, so the two differ by shape, not only by
  colour (#6697).
- Settings ▸ Terminal: while command marks are on but the shell hook is off,
  the hook toggle now says the marks need it (#6697).
- Connections: Telnet, VNC and RDP each draw their own glyph (a router, a
  screen-sharing monitor and a laptop). Telnet no longer borrows the
  Connections view's glyph, and the jump-host mark is grey, not accent blue,
  so it no longer reads as a button (#6697).
