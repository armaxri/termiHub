### Changed

- Remote agents: closing a tab whose connection is still opening on an agent,
  for example while it waits for your one-time code, now stops that connection
  on the agent host at once. Nothing of it is left running there, the code
  dialog closes, and the tab shows the connection as cancelled rather than
  failed. Shutting an agent down, or quitting termiHub, no longer waits for
  such a connection either (#7397).
