### Fixed

- Tabs: the "N more" list shows the tabs that are not in view first, under the same "N more"
  heading as the button, and the tabs in view after them (#6410).
- Tabs: the tab list shows a connected tab's green dot without the word "Connected" on every row.
  Other states (ended, reconnecting, failed) are still named. A list of 15 tabs or more has a
  filter field.
- Tabs: when every tab's title starts the same way, a narrow tab drops that start and shows the end
  that tells it apart (`…central 8` instead of `Prod…8`). The start stays where it differs.
- Tabs: a full strip shares its width across the whole tabs it shows, so no empty gap is left before
  "N more". The "N more" button has a solid background and a separator.
- Tabs: the current tab stays in view when the window or a split is resized.
- Tabs: inactive tabs keep one text colour, hovered or not, so none looks disabled.
