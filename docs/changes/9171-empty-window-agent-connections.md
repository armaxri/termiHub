### Fixed

- Empty window: connections saved on remote agents now count. A user whose
  saved connections all live on agents no longer gets the first-run welcome.
  "Recent connections" and "Your connections" list them next to the local
  ones, ranked by when each was last used and named with their agent
  ("Lab shell · On Raspberry Pi"), as the command palette lists them. Clicking
  one opens it as its sidebar row does, connecting the agent first when
  needed (#9171).
