### Fixed

- Serial: when ModemManager runs and udev does not tell it to ignore the port, a serial tab
  now shows a note above the terminal after the port opens or reopens: ModemManager may
  swallow what you type right after connecting. This holds for ports on this computer and
  on an agent. The note links the udev fix in the serial troubleshooting section and can be
  dismissed per port. Before, the first input after a replug was lost with no hint (#7497).

<!-- system-test-gap: #7497 needs a real USB serial adapter and ModemManager; covered by unit and component tests and the Raspberry Pi product run -->
