### Fixed

- Workspaces: **Save as new workspace** now opens a dialog that only saves a new workspace. Its
  title says so, its name and description start empty, and Enter saves only once a name is
  typed. Before, Enter (or the blue button) ran **Update "X"** and overwrote the active
  workspace. Where a dialog still offers both (the launch confirmation's "Save layout first…"),
  Update takes an explicit click. **Update "X"** now offers **Undo**, which puts the previous
  saved layout back, and says so even while the Workspaces list is open (#9417).
