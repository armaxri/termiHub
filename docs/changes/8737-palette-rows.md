### Changed

- Command palette: a remote agent or a service takes one row in the list
  without a search, its main action ("Shop · Start · Service"), instead of
  three or four. Every agent and service row now leads with its name and ends
  with what it does, as automations and workspaces do. Typing its name lists
  its other actions; typing the verb ("stop shop") still finds the action
  (#8737).
- Command palette: a row's second line that does not fit shows in full on
  hover. "Open a terminal first" and "Triggers off" are capitalised like the
  rest, a connection open in the current tab says "Current tab", "New remote
  agent…" carries its "…", and a connection's type shows its name ("SSH",
  "Local shell"), never its id (#8737).
