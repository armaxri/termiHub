### Added

- Tabs: a tab moves to another tab group without dragging it (#9418). Right-click a tab and
  choose **Move to tab group** for the window's other groups, with their color dot, or
  **New tab group**; with one group the item reads **Move to new tab group**. The command
  palette's **Move tab to tab group…** does the same for the active tab, and the action is
  listed under **Settings → Keyboard** with no key by default. The group the tab moved to is
  shown with the tab active and focused, and screen readers hear where it went.

<!-- system-test: tests/system/tests/test_tab_management.py -->
