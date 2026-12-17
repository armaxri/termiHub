### Changed

- Files: the Files sidebar and the transfer panes now share one file list (#7911), so they look
  and behave the same:
  - **F2** in a transfer pane renames the row in place, like the Files sidebar, instead of
    opening a dialog. The base name is selected; **Enter** saves and **Escape** cancels.
  - Both lists move by page with **PageUp** / **PageDown**, select or unselect a row with
    **Space**, and jump by type-ahead. **Escape** clears the selection in both.
  - Right-clicking a row that is not selected selects it first, in both.
  - In the Files sidebar, copy, cut and delete keys act on the focused row when nothing is
    selected, as they already did in the transfer panes.
  - A multi-selection shows the same **N selected · Clear** line under both lists.
  - Transfer-pane rows are as tall as the Files sidebar's rows and show the same **…** actions
    button on hover. An empty folder reads "This folder is empty" in both.
