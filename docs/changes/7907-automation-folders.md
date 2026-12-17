### Added

- Automations can be grouped in folders, which look and work the same as connection folders.
  Create one from **New ▸ Folder**, rename it with F2, nest folders, and drag automations
  into and out of them, or use **Move to folder** in the row menu. Folders open and close with
  the arrow keys and remember whether they are open. The list menu has **Collapse all**,
  **Expand all** and **Sort by name**. Deleting a folder asks first, can be undone, and moves its
  automations to the folder above. Folders are saved and survive a restart. Existing
  automations stay at the top level (#7907).

<!-- system-test-gap: #7989 covered by component, store and Rust persistence tests and a visual spec; a real-app folder test is filed -->
