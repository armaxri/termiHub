### Fixed

- Remote agents: **New serial session** in a connected agent's menu now lists every serial port the
  agent reports, not only the first (#9469). Each port opens a session directly; **Other…** opens
  the agent's new connection editor on the Serial type with the port filled in, to set the baud
  rate and line settings first. The serial tab names the agent, for example "pi · ttyUSB0", so
  two agents' tabs can be told apart. With no port found the item stays, greyed out, with the
  reason, instead of disappearing.
