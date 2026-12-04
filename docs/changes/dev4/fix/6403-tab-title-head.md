### Fixed

- Tabs: a narrow tab keeps the start of its title. Ten tabs named "Production database replica
  eu-central N" read `Production…4` instead of the cut-off `entral 4`; a tail that does not fit
  gives way a whole word at a time and is dropped before the first word (#6403).
- Middle-truncated labels (tab titles, path bar folders, service addresses, history and schedule
  names) no longer show blank space between the "…" and the end of the name (#6405).
- Tabs: a full tab strip shows whole tabs only. It rests at tab boundaries, a mouse-wheel notch
  moves it by one tab, and a tab that does not fit counts in "N more". Opening that list brings the
  current tab into view. A narrow tab keeps the end of its title that tells it apart from the other
  tabs (`…eu-central 3` beside `…us-east 3`). Inactive tabs show their close button over the title
  on hover, so an 800px window fits three tabs.
- Services: an address's scheme is shown whole or left out, never cut to `tft…`.
- Automations history: a missed schedule reads "Missed · today 02:00" instead of "Missedtoday 02:00".
