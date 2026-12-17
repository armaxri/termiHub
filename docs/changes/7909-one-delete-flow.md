### Changed

- Deleting a saved item works the same way in every sidebar: connections, agent connections and
  folders, automations, schedules, workspaces, tunnels, file servers and monitors all ask with the
  same confirmation (with "Don't ask again" for a plain delete), then offer Undo. Automations,
  schedules, workspaces and agent connections and folders can now be undone; monitors now ask
  before they are deleted. "Remove from history" in Recent still removes without asking, and now
  offers Undo (#7909).
