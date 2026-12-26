### Added

- Telnet connections reach a server behind a bastion through the same **Jump
  host** section as SSH, RDP and VNC connections: one or more hops, each typed
  in or a saved SSH connection. termiHub dials the telnet server through an SSH
  local forward on the last jump host and closes it with the session (#9147).

<!-- system-test-gap: #9190 covered headlessly by crates/core/tests/telnet_jump_host.rs (in-process SSH jump host, one and two hops) and the editor vitest -->
