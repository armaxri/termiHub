### Added

- Settings shows a **Changed · N** chip beside the search. It counts the
  settings and keyboard shortcuts that differ from their default; clicking it
  lists only those, changed shortcuts included. A search that finds nothing
  offers **Show what you changed** as well.
- Each Settings page with changed settings offers **Reset this page (N
  changed)** at its top. It returns the page's changed settings to their
  defaults in one step and shows one **Undo** instead of asking first.

### Changed

- **Reset to default** on a setting keeps the keyboard focus on that setting,
  announces the reset, and offers **Undo**.

<!-- system-test-gap: #8922 the Changed chip and Reset this page have unit and visual tests, no real-app system test yet -->
