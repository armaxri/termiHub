### Changed

- Recent sessions: each entry is one line like a connection, with a 16px type
  icon. Connect is the same ▷ as in Connections and shows on hover, focus or
  selection instead of an always-visible plug. A pinned entry shows a pin mark
  after its name instead of a second "Pinned" line (#8147).
- Plugins: each plugin is one line. Its state is the one mark after the name
  ("Off", or a warning or error icon), not a dot before the icon. The
  description, type, version and author are in the row's tooltip and the
  detail panel (#8147).
- Services: an offline agent's line looks like every other row: its name and
  "Offline", with Connect agent on hover and "Keep all running" in its menu.
  How many services it has and what they do while it is offline are in its
  tooltip (#8147).
- Sidebar rows: hovering a row's name shows the same styled tooltip in every
  list, instead of the system tooltip in Connections, Automations and the
  agent trees (#8147).
