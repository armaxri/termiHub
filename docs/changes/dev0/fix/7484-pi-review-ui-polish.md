### Fixed

- Terminal: after a reconnect resumes a still-running session, the
  "— reconnected hh:mm:ss — session resumed —" line now sits above the shell's
  last prompt, so the next command keeps its prompt in front of it (#7484).
- Status bar: in a narrow window the overflow button reads "1 more" instead of
  a bare "+1" (#7484).
- Serial: the "Waiting for ttyUSB0" strip no longer repeats the raw reason on a
  third line; it is in the status line's tooltip (#7484).
- Serial: when a remote agent reopens a replugged serial port, the scrollback
  gets a dim "— reconnected hh:mm:ss —" line, so the device's next output no
  longer writes over the earlier line (#7484).
