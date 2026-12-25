### Fixed

- Remote agents: Edit… on an agent opens a tab named "Edit: <agent>", so two agents give two tabs
  you can tell apart, and the tab follows a rename. A failed agent's row and its error dialog
  name the step "Edit remote agent", the same as the editor's heading (#8517).
- Remote agents: the agent editor's Default shell reads the agent's real connection state. A
  connected agent is never told to connect; one that lists no shells says so. An offline agent
  shows the shared offline notice with Connect agent, as a network tool's Run on does. "Session
  defaults" is in sentence case (#8518).
