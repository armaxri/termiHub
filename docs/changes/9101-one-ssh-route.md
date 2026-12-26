### Changed

- Connection editor: RDP and VNC connections reach a server behind a bastion
  through the same **Jump host** section as SSH connections, in place of the
  separate "SSH tunnel" settings. A hop can now be a saved SSH connection, a
  route can have several hops, and a typed hop signs in with an SSH key by
  default, as on SSH. With jump hosts, the connection's **Proxy** settings dial
  the first jump host. Connections saved with the old SSH tunnel open with
  that host as their jump host, keep their saved password, and connect the same
  way (#9101).
