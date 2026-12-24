### Changed

- Tab groups: a group chip now shows when a tab in that group rang the bell or printed new output
  while you were not looking. It uses the same mark as the tab strip, and a bell outranks output.
  The chip's accessible name says it ("Staging, 1 bell"), the **N more** group list shows it on
  each row, and its button counts it. The mark goes once you show the tab. The output dot follows
  **Settings ▸ Terminal ▸ Mark background tabs with new output** (#8436).
- Tabs: an editor tab with unsaved changes now shows an asterisk after its name instead of a grey
  dot, so it no longer looks like a terminal tab's new-output dot (#8442).
