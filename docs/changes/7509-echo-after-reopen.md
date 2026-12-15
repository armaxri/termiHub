### Changed

- Remote agents: the serial first-bytes trace now also covers a serial port
  reopened in place after a replug at every hop, and logs the port's open, its
  reader start and the tty's queue depths after each traced write, so a lost
  echo can be placed in termiHub or below it (#7509).

<!-- system-test-gap: #7509 diagnostics only; exercised by the Raspberry Pi product run on real serial hardware -->
