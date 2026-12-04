### Fixed

- Tabs: a narrow tab keeps the start of its title. Ten tabs named "Production database replica
  eu-central N" read `Production…4` instead of the cut-off `entral 4`; a tail that does not fit
  gives way a whole word at a time and is dropped before the first word (#6403).
- Middle-truncated labels (tab titles, path bar folders, service addresses, history and schedule
  names) no longer show blank space between the "…" and the end of the name (#6405).
