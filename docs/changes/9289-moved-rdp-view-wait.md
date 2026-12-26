### Fixed

- Remote desktop: a VNC or RDP tab moved to another window no longer spins on "Reconnecting
  view…" forever (#9289). It shows "Showing desk.example in this window…" (with its own host
  name) on the same connect screen as every other state, with the type and host chips. If no
  picture arrives within 20 seconds, or asking the server for the picture fails, it shows "No
  picture in this window" with **Request the picture again**, **Reconnect** and **Close tab**.
  The tab mark and the status bar then say the connection failed, as they do when a new
  connection sends no picture.
