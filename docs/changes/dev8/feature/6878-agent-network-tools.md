### Added

- A connection saved on a remote agent has a **Network tools** submenu (Ping,
  Traceroute, Port check) that runs the tool on that agent, the place the
  connection connects from (#6878).
- A session through an agent that cannot reach its host offers **Ping host** or
  **Look up host**, run on that agent (#6878).

### Changed

- A network tool tab opened on an agent keeps its run location to itself: its
  "Run on" control says "This tab only", and the tool's other tabs keep theirs.
  When the agent is not connected, the run bar says so and offers **Connect
  agent** (#6878).
