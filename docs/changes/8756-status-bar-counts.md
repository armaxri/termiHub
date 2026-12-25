### Changed

- Status bar: every count says what it counts. Services reads "2 services
  running" ("2 tunnels running" or "1 file server running" when only one kind
  runs, "1 service error" when nothing runs), and agents read "1 agent
  connected · 1 failed". A count's short form is always its icon and its
  number, never a number alone (#8756).

### Fixed

- Status bar: in the "N more" popover, an item's tooltip opens beside the
  popover instead of over the rows above and below it (#8756).
