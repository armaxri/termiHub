### Fixed

- Renaming a file in the File browser or a transfer pane no longer hides the row below: the
  renamed row grows to hold its field and any error under it, and the rows below move down.
- Applying new permissions or a new owner now always shows a notification after the dialog
  closes. Before, when Undo could not be offered (for example for a file with an ACL), the
  "Permissions updated" or "Owner updated" message vanished with the dialog.
