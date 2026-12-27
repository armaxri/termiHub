### Fixed

- Remote agents: **New shell session** (agent menu and command palette) now opens in the agent's
  **Default shell** and **Starting directory** from its Agent settings (#9466). A default shell
  the agent does not list falls back to the first one it lists. The **System monitoring**,
  **File browser (SFTP)**, **Docker sessions**, **Log level** and **Verbose protocol tracing**
  controls, which were saved but had no effect, are no longer shown until they work (#9472,
  #9473).
