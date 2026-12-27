### Fixed

- A terminal that appears while a menu is open no longer takes the keyboard focus from the menu
  (#9627). Opening the gear menu in a window that was just created, for example by "Move group
  to window ▸ New window", could close the "Move all tabs to window ▸" submenu again as soon as
  the window's terminals finished loading.
