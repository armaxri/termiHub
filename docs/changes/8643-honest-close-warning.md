### Fixed

- Closing a tab that is still connecting, or whose SSH, Telnet, serial or
  local link dropped and is reconnecting, no longer asks to confirm ending a
  live session or names a program that ended with the link. The tab closes at
  once with Reopen, and the connect or reconnect stops. A session on a
  termiHub remote agent that is reconnecting still asks, and says the session
  may still run on the agent. The panel, tab group and window close dialogs
  count the same way (#8643).
