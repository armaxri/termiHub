### Fixed

- Remote agents: you can keep typing in the other terminals on an agent while
  one connection is still opening, for example while it waits for your
  one-time code. Resizing, the file browser and opening further tabs work
  during that wait as well. Before, the other terminals kept printing but took
  no input until the new connection was open or had failed (#7343).
- Remote agents: a VNC or RDP session routed through an agent, a monitoring
  panel and a running network tool keep updating while another connection on
  that agent is still opening. A session that ends during that time is shown
  as ended at once (#7344).
