### Fixed

- Remote agents: the update strip's button now says what a click does. While
  sessions are open on the agent it reads "Update when sessions close" (the
  agent updates once the last one ends); only an idle agent offers "Restart
  agent and update". The strip counts the open sessions and lists their names
  in a collapsed "Show N sessions" list, so the button stays in view in a
  narrow sidebar at 800x600 (#7039).
