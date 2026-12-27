### Fixed

- Find in terminal now works like every other find bar (#9457):
  - The find shortcut and the context menu's "Find in terminal" focus an
    already open find bar and select its query, picking up a single-line
    selection. Before, the shortcut closed the bar and the menu item did
    nothing. Escape and the close button still close it.
  - A search with more matches than the bar counts says so, for example
    "1 of 5,000+", instead of reporting "1,000" as the total.
  - Alt+C, Alt+W and Alt+R (Cmd+Option+C, W and R on macOS) toggle Match case,
    Match whole word and Use regular expression, the same keys as the editor's
    find. The tooltips name them.
