### Fixed

- An automation that cannot run says "Cannot run" in words on the first line
  under its name, also in a narrow sidebar, where it was only an icon. With the
  History or Schedules open, the automation list keeps two rows, so that line is
  not hidden below the fold (#6431).
- An automation's trigger line wraps onto a second line in a narrow sidebar
  instead of being cut twice ("Trigger… Connecting to…") (#6431).
- Opening a run or a missed schedule time in the History scrolls it so its
  buttons show whole (#6431).

### Changed

- The closed History says how the newest run went ("Last: Failed · 01:00");
  clicking that line opens the History (#6431).
- The closed automation list has a search button in its header (#6431).
