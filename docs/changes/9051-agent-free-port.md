### Added

- Services: when a file server or tunnel on an agent can't start because its port is taken on
  that machine, its row now offers **Use <port>** with a port the agent found free there, as rows
  on this computer already do (#9051). The new port is saved and the service starts on the same
  agent. Agents from before this version find no free port, so their rows keep offering
  **Change the port**.

<!-- system-test-gap: #9083 needs a system test that holds a port on the system-test agent host; covered by the agent dispatch test with a bound listener, the desktop server and tunnel manager tests over a scripted agent, and the row model and sidebar vitest -->
