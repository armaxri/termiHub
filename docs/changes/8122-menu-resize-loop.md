### Fixed

- Menus: opening a menu in a dialog that is still moving into place, such as the automation
  editor's Add step menu, no longer raises a "ResizeObserver loop" error (#8122). The menu's
  height no longer changes by a fraction of a pixel with the dialog's position.
