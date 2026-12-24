### Fixed

- Connections: the empty Connections list, the first-run welcome and About now
  name every connection type this build can save (RDP, VNC, FTP, Docker and
  WSL too), not only SSH, serial, Telnet and local shells (#8469).
- Key passphrase prompt: the line under it names what waits ("1 more
  passphrase prompt waiting", or "2 more prompts waiting" for a mix), and the
  `user@host` stays on one line instead of breaking at a hyphen in the host
  (#8469).
- Tabs: several connection editors open side by side now show the start of
  each connection's name ("…Throwaway…", "…Running web…") instead of only its
  last word ("…Ubuntu"). Words every tab shares, such as "Edit:", are dropped
  as one piece and the rest is cut head first (#8470).
