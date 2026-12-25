### Fixed

- Remote agents: closing the agent setup dialog after the setup already reported its outcome
  (installed, failed, outcome unknown, or the shell ended) no longer leaves a spinning
  "Setting up the agent…" toast beside it. The outcome is said once (#8520).
