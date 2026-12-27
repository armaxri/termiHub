### Added

- Telnet: a telnet tab on a remote agent has **Send break** too, once the agent
  is up to date. The agent sends the telnet break (`IAC BRK`) to the server,
  which a console server turns into a BREAK on its serial port. An older
  agent's telnet tab shows no Send break (#9568).

<!-- system-test-gap: #9589 needs a dev agent plus a harness telnet server that records IAC BRK; covered by an agent dispatch test against a loopback telnet server, remote proxy tests and frontend gating tests -->
