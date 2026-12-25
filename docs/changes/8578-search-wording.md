### Changed

- Search: every search field, no-results line and match count now says it the
  same way. Fields read "Search <things>" (no more "Find…", "Filter tabs…" or
  "Filter requests"), a search that matches nothing says
  `No <things> match “<query>”.` (instead of "No matching tabs", "No icons
  match your search." or "Nothing matches"), and counts read "6 matches". The
  terminal find bar counts "1 of 2" and "No matches", as the editor's find
  does, and a Services group shows "1 match" while searching instead of
  "1 of 2 shown" (#8578).
