### Added

- Screen readers now hear what changes off screen: a tab that is not visible disconnecting, failing
  or exiting ("prod-db disconnected (tab in pane 2)"), and an agent connecting, dropping,
  reconnecting or failing to reconnect. Several changes at once are spoken as one sentence, a
  flapping link is not repeated, and nothing visible changes. The visible tab is not announced
  twice: its connection screen already speaks (#6595).
