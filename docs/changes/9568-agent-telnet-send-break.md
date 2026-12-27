### Added

- Telnet: a telnet tab on a remote agent has **Send break** too, once the agent
  is up to date. The agent sends the telnet break (`IAC BRK`) to the server,
  which a console server turns into a BREAK on its serial port. An older
  agent's telnet tab shows no Send break (#9568).

<!-- system-test: tests/system/tests/test_telnet.py -->
