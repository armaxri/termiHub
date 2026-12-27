### Added

- Telnet: a telnet tab has **Are you there** below Send break in the terminal
  "…" menu, the right-click menu and the command palette. It sends a telnet
  Are You There (`IAC AYT`), the telnet way to ask whether a console is still
  alive: a live server answers with text of its own, such as `[Yes]`, after a
  `— are you there sent … —` marker in the scrollback. It ships without a key;
  bind one in Settings → Keyboard. A telnet tab on a remote agent offers it
  once the agent is up to date (#9570).

<!-- system-test-gap: #9596 needs a harness telnet server that records IAC AYT; covered by core loopback-socket, session-manager, agent dispatch, remote proxy and component tests -->
