### Fixed

- Tabs: narrow tabs whose titles start differently keep at least four letters of their start
  ("Prod…5" beside "Stag…5") and trim their end instead, never a single letter or a bare "…";
  a squeezed file name keeps its first letters too ("quar…amsterdam-v7.pdf") (#6443).
- Tabs: tabs that all start the same way keep a word with their number ("…central 6", not "…6"), and
  a narrow tab strip's list button reads "+8" instead of "8 more", named and titled "8 more tabs"
  (#6443).
- Tabs: while filtering, the tab list's heading reads "Matches not in view (N)", counting the matching
  tabs not in view; the separator before the list button is easier to see on dark themes (#6443).
