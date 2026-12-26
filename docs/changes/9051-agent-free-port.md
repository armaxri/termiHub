### Added

- Services: when a file server or tunnel on an agent can't start because its port is taken on
  that machine, its row now offers **Use <port>** with a port the agent found free there, as rows
  on this computer already do (#9051). The new port is saved and the service starts on the same
  agent. Agents from before this version find no free port, so their rows keep offering
  **Change the port**.

<!-- system-test: tests/system/tests/test_agent_service_free_port_live.py -->
