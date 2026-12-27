### Fixed

- Connections: a failed local shell, WSL, Docker or plugin connect no longer shows a one-step red
  "Start session" stepper with a second × under the heading. The card now looks like an SSH
  failure: heading, chips, hint, Details and actions. Failures with several steps and a known
  stage (SSH, Telnet, Serial, agent-hosted, Docker image pull) still mark the failed step (#9663).
