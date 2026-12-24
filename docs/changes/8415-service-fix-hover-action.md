### Changed

- Services: on a tunnel or file server that failed, the row's hover button and Space now take
  the step that fixes it ("Edit connection", "Review key", "Use 8081", "Choose folder") instead
  of Retry, which cannot help there and moves to the menu. Retry stays the button when nothing
  else helps, such as a timeout. The remedies in the menu have icons and say what they change
  ("Change the port", "Edit what to reach"), so the menu no longer shows "Edit" above "Edit…",
  and Activity's remedy for a refusing target names what it edits (#8415).
