### Added

- An agent's "Active sessions" rows have a context menu with **Open in a tab** and **Stop
  session…**, so an ad-hoc or orphaned background session can be ended where it is listed
  ([#7124](https://github.com/armaxri/termiHub/issues/7124)).
- "Running sessions…" has **Stop** on every session and **Stop all…** when more than one runs.
  A session another desktop uses asks first and ends there too ([#7124](https://github.com/armaxri/termiHub/issues/7124)).

### Changed

- Delete agent says what stays on the host: its background sessions and services keep running
  out of termiHub's reach, and the agent stays installed. While connected it counts them and
  offers **Stop and delete** as the primary choice ([#7124](https://github.com/armaxri/termiHub/issues/7124)).
- "Running sessions…" reads "Couldn't list running sessions" with the reason and a Retry
  button ([#7124](https://github.com/armaxri/termiHub/issues/7124)).
