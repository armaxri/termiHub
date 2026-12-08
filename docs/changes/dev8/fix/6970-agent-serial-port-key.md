### Fixed

- A serial session opened from an agent's **New serial session** menu now opens the chosen port
  (#6970). The port was sent under a key the agent does not read, so the session failed with
  "serial port name must not be empty". Workspace tabs for an agent serial connection, and tabs
  that recover once their agent reconnects, now also open with the connection's baud rate and
  framing instead of the defaults.
