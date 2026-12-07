### Changed

- Command palette: with nothing typed, your saved connections and workspaces now
  come first, then automations and commands. The "New service" and start/stop
  rows have their own "Services" part at the end (#6676).
- Command palette: the "Recent" part now survives a restart and is shared by
  every window. It keeps your last five picks and forgets deleted connections,
  workspaces and automations (#6676).

### Fixed

- Command palette: when several results match equally well, the ones that can
  run come first, so Enter on the top result does something (#6676).
