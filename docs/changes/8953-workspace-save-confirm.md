### Fixed

- Workspaces: every save now confirms the same way — **Save as new**, **Overwrite**, **Update**
  and the workspace editor's **Save**. With the Workspaces list open the saved row is marked;
  otherwise a toast says "Saved workspace “X” · N tabs" with a **Show** action. Tabs a workspace
  cannot hold, such as Settings, are named in the confirmation instead of being dropped
  silently, and the **Update** check now counts only the tabs that will be saved, so it asks
  before a Settings tab stands in for a dropped terminal (#8953).
