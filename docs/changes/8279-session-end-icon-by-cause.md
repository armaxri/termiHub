### Changed

- An ended session shows one icon for its cause wherever it appears: its tab,
  the agent's session list, the terminal's notice and the remote desktop's
  "Session ended". A dropped link, a lost session and a server that closed the
  link show wifi-off in the alert colour; the unplug, in a calm tone, appears
  only when you disconnected (#8279).
- A remote desktop whose link was lost shows wifi-off instead of the failure
  octagon, like a terminal (#8279).
- A remote desktop whose server ended the session on purpose (a logoff) says
  "The server ended the session." under its check, so the terminal's "The
  server closed the connection." no longer appears under two icons (#8279).
- The agent's "Session ended" group shows an icon only when all its sessions
  ended the same way (#8279).
