### Fixed

- Remote agents: a persistent session that is still running after the agent
  reconnects now reads "— reconnected hh:mm:ss — session resumed —" under its
  scrollback, instead of "— new session —", which wrongly said the shell had
  started over (#7450).
