### Fixed

- Serial: when a port is busy and the program holding it cannot be named, the error now
  points at a running port prober such as ModemManager or brltty, which open newly
  plugged USB serial adapters on their own. On Linux, termiHub also logs a warning when
  ModemManager is running and udev does not tell it to ignore the port, because it runs
  as root and can open the port even while termiHub holds it exclusively. The serial
  troubleshooting section explains the udev rule that keeps ModemManager away (#7440).

<!-- system-test-gap: #7440 needs a real USB serial adapter and ModemManager; covered by pty unit tests and the Raspberry Pi product run -->
