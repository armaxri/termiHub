### Fixed

- Monitors: Start on a multi-selection of monitors now leaves out the monitors
  whose agent is offline and refused them, as each row's own Start does. The
  menu item says which agent they wait for, for example "Start 2 (1 waits for
  Edge gateway to connect)", and Space on the selection starts only the others.
  Before, bulk Start sent them to the agent again, which refused them again
  (#10225).
