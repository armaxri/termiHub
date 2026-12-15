### Fixed

- Exports: saving a connections export, a new external connection file, a
  theme, keyboard shortcuts, workspaces or automations over an existing file
  can no longer destroy it. termiHub now writes the new file next to the old
  one, reads it back to check it, and only then replaces the old file. If the
  disk fills up or a network share drops out during the save, the old file
  stays as it was and termiHub says why the save failed (#7687).
