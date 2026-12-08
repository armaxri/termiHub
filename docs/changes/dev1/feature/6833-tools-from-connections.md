### Added

- A saved connection's context menu has a "Network tools" submenu with Ping, Traceroute and Port
  check. Each opens the tool with the connection's host filled in, and the tab is named after the
  host. Port check also fills in the connection's port (#6833).
- When a connection fails because the host is unreachable or timed out, the failure screen offers
  "Ping host". When the host name does not resolve, it offers "Look up host". This works on a
  terminal tab, a remote desktop tab, an agent's row and its error dialog (#6833).
- Network tool results lead somewhere. Right-click a row, or use its "More actions" button, to
  ping, trace or port-scan a host a ping sweep found. A port scan result can be scanned again, and
  an open port 22 or 23 starts a new SSH or Telnet connection to that host. A traceroute hop can be
  pinged (#6833).
