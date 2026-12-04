### Fixed

- Tabs: a narrow tab shows the start of its title and the end that tells it apart. Ten tabs named
  "Production database replica eu-central N" read `Prod…4` instead of the cut-off `entral 4`
  (#6403).
- Middle-truncated labels (tab titles, path bar folders, service addresses, history and schedule
  names) no longer show blank space between the "…" and the end of the name (#6405).
- Tabs: a full tab strip shows whole tabs only. It rests at tab boundaries, a mouse-wheel notch
  moves it by one tab, and a tab that does not fit counts in "N more". Opening that list brings the
  current tab into view. A narrow tab keeps the end of its title that tells it apart from the other
  tabs (`…eu-central 3` beside `…us-east 3`); it shortens the start (`Prod…central 3`) before that
  end. An 800px window fits three tabs.
- Services: an address's scheme is shown whole or left out, never cut to `tft…`.
- Automations history: a missed schedule reads "Missed · today 02:00" instead of "Missedtoday 02:00".
- Automations: a list cut at its bottom edge fades out there, and the history's clear action reads
  "Clear runs…".
