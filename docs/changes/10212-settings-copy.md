### Changed

- Settings ▸ Safety prompts: "Confirm before deletes that can be undone" is now
  "Ask before deletes that can be undone". Its hint and help name every delete
  it governs (connections, agents, automations, workspaces, schedules, monitors,
  Wake-on-LAN devices, tunnels, file servers and themes), and searching Settings
  for "delete workspace" or "delete agent" finds it (#10212).
- Settings ▸ Safety prompts: the "Ask before closing a live session" hint is a
  full sentence, and its help says that background-session tabs follow their
  own switch (#10212).
- Settings ▸ Accessibility: the Interface size hint is one line; the shortcuts
  and the note on Swiss German and French AZERTY keyboards are in its "?" help
  (#10213).

### Fixed

- Settings: importing a theme no longer drops a setting changed while the file
  dialog was open (#10217).
