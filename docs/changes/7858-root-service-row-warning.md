### Changed

- **Root service left by an earlier setup**: when an agent's host still runs the root
  `termihub-agent` service, a warning strip under the agent's row now says so, with
  **Set up agent…** and **Copy command**. Copying no longer closes the warning, and the strip
  stays after a dismissed toast, a cancelled setup or a restart of termiHub, until a setup or
  update finds the service gone.
