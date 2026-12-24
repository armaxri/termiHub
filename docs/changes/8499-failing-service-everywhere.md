### Fixed

- Services: a service that runs but does not work (what it reaches refuses,
  or its chained pair does not work on this computer) now says **Failing**
  everywhere, not only on its row and tab. Its Activity shows the warning
  triangle instead of the green dot, Open connections shows an amber
  "Failing" chip, lists it after the errors and before the healthy services,
  and makes its fix the button. The group line, the counts above the list and
  the status bar say "1 failing" instead of counting it as running (#8499).
