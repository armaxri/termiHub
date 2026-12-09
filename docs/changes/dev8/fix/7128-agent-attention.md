### Changed

- A remote agent whose connection failed now shows outside its own row: the status-bar agents
  chip stays and counts it ("1 agent · 1 failed", red dot; "1 agent reconnecting", amber dot),
  the Connections button gets a red count badge until the agent connects again or the
  Connections view shows it, and a reconnect that gives up while Connections is not showing
  raises "Lost the connection to “Build Box”" with **Show agent**
  ([#7128](https://github.com/armaxri/termiHub/issues/7128)).
