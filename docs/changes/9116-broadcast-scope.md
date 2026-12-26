### Fixed

- Broadcast input: the scope dialog now says who receives your typing. The scopes read **All
  terminals in this tab group** and **All in this panel**, and every scope lists the terminals
  it covers with their type and connection state, yours first, a terminal that is not connected
  muted. The options and the **Start broadcast** button show one count: the connected terminals
  reached, yours included, plus "+1 not connected" when a member would miss the input. The
  dialog, the saved-group summary and the status-bar list use the same row. A terminal's tab
  menu and right-click menu gain **Broadcast input…**, and while a broadcast runs **Add to
  broadcast**, **Remove from broadcast** and **Stop broadcast** (#9116).
