### Fixed

- Telnet: a telnet session on a remote agent now shows the same auto-login
  strip as a direct one. When the device rejects the auto-login or a login or
  password prompt never appears, the strip says so above the terminal, and
  Edit connection opens the agent's saved connection on the field to fix. The
  password is never sent with the report or shown (#8761).

<!-- system-test-gap: #8768 the system-test harness has no agent + telnet path yet -->
