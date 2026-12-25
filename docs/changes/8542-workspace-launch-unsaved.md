### Fixed

- Workspaces: launching a workspace no longer discards unsaved editors without asking.
  The confirm now appears whenever the launch would end live sessions or lose unsaved
  changes, names what is lost ("end 2 live sessions and discard unsaved changes in
  “notes.md”"), and offers "Save layout first…" to save the current layout as a workspace
  before launching (#8542).
