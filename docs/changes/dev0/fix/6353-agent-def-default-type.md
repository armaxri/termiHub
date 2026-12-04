### Fixed

- Remote agents: a new connection under an agent no longer defaults to VNC when it is opened
  before the agent has reported its session types; it switches to the agent's first type (for
  example its shell) once the agent reports them, unless you already picked a type (#6353).
