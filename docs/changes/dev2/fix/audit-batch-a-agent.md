### Fixed

- Remote agent sessions: when the agent's process for a session dies or stops
  responding, the tab now ends with "connection lost" instead of staying
  "Connected" and swallowing everything you type (#7300).
- Remote agent sessions on a serial port or in a Docker container: input you
  paste faster than the device or container takes it is no longer dropped. The
  agent holds it back and sends it, in order, as soon as there is room.
- Remote agents: a file delete, rename or other change that timed out while
  the agent was reconnecting no longer runs later, once the connection is
  back. Changes asked for during a reconnect now fail right away with a clear
  message instead of waiting (#7318).
