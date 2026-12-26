### Fixed

- Transfer view: in an 800×600 window each side now shows about ten files instead of one
  (#9054). While the transfer view is the active tab and the window is too narrow for the
  sidebar beside two side-by-side panes, the sidebar steps aside, as it does beside a terminal in
  a very narrow window: the activity bar opens it as a drawer over the view, and switching to
  another tab brings it back. Where the panes still stack (beside a split, or a wide sidebar),
  each pane drops the "Local" heading and puts its path and its Back, Forward, Up and Refresh
  buttons on one line.
