### Fixed

- Workspaces: no path can store two workspaces with the same name any more. Saving or renaming a
  workspace from outside the workspace list (a `--workspace-file`, a script, an older window)
  refuses a name another workspace has, ignoring case and spaces around it. Importing a file
  treats such a name as a clash, and Duplicate picks a free "Copy of … (2)". After an import,
  Review opens exactly the imported workspace, even when another one has the same name (#8984).
