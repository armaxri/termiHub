### Fixed

- Menus: Escape closes an open menu even while a tooltip that showed just before it is still
  fading out. Before, a tree row's menu opened with Shift+F10 or the Menu key right after focus
  had landed on an activity-bar button stayed open on the first Escape (#6711).
- Toolbars: a "…" button's tooltip no longer stays open over the menu the button opened, so the
  first Escape closes that menu (#6711).
