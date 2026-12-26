### Changed

- Network tools: the HTTP monitor page says what state the open monitor is in, beside its name,
  with the same word and mark as its sidebar row ("Up", "Down", "Paused", "Stopped") (#9093). A
  stopped monitor's Start is named "Start monitoring …" for screen readers and voice control, not
  "Resume". While a monitor is in the form, its header no longer offers an Edit that would throw
  away the changes being typed.
- Network tools: the HTTP monitor's "Set up again" form is headed "Set up <name> again" instead of
  "New monitor", and the page keeps its "HTTP monitor" title (#9094). The page no longer shows a
  second "No monitors yet" line under the form or a failed save (the sidebar's empty state is the
  one), and its header lost the Refresh button for a list it does not show.
