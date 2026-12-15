### Added

- Remote agents: a diagnostic trace of the first bytes of each serial session at
  every hop (serial port, agent session daemon, agent worker, desktop), off unless
  the `serial_trace` log target is asked for by name. The agent reads its log
  filter from `log-filter` in its config directory, so a remote agent's log level
  can be raised without changing how it is started (#7440).

<!-- system-test-gap: #7440 diagnostics only; exercised by the Raspberry Pi product run on real serial hardware -->
