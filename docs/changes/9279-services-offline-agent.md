### Fixed

- Services: an offline agent's services now stay in their "SSH tunnels" and
  "File servers" groups, under a line for the agent at the end of each group,
  instead of in an unlabelled block above both. The agent's line opens and
  closes like a group (click, or the arrow keys) and stays as you left it.
  Every service under it now says "Offline", with why in its tooltip and
  Connect agent as its fix, so none reads like a stopped service (#9279).
