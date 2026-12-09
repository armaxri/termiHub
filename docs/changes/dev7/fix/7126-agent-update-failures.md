### Changed

- An agent update that waits for its sessions to close now stays visible: the
  agent row keeps its update marker ("Update waits for 3 sessions to close")
  and the strip becomes a one-line note with **Cancel**. When the update runs,
  termiHub says "Updated the agent on x to v0.4.0" (#7126).
- An agent that restarts into an update shows "Updating the agent on x…",
  which resolves once the agent is back on the new version (#7126).

### Fixed

- Failed agent updates no longer say "Couldn't complete that action" with the
  agent's own message. A refused signature reads "Couldn't verify the update";
  a refused older version, a missing permission and a new version that did not
  start each say what happened and what to do next (#7126).
