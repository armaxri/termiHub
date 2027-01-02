### Fixed

- Editor: while a remote file's session is reconnecting or has ended, the
  deleted-or-moved and changed-on-server banners turn off the actions that
  need the server (Save to recreate it, Compare, Reload) and give the same
  reason as the toolbar's Save. Reconnect and save is the only primary action,
  and the read-only notice points only at the local copy (#10302).
