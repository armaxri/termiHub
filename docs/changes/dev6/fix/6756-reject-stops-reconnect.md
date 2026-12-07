### Fixed

- Rejecting a changed RDP server certificate while the session is
  reconnecting now stops the automatic reconnect and shows **Review
  certificate**, like a rejected SSH host key, instead of retrying and asking
  again.
