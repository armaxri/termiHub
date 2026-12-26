### Fixed

- Command palette: a search that finds nothing no longer sends you to a
  Settings search that finds nothing too. "Search settings for …" is offered
  only when Settings would list something the palette did not, such as a
  shortcut's name. Otherwise the palette offers "New connection…" and the hint
  "Try fewer or other words.", and Enter takes the first offer (#9223).
- Settings: "Open the command palette" on a search that found nothing opens
  the palette with the search typed in, not empty (#9223).
- Screen readers hear "no results" once: the command palette's result count
  says "No results match …" itself, and the Settings search announces it once
  instead of twice (#9230).
