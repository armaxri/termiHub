### Fixed

- Services: a running service on an agent shows the agent on its own line, with its icon, and the
  address on the next; only the host gives way when the sidebar is narrow, so the port is always
  readable and Copy never covers it (#6326).
- Automation history: the "by" / "from" of how a run started is never cut, today's runs show
  their time without "today", and the ↳ mark of a nested run follows its name, so every row's
  text lines up (#6326).

### Changed

- Services: a waiting service's control reads "Don't start" instead of "Cancel"; word controls
  ("Don't start", "Cancel", "Keep running") end the state line, so the run slot stays one icon
  wide and names no longer break at a hyphen (#6326).
