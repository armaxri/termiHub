### Fixed

- Remote agents: a failed or dropped agent's row now offers Reconnect in the
  line under it when trying again is what helps (a timeout, an unreachable
  host, a refused or dropped connection), the same rule a service row's Retry
  follows. Failures a step fixes (agent not installed or outdated, a rejected
  sign-in, a revoked host key) keep their fix instead. The "Lost the
  connection" toast offers Reconnect too, with "Show agent" as its link (#9167).
- Sidebar: when a row's next steps wrap, the new line no longer starts with
  a "·" (#9167).
