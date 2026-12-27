### Added

- Workspaces: folders, so you can group workspaces per customer, project or environment. They
  look and work like connection, automation and service folders: **New folder** in the
  toolbar's **⋯**, F2 to rename, nesting, **Move to folder** in a workspace's menu and dragging
  into a folder, the arrow keys, and **Collapse all**, **Expand all** and **Sort by name** in the
  **⋯**. Deleting a folder asks first, can be undone, and moves what it held a level up. Search
  finds workspaces inside closed folders, and a closed folder that holds the active workspace is
  marked. Exported workspaces carry their folder, and importing them creates missing folders.
  Saved workspaces are kept as they are, at the top level; once saved by this version, an older
  termiHub does not overwrite the file (#9419).

<!-- system-test: tests/system/tests/test_workspace_folders.py -->
