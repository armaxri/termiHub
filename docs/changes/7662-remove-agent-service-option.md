### Security

- Agent setup on Linux: the setup and every agent deploy or update now remove the root
  `termihub-agent` systemd service that the **Install systemd service** option installed. That
  service ran the agent as root from `~/.local/bin`, which the login user can write, so any
  process of that user could get root on the next restart (#7662). Only the unit the option
  wrote is removed; the agent and its data stay. Without passwordless `sudo`, an update leaves
  the unit and says how to remove it; the setup asks for the `sudo` password.

### Removed

- Agent setup: the **Install systemd service** option. termiHub starts the agent over SSH on
  every connect and never used the service (#7662).
