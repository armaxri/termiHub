### Added

- Remote agents: the agent editor's Agent page shows **System monitoring**, **File browser
  (SFTP)** and **Docker sessions** again, and each switch now takes effect for that agent's
  sessions (#9472). With monitoring off, the status bar collects no host metrics for them. With
  the file browser off, the File browser stays closed for them and says "Turned off in this
  agent's settings." with **Edit agent**; **Browse files**, **Open transfer view** and the
  transfer view's remote picker leave them out. With Docker off, Docker leaves the Type list of
  the agent's new connections, the Type field says why, and the agent refuses to start a Docker
  session even for an older termiHub.

<!-- system-test-gap: #9536 needs a live agent with the switches flipped in the real app; covered by vitest and agent dispatch unit tests -->
