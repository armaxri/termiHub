### Fixed

- File browser, transfer view and remote editor: when a session's connection fails, their notice
  now uses the terminal's words. It reads "Connection failed" with **Retry**, or "Session ended"
  with **Reconnect**, and names the host underneath. The terminal and the panes beside it no longer
  offer two different buttons for the same problem. Both buttons run the same reconnect, and the
  File browser says that one click brings back the session's tab and the list (#9601).
