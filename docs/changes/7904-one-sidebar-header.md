### Changed

- Sidebar: every sidebar view now has the same header layout (#7904): the view's title, then its
  toolbar with **New…** first, then the search, then the content. In Connections the **New** menu
  and the "…" tree menu moved from the Saved header into a toolbar above the search; in
  Automations the search moved above the "All automations" header and stays visible while the
  list is closed (searching opens it); in Recent the quick connect bar sits under the toolbar; and
  in Plugins **Browse plugins…**, **Install from file…** and **Check for updates** moved from the
  bottom into a toolbar at the top.
- Sidebar: every search reads "Search <things>" with a "Clear search" button, and every list whose
  search matches nothing says `No <things> match “<query>”.` with a **Clear search** button.
- Sidebar: all section headers (Saved, Remote agents, Favorites, All automations, History,
  Schedules, the Services groups, the Network tools sections and Plugins' Installed) look and
  behave the same, with one chevron. Saved, Remote agents, Favorites and the Services groups keep
  whether they are open while you switch sidebar views.
