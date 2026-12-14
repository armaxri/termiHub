### Fixed

- Serial: after a USB serial adapter is unplugged and plugged back in while
  its tab stays open, the first thing typed is no longer lost. The reopened
  port's output queue is flushed before the first write, which Linux's FTDI
  driver needs after a disconnect (#7509).

<!-- system-test-gap: #7509 needs a real FTDI adapter replug; exercised by the Raspberry Pi product run (pi.serial.replug) -->
