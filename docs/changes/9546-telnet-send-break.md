### Added

- Telnet: a telnet tab has **Send break** in the terminal "…" menu, the
  right-click menu and the command palette. It sends a telnet break
  (`IAC BRK`), which a console server reached by reverse telnet turns into a
  BREAK on its serial port, for Cisco ROMMON, the Linux Magic SysRq or a U-Boot
  interrupt. It is the same row and action as the serial tab's, so one key
  given to it in Settings → Keyboard works on both (#9546).

### Changed

- The serial tab's "Send serial break" is now named **Send break**, since it
  serves telnet tabs too. A key bound to it keeps working (#9546).

<!-- system-test-gap: #9569 needs a harness telnet server that records IAC BRK; covered by core loopback-socket, session-manager and component tests -->
