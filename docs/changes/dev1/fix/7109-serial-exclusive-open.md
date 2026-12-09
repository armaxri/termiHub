### Fixed

- On Linux and macOS a serial port that another program (screen, minicom, tio, a Python script) or
  another termiHub tab already has open is no longer opened a second time, which split the device's
  bytes between the two readers. termiHub now takes the port exclusively (an advisory `flock` plus
  `TIOCEXCL`), on this computer and on agents, and releases it when the session closes (#7109).

### Changed

- A busy serial port gets its own screen: "/dev/ttyUSB0 is in use", with a hint to close the other
  program and select **Retry**. On Linux and macOS the details name the program holding the port
  ("in use by screen (PID 4211)") when it can be found quickly (#7109).
- Opening a serial port that another tab already has open says "Port already open in “Bench
  console”" and offers **Switch to tab** (#7109).
