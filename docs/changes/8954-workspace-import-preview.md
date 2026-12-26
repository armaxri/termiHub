### Fixed

- Workspaces: **Import workspaces…** shows a preview before anything changes (#8954). It lists
  each workspace in the file with its tabs, the connections it opens that are not on this
  machine and the tabs that will wait for confirmation. A workspace whose name is already taken
  is no longer skipped silently: pick **Replace**, **Keep both** (imported as "Name (2)") or
  **Skip**.
- Workspaces: an import ends with one summary ("Imported 3 workspaces · 1 replaced · 1 skipped")
  with **Review…** and **Undo**, which removes what the import added and restores what it
  replaced. The connection warnings sit behind its Details instead of one toast each. An import
  that brought nothing in says so as information, never as a success.
- Workspaces: references that an export could only write by id are one warning after the file
  is written, not a red error toast each.
