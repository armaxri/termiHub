### Fixed

- Files: copying several items between the panes of the transfer view no longer fails item by item
  without a word about the rest (#9134). A failure stops the copy, and its notice names the item
  that failed, why, and the items not tried yet, with **Continue** (skip it and copy the rest) and
  **Stop**. A copy that did not finish ends with one summary counting what was copied, what failed
  and what was not tried. A folder copied in the transfer view is now recorded like a folder pasted
  in the sidebar, so a copy cut short shows the same "did not finish" notice at the next launch,
  whose Retry copies only the files still missing.
